type WebClientConfig = {
  fetch?: typeof fetch
  /** A request could not reach the server at all, as when the network is gone. */
  onUnreachable?: () => void
}

type WebSearchOptions = {
  objective: string
  searchQueries: string[]
  clientModel?: string
  sessionId?: string
  signal?: AbortSignal
}

type WebSearchResult = {
  url: string
  title?: string
  publishDate?: string
  excerpts: string[]
}

type WebSearchResponse = {
  /** Parallel's session for the conversation, when Parallel answered. */
  sessionId?: string
  results: WebSearchResult[]
  warnings: string[]
}

type WebReadOptions = {
  url: string
  objective?: string
  clientModel?: string
  sessionId?: string
  signal?: AbortSignal
}

type WebReadResult = {
  url: string
  title?: string
  excerpts: string[]
  fullContent?: string
}

type WebReadError = {
  url: string
  type: string
  status?: number
  content?: string
}

type WebReadResponse = {
  /** Parallel's session for the conversation, when Parallel answered. */
  sessionId?: string
  results: WebReadResult[]
  errors: WebReadError[]
  warnings: string[]
}

const MCP_URLS = {
  Exa: "https://mcp.exa.ai/mcp",
  Parallel: "https://mcp.parallel.ai/mcp",
} as const
const MAX_SEARCH_QUERIES = 3
const MAX_CLIENT_MODEL_CHARS = 100
const MAX_SESSION_ID_CHARS = 1_000
const MAX_ERROR_CHARS = 2_000
/** About what Parallel returns for a page, which Exa would otherwise cut at 3,000. */
const EXA_READ_CHARS = 25_000
/** How long Exa's free tier rests after refusing for its rate limit, while Parallel serves. */
const RATE_LIMIT_REST_MS = 10 * 60_000
/** Long enough for a slow link to answer, short enough that a dead one is noticed in time. */
const REACHABILITY_TIMEOUT_MS = 5000

/**
 * The web tools' two keyless services: Exa's MCP, and Parallel's Search MCP in its place when
 * Exa fails, as when its free tier refuses for its rate limit or it cannot be reached.
 */
export class WebClient {
  readonly #fetch: typeof fetch
  readonly #onUnreachable: (() => void) | undefined
  /** Until when Parallel serves without Exa being asked, after Exa refused. */
  #exaRestsUntil = 0

  constructor(config: WebClientConfig = {}) {
    this.#fetch = config.fetch ?? fetch
    this.#onUnreachable = config.onUnreachable
  }

  /**
   * Whether either service answers at all. Any HTTP response counts; a failure to connect, or
   * silence past the timeout, does not. Nothing is sent but the request line.
   */
  async reachable() {
    const answers = async (url: string) => {
      try {
        const response = await this.#fetch(url, {
          method: "HEAD",
          signal: AbortSignal.timeout(REACHABILITY_TIMEOUT_MS),
        })
        await response.body?.cancel()
        return true
      } catch {
        return false
      }
    }
    return (await Promise.all(Object.values(MCP_URLS).map(answers))).some(Boolean)
  }

  async search(options: WebSearchOptions): Promise<WebSearchResponse> {
    const objective = required(options.objective, "Web search objective")
    const queries = options.searchQueries.map((query) => required(query, "Web search query"))
    if (queries.length === 0 || queries.length > MAX_SEARCH_QUERIES)
      throw new Error(`Web search requires between 1 and ${MAX_SEARCH_QUERIES} queries.`)
    return this.#withFallback<WebSearchResponse>(
      async () => {
        // Exa reads one query; the few related ones join into it.
        const text = await this.#call(
          "Exa",
          "web_search_exa",
          { query: queries.join("; "), objective },
          options.signal,
        )
        // One block per page, each begun by its Title line after a `---` line between blank ones,
        // so a rule inside a page's text splits it only if a Title line follows the rule. The
        // header lines (Title, URL, Published) come before a Highlights line, or a Text line when
        // Exa returns the page's text, and are read only from there; the content follows. A
        // block without a URL is left out.
        const results = text.split(/\n\n---\n\n(?=Title:)/).flatMap((block): WebSearchResult[] => {
          const label = block.search(/^(?:Highlights|Text):/m)
          const header = label === -1 ? block : block.slice(0, label)
          const field = (name: string) => {
            const value = header.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "m"))?.[1]?.trim()
            return value && value !== "N/A" ? value : undefined
          }
          const url = field("URL")
          if (!url) return []
          const title = field("Title")
          const publishDate = field("Published")
          const content = block
            .slice(header.length)
            .replace(/^\w+:[ \t]*\n?/, "")
            .trim()
          return [
            {
              url: validPublicURL(url),
              ...(title ? { title } : {}),
              ...(publishDate ? { publishDate } : {}),
              excerpts: content ? [content] : [],
            },
          ]
        })
        // Nothing to show is Exa's to fail on, so Parallel is asked too.
        if (results.length === 0) throw new Error("Exa returned no results.")
        return { results, warnings: [] }
      },
      async () => {
        const value = await this.#parallel(
          "web_search",
          { objective, search_queries: queries, ...requestContext(options) },
          options.signal,
        )
        if (!isRecord(value) || !Array.isArray(value.results))
          throw new Error("Parallel search response was invalid.")
        return {
          sessionId: requiredResponseString(value.session_id, "session_id"),
          results: value.results.map((result): WebSearchResult => {
            if (!isRecord(result))
              throw new Error("Parallel search response contained an invalid result.")
            const title = cleanUnknown(result.title)
            const publishDate = cleanUnknown(result.publish_date)
            return {
              url: validPublicURL(requiredResponseString(result.url, "result URL")),
              ...(title ? { title } : {}),
              ...(publishDate ? { publishDate } : {}),
              excerpts: optionalStringArray(result.excerpts),
            }
          }),
          warnings: parseWarnings(value.warnings),
        }
      },
      options.signal,
    )
  }

  async read(options: WebReadOptions): Promise<WebReadResponse> {
    const url = validPublicURL(options.url)
    const objective = options.objective?.trim()
    return this.#withFallback<WebReadResponse>(
      async () => {
        const text = await this.#call(
          "Exa",
          "web_fetch_exa",
          { urls: [url], maxCharacters: EXA_READ_CHARS },
          options.signal,
        )
        // Exa answers a page as "# Title", a "URL:" line, then its markdown; anything else is a
        // page it could not read, which Parallel then tries.
        const [, title, page, content] = text.match(/^#\s*(.*)\nURL:\s*(\S+)\s*\n([\s\S]*)$/) ?? []
        if (!page || !content?.trim())
          throw new Error(`Exa could not read the page: ${text.slice(0, MAX_ERROR_CHARS)}`)
        return {
          results: [
            {
              url: validPublicURL(page),
              ...(title?.trim() ? { title: title.trim() } : {}),
              excerpts: [],
              fullContent: content.trim(),
            },
          ],
          errors: [],
          warnings: [],
        }
      },
      async () => {
        const value = await this.#parallel(
          "web_fetch",
          { urls: [url], ...(objective ? { objective } : {}), ...requestContext(options) },
          options.signal,
        )
        if (!isRecord(value) || !Array.isArray(value.results))
          throw new Error("Parallel extract response was invalid.")
        return {
          sessionId: requiredResponseString(value.session_id, "session_id"),
          results: value.results.map((result): WebReadResult => {
            if (!isRecord(result))
              throw new Error("Parallel extract response contained an invalid result.")
            const title = cleanUnknown(result.title)
            const fullContent = cleanUnknown(result.full_content)
            return {
              url: validPublicURL(requiredResponseString(result.url, "result URL")),
              ...(title ? { title } : {}),
              excerpts: optionalStringArray(result.excerpts),
              ...(fullContent ? { fullContent } : {}),
            }
          }),
          errors: (Array.isArray(value.errors) ? value.errors : []).map((error): WebReadError => {
            if (!isRecord(error))
              throw new Error("Parallel extract response contained an invalid error.")
            const status = error.http_status_code
            const content = cleanUnknown(error.content)
            return {
              url: requiredResponseString(error.url, "error URL"),
              type: requiredResponseString(error.error_type, "error type"),
              ...(typeof status === "number" && Number.isInteger(status) && status > 0
                ? { status }
                : {}),
              ...(content ? { content } : {}),
            }
          }),
          warnings: parseWarnings(value.warnings),
        }
      },
      options.signal,
    )
  }

  /**
   * Exa's answer, or Parallel's when Exa fails. A refusal for Exa's rate limit rests it for a
   * while, so Parallel serves without each request first being refused.
   */
  async #withFallback<T>(
    exa: () => Promise<T>,
    parallel: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (Date.now() < this.#exaRestsUntil) return parallel()
    try {
      return await exa()
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof RateLimitError) this.#exaRestsUntil = Date.now() + RATE_LIMIT_REST_MS
      try {
        return await parallel()
      } catch (fallback) {
        const reasons = [error, fallback].map((failure) => (failure as Error).message)
        throw new Error(`${reasons[0]}\nParallel, tried in its place, failed too: ${reasons[1]}`)
      }
    }
  }

  async #parallel(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    return parseJson(await this.#call("Parallel", name, args, signal), "Parallel MCP result")
  }

  /** One JSON-RPC tool call to a service; returns the result's first text content. */
  async #call(
    service: keyof typeof MCP_URLS,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const response = await this.#fetch(MCP_URLS[service], {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal,
    }).catch((error: unknown) => {
      // Not reaching the server, rather than an answer it refused, is the network's to explain.
      if (!signal?.aborted) this.#onUnreachable?.()
      throw error
    })
    const body = await response.text().catch(() => "")
    if (!response.ok) {
      const detail = (body || response.statusText).slice(0, MAX_ERROR_CHARS)
      const message = `${service} request failed with HTTP ${response.status}: ${detail}`
      throw response.status === 429 ? new RateLimitError(message) : reported(message)
    }
    // The envelope is either a plain JSON object or the first JSON data line of an SSE stream.
    const json = body.trim().startsWith("{")
      ? body.trim()
      : body
          .split(/\r?\n/)
          .map((line) => (line.startsWith("data:") ? line.slice(5).trim() : ""))
          .find((data) => data.startsWith("{"))
    const envelope = parseJson(json ?? "", `${service} MCP response`)
    if (!isRecord(envelope)) throw new Error(`${service} MCP response was not valid JSON.`)
    if (isRecord(envelope.error))
      throw reported(cleanUnknown(envelope.error.message) ?? `${service} MCP request failed.`)
    const result = envelope.result
    if (!isRecord(result)) throw new Error(`${service} MCP response was missing a result.`)
    const text = Array.isArray(result.content)
      ? result.content
          .map((item) => (isRecord(item) ? cleanUnknown(item.text) : undefined))
          .find(Boolean)
      : undefined
    if (result.isError === true) throw reported(text ?? `${service} MCP tool returned an error.`)
    if (!text) throw new Error(`${service} MCP response was missing text content.`)
    return text
  }
}

/** A free tier's refusal for its rate limit, which rests Exa. */
class RateLimitError extends Error {}

/** An error a server reported in its answer: a rate-limit refusal when the message names one. */
function reported(message: string) {
  return /rate[ -]?limit/i.test(message) ? new RateLimitError(message) : new Error(message)
}

function requestContext(options: { clientModel?: string; sessionId?: string }) {
  const clientModel = options.clientModel?.trim().slice(0, MAX_CLIENT_MODEL_CHARS)
  const sessionId = options.sessionId?.trim().slice(0, MAX_SESSION_ID_CHARS)
  return {
    ...(clientModel ? { client_model: clientModel } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
  }
}

function validPublicURL(value: string) {
  const url = URL.parse(required(value, "Web URL"))
  if (!url) throw new Error("Web URL is invalid.")
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Web URL must use HTTP or HTTPS.")
  return url.toString()
}

function required(value: string, label: string) {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} is required.`)
  return trimmed
}

function requiredResponseString(value: unknown, name: string) {
  const result = cleanUnknown(value)
  if (!result) throw new Error(`Parallel response was missing ${name}.`)
  return result
}

function optionalStringArray(value: unknown) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("Parallel response contained an invalid string list.")
  }
  return value.map((item) => item.trim()).filter(Boolean)
}

function parseWarnings(value: unknown) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error("Parallel response contained invalid warnings.")
  return value.map((warning) => {
    if (!isRecord(warning)) throw new Error("Parallel response contained an invalid warning.")
    return requiredResponseString(warning.message, "warning message")
  })
}

function parseJson(text: string, label: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`${label} was not valid JSON.`)
  }
}

function cleanUnknown(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
