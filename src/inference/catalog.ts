import { inferenceResponseError, isRecord, positiveInteger } from "./errors.js"
import { inferenceEndpointURL } from "./openai-compat.js"
import { isFastFireworksModel } from "./serving-path.js"
import {
  type FireworksModel,
  HOSTED_PROVIDER_INFO,
  type HostedModel,
  type HostedProvider,
  type ModelScores,
  SCORE_AREAS,
  type ScoreArea,
  scoreKey,
} from "./types.js"

const DEFAULT_FIREWORKS_INFERENCE_MODELS_URL = "https://api.fireworks.ai/inference/v1/models"
const TOOL_CAPABLE_SERVERLESS_FILTER = "supports_serverless=true AND supports_tools=true"
const MAX_MODEL_PAGES = 20

/**
 * A provider's documented function-calling models, where its model list carries no flag. Image
 * input follows each model's documented modalities; a context length fills in what the list omits.
 */
type CuratedModels = Record<string, { supportsImageInput: boolean; contextLength?: number }>
/** The serverless chat models Together's function-calling documentation names. */
const TOGETHER_TOOL_MODELS: CuratedModels = {
  "thinkingmachines/Inkling": { supportsImageInput: true },
  "MiniMaxAI/MiniMax-M3": { supportsImageInput: true },
  "Qwen/Qwen3.5-9B": { supportsImageInput: true },
  "moonshotai/Kimi-K3": { supportsImageInput: true },
  "zai-org/GLM-5.3": { supportsImageInput: false },
  "zai-org/GLM-5.3-Flash": { supportsImageInput: true },
  "zai-org/GLM-5.2": { supportsImageInput: false },
  "openai/gpt-oss-120b": { supportsImageInput: false },
  "deepseek-ai/DeepSeek-V4-Flash-0731": { supportsImageInput: false },
  "deepseek-ai/DeepSeek-V4-Pro-0813": { supportsImageInput: false },
  "deepseek-ai/DeepSeek-V4.1-Flash": { supportsImageInput: true },
}
/**
 * River documents function calling, image input and a 1M context for every model it serves;
 * its list carries none of it.
 */
const RIVER_TOOL_MODELS: CuratedModels = {
  "deepseek-ai/DeepSeek-V4.1-Flash": { supportsImageInput: true, contextLength: 1_048_576 },
  "zai-org/GLM-5.3-Flash": { supportsImageInput: true, contextLength: 1_048_576 },
}
/** Each curated provider's models, offered only while its live list still has them. */
const CURATED_TOOL_MODELS: Partial<Record<HostedProvider, CuratedModels>> = {
  together: TOGETHER_TOOL_MODELS,
  river: RIVER_TOOL_MODELS,
}

/** Long enough for a slow link to answer, short enough that a dead one is noticed in time. */
const REACHABILITY_TIMEOUT_MS = 5000

/**
 * Whether a hosted provider answers at all. Any HTTP response counts; a failure to connect, or
 * silence past the timeout, does not. No key is sent and no body is read.
 */
export async function hostedProviderReachable(provider: HostedProvider) {
  try {
    const response = await fetch(HOSTED_PROVIDER_INFO[provider].modelsURL, {
      method: "HEAD",
      signal: AbortSignal.timeout(REACHABILITY_TIMEOUT_MS),
    })
    await response.body?.cancel()
    return true
  } catch {
    return false
  }
}

type ListModelsOptions = {
  fetch?: typeof fetch
  modelsURL?: string
  /** Fireworks' inference-side list, which names the Fast serving paths. */
  inferenceModelsURL?: string
  signal?: AbortSignal
}

/**
 * The tool-capable models a hosted provider serves to this key, sorted by name. Fireworks' catalog
 * states tool support per model, as do Prime Intellect's and OpenRouter's supported parameters
 * and Baseten's supported features; Together's and River's documented function-calling models
 * are kept where their live lists confirm them. OpenRouter lists only models with a
 * zero-data-retention endpoint, the only kind Otis routes to.
 */
export async function listHostedModels(
  provider: HostedProvider,
  apiKey: string,
  options: ListModelsOptions = {},
): Promise<HostedModel[]> {
  const info = HOSTED_PROVIDER_INFO[provider]
  const { name } = info
  const key = apiKey.trim()
  if (!key) throw new Error(`${name} API key is required.`)
  const fetchImpl = options.fetch ?? fetch
  const init = { headers: { authorization: `Bearer ${key}` }, signal: options.signal }
  const modelsURL = inferenceEndpointURL(options.modelsURL ?? info.modelsURL, `${name} models URL`)
  const byName = (left: HostedModel, right: HostedModel) =>
    left.displayName.localeCompare(right.displayName) || left.id.localeCompare(right.id)
  const fetchJson = async (url: string | URL) => {
    const response = await fetchImpl(url, init)
    if (!response.ok) throw await inferenceResponseError(response, name)
    return (await response.json()) as unknown
  }

  if (provider !== "fireworks") {
    const url = new URL(modelsURL)
    if (provider === "openrouter") {
      url.searchParams.set("supported_parameters", "tools")
      url.searchParams.set("zdr", "true")
    }
    const body = await fetchJson(url)
    // Together answers with a bare array; the others with OpenAI's `{ data }` envelope.
    const rows = Array.isArray(body) ? body : isRecord(body) ? body.data : undefined
    if (!Array.isArray(rows)) throw new Error(`${name} models response was invalid.`)
    const models: HostedModel[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!isRecord(row)) continue
      const id = nonEmptyString(row.id)
      if (!id || seen.has(id)) continue
      // Together lists base models under chat ids too; only its chat rows count.
      if (provider === "together" && row.type !== "chat") continue
      const curated = CURATED_TOOL_MODELS[provider]?.[id]
      if (CURATED_TOOL_MODELS[provider] && !curated) continue
      // Baseten flags tools among a model's features; its decision models are not chat models.
      const flags = provider === "baseten" ? row.supported_features : row.supported_parameters
      if (
        (provider === "primeintellect" || provider === "openrouter" || provider === "baseten") &&
        !(Array.isArray(flags) && flags.includes("tools"))
      )
        continue
      // OpenRouter lists batch-only variants (`…:batch`) beside its chat models.
      const endpoints = Array.isArray(row.endpoints) ? row.endpoints : undefined
      if (provider === "openrouter" && endpoints && !endpoints.includes("/api/v1/chat/completions"))
        continue
      seen.add(id)
      const features = Array.isArray(row.supported_features) ? row.supported_features : []
      // Prime Intellect nests a model's input modalities under its specs, OpenRouter under its
      // architecture; Baseten lists them on the row.
      const specs = isRecord(row.specs) ? row.specs : {}
      const modalities = isRecord(specs.modalities) ? specs.modalities : {}
      const architecture = isRecord(row.architecture) ? row.architecture : {}
      const imageInput = [
        modalities.input,
        architecture.input_modalities,
        row.input_modalities,
      ].some((inputs) => Array.isArray(inputs) && inputs.includes("image"))
      const name = nonEmptyString(row.display_name) ?? nonEmptyString(row.name)
      // OpenRouter's list cuts most descriptions off with an ellipsis, mid-sentence or after a
      // whole one; the sentences before the cut stand on their own. A point inside a word ("4.6")
      // ends no sentence. A cut with no whole sentence before it keeps its ellipsis.
      const description = nonEmptyString(row.description)?.replace(
        /(?<=[.!?])(?:\s+(?:[^.!?]|[.!?](?=\S))*?)?(?:\.\.\.|…)$/,
        "",
      )
      const topProvider = isRecord(row.top_provider) ? row.top_provider : {}
      const maxOutputTokens = positiveInteger(
        topProvider.max_completion_tokens ??
          row.max_completion_tokens ??
          row.max_output_tokens ??
          specs.max_output_tokens,
      )
      // OpenRouter and Baseten flag reasoning among a model's parameters or features, Prime
      // Intellect in its specs; the others do not say.
      const reasoning =
        provider === "openrouter" || provider === "baseten"
          ? Array.isArray(flags) && flags.includes("reasoning")
          : typeof specs.supports_reasoning === "boolean"
            ? specs.supports_reasoning
            : undefined
      // OpenRouter and Baseten price per token as decimal strings, Together and Prime Intellect
      // per million tokens; a negative price is OpenRouter's mark for one that varies.
      const pricing = isRecord(row.pricing) ? row.pricing : {}
      const perMillion = (perToken: unknown, million: unknown) =>
        typeof perToken === "string" && perToken.trim() ? Number(perToken) * 1_000_000 : million
      const input = perMillion(pricing.prompt, pricing.input ?? pricing.input_usd_per_mtok)
      const output = perMillion(pricing.completion, pricing.output ?? pricing.output_usd_per_mtok)
      const canonicalSlug =
        provider === "openrouter" ? nonEmptyString(row.canonical_slug) : undefined
      models.push({
        provider,
        id,
        // OpenRouter leads each name with the model's maker ("Anthropic: Claude Opus 5.5"),
        // which the vendor's logo beside the name already shows.
        displayName:
          (provider === "openrouter" ? name?.replace(/^[^:]{1,40}:\s+/, "") : name) ??
          id.split("/").at(-1) ??
          id,
        ...contextLengthField(row.context_length ?? row.context_window ?? curated?.contextLength),
        ...(typeof row.created === "number" && row.created > 0 ? { releasedAt: row.created } : {}),
        supportsImageInput:
          curated?.supportsImageInput ?? (features.includes("vision") || imageInput),
        ...(description ? { description } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(reasoning === undefined ? {} : { reasoning }),
        ...(typeof input === "number" && typeof output === "number" && input >= 0 && output >= 0
          ? { price: { input, output } }
          : {}),
        ...(canonicalSlug ? { canonicalSlug } : {}),
      })
    }
    return models.sort(byName)
  }

  const inferenceURL = inferenceEndpointURL(
    options.inferenceModelsURL ?? DEFAULT_FIREWORKS_INFERENCE_MODELS_URL,
    "Fireworks inference models URL",
  )
  const listServerless = async () => {
    const models: FireworksModel[] = []
    const seenNames = new Set<string>()
    const seenPageTokens = new Set<string>()
    let pageToken: string | undefined
    for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
      const url = new URL(modelsURL)
      url.searchParams.set("pageSize", "200")
      url.searchParams.set("filter", TOOL_CAPABLE_SERVERLESS_FILTER)
      if (pageToken) url.searchParams.set("pageToken", pageToken)
      const body = await fetchJson(url)
      if (!isRecord(body) || !Array.isArray(body.models))
        throw new Error("Fireworks models response was invalid.")
      for (const value of body.models) {
        if (!isRecord(value) || value.supportsServerless !== true || value.supportsTools !== true)
          continue
        const id = nonEmptyString(value.name)
        if (!id || seenNames.has(id)) continue
        seenNames.add(id)
        const description = nonEmptyString(value.description)
        models.push({
          provider: "fireworks",
          id,
          displayName: nonEmptyString(value.displayName) ?? id.split("/").at(-1) ?? id,
          ...contextLengthField(value.contextLength),
          supportsImageInput: value.supportsImageInput === true,
          ...(description ? { description } : {}),
        })
      }
      pageToken = nonEmptyString(body.nextPageToken)
      if (!pageToken) break
      if (seenPageTokens.has(pageToken))
        throw new Error("Fireworks model pagination returned a repeated page token.")
      seenPageTokens.add(pageToken)
    }
    if (pageToken) throw new Error(`Fireworks model catalog exceeded ${MAX_MODEL_PAGES} pages.`)
    return models
  }

  // Fast serving paths are routers over verified catalog models; each tool-capable one is listed
  // as a model of its own. Keep the serverless catalog if this list is unavailable.
  const listFastIds = async () => {
    const ids = new Set<string>()
    try {
      const response = await fetchImpl(inferenceURL, init)
      if (!response.ok) return ids
      const body: unknown = await response.json()
      if (!isRecord(body) || !Array.isArray(body.data)) return ids
      for (const item of body.data) {
        if (!isRecord(item) || item.supports_tools !== true) continue
        const id = nonEmptyString(item.id)
        if (id && isFastFireworksModel(id)) ids.add(id)
      }
    } catch {}
    return ids
  }

  const [models, fastIds] = await Promise.all([listServerless(), listFastIds()])
  const byId = new Map(models.map((model) => [model.id, model]))
  for (const fastId of fastIds) {
    const name = fastId.slice(fastId.lastIndexOf("/") + 1, -"-fast".length)
    const base = byId.get(`accounts/fireworks/models/${name}`)
    if (base) models.push({ ...base, id: fastId, displayName: `${base.displayName} Fast` })
  }
  return models.sort(byName)
}

/**
 * OpenRouter's model scores, by scoreKey: Artificial Analysis' indexes, OpenRouter's own GPQA
 * Diamond runs with their cost per question, and Design Arena's ratings per category. Each query
 * asks for one source; OpenRouter's covers GPQA alone, without its search runs. The benchmarks
 * name a model by canonical slug, which OpenRouter's model list maps to its id.
 */
export async function listModelScores(
  apiKey: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ModelScores> {
  const fetchImpl = options.fetch ?? fetch
  const areas = Object.entries(SCORE_AREAS) as [ScoreArea, (typeof SCORE_AREAS)[ScoreArea]][]
  // The three sources and the model list, fetched at once.
  const [sources, models] = await Promise.all([
    Promise.all(
      [
        "source=artificial-analysis",
        "source=openrouter&benchmark_type=gpqa_diamond",
        "source=design-arena",
      ].map(async (query) => {
        const response = await fetchImpl(`https://openrouter.ai/api/v1/benchmarks?${query}`, {
          headers: { authorization: `Bearer ${apiKey.trim()}` },
          signal: options.signal,
        })
        if (!response.ok) throw await inferenceResponseError(response, "OpenRouter")
        const body: unknown = await response.json()
        if (!isRecord(body) || !Array.isArray(body.data))
          throw new Error("OpenRouter benchmarks response was invalid.")
        return body.data as unknown[]
      }),
    ),
    listHostedModels("openrouter", apiKey, options),
  ])
  const scores: ModelScores = {}
  for (const row of sources.flat()) {
    if (!isRecord(row)) continue
    const slug = nonEmptyString(row.model_permaslug)
    if (!slug) continue
    const score = scores[slug] ?? {}
    const { intelligence_index: intelligence, accuracy, avg_cost_per_task: cost } = row
    if (typeof intelligence === "number") score.intelligence = intelligence
    if (typeof accuracy === "number" && typeof cost === "number" && cost >= 0)
      score.gpqa = { accuracy, costPerTask: cost }
    // An Artificial Analysis row carries every index as a field; a Design Arena row is one
    // category's rating.
    for (const [area, { source, field }] of areas) {
      const value =
        source === "design-arena" ? (row.category === field ? row.elo : undefined) : row[field]
      if (row.source === source && typeof value === "number")
        score.areas = { ...score.areas, [area]: value }
    }
    // Kept only once a row scores the slug.
    if (Object.keys(score).length) scores[slug] = score
  }
  const keyed: ModelScores = {}
  for (const model of models) {
    const score = model.canonicalSlug ? scores[model.canonicalSlug] : undefined
    if (score) keyed[scoreKey(model.id)] = score
  }
  return keyed
}

function contextLengthField(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? { contextLength: value }
    : {}
}

function nonEmptyString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}
