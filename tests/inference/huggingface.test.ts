import { describe, expect, it } from "vitest"
import { hubCommit, hubModel, hubRepo, searchHubModels } from "../../src/inference/huggingface.js"

/** A vocabulary's worth of strings, which GGUF stores in full and Otis only counts. */
type Tokens = { tokens: number }
type Value = number | string | boolean | number[] | boolean[] | Tokens

/**
 * A GGUF header holding `entries`, numbers as uint32 and arrays of uint32 or bool, then a table of
 * one-dimensional f32 `tensors`, each starting `offset` bytes into the data.
 */
function gguf(
  entries: Record<string, Value>,
  { magic = 0x46554747, version = 3, tensors = [] as { name: string; offset: number }[] } = {},
) {
  const parts: Uint8Array[] = []
  const u32 = (n: number) => {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, n, true)
    parts.push(bytes)
  }
  const u64 = (n: number) => {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setBigUint64(0, BigInt(n), true)
    parts.push(bytes)
  }
  const text = (value: string) => {
    const bytes = new TextEncoder().encode(value)
    u64(bytes.length)
    parts.push(bytes)
  }
  const scalar = (value: number | string | boolean) => {
    if (typeof value === "string") return text(value)
    if (typeof value === "boolean") return parts.push(Uint8Array.of(value ? 1 : 0))
    u32(value)
  }
  const type = (value: number | string | boolean) =>
    typeof value === "string" ? 8 : typeof value === "boolean" ? 7 : 4
  u32(magic)
  u32(version)
  u64(tensors.length)
  u64(Object.keys(entries).length)
  for (const [key, value] of Object.entries(entries)) {
    text(key)
    if (typeof value === "object" && "tokens" in value) {
      u32(9)
      u32(8)
      u64(value.tokens)
      for (let index = 0; index < value.tokens; index += 1) text("token")
    } else if (Array.isArray(value)) {
      u32(9)
      u32(type(value[0] ?? 0))
      u64(value.length)
      for (const item of value) scalar(item)
    } else {
      u32(type(value))
      scalar(value)
    }
  }
  for (const { name, offset } of tensors) {
    text(name)
    u32(1)
    u64(1)
    u32(0)
    u64(offset)
  }
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const dense = (extra: Record<string, Value> = {}) =>
  gguf({
    "general.architecture": "ornith",
    "ornith.block_count": 4,
    "ornith.embedding_length": 4096,
    "ornith.context_length": 262_144,
    "ornith.attention.head_count": 32,
    "ornith.attention.head_count_kv": 8,
    "tokenizer.ggml.tokens": { tokens: 3 },
    ...extra,
  })

/** What `hubModel` reads from a repository of one file, `header` its first bytes. */
async function read(header: Uint8Array<ArrayBuffer>) {
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/api/models/owner/model"))
      return Response.json({ id: "owner/model", sha: "1" })
    if (url.includes("/tree/"))
      return Response.json([
        { type: "file", path: "model-Q4_0.gguf", size: 4e9, lfs: { oid: "0".repeat(64) } },
      ])
    const end = Number(new Headers(init?.headers).get("range")?.split("-")[1])
    return new Response(header.subarray(0, end + 1), { status: 206 })
  }) as typeof fetch
  return (await hubModel("owner/model", { fetch: fake, env: {} })).quants[0]
}

describe("GGUF headers", () => {
  it("refuses a file that is not GGUF, or one whose header holds no architecture", async () => {
    await expect(read(gguf({}, { magic: 0x12345678 }))).rejects.toThrow(
      "The file is not a GGUF model Otis can read.",
    )
    await expect(read(gguf({}, { version: 1 }))).rejects.toThrow("not a GGUF model")
    await expect(
      read(gguf({ "general.architecture": "ornith", "ornith.block_count": 4 })),
    ).rejects.toThrow("Otis could not read the model's architecture from model-Q4_0.gguf.")
  })

  it("refuses a model whose window is shorter than the 64K Otis needs", async () => {
    await expect(read(dense({ "ornith.context_length": 16_384 }))).rejects.toThrow(
      "owner/model has a 16,384-token context window; Otis needs at least 65,536 (64K) for " +
        "local agent use.",
    )
    expect((await read(dense({ "ornith.context_length": 65_536 }))).nativeContextLength).toBe(
      65_536,
    )
  })
})

describe("model geometry", () => {
  const geometry = async (extra: Record<string, Value>) => {
    const { nativeContextLength, hiddenSize, vocabSize, attention } = await read(dense(extra))
    return { nativeContextLength, hiddenSize, vocabSize, attention }
  }

  it("sizes grouped-query attention from the head counts", async () => {
    expect(await geometry({})).toEqual({
      nativeContextLength: 262_144,
      hiddenSize: 4096,
      // Of a vocabulary, only its length.
      vocabSize: 3,
      // 8 KV heads of 128 wide keys and values, at two bytes each.
      attention: { groups: [{ layers: 4, bytesPerTokenPerLayer: 8 * 256 * 2 }] },
    })
    expect((await geometry({ "ornith.vocab_size": 151_936 })).vocabSize).toBe(151_936)
  })

  it("splits sliding-window layers out by a period or a per-layer pattern", async () => {
    const swa = {
      "ornith.block_count": 8,
      "ornith.attention.sliding_window": 1024,
      "ornith.attention.key_length": 256,
      "ornith.attention.value_length": 256,
      "ornith.attention.key_length_swa": 128,
      "ornith.attention.value_length_swa": 128,
    }
    // Every fourth layer attends to the whole context.
    const split = {
      groups: [
        { layers: 6, bytesPerTokenPerLayer: 8 * 256 * 2, window: 1024 },
        { layers: 2, bytesPerTokenPerLayer: 8 * 512 * 2 },
      ],
    }
    const pattern = (value: Value) =>
      geometry({ ...swa, "ornith.attention.sliding_window_pattern": value })
    expect((await pattern(4)).attention).toEqual(split)
    const layers = [true, true, false, true, true, true, true, false]
    expect((await pattern(layers)).attention).toEqual(split)
    // A window without a pattern names no layers, so every layer counts as full.
    expect((await geometry({ ...swa })).attention).toEqual({
      groups: [{ layers: 8, bytesPerTokenPerLayer: 8 * 512 * 2 }],
    })
  })

  it("counts only the attention layers of a hybrid model", async () => {
    expect(
      await geometry({ "ornith.block_count": 8, "ornith.full_attention_interval": 4 }),
    ).toMatchObject({ attention: { groups: [{ layers: 2 }] } })
    const perLayer = await geometry({ "ornith.attention.head_count_kv": [8, 0, 0, 8] })
    expect(perLayer.attention.groups).toEqual([{ layers: 2, bytesPerTokenPerLayer: 8 * 256 * 2 }])
  })

  it("sizes a latent-attention cache by its compressed rank", async () => {
    const mla = { "ornith.attention.kv_lora_rank": 512, "ornith.rope.dimension_count": 64 }
    expect((await geometry(mla)).attention).toEqual({
      groups: [{ layers: 4, bytesPerTokenPerLayer: (512 + 64) * 2 }],
    })
  })
})

describe("tables llama.cpp leaves on disk", () => {
  const GIB = 1024 ** 3
  const qwen = (tensors: { name: string; offset: number }[], extra: Record<string, Value> = {}) =>
    gguf(
      {
        "general.architecture": "qwen4exp",
        "qwen4exp.block_count": 40,
        "qwen4exp.embedding_length": 2048,
        "qwen4exp.context_length": 1_048_576,
        "qwen4exp.attention.head_count": 16,
        "qwen4exp.attention.head_count_kv": 2,
        // A vocabulary past the first megabyte, which the geometry alone would not wait for.
        "tokenizer.ggml.tokens": { tokens: 100_000 },
        ...extra,
      },
      { tensors },
    )

  /** The quantizations `hubModel` finds among `parts`, and the ranges it asked of each. */
  async function read(parts: { path: string; size: number; header: Uint8Array<ArrayBuffer> }[]) {
    const ranges: string[] = []
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith("/api/models/owner/model"))
        return Response.json({ id: "owner/model", sha: "1" })
      if (url.includes("/tree/"))
        return Response.json(
          parts.map(({ path, size }) => ({
            type: "file",
            path,
            size,
            lfs: { oid: "0".repeat(64) },
          })),
        )
      const part = parts.find(({ path }) => url.endsWith(`/${path}`))
      const range = new Headers(init?.headers).get("range") as string
      ranges.push(`${part?.path} ${range}`)
      const end = Number(range.split("-")[1])
      return new Response(part?.header.subarray(0, end + 1), { status: 206 })
    }) as typeof fetch
    const { quants } = await hubModel("owner/model", { fetch: fake, env: {} })
    return { quants, ranges }
  }

  it("counts a per-layer embedding table over 4 GiB out of every quantization's memory", async () => {
    const table = [
      { name: "token_embd.weight", offset: 0 },
      { name: "per_layer_token_embd.weight", offset: GIB },
      { name: "blk.0.attn_q.weight", offset: 6.5 * GIB },
    ]
    const { quants, ranges } = await read([
      { path: "Qwen4-Q2_K.gguf", size: 20 * GIB, header: qwen(table) },
      { path: "Qwen4-Q4_K.gguf", size: 25 * GIB, header: qwen(table) },
    ])
    expect(quants.map(({ quant, lazyBytes }) => [quant, lazyBytes])).toEqual([
      ["Q2_K", 5.5 * GIB],
      ["Q4_K", 5.5 * GIB],
    ])
    // The whole header of the smallest, past its vocabulary to the tensor table.
    expect(ranges).toEqual(["Qwen4-Q2_K.gguf bytes=0-1048575", "Qwen4-Q2_K.gguf bytes=0-4194303"])
  })

  it("finds the table in a later part, running to that part's end", async () => {
    const first = qwen([{ name: "token_embd.weight", offset: 0 }], { "general.alignment": 64 })
    const second = gguf(
      { "split.no": 1 },
      {
        tensors: [
          { name: "blk.0.attn_q.weight", offset: 0 },
          { name: "per_layer_token_embd.weight", offset: GIB },
        ],
      },
    )
    const { quants } = await read([
      { path: "Qwen4-Q2_K-00001-of-00002.gguf", size: 2 * GIB, header: first },
      { path: "Qwen4-Q2_K-00002-of-00002.gguf", size: 7 * GIB, header: second },
    ])
    // The second part's data starts where its header ends, aligned to 32 bytes.
    const dataStart = Math.ceil(second.length / 32) * 32
    expect(quants[0].lazyBytes).toBe(7 * GIB - dataStart - GIB)
  })

  it("keeps a smaller table resident, and reads no tensor table for another architecture", async () => {
    const small = await read([
      {
        path: "Qwen4-Q2_K.gguf",
        size: 20 * GIB,
        header: qwen([
          { name: "per_layer_token_embd.weight", offset: 0 },
          { name: "blk.0.attn_q.weight", offset: 4 * GIB },
        ]),
      },
    ])
    expect(small.quants[0].lazyBytes).toBeUndefined()

    const ornith = gguf(
      {
        "general.architecture": "ornith",
        "ornith.block_count": 4,
        "ornith.embedding_length": 4096,
        "ornith.context_length": 262_144,
        "ornith.attention.head_count": 32,
        "tokenizer.ggml.tokens": { tokens: 100_000 },
      },
      {
        tensors: [
          { name: "per_layer_token_embd.weight", offset: 0 },
          { name: "blk.0.attn_q.weight", offset: 8 * GIB },
        ],
      },
    )
    const other = await read([{ path: "Ornith-Q4_0.gguf", size: 20 * GIB, header: ornith }])
    expect(other.quants[0].lazyBytes).toBeUndefined()
    expect(other.ranges).toEqual(["Ornith-Q4_0.gguf bytes=0-1048575"])
  })
})

describe("Hugging Face repositories", () => {
  it("reads a repository from its id, short name, or link", () => {
    expect(hubRepo("unsloth/Ornith-9B-GGUF")).toBe("unsloth/Ornith-9B-GGUF")
    expect(hubRepo("hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M")).toBe("unsloth/Ornith-9B-GGUF")
    expect(hubRepo("https://huggingface.co/unsloth/Ornith-9B-GGUF/tree/main")).toBe(
      "unsloth/Ornith-9B-GGUF",
    )
    expect(hubRepo("ornith 9b")).toBeUndefined()
    // Dots alone would walk Hugging Face's API path.
    expect(hubRepo("x/..")).toBeUndefined()
    expect(hubRepo("../..")).toBeUndefined()
    expect(hubRepo("owner/v1.5")).toBe("owner/v1.5")
  })

  it("searches GGUF repositories by downloads, with what Hugging Face reads from their files", async () => {
    const urls: string[] = []
    const fake = (async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json([
        {
          id: "unsloth/Ornith-9B-GGUF",
          downloads: 9,
          likes: 2,
          trendingScore: 4,
          pipeline_tag: "image-text-to-text",
          // The count includes a projector; the name's size wins.
          gguf: { total: 9.6e9, context_length: 262_144, chat_template: "{% if tools %}" },
        },
        {
          id: "someone/Ornith-Mini-GGUF",
          downloads: 1,
          likes: 0,
          gguf: { total: 2.1e9, context_length: 131_072, chat_template: "{{ messages }}" },
        },
        // Hugging Face read a draft or an adapter, which has no context length: its count says
        // nothing of the model's size.
        { id: "someone/Ornith-Flash-GGUF", downloads: 1, likes: 0, gguf: { total: 1.1e8 } },
        // A specialist, or a chat model that also hears: Otis lists them but recommends neither.
        { id: "unsloth/medornith-9B-GGUF", pipeline_tag: "image-text-to-text", tags: ["medical"] },
        // A size in lower case counts too.
        { id: "ggml-org/Ornith-Voice-20b-GGUF", pipeline_tag: "audio-text-to-text" },
        // Neither a model that draws nor a decision model, which only scores options, chats.
        { id: "unsloth/Ornith-Image-GGUF", pipeline_tag: "text-to-image" },
        {
          id: "ggml-org/Ornith-Judge-GGUF",
          pipeline_tag: "text-generation",
          tags: ["decision-model"],
        },
      ])
    }) as typeof fetch
    const found = await searchHubModels(
      { query: "https://hf.co/unsloth/Ornith-9B-GGUF" },
      { fetch: fake },
    )
    expect(found.slice(0, 3)).toEqual([
      {
        id: "unsloth/Ornith-9B-GGUF",
        downloads: 9,
        likes: 2,
        trending: 4,
        parameters: 9e9,
        contextLength: 262_144,
        supportsImageInput: true,
        templateTakesTools: true,
        use: "general",
      },
      {
        id: "someone/Ornith-Mini-GGUF",
        downloads: 1,
        likes: 0,
        trending: 0,
        parameters: 2.1e9,
        contextLength: 131_072,
        supportsImageInput: false,
        templateTakesTools: false,
        use: "general",
      },
      {
        id: "someone/Ornith-Flash-GGUF",
        downloads: 1,
        likes: 0,
        trending: 0,
        supportsImageInput: false,
        use: "general",
      },
    ])
    expect(found.slice(3).map(({ id, parameters, use }) => [id, parameters, use])).toEqual([
      ["unsloth/medornith-9B-GGUF", 9e9, "special"],
      ["ggml-org/Ornith-Voice-20b-GGUF", 20e9, "special"],
      ["unsloth/Ornith-Image-GGUF", undefined, "none"],
      ["ggml-org/Ornith-Judge-GGUF", undefined, "none"],
    ])
    const query = new URL(urls[0]).searchParams
    expect(Object.fromEntries(query)).toMatchObject({
      search: "unsloth/Ornith-9B-GGUF",
      filter: "gguf",
      sort: "downloads",
      direction: "-1",
      limit: "30",
    })
    expect(query.getAll("expand[]")).toEqual([
      "downloads",
      "likes",
      "trendingScore",
      "pipeline_tag",
      "tags",
      "gguf",
    ])

    // A publisher without a query lists what it is converting now, trending first.
    await searchHubModels({ author: "unsloth", limit: 12 }, { fetch: fake })
    expect(Object.fromEntries(new URL(urls[1]).searchParams)).toMatchObject({
      author: "unsloth",
      sort: "trendingScore",
      limit: "12",
    })
    expect(new URL(urls[1]).searchParams.has("search")).toBe(false)
  })

  it("pins each quantization to the commit, with its parts, checksums, and projector", async () => {
    // The window comes after a vocabulary the first megabyte cuts off.
    const header = gguf({
      "general.architecture": "ornith",
      "ornith.block_count": 4,
      "ornith.embedding_length": 4096,
      "ornith.attention.head_count": 32,
      "tokenizer.ggml.tokens": { tokens: 100_000 },
      "ornith.context_length": 262_144,
    })
    const oid = (seed: number) => seed.toString(16).padStart(64, "0")
    const file = (path: string, size: number, seed: number) => ({
      type: "file",
      path,
      size,
      lfs: { oid: oid(seed) },
    })
    const requests: { url: string; range?: string; authorization?: string }[] = []
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      requests.push({
        url,
        ...(headers.get("range") ? { range: headers.get("range") as string } : {}),
        ...(headers.get("authorization")
          ? { authorization: headers.get("authorization") as string }
          : {}),
      })
      if (url.endsWith("/api/models/unsloth/Ornith-9B-GGUF"))
        return Response.json({
          id: "unsloth/Ornith-9B-GGUF",
          sha: "c0ffee",
          gguf: { chat_template: "{% if tools %}{{ tools }}{% endif %}" },
        })
      if (url.includes("/tree/c0ffee"))
        return Response.json([
          { type: "directory", path: "BF16" },
          file("BF16/Ornith-9B-BF16-00002-of-00002.gguf", 8e9, 1),
          file("BF16/Ornith-9B-BF16-00001-of-00002.gguf", 10e9, 2),
          file("Ornith-9B-Q8_0.gguf", 9.5e9, 3),
          file("Ornith-9B-Q4_K_M.gguf", 5.4e9, 4),
          file("Ornith-9B-NVFP4.gguf", 5.9e9, 11),
          file("mmproj-F32.gguf", 1.6e9, 5),
          file("mmproj-F16.gguf", 0.8e9, 6),
          // Speculative-decoding drafts, smaller than any quantization, as ggml-org and Unsloth
          // name them.
          file("mtp-Ornith-9B-Q8_0.gguf", 0.4e9, 7),
          file("eagle3-Ornith-9B-Q8_0.gguf", 0.9e9, 9),
          file("MTP/dflash-Ornith-9B-Q4_K_M.gguf", 1.1e9, 10),
          file("dspark-Ornith-9B-Q8_0.gguf", 0.6e9, 12),
          // A LiLiCorr draft ends in its quantization like the weights it corrects.
          file("LiLiCorr/lilicorr-Ornith-9B-NVFP4.gguf", 0.3e9, 13),
          file("Ornith-9B.imatrix.gguf", 0.01e9, 8),
          { type: "file", path: "README.md", size: 10 },
        ])
      const end = Number(headers.get("range")?.split("-")[1])
      return new Response(header.subarray(0, end + 1), { status: 206 })
    }) as typeof fetch

    const model = await hubModel("unsloth/Ornith-9B-GGUF", {
      fetch: fake,
      env: { HF_TOKEN: " hf_secret " },
    })
    expect(model.repo).toBe("unsloth/Ornith-9B-GGUF")
    expect(model.templateTakesTools).toBe(true)
    expect(model.quants.map((quant) => quant.id)).toEqual([
      "hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M",
      "hf.co/unsloth/Ornith-9B-GGUF:NVFP4",
      "hf.co/unsloth/Ornith-9B-GGUF:Q8_0",
      "hf.co/unsloth/Ornith-9B-GGUF:BF16",
    ])
    expect(model.quants[3]).toMatchObject({
      displayName: "Ornith-9B",
      sourceModel: "unsloth/Ornith-9B-GGUF",
      ggufRepo: "unsloth/Ornith-9B-GGUF",
      ggufRevision: "c0ffee",
      quant: "BF16",
      ggufFiles: [
        { name: "BF16/Ornith-9B-BF16-00001-of-00002.gguf", size: 10e9, sha256: oid(2) },
        { name: "BF16/Ornith-9B-BF16-00002-of-00002.gguf", size: 8e9, sha256: oid(1) },
      ],
      mmproj: { name: "mmproj-F16.gguf", size: 0.8e9, sha256: oid(6) },
      supportsImageInput: true,
      nativeContextLength: 262_144,
      vocabSize: 100_000,
    })
    // The smallest packing's header, read in growing ranges, all with the token.
    const ranged = requests.filter((request) => request.range)
    expect(ranged.map(({ url, range }) => [url, range])).toEqual([
      [
        "https://huggingface.co/unsloth/Ornith-9B-GGUF/resolve/c0ffee/Ornith-9B-Q4_K_M.gguf",
        "bytes=0-1048575",
      ],
      [
        "https://huggingface.co/unsloth/Ornith-9B-GGUF/resolve/c0ffee/Ornith-9B-Q4_K_M.gguf",
        "bytes=0-4194303",
      ],
    ])
    expect(requests.every((request) => request.authorization === "Bearer hf_secret")).toBe(true)
  })

  it("tells the commit a repository is at now", async () => {
    const urls: string[] = []
    const fake = (async (input: string | URL | Request) => {
      urls.push(String(input))
      return Response.json({ id: "unsloth/Ornith-9B-GGUF", sha: "dec0de" })
    }) as typeof fetch
    await expect(hubCommit("unsloth/Ornith-9B-GGUF", { fetch: fake, env: {} })).resolves.toBe(
      "dec0de",
    )
    expect(urls).toEqual(["https://huggingface.co/api/models/unsloth/Ornith-9B-GGUF"])
  })

  it("explains a missing or gated repository, a failure, and a server that ignores ranges", async () => {
    const answer = (response: () => Response) => (async () => response()) as typeof fetch
    await expect(
      hubModel("owner/gated", { fetch: answer(() => new Response("", { status: 401 })), env: {} }),
    ).rejects.toThrow("A gated or private one needs HF_TOKEN")
    await expect(
      searchHubModels(
        { query: "ornith" },
        { fetch: answer(() => new Response("", { status: 503 })) },
      ),
    ).rejects.toThrow("Hugging Face could not answer (HTTP 503).")

    const whole = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/api/models/owner/model"))
        return Response.json({ id: "owner/model", sha: "1" })
      if (url.includes("/tree/"))
        return Response.json([
          { type: "file", path: "model-Q4_0.gguf", size: 4e9, lfs: { oid: "0".repeat(64) } },
        ])
      return new Response("weights", { headers: { "content-length": String(4e9) } })
    }) as typeof fetch
    await expect(hubModel("owner/model", { fetch: whole, env: {} })).rejects.toThrow(
      "Hugging Face sent the whole model instead of its header.",
    )
  })
})
