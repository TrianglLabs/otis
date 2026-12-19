/** Display formatting helpers shared across renderer features. */

import type { GlobalSessionPickerItem } from "../../app/global-sessions.js"
import type { UsageTotals } from "../../inference/types.js"
import type { Translate } from "./i18n/messages/en.js"

/** Tokens in K, M or B to one decimal, a whole number without ".0", as the picker writes them. */
export function formatTokenCount(tokens: number): string {
  const [size, unit] =
    tokens >= 1e9 ? [1e9, "B"] : tokens >= 1e6 ? [1e6, "M"] : tokens >= 1e3 ? [1e3, "K"] : [1, ""]
  return `${(tokens / size).toFixed(1).replace(/\.0$/, "")}${unit}`
}

/**
 * Mirrors formatContextWindow from the inference picker catalog: exact thousands for
 * provider-stated decimal windows, binary K for local and native windows, and a rounded binary K
 * marked `~` otherwise. Duplicated deliberately: the catalog module pulls Node-only dependencies that must
 * stay out of the renderer bundle.
 */
export function formatContextWindow(tokens: number): string {
  if (tokens % 1_048_576 === 0) return `${tokens / 1_048_576}M`
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens < 1_000) return String(tokens)
  if (tokens % 1_000 === 0) return `${tokens / 1_000}K`
  if (tokens % 1_024 === 0) return `${tokens / 1_024}K`
  return `~${Math.round(tokens / 1_024)}K`
}

/**
 * US dollars: cents from ten cents up, and two significant digits under, where a token price or
 * a benchmark question's cost runs to fractions of a cent. The choice goes by the value rounded
 * to two digits, so a per-token price times a million, a hair off (0.1 as 0.0999…), reads $0.10.
 */
export function formatUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    ...(Number(value.toPrecision(2)) >= 0.1
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { maximumSignificantDigits: 2 }),
  }).format(value)
}

/** Mirrors formatMemoryLabel in src/inference/local-fit.ts, for the same reason. */
export function formatMemory(bytes: number): string {
  const gib = bytes / 1024 ** 3
  return `${gib >= 10 ? Math.round(gib) : gib.toFixed(1).replace(/\.0$/, "")} GB`
}

/**
 * The compact age a session row carries, for rows the renderer stamps itself. Mirrors
 * formatSessionAge in src/app/sessions.ts, which stays out of the renderer bundle.
 */
export function formatAge(iso: string, locale: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000))
  const detail =
    seconds < 60
      ? "now"
      : seconds < 3_600
        ? `${Math.floor(seconds / 60)}m ago`
        : seconds < 86_400
          ? `${Math.floor(seconds / 3_600)}h ago`
          : `${Math.floor(seconds / 86_400)}d ago`
  return formatSessionDetail(detail, locale)
}

/**
 * Localizes the compact relative ages supplied by session metadata while preserving English's
 * established copy.
 */
export function formatSessionDetail(detail: string, locale: string): string {
  if (locale === "en") return detail
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" })
  if (detail === "now" || detail === "Just now") return relative.format(0, "second")
  if (detail === "Yesterday") return relative.format(-1, "day")
  const match = /^(\d+)(m|h|d|w) ago$/.exec(detail)
  if (!match) return detail
  const count = Number(match[1])
  const unit =
    match[2] === "m" ? "minute" : match[2] === "h" ? "hour" : match[2] === "d" ? "day" : "week"
  return relative.format(-count, unit)
}

/** Whether opening `anchor` brings `session` back on screen beside it. */
export function inView(
  anchor: GlobalSessionPickerItem | undefined,
  session: GlobalSessionPickerItem,
) {
  return (
    anchor !== session &&
    anchor?.view?.members.some((m) => m.id === session.id && m.dirName === session.dirName)
  )
}

/**
 * A wall-clock span in whole units: `1s`, `34s`, `2m 5s`, `1h 12m`. Sub-second rounds up to `1s`.
 */
export function formatElapsed(durationMs: number): string {
  const total = Math.max(1, Math.round(durationMs / 1_000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes}m ${total % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** A part of a usage bar in ink: the text's color at `percent`, so color stays for state. */
export const ink = (percent: number) => `color-mix(in srgb, var(--text) ${percent}%, transparent)`

/**
 * Input split into uncached and cached where the server reported a cache count, plain input
 * where it did not, then output, each with its ink: cached input darkest, the hit it is, and input
 * without cache data hatched. The hit rate covers the reported part only, absent without one.
 */
export function usageBreakdown(usage: UsageTotals, t: Translate, locale: string) {
  const { promptTokens, completionTokens, cachedPromptTokens, cacheReportedPromptTokens } = usage
  const unknown = promptTokens - cacheReportedPromptTokens
  const rows: { id: string; label: string; tokens: number; color: string }[] = []
  if (cacheReportedPromptTokens > 0) {
    rows.push(
      {
        id: "uncached",
        label: t("settings.usageUncachedInput"),
        tokens: cacheReportedPromptTokens - cachedPromptTokens,
        color: ink(56),
      },
      {
        id: "cached",
        label: t("settings.usageCachedInput"),
        tokens: cachedPromptTokens,
        color: ink(86),
      },
    )
  }
  if (unknown > 0 || cacheReportedPromptTokens === 0) {
    const key =
      cacheReportedPromptTokens > 0 ? "settings.usageInputNoCacheData" : "settings.usageInput"
    rows.push({ id: "unknown", label: t(key), tokens: unknown, color: "var(--usage-unknown)" })
  }
  rows.push({
    id: "output",
    label: t("settings.usageOutput"),
    tokens: completionTokens,
    color: ink(36),
  })
  const hitRate =
    cacheReportedPromptTokens > 0
      ? t("settings.usageCacheHit", {
          percent: new Intl.NumberFormat(locale, {
            style: "percent",
            maximumFractionDigits: 0,
          }).format(cachedPromptTokens / cacheReportedPromptTokens),
        })
      : null
  return { hitRate, rows }
}
