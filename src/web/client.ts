type WebClientConfig = {
  exaUrl?: string
  parallelUrl?: string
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

const DEFAULT_EXA_MCP_URL = "https://mcp.exa.ai/mcp"
const DEFAULT_PARALLEL_MCP_URL = "https://mcp.parallel.ai/mcp"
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
  readonly #exaUrl: string
  readonly #parallelUrl: string
  readonly #fetch: typeof fetch
  readonly #onUnreachable: (() => void) | undefined
  /** Until when Parallel serves without Exa being asked, after Exa refused. */
  #exaRestsUntil = 0

  constructor(config: WebClientConfig = {}) {
    this.#exaUrl = mcpURL(config.exaUrl ?? DEFAULT_EXA_MCP_URL, "Exa MCP URL")
    this.#parallelUrl = mcpURL(config.parallelUrl ?? DEFAULT_PARALLEL_MCP_URL, "Parallel MCP URL")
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
    return (await Promise.all([answers(this.#exaUrl), answers(this.#parallelUrl)])).some(Boolean)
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
          this.#exaUrl,
          "web_search_exa",
          { query: queries.join("; "), objective },
          options.signal,
        )
        // One block per page, apart by a `---` line between blank ones as Exa writes them, so a rule
        // a page's text runs into a line does not split it; each with Title, URL, and Published
        // lines and its content after a Highlights line, or a Text line when Exa returns the page's
        // text. A block without a URL is left out.
        const results = text.split(/\n\n---\n\n/).flatMap((block): WebSearchResult[] => {
          const field = (name: string) => {
            const value = block.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "m"))?.[1]?.trim()
            return value && value !== "N/A" ? value : undefined
          }
          const url = field("URL")
          if (!url) return []
          const title = field("Title")
          const publishDate = field("Published")
          const content = block.match(/^(?:Highlights|Text):[ \t]*\n?([\s\S]*)$/m)?.[1]?.trim()
          return [
            {
              url: validPublicURL(url),
              ...(title ? { title } : {}),
              ...(publishDate ? { publishDate } : {}),
              excerpts: content ? [content] : [],
            },
          ]
        })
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
          this.#exaUrl,
          "web_fetch_exa",
          { urls: [url], maxCharacters: EXA_READ_CHARS },
          options.signal,
        )
        // Exa answers a page as "# Title", a "URL:" line, then its markdown.
        const [, title, page, content] = text.match(/^#\s*(.*)\nURL:\s*(\S+)\s*\n([\s\S]*)$/) ?? []
        if (!page || !content?.trim())
          return {
            results: [],
            errors: [{ url, type: "fetch_failed", content: text }],
            warnings: [],
          }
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
    return parseJson(await this.#call(this.#parallelUrl, name, args, signal), "Parallel MCP result")
  }

  /** One JSON-RPC tool call; returns the result's first text content. */
  async #call(url: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const service = url === this.#exaUrl ? "Exa" : "Parallel"
    const response = await this.#fetch(url, {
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
      throw refusal(`${service} request failed with HTTP ${response.status}: ${detail}`, {
        limited: response.status === 429,
      })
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
      throw refusal(cleanUnknown(envelope.error.message) ?? `${service} MCP request failed.`)
    const result = envelope.result
    if (!isRecord(result)) throw new Error(`${service} MCP response was missing a result.`)
    const text = Array.isArray(result.content)
      ? result.content
          .map((item) => (isRecord(item) ? cleanUnknown(item.text) : undefined))
          .find(Boolean)
      : undefined
    if (result.isError === true) throw refusal(text ?? `${service} MCP tool returned an error.`)
    if (!text) throw new Error(`${service} MCP response was missing text content.`)
    return text
  }
}

/** A refusal for a free tier's rate limit, which rests Exa. */
class RateLimitError extends Error {}

/** A failure the server reported: HTTP 429, or a message that names a rate limit, is a refusal. */
function refusal(message: string, options: { limited?: boolean } = {}) {
  return options.limited || /rate[ -]?limit/i.test(message)
    ? new RateLimitError(message)
    : new Error(message)
}

function mcpURL(value: string, label: string) {
  const url = parseURL(value, label)
  const localHTTP =
    url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  if (url.protocol !== "https:" && !localHTTP) throw new Error(`${label} must use HTTPS.`)
  url.search = ""
  url.hash = ""
  return url.toString()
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
  const url = parseURL(value, "Web URL")
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Web URL must use HTTP or HTTPS.")
  return url.toString()
}

function parseURL(value: string, label: string) {
  const trimmed = required(value, label)
  try {
    return new URL(trimmed)
  } catch {
    throw new Error(`${label} is invalid.`)
  }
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
