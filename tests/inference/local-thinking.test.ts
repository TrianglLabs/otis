import { describe, expect, it } from "vitest"
import {
  localThinkingCapability,
  localThinkingParameters,
  minimalLocalThinkingLevel,
  validateLocalThinkingSelection,
} from "../../src/inference/local-thinking.js"

describe("local thinking capabilities", () => {
  it("offers only native effort tiers", () => {
    expect(localThinkingCapability("Qwen/Qwen3.8-27B")?.levels).toEqual([
      "off",
      "low",
      "medium",
      "xhigh",
    ])
    expect(() => validateLocalThinkingSelection("Qwen/Qwen3.8-27B", "high")).toThrow()
    // Inkling's template renders max as xhigh and cannot turn reasoning off.
    expect(localThinkingCapability("thinkingmachines/Inkling-2-Mini")).toEqual({
      levels: ["low", "medium", "high", "xhigh"],
      defaultLevel: "high",
    })
    expect(() => validateLocalThinkingSelection("thinkingmachines/Inkling-2-Mini", "max")).toThrow()
    // Both templates raise on any other effort, so none may reach the server.
    const glimmer = "meta-models/Muse-Glimmer-1.5-30B"
    expect(localThinkingCapability(glimmer)?.defaultLevel).toBe("xhigh")
    expect(() => validateLocalThinkingSelection(glimmer, "off")).toThrow()
    const nemochonk = "mistralai/NemoChonk-Nano-95B-A7B-Preview"
    expect(localThinkingCapability(nemochonk)).toEqual({
      levels: ["low", "high", "max"],
      defaultLevel: "high",
    })
    expect(() => validateLocalThinkingSelection(nemochonk, "medium")).toThrow()
    expect(localThinkingParameters(nemochonk, "max")).toEqual({ reasoning_effort: "max" })
    expect(localThinkingCapability("LiquidAI/LFM2.5-2.6B")).toBeUndefined()
    expect(localThinkingCapability("toString")).toBeUndefined()
  })

  it("uses enable_thinking for switches and leaves defaults unmodified", () => {
    expect(localThinkingParameters("google/gemma-4-12B-it", "on")).toEqual({
      chat_template_kwargs: { enable_thinking: true },
    })
    expect(localThinkingParameters("Qwen/Qwen3.8-27B", "off")).toEqual({
      chat_template_kwargs: { enable_thinking: false },
    })
    expect(localThinkingParameters("meta-models/Muse-Glimmer-1.5-30B", "low")).toEqual({
      reasoning_effort: "low",
    })
    expect(localThinkingParameters("zai-org/GLM-5.3", "max")).toEqual({ reasoning_effort: "max" })
    expect(localThinkingParameters("Qwen/Qwen3.8-27B", undefined)).toEqual({})
    expect(localThinkingParameters("unknown", "high")).toEqual({})
  })

  it("picks off when listed, else the lowest native effort, for minimal reasoning", () => {
    expect(minimalLocalThinkingLevel("Qwen/Qwen3.8-27B")).toBe("off")
    expect(minimalLocalThinkingLevel("google/gemma-4-12B-it")).toBe("off")
    expect(minimalLocalThinkingLevel("meta-models/Muse-Glimmer-1.5-30B")).toBe("low")
    expect(minimalLocalThinkingLevel("zai-org/GLM-5.3")).toBe("low")
    expect(minimalLocalThinkingLevel("thinkingmachines/Inkling-2-Mini")).toBe("low")
    expect(minimalLocalThinkingLevel("LiquidAI/LFM2.5-2.6B")).toBeUndefined()
  })
})
