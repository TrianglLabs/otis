import { describe, expect, it } from "vitest"
import {
  llamaRuntimeReleaseTag,
  pinnedLlamaCppAsset,
  supportsLlamaCppTarget,
} from "../../src/inference/llama-binary.js"

describe("llama.cpp binary selection", () => {
  it("builds deterministic asset URLs for the pinned release", () => {
    expect(llamaRuntimeReleaseTag()).toBe("b12931")
    expect(pinnedLlamaCppAsset({ platform: "darwin", arch: "arm64", backend: "metal" })).toEqual({
      name: "llama-b12931-bin-macos-arm64.tar.gz",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12931/llama-b12931-bin-macos-arm64.tar.gz",
      size: 17_056_774,
      sha256: "7895967b0e1389f6e7b00c6e1cd4104adee1824a4b7f752e89a8e90656684696",
    })
    expect(pinnedLlamaCppAsset({ platform: "linux", arch: "x64", backend: "vulkan" }).name).toBe(
      "llama-b12931-bin-ubuntu-vulkan-x64.tar.gz",
    )
    expect(pinnedLlamaCppAsset({ platform: "linux", arch: "x64", backend: "cpu" }).name).toBe(
      "llama-b12931-bin-ubuntu-x64.tar.gz",
    )
  })

  it.each([
    ["x64", "12.8", "b12931"],
    ["x64", "13.5", "b12931"],
    ["arm64", "13.5", "b12931"],
    // R615 drivers keep the last 13.4 release, since 13.5 needs R620.
    ["x64", "13.4", "b11438"],
    ["arm64", "13.4", "b11438"],
  ] as const)("pairs Linux %s CUDA %s with the matching official runtime libraries from %s", (arch, cudaVersion, tag) => {
    const asset = pinnedLlamaCppAsset({ platform: "linux", arch, backend: "cuda", cudaVersion })
    expect(llamaRuntimeReleaseTag(cudaVersion)).toBe(tag)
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
      name: "llama-b12931-bin-win-cpu-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12931/llama-b12931-bin-win-cpu-x64.zip",
      size: 25_569_512,
      sha256: "721df5b2148d5a9a18df313943395253a9120c9fa94ff31ecf46072d17a1678e",
    })
    expect(pinnedLlamaCppAsset({ platform: "win32", arch: "arm64", backend: "vulkan" }).name).toBe(
      "llama-b12931-bin-win-vulkan-arm64.zip",
    )
    for (const [arch, cudaVersion, tag] of [
      ["x64", "12.4", "b12931"],
      ["x64", "13.5", "b12931"],
      ["arm64", "13.5", "b12931"],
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
