import type { CudaVersion, HardwareBackend } from "./hardware.js"

const LLAMA_CPP_RELEASE_TAG = "b12867"
/** Upstream's last CUDA 13.4 build, for R615 drivers, which CUDA 13.5's R620 branch excludes. */
const CUDA_13_4_RELEASE_TAG = "b11438"

const LLAMA_CPP_ASSETS: Record<string, LlamaCppAssetMetadata> = {
  "llama-b12867-bin-macos-arm64.tar.gz": {
    size: 16_968_447,
    sha256: "86770616da1c5b9057890adb6d47f101eac06bca20303e00bb24fb23b03393c2",
  },
  "llama-b12867-bin-macos-x64.tar.gz": {
    size: 12_700_839,
    sha256: "63429a0abd5b3a119eb6b4cc79bf9ea006df277d37ebfd9d534e72acf0c917d9",
  },
  "llama-b12867-bin-ubuntu-arm64.tar.gz": {
    size: 19_141_493,
    sha256: "4b761498375b2ceecbcb3172bad15f1b2950b52dc9fe375adbd84475a3cd63cc",
  },
  "llama-b12867-bin-ubuntu-vulkan-arm64.tar.gz": {
    size: 30_305_077,
    sha256: "1d7bf781949d13323d29d8385e0e2be68b9c8e0aac693e8b0bad79e33f946fdf",
  },
  "llama-b12867-bin-ubuntu-vulkan-x64.tar.gz": {
    size: 37_437_143,
    sha256: "8877a74ec98c824625453d98d38b559f27c427e86d8e2050cf50b36ebdd1a419",
  },
  "llama-b12867-bin-ubuntu-x64.tar.gz": {
    size: 23_601_160,
    sha256: "2c5ceea3c69db7968b4d78f5f5e24aed497751ba79c72da5259b728cba96c0b9",
  },
  "llama-b12867-bin-ubuntu-cuda-12.8-x64.tar.gz": {
    size: 227_421_431,
    sha256: "a02e78345dc089268801c9b9c68b05ebb7fc8abbc1ab73a00158b60bb1c7f532",
  },
  "llama-b12867-bin-ubuntu-cuda-13.5-x64.tar.gz": {
    size: 231_502_501,
    sha256: "58715de8ef08a7da8433ca723e2201f953b174c942a056ebd9ec35b9af0beaae",
  },
  "llama-b12867-bin-ubuntu-cuda-13.5-arm64.tar.gz": {
    size: 226_499_576,
    sha256: "fa2820bca57c8b556b80dbbef635c5dc78aff60c236b382263d3b4ab6704d0f2",
  },
  "llama-b12867-bin-win-cpu-arm64.zip": {
    size: 13_445_855,
    sha256: "f23efc747b2655c5c627b26ac1389c4bc9d69daf9eda51718eeff3af4c12b1f0",
  },
  "llama-b12867-bin-win-cpu-x64.zip": {
    size: 25_420_652,
    sha256: "50d77f0d1e0f0da66d9e33b932eb9302683ccd96a55140ed9721e8061d1d1324",
  },
  "llama-b12867-bin-win-vulkan-arm64.zip": {
    size: 27_022_283,
    sha256: "9989eebb01b807bf65f87bf5bc2511c82a82991b97fe3115c89d6dff9fcb177e",
  },
  "llama-b12867-bin-win-vulkan-x64.zip": {
    size: 39_438_523,
    sha256: "509ce0b050be2ff70b8b119596609f2a537a3e3a0c60b5a2a34929443c55c37f",
  },
  "llama-b12867-bin-win-cuda-12.4-x64.zip": {
    size: 371_684_597,
    sha256: "a29f6e85d0f4391a7b794a44789b147c171840c82d96046a77b45047624613f0",
  },
  "llama-b12867-bin-win-cuda-13.5-x64.zip": {
    size: 232_588_944,
    sha256: "326f15ced3ec7f9e25fec8ebfc0181d31cc9d688f5475b730cf5f6378490288a",
  },
  "llama-b12867-bin-win-cuda-13.5-arm64.zip": {
    size: 219_805_797,
    sha256: "0f95db36e857eb1a7af7bd5f5f42afa4aaf3fa1674f327ee597cf3fc0894f666",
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
    "cudart-llama-b12867-bin-ubuntu-cuda-12.8-x64.tar.gz",
    {
      size: 594_379_772,
      sha256: "7f17a27b50f49ef81fc9220c75b36c4ca2fa6b8ec666f3bff7e597ea82e16a82",
    },
  ),
  "linux-13.5-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b12867-bin-ubuntu-cuda-13.5-x64.tar.gz",
    {
      size: 444_080_239,
      sha256: "cf749d2f1342aaa2087771152aa7c95b0e7f3c548ddf723d25f69f56ba9d75c7",
    },
  ),
  "linux-13.5-arm64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b12867-bin-ubuntu-cuda-13.5-arm64.tar.gz",
    {
      size: 559_873_847,
      sha256: "a0abdc3e32a4f7bbe3c6234cbf5c5178f98bedf1d3de65e7c26fc37982360992",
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
