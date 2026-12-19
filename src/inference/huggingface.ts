import {
  ADDED_MODEL_PREFIX,
  type LocalAttentionSpec,
  type LocalGgufFile,
  type LocalModelSpec,
} from "./local-catalog.js"

export const HUB = "https://huggingface.co"
/** The header is read in growing ranges until it holds the geometry; past this it gives up. */
const HEADER_LIMIT_BYTES = 64 * 1024 ** 2
const GGUF_MAGIC = 0x46554747 // "GGUF", little-endian
/** Split files are numbered `-00001-of-00003`; the first holds the metadata. */
const SPLIT_SUFFIX = /-\d{5}-of-\d{5}$/
/** The quantization in a file's name, e.g. `Q4_K_M`, `UD-IQ3_XXS`, or `BF16`. */
const QUANT = /(?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|T?Q\d_\d|BF16|F16|F32|MXFP4(?:_MOE)?)$/i
/** Projector quantizations by preference: small first, then the common full precisions. */
const PROJECTOR_PREFERENCE = ["Q8_0", "F16", "BF16", "F32"]

/** Recommendations come from llama.cpp's own ggml-org and Unsloth, the busiest converter. */
export const HUB_PUBLISHERS = ["unsloth", "ggml-org"]

/** A repository a search found, with what Hugging Face reads from its GGUF files. */
export type HubRepo = {
  id: string
  downloads: number
  likes: number
  /** Hugging Face's measure of recent attention, which orders the trending list. */
  trending: number
  /**
   * The size its name states (`35B`), else Hugging Face's count from a GGUF file, which may
   * include a projector or draft layers; absent when neither is known.
   */
  parameters?: number
  contextLength?: number
  supportsImageInput: boolean
  /** Whether its chat template takes tools; absent when Hugging Face reports none. */
  templateTakesTools?: boolean
}

/**
 * A repository's GGUF quantizations at one commit, each as the model Otis would run, and whether
 * the chat template its metadata carries takes tools (undefined when it carries none).
 */
export type HubModel = { repo: string; quants: LocalModelSpec[]; templateTakesTools?: boolean }

type HubOptions = { env?: NodeJS.ProcessEnv; fetch?: typeof fetch }

/** `owner/name` from a repository id, `hf.co/` name, or Hugging Face link; none for other text. */
export function hubRepo(input: string) {
  const repo =
    /^(?:https?:\/\/)?(?:huggingface\.co\/|hf\.co\/)?([\w.-]+\/[\w.-]+?)(?:[/:?#].*)?$/.exec(
      input.trim(),
    )?.[1]
  // A name of dots alone would walk the API's path instead of naming a repository.
  return repo && !/(^|\/)\.+(\/|$)/.test(repo) ? repo : undefined
}

/** A repository's model, without its publisher or GGUF suffix: `Ornith-9B`. */
export function hubName(repo: string) {
  return repo.slice(repo.indexOf("/") + 1).replace(/[-_.]GGUF$/i, "")
}

/**
 * GGUF repositories a query or link names, most downloaded first; without one, the most talked
 * about now. An author narrows either to one publisher.
 */
export async function searchHubModels(
  filter: { query?: string; author?: string; limit?: number },
  options: HubOptions = {},
) {
  const query = filter.query?.trim()
  const params = new URLSearchParams({
    ...(query ? { search: hubRepo(query) ?? query } : {}),
    ...(filter.author ? { author: filter.author } : {}),
    filter: "gguf",
    sort: query ? "downloads" : "trendingScore",
    direction: "-1",
    limit: String(filter.limit ?? 30),
  })
  for (const field of ["downloads", "likes", "trendingScore", "pipeline_tag", "gguf"])
    params.append("expand[]", field)
  const found = (await (await hub(`/api/models?${params}`, options)).json()) as {
    id: string
    downloads?: number
    likes?: number
    trendingScore?: number
    pipeline_tag?: string
    gguf?: { total?: number; context_length?: number; chat_template?: string }
  }[]
  return found.map(({ id, gguf, ...repo }): HubRepo => {
    const named = /(?:^|[-_])(\d+(?:\.\d+)?)([BM])(?=[-_.]|$)/.exec(id.slice(id.indexOf("/") + 1))
    const counted = gguf?.total && gguf.total >= 1e8 ? gguf.total : undefined
    return {
      id,
      downloads: repo.downloads ?? 0,
      likes: repo.likes ?? 0,
      trending: repo.trendingScore ?? 0,
      parameters: named ? Number(named[1]) * (named[2] === "B" ? 1e9 : 1e6) : counted,
      contextLength: gguf?.context_length,
      supportsImageInput: repo.pipeline_tag === "image-text-to-text",
      templateTakesTools: takesTools(gguf?.chat_template),
    }
  })
}

/** Whether a chat template renders tools; unknown without one. */
function takesTools(template: string | undefined) {
  return template === undefined ? undefined : /\btools\b/.test(template)
}

/**
 * Every quantization a repository publishes, pinned to its current commit and each file's LFS
 * SHA-256. The geometry the fit needs comes from the smallest one's GGUF header, read by range:
 * every quantization of a model shares it.
 */
export async function hubModel(repo: string, options: HubOptions = {}): Promise<HubModel> {
  const info = (await (await hub(`/api/models/${repo}`, options)).json()) as {
    id: string
    sha: string
    gguf?: { chat_template?: string }
  }
  const tree = (await (
    await hub(`/api/models/${info.id}/tree/${info.sha}?recursive=true`, options)
  ).json()) as { type: string; path: string; size: number; lfs?: { oid: string } }[]
  const files = tree.flatMap(({ type, path, size, lfs }): LocalGgufFile[] =>
    type === "file" && lfs && path.endsWith(".gguf") ? [{ name: path, size, sha256: lfs.oid }] : [],
  )
  const base = (file: LocalGgufFile) => file.name.slice(file.name.lastIndexOf("/") + 1)
  const preference = (file: LocalGgufFile) => {
    const index = PROJECTOR_PREFERENCE.findIndex((quant) =>
      base(file).toUpperCase().includes(quant),
    )
    return index < 0 ? PROJECTOR_PREFERENCE.length : index
  }
  // A projector names itself anywhere in its name, as `Model-mmproj-Q8_0.gguf` does.
  const projector = (file: LocalGgufFile) => /mmproj/i.test(base(file))
  const mmproj = files
    .filter(projector)
    .sort((a, b) => preference(a) - preference(b) || a.size - b.size)[0]
  // A quantization is its files without the split numbering. Draft models for speculative
  // decoding and importance matrices ride along in some repositories; they are not models.
  const stems = new Map<string, LocalGgufFile[]>()
  for (const file of files) {
    if (projector(file) || /^mtp-|imatrix/i.test(base(file))) continue
    const stem = file.name.slice(0, -".gguf".length).replace(SPLIT_SUFFIX, "")
    stems.set(stem, [...(stems.get(stem) ?? []), file])
  }
  if (!stems.size) throw new Error(`${info.id} publishes no GGUF model files.`)
  const packings = [...stems]
    .map(([stem, parts]) => ({
      stem,
      parts: parts.sort((a, b) => a.name.localeCompare(b.name)) as [
        LocalGgufFile,
        ...LocalGgufFile[],
      ],
      size: parts.reduce((total, file) => total + file.size, 0),
    }))
    .sort((a, b) => a.size - b.size)

  // The smallest packing's GGUF header, read by range: a megabyte first, four times more until it
  // holds the geometry, since a tokenizer's vocabulary can take several. Of its metadata, scalars
  // and numeric arrays are kept in full, and of a string array (a vocabulary) only its length.
  const file = packings[0].parts[0].name
  const metadata = new Map<string, unknown>()
  const get = (key: string) => metadata.get(`${metadata.get("general.architecture")}.${key}`)
  const decoder = new TextDecoder()
  for (let bytes = 1024 ** 2; ; bytes *= 4) {
    const response = await hub(`/${info.id}/resolve/${info.sha}/${file}`, options, {
      range: `bytes=0-${bytes - 1}`,
    })
    // A server that ignores the range would send the whole file, however large.
    if (response.status !== 206) {
      await response.body?.cancel()
      throw new Error("Hugging Face sent the whole model instead of its header.")
    }
    const buffer = new Uint8Array(await response.arrayBuffer())
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    let at = 0
    const take = (length: number) => {
      const start = at
      at += length
      if (at > buffer.byteLength) throw TRUNCATED
      return start
    }
    const u64 = () => Number(view.getBigUint64(take(8), true))
    const text = () => {
      const length = u64()
      const start = take(length)
      return decoder.decode(buffer.subarray(start, start + length))
    }
    const value = (type: number): unknown => {
      switch (type) {
        case 0:
          return view.getUint8(take(1))
        case 1:
          return view.getInt8(take(1))
        case 2:
          return view.getUint16(take(2), true)
        case 3:
          return view.getInt16(take(2), true)
        case 4:
          return view.getUint32(take(4), true)
        case 5:
          return view.getInt32(take(4), true)
        case 6:
          return view.getFloat32(take(4), true)
        case 7:
          return view.getUint8(take(1)) !== 0
        case 8:
          return text()
        case 10:
          return u64()
        case 11:
          return Number(view.getBigInt64(take(8), true))
        case 12:
          return view.getFloat64(take(8), true)
        default:
          throw new Error(`The GGUF header holds a value of unknown type ${type}.`)
      }
    }
    metadata.clear()
    try {
      if (view.getUint32(take(4), true) !== GGUF_MAGIC || view.getUint32(take(4), true) < 2)
        throw new Error("The file is not a GGUF model Otis can read.")
      take(8) // tensor count
      for (let count = u64(); count > 0; count -= 1) {
        const key = text()
        const type = view.getUint32(take(4), true)
        if (type !== 9) {
          metadata.set(key, value(type))
          continue
        }
        const itemType = view.getUint32(take(4), true)
        const length = u64()
        if (itemType !== 8) {
          metadata.set(
            key,
            Array.from({ length }, () => value(itemType)),
          )
          continue
        }
        metadata.set(key, length)
        for (let index = 0; index < length; index += 1) take(u64())
      }
    } catch (error) {
      if (error !== TRUNCATED) throw error
    }
    const has = (key: string) => get(key) !== undefined
    // Without the head count every layer would look cacheless, and the fit far too generous.
    const vocabulary = has("vocab_size") || metadata.has("tokenizer.ggml.tokens")
    const shape = ["block_count", "embedding_length", "context_length", "attention.head_count"]
    if (vocabulary && shape.every(has)) break
    if (buffer.byteLength < bytes || bytes >= HEADER_LIMIT_BYTES)
      throw new Error(`Otis could not read the model's architecture from ${file}.`)
  }

  // What the fit needs from it, as llama.cpp reads it: the layers that keep a KV cache (recurrent
  // layers keep fixed state), their key and value widths, which slide over a window, or the
  // compressed latent MLA caches. A sliding window whose layers the header does not name counts
  // as full attention, so the estimate errs high.
  const number = (key: string) => {
    const found = get(key)
    return typeof found === "number" ? found : undefined
  }
  const perLayer = (key: string) => {
    const found = get(key)
    return (layer: number) =>
      (Array.isArray(found) ? found[layer] : found) as number | boolean | undefined
  }
  const layers = number("block_count") as number
  const hiddenSize = number("embedding_length") as number
  const heads = perLayer("attention.head_count")
  const kvHeads = perLayer("attention.head_count_kv")
  const swaPattern = get("attention.sliding_window_pattern")
  const window = number("attention.sliding_window")
  const interval = number("full_attention_interval")
  const loraRank = number("attention.kv_lora_rank")
  const groups = new Map<string, { layers: number; bytes: number; window?: number }>()
  for (let layer = 0; layer < layers; layer += 1) {
    if (interval && (layer + 1) % interval !== 0) continue
    const headCount = Number(heads(layer) ?? 0)
    const kv = Number(kvHeads(layer) ?? headCount)
    if (!kv) continue
    const sliding =
      Boolean(window) &&
      (Array.isArray(swaPattern)
        ? swaPattern[layer] === true
        : typeof swaPattern === "number" && (layer + 1) % swaPattern !== 0)
    const width = (key: string) =>
      number(`${key}${sliding ? "_swa" : ""}`) ?? number(key) ?? hiddenSize / headCount
    const bytes = loraRank
      ? (loraRank + (number("rope.dimension_count") ?? 0)) * 2
      : kv * (width("attention.key_length") + width("attention.value_length")) * 2
    const key = `${bytes}:${sliding ? window : ""}`
    const group = groups.get(key) ?? { layers: 0, bytes, ...(sliding ? { window } : {}) }
    group.layers += 1
    groups.set(key, group)
  }
  const geometry = {
    nativeContextLength: number("context_length") as number,
    attention: {
      groups: [...groups.values()].map(({ layers, bytes, window }) => ({
        layers,
        bytesPerTokenPerLayer: bytes,
        ...(window === undefined ? {} : { window }),
      })),
    } satisfies LocalAttentionSpec,
    vocabSize: number("vocab_size") ?? (metadata.get("tokenizer.ggml.tokens") as number),
    hiddenSize,
  }

  const name = hubName(info.id)
  const labels = packings.map(
    ({ stem }) => QUANT.exec(stem)?.[0] ?? stem.slice(stem.lastIndexOf("/") + 1),
  )
  const quants = packings.map(({ stem, parts }, index): LocalModelSpec => {
    const label = labels[index]
    // Two files whose names end in the same quantization keep their own names apart.
    const quant = labels.indexOf(label) === labels.lastIndexOf(label) ? label : stem
    return {
      id: `${ADDED_MODEL_PREFIX}${info.id}:${quant}`,
      displayName: name,
      sourceModel: info.id,
      ggufRepo: info.id,
      ggufRevision: info.sha,
      ggufFiles: parts,
      ...(mmproj ? { mmproj } : {}),
      quant,
      supportsImageInput: mmproj !== undefined,
      ...geometry,
    }
  })
  return { repo: info.id, quants, templateTakesTools: takesTools(info.gguf?.chat_template) }
}

/** The commit a repository is at now, one small request to tell whether anything changed. */
export async function hubCommit(repo: string, options: HubOptions = {}) {
  return ((await (await hub(`/api/models/${repo}`, options)).json()) as { sha: string }).sha
}

/** What every request to Hugging Face carries, a token among it when the environment sets one. */
export function hubHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const token = env.HF_TOKEN?.trim() || env.HUGGING_FACE_HUB_TOKEN?.trim()
  return { "user-agent": "otis", ...(token ? { authorization: `Bearer ${token}` } : {}) }
}

async function hub(path: string, options: HubOptions, headers: Record<string, string> = {}) {
  const response = await (options.fetch ?? fetch)(`${HUB}${path}`, {
    headers: { ...hubHeaders(options.env ?? process.env), ...headers },
    redirect: "follow",
  })
  // Hugging Face answers 401 for a repository that does not exist as well as a gated one, and
  // for any repository when the token is expired.
  if (response.status === 401 || response.status === 403 || response.status === 404)
    throw new Error(
      "Hugging Face has no public model by that name. A gated or private one needs HF_TOKEN set " +
        "to a token that can read it; a token set but expired fails for every model.",
    )
  if (!response.ok) throw new Error(`Hugging Face could not answer (HTTP ${response.status}).`)
  return response
}

/** Thrown where a header's range ends; what was read before it stands. */
const TRUNCATED = Symbol("truncated")
