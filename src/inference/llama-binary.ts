import type { CudaVersion, HardwareBackend } from "./hardware.js"

const LLAMA_CPP_RELEASE_TAG = "b12931"
/** Upstream's last CUDA 13.4 build, for R615 drivers, which CUDA 13.5's R620 branch excludes. */
const CUDA_13_4_RELEASE_TAG = "b11438"

const LLAMA_CPP_ASSETS: Record<string, LlamaCppAssetMetadata> = {
  "llama-b12931-bin-macos-arm64.tar.gz": {
    size: 17_056_774,
    sha256: "7895967b0e1389f6e7b00c6e1cd4104adee1824a4b7f752e89a8e90656684696",
  },
  "llama-b12931-bin-macos-x64.tar.gz": {
    size: 12_769_237,
    sha256: "76d70f028c364da649f21c49a67ac9bffae10818635f68f59404e3f4fb27602b",
  },
  "llama-b12931-bin-ubuntu-arm64.tar.gz": {
    size: 19_269_648,
    sha256: "99b7e443902c326e4da46dd2470982eb8a5e29d1bda5877432482bead0862b7e",
  },
  "llama-b12931-bin-ubuntu-vulkan-arm64.tar.gz": {
    size: 29_204_299,
    sha256: "ef1069a26b9a8d32a4bfcba467e41f64fa4ddb8576658296498b6f7290c48963",
  },
  "llama-b12931-bin-ubuntu-vulkan-x64.tar.gz": {
    size: 36_000_078,
    sha256: "d537f88bfa1118837ca27cd73d5e6e2db3497133425b080376e24352a25e2b08",
  },
  "llama-b12931-bin-ubuntu-x64.tar.gz": {
    size: 23_727_716,
    sha256: "f4c0dab286fa2fa5a9ed515f19d518c05eaf819ff2b06a86844e71b66418a92f",
  },
  "llama-b12931-bin-ubuntu-cuda-12.8-x64.tar.gz": {
    size: 229_603_239,
    sha256: "4567c9258988058e748a36158d93241c247f9ed247e15bedcb441609d73e393e",
  },
  "llama-b12931-bin-ubuntu-cuda-13.5-x64.tar.gz": {
    size: 233_434_697,
    sha256: "8c031a52c5ed01cc7c267faf90913f724dd3e7902d909fb9949e127e6768c621",
  },
  "llama-b12931-bin-ubuntu-cuda-13.5-arm64.tar.gz": {
    size: 228_326_376,
    sha256: "ffe146b07eb3897f030ed4669fc3f0bf8ef8ddb1de4a5f1872ccac109f7ed9ed",
  },
  "llama-b12931-bin-win-cpu-arm64.zip": {
    size: 13_522_126,
    sha256: "26449159229ff8e1b3bc2ca1071d3311fba7ba9ed499bbc4cb8697b7dcd9f759",
  },
  "llama-b12931-bin-win-cpu-x64.zip": {
    size: 25_569_512,
    sha256: "721df5b2148d5a9a18df313943395253a9120c9fa94ff31ecf46072d17a1678e",
  },
  "llama-b12931-bin-win-vulkan-arm64.zip": {
    size: 25_606_923,
    sha256: "1a4c2f4eae5d36e8e982c1733dc5507f3149c710a9375354b638438174132438",
  },
  "llama-b12931-bin-win-vulkan-x64.zip": {
    size: 38_100_116,
    sha256: "49e61d5cad2794d40fcb405314adc423fe8e26d16ea29ca0de604fb397d0f727",
  },
  "llama-b12931-bin-win-cuda-12.4-x64.zip": {
    size: 375_361_342,
    sha256: "2425e421d05473f0328fc7d38879748b571bbe522a01480d7641e57576910e1d",
  },
  "llama-b12931-bin-win-cuda-13.5-x64.zip": {
    size: 234_563_818,
    sha256: "e5946fdf5a4ba3712489d5c5ce65102a44fbfe3106837b26e4ae69a684cc1690",
  },
  "llama-b12931-bin-win-cuda-13.5-arm64.zip": {
    size: 221_738_809,
    sha256: "4af08fd21c0241a52e15dbef3124342d5e942ddb07aeb601db8ae3ce6c0b1f7f",
  },
  "llama-b11438-bin-ubuntu-cuda-13.4-x64.tar.gz": {
    size: 152_519_019,
    sha256: "3573b47d2113833f86e29ad7692b6edbbd64cc132364b59cd7a48d752390b3db",
  },
  "llama-b11438-bin-ubuntu-cuda-13.4-arm64.tar.gz": {
    size: 147_640_434,
    sha256: "b03a5eaf34bc508e3240f2318d40a2d40ac04e88695e499995f1cd0576ab2dce",
  },
  "llama-b11438-bin-win-cuda-13.4-x64.zip": {
    size: 153_089_651,
    sha256: "f05da20ea7d7cd07166d5bb08fc0319a156a0f439ab5da64b51f1a19818beb3b",
  },
  "llama-b11438-bin-win-cuda-13.4-arm64.zip": {
    size: 145_269_254,
    sha256: "5735d966333484e6aea2a39576369157bff2894071156f91af5249e3375ec472",
  },
}

/**
 * NVIDIA's runtime/cuBLAS libraries, by platform, CUDA version and architecture, from the
 * official companion archives; 13.4 builds take the libraries from the 13.4 release.
 */
const CUDA_RUNTIME_ARCHIVES: Record<string, LlamaCppArchive> = {
  "linux-12.8-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b12931-bin-ubuntu-cuda-12.8-x64.tar.gz",
    {
      size: 594_378_975,
      sha256: "51f8df7acbcacb63292a989f7690e37ca75676f6f26245c4e9671e130dfba28a",
    },
  ),
  "linux-13.5-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b12931-bin-ubuntu-cuda-13.5-x64.tar.gz",
    {
      size: 444_080_244,
      sha256: "3b76ba16feeca22329c7e056044e6daaba368e8b8255a9c1ba880ee6b8b67c5d",
    },
  ),
  "linux-13.5-arm64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b12931-bin-ubuntu-cuda-13.5-arm64.tar.gz",
    {
      size: 559_873_949,
      sha256: "41a8de3d1a1e2bc04c16bd620e7e4a944a585b147ce505ca9d8014bba9969830",
    },
  ),
  "linux-13.4-x64": cudaRuntimeArchive(
    CUDA_13_4_RELEASE_TAG,
    "cudart-llama-b11438-bin-ubuntu-cuda-13.4-x64.tar.gz",
    {
      size: 440_236_663,
      sha256: "6ab3154c677a23d2d475f7ed4358292cb8d1c4b1f5a68534cad813e0a62d2e83",
    },
  ),
  "linux-13.4-arm64": cudaRuntimeArchive(
    CUDA_13_4_RELEASE_TAG,
    "cudart-llama-b11438-bin-ubuntu-cuda-13.4-arm64.tar.gz",
    {
      size: 552_522_170,
      sha256: "703e7f7cbab48f68ac6e8556194419cd9f06614d4354b7597941ca58a5b8b92c",
    },
  ),
  "win32-12.4-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-bin-win-cuda-12.4-x64.zip",
    {
      size: 391_443_627,
      sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
    },
  ),
  "win32-13.5-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-bin-win-cuda-13.5-x64.zip",
    {
      size: 426_314_199,
      sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
    },
  ),
  "win32-13.5-arm64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-bin-win-cuda-13.5-arm64.zip",
    {
      size: 278_821_062,
      sha256: "f89e7b2457f627d052dd99f42205ddfd01964454809754cdc649cffc74320dca",
    },
  ),
  "win32-13.4-x64": cudaRuntimeArchive(
    CUDA_13_4_RELEASE_TAG,
    "cudart-llama-bin-win-cuda-13.4-x64.zip",
    {
      size: 423_535_356,
      sha256: "738f8c251ac22b70c3ae6f83a10cf222725df0395246a2cf58f32bdb85fbe668",
    },
  ),
  "win32-13.4-arm64": cudaRuntimeArchive(
    CUDA_13_4_RELEASE_TAG,
    "cudart-llama-bin-win-cuda-13.4-arm64.zip",
    {
      size: 153_262_407,
      sha256: "642dcde8805b3e3165ca710a5443b3b4044b27d96bd3ee3132473988c9bcb774",
    },
  ),
}

function cudaRuntimeArchive(
  tag: string,
  name: string,
  metadata: LlamaCppAssetMetadata,
): LlamaCppArchive {
  return {
    name,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${name}`,
    ...metadata,
  }
}

type LlamaCppAssetMetadata = {
  size: number
  sha256: string
}

export type LlamaCppArchive = {
  name: string
  url: string
  size: number
  sha256: string
}

export type LlamaCppAsset = LlamaCppArchive & {
  /** Official CUDA runtime/cuBLAS archive, installed beside llama-server. */
  companion?: LlamaCppArchive
}

export type LlamaBinaryTarget = {
  platform: NodeJS.Platform
  arch: string
  backend: HardwareBackend
  cudaVersion?: CudaVersion
}

export function supportsLlamaCppTarget(target: Pick<LlamaBinaryTarget, "platform" | "arch">) {
  return (
    (target.platform === "darwin" || target.platform === "linux" || target.platform === "win32") &&
    (target.arch === "arm64" || target.arch === "x64")
  )
}

export function unsupportedLlamaCppTargetMessage(
  target: Pick<LlamaBinaryTarget, "platform" | "arch">,
) {
  return `Local inference is not supported on ${target.platform}/${target.arch}.`
}

export function llamaRuntimeReleaseTag(cudaVersion?: CudaVersion) {
  return cudaVersion === "13.4" ? CUDA_13_4_RELEASE_TAG : LLAMA_CPP_RELEASE_TAG
}

export function pinnedLlamaCppAsset(target: LlamaBinaryTarget): LlamaCppAsset {
  const releaseTag = llamaRuntimeReleaseTag(target.cudaVersion)
  const windows = target.platform === "win32"
  const extension = windows ? "zip" : "tar.gz"
  let name: string
  if (target.backend === "cuda") {
    if (target.platform === "darwin" || !supportsLlamaCppTarget(target) || !target.cudaVersion)
      throw new Error("CUDA requires a compatible Linux or Windows target.")
    const build = windows ? "win" : "ubuntu"
    name = `llama-${releaseTag}-bin-${build}-cuda-${target.cudaVersion}-${target.arch}.${extension}`
  } else {
    if (!supportsLlamaCppTarget(target)) throw new Error(unsupportedLlamaCppTargetMessage(target))
    const build =
      target.platform === "darwin"
        ? "macos"
        : windows
          ? `win-${target.backend}`
          : target.backend === "cpu"
            ? "ubuntu"
            : "ubuntu-vulkan"
    name = `llama-${releaseTag}-bin-${build}-${target.arch}.${extension}`
  }
  const asset = LLAMA_CPP_ASSETS[name]
  if (!asset) throw new Error(`No llama.cpp asset is pinned for ${target.platform}/${target.arch}.`)
  const archive = {
    name,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${releaseTag}/${name}`,
    ...asset,
  }
  if (target.backend !== "cuda") return archive
  // The companion carries NVIDIA's libraries for the same CUDA version and architecture; every
  // ggml/llama library still comes from the llama.cpp archive.
  const companion = CUDA_RUNTIME_ARCHIVES[`${target.platform}-${target.cudaVersion}-${target.arch}`]
  if (!companion) throw new Error("No CUDA runtime companion is pinned for this target.")
  return { ...archive, companion }
}
