import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  availableModelMemory,
  detectHardware,
  type HardwareProbe,
  inferenceMemoryBudget,
} from "../../src/inference/hardware.js"
import {
  findLocalModel,
  LOCAL_MODELS,
  type LocalModelSpec,
  localModelFiles,
} from "../../src/inference/local-catalog.js"
import {
  fitLocalModel,
  formatMemoryLabel,
  memoryRequiredFor,
} from "../../src/inference/local-fit.js"
import {
  formatContextWindow,
  type HostedPickerChoice,
  isSelectablePickerItem,
  type LocalPickerChoice,
  listModelPickerItems,
  type ModelPickerItem,
  type PairPickerChoice,
} from "../../src/inference/picker-catalog.js"
import {
  arrangeFavorites,
  filterModelPickerItems,
  groupByVendor,
  modelKey,
  modelVendor,
  pickerItemKey,
  providerLabel,
} from "../../src/inference/picker-filter.js"
import {
  HOSTED_PROVIDER_INFO,
  HOSTED_PROVIDERS,
  type HostedModel,
  type HostedProvider,
} from "../../src/inference/types.js"

const ample: HardwareProbe = {
  platform: "darwin",
  arch: "arm64",
  totalMemoryBytes: 128 * 1024 ** 3,
  gpuMemoryBytes: 128 * 1024 ** 3,
  backend: "metal",
  unifiedMemory: true,
  gpuCount: 1,
}

const tight: HardwareProbe = {
  ...ample,
  totalMemoryBytes: 8 * 1024 ** 3,
  gpuMemoryBytes: 8 * 1024 ** 3,
}

const GIBIBYTE = 1024 ** 3
const LFM = "LiquidAI/LFM2.5-2.6B"
const SALUKI = "ConwayResearch/Underdog-Saluki-27B-1.0"
const LFM_24B = "LiquidAI/LFM2.5-24B-A2B"
const QWEN = "Qwen/Qwen3.8-27B"
const FLASH = "Qwen/Qwen3.8-Flash-Next"
const QWEN4 = "Qwen/Qwen4-35B-A3B"
const GLM = "zai-org/GLM-5.3"
const ORNITH = "ornith-ai/Ornith-1.5-9B"
const GEMMA = "google/gemma-4-12B-it"
const GEMMA_A4B = "google/gemma-4-26B-A4B-it"
const GEMMA_31B = "google/gemma-4-31B-it"
const INKLING = "thinkingmachines/Inkling-2-Mini"
const GLIMMER = "meta-models/Muse-Glimmer-1.5-30B"
const NEMOCHONK = "mistralai/NemoChonk-Nano-95B-A7B-Preview"

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  )
})

describe("model picker catalog", () => {
  it("keeps undersized oMLX models visible with a configuration reason and disables selection", async () => {
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      serverModels: {
        omlx: [8192, 65536, undefined].map((contextLength) => ({
          provider: "omlx",
          id: `chat-${contextLength}`,
          displayName: "Chat",
          baseURL: "http://127.0.0.1:8000",
          supportsImageInput: false,
          contextLength,
        })),
      },
    })
    const models = items.filter((item) => item.kind === "model" && item.provider === "omlx")
    expect(models).toHaveLength(3)
    expect(models[0]).toMatchObject({
      available: false,
      availabilityLabel: expect.stringContaining("Requires 64K"),
    })
    expect(isSelectablePickerItem(models[0])).toBe(false)
    expect(isSelectablePickerItem(models[1])).toBe(true)
    expect(isSelectablePickerItem(models[2])).toBe(true)
  })

  it.each([
    [8, [LFM]],
    [16, [ORNITH, GEMMA]],
    [18, [ORNITH, GEMMA]],
    [24, [LFM_24B]],
    // Muse Glimmer 1.5 needs 18.18 GiB at 64K, inside a 32 GiB Mac's 21.33 GiB working set.
    [32, [GLIMMER]],
    [36, [GLIMMER]],
    [48, [GLIMMER]],
    [64, [GLIMMER]],
    // NemoChonk needs 53.22 GiB, and ranks above Qwen3.8 Flash Next, which needs 52.7 GiB.
    [96, [NEMOCHONK]],
    [128, [NEMOCHONK]],
    [192, [NEMOCHONK]],
    [256, [NEMOCHONK]],
    [384, [NEMOCHONK]],
    [512, [GLM]],
    [1024, [GLM]],
  ])("stars models that fit the Metal working set of a %d GiB Mac on macOS 15 at 64K", async (ramGiB, ids) => {
    const hardware = await macHardware(ramGiB)
    const items = await listModelPickerItems({ hardware, dataDirectory: await tempDir() })
    const recommended = items.filter(
      (item): item is LocalPickerChoice =>
        item.kind === "model" && item.provider === "local" && item.recommended,
    )
    expect(recommended.map((model) => model.id)).toEqual(ids)
    // macOS 15 wires two thirds of RAM up to 36 GiB and three quarters above; llama.cpp then
    // keeps its 1 GiB margin, so a starred model must hold 64K inside what remains.
    const workingSet = Math.floor(
      (ramGiB * GIBIBYTE * (ramGiB <= 36 ? 2 : 3)) / (ramGiB <= 36 ? 3 : 4),
    )
    expect(hardware.gpuMemoryBytes).toBe(workingSet)
    for (const row of recommended) {
      const model = findLocalModel(row.id)
      if (!model) throw new Error(`missing catalog entry: ${row.id}`)
      const fit = fitLocalModel(model, hardware)
      expect(fit.requiresCpuOffload).toBe(false)
      expect(memoryRequiredFor(fit.model, 65_536)).toBeLessThanOrEqual(workingSet - GIBIBYTE)
      expect(row.cpuOffload).toBe(false)
    }
  })

  it.each([
    [16, [ORNITH, GEMMA]],
    [24, [LFM_24B]],
    [32, [GLIMMER]],
    [36, [GLIMMER]],
    [48, [GLIMMER]],
    [96, [NEMOCHONK]],
    [128, [NEMOCHONK]],
    [384, [NEMOCHONK]],
    [512, [GLM]],
  ])("stars models that fit the 78% working set of a %d GiB Mac on macOS 26 at 64K", async (ramGiB, ids) => {
    const hardware = await macHardware(ramGiB, 0, "25.0.0")
    await expect(recommendedIds(hardware)).resolves.toEqual(ids)
    for (const id of ids) {
      const model = findLocalModel(id)
      if (!model) throw new Error(`missing catalog entry: ${id}`)
      expect(memoryRequiredFor(fitLocalModel(model, hardware).model, 65_536)).toBeLessThanOrEqual(
        (hardware.gpuMemoryBytes ?? 0) - GIBIBYTE,
      )
    }
    // The measured working set of this 36 GiB M4 Max (macOS 27.0) stars Muse Glimmer 1.5.
    if (ramGiB !== 36) return
    const measured = await macHardware(36, 0, "27.0.0")
    expect(measured.gpuMemoryBytes).toBe(30_150_672_384)
    await expect(recommendedIds(measured)).resolves.toEqual([GLIMMER])
  })

  it("stars a GPU-resident model on a 64 GiB Mac once iogpu.wired_limit_mb is raised", async () => {
    await expect(recommendedIds(await macHardware(64))).resolves.toEqual([GLIMMER])
    await expect(recommendedIds(await macHardware(64, 57_344))).resolves.toEqual([NEMOCHONK])
  })

  it.each([
    [8188, [LFM]],
    [8191, [LFM]],
    [8192, [LFM]],
    [12288, [ORNITH, GEMMA]],
    [16380, [LFM_24B]],
  ])("stars models whose full footprint fits %d MiB of Vulkan VRAM", async (gpuMiB, ids) => {
    await expect(
      recommendedIds({ ...linuxHardware(15.8, 8), gpuMemoryBytes: gpuMiB * 1024 ** 2 }),
    ).resolves.toEqual(ids)
  })

  it.each([
    // Nothing fits 4 GiB whole, so the host-bandwidth order applies with CPU offload.
    [4, [NEMOCHONK]],
    [6, [LFM]],
    [8, [LFM]],
    [12, [ORNITH, GEMMA]],
    // Saluki needs 13.12 GiB at 64K and LFM2.5 24B A2B 14.80 GiB, beyond 14 GiB less its margin.
    [14, [ORNITH, GEMMA]],
    [15, [SALUKI]],
    [16, [LFM_24B]],
    [20, [GLIMMER]],
    [24, [GLIMMER]],
    [32, [GLIMMER]],
    [48, [GLIMMER]],
    [64, [NEMOCHONK]],
    [80, [NEMOCHONK]],
    [96, [NEMOCHONK]],
    [192, [NEMOCHONK]],
    [256, [NEMOCHONK]],
    [384, [GLM]],
    [1024, [GLM]],
  ])("budgets the full footprint in %d GiB dedicated VRAM", async (gpuGiB, ids) => {
    await expect(recommendedIds(linuxHardware(1024, gpuGiB))).resolves.toEqual(ids)
  })

  it.each([
    32, 64, 128, 256, 1024,
  ])("keeps the 24 GiB GPU recommendation stable with %d GiB host RAM", async (ramGiB) => {
    await expect(recommendedIds(linuxHardware(ramGiB, 24))).resolves.toEqual([GLIMMER])
  })

  it.each([
    8, 16, 32,
  ])("keeps a GPU-resident recommendation independent of %d GiB host RAM", async (ramGiB) => {
    await expect(recommendedIds(linuxHardware(ramGiB, 96))).resolves.toEqual([NEMOCHONK])
  })

  it("keeps the 27B and 31B models selectable on 16 GiB RAM with a 20 GiB card", async () => {
    const items = await listModelPickerItems({
      hardware: linuxHardware(16, 20),
      dataDirectory: await tempDir(),
    })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(local.map((item) => item.id)).toEqual([
      GLIMMER,
      QWEN4,
      QWEN,
      LFM_24B,
      SALUKI,
      ORNITH,
      GEMMA,
      LFM,
      GEMMA_A4B,
      INKLING,
      GEMMA_31B,
    ])
    for (const id of [QWEN, GEMMA_31B]) {
      expect(local.find((item) => item.id === id)).toMatchObject({
        available: true,
        recommended: false,
        cpuOffload: true,
      })
    }
  })

  it("includes weights, 64K cache, runtime buffers, and headroom at the VRAM boundary", async () => {
    const hardware = linuxHardware(64, 24)
    const model = findLocalModel(GLIMMER)
    if (!model) throw new Error("missing Glimmer catalog entry")
    const boundary =
      memoryRequiredFor(model, 65_536) + inferenceMemoryBudget(hardware).deviceHeadroomBytes
    await expect(recommendedIds({ ...hardware, gpuMemoryBytes: boundary })).resolves.toEqual([
      GLIMMER,
    ])
    // A byte short, and the Qwen4 35B A3B and Qwen3.8 27B that follow it need more still.
    await expect(recommendedIds({ ...hardware, gpuMemoryBytes: boundary - 1 })).resolves.toEqual([
      LFM_24B,
    ])
  })

  it("leaves the weights llama.cpp keeps on disk out of the footprint, not out of the download", () => {
    const model = findLocalModel(QWEN4)
    if (!model) throw new Error("missing Qwen4 catalog entry")
    const files = localModelFiles(model).reduce((sum, file) => sum + file.size, 0)
    const lazy = model.lazyBytes ?? 0
    expect(lazy).toBe(11_520_258_048)
    expect(memoryRequiredFor(model, 65_536)).toBe(
      memoryRequiredFor({ ...model, lazyBytes: undefined }, 65_536) - lazy,
    )
    expect(memoryRequiredFor(model, 65_536)).toBeLessThan(files)
  })

  it("accounts for each GPU's margin before recommending a larger model", async () => {
    const probe = async (nvidiaOutput: string) =>
      detectHardware({
        env: { platform: "linux", arch: "x64", totalMemoryBytes: 64 * GIBIBYTE },
        nvidiaSmi: async () => nvidiaOutput,
      })
    // Equal combined VRAM, but two devices need 2 GiB rather than 1 GiB of headroom, and Muse
    // Glimmer 1.5's 18.18 GiB at 64K fits between the two.
    const single = await probe("0, GPU-0, NVIDIA GPU, 20000\n")
    const dual = await probe("0, GPU-0, NVIDIA GPU, 10000\n1, GPU-1, NVIDIA GPU, 10000\n")
    expect(single.gpuMemoryBytes).toBe(dual.gpuMemoryBytes)
    await expect(recommendedIds(single)).resolves.toEqual([GLIMMER])
    await expect(recommendedIds(dual)).resolves.toEqual([LFM_24B])
  })

  it("falls back at the exact working-set boundary without rounding memory upward", async () => {
    const model = findLocalModel(SALUKI)
    if (!model) throw new Error("missing Saluki catalog entry")
    // Two thirds of RAM less llama.cpp's margin must hold Saluki's 64K footprint.
    const totalMemoryBytes = ((memoryRequiredFor(model, 65_536) + GIBIBYTE) * 3) / 2
    await expect(recommendedIds(await macHardware(totalMemoryBytes / GIBIBYTE))).resolves.toEqual([
      SALUKI,
    ])
    await expect(
      recommendedIds(await macHardware((totalMemoryBytes - 2) / GIBIBYTE)),
    ).resolves.toEqual([ORNITH, GEMMA])
  })

  it.each([
    [8, [LFM]],
    [12, [ORNITH, GEMMA]],
    // LFM2.5 24B A2B needs 15 GiB at 64K and Gemma 4 26B A4B 18 GiB, beyond the 14 GiB host
    // budget.
    [16, [ORNITH, GEMMA]],
    [24, [LFM_24B, GEMMA_A4B]],
    // Qwen4 35B A3B runs 3B active per token and keeps its n-gram table on disk.
    [32, [QWEN4]],
    // NemoChonk runs 7B active per token.
    [64, [NEMOCHONK]],
    [1024, [NEMOCHONK]],
  ])("prefers mixtures of experts and small dense models on a CPU-only host with %d GiB RAM", async (ramGiB, ids) => {
    // Stale GPU metadata must not constrain CPU recommendations.
    const hardware: HardwareProbe = { ...linuxHardware(ramGiB, 1), backend: "cpu" }
    await expect(recommendedIds(hardware)).resolves.toEqual(ids)
    if (ramGiB < 32) return
    // The 27B dense model fits host RAM but would decode at one or two tokens per second.
    const items = await listModelPickerItems({ hardware, dataDirectory: await tempDir() })
    expect(items.find((item) => item.kind === "model" && item.id === QWEN)).toMatchObject({
      available: true,
      recommended: false,
    })
  })

  it("keeps Intel integrated graphics on the CPU order while an AMD APU uses the GPU order", async () => {
    const unified = (gpuVendor: "intel" | "amd"): HardwareProbe => ({
      ...linuxHardware(32, 32),
      unifiedMemory: true,
      gpuVendor,
    })
    // At 24 GiB the CPU order stars its mixture-of-experts group, and the GPU order the dense
    // Muse Glimmer 1.5 that it leaves out.
    await expect(
      recommendedIds({ ...unified("intel"), totalMemoryBytes: 24 * GIBIBYTE }),
    ).resolves.toEqual([LFM_24B, GEMMA_A4B])
    await expect(
      recommendedIds({ ...unified("amd"), totalMemoryBytes: 24 * GIBIBYTE }),
    ).resolves.toEqual([GLIMMER])
  })

  it("lists no model newer than the last upstream build for an Intel Mac", async () => {
    const localIds = async (hardware: HardwareProbe) =>
      (await listModelPickerItems({ hardware, dataDirectory: await tempDir() }))
        .filter((item) => item.kind === "model" && item.provider === "local")
        .map((item) => item.id)
    const intelMac: HardwareProbe = {
      platform: "darwin",
      arch: "x64",
      totalMemoryBytes: 192 * GIBIBYTE,
      backend: "cpu",
      unifiedMemory: false,
      gpuCount: 0,
    }
    const intel = await localIds(intelMac)
    expect(intel).toContain(QWEN4)
    expect(intel).not.toContain(GLIMMER)
    expect(intel).not.toContain(NEMOCHONK)
    // NemoChonk leads the CPU order, so the star falls through to the next model it can run.
    await expect(recommendedIds(intelMac)).resolves.toEqual([FLASH])
    // The same memory on Linux runs the current build, which has both.
    const linux = await localIds({ ...intelMac, platform: "linux" })
    expect(linux).toContain(GLIMMER)
    expect(linux).toContain(NEMOCHONK)
  })

  it("lists no model newer than b11438 for a CUDA 13.4 machine, and stars one it runs", async () => {
    const cuda13_4: HardwareProbe = {
      ...linuxHardware(64, 32),
      backend: "cuda",
      cudaVersion: "13.4",
    }
    const local = (
      await listModelPickerItems({ hardware: cuda13_4, dataDirectory: await tempDir() })
    ).filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    const ids = local.map((item) => item.id)
    for (const id of [QWEN4, INKLING, GLIMMER, NEMOCHONK]) expect(ids).not.toContain(id)
    expect(ids).toContain(QWEN)
    // Glimmer and Qwen4 would lead at 32 GiB; the star falls to Qwen3.8 27B.
    expect(local.filter((item) => item.recommended).map((item) => item.id)).toEqual([QWEN])
    // CUDA 13.5 on the same card runs the current build and offers all four.
    const current = await recommendedIds({ ...cuda13_4, cudaVersion: "13.5" })
    expect(current).toEqual([GLIMMER])
  })

  it("uses the CPU preference order when a Vulkan device does not report VRAM", async () => {
    await expect(recommendedIds(linuxHardware(32))).resolves.toEqual([QWEN4])
    await expect(recommendedIds(linuxHardware(24))).resolves.toEqual([LFM_24B, GEMMA_A4B])
  })

  it("does not recommend when nothing fits 4 GiB of unified memory", async () => {
    await expect(recommendedIds(await macHardware(4))).resolves.toEqual([])
  })

  it.each([
    GIBIBYTE,
    2 * GIBIBYTE,
  ])("falls back to the CPU preference order when %d bytes of VRAM hold no model", async (gpuMemoryBytes) => {
    await expect(recommendedIds({ ...linuxHardware(64, 24), gpuMemoryBytes })).resolves.toEqual([
      NEMOCHONK,
    ])
  })

  it("does not recommend local models on an unsupported runtime target", async () => {
    await expect(recommendedIds({ ...linuxHardware(64), platform: "freebsd" })).resolves.toEqual([])
    await expect(recommendedIds({ ...linuxHardware(64), arch: "ia32" })).resolves.toEqual([])
  })

  it("stars only GPU-resident fits, or hybrid fits inside GPU plus host memory", async () => {
    const directory = await tempDir()
    for (const ramGiB of [8, 12, 16, 24, 32, 64, 96, 196, 256, 384, 1024]) {
      for (const gpuGiB of [4, 8, 16, 24, 48, 80, 96, 384]) {
        const hardware = linuxHardware(ramGiB, gpuGiB)
        const ids = await recommendedIds(hardware, directory)
        expect(ids.length).toBeGreaterThan(0)
        const gpuBudget = gpuGiB * GIBIBYTE - inferenceMemoryBudget(hardware).deviceHeadroomBytes
        for (const id of ids) {
          const model = findLocalModel(id)
          if (!model) throw new Error(`missing catalog entry: ${id}`)
          const fit = fitLocalModel(model, hardware)
          expect(fit.available).toBe(true)
          expect(fit.contextLength).toBeGreaterThanOrEqual(65_536)
          const required = memoryRequiredFor(fit.model, fit.contextLength)
          expect(required).toBeLessThanOrEqual(fit.memoryAvailableBytes)
          expect(required).toBeLessThanOrEqual(
            fit.requiresCpuOffload ? gpuBudget + availableModelMemory(hardware) : gpuBudget,
          )
        }
      }
    }
  })

  it("shows the GPU-budgeted context and memory cost, and labels manual CPU offload", async () => {
    const model = findLocalModel(QWEN4)
    if (!model) throw new Error("missing catalog entry")
    for (const gpuGiB of [20, 32]) {
      const items = await listModelPickerItems({
        hardware: {
          platform: "linux",
          arch: "x64",
          backend: "vulkan",
          unifiedMemory: false,
          gpuCount: 1,
          totalMemoryBytes: 64 * 1024 ** 3,
          gpuMemoryBytes: gpuGiB * 1024 ** 3,
        },
        dataDirectory: await tempDir(),
      })
      const row = items.find(
        (item): item is LocalPickerChoice =>
          item.kind === "model" && item.provider === "local" && item.id === model.id,
      )
      if (!row) throw new Error("missing picker row")
      expect(isSelectablePickerItem(row)).toBe(true)
      // Muse Glimmer 1.5 holds both cards whole and ranks above Qwen4.
      expect(row.recommended).toBe(false)
      // Ten cached layers at 2 KiB a token: 32 GiB holds 442K of context beside the weights.
      expect(row.contextLength).toBe(gpuGiB === 32 ? 452_608 : 65_536)
      expect(row.availabilityLabel).toContain(
        formatMemoryLabel(memoryRequiredFor(model, row.contextLength)),
      )
      expect(row.cpuOffload).toBe(gpuGiB === 20)
    }
  })

  it("hides the hosted models the user hid, except the active one", async () => {
    const list = async (provider: HostedProvider) => [
      { provider, id: "a/kept", displayName: "Kept", supportsImageInput: false },
      { provider, id: "a/hidden", displayName: "Hidden", supportsImageInput: false },
      { provider, id: "a/active-hidden", displayName: "Active", supportsImageInput: false },
    ]
    const options = {
      hardware: await macHardware(512),
      dataDirectory: await tempDir(),
      hostedApiKeys: { together: "tg", baseten: "bt" },
      listHosted: list,
      hiddenModels: new Set([
        modelKey("together", "a/hidden"),
        modelKey("together", "a/active-hidden"),
        modelKey("baseten", "a/kept"),
        modelKey("baseten", "a/hidden"),
        modelKey("baseten", "a/active-hidden"),
      ]),
    }
    const items = await listModelPickerItems({
      ...options,
      currentProvider: "together",
      currentModel: "a/active-hidden",
    })
    const hosted = items.filter((item) => item.kind === "header" || item.provider !== "local")
    expect(hosted.map((item) => (item.kind === "header" ? item.id : item.id))).toEqual([
      "header-local",
      "header-together",
      "a/kept",
      "a/active-hidden",
    ])
    // A section whose models are all hidden has no header; the hidden flag is per provider.
    const unselected = await listModelPickerItems(options)
    expect(unselected.some((item) => item.kind === "header" && item.id === "header-baseten")).toBe(
      false,
    )
    expect(
      unselected.filter((item) => item.kind === "model" && item.provider === "together"),
    ).toHaveLength(1)
  })

  it("hides the local models the user hid, except the active one", async () => {
    const options = { hardware: await macHardware(512), dataDirectory: await tempDir() }
    const localIds = async (extra: Parameters<typeof listModelPickerItems>[0] = {}) =>
      (await listModelPickerItems({ ...options, ...extra }))
        .filter((item) => item.kind === "model" && item.provider === "local")
        .map((item) => item.id)
    const [first, second, ...rest] = await localIds()
    if (!first || !second) throw new Error("expected local models on a 512 GB Mac")
    const hiddenModels = new Set([modelKey("local", first), modelKey("local", second)])
    expect(await localIds({ hiddenModels })).toEqual(rest)
    expect(
      await localIds({ hiddenModels, currentProvider: "local", currentModel: second }),
    ).toEqual([second, ...rest])
  })

  it("greys out the last listed hosted catalog while offline, fetching nothing", async () => {
    const list = vi.fn(async (provider: HostedProvider) => [
      { provider, id: "a/one", displayName: "One", supportsImageInput: false },
    ])
    const options = {
      hardware: await macHardware(512),
      dataDirectory: await tempDir(),
      hostedApiKeys: { river: "rv" },
      listHosted: list,
    }
    await listModelPickerItems(options)
    expect(list).toHaveBeenCalledOnce()
    const returnsTo = {
      provider: "river" as const,
      id: "a/left",
      displayName: "Left",
      supportsImageInput: false,
    }
    const offline = await listModelPickerItems({ ...options, offline: { returnsTo } })
    expect(list).toHaveBeenCalledOnce()
    expect(
      offline
        .filter((item) => item.kind === "model" && item.provider === "river")
        .map(
          (item) =>
            item.kind === "model" && [
              item.id,
              item.available,
              "availabilityLabel" in item && item.availabilityLabel,
            ],
        ),
    ).toEqual([
      ["a/left", false, "Not available offline"],
      ["a/one", false, "Not available offline"],
    ])
  })

  it("lists local models in recommendation order above hosted entries", async () => {
    const items = await listModelPickerItems({
      hardware: await macHardware(512),
      dataDirectory: await tempDir(),
      currentModel: "accounts/fireworks/models/inkling",
      hostedApiKeys: { fireworks: "fw_test" },
      listHosted: async () => [
        {
          provider: "fireworks",
          id: "accounts/fireworks/models/inkling",
          displayName: "Inkling",
          supportsImageInput: false,
        },
      ],
    })

    expect(items[0]).toEqual({ kind: "header", id: "header-local", displayName: "Local" })
    // The star first, then the preference order, then the rest in catalog order.
    expect(
      items.slice(1, 1 + LOCAL_MODELS.length).map((item) => ("id" in item ? item.id : undefined)),
    ).toEqual([
      GLM,
      NEMOCHONK,
      FLASH,
      GLIMMER,
      QWEN4,
      QWEN,
      LFM_24B,
      SALUKI,
      ORNITH,
      GEMMA,
      LFM,
      GEMMA_A4B,
      INKLING,
      GEMMA_31B,
    ])
    expect(items[1]).toMatchObject({ recommended: true })
    const hostedHeader = items.findIndex(
      (item) => item.kind === "header" && item.displayName === "Fireworks AI",
    )
    expect(hostedHeader).toBe(1 + LOCAL_MODELS.length)
    expect(items[hostedHeader + 1]).toMatchObject({
      id: "accounts/fireworks/models/inkling",
      provider: "fireworks",
      active: true,
      available: true,
    })
  })

  it("hides local models that do not fit the detected system memory", async () => {
    const items = await listModelPickerItems({ hardware: tight, dataDirectory: await tempDir() })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(local).toEqual([
      expect.objectContaining({
        id: "LiquidAI/LFM2.5-2.6B",
        recommended: true,
        downloaded: false,
      }),
    ])
    expect(local[0]).toMatchObject({
      available: true,
      availabilityLabel: expect.stringMatching(/^Est\. /),
    })
  })

  it("keeps a downloaded over-budget model listed when included, with selection unavailable", async () => {
    const directory = await tempDir()
    const cached = LOCAL_MODELS.find((model) => model.id === LFM_24B)
    if (!cached) throw new Error("missing catalog entry")
    await cacheFiles(cached, directory)

    const withCached = await listModelPickerItems({
      hardware: tight,
      dataDirectory: directory,
      includeDownloadedUnavailable: true,
    })
    const cachedRow = withCached.find(
      (item): item is LocalPickerChoice =>
        item.kind === "model" && "id" in item && item.id === cached.id,
    )
    // Listed so its cached files stay deletable from the catalog, but never selectable.
    expect(cachedRow).toMatchObject({ available: false, downloaded: true, recommended: false })
    expect(cachedRow?.availabilityLabel).toMatch(/^Needs /)
    expect(isSelectablePickerItem(cachedRow)).toBe(false)

    // The default catalog keeps hiding it — CLI behavior is unchanged.
    const byDefault = await listModelPickerItems({ hardware: tight, dataDirectory: directory })
    expect(byDefault.some((item) => "id" in item && item.id === cached.id)).toBe(false)
  })

  it("omits an empty Local section when no catalog model fits", async () => {
    const items = await listModelPickerItems({
      hardware: { ...tight, totalMemoryBytes: 4 * 1024 ** 3, gpuMemoryBytes: 4 * 1024 ** 3 },
      dataDirectory: await tempDir(),
      hostedApiKeys: { fireworks: "fw_test" },
      listHosted: async () => [
        {
          provider: "fireworks",
          id: "accounts/fireworks/models/alpha",
          displayName: "Alpha",
          supportsImageInput: false,
        },
      ],
    })

    expect(items.some((item) => item.kind === "header" && item.id === "header-local")).toBe(false)
    expect(items[0]).toMatchObject({ kind: "header", id: "header-fireworks" })
  })

  it("keeps hybrid-offload models available when system RAM is sufficient", async () => {
    const smallGpu: HardwareProbe = {
      platform: "linux",
      arch: "x64",
      totalMemoryBytes: 64 * 1024 ** 3,
      gpuMemoryBytes: 8 * 1024 ** 3,
      backend: "vulkan",
      unifiedMemory: false,
      gpuCount: 1,
    }
    const directory = await tempDir()
    const items = await listModelPickerItems({ hardware: smallGpu, dataDirectory: directory })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )

    expect(local.every((item) => item.available)).toBe(true)
    expect(local.every((item) => item.availabilityLabel.startsWith("Est. "))).toBe(true)
  })

  it("greys out local models on unsupported platforms before selection", async () => {
    const items = await listModelPickerItems({
      hardware: {
        ...ample,
        platform: "freebsd",
        arch: "x64",
        backend: "cpu",
        unifiedMemory: false,
      },
      dataDirectory: await tempDir(),
    })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )

    expect(local.every((item) => !item.available)).toBe(true)
    expect(local.every((item) => !item.recommended)).toBe(true)
    expect(
      local.every(
        (item) => item.availabilityLabel === "Local inference is not supported on freebsd/x64.",
      ),
    ).toBe(true)
  })

  it("marks local models that are already on disk", async () => {
    const directory = await tempDir()
    const cached = LOCAL_MODELS.find((model) => model.id === LFM_24B)
    if (!cached) throw new Error("missing catalog entry")
    await cacheFiles(cached, directory)

    const items = await listModelPickerItems({ hardware: ample, dataDirectory: directory })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(local.find((item) => item.id === cached.id)?.downloaded).toBe(true)
    expect(
      local.filter((item) => item.id !== cached.id).every((item) => item.downloaded === false),
    ).toBe(true)
  })

  it("distinguishes a loaded context from estimates for other local models", async () => {
    const model = LOCAL_MODELS.find((candidate) => candidate.id === "Qwen/Qwen3.8-27B")
    if (!model) throw new Error("missing catalog entry")

    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      currentModel: model.id,
      loadedLocalModel: { model: model.id, contextLength: 80_128 },
    })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    const active = local.find((item) => item.id === model.id)

    expect(active).toMatchObject({
      active: true,
      contextLength: 80_128,
      loadedContextLength: 80_128,
    })
    expect(active?.availabilityLabel).toMatch(/^~78K · Q4_K_M · /)
    expect(
      local
        .filter((item) => item.id !== model.id)
        .every((item) => item.availabilityLabel.startsWith("Est. ")),
    ).toBe(true)
  })

  it("attaches in-flight load status to the matching local row", async () => {
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      loadStatus: {
        modelId: `local:${LFM_24B}`,
        status: { label: "Downloading 47%", kind: "progress" },
      },
    })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(local.find((item) => item.id === LFM_24B)?.status).toEqual({
      label: "Downloading 47%",
      kind: "progress",
    })
    expect(
      local.filter((item) => item.id !== LFM_24B).every((item) => item.status === undefined),
    ).toBe(true)
  })

  it("attaches load status to a PAIR row by selectionKey, not by bare model id", async () => {
    const pairModel = {
      provider: "pair" as const,
      id: "qwen3:32b",
      displayName: "qwen3:32b",
      baseURL: "http://127.0.0.1:11434",
      engine: "ollama" as const,
      nativeContextLength: 262_144,
      supportsImageInput: false,
    }
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      pairModels: [pairModel],
      loadStatus: {
        modelId: "pair:ollama:qwen3:32b",
        status: { label: "Failed: endpoint went away", kind: "error" },
      },
    })
    const pair = items.filter(
      (item): item is PairPickerChoice => item.kind === "model" && item.provider === "pair",
    )
    expect(pair).toHaveLength(1)
    expect(pair[0]?.status).toEqual({ label: "Failed: endpoint went away", kind: "error" })

    // A bare model id never matches a PAIR row.
    const unmatched = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      pairModels: [pairModel],
      loadStatus: { modelId: "qwen3:32b", status: { label: "Failed", kind: "error" } },
    })
    const unmatchedPair = unmatched.filter(
      (item): item is PairPickerChoice => item.kind === "model" && item.provider === "pair",
    )
    expect(unmatchedPair[0]?.status).toBeUndefined()
  })

  it("still shows local models when the Fireworks catalog fails", async () => {
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      hostedApiKeys: { fireworks: "fw_test" },
      listHosted: async () => {
        throw new Error("Fireworks down")
      },
    })
    expect(items.some((item) => item.kind === "header" && item.id === "header-fireworks")).toBe(
      false,
    )
    expect(items.some((item) => item.kind !== "header" && item.id === LFM_24B)).toBe(true)
  })

  it("groups hosted rows per provider in catalog order and only lists providers with a key", async () => {
    const calls: [HostedProvider, string][] = []
    const items = await listModelPickerItems({
      hardware: { ...tight, totalMemoryBytes: 4 * 1024 ** 3, gpuMemoryBytes: 4 * 1024 ** 3 },
      dataDirectory: await tempDir(),
      hostedApiKeys: { primeintellect: "pi_key", fireworks: "fw_key", together: "tg_key" },
      listHosted: async (provider, apiKey) => {
        calls.push([provider, apiKey])
        if (provider === "together") throw new Error("Together AI is unavailable right now")
        return [hostedModel(provider, "beta", "Beta"), hostedModel(provider, "alpha", "Alpha")]
      },
    })

    // Baseten has no key and Together failed: neither is asked for a header.
    expect(calls.sort()).toEqual([
      ["fireworks", "fw_key"],
      ["primeintellect", "pi_key"],
      ["together", "tg_key"],
    ])
    expect(items).toEqual([
      { kind: "header", id: "header-fireworks", displayName: "Fireworks AI" },
      {
        kind: "model",
        ...hostedModel("fireworks", "beta", "Beta"),
        available: true,
        active: false,
      },
      {
        kind: "model",
        ...hostedModel("fireworks", "alpha", "Alpha"),
        available: true,
        active: false,
      },
      { kind: "header", id: "header-primeintellect", displayName: "Prime Intellect" },
      {
        kind: "model",
        ...hostedModel("primeintellect", "beta", "Beta"),
        available: true,
        active: false,
      },
      {
        kind: "model",
        ...hostedModel("primeintellect", "alpha", "Alpha"),
        available: true,
        active: false,
      },
    ])
    expect(HOSTED_PROVIDERS.indexOf("fireworks")).toBeLessThan(
      HOSTED_PROVIDERS.indexOf("primeintellect"),
    )
  })

  it("marks a hosted row active only for the current provider", async () => {
    const list = async (provider: HostedProvider): Promise<HostedModel[]> => [
      hostedModel(provider, "shared/model", "Shared"),
    ]
    const hostedRows = async (currentProvider: HostedProvider, currentModel: string) => {
      const items = await listModelPickerItems({
        hardware: tight,
        dataDirectory: await tempDir(),
        hostedApiKeys: Object.fromEntries(HOSTED_PROVIDERS.map((p) => [p, `${p}_key`])),
        listHosted: list,
        currentProvider,
        currentModel,
      })
      const rows = items.filter(
        (item): item is HostedPickerChoice =>
          item.kind === "model" && HOSTED_PROVIDERS.includes(item.provider as HostedProvider),
      )
      expect(
        items.filter((item) => item.kind === "header").map((item) => item.displayName),
      ).toEqual(["Local", ...HOSTED_PROVIDERS.map((p) => HOSTED_PROVIDER_INFO[p].name)])
      return Object.fromEntries(rows.map((row) => [row.provider, row.active]))
    }

    expect(await hostedRows("baseten", "shared/model")).toEqual({
      fireworks: false,
      together: false,
      baseten: true,
      primeintellect: false,
      river: false,
      openrouter: false,
    })
    expect(await hostedRows("fireworks", "shared/model")).toEqual({
      fireworks: true,
      together: false,
      baseten: false,
      primeintellect: false,
      river: false,
      openrouter: false,
    })
    expect(await hostedRows("together", "other/model")).toEqual({
      fireworks: false,
      together: false,
      baseten: false,
      primeintellect: false,
      river: false,
      openrouter: false,
    })
  })

  it("puts every PAIR model in one unified section and keeps duplicate engine model IDs distinct", async () => {
    const shared = {
      provider: "pair" as const,
      id: "qwen:latest",
      displayName: "Qwen",
      nativeContextLength: 262_144,
      supportsImageInput: false,
    }
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      pairModels: [
        {
          ...shared,
          baseURL: "http://127.0.0.1:11434",
          engine: "ollama",
        },
        {
          ...shared,
          baseURL: "http://127.0.0.1:1234",
          engine: "lmstudio",
        },
      ],
      currentProvider: "pair",
      currentModel: shared.id,
      currentPairEngine: "lmstudio",
    })

    expect(items.filter((item) => item.kind === "header" && item.id === "header-pair")).toEqual([
      { kind: "header", id: "header-pair", displayName: "NVIDIA PAIR" },
    ])
    const models = items.filter((item) => item.kind === "model" && item.provider === "pair")
    expect(models[0]).toMatchObject({ provider: "pair", active: false })
    expect(models[1]).toMatchObject({ provider: "pair", active: true })
    expect(
      "selectionKey" in models[0] && "selectionKey" in models[1] && models[0].selectionKey,
    ).not.toBe("selectionKey" in models[1] ? models[1].selectionKey : undefined)
  })

  it("does not mark a managed-local row active when PAIR exposes the same model ID", async () => {
    const items = await listModelPickerItems({
      hardware: ample,
      dataDirectory: await tempDir(),
      currentProvider: "pair",
      currentModel: LFM_24B,
      currentPairEngine: "ollama",
      pairModels: [
        {
          provider: "pair",
          id: LFM_24B,
          displayName: "LFM2.5 24B A2B",
          baseURL: "http://127.0.0.1:11434",
          engine: "ollama",
          nativeContextLength: 262_144,
          supportsImageInput: false,
        },
      ],
    })

    expect(
      items.find(
        (item) => item.kind === "model" && item.provider === "local" && item.id === LFM_24B,
      ),
    ).toMatchObject({ active: false })
    expect(
      items.find(
        (item) => item.kind === "model" && item.provider === "pair" && item.id === LFM_24B,
      ),
    ).toMatchObject({ active: true })
  })

  it("names every provider the way its picker header does", () => {
    expect(providerLabel("local")).toBe("Local")
    expect(providerLabel("pair")).toBe("NVIDIA PAIR")
    expect(providerLabel("omlx")).toBe("oMLX")
    expect(providerLabel("custom")).toBe("Custom server")
    for (const provider of HOSTED_PROVIDERS)
      expect(providerLabel(provider)).toBe(HOSTED_PROVIDER_INFO[provider].name)
  })

  it("filters rows by name, id, or provider label and keeps only headers with a match", async () => {
    const items = await listModelPickerItems({
      hardware: { ...tight, totalMemoryBytes: 4 * 1024 ** 3, gpuMemoryBytes: 4 * 1024 ** 3 },
      dataDirectory: await tempDir(),
      hostedApiKeys: { fireworks: "fw", together: "tg" },
      listHosted: async (provider) =>
        provider === "fireworks"
          ? [
              hostedModel(provider, "accounts/fireworks/models/kimi-k3", "Kimi K3"),
              hostedModel(provider, "accounts/fireworks/models/glm-5p3", "GLM 5.3"),
            ]
          : [
              hostedModel(provider, "moonshotai/Kimi-K3", "Kimi K3"),
              hostedModel(provider, "zai-org/GLM-5.3-Flash", "GLM 5.3 Flash"),
            ],
      pairModels: [
        {
          provider: "pair",
          id: "qwen3:32b",
          displayName: "Qwen 3 32B",
          baseURL: "http://127.0.0.1:11434",
          engine: "ollama",
          supportsImageInput: false,
        },
      ],
      serverModels: {
        omlx: [
          {
            provider: "omlx",
            id: "mlx-community/gemma-4",
            displayName: "Gemma 4",
            baseURL: "http://127.0.0.1:8000",
            supportsImageInput: false,
            contextLength: 131_072,
          },
        ],
      },
    })
    const headers = (rows: readonly ModelPickerItem[]) =>
      rows.filter((row) => row.kind === "header").map((row) => row.id)
    const ids = (rows: readonly ModelPickerItem[]) =>
      rows.filter((row) => row.kind === "model").map((row) => `${row.provider}:${row.id}`)
    expect(headers(items)).toEqual([
      "header-pair",
      "header-omlx",
      "header-fireworks",
      "header-together",
    ])

    // A blank query hands back every row in order, as a copy the caller may mutate.
    for (const blank of ["", "   ", "\t"]) {
      const all = filterModelPickerItems(items, blank)
      expect(all).toEqual(items)
      expect(all).not.toBe(items)
    }

    // Matching is case-insensitive over the display name and the id.
    const kimi = filterModelPickerItems(items, "  KIMI ")
    expect(headers(kimi)).toEqual(["header-fireworks", "header-together"])
    expect(ids(kimi)).toEqual([
      "fireworks:accounts/fireworks/models/kimi-k3",
      "together:moonshotai/Kimi-K3",
    ])
    expect(ids(filterModelPickerItems(items, "glm 5.3 flash"))).toEqual([
      "together:zai-org/GLM-5.3-Flash",
    ])
    // Words must begin a word of the name, id slug, or provider: an id's organization or the
    // `models` folder of a Fireworks id never match on their own.
    expect(ids(filterModelPickerItems(items, "zai-org"))).toEqual([])
    expect(ids(filterModelPickerItems(items, "models"))).toEqual([])
    expect(ids(filterModelPickerItems(items, "glm-5p3"))).toEqual([
      "fireworks:accounts/fireworks/models/glm-5p3",
    ])
    // A word may run on across the ones after it, as "glm5p3" for glm-5p3.
    expect(ids(filterModelPickerItems(items, "glm5p3"))).toEqual([
      "fireworks:accounts/fireworks/models/glm-5p3",
    ])
    // The vendor a row is listed under matches it, though its id may not carry the vendor.
    expect(ids(filterModelPickerItems(items, "moonshot"))).toEqual([
      "fireworks:accounts/fireworks/models/kimi-k3",
      "together:moonshotai/Kimi-K3",
    ])

    // The provider label matches every row of that provider, under its header.
    const together = filterModelPickerItems(items, "together")
    expect(together[0]).toEqual({
      kind: "header",
      id: "header-together",
      displayName: "Together AI",
    })
    expect(ids(together)).toEqual(["together:moonshotai/Kimi-K3", "together:zai-org/GLM-5.3-Flash"])
    expect(together).toHaveLength(3)
    expect(filterModelPickerItems(items, "pair")).toEqual([
      { kind: "header", id: "header-pair", displayName: "NVIDIA PAIR" },
      expect.objectContaining({ kind: "model", provider: "pair", id: "qwen3:32b" }),
    ])
    expect(ids(filterModelPickerItems(items, "omlx"))).toEqual(["omlx:mlx-community/gemma-4"])
    expect(headers(filterModelPickerItems(items, "fireworks"))).toEqual(["header-fireworks"])

    // Nothing matches: no headers survive either.
    expect(filterModelPickerItems(items, "claude")).toEqual([])

    // Rows without a header are kept on their own; a header only precedes its own matches.
    const headless = items.filter((item) => item.kind === "model")
    expect(filterModelPickerItems(headless, "kimi")).toEqual(
      kimi.filter((item) => item.kind === "model"),
    )
  })

  it("moves favorited rows of any provider into Favorites on top and drops emptied sections", async () => {
    const items = await listModelPickerItems({
      hardware: { ...tight, totalMemoryBytes: 4 * 1024 ** 3, gpuMemoryBytes: 4 * 1024 ** 3 },
      dataDirectory: await tempDir(),
      hostedApiKeys: { fireworks: "fw", together: "tg" },
      listHosted: async (provider) =>
        provider === "fireworks"
          ? [
              hostedModel(provider, "accounts/fireworks/models/kimi-k3", "Kimi K3"),
              hostedModel(provider, "accounts/fireworks/models/glm-5p3", "GLM 5.3"),
            ]
          : [hostedModel(provider, "moonshotai/Kimi-K3", "Kimi K3")],
      pairModels: [
        {
          provider: "pair",
          id: "qwen3:32b",
          displayName: "Qwen 3 32B",
          baseURL: "http://127.0.0.1:11434",
          engine: "ollama",
          supportsImageInput: false,
        },
      ],
    })
    const keys = (rows: readonly ModelPickerItem[]) =>
      rows.map((row) => (row.kind === "header" ? row.id : pickerItemKey(row)))

    expect(arrangeFavorites(items, new Set(["fireworks:gone", "local:nope"]))).toBe(items)

    // Favorites keep catalog order, not the order they were favorited in, and the PAIR section
    // left without rows loses its header.
    const arranged = arrangeFavorites(
      items,
      new Set(["together:moonshotai/Kimi-K3", "pair:ollama:qwen3:32b"]),
    )
    expect(arranged[0]).toEqual({
      kind: "header",
      id: "header-favorites",
      displayName: "Favorites",
    })
    expect(keys(arranged)).toEqual([
      "header-favorites",
      "pair:ollama:qwen3:32b",
      "together:moonshotai/Kimi-K3",
      "header-fireworks",
      "fireworks:accounts/fireworks/models/kimi-k3",
      "fireworks:accounts/fireworks/models/glm-5p3",
    ])

    // Search runs over the arrangement: a favorite matches under Favorites, by its provider too.
    expect(keys(filterModelPickerItems(arranged, "kimi"))).toEqual([
      "header-favorites",
      "together:moonshotai/Kimi-K3",
      "header-fireworks",
      "fireworks:accounts/fireworks/models/kimi-k3",
    ])
    expect(keys(filterModelPickerItems(arranged, "together"))).toEqual([
      "header-favorites",
      "together:moonshotai/Kimi-K3",
    ])
  })

  it("labels context windows in binary K, exact thousands, or a marked rounding", async () => {
    expect(formatContextWindow(32_768)).toBe("32K")
    expect(formatContextWindow(16_384)).toBe("16K")
    expect(formatContextWindow(8_192)).toBe("8K")
    expect(formatContextWindow(98_304)).toBe("96K")
    expect(formatContextWindow(131_072)).toBe("128K")
    expect(formatContextWindow(128_000)).toBe("128K")
    expect(formatContextWindow(193_536)).toBe("189K")
    expect(formatContextWindow(200_000)).toBe("200K")
    expect(formatContextWindow(262_144)).toBe("256K")
    expect(formatContextWindow(65_535)).toBe("~64K")
    expect(formatContextWindow(1_048_576)).toBe("1M")
    expect(formatContextWindow(512)).toBe("512")
    const items = await listModelPickerItems({ hardware: ample, dataDirectory: await tempDir() })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(
      Object.fromEntries(local.map((item) => [item.id, item.availabilityLabel.split(" ·")[0]])),
    ).toEqual({
      [ORNITH]: "Est. 256K",
      [GEMMA]: "Est. 256K",
      [LFM]: "Est. 128K",
      [QWEN]: "Est. 256K",
      [SALUKI]: "Est. 256K",
      [FLASH]: "Est. 256K",
      [QWEN4]: "Est. 1M",
      [LFM_24B]: "Est. 128K",
      [GEMMA_A4B]: "Est. 256K",
      [INKLING]: "Est. 1M",
      [GEMMA_31B]: "Est. 256K",
      [GLIMMER]: "Est. 1M",
      [NEMOCHONK]: "Est. 1M",
    })
  })

  it("orders CPU-only rows by the CPU preference so the first row is the fallback", async () => {
    const items = await listModelPickerItems({
      hardware: { ...linuxHardware(32), backend: "cpu", gpuCount: 0 },
      dataDirectory: await tempDir(),
    })
    const local = items.filter(
      (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
    )
    expect(local.map((item) => item.id)).toEqual([
      QWEN4,
      LFM_24B,
      GEMMA_A4B,
      ORNITH,
      GEMMA,
      LFM,
      QWEN,
      SALUKI,
      INKLING,
      GEMMA_31B,
      GLIMMER,
    ])
    expect(local[0]).toMatchObject({ recommended: true, available: true })
  })
})

async function tempDir() {
  const path = await mkdtemp(join(tmpdir(), "otis-picker-"))
  tempDirectories.push(path)
  return path
}

/** IDs of the local rows the picker stars for this hardware, in catalog order. */
async function recommendedIds(hardware: HardwareProbe, dataDirectory?: string) {
  const items = await listModelPickerItems({
    hardware,
    dataDirectory: dataDirectory ?? (await tempDir()),
  })
  return items.flatMap((item) =>
    item.kind === "model" && item.provider === "local" && item.recommended ? [item.id] : [],
  )
}

function hostedModel(provider: HostedProvider, id: string, displayName: string): HostedModel {
  return { provider, id, displayName, supportsImageInput: false }
}

/** Fakes a complete download: every pinned file, projector included, at its pinned size. */
async function cacheFiles(model: LocalModelSpec, directory: string) {
  await mkdir(join(directory, "models"), { recursive: true })
  for (const file of localModelFiles(model)) {
    const path = join(directory, "models", file.name)
    await writeFile(path, "")
    await truncate(path, file.size)
  }
}

/** A detected Mac: the default Metal working set unless `iogpu.wired_limit_mb` is raised. */
function macHardware(ramGiB: number, wiredLimitMiB = 0, release = "24.6.0") {
  return detectHardware({
    env: { platform: "darwin", arch: "arm64", totalMemoryBytes: ramGiB * GIBIBYTE, release },
    metalWiredLimitMiB: async () => wiredLimitMiB,
  })
}

function linuxHardware(ramGiB: number, gpuGiB?: number): HardwareProbe {
  return {
    platform: "linux",
    arch: "x64",
    totalMemoryBytes: ramGiB * GIBIBYTE,
    ...(gpuGiB === undefined ? {} : { gpuMemoryBytes: gpuGiB * GIBIBYTE }),
    backend: "vulkan",
    unifiedMemory: false,
    gpuCount: 1,
  }
}

describe("model vendors", () => {
  const vendor = (id: string | undefined, displayName: string) => modelVendor({ id, displayName })

  it("reads a hosted model's vendor from its id's organization, closed models included", () => {
    // Prime Intellect and OpenRouter list closed models under their makers' organizations.
    expect(vendor("anthropic/claude-opus-5.5", "Claude Opus 5.5")).toEqual({
      id: "anthropic",
      name: "Anthropic",
    })
    expect(vendor("openai/gpt-6.2-sol", "GPT-6.2 Sol")?.id).toBe("openai")
    expect(vendor("google/gemini-4-carbon", "Gemini 4 Carbon")?.id).toBe("google")
    expect(vendor("x-ai/grok-4.7", "SpaceXSI: Grok 4.7")?.id).toBe("xai")
    // Hugging Face organizations, in any case, as Together, Baseten and the local catalog use.
    expect(vendor("moonshotai/Kimi-K3", "Kimi K3")?.id).toBe("moonshot")
    expect(vendor("zai-org/GLM-5.3", "GLM-5.3")?.id).toBe("zai")
    expect(vendor("Qwen/Qwen3.8-27B", "Qwen3.8 27B")?.id).toBe("qwen")
    expect(vendor("deepseek-ai/DeepSeek-V4-Pro-0813", "DeepSeek V4 Pro")?.id).toBe("deepseek")
    expect(vendor("meta-llama/Llama-3.3-70B", "Llama 3.3 70B")?.id).toBe("meta")
    // xAI under its current name; the smaller labs OpenRouter and Baseten carry.
    expect(vendor("x-ai/grok-4.7", "Grok 4.7")?.name).toBe("SpaceXSI")
    expect(vendor("ricursiveai/ripple-65b-preview", "Ripple 65B Preview")?.id).toBe("ricursive")
    expect(vendor("reflection/beam-1.0-501b-a23b", "Beam 1.0")?.id).toBe("reflection")
    expect(vendor("baseten/joey-1", "Joey 1")?.id).toBe("baseten")
    expect(vendor("aion-labs/aion-2.0", "Aion 2.0")?.id).toBe("aionlabs")
    expect(vendor("prism-ml/bonsai-8b", "Bonsai 8B")?.name).toBe("PrismML")
    expect(vendor("elorian/glimpse", "Elorian: Glimpse")?.id).toBe("elorian")
    expect(vendor("radixark/daisyrose-27b", "RadixArk: DaisyRose 27B")?.id).toBe("radixark")
    // As Prime Intellect and OpenRouter list INTELLECT-4.
    expect(vendor("PrimeIntellect/INTELLECT-4", "INTELLECT-4")?.id).toBe("primeintellect")
    expect(vendor("prime-intellect/intellect-4", "Prime Intellect: INTELLECT-4")?.id).toBe(
      "primeintellect",
    )
    // Amazon's models beyond Nova have no family to go by; the organization still names Amazon.
    expect(vendor("amazon/ergo-1.0", "Amazon Ergo")?.id).toBe("amazon")
    // OpenRouter's always-latest aliases put a tilde before the organization.
    expect(vendor("~unbiased/pareto-latest", "Pareto Latest")?.id).toBe("unbiased")
  })

  it("falls back to the model family where the id names no organization, and to usage names", () => {
    // Fireworks ids carry its own account, not the maker's.
    expect(vendor("accounts/fireworks/models/kimi-k2p6", "Kimi K2.6")?.id).toBe("moonshot")
    expect(vendor("accounts/fireworks/models/glm-5p3", "GLM-5.3")?.id).toBe("zai")
    expect(vendor("accounts/fireworks/models/gpt-oss-120b", "gpt-oss 120B")?.id).toBe("openai")
    // A local server's tag, and usage kept by display name alone.
    expect(vendor("qwen3:32b", "qwen3:32b")?.id).toBe("qwen")
    // oMLX lists its MLX conversions by bare name, with no organization.
    const nemochonk = "NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp"
    expect(vendor(nemochonk, nemochonk)?.id).toBe("mistral")
    expect(vendor("Muse-Glimmer-1.5-30B-oQ4e", "Muse-Glimmer-1.5-30B-oQ4e")?.id).toBe("meta")
    expect(vendor(undefined, "Claude Sonnet 5.5")?.id).toBe("anthropic")
    expect(vendor(undefined, "Inkling 2 Mini")?.id).toBe("thinkingmachines")
    expect(vendor(undefined, "Gemma 4 31B")?.id).toBe("google")
    expect(vendor("accounts/fireworks/models/joey-1", "Joey 1")?.id).toBe("baseten")
    // Fireworks serves its own Ember under its account, like every other model.
    expect(vendor("accounts/fireworks/models/ember-1", "Ember 1")?.id).toBe("fireworks")
    expect(vendor(undefined, "Ripple 65B")?.id).toBe("ricursive")
    expect(vendor(undefined, "Palmyra X6")?.id).toBe("writer")
    expect(vendor("accounts/fireworks/models/glimpse", "Glimpse")?.id).toBe("elorian")
    expect(vendor(undefined, "DaisyRose 27B")?.id).toBe("radixark")
    expect(vendor("accounts/fireworks/models/nex-n2p5-pro", "Nex N2.5 Pro")?.id).toBe("nexagi")
    expect(vendor(undefined, "Particle-1")?.id).toBe("particle")
  })

  it("leaves a model of no known vendor unknown", () => {
    expect(vendor("thedrummer/cydonia-24b", "Cydonia 24B")).toBeUndefined()
    expect(vendor("someone/model-x", "Model X")).toBeUndefined()
    // A family pattern starts a name; it does not match inside one.
    expect(vendor(undefined, "Enterprise GPT helper")).toBeUndefined()
  })

  it("groups by vendor alphabetically, newest first, with unknown models last", () => {
    const model = (id: string, displayName: string, releasedAt?: number) => ({
      id,
      displayName,
      ...(releasedAt === undefined ? {} : { releasedAt }),
    })
    const groups = groupByVendor([
      model("someone/model-x", "Model X"),
      model("openai/gpt-6.1", "GPT-6.1", 1),
      model("anthropic/claude-opus-5", "Claude Opus 5", 1),
      model("openai/gpt-6.2", "GPT-6.2", 2),
      model("accounts/fireworks/models/claude-x", "Claude X"),
    ])
    expect(
      groups.map(({ vendor, rows }) => [vendor?.name, rows.map((row) => row.displayName)]),
    ).toEqual([
      ["Anthropic", ["Claude Opus 5", "Claude X"]],
      ["OpenAI", ["GPT-6.2", "GPT-6.1"]],
      [undefined, ["Model X"]],
    ])
  })
})
