import { afterEach, describe, expect, it, vi } from "vitest"
import { WebClient } from "../../src/web/client.js"

const EXA = "https://mcp.exa.ai/mcp"
const PARALLEL = "https://mcp.parallel.ai/mcp"

afterEach(() => vi.useRealTimers())

describe("WebClient", () => {
  it("counts either service answering as reachable, and neither as not", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 405 }),
    )
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await expect(client.reachable()).resolves.toBe(true)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([EXA, PARALLEL])
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "HEAD" })
    // Exa gone, Parallel still answering.
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))
    await expect(client.reachable()).resolves.toBe(true)
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))
    await expect(client.reachable()).resolves.toBe(false)
  })

  it("searches Exa first, keyless, with the queries joined and nothing of Parallel's, and reads its highlights or text", async () => {
    const fetchMock = routed({
      // Exa begins each page with a Title line after a `---` line between blank ones. A rule
      // inside a page's text, with blank lines or without, stays in its excerpt, and URL or
      // Title lines there neither start a result nor stand in for the page's own.
      exa: () =>
        exaResponse(
          [
            [
              "Title: Releases · ggml-org/llama.cpp",
              "URL: https://github.com/ggml-org/llama.cpp/releases/",
              "Published: N/A",
              "Author: N/A",
              "Highlights:",
              "b12977 adds Qwen4.",
              "---",
              "Models: Qwen4-35B-A3B.",
              "",
              "---",
              "",
              "URL: https://example.com/quoted",
              "Title: Quoted in the page",
            ],
            ["Title: Without an address", "Highlights:", "Left out."],
            [
              "Title: Qwen4 blog",
              "URL: https://huggingface.co/blog/qwen4",
              "Published: 2026-12-03",
              "Text: Qwen4 is out.",
            ],
          ]
            .map((block) => block.join("\n"))
            .join("\n\n---\n\n"),
        ),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })

    // No Parallel session in an Exa answer, so the conversation keeps the one it had.
    await expect(
      client.search({
        objective: "Find the llama.cpp release with Qwen4",
        searchQueries: ["llama.cpp qwen4", "llama.cpp releases"],
        clientModel: "model",
        sessionId: "session_1",
      }),
    ).resolves.toEqual({
      results: [
        {
          url: "https://github.com/ggml-org/llama.cpp/releases/",
          title: "Releases · ggml-org/llama.cpp",
          excerpts: [
            "b12977 adds Qwen4.\n---\nModels: Qwen4-35B-A3B.\n\n---\n\n" +
              "URL: https://example.com/quoted\nTitle: Quoted in the page",
          ],
        },
        {
          url: "https://huggingface.co/blog/qwen4",
          title: "Qwen4 blog",
          publishDate: "2026-12-03",
          excerpts: ["Qwen4 is out."],
        },
      ],
      warnings: [],
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(EXA)
    expect(init?.headers).toEqual({
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: {
          query: "llama.cpp qwen4; llama.cpp releases",
          objective: "Find the llama.cpp release with Qwen4",
        },
      },
    })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("asks Parallel when Exa finds nothing", async () => {
    const fetchMock = routed({
      exa: () => exaResponse("No results found."),
      parallel: () => mcpResponse({ session_id: "parallel_session", results: [] }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await expect(client.search({ objective: "news", searchQueries: ["news"] })).resolves.toEqual({
      sessionId: "parallel_session",
      results: [],
      warnings: [],
    })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([EXA, PARALLEL])
  })

  it("reads a page through Exa, and through Parallel when Exa cannot read it", async () => {
    const url = "https://github.com/ggml-org/llama.cpp/releases/tag/b12977"
    let page = `# b12977\nURL: ${url}\n\n- Tag: b12977\n- Published: 2026-12-04`
    const fetchMock = routed({
      exa: () => exaResponse(page),
      parallel: () =>
        mcpResponse({
          session_id: "parallel_session",
          results: [{ url, title: "b12977", full_content: "From Parallel" }],
        }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })

    await expect(client.read({ url, objective: "Find the release date" })).resolves.toEqual({
      results: [
        {
          url,
          title: "b12977",
          excerpts: [],
          fullContent: "- Tag: b12977\n- Published: 2026-12-04",
        },
      ],
      errors: [],
      warnings: [],
    })
    // Exa's default 3,000 characters would cut most pages short.
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params).toEqual({
      name: "web_fetch_exa",
      arguments: { urls: [url], maxCharacters: 25_000 },
    })

    page = "Could not fetch the page."
    await expect(client.read({ url })).resolves.toEqual({
      sessionId: "parallel_session",
      results: [{ url, title: "b12977", excerpts: [], fullContent: "From Parallel" }],
      errors: [],
      warnings: [],
    })
    expect(fetchMock.mock.calls.map(([called]) => called)).toEqual([EXA, EXA, PARALLEL])
  })

  it("asks Parallel when Exa's free tier refuses, and rests Exa ten minutes", async () => {
    vi.useFakeTimers()
    const fetchMock = routed({
      exa: () => new Response('{"error":"free tier rate limit"}', { status: 429 }),
      parallel: () => mcpResponse({ session_id: "parallel_session", results: [] }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    const search = { objective: "news", searchQueries: ["news"] }

    await expect(client.search(search)).resolves.toMatchObject({ sessionId: "parallel_session" })
    // Resting, Exa is not asked; ten minutes on, it is again.
    await client.search(search)
    vi.advanceTimersByTime(10 * 60_000)
    await client.search(search)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      EXA,
      PARALLEL,
      PARALLEL,
      EXA,
      PARALLEL,
    ])
  })

  it("takes a rate limit named in an MCP error as a refusal too", async () => {
    vi.useFakeTimers()
    const fetchMock = routed({
      exa: () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "Rate limit hit" },
        }),
      parallel: () => mcpResponse({ session_id: "s", results: [] }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await client.search({ objective: "news", searchQueries: ["news"] })
    await client.search({ objective: "news", searchQueries: ["news"] })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([EXA, PARALLEL, PARALLEL])
  })

  it("asks Parallel for any other Exa failure, without resting Exa", async () => {
    const fetchMock = routed({
      exa: () => new Response("busy", { status: 503 }),
      parallel: () => mcpResponse({ session_id: "s", results: [] }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await client.search({ objective: "news", searchQueries: ["news"] })
    await client.search({ objective: "news", searchQueries: ["news"] })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([EXA, PARALLEL, EXA, PARALLEL])
  })

  it("names both failures when Parallel fails after Exa", async () => {
    const fetchMock = routed({
      exa: () => new Response("free tier rate limit", { status: 429 }),
      parallel: () => new Response("busy", { status: 503 }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await expect(client.search({ objective: "news", searchQueries: ["news"] })).rejects.toThrow(
      "Exa request failed with HTTP 429: free tier rate limit\n" +
        "Parallel, tried in its place, failed too: Parallel request failed with HTTP 503: busy",
    )
  })

  it("reports a request that cannot reach a server, but not one it answers or one cancelled", async () => {
    const onUnreachable = vi.fn()
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError")
        throw Object.assign(new TypeError("fetch failed"), { code: "ENETUNREACH" })
      },
    )
    const client = new WebClient({ fetch: fetchMock as typeof fetch, onUnreachable })
    const search = { objective: "news", searchQueries: ["news"] }
    await expect(client.search(search)).rejects.toThrow(
      "fetch failed\nParallel, tried in its place, failed too: fetch failed",
    )
    expect(onUnreachable).toHaveBeenCalledTimes(2)
    // A cancelled request is not handed on to Parallel, nor taken for the network's failure.
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(client.search({ ...search, signal: cancelled.signal })).rejects.toThrow("Aborted")
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(onUnreachable).toHaveBeenCalledTimes(2)
  })

  it("calls Parallel's Search MCP without auth and maps provider context onto the tool call", async () => {
    const fetchMock = routed({
      parallel: () =>
        mcpResponse({
          search_id: "search_1",
          session_id: "session_1",
          results: [
            {
              url: "https://example.com/news",
              title: "Example news",
              publish_date: "2026-07-16",
              excerpts: ["Relevant result"],
            },
          ],
          warnings: [{ type: "warning", message: "Limited index coverage" }],
        }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })

    await expect(
      client.search({
        objective: "Find current release information",
        searchQueries: ["current release", "release notes"],
        clientModel: "accounts/fireworks/models/tool-model",
        sessionId: "otis_session",
      }),
    ).resolves.toEqual({
      sessionId: "session_1",
      results: [
        {
          url: "https://example.com/news",
          title: "Example news",
          publishDate: "2026-07-16",
          excerpts: ["Relevant result"],
        },
      ],
      warnings: ["Limited index coverage"],
    })

    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe(PARALLEL)
    expect(init?.headers).not.toHaveProperty("authorization")
    expect(init?.headers).not.toHaveProperty("x-api-key")
    expect(JSON.parse(String(init?.body)).params).toEqual({
      name: "web_search",
      arguments: {
        objective: "Find current release information",
        search_queries: ["current release", "release notes"],
        client_model: "accounts/fireworks/models/tool-model",
        session_id: "otis_session",
      },
    })
  })

  it("maps web_read onto Parallel's web_fetch and unwraps SSE MCP payloads", async () => {
    const fetchMock = routed({
      parallel: () =>
        mcpSseResponse({
          extract_id: "extract_1",
          session_id: "session_1",
          results: [{ url: "https://example.com/docs", title: "Docs", excerpts: ["Excerpt"] }],
          errors: [
            {
              url: "https://example.com/missing",
              error_type: "NOT_FOUND",
              http_status_code: 404,
              content: "Missing",
            },
          ],
        }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })

    const response = await client.read({
      url: "https://example.com/docs",
      objective: "Read limits",
    })

    expect(response.results[0]).toEqual({
      url: "https://example.com/docs",
      title: "Docs",
      excerpts: ["Excerpt"],
    })
    expect(response.errors[0]).toEqual({
      url: "https://example.com/missing",
      type: "NOT_FOUND",
      status: 404,
      content: "Missing",
    })
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).params).toEqual({
      name: "web_fetch",
      arguments: { urls: ["https://example.com/docs"], objective: "Read limits" },
    })
  })

  it("truncates model names and session ids to Parallel's MCP limits", async () => {
    const fetchMock = routed({
      parallel: () => mcpResponse({ session_id: "session_1", results: [] }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    const clientModel = `provider/${"m".repeat(120)}`
    const sessionId = `session_${"a".repeat(1_020)}`

    await client.search({ objective: "Find docs", searchQueries: ["docs"], clientModel, sessionId })

    const args = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).params.arguments
    expect(args.client_model).toBe(clientModel.slice(0, 100))
    expect(args.session_id).toBe(sessionId.slice(0, 1_000))
  })

  it("surfaces Parallel's JSON-RPC errors", async () => {
    const fetchMock = routed({
      parallel: () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "quota exceeded" },
        }),
    })
    const client = new WebClient({ fetch: fetchMock as typeof fetch })
    await expect(
      client.search({ objective: "Find docs", searchQueries: ["docs"] }),
    ).rejects.toThrow("Parallel, tried in its place, failed too: quota exceeded")
  })
})

/** A fetch that answers each service its own way; Exa fails with a 503 unless given. */
function routed(services: { exa?: () => Response; parallel?: () => Response }) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
    String(input) === EXA
      ? (services.exa?.() ?? new Response("busy", { status: 503 }))
      : (services.parallel?.() ?? new Response("unexpected", { status: 500 })),
  )
}

function exaResponse(text: string) {
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } })
}

function mcpResponse(payload: unknown) {
  return Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
  })
}

function mcpSseResponse(payload: unknown) {
  return new Response(
    `data: ${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  )
}
