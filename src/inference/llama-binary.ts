import type { CudaVersion, HardwareBackend } from "./hardware.js"

const LLAMA_CPP_RELEASE_TAG = "b13489"
/** Upstream's last CUDA 13.4 build, for R615 drivers, which CUDA 13.5's R620 branch excludes. */
export const CUDA_13_4_RELEASE_TAG = "b11438"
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
  // NVIDIA's runtime/cuBLAS libraries, from the official companion archives; 13.4 builds take
  // them from the 13.4 release.
  "cudart-llama-b13489-bin-ubuntu-cuda-12.8-x64.tar.gz": {
    size: 594_373_585,
    sha256: "9d438ae3f734860ef512a60695941c4094c5822a3f393c43c159011cd8bf67d6",
  },
  "cudart-llama-b13489-bin-ubuntu-cuda-13.5-x64.tar.gz": {
    size: 444_080_297,
    sha256: "4767ac8f307aa58fc5785ae45d500acbe4b73d2a95ece661ccca85496b8de176",
  },
  "cudart-llama-b13489-bin-ubuntu-cuda-13.5-arm64.tar.gz": {
    size: 559_873_912,
    sha256: "de68363e73cb1d6c5b1d86ca61ceedc9ffd269448a82f6de96300a4309259dc7",
  },
  "cudart-llama-b11438-bin-ubuntu-cuda-13.4-x64.tar.gz": {
    size: 440_236_663,
    sha256: "6ab3154c677a23d2d475f7ed4358292cb8d1c4b1f5a68534cad813e0a62d2e83",
  },
  "cudart-llama-b11438-bin-ubuntu-cuda-13.4-arm64.tar.gz": {
    size: 552_522_170,
    sha256: "703e7f7cbab48f68ac6e8556194419cd9f06614d4354b7597941ca58a5b8b92c",
  },
  "cudart-llama-bin-win-cuda-12.4-x64.zip": {
    size: 391_443_627,
    sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
  },
  "cudart-llama-bin-win-cuda-13.5-x64.zip": {
    size: 426_314_199,
    sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
  },
  "cudart-llama-bin-win-cuda-13.5-arm64.zip": {
    size: 278_821_062,
    sha256: "f89e7b2457f627d052dd99f42205ddfd01964454809754cdc649cffc74320dca",
  },
  "cudart-llama-bin-win-cuda-13.4-x64.zip": {
    size: 423_535_356,
    sha256: "738f8c251ac22b70c3ae6f83a10cf222725df0395246a2cf58f32bdb85fbe668",
  },
  "cudart-llama-bin-win-cuda-13.4-arm64.zip": {
    size: 153_262_407,
    sha256: "642dcde8805b3e3165ca710a5443b3b4044b27d96bd3ee3132473988c9bcb774",
  },
}

const RELEASES_URL = "https://github.com/ggml-org/llama.cpp/releases/download"

type LlamaCppAssetMetadata = {
  size: number
  sha256: string
}

/**
 * A llama.cpp build the user updated to: its tag, and the size and SHA-256 GitHub published for
 * each archive of this platform and architecture, which every later download is verified against.
 */
export type LlamaCppRelease = { tag: string; assets: Record<string, LlamaCppAssetMetadata> }

export type LlamaCppArchive = LlamaCppAssetMetadata & {
  name: string
  url: string
}

export type LlamaCppAsset = LlamaCppArchive & {
  tag: string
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

/** The build Otis was tested with for a target; Intel Macs and CUDA 13.4 stay on their last. */
function pinnedTag(target: Pick<LlamaBinaryTarget, "platform" | "arch" | "cudaVersion">) {
  if (target.cudaVersion === "13.4") return CUDA_13_4_RELEASE_TAG
  if (target.platform === "darwin" && target.arch === "x64") return MACOS_X64_RELEASE_TAG
  return LLAMA_CPP_RELEASE_TAG
}

/**
 * The archive `tag` builds for the target, among `assets`; for CUDA, with NVIDIA's libraries for
 * the same version and architecture beside it. None when either is missing.
 */
function releaseAsset(
  tag: string,
  assets: Record<string, LlamaCppAssetMetadata>,
  target: LlamaBinaryTarget,
): LlamaCppAsset | undefined {
  const windows = target.platform === "win32"
  const extension = windows ? "zip" : "tar.gz"
  const archive = (name: string) =>
    assets[name] && { name, url: `${RELEASES_URL}/${tag}/${name}`, ...assets[name] }
  if (target.backend !== "cuda") {
    const build =
      target.platform === "darwin"
        ? "macos"
        : windows
          ? `win-${target.backend}`
          : target.backend === "cpu"
            ? "ubuntu"
            : "ubuntu-vulkan"
    const main = archive(`llama-${tag}-bin-${build}-${target.arch}.${extension}`)
    return main && { ...main, tag }
  }
  const build = `${windows ? "win" : "ubuntu"}-cuda-${target.cudaVersion}-${target.arch}.${extension}`
  const main = archive(`llama-${tag}-bin-${build}`)
  // Every ggml/llama library still comes from the llama.cpp archive.
  const companion = archive(
    windows ? `cudart-llama-bin-${build}` : `cudart-llama-${tag}-bin-${build}`,
  )
  return main && companion && { ...main, tag, companion }
}

/**
 * The user's update for the target, while it builds for it and is newer than the pinned build; a
 * later Otis that pins past it leaves it behind.
 */
function updateAsset(target: LlamaBinaryTarget, release?: LlamaCppRelease) {
  if (!release || Number(release.tag.slice(1)) <= Number(pinnedTag(target).slice(1))) return
  return releaseAsset(release.tag, release.assets, target)
}

/** The build a target runs: the user's update when it applies, else the pinned one. */
export function llamaRuntimeReleaseTag(target: LlamaBinaryTarget, release?: LlamaCppRelease) {
  return updateAsset(target, release)?.tag ?? pinnedTag(target)
}

/** Whether the build a target runs is `minimumBuild` or newer, the first that runs a model. */
export function llamaRuntimeRuns(
  target: LlamaBinaryTarget,
  minimumBuild = 0,
  release?: LlamaCppRelease,
) {
  return Number(llamaRuntimeReleaseTag(target, release).slice(1)) >= minimumBuild
}

export function llamaCppAsset(target: LlamaBinaryTarget, release?: LlamaCppRelease) {
  if (target.backend === "cuda") {
    if (target.platform === "darwin" || !supportsLlamaCppTarget(target) || !target.cudaVersion)
      throw new Error("CUDA requires a compatible Linux or Windows target.")
  } else if (!supportsLlamaCppTarget(target))
    throw new Error(unsupportedLlamaCppTargetMessage(target))
  const asset =
    updateAsset(target, release) ?? releaseAsset(pinnedTag(target), LLAMA_CPP_ASSETS, target)
  if (!asset) throw new Error(`No llama.cpp asset is pinned for ${target.platform}/${target.arch}.`)
  return asset
}

/**
 * The newest llama.cpp build with an archive for the target. Upstream publishes one for nearly
 * every merge, as a prerelease; its stable versions trail the build Otis pins. Only archives
 * GitHub published a SHA-256 for are kept, and only this platform's and architecture's.
 */
export async function latestLlamaCppRelease(
  target: LlamaBinaryTarget,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<LlamaCppRelease> {
  const response = await (options.fetch ?? fetch)(
    "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30",
    {
      headers: { accept: "application/vnd.github+json", "user-agent": "otis" },
      signal: options.signal,
    },
  )
  if (!response.ok)
    throw new Error(`Could not check for llama.cpp updates (HTTP ${response.status}).`)
  const releases = (await response.json()) as {
    tag_name: string
    draft: boolean
    assets: { name: string; size: number; digest: string | null }[]
  }[]
  const platform = { darwin: "macos", win32: "win" }[target.platform as string] ?? "ubuntu"
  const suffix = `-${target.arch}.${target.platform === "win32" ? "zip" : "tar.gz"}`
  for (const { tag_name: tag, draft, assets } of releases) {
    if (draft || !/^b\d+$/.test(tag)) continue
    const verified = assets.flatMap(({ name, size, digest }) => {
      const sha256 = /^sha256:([0-9a-f]{64})$/.exec(digest ?? "")?.[1]
      const ours = name.includes(`-bin-${platform}-`) && name.endsWith(suffix)
      return sha256 && ours ? [[name, { size, sha256 }] as const] : []
    })
    const release = { tag, assets: Object.fromEntries(verified) }
    if (releaseAsset(tag, release.assets, target)) return release
  }
  throw new Error("No recent llama.cpp build has an archive for this computer.")
}
