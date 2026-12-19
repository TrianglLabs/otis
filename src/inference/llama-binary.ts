import type { CudaVersion, HardwareBackend } from "./hardware.js"

const LLAMA_CPP_RELEASE_TAG = "b13489"
/** Upstream's last CUDA 13.4 build, for R615 drivers, which CUDA 13.5's R620 branch excludes. */
const CUDA_13_4_RELEASE_TAG = "b11438"
/** Upstream's last Intel macOS build; later releases build macOS for arm64 only. */
const MACOS_X64_RELEASE_TAG = "b13171"

const LLAMA_CPP_ASSETS: Record<string, LlamaCppAssetMetadata> = {
  "llama-b13489-bin-macos-arm64.tar.gz": {
    size: 17_850_223,
    sha256: "c0693550a7d4fb29dea809dbc8ff76a7b3ea582229b7c1f16d79e354eead0649",
  },
  "llama-b13489-bin-ubuntu-arm64.tar.gz": {
    size: 20_201_909,
    sha256: "d1112d37e5e2d39cfd388bf035539dbcb1289a05ab3c79e144a7edcadf8876df",
  },
  "llama-b13489-bin-ubuntu-vulkan-arm64.tar.gz": {
    size: 24_749_852,
    sha256: "5dd185dc55ab3db7c278bc2d0350fa5c18c581465ce3d0806cc68a949852666b",
  },
  "llama-b13489-bin-ubuntu-vulkan-x64.tar.gz": {
    size: 29_358_449,
    sha256: "273b092ba7299bb968ffe004798f441852861f528af8000c79830cde172c7714",
  },
  "llama-b13489-bin-ubuntu-x64.tar.gz": {
    size: 24_789_708,
    sha256: "80644bc12ebec962006cc863ffa85656ea457238023c82dc5a9a810970e72584",
  },
  "llama-b13489-bin-ubuntu-cuda-12.8-x64.tar.gz": {
    size: 253_899_272,
    sha256: "fd516abf3b9074d71195a0f6c920f7b2649a1aebcbc7e4a7c2cf6d7389d00dfe",
  },
  "llama-b13489-bin-ubuntu-cuda-13.5-x64.tar.gz": {
    size: 238_047_003,
    sha256: "80f0abc7ec1fe82a02ebff3a8ae2fa9aac114562f1a86003c28c80bc4a249d4e",
  },
  "llama-b13489-bin-ubuntu-cuda-13.5-arm64.tar.gz": {
    size: 233_269_745,
    sha256: "1a125829df41146b169c491c5dcd9042af08946028b2a90bf67bcacefbed370c",
  },
  "llama-b13489-bin-win-cpu-arm64.zip": {
    size: 15_528_206,
    sha256: "13ae617297a808b94361c0878f76c542adebdfa22db366c0f30ee29c3192d215",
  },
  "llama-b13489-bin-win-cpu-x64.zip": {
    size: 27_699_450,
    sha256: "1ab2ff207bf1edd28c5703a7a006075deb8a50667a0bc90b6472772863bfa8a2",
  },
  "llama-b13489-bin-win-vulkan-arm64.zip": {
    size: 19_201_095,
    sha256: "f556635c6655f48a096ba1bb67cf321e49e5d83dcde9983d454b77644891738f",
  },
  "llama-b13489-bin-win-vulkan-x64.zip": {
    size: 31_021_227,
    sha256: "62464300050f537e665986b54210ea7018cb3069a632ad09218221598a8649eb",
  },
  "llama-b13489-bin-win-cuda-12.4-x64.zip": {
    size: 407_531_303,
    sha256: "9b5fdb49b571acef613ba2bbb1db9afb2a803bbfcec23a2272cfdf360063feb0",
  },
  "llama-b13489-bin-win-cuda-13.5-x64.zip": {
    size: 240_125_921,
    sha256: "cc709e3456156fa67d951a5b745989fd89dfa738ffdaa4fdadba1c80bbf4375f",
  },
  "llama-b13489-bin-win-cuda-13.5-arm64.zip": {
    size: 227_202_144,
    sha256: "2baf46ea7386ba0fdf16460ebbd7f0e005737cb7a86fa9793325b136de5c89f9",
  },
  "llama-b13171-bin-macos-x64.tar.gz": {
    size: 12_864_698,
    sha256: "bae9cd399cb4d676a85c736edbc7c0ef4e186a5be615efd0b8d17bdaaff04b86",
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
    "cudart-llama-b13489-bin-ubuntu-cuda-12.8-x64.tar.gz",
    {
      size: 594_373_585,
      sha256: "9d438ae3f734860ef512a60695941c4094c5822a3f393c43c159011cd8bf67d6",
    },
  ),
  "linux-13.5-x64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b13489-bin-ubuntu-cuda-13.5-x64.tar.gz",
    {
      size: 444_080_297,
      sha256: "4767ac8f307aa58fc5785ae45d500acbe4b73d2a95ece661ccca85496b8de176",
    },
  ),
  "linux-13.5-arm64": cudaRuntimeArchive(
    LLAMA_CPP_RELEASE_TAG,
    "cudart-llama-b13489-bin-ubuntu-cuda-13.5-arm64.tar.gz",
    {
      size: 559_873_912,
      sha256: "de68363e73cb1d6c5b1d86ca61ceedc9ffd269448a82f6de96300a4309259dc7",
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

export function llamaRuntimeReleaseTag(
  target: Pick<LlamaBinaryTarget, "platform" | "arch" | "cudaVersion">,
) {
  if (target.cudaVersion === "13.4") return CUDA_13_4_RELEASE_TAG
  if (target.platform === "darwin" && target.arch === "x64") return MACOS_X64_RELEASE_TAG
  return LLAMA_CPP_RELEASE_TAG
}

/** Whether the target's pinned build is `minimumBuild` or newer, the first that runs a model. */
export function llamaRuntimeRuns(
  target: Pick<LlamaBinaryTarget, "platform" | "arch" | "cudaVersion">,
  minimumBuild = 0,
) {
  return Number(llamaRuntimeReleaseTag(target).slice(1)) >= minimumBuild
}

export function pinnedLlamaCppAsset(target: LlamaBinaryTarget): LlamaCppAsset {
  const releaseTag = llamaRuntimeReleaseTag(target)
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
