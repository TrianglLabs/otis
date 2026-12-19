import { describe, expect, it } from "vitest"
import {
  llamaRuntimeReleaseTag,
  llamaRuntimeRuns,
  pinnedLlamaCppAsset,
  supportsLlamaCppTarget,
} from "../../src/inference/llama-binary.js"

describe("llama.cpp binary selection", () => {
  it("builds deterministic asset URLs for the pinned release", () => {
    expect(llamaRuntimeReleaseTag({ platform: "darwin", arch: "arm64" })).toBe("b13489")
    expect(pinnedLlamaCppAsset({ platform: "darwin", arch: "arm64", backend: "metal" })).toEqual({
      name: "llama-b13489-bin-macos-arm64.tar.gz",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b13489/llama-b13489-bin-macos-arm64.tar.gz",
      size: 17_850_223,
      sha256: "c0693550a7d4fb29dea809dbc8ff76a7b3ea582229b7c1f16d79e354eead0649",
    })
    expect(pinnedLlamaCppAsset({ platform: "linux", arch: "x64", backend: "vulkan" }).name).toBe(
      "llama-b13489-bin-ubuntu-vulkan-x64.tar.gz",
    )
    expect(pinnedLlamaCppAsset({ platform: "linux", arch: "x64", backend: "cpu" }).name).toBe(
      "llama-b13489-bin-ubuntu-x64.tar.gz",
    )
  })

  it("keeps Intel Macs on upstream's last Intel macOS build", () => {
    const intelMac = { platform: "darwin", arch: "x64" } as const
    expect(llamaRuntimeReleaseTag(intelMac)).toBe("b13171")
    expect(pinnedLlamaCppAsset({ ...intelMac, backend: "cpu" })).toEqual({
      name: "llama-b13171-bin-macos-x64.tar.gz",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-macos-x64.tar.gz",
      size: 12_864_698,
      sha256: "bae9cd399cb4d676a85c736edbc7c0ef4e186a5be615efd0b8d17bdaaff04b86",
    })
  })

  it("runs a model only on a target pinned to its first build or later", () => {
    expect(llamaRuntimeRuns({ platform: "darwin", arch: "arm64" })).toBe(true)
    expect(llamaRuntimeRuns({ platform: "darwin", arch: "arm64" }, 13_489)).toBe(true)
    expect(llamaRuntimeRuns({ platform: "darwin", arch: "arm64" }, 13_490)).toBe(false)
    expect(llamaRuntimeRuns({ platform: "darwin", arch: "x64" }, 13_171)).toBe(true)
    expect(llamaRuntimeRuns({ platform: "darwin", arch: "x64" }, 13_448)).toBe(false)
    expect(llamaRuntimeRuns({ platform: "linux", arch: "x64", cudaVersion: "13.4" }, 13_448)).toBe(
      false,
    )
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
    const asset = pinnedLlamaCppAsset(target)
    expect(llamaRuntimeReleaseTag(target)).toBe(tag)
    expect(asset.name).toBe(`llama-${tag}-bin-ubuntu-cuda-${cudaVersion}-${arch}.tar.gz`)
    expect(asset.url).toBe(
      `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${asset.name}`,
    )
    expect(asset.companion?.name).toBe(`cudart-${asset.name}`)
    expect(asset.companion?.url).toBe(
      `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/cudart-${asset.name}`,
    )
    expect(asset.companion?.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it("rejects incomplete CUDA targets instead of silently selecting Vulkan", () => {
    expect(() => pinnedLlamaCppAsset({ platform: "linux", arch: "x64", backend: "cuda" })).toThrow(
      "compatible Linux or Windows target",
    )
    expect(() =>
      pinnedLlamaCppAsset({
        platform: "linux",
        arch: "arm64",
        backend: "cuda",
        cudaVersion: "12.8",
      }),
    ).toThrow("No llama.cpp asset is pinned for linux/arm64.")
  })

  it("rejects unsupported platforms before a model is selected", () => {
    expect(supportsLlamaCppTarget({ platform: "linux", arch: "x64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "darwin", arch: "arm64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "win32", arch: "x64" })).toBe(true)
    expect(supportsLlamaCppTarget({ platform: "freebsd", arch: "x64" })).toBe(false)
    expect(() => pinnedLlamaCppAsset({ platform: "freebsd", arch: "x64", backend: "cpu" })).toThrow(
      "Local inference is not supported on freebsd/x64.",
    )
  })
})

describe("Windows llama.cpp assets", () => {
  it("pins the zip builds for CPU, Vulkan, and CUDA with NVIDIA's libraries beside them", () => {
    expect(pinnedLlamaCppAsset({ platform: "win32", arch: "x64", backend: "cpu" })).toEqual({
      name: "llama-b13489-bin-win-cpu-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b13489/llama-b13489-bin-win-cpu-x64.zip",
      size: 27_699_450,
      sha256: "1ab2ff207bf1edd28c5703a7a006075deb8a50667a0bc90b6472772863bfa8a2",
    })
    expect(pinnedLlamaCppAsset({ platform: "win32", arch: "arm64", backend: "vulkan" }).name).toBe(
      "llama-b13489-bin-win-vulkan-arm64.zip",
    )
    for (const [arch, cudaVersion, tag] of [
      ["x64", "12.4", "b13489"],
      ["x64", "13.5", "b13489"],
      ["arm64", "13.5", "b13489"],
      ["x64", "13.4", "b11438"],
      ["arm64", "13.4", "b11438"],
    ] as const) {
      const asset = pinnedLlamaCppAsset({ platform: "win32", arch, backend: "cuda", cudaVersion })
      expect(asset.name).toBe(`llama-${tag}-bin-win-cuda-${cudaVersion}-${arch}.zip`)
      expect(asset.companion?.name).toBe(`cudart-llama-bin-win-cuda-${cudaVersion}-${arch}.zip`)
      expect(asset.companion?.url).toBe(
        `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${asset.companion?.name}`,
      )
    }
  })

  it("has no CUDA build for macOS", () => {
    expect(() =>
      pinnedLlamaCppAsset({
        platform: "darwin",
        arch: "x64",
        backend: "cuda",
        cudaVersion: "12.4",
      }),
    ).toThrow("compatible Linux or Windows target")
  })
})
