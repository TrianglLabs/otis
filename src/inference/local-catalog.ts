import type { HardwareProbe } from "./hardware.js"
import type { LocalCatalogModel } from "./types.js"

const GIBIBYTE = 1024 ** 3

type StandardKvGeometry = {
  /** Standard separate f16 key/value cache geometry. */
  bytesPerTokenPerLayer?: never
  headDim: number
  kvHeads: number
}

type CompressedKvGeometry = {
  /** Direct cache size for architectures such as MLA that store compressed latent KV. */
  bytesPerTokenPerLayer: number
  headDim?: never
  kvHeads?: never
}

/** One KV-cache population: full-context layers, or a sliding window. */
type LocalKvGroup = (StandardKvGeometry | CompressedKvGeometry) & {
  layers: number
  /** When set, this group only caches `window` tokens. */
  window?: number
}

export type LocalAttentionSpec = {
  groups: readonly LocalKvGroup[]
}

export type LocalGgufFile = {
  name: string
  /** SHA-256 from the repository's Git LFS object metadata. */
  sha256: string
  size: number
  /** Set when the file lives outside the weights' repository or revision. */
  ggufRepo?: string
  ggufRevision?: string
}

type LocalModelPacking = {
  ggufFiles: readonly [LocalGgufFile, ...LocalGgufFile[]]
  quant: string
  /** Set when this packing lives in another repository than the model's. */
  ggufRepo?: string
  ggufRevision?: string
  /** As a model's `lazyBytes`, for this packing's own files. */
  lazyBytes?: number
  /** Prefer this packing when the applicable memory limit matches. */
  useWhen?: {
    maximumDedicatedGpuMemoryBytes?: number
    maximumSystemMemoryBytes?: number
    maximumUnifiedMemoryBytes?: number
  }
}

export type LocalModelSpec = {
  id: string
  displayName: string
  /** Official Hugging Face checkpoint or author-published GGUF identity. */
  sourceModel: string
  ggufRepo: string
  /** Immutable Hugging Face repository commit containing every `ggufFiles` entry. */
  ggufRevision: string
  /** One file for a normal GGUF, or all files for a split GGUF in load order. */
  ggufFiles: readonly [LocalGgufFile, ...LocalGgufFile[]]
  /**
   * The multimodal projector llama-server loads beside the weights for image input, shared by
   * every packing. Present for a vision model; `supportsImageInput` follows it.
   */
  mmproj?: LocalGgufFile
  quant: string
  /**
   * Bytes of `ggufFiles` that llama.cpp's default `--lazy-mode auto` leaves on disk and reads on
   * demand (an eligible tensor over 4 GiB, such as a per-layer embedding table): downloaded but
   * never resident, so the fit does not count them.
   */
  lazyBytes?: number
  /** The first packing whose rule matches wins; otherwise the last packing. */
  packings?: readonly [LocalModelPacking, ...LocalModelPacking[]]
  /**
   * The first upstream llama.cpp build that runs the model and its projector, when a target may
   * be pinned to an older one (Intel Macs, CUDA 13.4); such targets do not offer it.
   */
  minimumLlamaBuild?: number
  nativeContextLength: number
  supportsImageInput: boolean
  attention: LocalAttentionSpec
  /** `vocab_size` of the source checkpoint; it sizes the logits slice of the compute buffer. */
  vocabSize: number
  /** `hidden_size` of the source checkpoint; it scales the activations of one micro-batch. */
  hiddenSize: number
}

const FLASH_NEXT_IQ3: LocalModelPacking = {
  quant: "UD-IQ3_XXS",
  ggufFiles: [
    {
      name: "UD-IQ3_XXS/Qwen3.8-Flash-Next-UD-IQ3_XXS-00001-of-00003.gguf",
      sha256: "268f81fdedf3149a538f252308927a4d5d1f6e062c178568a51e3b519744f8a8",
      size: 10_946_624,
    },
    {
      name: "UD-IQ3_XXS/Qwen3.8-Flash-Next-UD-IQ3_XXS-00002-of-00003.gguf",
      sha256: "cfe600b236b88c7fad1613a5ca5e83b9f2beb63cbd44c32b2be50a44747c695f",
      size: 49_567_921_344,
    },
    {
      name: "UD-IQ3_XXS/Qwen3.8-Flash-Next-UD-IQ3_XXS-00003-of-00003.gguf",
      sha256: "f1912ba34c79427d2295a58dcb2b732b5931af5bef7a373c60557a57d9ee7250",
      size: 32_382_955_968,
    },
  ],
  // The 27B n-gram table, per_layer_token_embd, as the GGUF's tensor table sizes it.
  lazyBytes: 28_800_138_240,
}

/**
 * Curated local catalog. Identities are official Hugging Face checkpoints.
 * GGUF files come from the model author when they publish GGUF, otherwise from
 * ggml-org (llama.cpp) or a straight conversion of the official Instruct weights.
 *
 * Attention groups are the layers that actually allocate a token KV cache.
 * Hybrid recurrent and convolution layers keep fixed state, not per-token KV.
 * `vocabSize` and `hiddenSize` are `vocab_size` and `hidden_size` (the text config of a
 * multimodal checkpoint) from each source model's config.json on Hugging Face.
 */
export const LOCAL_MODELS: readonly LocalModelSpec[] = [
  {
    id: "ornith-ai/Ornith-1.5-9B",
    displayName: "Ornith 1.5 9B",
    sourceModel: "ornith-ai/Ornith-1.5-9B",
    ggufRepo: "ornith-ai/Ornith-1.5-9B-GGUF",
    ggufRevision: "abdd624b12ebf020b767fff532ff44fe552b28c3",
    ggufFiles: [
      {
        name: "Ornith-1.5-9B-Q4_K_M.gguf",
        sha256: "70c112196e0b7023803c9762752e46d29e612a92c83f995bc3ba1ceb07e8fab6",
        size: 5_780_090_816,
      },
    ],
    mmproj: {
      name: "mmproj-Ornith-1.5-9B-BF16.gguf",
      sha256: "626f9f90627402a6bf4a999111d0fbd69b5fcca7aa8ba089d69e5f10e8858e1d",
      size: 921_704_672,
    },
    quant: "Q4_K_M",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: { groups: [{ layers: 8, kvHeads: 4, headDim: 256 }] },
    vocabSize: 248_320,
    hiddenSize: 4_096,
  },
  {
    id: "google/gemma-4-12B-it",
    displayName: "Gemma 4 12B",
    sourceModel: "google/gemma-4-12B-it",
    ggufRepo: "google/gemma-4-12B-it-qat-q4_0-gguf",
    ggufRevision: "29d097773436b69ff9feafd636ab4cf873786537",
    ggufFiles: [
      {
        name: "gemma-4-12b-it-qat-q4_0.gguf",
        sha256: "93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b",
        size: 6_975_879_296,
      },
    ],
    mmproj: {
      name: "mmproj-gemma-4-12b-it-qat-q4_0.gguf",
      sha256: "cb018338a7538a9814d994bfe54644c71eb7ed54e31eae2f721e45fd3c260da7",
      size: 175_115_616,
    },
    quant: "Q4_0",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: {
      groups: [
        { layers: 8, kvHeads: 1, headDim: 512 },
        { layers: 40, kvHeads: 8, headDim: 256, window: 1024 },
      ],
    },
    vocabSize: 262_144,
    hiddenSize: 3_840,
  },
  {
    id: "LiquidAI/LFM2.5-2.6B",
    displayName: "LFM2.5 2.6B",
    sourceModel: "LiquidAI/LFM2.5-2.6B",
    ggufRepo: "LiquidAI/LFM2.5-2.6B-GGUF",
    ggufRevision: "84022ce711b28455e8c4fc364ce68c00cf995875",
    ggufFiles: [
      {
        name: "LFM2.5-2.6B-Q4_K_M.gguf",
        sha256: "02a8b7e17487d326e46d68ce0ba24211e1b80a14c4cd0597fa73c1cd697f52ed",
        size: 1_674_455_040,
      },
    ],
    quant: "Q4_K_M",
    nativeContextLength: 131_072,
    supportsImageInput: false,
    attention: { groups: [{ layers: 8, kvHeads: 8, headDim: 64 }] },
    vocabSize: 128_000,
    hiddenSize: 2_048,
  },
  {
    id: "Qwen/Qwen3.8-27B",
    displayName: "Qwen3.8 27B",
    sourceModel: "Qwen/Qwen3.8-27B",
    ggufRepo: "ggml-org/Qwen3.8-27B-GGUF",
    ggufRevision: "0669b98607d47046c7c2b3f801011d54a08cfccf",
    ggufFiles: [
      {
        name: "Qwen3.8-27B-Q4_K_M.gguf",
        sha256: "31629f53165ab6a7dad8c9847dcfd1fdf55829dac1e6e748f4a68581b0033d34",
        size: 18_973_870_432,
      },
    ],
    mmproj: {
      name: "mmproj-Qwen3.8-27B-Q8_0.gguf",
      sha256: "2e968a6af97ce35d8971890b257b9b7edabf20ad91450501fa53162a19ee33eb",
      size: 629_247_008,
    },
    quant: "Q4_K_M",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: { groups: [{ layers: 16, kvHeads: 4, headDim: 256 }] },
    vocabSize: 248_320,
    hiddenSize: 5_120,
  },
  {
    id: "ConwayResearch/Underdog-Saluki-27B-1.0",
    displayName: "Underdog Saluki 27B",
    // Underdog's 2-bit mixed quantization of Qwen3.8-27B, published by its author as GGUF only.
    sourceModel: "ConwayResearch/Underdog-Saluki-27B-1.0",
    ggufRepo: "ConwayResearch/Underdog-Saluki-27B-1.0",
    ggufRevision: "4f60eba09f4b6db63c72915d328d97e1d93edb8c",
    ggufFiles: [
      {
        name: "Underdog-Saluki-27B-1.0-IQ2-mix.gguf",
        sha256: "4a673518b11b1c4445f9b9a9d3c40356f5ba39f6a6260dcb25f3fbfd475d9efb",
        size: 7_898_369_152,
      },
    ],
    mmproj: {
      name: "mmproj-Underdog-Saluki-27B-1.0-Q8_0.gguf",
      sha256: "2e0b88b680a45a58eea666b9776a89601b16f4ef575b871a686d82ee65938756",
      size: 629_246_976,
    },
    quant: "IQ2-mix",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    // Saluki retains the Qwen3.8 27B architecture and KV-cache geometry.
    attention: { groups: [{ layers: 16, kvHeads: 4, headDim: 256 }] },
    vocabSize: 248_320,
    hiddenSize: 5_120,
  },
  {
    id: "Qwen/Qwen3.8-Flash-Next",
    displayName: "Qwen3.8 Flash Next",
    sourceModel: "Qwen/Qwen3.8-Flash-Next",
    // Qwen's ggml-org conversion is Q8 only, 163 GB; the smaller conversion of the official
    // checkpoint serves every machine that cannot hold it, which is most of them.
    ggufRepo: "unsloth/Qwen3.8-Flash-Next-GGUF",
    ggufRevision: "c8b5954a88c2775c546b92593eda40ea041d3176",
    ggufFiles: FLASH_NEXT_IQ3.ggufFiles,
    lazyBytes: FLASH_NEXT_IQ3.lazyBytes,
    // Qwen's ggml-org conversion publishes the projector at Q8; both packings use it.
    mmproj: {
      ggufRepo: "ggml-org/Qwen3.8-Flash-Next-GGUF",
      ggufRevision: "01534bc2e1877d5de995b73d247d4459d273e688",
      name: "mmproj-Qwen3.8-Flash-Next-Q8_0.gguf",
      sha256: "b2e9b5e4a44c107f8867e67dbf09b607fd99ae33c1a97a60a6720aeb252a9dad",
      size: 616_703_104,
    },
    quant: FLASH_NEXT_IQ3.quant,
    packings: [
      {
        ...FLASH_NEXT_IQ3,
        // Q8 keeps about 128 GiB resident at 64K, its n-gram table on disk: a 192 GiB Mac or
        // 144 GiB of GPUs holds it, 128 GiB does not.
        useWhen: {
          maximumDedicatedGpuMemoryBytes: 128 * GIBIBYTE,
          maximumSystemMemoryBytes: 128 * GIBIBYTE,
          maximumUnifiedMemoryBytes: 128 * GIBIBYTE,
        },
      },
      {
        quant: "Q8_0",
        ggufRepo: "ggml-org/Qwen3.8-Flash-Next-GGUF",
        ggufRevision: "01534bc2e1877d5de995b73d247d4459d273e688",
        ggufFiles: [
          {
            name: "Qwen3.8-Flash-Next-Q8_0-00001-of-00002.gguf",
            sha256: "8fd89b06896d2b80eec0ca024bff557f2c96b450c31e8238e2cb67ff6450e489",
            size: 10_945_312,
          },
          {
            name: "Qwen3.8-Flash-Next-Q8_0-00002-of-00002.gguf",
            sha256: "aab73e5619b2448224cbfd15d4ee260fe8fedb686be51ac42304685cdd787d44",
            size: 162_613_881_344,
          },
        ],
        // The same table at the same precision as the IQ3 packing's.
        lazyBytes: FLASH_NEXT_IQ3.lazyBytes,
      },
    ],
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: { groups: [{ layers: 12, kvHeads: 2, headDim: 256 }] },
    vocabSize: 248_320,
    hiddenSize: 2_560,
  },
  {
    id: "Qwen/Qwen4-35B-A3B",
    displayName: "Qwen4 35B A3B",
    sourceModel: "Qwen/Qwen4-35B-A3B",
    // Qwen publishes no GGUF; ggml-org's conversion of the official checkpoint (849378c8).
    ggufRepo: "ggml-org/Qwen4-35B-A3B-GGUF",
    ggufRevision: "5582a44ed7ba36fa308da296ca31b1fd8874bb23",
    ggufFiles: [
      {
        name: "Qwen4-35B-A3B-Q4_K-00001-of-00003.gguf",
        sha256: "3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c",
        size: 10_948_032,
      },
      {
        name: "Qwen4-35B-A3B-Q4_K-00002-of-00003.gguf",
        sha256: "5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634",
        size: 27_989_660_224,
      },
      {
        name: "Qwen4-35B-A3B-Q4_K-00003-of-00003.gguf",
        sha256: "70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7",
        size: 4_897_230_240,
      },
    ],
    mmproj: {
      name: "mmproj-Qwen4-35B-A3B-Q8_0.gguf",
      sha256: "a9a7a9f782a7865bf7df063814d0c7914d4c726979c397f9bcad7bd8a79cc491",
      size: 614_194_208,
    },
    quant: "Q4_K",
    // llama.cpp #33626.
    minimumLlamaBuild: 12_969,
    // The 20B n-gram table, per_layer_token_embd at IQ4_NL, as the GGUF's tensor table sizes it.
    lazyBytes: 11_520_258_048,
    nativeContextLength: 1_048_576,
    supportsImageInput: true,
    // Ten sparse-attention layers cache KV; the thirty Gated DeltaNet layers keep fixed state.
    attention: { groups: [{ layers: 10, kvHeads: 2, headDim: 256 }] },
    vocabSize: 248_320,
    hiddenSize: 2_048,
  },
  {
    id: "LiquidAI/LFM2.5-24B-A2B",
    displayName: "LFM2.5 24B A2B",
    sourceModel: "LiquidAI/LFM2.5-24B-A2B",
    ggufRepo: "LiquidAI/LFM2.5-24B-A2B-GGUF",
    ggufRevision: "d790f111166905bfb36a81e12a403701ac23a1ca",
    // Liquid's quantization-aware distillation checkpoint, trained to recover Q4_0's loss.
    ggufFiles: [
      {
        name: "LFM2.5-24B-A2B-QAD-Q4_0.gguf",
        sha256: "d1c03f73ecaf61017d70419eec9e5dc0b05d50ae26c23d522829b934fbabf8a5",
        size: 13_578_190_880,
      },
    ],
    quant: "Q4_0",
    nativeContextLength: 131_072,
    supportsImageInput: false,
    // Ten of the forty layers are full attention; the rest are gated short convolutions.
    attention: { groups: [{ layers: 10, kvHeads: 8, headDim: 64 }] },
    vocabSize: 128_000,
    hiddenSize: 2_048,
  },
  {
    id: "google/gemma-4-26B-A4B-it",
    displayName: "Gemma 4 26B A4B",
    sourceModel: "google/gemma-4-26B-A4B-it",
    ggufRepo: "google/gemma-4-26B-A4B-it-qat-q4_0-gguf",
    ggufRevision: "d1c082be9cf3c8a514acf63b8761f4b41935842e",
    ggufFiles: [
      {
        name: "gemma-4-26B_q4_0-it.gguf",
        sha256: "3eca3b8f6d7baf218a7dd6bba5fb59a56ee25fe2d567b6f5f589b4f697eca51d",
        size: 14_439_363_584,
      },
    ],
    mmproj: {
      name: "gemma-4-26B-it-mmproj.gguf",
      sha256: "a359953a076b877db30c31dbbb4c6d93b4a6e017ee5db5784247e4d4c0dd4f3b",
      size: 1_194_828_160,
    },
    quant: "Q4_0",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: {
      groups: [
        { layers: 5, kvHeads: 2, headDim: 512 },
        { layers: 25, kvHeads: 8, headDim: 256, window: 1024 },
      ],
    },
    vocabSize: 262_144,
    hiddenSize: 2_816,
  },
  {
    id: "thinkingmachines/Inkling-2-Mini",
    displayName: "Inkling 2 Mini",
    sourceModel: "thinkingmachines/Inkling-2-Mini",
    ggufRepo: "ggml-org/Inkling-2-Mini-GGUF",
    ggufRevision: "db61c5b492a6a034d986328d28274af0a439aa6c",
    // 4-bit imatrix experts in layers 0-19, Q8_0 elsewhere: the packing ggml-org leads with.
    ggufFiles: [
      {
        name: "Inkling-2-Mini-IQ4_NL.gguf",
        sha256: "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4",
        size: 17_627_940_768,
      },
    ],
    mmproj: {
      name: "mmproj-Inkling-2-Mini-Q8_0.gguf",
      sha256: "233287272ec5ac39b4168677aba54a4c024f202410f5629fac1830e1059f8abb",
      size: 345_910_944,
    },
    quant: "IQ4_NL",
    // llama.cpp #32694.
    minimumLlamaBuild: 12_600,
    nativeContextLength: 1_048_576,
    supportsImageInput: true,
    // Layers 6-17 run three times and each pass keeps its own cache, so 48 layer applications
    // hold KV: global layers 5 and 23 once, 11 and 17 three times; the rest are local.
    attention: {
      groups: [
        { layers: 8, kvHeads: 8, headDim: 128 },
        { layers: 40, kvHeads: 8, headDim: 128, window: 1024 },
      ],
    },
    vocabSize: 201_024,
    hiddenSize: 2_304,
  },
  {
    id: "google/gemma-4-31B-it",
    displayName: "Gemma 4 31B",
    sourceModel: "google/gemma-4-31B-it",
    ggufRepo: "google/gemma-4-31B-it-qat-q4_0-gguf",
    ggufRevision: "59dde24573e7e61570dba08b18a2e1fe246955ed",
    ggufFiles: [
      {
        name: "gemma-4-31B_q4_0-it.gguf",
        sha256: "179cfb99212709597eae5929112cfca677e1bbf566178b479ae1da0c4772874b",
        size: 17_651_001_568,
      },
    ],
    mmproj: {
      name: "gemma-4-31B-it-mmproj.gguf",
      sha256: "6bd60bdb958548b4093196d38744b0f2290c12503a3fddd7486bffa9c5eb07a4",
      size: 1_200_726_368,
    },
    quant: "Q4_0",
    nativeContextLength: 262_144,
    supportsImageInput: true,
    attention: {
      groups: [
        { layers: 10, kvHeads: 4, headDim: 512 },
        { layers: 50, kvHeads: 16, headDim: 256, window: 1024 },
      ],
    },
    vocabSize: 262_144,
    hiddenSize: 5_376,
  },
  {
    id: "meta-models/Muse-Glimmer-1.5-30B",
    displayName: "Muse Glimmer 1.5 30B",
    sourceModel: "meta-models/Muse-Glimmer-1.5-30B",
    ggufRepo: "meta-models/Muse-Glimmer-1.5-30B-GGUF",
    ggufRevision: "916bf4e6737f6e99751310a7d4c569f21da516aa",
    // Meta's quantization-aware INT4 weights, stored losslessly as Q4_K.
    ggufFiles: [
      {
        name: "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
        sha256: "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91",
        size: 15_686_273_440,
      },
    ],
    mmproj: {
      name: "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
      sha256: "7b7ccaf0d05732d42c6c41add16616086cffdf426c7c55b9460db82429da2827",
      size: 1_664_293_760,
    },
    quant: "Q4_K",
    // llama.cpp #35153, Glimmer 1.5's projector.
    minimumLlamaBuild: 13_489,
    nativeContextLength: 1_048_576,
    supportsImageInput: true,
    attention: {
      groups: [
        { layers: 13, kvHeads: 2, headDim: 128 },
        { layers: 39, kvHeads: 2, headDim: 128, window: 2_048 },
      ],
    },
    vocabSize: 202_048,
    hiddenSize: 6_656,
  },
  {
    id: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
    displayName: "NemoChonk Nano 95B A7B Preview",
    sourceModel: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
    // Mistral publishes no GGUF; ggml-org's conversion of the official checkpoint (8b1fcd46),
    // whose experts stay in the MXFP4 they were trained for.
    ggufRepo: "ggml-org/NemoChonk-Nano-95B-A7B-Preview-GGUF",
    ggufRevision: "48991d10ec5bf9742ac5f36964b3109b393728db",
    ggufFiles: [
      {
        name: "NemoChonk-Nano-95B-A7B-Preview-MXFP4.gguf",
        sha256: "6df4f05d9a7baabed209a5b935de5c5fe4770665915a1c1b07f1fa04f617da7b",
        size: 53_382_640_032,
      },
    ],
    mmproj: {
      name: "mmproj-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf",
      sha256: "8684b6ce25ab0206fb4fdcf61d491ad9ae9d685c5f0282b580aee67778061345",
      size: 1_827_190_752,
    },
    quant: "MXFP4",
    // llama.cpp #35028 and #35052.
    minimumLlamaBuild: 13_448,
    nativeContextLength: 1_048_576,
    supportsImageInput: true,
    // Eight of the forty blocks attend, each caching one 256-wide key/value head and the sparse
    // indexer's 128-wide key; the rest are recurrent and keep fixed state.
    attention: { groups: [{ layers: 8, bytesPerTokenPerLayer: (256 + 256 + 128) * 2 }] },
    vocabSize: 262_144,
    hiddenSize: 3_072,
  },
  {
    id: "zai-org/GLM-5.3",
    displayName: "GLM-5.3",
    sourceModel: "zai-org/GLM-5.3",
    ggufRepo: "unsloth/GLM-5.3-GGUF",
    ggufRevision: "8cf52b13b13065f576d01753f5f65f7263cc9062",
    ggufFiles: [
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00001-of-00009.gguf",
        sha256: "e902b340f072aa2d7244a10b9465f0e6d08caad2fa0f4f050b4f1a6c7c36ee1b",
        size: 9_428_640,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00002-of-00009.gguf",
        sha256: "4a66db8d7f441a948d435e7559a4080a58cc57a8cb35ce9104103ea4039cf34f",
        size: 48_804_973_120,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00003-of-00009.gguf",
        sha256: "03c626e0fe1cb5e9f245afa092df6c25fa1f55b1072ec65f143f804cec04b710",
        size: 48_508_432_544,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00004-of-00009.gguf",
        sha256: "d391c041f80c0fdf6cf92777528f642a1e6882562e5f0727cf35e00be7c8f686",
        size: 48_508_432_544,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00005-of-00009.gguf",
        sha256: "34f022b34bc4be26bec87e3ffb7b832a4a357f550c748c9a0013afbf0ce01918",
        size: 48_508_432_544,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00006-of-00009.gguf",
        sha256: "6961dbf52a18a6806ac3e399617fb3a6faeaca8d7264241f38cf972ef94bb5b7",
        size: 48_508_432_544,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00007-of-00009.gguf",
        sha256: "0b70151675f930eed91c83e51aa8c977657c4fe371af1a02951dd1b4e7258a68",
        size: 48_508_432_544,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00008-of-00009.gguf",
        sha256: "04eaa6d2cb5a548854c719994816a791a4e3d7783f38979e95b389f8f840badf",
        size: 48_717_290_336,
      },
      {
        name: "UD-Q3_K_XL/GLM-5.3-UD-Q3_K_XL-00009-of-00009.gguf",
        sha256: "6227252600ff83f185b6ad149266fbd0cb1c1f57ae0bfb71c247ee49faa3c31b",
        size: 2_892_122_176,
      },
    ],
    quant: "UD-Q3_K_XL",
    nativeContextLength: 1_048_576,
    supportsImageInput: false,
    // GLM's MLA cache stores a 512-wide latent plus 64 rotary dimensions per layer.
    attention: { groups: [{ layers: 78, bytesPerTokenPerLayer: (512 + 64) * 2 }] },
    vocabSize: 154_880,
    hiddenSize: 6_144,
  },
]

/** Every file a packing downloads: the weights, then the projector when the model has one. */
export function localModelFiles(model: LocalModelSpec): readonly LocalGgufFile[] {
  return model.mmproj ? [...model.ggufFiles, model.mmproj] : model.ggufFiles
}

/** Where a pinned file is fetched from: a projector may name its own repository. */
export function localFileSource(model: LocalModelSpec, file: LocalGgufFile) {
  return {
    repo: file.ggufRepo ?? model.ggufRepo,
    revision: file.ggufRevision ?? model.ggufRevision,
  }
}

/** Bytes a packing loads and downloads, projector included. */
export function localModelWeightBytes(model: LocalModelSpec) {
  return localModelFiles(model).reduce((total, file) => total + file.size, 0)
}

export function localModelForHardware(
  model: LocalModelSpec,
  hardware: HardwareProbe,
): LocalModelSpec {
  const { packings } = model
  const packing =
    packings?.find(({ useWhen: rule }) => {
      if (!rule) return true
      const [limit, memory] = hardware.unifiedMemory
        ? [rule.maximumUnifiedMemoryBytes, hardware.totalMemoryBytes]
        : hardware.backend !== "cpu" && hardware.gpuMemoryBytes !== undefined
          ? [rule.maximumDedicatedGpuMemoryBytes, hardware.gpuMemoryBytes]
          : [rule.maximumSystemMemoryBytes, hardware.totalMemoryBytes]
      return limit !== undefined && memory <= limit
    }) ?? packings?.at(-1)
  const spec = packing ? packed(model, packing) : model
  // llama.cpp reads a table on demand only through mmap, which it turns off when a device cannot
  // map files: integrated graphics other than Apple's, as ggml-vulkan and ggml-cuda report them.
  // There the whole table is resident.
  if (!hardware.unifiedMemory || hardware.platform === "darwin") return spec
  const { lazyBytes: _lazyBytes, ...resident } = spec
  return resident
}

export function localModelPackings(model: LocalModelSpec): readonly LocalModelSpec[] {
  return model.packings?.map((packing) => packed(model, packing)) ?? [model]
}

function packed(model: LocalModelSpec, packing: LocalModelPacking): LocalModelSpec {
  return {
    ...model,
    ggufFiles: packing.ggufFiles,
    quant: packing.quant,
    // What stays on disk belongs to the files, so it comes with them, never from the model.
    lazyBytes: packing.lazyBytes,
    ggufRepo: packing.ggufRepo ?? model.ggufRepo,
    ggufRevision: packing.ggufRevision ?? model.ggufRevision,
  }
}

/**
 * Models the catalog no longer offers: their files are deleted once, and Discover does not
 * recommend them again.
 */
export const RETIRED_LOCAL_MODELS = [
  // Bonsai 2 27B, retired with Prism's llama.cpp fork in v0.3.3.
  {
    sourceModel: "prism-ml/Ternary-Bonsai-2-27B-gguf",
    files: [
      "Ternary-Bonsai-2-27B-PTQ1_0.gguf",
      "Ternary-Bonsai-2-27B-PQ2_0.gguf",
      "Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf",
    ],
  },
  // gpt-oss 20B, outclassed at its size and retired in v0.3.8.
  { sourceModel: "openai/gpt-oss-20b", files: ["gpt-oss-20b-MXFP4.gguf"] },
]

/**
 * How an added model's id starts, as llama.cpp and Ollama name Hugging Face GGUFs:
 * `hf.co/<owner>/<repository>:<quantization>`. The user chose it, from any repository, so it is
 * theirs to vouch for, tool calling included; the catalog's rules apply only to LOCAL_MODELS.
 */
export const ADDED_MODEL_PREFIX = "hf.co/"

/** A curated model, else one the user added from Hugging Face. */
export function findLocalModel(modelId: string, added: readonly LocalModelSpec[] = []) {
  const id = modelId.trim()
  return [...LOCAL_MODELS, ...added].find((model) => model.id === id)
}

export function catalogModelFromSpec(
  spec: LocalModelSpec,
  contextLength = spec.nativeContextLength,
): LocalCatalogModel {
  return {
    provider: "local",
    id: spec.id,
    displayName: spec.displayName,
    contextLength,
    supportsImageInput: spec.supportsImageInput,
  }
}

export function isLocalModelId(modelId: string) {
  return modelId.startsWith(ADDED_MODEL_PREFIX) || findLocalModel(modelId) !== undefined
}
