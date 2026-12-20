import { LOCAL_MIN_CONTEXT_LENGTH } from "./context-policy.js"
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
/** The quantization in a file's name, e.g. `Q4_K_M`, `UD-IQ3_XXS`, `NVFP4`, or `BF16`. */
const QUANT = /(?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|T?Q\d_\d|BF16|F16|F32|(?:MX|NV)FP4(?:_MOE)?)$/i
/** Projector quantizations by preference: small first, then the common full precisions. */
const PROJECTOR_PREFERENCE = ["Q8_0", "F16", "BF16", "F32"]
/**
 * Architectures whose per-layer token embedding table llama.cpp's default `--lazy-mode auto`
 * reads on demand once it passes 4 GiB (TENSOR_READ_LAZY in its src/models): downloaded, never
 * resident, as the curated catalog's `lazyBytes`.
 */
const LAZY_ARCHITECTURES = ["gemma4", "qwen4exp", "deepseek41", "hy_v4_flash"]
const LAZY_TENSOR = "per_layer_token_embd.weight"
const LAZY_MIN_BYTES = 4 * 1024 ** 3

/**
 * The official publishers Discover lists and recommends from: llama.cpp's own ggml-org and
 * Unsloth, the busiest converter. A search reaches any repository.
 */
export const HUB_PUBLISHERS = ["unsloth", "ggml-org"]

/** Pipelines of chat models that take what Otis sends, text and images, and of ones taking more. */
const GENERAL_PIPELINES = ["text-generation", "image-text-to-text"]
const SPECIAL_PIPELINES = ["any-to-any", "audio-text-to-text", "video-text-to-text"]

/** A repository a search found, with what Hugging Face reads from its GGUF files. */
export type HubRepo = {
  id: string
  downloads: number
  likes: number
  /** Hugging Face's measure of recent attention, which orders the trending list. */
  trending: number
  /**
   * The size its name states (`35B`), else Hugging Face's count from the GGUF file it read, which
   * may include draft layers; absent when neither is known.
   */
  parameters?: number
  contextLength?: number
  supportsImageInput: boolean
  /** Whether its chat template takes tools; absent when Hugging Face reports none. */
  templateTakesTools?: boolean
  /**
   * What it is for, by its pipeline and tags: a general chat model (an untagged one counts); one
   * for a single field, such as medicine, or that also hears or watches; or none that chats, such
   * as one that draws, transcribes, or embeds, or a decision model, which only scores options.
   */
  use: "general" | "special" | "none"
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
 * A repository's model family, its model without the sizes its name states, active and effective
 * ones too: `qwen3.6` of Qwen3.6-35B-A3B.
 */
export function hubFamily(repo: string) {
  return hubName(repo)
    .replace(/(?:^|[-_])[AE]?\d+(?:\.\d+)?[BM](?=[-_.]|$)/gi, "")
    .toLowerCase()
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
  for (const field of ["downloads", "likes", "trendingScore", "pipeline_tag", "tags", "gguf"])
    params.append("expand[]", field)
  const found = (await (await hub(`/api/models?${params}`, options)).json()) as {
    id: string
    downloads?: number
    likes?: number
    trendingScore?: number
    pipeline_tag?: string
    tags?: string[]
    gguf?: { total?: number; context_length?: number; chat_template?: string }
  }[]
  return found.map(({ id, gguf, pipeline_tag: pipeline, tags = [], ...repo }): HubRepo => {
    const named = /(?:^|[-_])(\d+(?:\.\d+)?)([BM])(?=[-_.]|$)/i.exec(hubName(id))
    // Hugging Face reads one file of a repository, whichever sorts first. One without a context
    // length is a projector, draft, or adapter, whose count says nothing of the model's size.
    const counted = gguf?.context_length ? gguf.total : undefined
    const general = !pipeline || GENERAL_PIPELINES.includes(pipeline)
    const chats = general || SPECIAL_PIPELINES.includes(pipeline)
    return {
      id,
      downloads: repo.downloads ?? 0,
      likes: repo.likes ?? 0,
      trending: repo.trendingScore ?? 0,
      parameters: named ? Number(named[1]) * (/b/i.test(named[2]) ? 1e9 : 1e6) : counted,
      contextLength: gguf?.context_length,
      supportsImageInput: pipeline === "image-text-to-text",
      templateTakesTools: takesTools(gguf?.chat_template),
      use:
        !chats || tags.includes("decision-model")
          ? "none"
          : general && !tags.includes("medical")
            ? "general"
            : "special",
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
  // decoding (MTP, DFlash, EAGLE-3, DSpark, LiLiCorr) and importance matrices ride along in some
  // repositories; they are not models, and a draft, being the smallest file, would lend the fit
  // its geometry.
  const stems = new Map<string, LocalGgufFile[]>()
  for (const file of files) {
    if (projector(file) || /^(?:mtp|dflash|eagle\d*|dspark|lilicorr)-|imatrix/i.test(base(file)))
      continue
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

  // A GGUF header, read by range: a megabyte first, four times more until `enough` holds, or to
  // the end of its tensor table without one, since a tokenizer's vocabulary can take several. Of
  // its metadata, scalars and numeric arrays are kept in full, and of a string array (a
  // vocabulary) only its length; of a tensor, its name and where its data starts.
  const decoder = new TextDecoder()
  type Header = {
    metadata: Map<string, unknown>
    /** Absent when `enough` held before the table was reached. */
    tensors?: { name: string; offset: number }[]
    dataStart?: number
  }
  const header = async (
    file: LocalGgufFile,
    enough?: (metadata: Header["metadata"]) => boolean,
  ): Promise<Header> => {
    for (let bytes = 1024 ** 2; ; bytes *= 4) {
      const response = await hub(`/${info.id}/resolve/${info.sha}/${file.name}`, options, {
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
      const u32 = () => view.getUint32(take(4), true)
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
            return u32()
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
      const metadata = new Map<string, unknown>()
      try {
        if (u32() !== GGUF_MAGIC || u32() < 2)
          throw new Error("The file is not a GGUF model Otis can read.")
        const count = u64()
        for (let entries = u64(); entries > 0; entries -= 1) {
          const key = text()
          const type = u32()
          if (type !== 9) {
            metadata.set(key, value(type))
            continue
          }
          const itemType = u32()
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
        const tensors = Array.from({ length: count }, () => {
          const name = text()
          take(8 * u32() + 4) // dimensions and type
          return { name, offset: u64() }
        })
        const alignment = Number(metadata.get("general.alignment") ?? 32)
        return { metadata, tensors, dataStart: Math.ceil(at / alignment) * alignment }
      } catch (error) {
        if (error !== TRUNCATED) throw error
      }
      if (enough?.(metadata)) return { metadata }
      if (buffer.byteLength < bytes || bytes >= HEADER_LIMIT_BYTES)
        throw new Error(`Otis could not read the model's architecture from ${file.name}.`)
    }
  }

  // The smallest packing's header holds the geometry, and its tensor table the size of a table
  // llama.cpp leaves on disk, for an architecture that has one.
  const [first] = packings[0].parts
  const architecture = (metadata: Map<string, unknown>) =>
    String(metadata.get("general.architecture"))
  const geometryIn = (metadata: Map<string, unknown>) => {
    const has = (key: string) => metadata.has(`${architecture(metadata)}.${key}`)
    // Without the head count every layer would look cacheless, and the fit far too generous.
    const vocabulary = has("vocab_size") || metadata.has("tokenizer.ggml.tokens")
    const shape = ["block_count", "embedding_length", "context_length", "attention.head_count"]
    return vocabulary && shape.every(has)
  }
  const read = await header(
    first,
    (metadata) => geometryIn(metadata) && !LAZY_ARCHITECTURES.includes(architecture(metadata)),
  )
  const { metadata } = read
  if (!geometryIn(metadata))
    throw new Error(`Otis could not read the model's architecture from ${first.name}.`)
  const get = (key: string) => metadata.get(`${architecture(metadata)}.${key}`)

  // The table runs to the next tensor's data, or its part's end, in whichever part holds it. A
  // larger packing holds it at least as precisely, so its size here errs toward more memory.
  let lazyBytes = 0
  if (LAZY_ARCHITECTURES.includes(architecture(metadata)))
    for (const part of packings[0].parts) {
      const { tensors = [], dataStart = 0 } = part === first ? read : await header(part)
      const table = tensors.find(({ name }) => name === LAZY_TENSOR)
      if (!table) continue
      const end = Math.min(
        part.size - dataStart,
        ...tensors.map(({ offset }) => offset).filter((offset) => offset > table.offset),
      )
      if (end - table.offset > LAZY_MIN_BYTES) lazyBytes = end - table.offset
      break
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
  // llama-server serves no more than the model's own window, and Otis needs 64K of it.
  if (geometry.nativeContextLength < LOCAL_MIN_CONTEXT_LENGTH)
    throw new Error(
      `${info.id} has a ${geometry.nativeContextLength.toLocaleString("en-US")}-token context ` +
        `window; Otis needs at least ${LOCAL_MIN_CONTEXT_LENGTH.toLocaleString("en-US")} (64K) ` +
        "for local agent use.",
    )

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
      ...(lazyBytes ? { lazyBytes } : {}),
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
