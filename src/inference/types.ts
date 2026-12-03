export type ChatToolCall = {
  id: string
  name: string
  arguments: string
}

export type OpenAICompatibleReasoningField = "reasoning_content" | "reasoning" | "reasoning_text"

export type ReasoningContentPart = {
  type: "reasoning"
  text: string
  field: OpenAICompatibleReasoningField
  /**
   * Otis-owned identity and timing metadata. Optional for sessions created before reasoning
   * traces were introduced.
   */
  id?: string
  startedAt?: string
  endedAt?: string
}

/**
 * OpenRouter's structured reasoning (`reasoning_details`): text, summary, or encrypted blocks some
 * models sign. They go back unmodified, in order, so the model can continue its reasoning across
 * tool calls; any other provider is sent none.
 */
export type ReasoningDetailsContentPart = {
  type: "reasoning_details"
  details: Record<string, unknown>[]
}

export type AssistantContentPart =
  | { type: "text"; text: string }
  | ReasoningContentPart
  | ReasoningDetailsContentPart
  | { type: "tool_call"; toolCall: ChatToolCall }

export type ImageMimeType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/bmp"
  | "image/tiff"
  | "image/x-portable-pixmap"

export type ImageContentPart = {
  type: "image"
  data: string
  mimeType: ImageMimeType
  name: string
  sizeBytes: number
}

export type DocumentKind = "text" | "pdf" | "docx"

/**
 * An immutable source document plus the text Otis derived from it for model context.
 * Keeping the source bytes and content hash makes the attachment usable by future
 * document editors and Canvas renderers without reconstructing it from flattened text.
 */
export type DocumentContentPart = {
  type: "document"
  kind: DocumentKind
  /**
   * Base64 source bytes for local persistence and future artifact rendering; provider adapters
   * must not serialize it.
   */
  data: string
  extractedText: string
  mimeType: string
  name: string
  sizeBytes: number
  sha256: string
  truncated: boolean
  pageCount?: number
}

export type AttachmentContentPart = ImageContentPart | DocumentContentPart
/** A skill the user ran by name: the model reads its instructions, the transcript the command. */
export type SkillContentPart = {
  type: "skill"
  name: string
  arguments: string
  instructions: string
}
export type UserContentPart =
  | { type: "text"; text: string }
  | SkillContentPart
  | AttachmentContentPart
export type UserChatMessage = { role: "user"; content: string | UserContentPart[] }

export type ChatMessage =
  | UserChatMessage
  | { role: "assistant"; content: AssistantContentPart[] }
  | { role: "tool"; toolCallId: string; content: string }

export type ToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type TokenUsage = {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /**
   * Prompt tokens the server reused from its prefix cache, out of `promptTokens`. Absent when
   * the server does not report it, as Ollama and some Together models do not.
   */
  cachedPromptTokens?: number
}

/**
 * Usage summed over requests. Only the requests whose server reported a cached count say how
 * much of their input was cached, so `cacheReportedPromptTokens` are the prompt tokens those
 * requests had: the cache hit rate is `cachedPromptTokens` out of them, and the rest of
 * `promptTokens` has no cache data.
 */
export type UsageTotals = TokenUsage & {
  cachedPromptTokens: number
  cacheReportedPromptTokens: number
}

/** A session's recorded usage: the latest request, and every request summed. */
export type SessionUsage = {
  last: TokenUsage | null
  total: UsageTotals
}

export function emptyUsage(): UsageTotals {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    cacheReportedPromptTokens: 0,
  }
}

export function addUsage(total: UsageTotals, usage: TokenUsage): UsageTotals {
  const reported = usage.cachedPromptTokens !== undefined
  return {
    promptTokens: total.promptTokens + usage.promptTokens,
    completionTokens: total.completionTokens + usage.completionTokens,
    totalTokens: total.totalTokens + usage.totalTokens,
    cachedPromptTokens: total.cachedPromptTokens + (usage.cachedPromptTokens ?? 0),
    cacheReportedPromptTokens:
      total.cacheReportedPromptTokens + (reported ? usage.promptTokens : 0),
  }
}

export type ChatStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string; field: OpenAICompatibleReasoningField }
  | { type: "reasoning_details"; details: Record<string, unknown>[] }
  | { type: "tool_call"; toolCall: ChatToolCall }
  | { type: "usage"; usage: TokenUsage }
  | { type: "finish"; reason: string }

export type ReasoningTraceEvent =
  | {
      type: "reasoning"
      phase: "start"
      reasoningId: string
      field: OpenAICompatibleReasoningField
      startedAt: string
    }
  | { type: "reasoning"; phase: "delta"; reasoningId: string; text: string }
  | { type: "reasoning"; phase: "end"; reasoningId: string; endedAt: string; durationMs: number }

export type ContextFile = {
  path: string
  content: string
}

/** In the order Otis lists them: OpenRouter first, since its one key reaches the most models. */
export const HOSTED_PROVIDERS = [
  "openrouter",
  "fireworks",
  "together",
  "baseten",
  "primeintellect",
  "river",
] as const
export type HostedProvider = (typeof HOSTED_PROVIDERS)[number]
/**
 * User-managed OpenAI-compatible servers on loopback: oMLX, and any other engine the user runs.
 * Their settings keys in the config file are these ids.
 */
export const SERVER_PROVIDERS = ["omlx", "custom"] as const
export type ServerProvider = (typeof SERVER_PROVIDERS)[number]
export const SERVER_INFO: Record<ServerProvider, { name: string; defaultEndpoint: string }> = {
  omlx: { name: "oMLX", defaultEndpoint: "http://127.0.0.1:8000" },
  custom: { name: "Custom server", defaultEndpoint: "http://127.0.0.1:8080" },
}
/** A server's address and key; a model and context limit stand in for what it does not report. */
export type ServerSettings = {
  baseURL: string
  apiKey?: string
  model?: string
  contextLength?: number
}
export type ModelProvider = HostedProvider | "local" | "pair" | ServerProvider
export type PairEngine = "ollama" | "lmstudio"

/** One saved key per hosted provider; a missing entry means that provider is not set up. */
export type HostedApiKeys = Partial<Record<HostedProvider, string>>

/**
 * What a provider documents about prompts and outputs: `zero` keeps none by default, `optIn`
 * stores them until zero data retention is switched on in the account, `unknown` publishes no
 * inference retention terms. Sources are listed in docs/data-and-privacy.md.
 */
export type DataRetention = "zero" | "optIn" | "unknown"

/**
 * What a hosted provider is called, where its key and OpenAI-compatible endpoint live, the field
 * its models stream reasoning in, which is the only one it takes back in a later turn, and its
 * documented data retention.
 */
export const HOSTED_PROVIDER_INFO: Record<
  HostedProvider,
  {
    name: string
    keyEnv: string
    keyURL: string
    inferenceURL: string
    modelsURL: string
    reasoningField: OpenAICompatibleReasoningField
    dataRetention: DataRetention
  }
> = {
  fireworks: {
    name: "Fireworks AI",
    keyEnv: "FIREWORKS_API_KEY",
    keyURL: "https://app.fireworks.ai/api-keys",
    inferenceURL: "https://api.fireworks.ai/inference/v1/chat/completions",
    modelsURL: "https://api.fireworks.ai/v1/accounts/fireworks/models",
    reasoningField: "reasoning_content",
    dataRetention: "zero",
  },
  together: {
    name: "Together AI",
    keyEnv: "TOGETHER_API_KEY",
    keyURL: "https://api.together.ai/settings/projects/~current/api-keys",
    inferenceURL: "https://api.together.xyz/v1/chat/completions",
    modelsURL: "https://api.together.xyz/v1/models",
    reasoningField: "reasoning",
    dataRetention: "optIn",
  },
  baseten: {
    name: "Baseten",
    keyEnv: "BASETEN_API_KEY",
    keyURL: "https://app.baseten.co/settings/api_keys",
    inferenceURL: "https://inference.baseten.co/v1/chat/completions",
    modelsURL: "https://inference.baseten.co/v1/models",
    reasoningField: "reasoning_content",
    dataRetention: "zero",
  },
  primeintellect: {
    name: "Prime Intellect",
    keyEnv: "PRIME_API_KEY",
    keyURL: "https://app.primeintellect.ai/dashboard/tokens",
    inferenceURL: "https://api.pinference.ai/api/v1/chat/completions",
    modelsURL: "https://api.pinference.ai/api/v1/models",
    reasoningField: "reasoning",
    dataRetention: "unknown",
  },
  river: {
    name: "River AI",
    keyEnv: "RIVER_API_KEY",
    keyURL: "https://console.river.ai/keys",
    inferenceURL: "https://api.river.ai/v1/chat/completions",
    modelsURL: "https://api.river.ai/v1/models",
    reasoningField: "reasoning_content",
    dataRetention: "zero",
  },
  // Otis asks OpenRouter for zero-data-retention endpoints only, in the catalog and per request.
  openrouter: {
    name: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    keyURL: "https://openrouter.ai/settings/keys",
    inferenceURL: "https://openrouter.ai/api/v1/chat/completions",
    modelsURL: "https://openrouter.ai/api/v1/models",
    reasoningField: "reasoning",
    dataRetention: "zero",
  },
}

const MODEL_PROVIDERS = [...HOSTED_PROVIDERS, "local", "pair", ...SERVER_PROVIDERS] as const

export function isModelProvider(value: unknown): value is ModelProvider {
  return MODEL_PROVIDERS.some((provider) => provider === value)
}

export function isServerProvider(value: unknown): value is ServerProvider {
  return SERVER_PROVIDERS.some((provider) => provider === value)
}

export function isHostedProvider(value: unknown): value is HostedProvider {
  return HOSTED_PROVIDERS.some((provider) => provider === value)
}

type SharedModelFields = {
  id: string
  displayName: string
  contextLength?: number
  supportsImageInput: boolean
}

export type HostedModel = SharedModelFields & {
  provider: HostedProvider
  /** When the provider's list says the model was released (`created`), in Unix seconds. */
  releasedAt?: number
  /** The provider's own description of the model, where its list carries one. */
  description?: string
  /** The most tokens one reply may run to, where the provider says. */
  maxOutputTokens?: number
  /** Whether the model thinks before it answers, from providers that say either way. */
  reasoning?: boolean
  /** US dollars per million input and output tokens, where the provider lists prices. */
  price?: { input: number; output: number }
  /** OpenRouter's dated slug for the model, by which its benchmarks name it. */
  canonicalSlug?: string
}

/**
 * One model across providers, from its id: the last part, lowercased, with Fireworks' "5p3" read
 * as 5.3, a fast or flex tier and OpenRouter's free variant folded in, and punctuation dropped.
 */
export function scoreKey(id: string): string {
  return (id.split("/").at(-1) ?? id)
    .toLowerCase()
    .replace(/(?<=\d)p(?=\d)/g, ".")
    .replace(/[-_:](?:fast|flex|free)$/, "")
    .replace(/[^a-z0-9]/g, "")
}

/**
 * Scores from OpenRouter's benchmarks, by scoreKey, so each provider's copy of a model finds them:
 * Artificial Analysis' Intelligence Index, OpenRouter's own GPQA Diamond accuracy (0 to 1) with
 * what one question cost on average, in US dollars, and a score per area of work (see SCORE_AREAS).
 */
export type ModelScores = Record<
  string,
  {
    intelligence?: number
    gpqa?: { accuracy: number; costPerTask: number }
    areas?: Partial<Record<ScoreArea, number>>
  }
>

/**
 * The areas of work a model can be best at, each from the benchmark field that scores it: an
 * Artificial Analysis index, or a Design Arena category's Elo rating. Scores compare only within
 * an area.
 */
export const SCORE_AREAS = {
  websites: { source: "design-arena", field: "website" },
  ui: { source: "design-arena", field: "uicomponent" },
  games: { source: "design-arena", field: "gamedev" },
  dataviz: { source: "design-arena", field: "dataviz" },
  "3d": { source: "design-arena", field: "3d" },
  svg: { source: "design-arena", field: "svg" },
  engineering: { source: "artificial-analysis", field: "engineering_index" },
  legal: { source: "artificial-analysis", field: "legal_index" },
  finance: { source: "artificial-analysis", field: "finance_and_accounting_index" },
  healthcare: { source: "artificial-analysis", field: "healthcare_and_medical_index" },
  economics: { source: "artificial-analysis", field: "economics_index" },
  strategy: { source: "artificial-analysis", field: "strategy_and_ops_index" },
  cyber: { source: "artificial-analysis", field: "cyber_index" },
  multilingual: { source: "artificial-analysis", field: "multilingual_index" },
} as const
export type ScoreArea = keyof typeof SCORE_AREAS

export type FireworksModel = HostedModel & { provider: "fireworks" }

export type LocalCatalogModel = {
  provider: "local"
  id: string
  displayName: string
  contextLength: number
  supportsImageInput: boolean
}

export type PairCatalogModel = {
  provider: "pair"
  id: string
  displayName: string
  baseURL: string
  engine: PairEngine
  /** Model-architecture maximum; display metadata, never a PAIR runtime budget. */
  nativeContextLength?: number
  quantization?: string
  supportsImageInput: boolean
}

export type ServerCatalogModel = SharedModelFields & {
  provider: ServerProvider
  baseURL: string
}

export type CatalogModel = HostedModel | LocalCatalogModel | PairCatalogModel | ServerCatalogModel

export function isHostedModel(model: CatalogModel): model is HostedModel {
  return isHostedProvider(model.provider)
}

export function isServerCatalogModel(model: CatalogModel): model is ServerCatalogModel {
  return isServerProvider(model.provider)
}

export function isLocalCatalogModel(model: CatalogModel): model is LocalCatalogModel {
  return model.provider === "local"
}

export function isPairCatalogModel(model: CatalogModel): model is PairCatalogModel {
  return model.provider === "pair"
}

export type InferenceClient = {
  readonly model: string
  /**
   * Counts the fully formatted request without running inference, when supported by the
   * serving endpoint.
   */
  countTokens?(options: StreamChatOptions): Promise<number>
  streamChat(options: StreamChatOptions): AsyncGenerator<ChatStreamEvent>
  /** One reply without tools, as its text with surrounding whitespace trimmed. */
  complete(messages: ChatMessage[], options?: CompleteOptions): Promise<string>
}

/** Presentation formats the active adapter can render natively. */
export type OutputCapabilities = {
  mermaid?: boolean
  /** TeX math in Markdown documents opened in Canvas. */
  math?: boolean
}

/** A memory scope's `MEMORY.md`: the entry point of its Agent Memory Repo, short by its rule. */
export type MemoryIndex = { scope: "workspace" | "global"; content: string }

export type StreamChatOptions = {
  messages: ChatMessage[]
  /** Replaces the working agent instructions for internal tasks such as compaction. */
  systemPrompt?: string
  tools?: ToolDefinition[]
  projectContext?: ContextFile[]
  memory?: readonly MemoryIndex[]
  signal?: AbortSignal
  now?: Date
  skills?: readonly import("../skills/catalog.js").Skill[]
  outputCapabilities?: OutputCapabilities
  /** Spend as little on reasoning as the model allows, e.g. for a summary that must fit. */
  minimalReasoning?: boolean
  /**
   * The session the request serves. Providers that cache prompts per replica route by it, as
   * Fireworks' and Baseten's `x-session-affinity` header or Together's `prompt_cache_key`, so a
   * conversation keeps hitting its own cache.
   */
  sessionId?: string
}

export type CompleteOptions = Pick<
  StreamChatOptions,
  "systemPrompt" | "projectContext" | "signal" | "sessionId"
> & { onUsage?: (usage: TokenUsage) => void | Promise<void> }

export type HostedClientConfig = {
  provider: HostedProvider
  apiKey: string
  model: string
  /** Sent as `X-Prime-Team-ID`: Prime Intellect bills this team's wallet, not the key owner's. */
  teamId?: string
  fetch?: typeof fetch
  inferenceURL?: string
  /** Abandon a request whose response stays silent this long; every chunk restarts the clock. */
  idleTimeoutMs?: number
}

export type LocalClientConfig = {
  model: string
  inferenceURL: string
  fetch?: typeof fetch
  apiKey?: string
  idleTimeoutMs?: number
}

/**
 * The servers a platform can connect to: oMLX runs on macOS only; every platform can name its own
 * OpenAI-compatible one. Safe to import in UI adapters.
 */
export function serverProviders(platform: string | undefined): ServerProvider[] {
  return SERVER_PROVIDERS.filter((provider) => provider !== "omlx" || platform === "darwin")
}

/** One tab per local server a desktop form offers: the PAIR engines, then the platform's servers. */
export type LocalServerTab = "ollama" | "lmStudio" | ServerProvider
export function localServerTabs(platform: string | undefined): [LocalServerTab, string][] {
  return [
    ["ollama", "Ollama"],
    ["lmStudio", "LM Studio"],
    ...serverProviders(platform).map((p): [LocalServerTab, string] => [p, SERVER_INFO[p].name]),
  ]
}

/** A setup form's fields for the servers a platform offers: saved settings, else the default. */
export function serverFormInputs(
  platform: string | undefined,
  saved: Partial<
    Record<ServerProvider, { baseURL: string; model?: string; contextLength?: number }>
  >,
) {
  const inputs: Partial<
    Record<ServerProvider, { baseURL: string; model: string; contextLength: string }>
  > = {}
  for (const provider of serverProviders(platform)) {
    const server = saved[provider]
    inputs[provider] = {
      baseURL: server?.baseURL ?? SERVER_INFO[provider].defaultEndpoint,
      model: server?.model ?? "",
      contextLength: server?.contextLength?.toString() ?? "",
    }
  }
  return inputs
}

export function localServerNames(platform: string | undefined): string[] {
  return localServerTabs(platform).map(([tab, name]) =>
    tab === "custom" ? "any OpenAI-compatible server" : name,
  )
}

export const MAX_IMAGES_PER_REQUEST = 30
export const MAX_BASE64_IMAGE_BYTES = 10_000_000
export const MAX_RAW_IMAGE_BYTES = Math.floor(((MAX_BASE64_IMAGE_BYTES - 1) * 3) / 4)

export const SUPPORTED_IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".ppm",
] as const

export function base64EncodedLength(byteLength: number) {
  return 4 * Math.ceil(byteLength / 3)
}
