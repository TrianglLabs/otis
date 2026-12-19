import { describe, expect, it } from "vitest"
import {
  formatContextWindow,
  formatTokenCount,
  formatUsd,
  usageBreakdown,
} from "../../../src/desktop/renderer/format.js"
import type { Translate } from "../../../src/desktop/renderer/i18n/messages/en.js"

// The message key, then any values, so a test sees what was asked for.
const t: Translate = (key, values) => (values ? `${key} ${Object.values(values)}` : key)

describe("desktop display formatting", () => {
  it("formats billion-scale token counts in billions", () => {
    expect(formatTokenCount(1_211_800_000)).toBe("1.2B")
    expect(formatTokenCount(1_201_800_000)).toBe("1.2B")
  })

  it("keeps smaller token counts in their existing units", () => {
    expect(formatTokenCount(999_900_000)).toBe("999.9M")
    expect(formatTokenCount(1_482_300)).toBe("1.5M")
    expect(formatTokenCount(44_000)).toBe("44K")
    expect(formatTokenCount(4_450)).toBe("4.5K")
    expect(formatTokenCount(1_000_000)).toBe("1M")
    expect(formatTokenCount(950)).toBe("950")
  })

  it("labels context windows like the picker catalog", () => {
    expect(formatContextWindow(131_072)).toBe("128K")
    expect(formatContextWindow(128_000)).toBe("128K")
    expect(formatContextWindow(193_536)).toBe("189K")
    expect(formatContextWindow(200_000)).toBe("200K")
    expect(formatContextWindow(65_535)).toBe("~64K")
    expect(formatContextWindow(1_048_576)).toBe("1M")
  })

  it("prices in cents, and in fractions of a cent under ten cents", () => {
    expect(formatUsd(6, "en")).toBe("$6.00")
    expect(formatUsd(0.6, "en")).toBe("$0.60")
    expect(formatUsd(0.075, "en")).toBe("$0.075")
    expect(formatUsd(0.0041, "en")).toBe("$0.0041")
    // A per-token price times a million lands a hair off.
    expect(formatUsd(0.000_000_1 * 1_000_000, "en")).toBe("$0.10")
    expect(formatUsd(0.099_999_999, "en")).toBe("$0.10")
  })

  it("breaks usage into parts in ink, cached input darkest and input without cache data hatched", () => {
    const { hitRate, rows } = usageBreakdown(
      {
        promptTokens: 60_000,
        completionTokens: 2_000,
        totalTokens: 62_000,
        cachedPromptTokens: 10_000,
        cacheReportedPromptTokens: 40_000,
      },
      t,
      "en",
    )
    expect(hitRate).toBe("settings.usageCacheHit 25%")
    expect(rows.map(({ label, tokens, color }) => [label, tokens, color])).toEqual([
      ["settings.usageUncachedInput", 30_000, "color-mix(in srgb, var(--text) 56%, transparent)"],
      ["settings.usageCachedInput", 10_000, "color-mix(in srgb, var(--text) 86%, transparent)"],
      ["settings.usageInputNoCacheData", 20_000, "var(--usage-unknown)"],
      ["settings.usageOutput", 2_000, "color-mix(in srgb, var(--text) 36%, transparent)"],
    ])
  })
})
