import { describe, expect, it } from "vitest"
import type { HardwareProbe } from "../../src/inference/hardware.js"
import {
  findLocalModel,
  LOCAL_MODELS,
  type LocalModelSpec,
  localModelWeightBytes,
} from "../../src/inference/local-catalog.js"
import {
  estimateLocalFit,
  fitLocalModel,
  memoryRequiredFor,
} from "../../src/inference/local-fit.js"

const GIBIBYTE = 1024 ** 3
const MEBIBYTE = 1024 ** 2

const apple128: HardwareProbe = {
  platform: "darwin",
  arch: "arm64",
  totalMemoryBytes: 128 * 1024 ** 3,
  gpuMemoryBytes: 96 * 1024 ** 3,
  backend: "metal",
  unifiedMemory: true,
  gpuCount: 1,
}

const apple16: HardwareProbe = {
  ...apple128,
  totalMemoryBytes: 16 * 1024 ** 3,
  gpuMemoryBytes: Math.floor((16 * 1024 ** 3 * 2) / 3),
}

const linux32: HardwareProbe = {
  platform: "linux",
  arch: "x64",
  backend: "vulkan",
  unifiedMemory: false,
  totalMemoryBytes: 64 * 1024 ** 3,
  gpuMemoryBytes: 32 * 1024 ** 3,
  gpuCount: 1,
}

describe("local model fit", () => {
  it("sizes dedicated-GPU context after weights, cache, buffers, and device headroom", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const fit = fitLocalModel(qwen, linux32)
    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(false)
    expect(fit.memoryAvailableBytes).toBe(31 * 1024 ** 3)
    expect(fit.contextLength).toBe(185_344)
    // Qwen: 16 full-attention layers, 4 KV heads, 256 dimensions, f16 K+V.
    const footprint =
      localModelWeightBytes(qwen) +
      16 * 4 * 256 * 4 * fit.contextLength +
      runtimeOverhead(qwen, fit.contextLength)
    expect(fit.memoryRequiredBytes).toBe(footprint)
    expect(footprint).toBeLessThanOrEqual(fit.memoryAvailableBytes)
    expect(footprint + 16 * 4 * 256 * 4 * 1_024).toBeGreaterThan(fit.memoryAvailableBytes)
    // Underdog Saluki shares Qwen3.8's KV geometry.
    const saluki = findLocalModel("ConwayResearch/Underdog-Saluki-27B-1.0")
    if (!saluki) throw new Error("missing catalog entry")
    expect(kvCacheBytes(saluki, fit.contextLength)).toBe(16 * 4 * 256 * 4 * fit.contextLength)
  })

  it("keeps a weights-only fit selectable with CPU offload at 64K", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const hardware = { ...linux32, gpuMemoryBytes: 20 * 1024 ** 3 }
    expect(localModelWeightBytes(qwen)).toBeLessThan(19 * 1024 ** 3)
    const fit = fitLocalModel(qwen, hardware)
    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(true)
    expect(fit.contextLength).toBe(65_536)
    expect(fit.memoryRequiredBytes).toBeGreaterThan(19 * 1024 ** 3)
    expect(fit.memoryRequiredBytes).toBeLessThan(fit.memoryAvailableBytes)
    // The 64K footprint with the vision projector is 23.43 GiB: past a 24 GB card's 23 GiB budget,
    // inside a 25 GB card's with a little context to spare.
    expect(fitLocalModel(qwen, { ...linux32, gpuMemoryBytes: 24 * 1024 ** 3 })).toMatchObject({
      requiresCpuOffload: true,
      contextLength: 65_536,
    })
    expect(fitLocalModel(qwen, { ...linux32, gpuMemoryBytes: 25 * 1024 ** 3 })).toMatchObject({
      requiresCpuOffload: false,
      contextLength: 73_728,
    })
  })

  it("holds a GPU-resident model without host RAM for its layers", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const fit = fitLocalModel(qwen, { ...linux32, totalMemoryBytes: 16 * 1024 ** 3 })
    expect(fit).toMatchObject({
      available: true,
      requiresCpuOffload: false,
      contextLength: 185_344,
      memoryAvailableBytes: 31 * 1024 ** 3,
    })
  })

  it("keeps the 27B and 31B models selectable on 16 GB RAM with a 20 GB card", () => {
    const hardware = {
      ...linux32,
      totalMemoryBytes: 16 * 1024 ** 3,
      gpuMemoryBytes: 20 * 1024 ** 3,
    }
    for (const id of ["Qwen/Qwen3.8-27B", "google/gemma-4-31B-it"]) {
      const model = findLocalModel(id)
      if (!model) throw new Error("missing catalog entry")
      const fit = fitLocalModel(model, hardware)
      // Only the layers that spill past the 19 GiB GPU budget need the 14 GiB host pool.
      expect(fit).toMatchObject({
        available: true,
        requiresCpuOffload: true,
        contextLength: 65_536,
        memoryAvailableBytes: 33 * 1024 ** 3,
      })
      expect(fit.memoryRequiredBytes).toBeGreaterThan(19 * 1024 ** 3)
    }
    // GPU plus host still has to hold the minimum footprint.
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const small = { ...hardware, totalMemoryBytes: 8 * 1024 ** 3, gpuMemoryBytes: 8 * 1024 ** 3 }
    expect(fitLocalModel(qwen, small)).toMatchObject({
      available: false,
      requiresCpuOffload: false,
      memoryAvailableBytes: 13 * 1024 ** 3,
    })
  })

  it.each(["cpu", "unknown GPU"])("uses the full host budget with %s inference", (mode) => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const hardware: HardwareProbe =
      mode === "cpu" ? { ...linux32, backend: "cpu" } : { ...linux32, gpuMemoryBytes: undefined }
    const fit = fitLocalModel(qwen, hardware)
    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(false)
    expect(fit.contextLength).toBe(qwen.nativeContextLength)
  })

  it("gives each model its native context when memory allows", () => {
    const apple1024 = appleHardware(1024)
    for (const model of LOCAL_MODELS) {
      const fit = fitLocalModel(model, apple1024)
      expect(fit.available).toBe(true)
      expect(fit.contextLength).toBe(model.nativeContextLength)
    }
  })

  it("hides Qwen3.8 on a 24 GB Mac when it cannot sustain 64K context", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    const fit = fitLocalModel(qwen, appleHardware(24))
    expect(fit.available).toBe(false)
    expect(fit.contextLength).toBe(65_536)
    expect(fit.memoryRequiredBytes).toBeGreaterThan(fit.memoryAvailableBytes)
  })

  it("hides LFM2.5 24B A2B on a 16 GB Mac when it cannot sustain 64K context", () => {
    const model = findLocalModel("LiquidAI/LFM2.5-24B-A2B")
    if (!model) throw new Error("missing catalog entry")
    const fit = fitLocalModel(model, apple16)
    expect(fit.available).toBe(false)
    expect(fit.contextLength).toBe(65_536)
    expect(fit.memoryRequiredBytes).toBeGreaterThan(fit.memoryAvailableBytes)
  })

  it("sizes Gemma 4 12B inside the Metal working set of a 16 GB Mac", () => {
    const gemma = findLocalModel("google/gemma-4-12B-it")
    if (!gemma) throw new Error("missing catalog entry")
    const fit = fitLocalModel(gemma, apple16)
    // Two thirds of 16 GiB, less llama.cpp's 1 GiB margin, not RAM less 15%.
    expect(fit.memoryAvailableBytes).toBe(Math.floor((16 * 1024 ** 3 * 2) / 3) - 1024 ** 3)
    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(false)
    expect(fit.contextLength).toBeGreaterThanOrEqual(65_536)
    expect(fit.contextLength).toBeLessThan(gemma.nativeContextLength)
    expect(fit.memoryRequiredBytes).toBeLessThanOrEqual(fit.memoryAvailableBytes)
  })

  it("uses the largest context that fits instead of a 32K cap", () => {
    const gemma = findLocalModel("google/gemma-4-31B-it")
    if (!gemma) throw new Error("missing catalog entry")
    const fit = fitLocalModel(gemma, appleHardware(48))
    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(false)
    expect(fit.contextLength).toBeGreaterThan(32_768)
    expect(fit.contextLength).toBeLessThan(gemma.nativeContextLength)
    expect(fit.contextLength % 1_024).toBe(0)
    expect(fit.memoryRequiredBytes).toBeLessThanOrEqual(fit.memoryAvailableBytes)
  })

  it("scales Qwen3.8 context inside the working set of a 48 GB Mac", () => {
    const apple48 = appleHardware(48)
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")

    const fit = fitLocalModel(qwen, apple48)

    expect(fit.available).toBe(true)
    expect(fit.requiresCpuOffload).toBe(false)
    expect(fit.memoryAvailableBytes).toBe(35 * 1024 ** 3)
    expect(fit.contextLength).toBeGreaterThan(131_072)
    expect(fit.contextLength).toBeLessThan(qwen.nativeContextLength)
    expect(apple48.totalMemoryBytes - fit.memoryRequiredBytes).toBeGreaterThanOrEqual(
      13 * 1024 ** 3,
    )
  })

  it("keeps Qwen3.8 27B off the GPU of a 32 GB Mac's two-thirds working set", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    expect(fitLocalModel(qwen, appleHardware(32))).toMatchObject({
      available: true,
      requiresCpuOffload: true,
      contextLength: 65_536,
    })
    expect(memoryRequiredFor(qwen, 65_536)).toBeGreaterThan(
      Math.floor((32 * GIBIBYTE * 2) / 3) - GIBIBYTE,
    )
    // Two thirds of 36 GiB less the margin is 23 GiB, just under the 23.43 GiB footprint with the
    // vision projector.
    expect(fitLocalModel(qwen, appleHardware(36))).toMatchObject({
      requiresCpuOffload: true,
      contextLength: 65_536,
    })
  })

  it("scales Qwen3.8 27B inside the measured working set of a 36 GB Mac on macOS 27", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-27B")
    if (!qwen) throw new Error("missing catalog entry")
    // recommendedMaxWorkingSetSize of an M4 Max with 36 GiB on macOS 27.0 (hardware.test.ts).
    const hardware = { ...appleHardware(36), gpuMemoryBytes: 30_150_672_384 }
    const fit = fitLocalModel(qwen, hardware)
    expect(fit).toMatchObject({
      available: true,
      requiresCpuOffload: false,
      contextLength: 122_880,
      memoryAvailableBytes: 30_150_672_384 - GIBIBYTE,
    })
    expect(fit.memoryRequiredBytes).toBeLessThanOrEqual(fit.memoryAvailableBytes)
    expect(memoryRequiredFor(qwen, fit.contextLength + 1_024)).toBeGreaterThan(
      fit.memoryAvailableBytes,
    )
  })

  it("models llama.cpp's compute buffers from the vocabulary, context, and width", () => {
    const lfm = findLocalModel("LiquidAI/LFM2.5-2.6B")
    const glm = findLocalModel("zai-org/GLM-5.3")
    if (!lfm || !glm) throw new Error("missing catalog entry")
    // llama-server b10666 on this Mac, LFM2.5-2.6B-Q4_K_M with Otis's arguments, fitted to its
    // native 131,072 context: "MTL0 compute buffer size = 409.45 MiB" and "CPU compute buffer
    // size = 136.01 MiB"; the KV cache logged 2048 MiB for 131,072 cells over 8 layers.
    const measuredComputeBytes = (409.45 + 136.01) * MEBIBYTE
    const modeled = runtimeOverhead(lfm, 131_072) - 512 * MEBIBYTE
    expect(Math.abs(modeled / measuredComputeBytes - 1)).toBeLessThan(0.03)
    expect(kvCacheBytes(lfm, 131_072)).toBe(2_048 * MEBIBYTE)
    // GLM's 1M-token mask dominates; LFM's small vocabulary stays within twice the floor.
    expect(runtimeOverhead(glm, glm.nativeContextLength)).toBeGreaterThan(2 * GIBIBYTE)
    expect(runtimeOverhead(lfm, 65_536)).toBeLessThan(GIBIBYTE)
    for (const model of LOCAL_MODELS) {
      expect(runtimeOverhead(model, 65_536)).toBeLessThan(1.5 * GIBIBYTE)
      expect(runtimeOverhead(model, 65_536)).toBeGreaterThan(0.75 * GIBIBYTE)
    }
  })

  it("counts only Ornith full-attention layers for KV", () => {
    const ornith = findLocalModel("ornith-ai/Ornith-1.5-9B")
    if (!ornith) throw new Error("missing catalog entry")
    const allLayers = 32 * 4 * 256 * 4 * 32_768
    expect(kvCacheBytes(ornith, 32_768)).toBe(8 * 4 * 256 * 4 * 32_768)
    expect(kvCacheBytes(ornith, 32_768)).toBeLessThan(allLayers)
  })

  it("counts only LFM2.5 attention layers for KV", () => {
    const lfm = findLocalModel("LiquidAI/LFM2.5-2.6B")
    if (!lfm) throw new Error("missing catalog entry")
    const allLayers = 30 * 8 * 64 * 4 * 32_768
    expect(kvCacheBytes(lfm, 32_768)).toBe(8 * 8 * 64 * 4 * 32_768)
    expect(kvCacheBytes(lfm, 32_768)).toBeLessThan(allLayers)
  })

  it("uses Gemma 4 global-layer geometry instead of sliding-layer heads", () => {
    const gemma = findLocalModel("google/gemma-4-31B-it")
    if (!gemma) throw new Error("missing catalog entry")
    const naive = 60 * 16 * 256 * 4 * 32_768
    // A 1,024-token window holds the window plus a 512-token micro-batch: 1,536 cells.
    const expected = 10 * 4 * 512 * 4 * 32_768 + 50 * 16 * 256 * 4 * 1_536
    expect(kvCacheBytes(gemma, 32_768)).toBe(expected)
    expect(kvCacheBytes(gemma, 32_768)).toBeLessThan(naive)
    expect(memoryRequiredFor(gemma, 32_768)).toBeGreaterThan(localModelWeightBytes(gemma))
  })

  it("uses Gemma 4 12B's official global and sliding-layer geometry", () => {
    const gemma = findLocalModel("google/gemma-4-12B-it")
    if (!gemma) throw new Error("missing catalog entry")
    const expected = 8 * 1 * 512 * 4 * 32_768 + 40 * 8 * 256 * 4 * 1_536
    expect(kvCacheBytes(gemma, 32_768)).toBe(expected)
  })

  it("fits the selected large-model quants at the start of their recommendation tiers", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-Flash-Next")
    const glm = findLocalModel("zai-org/GLM-5.3")
    if (!qwen || !glm) throw new Error("missing large catalog entry")

    expect(fitLocalModel(qwen, appleHardware(128))).toMatchObject({
      available: true,
      requiresCpuOffload: false,
    })
    expect(fitLocalModel(glm, appleHardware(512))).toMatchObject({
      available: true,
      requiresCpuOffload: false,
    })
    // Its 27 GiB n-gram table stays on disk, so 96 GiB holds it on the GPU; at 64 GiB, the
    // weights still load with layers on the CPU.
    expect(fitLocalModel(qwen, appleHardware(96))).toMatchObject({
      available: true,
      requiresCpuOffload: false,
    })
    expect(fitLocalModel(qwen, appleHardware(64))).toMatchObject({
      available: true,
      requiresCpuOffload: true,
    })
    // Qwen's own Q8 packing takes over once the machine can hold it whole.
    expect(fitLocalModel(qwen, appleHardware(128)).model.quant).toBe("UD-IQ3_XXS")
    expect(fitLocalModel(qwen, appleHardware(192))).toMatchObject({
      available: true,
      requiresCpuOffload: false,
      model: { quant: "Q8_0", ggufRepo: "ggml-org/Qwen3.8-Flash-Next-GGUF" },
    })
    expect(fitLocalModel(glm, appleHardware(384))).toMatchObject({
      available: true,
      requiresCpuOffload: true,
    })
  })

  it("counts a table llama.cpp reads on demand as resident on integrated graphics", () => {
    const qwen4 = findLocalModel("Qwen/Qwen4-35B-A3B")
    const flashNext = findLocalModel("Qwen/Qwen3.8-Flash-Next")
    if (!qwen4?.lazyBytes || !flashNext) throw new Error("missing n-gram table models")
    // An AMD APU with 64 GiB: llama.cpp's Vulkan backend cannot map files for it, so it turns
    // mmap off and reads every tensor whole.
    const apu: HardwareProbe = {
      platform: "linux",
      arch: "x64",
      backend: "vulkan",
      gpuVendor: "amd",
      unifiedMemory: true,
      totalMemoryBytes: 64 * 1024 ** 3,
      gpuMemoryBytes: 64 * 1024 ** 3,
      gpuCount: 1,
    }
    const at64K = (hardware: HardwareProbe) =>
      memoryRequiredFor(fitLocalModel(qwen4, hardware).model, 65_536)
    expect(at64K(apu) - at64K(linux32)).toBe(qwen4.lazyBytes)
    expect(at64K({ ...apu, platform: "win32" })).toBe(at64K(apu))
    // Metal maps files, as a discrete card's backend does.
    expect(fitLocalModel(qwen4, appleHardware(64)).model.lazyBytes).toBe(qwen4.lazyBytes)
    // With its 28.8 GB table resident, Flash Next no longer fits the APU at all.
    expect(fitLocalModel(flashNext, apu).available).toBe(false)
    expect(fitLocalModel(flashNext, appleHardware(64)).available).toBe(true)
  })

  it("uses the full-attention and MLA cache geometries for the new models", () => {
    const qwen = findLocalModel("Qwen/Qwen3.8-Flash-Next")
    const glm = findLocalModel("zai-org/GLM-5.3")
    if (!qwen || !glm) throw new Error("missing large catalog entry")

    expect(kvCacheBytes(qwen, 8_192)).toBe(12 * 2 * 256 * 4 * 8_192)
    expect(kvCacheBytes(glm, 8_192)).toBe(78 * (512 + 64) * 2 * 8_192)
  })

  it("caches Glimmer's global layers in full and its local layers within the window", () => {
    const glimmer = findLocalModel("meta-models/Muse-Glimmer-1.5-30B")
    if (!glimmer) throw new Error("missing catalog entry")
    // The 2,048-token window plus a 512-token micro-batch is 2,560 cells.
    expect(kvCacheBytes(glimmer, 65_536)).toBe(13 * 2 * 128 * 4 * 65_536 + 39 * 2 * 128 * 4 * 2_560)
  })

  it("caches NemoChonk's key, value, and indexer key on its eight attending blocks only", () => {
    const nemochonk = findLocalModel("mistralai/NemoChonk-Nano-95B-A7B-Preview")
    if (!nemochonk) throw new Error("missing catalog entry")
    expect(kvCacheBytes(nemochonk, 1_048_576)).toBe(8 * (256 + 256 + 128) * 2 * 1_048_576)
    // The 10 GiB the model card states for a 1M context.
    expect(kvCacheBytes(nemochonk, 1_048_576)).toBe(10 * GIBIBYTE)
  })

  it("grows Glimmer's KV on the global layers once its window cache is full", () => {
    const model = findLocalModel("meta-models/Muse-Glimmer-1.5-30B")
    if (!model) throw new Error("missing catalog entry")
    const perLayerToken = 2 * 128 * 4
    // The window cache never holds more cells than the context.
    expect(kvCacheBytes(model, 2_048)).toBe(52 * perLayerToken * 2_048)
    // The 2,048-token window plus a 512-token micro-batch is 2,560 cells.
    expect(kvCacheBytes(model, 4_096)).toBe(13 * perLayerToken * 4_096 + 39 * perLayerToken * 2_560)
    expect(kvCacheBytes(model, 8_192) - kvCacheBytes(model, 4_096)).toBe(13 * perLayerToken * 4_096)
  })
})

/** A Mac with the default Metal working set: two thirds of RAM up to 36 GiB, three quarters above. */
function appleHardware(ramGiB: number): HardwareProbe {
  const totalMemoryBytes = ramGiB * 1024 ** 3
  return {
    ...apple128,
    totalMemoryBytes,
    gpuMemoryBytes: Math.floor(
      (totalMemoryBytes * (ramGiB <= 36 ? 2 : 3)) / (ramGiB <= 36 ? 3 : 4),
    ),
  }
}

/**
 * Buffers that do not scale with the weights, as local-fit.ts models them: a 512 MiB process
 * floor, an f32 logits slice for a 512-token micro-batch, an f16 mask on the host and on the
 * device, and eight widths of f32 activations per micro-batch token.
 */
function runtimeOverhead(model: LocalModelSpec, contextLength: number) {
  return (
    512 * MEBIBYTE +
    model.vocabSize * 512 * 4 +
    2 * contextLength * 512 * 2 +
    8 * model.hiddenSize * 512 * 4
  )
}

/** The KV cache alone: the footprint without resident weights and runtime buffers. */
function kvCacheBytes(model: LocalModelSpec, contextLength: number) {
  return (
    memoryRequiredFor(model, contextLength) -
    (localModelWeightBytes(model) - (model.lazyBytes ?? 0)) -
    runtimeOverhead(model, contextLength)
  )
}

describe("repository estimates", () => {
  // A 32 GB card beside 30 GB of RAM: a 30B model at 4 bits stays on the card, and a 95B MoE's
  // smallest 4-bit packing (MXFP4, 51 GB) runs with its experts spilling into RAM.
  const card32: HardwareProbe = { ...linux32, totalMemoryBytes: 30 * GIBIBYTE }

  it("rates a repository by the 4-bit packings it would likely publish", () => {
    expect(estimateLocalFit(30e9, card32)).toBe("fits")
    expect(estimateLocalFit(95e9, card32)).toBe("offload")
    expect(estimateLocalFit(120e9, card32)).toBe("large")
  })

  it("recommends only what Q4_K_M would keep on the GPU", () => {
    // 50B at Q4_K_M takes about 33 GB with its cache, more than the card; IQ4_XS would not.
    expect(estimateLocalFit(50e9, card32)).toBe("offload")
    expect(estimateLocalFit(40e9, card32)).toBe("fits")
  })
})
