import { describe, expect, it } from "vitest"
import {
  type LlamaCppRelease,
  latestLlamaCppRelease,
  llamaCppAsset,
  llamaRuntimeReleaseTag,
  llamaRuntimeRuns,
  supportsLlamaCppTarget,
} from "../../src/inference/llama-binary.js"

const mac = { platform: "darwin", arch: "arm64", backend: "metal" } as const
const RELEASES = "https://github.com/ggml-org/llama.cpp/releases/download"
const sha = (seed: number) => seed.toString(16).padStart(64, "0")

describe("llama.cpp binary selection", () => {
  it("builds deterministic asset URLs for the pinned release", () => {
    expect(llamaRuntimeReleaseTag(mac)).toBe("b13489")
    expect(llamaCppAsset(mac)).toEqual({
      tag: "b13489",
      name: "llama-b13489-bin-macos-arm64.tar.gz",
      url: `${RELEASES}/b13489/llama-b13489-bin-macos-arm64.tar.gz`,
      size: 17_850_223,
      sha256: "c0693550a7d4fb29dea809dbc8ff76a7b3ea582229b7c1f16d79e354eead0649",
    })
    expect(llamaCppAsset({ platform: "linux", arch: "x64", backend: "vulkan" }).name).toBe(
      "llama-b13489-bin-ubuntu-vulkan-x64.tar.gz",
    )
    expect(llamaCppAsset({ platform: "linux", arch: "x64", backend: "cpu" }).name).toBe(
      "llama-b13489-bin-ubuntu-x64.tar.gz",
    )
  })

  it("keeps Intel Macs on upstream's last Intel macOS build", () => {
    const intelMac = { platform: "darwin", arch: "x64", backend: "cpu" } as const
    expect(llamaRuntimeReleaseTag(intelMac)).toBe("b13171")
    expect(llamaCppAsset(intelMac)).toEqual({
      tag: "b13171",
      name: "llama-b13171-bin-macos-x64.tar.gz",
      url: `${RELEASES}/b13171/llama-b13171-bin-macos-x64.tar.gz`,
      size: 12_864_698,
      sha256: "bae9cd399cb4d676a85c736edbc7c0ef4e186a5be615efd0b8d17bdaaff04b86",
    })
  })

  it("runs a model only on a target pinned to its first build or later", () => {
    const intelMac = { platform: "darwin", arch: "x64", backend: "cpu" } as const
    const cuda134 = {
      platform: "linux",
      arch: "x64",
      backend: "cuda",
      cudaVersion: "13.4",
    } as const
    expect(llamaRuntimeRuns(mac)).toBe(true)
    expect(llamaRuntimeRuns(mac, 13_489)).toBe(true)
    expect(llamaRuntimeRuns(mac, 13_490)).toBe(false)
    expect(llamaRuntimeRuns(intelMac, 13_171)).toBe(true)
    expect(llamaRuntimeRuns(intelMac, 13_448)).toBe(false)
    expect(llamaRuntimeRuns(cuda134, 13_448)).toBe(false)
  })

  it.each([
    ["x64", "12.8", "b13489"],
    ["x64", "13.5", "b13489"],
    ["arm64", "13.5", "b13489"],
    // R615 drivers keep the last 13.4 release, since 13.5 needs R620.
    ["x64", "13.4", "b11438"],
    ["arm64", "13.4", "b11438"],
  ] as const)("pairs Linux %s CUDA %s with the matching official runtime libraries from %s", (arch, cudaVersion, tag) => {
    const target = { platform: "linux", arch, backend: "cuda", cudaVersion } as const
    const asset = llamaCppAsset(target)
    expect(llamaRuntimeReleaseTag(target)).toBe(tag)
    expect(asset.tag).toBe(tag)
    expect(asset.name).toBe(`llama-${tag}-bin-ubuntu-cuda-${cudaVersion}-${arch}.tar.gz`)
    expect(asset.url).toBe(`${RELEASES}/${tag}/${asset.name}`)
    expect(asset.companion?.name).toBe(`cudart-${asset.name}`)
    expect(asset.companion?.url).toBe(`${RELEASES}/${tag}/cudart-${asset.name}`)
    expect(asset.companion?.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it("rejects incomplete CUDA targets instead of silently selecting Vulkan", () => {
    expect(() => llamaCppAsset({ platform: "linux", arch: "x64", backend: "cuda" })).toThrow(
      "compatible Linux or Windows target",
    )
    expect(() =>
      llamaCppAsset({ platform: "linux", arch: "arm64", backend: "cuda", cudaVersion: "12.8" }),
    ).toThrow("No llama.cpp asset is pinned for linux/arm64.")
  })

  it("rejects unsupported platforms before a model is selected", () => {
    expect(supportsLlamaCppTarget({ platform: "linux", arch: "x64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "darwin", arch: "arm64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "win32", arch: "x64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "freebsd", arch: "x64" })).toBe(false)
    expect(() => llamaCppAsset({ platform: "freebsd", arch: "x64", backend: "cpu" })).toThrow(
      "Local inference is not supported on freebsd/x64.",
    )
  })
})

describe("Windows llama.cpp assets", () => {
  it("pins the zip builds for CPU, Vulkan, and CUDA with NVIDIA's libraries beside them", () => {
    expect(llamaCppAsset({ platform: "win32", arch: "x64", backend: "cpu" })).toEqual({
      tag: "b13489",
      name: "llama-b13489-bin-win-cpu-x64.zip",
      url: `${RELEASES}/b13489/llama-b13489-bin-win-cpu-x64.zip`,
      size: 27_699_450,
      sha256: "1ab2ff207bf1edd28c5703a7a006075deb8a50667a0bc90b6472772863bfa8a2",
    })
    expect(llamaCppAsset({ platform: "win32", arch: "arm64", backend: "vulkan" }).name).toBe(
      "llama-b13489-bin-win-vulkan-arm64.zip",
    )
    for (const [arch, cudaVersion, tag] of [
      ["x64", "12.4", "b13489"],
      ["x64", "13.5", "b13489"],
      ["arm64", "13.5", "b13489"],
      ["x64", "13.4", "b11438"],
      ["arm64", "13.4", "b11438"],
    ] as const) {
      const asset = llamaCppAsset({ platform: "win32", arch, backend: "cuda", cudaVersion })
      expect(asset.name).toBe(`llama-${tag}-bin-win-cuda-${cudaVersion}-${arch}.zip`)
      expect(asset.companion?.name).toBe(`cudart-llama-bin-win-cuda-${cudaVersion}-${arch}.zip`)
      expect(asset.companion?.url).toBe(`${RELEASES}/${tag}/${asset.companion?.name}`)
    }
  })

  it("has no CUDA build for macOS", () => {
    expect(() =>
      llamaCppAsset({ platform: "darwin", arch: "x64", backend: "cuda", cudaVersion: "12.4" }),
    ).toThrow("compatible Linux or Windows target")
  })
})

describe("llama.cpp updates", () => {
  const update: LlamaCppRelease = {
    tag: "b13518",
    assets: {
      "llama-b13518-bin-macos-arm64.tar.gz": { size: 18_000_000, sha256: sha(1) },
      "llama-b13518-bin-ubuntu-cuda-13.5-x64.tar.gz": { size: 400_000_000, sha256: sha(2) },
    },
  }

  it("runs a newer build the user moved to, where it has this computer's archive", () => {
    expect(llamaCppAsset(mac, update)).toEqual({
      tag: "b13518",
      name: "llama-b13518-bin-macos-arm64.tar.gz",
      url: `${RELEASES}/b13518/llama-b13518-bin-macos-arm64.tar.gz`,
      size: 18_000_000,
      sha256: sha(1),
    })
    expect(llamaRuntimeReleaseTag(mac, update)).toBe("b13518")
    expect(llamaRuntimeRuns(mac, 13_510, update)).toBe(true)
    // The same update has no Vulkan archive, so a Vulkan machine stays on the pinned build.
    const vulkan = { platform: "linux", arch: "x64", backend: "vulkan" } as const
    expect(llamaCppAsset(vulkan, update).tag).toBe("b13489")
    expect(llamaRuntimeRuns(vulkan, 13_510, update)).toBe(false)
  })

  it("needs NVIDIA's libraries in the same build before a CUDA machine moves to it", () => {
    const cuda = { platform: "linux", arch: "x64", backend: "cuda", cudaVersion: "13.5" } as const
    expect(llamaRuntimeReleaseTag(cuda, update)).toBe("b13489")
    const complete: LlamaCppRelease = {
      tag: update.tag,
      assets: {
        ...update.assets,
        "cudart-llama-b13518-bin-ubuntu-cuda-13.5-x64.tar.gz": { size: 9, sha256: sha(3) },
      },
    }
    expect(llamaCppAsset(cuda, complete).companion?.sha256).toBe(sha(3))
  })

  it("leaves an update behind once Otis pins a newer build", () => {
    const older: LlamaCppRelease = {
      tag: "b13400",
      assets: { "llama-b13400-bin-macos-arm64.tar.gz": { size: 1, sha256: sha(4) } },
    }
    expect(llamaRuntimeReleaseTag(mac, older)).toBe("b13489")
    expect(llamaCppAsset(mac, older).sha256).not.toBe(sha(4))
  })

  it("finds the newest build with a verified archive for this computer", async () => {
    const requests: string[] = []
    const fake = (async (input: string | URL | Request) => {
      requests.push(String(input))
      return Response.json([
        // Upstream's stable releases carry no binaries and trail the per-build ones.
        { tag_name: "v1.2.0", draft: false, assets: [asset("nightly-tag.txt", sha(9))] },
        { tag_name: "b13530", draft: true, assets: [asset("llama-b13530-bin-macos-arm64.tar.gz")] },
        { tag_name: "b13525", draft: false, assets: [asset("llama-b13525-bin-ubuntu-x64.tar.gz")] },
        {
          tag_name: "b13520",
          draft: false,
          assets: [{ ...asset("llama-b13520-bin-macos-arm64.tar.gz"), digest: null }],
        },
        {
          tag_name: "b13518",
          draft: false,
          assets: [
            asset("llama-b13518-bin-macos-arm64.tar.gz", sha(1)),
            asset("llama-b13518-bin-macos-x64.tar.gz", sha(5)),
            asset("llama-b13518-bin-win-cpu-arm64.zip", sha(6)),
          ],
        },
      ])
    }) as typeof fetch
    await expect(latestLlamaCppRelease(mac, { fetch: fake })).resolves.toEqual({
      tag: "b13518",
      assets: { "llama-b13518-bin-macos-arm64.tar.gz": { size: 100, sha256: sha(1) } },
    })
    expect(requests).toEqual([
      "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30",
    ])
  })

  it("says why no update could be found", async () => {
    const failing = (async () => new Response("rate limited", { status: 403 })) as typeof fetch
    await expect(latestLlamaCppRelease(mac, { fetch: failing })).rejects.toThrow(
      "Could not check for llama.cpp updates (HTTP 403).",
    )
    const empty = (async () => Response.json([])) as typeof fetch
    await expect(latestLlamaCppRelease(mac, { fetch: empty })).rejects.toThrow(
      "No recent llama.cpp build has an archive for this computer.",
    )
  })
})

function asset(name: string, sha256 = sha(0)) {
  return { name, size: 100, digest: `sha256:${sha256}` }
}
