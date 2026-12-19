import {
  Award,
  Box,
  ChartNoAxesColumnDecreasing,
  ChartScatter,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Compass,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Import,
  Info,
  KeyRound,
  Laptop,
  Library as LibraryIcon,
  NotebookPen,
  Palette,
  Puzzle,
  RulerDimensionLine,
  Search,
  SlidersHorizontal,
  Text as TextIcon,
  Trash2,
  X,
} from "lucide-react"
import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import type { LocalServerInputs } from "../../../../app/local-servers.js"
import type {
  HostedPickerChoice,
  LocalPickerChoice,
  ModelPickerChoice,
  ModelPickerStatus,
} from "../../../../inference/picker-catalog.js"
import {
  filterModelPickerItems,
  groupByVendor,
  modelKey,
  modelVendor,
} from "../../../../inference/picker-filter.js"
import {
  HOSTED_PROVIDER_INFO,
  HOSTED_PROVIDERS,
  type HostedModel,
  type HostedProvider,
  isServerProvider,
  type LocalServerTab,
  localServerNames,
  localServerTabs,
  type ModelScores,
  SCORE_AREAS,
  type ScoreArea,
  SERVER_INFO,
  scoreKey,
} from "../../../../inference/types.js"
import type { LocalStats, LocalUsageDay } from "../../../../local/stats.js"
import type { ToolActivityKind } from "../../../../tools/activity.js"
import type {
  AppIcon,
  CatalogProvider,
  DesktopApi,
  DesktopSnapshot,
  HubDiscovery,
  HubModelView,
  HubQuant,
  HubRepoView,
  ModelCatalogs,
  ModelSelectResult,
  OtherAgentId,
  OtherAgentImport,
  ServeStatus,
  SessionOpResult,
  TextSize,
  ThemeName,
  UiLanguage,
} from "../../../contracts.js"
import aquaIcon from "../../assets/app-icons/aqua.png"
import emberIcon from "../../assets/app-icons/ember.png"
import macroIcon from "../../assets/app-icons/macro.png"
import nightIcon from "../../assets/app-icons/night.png"
import obsidianIcon from "../../assets/app-icons/obsidian.png"
import obsidianDarkIcon from "../../assets/app-icons/obsidian-dark.png"
import { Button, IconButton, Pager, Toggle, usePage } from "../../components/Button.js"
import { Icon, ProviderMark, RetentionBadge, VendorMark } from "../../components/Icon.js"
import { CubeLoader } from "../../components/OtisMark.js"
import { ProgressStop } from "../../components/Progress.js"
import { TabStrip } from "../../components/TabStrip.js"
import { TextField } from "../../components/TextField.js"
import {
  formatContextWindow,
  formatMemory,
  formatTokenCount,
  formatUsd,
  usageBreakdown,
} from "../../format.js"
import { LANGUAGE_OPTIONS, useI18n } from "../../i18n/index.js"
import type { MessageKey } from "../../i18n/messages/en.js"
import { useDesktop, useDesktopSelector, useDesktopState } from "../../runtime.js"
import { AchievementsTab } from "../achievements/Achievements.js"
import { hasModelCard, ModelCardDialog, ModelDetail, scoreOf } from "../models/ModelPicker.js"

/**
 * Mirrors THEME_NAMES in src/local/settings.ts, with each theme's label; that module reads the
 * filesystem and cannot be bundled here.
 */
const THEMES = [
  { theme: "default", label: "settings.themeDefault" },
  { theme: "nord", label: "settings.themeNord" },
  { theme: "bright", label: "settings.themeBright" },
  { theme: "matrix", label: "settings.themeMatrix" },
  { theme: "midnight", label: "settings.themeMidnight" },
  { theme: "graphite", label: "settings.themeGraphite" },
  { theme: "beige", label: "settings.themeBeige" },
  { theme: "vice", label: "settings.themeVice" },
  { theme: "eagan", label: "settings.themeEagan" },
  { theme: "pearl", label: "settings.themePearl" },
  { theme: "ember", label: "settings.themeEmber" },
  { theme: "titanium", label: "settings.themeTitanium" },
  { theme: "porcelain", label: "settings.themePorcelain" },
  { theme: "arcade", label: "settings.themeArcade" },
  { theme: "handheld", label: "settings.themeHandheld" },
] as const satisfies readonly { theme: ThemeName; label: string }[]

/**
 * Mirrors PAIR_DEFAULT_ENDPOINTS in src/inference/pair.ts; that module's discovery code is not
 * bundled here.
 */
const PAIR_DEFAULT_ENDPOINTS = {
  ollama: "http://127.0.0.1:11434",
  lmStudio: "http://127.0.0.1:1234",
}

/** How the command line is installed, from the README; the app and the CLI share releases. */
const INSTALL_COMMANDS = {
  posix:
    "curl -fsSL https://github.com/triangllabs/otis/releases/latest/download/install.sh | bash",
  windows: "irm https://github.com/triangllabs/otis/releases/latest/download/install.ps1 | iex",
}

const SETTINGS_TABS = {
  providers: { label: "settings.inference", icon: Cpu },
  models: { label: "settings.models", icon: Box },
  extensions: { label: "settings.extensions", icon: Puzzle },
  appearance: { label: "settings.appearance", icon: Palette },
  general: { label: "settings.general", icon: SlidersHorizontal },
  usage: { label: "settings.usage", icon: ChartNoAxesColumnDecreasing },
  achievements: { label: "settings.achievements", icon: Award },
} as const

export type SettingsTab = keyof typeof SETTINGS_TABS

/** Skills list in pages of this many; a suite can bring a hundred. */
const SKILLS_PAGE = 10
/** Facts shown at once in the memory list; Show more adds as many. */
const MEMORY_PAGE = 10
/** Models per page in Settings, where one provider can list hundreds. */
const MODELS_PAGE = 20
/** Rows of another agent's items shown at once; Show more adds as many. */
const AGENT_PAGE = 8
const MODELS_SHOWN = 5

/** The tool kinds the Usage page draws as one line each; delegation, memory and routines share "other". */
const TOOL_GROUPS = [
  ["settings.usageToolRead", ["file_read", "file_search", "file_inspect"]],
  ["settings.usageToolEdit", ["file_write", "file_edit"]],
  ["settings.usageToolCommand", ["shell", "git"]],
  ["settings.usageToolWeb", ["web_search", "web_read"]],
] as const satisfies readonly (readonly [MessageKey, readonly ToolActivityKind[]])[]

/** One line of a usage chart: its legend label, color, and a count per day shown. */
type UsageLine = { label: string; color: string; values: number[] }

/**
 * Lines for counts named per day, biggest first over the days shown: up to four in the chart
 * colors, any more folded into one dim line under `other`.
 */
function rankedLines(
  days: LocalUsageDay[],
  counts: (day: LocalUsageDay) => Record<string, number>,
  other: string,
): UsageLine[] {
  const totals = new Map<string, number>()
  for (const day of days)
    for (const [name, count] of Object.entries(counts(day)))
      totals.set(name, (totals.get(name) ?? 0) + count)
  const names = [...totals].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  const rest = names.slice(4)
  return [
    ...names.slice(0, 4).map((name, index) => ({
      label: name,
      color: `var(--chart-${index + 1})`,
      values: days.map((day) => counts(day)[name] ?? 0),
    })),
    ...(rest.length
      ? [
          {
            label: other,
            color: "var(--chart-other)",
            values: days.map((day) =>
              rest.reduce((sum, name) => sum + (counts(day)[name] ?? 0), 0),
            ),
          },
        ]
      : []),
  ]
}

const SKILL_ORIGINS = {
  bundled: "settings.skillBundled",
  personal: "settings.skillPersonal",
  project: "settings.skillProject",
} as const
const SETTINGS_TAB_IDS = Object.keys(SETTINGS_TABS) as SettingsTab[]

/** Mirrors APP_ICONS in src/local/settings.ts, for the same reason as THEMES. */
const APP_ICONS = [
  { icon: "obsidian", label: "settings.appIconDefault", image: obsidianIcon },
  { icon: "obsidian-dark", label: "settings.appIconObsidianDark", image: obsidianDarkIcon },
  { icon: "macro", label: "settings.appIconMacro", image: macroIcon },
  { icon: "aqua", label: "settings.appIconAqua", image: aquaIcon },
  { icon: "night", label: "settings.appIconNight", image: nightIcon },
  { icon: "ember", label: "settings.appIconEmber", image: emberIcon },
] as const satisfies readonly { icon: AppIcon; label: string; image: string }[]

/** Mirrors TEXT_SIZES in src/local/settings.ts, for the same reason as THEMES. */
const TEXT_SIZES: TextSize[] = ["small", "default", "large", "larger"]
const TEXT_SIZE_LABELS = {
  small: "settings.textSizeSmall",
  default: "settings.textSizeDefault",
  large: "settings.textSizeLarge",
  larger: "settings.textSizeLarger",
} as const

/**
 * The settings page, opened from the header's gear button or the ⌘K palette. It takes over the
 * whole window: hosted API keys, local model-server endpoints, theme, and the thinking toggle; the
 * debug toggle is development-only and never renders in production builds. Model selection and local-model deletion live in the composer's model
 * picker. Every control writes through the main process; status events update the UI.
 */
export function SettingsPage({
  open,
  onClose,
  installing,
  onInstallUpdate,
  initialTab = "providers",
}: {
  open: boolean
  onClose: () => void
  installing: boolean
  onInstallUpdate: () => void
  initialTab?: SettingsTab
}) {
  const { api } = useDesktop()
  const { locale, systemLocale, t } = useI18n()
  const state = useDesktopState(
    "freshAchievements",
    "busy",
    "working",
    "pairEndpoints",
    "servers",
    "runtimePlatform",
    "platform",
    "hostedConfigured",
    "hiddenModels",
    "modelDownloads",
    "theme",
    "textSize",
    "appIcon",
    "appIconSupported",
    "language",
    "thinkingVisible",
    "notifyOnCompletion",
    "alertSound",
    "keepAwake",
    "offlineFallback",
    "permissionMode",
    "model",
    "debug",
    "remote",
    "remoteSaved",
    "serve",
    "stats",
    "primeTeamId",
    "cli",
  )
  const servers = new Intl.ListFormat(locale, { type: "disjunction" }).format(
    localServerNames(state?.runtimePlatform),
  )
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab)
  // An unlock banner clicked while settings is already open still lands on its tab.
  const [openForm, setOpenForm] = useState<HostedProvider | LocalServerTab>()
  const [extension, setExtension] = useState<"skills" | "memory" | "agents">("skills")
  const [modelsTab, setModelsTab] = useState<"library" | "discover" | "compare">("library")
  const tabRefs = useRef(new Map<SettingsTab, HTMLButtonElement>())
  const [feedback, setFeedback] = useState<{ opened: boolean; address: string }>()

  // Hidden, not unmounted, while closed (see AppShell). Closing leaves the tab, so a tab's
  // leave effects such as marking achievements seen still run, and drops open forms; each open
  // lands on the requested tab.
  useEffect(() => {
    setActiveTab(open ? initialTab : "providers")
    if (open) return
    setOpenForm(undefined)
  }, [open, initialTab])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      // A model card open over Settings closes first.
      if (event.target instanceof Element && event.target.closest(".modelCardDialog")) return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [open, onClose])

  if (!state) return null
  const textSizeIndex = TEXT_SIZES.indexOf(state.textSize)
  const toggleForm = (form: HostedProvider | LocalServerTab) =>
    setOpenForm(openForm === form ? undefined : form)

  return (
    <div className="settingsPage">
      <header className="workspaceHeader settingsPage-header">
        <div className="workspaceHeader-right">
          <IconButton icon={X} label={t("settings.close")} className="noDrag" onClick={onClose} />
        </div>
      </header>

      <div className="settingsPage-body">
        <nav className="settingsSidebar" aria-label={t("common.settings")}>
          <div className="settingsSidebar-tabs" role="tablist" aria-orientation="vertical">
            {SETTINGS_TAB_IDS.map((id, index) => (
              <button
                key={id}
                ref={(node) => {
                  if (node) tabRefs.current.set(id, node)
                  else tabRefs.current.delete(id)
                }}
                type="button"
                role="tab"
                id={`settings-tab-${id}`}
                aria-controls={`settings-panel-${id}`}
                aria-selected={activeTab === id}
                tabIndex={activeTab === id ? 0 : -1}
                className={`settingsSidebar-tab${
                  activeTab === id ? " settingsSidebar-tabActive" : ""
                }`}
                onClick={() => setActiveTab(id)}
                onKeyDown={(event) => {
                  let nextIndex: number | undefined
                  if (event.key === "ArrowDown" || event.key === "ArrowRight")
                    nextIndex = (index + 1) % SETTINGS_TAB_IDS.length
                  else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                    nextIndex = (index - 1 + SETTINGS_TAB_IDS.length) % SETTINGS_TAB_IDS.length
                  } else if (event.key === "Home") nextIndex = 0
                  else if (event.key === "End") nextIndex = SETTINGS_TAB_IDS.length - 1
                  if (nextIndex === undefined) return
                  event.preventDefault()
                  const nextTab = SETTINGS_TAB_IDS[nextIndex]
                  setActiveTab(nextTab)
                  tabRefs.current.get(nextTab)?.focus()
                }}
              >
                <Icon icon={SETTINGS_TABS[id].icon} size={14} />
                <span>{t(SETTINGS_TABS[id].label)}</span>
                {id === "achievements" && activeTab !== id && state?.freshAchievements.length ? (
                  <i className="settingsSidebar-dot" />
                ) : null}
              </button>
            ))}
          </div>
        </nav>

        <main
          key={activeTab}
          className="settingsPage-content"
          role="tabpanel"
          id={`settings-panel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
        >
          <div className="settingsPage-column">
            {/* Page-level tabs sit with the title; section-level ones sit with their heading. */}
            <div className="settingsPage-heading">
              <h1 className="settingsPage-title">{t(SETTINGS_TABS[activeTab].label)}</h1>
              {activeTab === "extensions" ? (
                <TabStrip
                  tabs={[
                    ["skills", t("settings.skills"), FileText],
                    ["memory", t("settings.memory"), NotebookPen],
                    ["agents", t("settings.importTab"), Import],
                  ]}
                  selected={extension}
                  onSelect={setExtension}
                />
              ) : activeTab === "models" ? (
                <TabStrip
                  tabs={[
                    ["library", t("settings.library"), LibraryIcon],
                    ["discover", t("settings.discover"), Compass],
                    ["compare", t("settings.compare"), ChartScatter],
                  ]}
                  selected={modelsTab}
                  onSelect={setModelsTab}
                />
              ) : null}
            </div>
            {activeTab === "providers" ? (
              <>
                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.hostedInference")}</h2>
                  <div className="settingsSurface">
                    {HOSTED_PROVIDERS.map((provider) => (
                      <HostedProviderRow
                        key={provider}
                        provider={provider}
                        configured={state.hostedConfigured[provider]}
                        teamId={state.primeTeamId}
                        open={openForm === provider}
                        onToggle={() => toggleForm(provider)}
                      />
                    ))}
                  </div>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.localServers")}</h2>
                  <div className="settingsSurface">
                    {localServerTabs(state.runtimePlatform).map(([server, name]) => (
                      <LocalServerRow
                        key={server}
                        server={server}
                        name={name}
                        pairEndpoints={state.pairEndpoints}
                        servers={state.servers}
                        open={openForm === server}
                        onToggle={() => toggleForm(server)}
                      />
                    ))}
                  </div>
                  <p className="settingsForm-note settingsGroup-note">
                    {t("settings.localServersNote", { servers })}
                  </p>
                </div>

                <LlamaCppSettings />
              </>
            ) : null}

            {activeTab === "models" ? (
              modelsTab === "library" ? (
                <ModelVisibilitySettings
                  configured={state.hostedConfigured}
                  hiddenModels={state.hiddenModels}
                  downloads={state.modelDownloads}
                />
              ) : modelsTab === "discover" ? (
                <ModelDiscovery downloads={state.modelDownloads} />
              ) : (
                <ModelComparison openrouter={state.hostedConfigured.openrouter} />
              )
            ) : null}

            {activeTab === "usage" ? <UsageStats stats={state.stats} /> : null}

            {activeTab === "extensions" ? (
              extension === "skills" ? (
                <SkillsSettings />
              ) : extension === "memory" ? (
                <MemorySettings />
              ) : (
                <OtherAgentsSettings />
              )
            ) : null}
            {activeTab === "appearance" ? (
              <>
                <div className="settingsRow settingsSurface">
                  <label className="settingsRow-label" htmlFor="settings-language">
                    {t("settings.language")}
                  </label>
                  <select
                    id="settings-language"
                    className="settingsSelect"
                    value={state.language}
                    onChange={(event) => void api.setLanguage(event.target.value as UiLanguage)}
                  >
                    {LANGUAGE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.value === "system"
                          ? t("settings.systemLanguage", {
                              language:
                                LANGUAGE_OPTIONS.find(
                                  (candidate) => candidate.value === systemLocale,
                                )?.label ?? "English",
                            })
                          : option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="settingsRow settingsSurface">
                  <label className="settingsRow-label" htmlFor="settings-text-size">
                    {t("settings.textSize")}
                    <span className="settingsRow-meta">{t(TEXT_SIZE_LABELS[state.textSize])}</span>
                  </label>
                  {/* Four snap points from small A to large A, the way macOS sizes text. */}
                  <span className="settingsTextSize">
                    <span className="settingsTextSize-small" aria-hidden>
                      A
                    </span>
                    <input
                      id="settings-text-size"
                      type="range"
                      className="slider"
                      style={
                        {
                          "--slider-fill": `${(textSizeIndex * 100) / (TEXT_SIZES.length - 1)}%`,
                        } as CSSProperties
                      }
                      min={0}
                      max={TEXT_SIZES.length - 1}
                      step={1}
                      list="settings-text-size-ticks"
                      value={textSizeIndex}
                      aria-label={t("settings.textSize")}
                      aria-valuetext={t(TEXT_SIZE_LABELS[state.textSize])}
                      onChange={(event) =>
                        void api.setTextSize(TEXT_SIZES[Number(event.target.value)])
                      }
                    />
                    <datalist id="settings-text-size-ticks">
                      {TEXT_SIZES.map((size, index) => (
                        <option key={size} value={index} />
                      ))}
                    </datalist>
                    <span className="settingsTextSize-large" aria-hidden>
                      A
                    </span>
                  </span>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.theme")}</h2>
                  <div className="themeGrid settingsSurface">
                    {THEMES.map(({ theme, label }) => (
                      <button
                        key={theme}
                        type="button"
                        className={`themeTile${theme === state.theme ? " themeTile-active" : ""}`}
                        onClick={() => void api.setTheme(theme)}
                        aria-pressed={theme === state.theme}
                      >
                        <span className="themeTile-preview" data-theme={theme} aria-hidden="true">
                          <svg
                            width="100%"
                            height="100%"
                            viewBox="0 0 56 40"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path fill="var(--bg-elev)" d="M0 0h13v40H0z" />
                            <rect x="4" y="7" width="5" height="3" rx="1" fill="var(--accent)" />
                            <path fill="var(--text-dim)" d="M4 14h5v2H4zm0 6h5v2H4z" />
                            <rect x="21" y="6" width="28" height="9" rx="3" fill="var(--bg-user)" />
                            <path fill="var(--text)" d="M26 10h18v2H26zM19 21h25v2H19z" />
                            <path fill="var(--text-dim)" d="M19 25h17v2H19z" />
                            <rect
                              x="19"
                              y="31"
                              width="30"
                              height="5"
                              rx="2"
                              fill="var(--bg-elev)"
                            />
                            <circle cx="45.5" cy="33.5" r="1.5" fill="var(--accent)" />
                          </svg>
                        </span>
                        <span className="themeTile-name">
                          {t(label)}
                          {theme === state.theme ? <Icon icon={Check} size={11} /> : null}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {state.appIconSupported ? (
                  <div className="settingsGroup">
                    <h2 className="settings-section">{t("settings.appIcon")}</h2>
                    <div className="themeGrid settingsSurface">
                      {APP_ICONS.map(({ icon, label, image }) => (
                        <button
                          key={icon}
                          type="button"
                          className={`themeTile${icon === state.appIcon ? " themeTile-active" : ""}`}
                          onClick={() => void api.setAppIcon(icon)}
                          aria-pressed={icon === state.appIcon}
                        >
                          <img
                            className="appIconTile-preview"
                            src={image}
                            alt=""
                            width={40}
                            height={40}
                          />
                          <span className="themeTile-name">
                            {t(label)}
                            {icon === state.appIcon ? <Icon icon={Check} size={11} /> : null}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}

            {activeTab === "achievements" ? <AchievementsTab /> : null}
            {activeTab === "general" ? (
              <>
                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.security")}</h2>
                  <div className="settingsSurface">
                    <div className="settingsRow">
                      <span className="settingsRow-label">
                        {t("settings.permissionMode")}
                        <span className="settingsRow-meta">
                          {state.permissionMode === "auto"
                            ? t("settings.permissionAutoDetail")
                            : state.permissionMode === "ask"
                              ? t("settings.permissionAskDetail")
                              : t("settings.permissionDenyDetail")}
                        </span>
                      </span>
                      <select
                        className="settingsSelect"
                        aria-label={t("settings.permissionMode")}
                        value={state.permissionMode}
                        onChange={(event) => {
                          const mode = event.target.value
                          if (mode === "ask" || mode === "auto") void api.setPermissionMode(mode)
                        }}
                      >
                        {state.permissionMode === "dontAsk" ? (
                          <option value="dontAsk" disabled>
                            {t("settings.dontAsk")}
                          </option>
                        ) : null}
                        <option value="ask">{t("settings.ask")}</option>
                        <option value="auto">{t("settings.auto")}</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.behavior")}</h2>
                  <div className="settingsSurface">
                    <div className="settingsRow">
                      <span className="settingsRow-label">{t("settings.thinkingTraces")}</span>
                      <Toggle
                        label={t("settings.toggleThinking")}
                        checked={state.thinkingVisible}
                        onChange={(visible) => void api.setThinkingVisible(visible)}
                      />
                    </div>
                    <div className="settingsRow">
                      <span className="settingsRow-label">{t("settings.notifyOnCompletion")}</span>
                      <Toggle
                        label={t("settings.toggleNotify")}
                        checked={state.notifyOnCompletion}
                        onChange={(enabled) => void api.setNotifyOnCompletion(enabled)}
                      />
                    </div>
                    <div className="settingsRow">
                      <span className="settingsRow-label">
                        {t("settings.alertSound")}
                        <span className="settingsRow-meta">{t("settings.alertSoundDetail")}</span>
                      </span>
                      <Toggle
                        label={t("settings.toggleAlertSound")}
                        checked={state.alertSound}
                        onChange={(enabled) => void api.setAlertSound(enabled)}
                      />
                    </div>
                    <div className="settingsRow">
                      <span className="settingsRow-label">
                        {t("settings.keepAwake")}
                        <span className="settingsRow-meta">{t("settings.keepAwakeDetail")}</span>
                      </span>
                      <Toggle
                        label={t("settings.toggleKeepAwake")}
                        checked={state.keepAwake}
                        onChange={(enabled) => void api.setKeepAwake(enabled)}
                      />
                    </div>
                    <div className="settingsRow">
                      <span className="settingsRow-label">
                        {t("settings.offlineFallback")}
                        <span className="settingsRow-meta">
                          {t("settings.offlineFallbackDetail")}
                        </span>
                      </span>
                      <Toggle
                        label={t("settings.offlineFallback")}
                        checked={state.offlineFallback}
                        onChange={(enabled) => void api.setOfflineFallback(enabled)}
                      />
                    </div>
                    {!import.meta.env.PROD ? (
                      <div className="settingsRow" title={t("settings.debugHint")}>
                        <span className="settingsRow-label">{t("settings.debugMode")}</span>
                        <Toggle
                          label={t("settings.toggleDebug")}
                          checked={state.debug}
                          onChange={(on) => void api.setDebugMode(on)}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.server")}</h2>
                  <div className="settingsSurface">
                    <ServerSettings
                      remote={state.remote}
                      remoteSaved={state.remoteSaved}
                      platform={state.platform}
                    />
                    {state.serve ? <ServeSettings serve={state.serve} /> : null}
                  </div>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("updates.title")}</h2>
                  <div className="settingsSurface">
                    <SoftwareUpdates installing={installing} onInstall={onInstallUpdate} />
                  </div>
                </div>

                <div className="settingsGroup">
                  <h2 className="settings-section">{t("settings.feedback")}</h2>
                  <div className="settingsSurface">
                    <div className="settingsRow">
                      <span className="settingsRow-label">
                        {t("settings.feedbackPrompt")}
                        {/* After a click it names the address, for anyone whose email is not
                            the app that opened, or when none did. */}
                        <span className="settingsRow-meta" role={feedback ? "status" : undefined}>
                          {feedback
                            ? t(
                                feedback.opened
                                  ? "settings.feedbackOpened"
                                  : "settings.feedbackNoMail",
                                { address: feedback.address },
                              )
                            : t("settings.feedbackDetail")}
                        </span>
                      </span>
                      <Button size="sm" onClick={async () => setFeedback(await api.sendFeedback())}>
                        {t("settings.sendFeedback")}
                      </Button>
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </main>
      </div>
    </div>
  )
}

/**
 * One hosted provider as a settings row: its name and connection state, with an Add or Replace
 * key button that opens a single inline key field beneath the row. The main process verifies the
 * key against the provider's catalog and never sends it back; a saved key closes the editor.
 */
function HostedProviderRow({
  provider,
  configured,
  teamId,
  open,
  onToggle,
}: {
  provider: HostedProvider
  configured: boolean
  /** The Prime Intellect team billed for inference (null: personal wallet); its row edits it. */
  teamId: string | null
  open: boolean
  onToggle: () => void
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const [apiKey, setApiKey] = useState("")
  const [team, setTeam] = useState(teamId ?? "")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // A key typed but not saved leaves with the editor.
  useEffect(() => {
    if (!open) setApiKey("")
  }, [open])
  const name = HOSTED_PROVIDER_INFO[provider].name
  const billsTeam = provider === "primeintellect"
  const teamChanged = billsTeam && team.trim() !== (teamId ?? "")
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void submit()
  }
  const submit = async () => {
    setError(undefined)
    setPending(true)
    try {
      if (teamChanged) await api.setPrimeTeamId(team)
      if (apiKey.trim()) {
        const result = await api.setHostedApiKey(provider, apiKey)
        if (!result.ok) return setError(result.reason)
      }
      setApiKey("")
      onToggle()
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="settingsProvider">
      <div className="settingsRow">
        <span className="settingsProvider-name">
          <ProviderMark provider={provider} className="settingsProvider-mark" />
          <span className="settingsRow-label">
            {name}
            <span className="settingsRow-meta settingsRow-detail">
              <span className={configured ? "settingsProvider-connected" : undefined}>
                {configured ? t("settings.providerConnected") : t("settings.providerNotConnected")}
              </span>
              <span aria-hidden>·</span>
              <RetentionBadge retention={HOSTED_PROVIDER_INFO[provider].dataRetention} />
            </span>
          </span>
        </span>
        <Button size="sm" aria-expanded={open} onClick={onToggle}>
          {open ? t("common.cancel") : configured ? t("settings.replaceKey") : t("settings.addKey")}
        </Button>
      </div>
      {open ? (
        <div className="settingsProvider-editor">
          <TextField
            type="password"
            className="settingsProvider-key"
            icon={KeyRound}
            aria-label={t("settings.hostedKey", { provider: name })}
            placeholder={t("settings.hostedKey", { provider: name })}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            onKeyDown={onKeyDown}
            autoFocus
            spellCheck={false}
            autoComplete="off"
          />
          <Button size="sm" onClick={() => void api.openHostedKeyPage(provider)}>
            {t("settings.getKey")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            busy={pending}
            disabled={!(apiKey.trim() || teamChanged)}
            onClick={() => void submit()}
          >
            {t("common.save")}
          </Button>
          {billsTeam ? (
            <>
              <TextField
                className="settingsProvider-key"
                aria-label={t("settings.primeTeamId")}
                placeholder={t("settings.primeTeamId")}
                value={team}
                onChange={(event) => setTeam(event.target.value)}
                onKeyDown={onKeyDown}
                spellCheck={false}
                autoComplete="off"
              />
              <p className="settingsForm-note settingsProvider-message">
                {t("settings.primeTeamIdNote")}
              </p>
            </>
          ) : null}
          {error ? (
            <div className="settings-message settings-error settingsProvider-message">{error}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * One local model server as a settings row, matching HostedProviderRow: its mark, name, and
 * connection state, with Connect or Edit opening an inline editor beneath the row. Connect checks
 * the edited server, Disconnect removes it, and either closes the editor on success.
 */
function LocalServerRow({
  server,
  name,
  pairEndpoints,
  servers,
  open,
  onToggle,
}: {
  server: LocalServerTab
  name: string
  pairEndpoints: DesktopSnapshot["pairEndpoints"]
  servers: DesktopSnapshot["servers"]
  open: boolean
  onToggle: () => void
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const saved = isServerProvider(server) ? servers[server] : undefined
  const savedAddress = isServerProvider(server) ? saved?.baseURL : pairEndpoints[server]
  const defaultAddress = isServerProvider(server)
    ? SERVER_INFO[server].defaultEndpoint
    : PAIR_DEFAULT_ENDPOINTS[server]
  const connected = Boolean(savedAddress)
  const [address, setAddress] = useState(savedAddress ?? defaultAddress)
  const [apiKey, setApiKey] = useState("")
  const [model, setModel] = useState(saved?.model ?? "")
  const [contextLength, setContextLength] = useState(saved?.contextLength?.toString() ?? "")
  const [pending, setPending] = useState<"connect" | "disconnect">()
  const [error, setError] = useState<string>()
  // Each open starts from what is saved (or the default); unsaved edits and typed keys leave on close.
  useEffect(() => {
    setError(undefined)
    setApiKey("")
    if (!open) return
    setAddress(savedAddress ?? defaultAddress)
    setModel(saved?.model ?? "")
    setContextLength(saved?.contextLength?.toString() ?? "")
  }, [open, savedAddress, defaultAddress, saved?.model, saved?.contextLength])
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && address.trim()) void save("connect")
  }
  // The other servers go along as saved; this one with its edits, or left out to disconnect it.
  const save = async (action: "connect" | "disconnect") => {
    setError(undefined)
    setPending(action)
    const payload: LocalServerInputs = { ...pairEndpoints, target: server }
    for (const [provider, entry] of Object.entries(servers)) {
      if (!isServerProvider(provider) || !entry) continue
      payload[provider] = {
        baseURL: entry.baseURL,
        model: entry.model ?? "",
        contextLength: entry.contextLength?.toString() ?? "",
      }
    }
    if (action === "disconnect") delete payload[server]
    else if (isServerProvider(server)) {
      payload[server] = {
        baseURL: address,
        ...(apiKey ? { apiKey } : {}),
        ...(server === "custom" ? { model, contextLength } : {}),
      }
    } else payload[server] = address
    try {
      const result = await api.connectLocalServers(payload)
      if (!result.ok) return setError(result.reason)
      setApiKey("")
      onToggle()
    } finally {
      setPending(undefined)
    }
  }
  return (
    <div className="settingsProvider">
      <div className="settingsRow">
        <span className="settingsProvider-name">
          <ProviderMark provider={server} className="settingsProvider-mark" />
          <span className="settingsRow-label">
            {name}
            <span className="settingsRow-meta settingsRow-detail">
              <span className={connected ? "settingsProvider-connected" : undefined}>
                {connected ? t("settings.providerConnected") : t("settings.providerNotConnected")}
              </span>
              {savedAddress ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{savedAddress}</span>
                </>
              ) : null}
            </span>
          </span>
        </span>
        <Button size="sm" aria-expanded={open} onClick={onToggle}>
          {open ? t("common.cancel") : connected ? t("common.edit") : t("common.connect")}
        </Button>
      </div>
      {open ? (
        <div className="settingsProvider-editor">
          <TextField
            className="settingsProvider-key"
            icon={Globe}
            aria-label={t("settings.serverAddress")}
            placeholder={t("settings.serverAddress")}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={onKeyDown}
            autoFocus
            spellCheck={false}
            autoComplete="off"
          />
          <Button
            variant="primary"
            size="sm"
            busy={pending === "connect"}
            disabled={!address.trim() || pending === "disconnect"}
            onClick={() => void save("connect")}
          >
            {t("common.connect")}
          </Button>
          {connected ? (
            <Button
              size="sm"
              busy={pending === "disconnect"}
              disabled={pending === "connect"}
              onClick={() => void save("disconnect")}
            >
              {t("common.disconnect")}
            </Button>
          ) : null}
          {isServerProvider(server) ? (
            <TextField
              id={`settings-${server}-key`}
              type="password"
              className="settingsProvider-field"
              icon={KeyRound}
              aria-label={t("settings.serverKey")}
              placeholder={saved?.hasApiKey ? t("settings.serverKeyHint") : t("settings.serverKey")}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              onKeyDown={onKeyDown}
              autoComplete="off"
            />
          ) : null}
          {server === "custom" ? (
            <>
              <TextField
                className="settingsProvider-field"
                icon={Box}
                aria-label={t("settings.serverModel")}
                placeholder={t("settings.serverModel")}
                value={model}
                onChange={(event) => setModel(event.target.value)}
                onKeyDown={onKeyDown}
                spellCheck={false}
                autoComplete="off"
              />
              <TextField
                className="settingsProvider-field"
                icon={RulerDimensionLine}
                aria-label={t("settings.serverContext")}
                placeholder={t("settings.serverContext")}
                inputMode="numeric"
                value={contextLength}
                onChange={(event) => setContextLength(event.target.value)}
                onKeyDown={onKeyDown}
                autoComplete="off"
              />
            </>
          ) : null}
          {error ? (
            <div className="settings-message settings-error settingsProvider-message">{error}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Every keyed hosted provider's catalog and the local models this machine can run, one provider
 * at a time, with a visibility switch per model under its vendor. A search narrows the catalog,
 * the models it matches can be shown or hidden together, and a long one pages. The catalogs load
 * when the tab opens and again when a key is added or removed, a download ends, or a model is
 * removed; the switches follow the status stream, so a toggle lands when the main process has
 * persisted it. A model added from Hugging Face downloads, updates, and is removed, after a
 * confirmation, from here.
 */
function ModelVisibilitySettings({
  configured,
  hiddenModels,
  downloads,
}: {
  configured: Record<HostedProvider, boolean>
  hiddenModels: string[]
  downloads: Record<string, ModelPickerStatus>
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  // The catalogs for the keys they were loaded under: a key added or removed shows the loader
  // until they reload, and a finished download reloads them in place.
  const [loaded, setLoaded] = useState<{ keyed: string; catalogs: ModelCatalogs }>()
  const [scores, setScores] = useState<ModelScores>()
  const [failed, setFailed] = useState(false)
  const [chosen, setChosen] = useState<CatalogProvider>()
  const [query, setQuery] = useState("")
  // The model whose card stands in for the list.
  const [detailId, setDetailId] = useState<string>()
  // An update or removal under way; the row asking whether to remove its model.
  const [acting, setActing] = useState(false)
  const [confirming, setConfirming] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  // Downloaded models from Hugging Face whose repository has changed their files.
  const [updates, setUpdates] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const providers: CatalogProvider[] = [
    ...HOSTED_PROVIDERS.filter((provider) => configured[provider]),
    "local",
  ]
  const keyed = providers.join(" ")
  const catalogs = loaded?.keyed === keyed ? loaded.catalogs : undefined
  // A provider whose key was removed falls back to the first one listed.
  const provider = chosen && providers.includes(chosen) ? chosen : providers[0]
  const label = (entry: CatalogProvider) =>
    entry === "local" ? t("models.local") : HOSTED_PROVIDER_INFO[entry].name
  const models: ModelPickerChoice[] =
    provider === "local"
      ? (catalogs?.local ?? [])
      : (catalogs?.[provider] ?? []).map((model) => ({
          kind: "model" as const,
          ...model,
          available: true,
          active: false,
        }))
  const detail = models.find(
    (model): model is LocalPickerChoice | HostedPickerChoice =>
      model.id === detailId && hasModelCard(model),
  )
  const matches = filterModelPickerItems(models, query)
  const groups = groupByVendor(matches)
  const rows = groups.flatMap(({ vendor, rows: group }) => group.map((item) => ({ vendor, item })))
  const { shown, pager } = usePage(rows, MODELS_PAGE)
  useEffect(() => {
    let cancelled = false
    void api.listModelCatalogs().then(
      (result) => {
        if (cancelled) return
        setLoaded({ keyed, catalogs: result })
        setFailed(false)
      },
      () => {
        if (!cancelled) setFailed(true)
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, keyed, revision])
  // Optional, and OpenRouter's: without them, the rows and cards go without scores.
  useEffect(() => {
    if (!configured.openrouter) return
    let cancelled = false
    void api.listModelScores().then(
      (result) => {
        if (!cancelled) setScores(result)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [api, configured.openrouter])
  useDownloadEnded(downloads, () => setRevision((count) => count + 1))
  // Asked of Hugging Face when the local models open and again after each download.
  const local = provider === "local"
  useEffect(() => {
    if (!local) return
    let cancelled = false
    void api.checkLocalModelUpdates().then(
      (ids) => {
        if (!cancelled) setUpdates(ids)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [api, local, revision])
  const hidden = (id: string) => hiddenModels.includes(modelKey(provider, id))
  const allShown = matches.every((model) => !hidden(model.id))
  // A removal, its files with it, reloads the list without the model; an update shows as its
  // download.
  const act = async (run: () => Promise<SessionOpResult | ModelSelectResult>, reload: boolean) => {
    setActing(true)
    const result = await run()
    setActing(false)
    setConfirming(undefined)
    setActionError(result.ok ? undefined : result.reason)
    if (result.ok && reload) setRevision((count) => count + 1)
  }
  return (
    <div className="settingsGroup">
      <div className="settingsSurface">
        <div className="settingsModels-providers" role="tablist">
          {providers.map((entry) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={entry === provider}
              onClick={() => {
                setChosen(entry)
                setQuery("")
                setDetailId(undefined)
                setConfirming(undefined)
                setActionError(undefined)
                pager.onPage(0)
              }}
            >
              {label(entry)}
            </button>
          ))}
        </div>
        <section role="tabpanel" aria-label={label(provider)}>
          {detail ? (
            <ModelCardDialog
              item={detail}
              score={scoreOf(scores, detail)}
              onClose={() => setDetailId(undefined)}
            />
          ) : null}
          {models.length > 0 ? (
            <div className="settingsModels-tools">
              <TextField
                icon={Search}
                aria-label={t("models.searchPlaceholder")}
                placeholder={t("models.searchPlaceholder")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  pager.onPage(0)
                }}
                spellCheck={false}
                autoComplete="off"
              />
              <Pager {...pager} />
              {matches.length > 0 ? (
                <Button
                  size="sm"
                  onClick={() =>
                    void api.setModelsHidden(
                      provider,
                      matches.map((model) => model.id),
                      allShown,
                    )
                  }
                >
                  {t(allShown ? "settings.hideAll" : "settings.showAll")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {/* A reload that fails keeps the list it would have refreshed. */}
          {catalogs === undefined ? (
            failed ? (
              <div className="settingsRow settings-message settings-error">
                {t("settings.hostedModelsFailed")}
              </div>
            ) : (
              <CubeLoader label={t("common.loadingModels")} />
            )
          ) : shown.length ? (
            shown.map(({ vendor, item: model }, index) => {
              const download = downloads[model.id]
              const error = download?.kind === "error" ? " settings-error" : ""
              const added = "added" in model && model.added
              const name = model.displayName
              return (
                <Fragment key={model.id}>
                  {(vendor || groups.length > 1) && vendor !== shown[index - 1]?.vendor ? (
                    <div className="settingsRow settingsModels-vendor">
                      {vendor ? <VendorMark vendor={vendor} label={vendor.name} /> : null}
                      {vendor?.name ?? t("models.otherVendor")}
                    </div>
                  ) : null}
                  <div className="settingsRow">
                    <span className="settingsRow-label">
                      <span>
                        {model.displayName}
                        {added ? (
                          <span className="settingsSkill-tag">{t("settings.huggingFace")}</span>
                        ) : null}
                      </span>
                      <span className={`settingsRow-meta settingsRow-detail${error}`}>
                        {confirming === model.id
                          ? t("models.deleteNameConfirm", { name })
                          : (download?.label ?? (
                              <ModelDetail
                                item={model}
                                intelligence={scoreOf(scores, model)?.intelligence}
                              />
                            ))}
                      </span>
                    </span>
                    {/* Removing asks first, as the model picker does. */}
                    <span className="settingsModels-actions">
                      {confirming === model.id ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setConfirming(undefined)}
                          >
                            {t("palette.keep")}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            busy={acting}
                            onClick={() => void act(() => api.deleteLocalModel(model.id), true)}
                          >
                            {t("palette.delete")}
                          </Button>
                        </>
                      ) : (
                        <>
                          {hasModelCard(model) ? (
                            <IconButton
                              icon={Info}
                              label={t("models.cardAbout", { name })}
                              size={22}
                              onClick={() => setDetailId(model.id)}
                            />
                          ) : null}
                          {download?.kind === "progress" ? (
                            <ProgressStop
                              percent={download.percent}
                              label={t("settings.hubCancel", { name })}
                              onClick={() => void api.cancelModelDownload(model.id)}
                            />
                          ) : added ? (
                            <>
                              {updates.includes(model.id) ? (
                                <IconButton
                                  icon={Download}
                                  label={t("settings.hubUpdateName", { name })}
                                  size={22}
                                  disabled={acting}
                                  onClick={() => void act(() => api.addLocalModel(model.id), false)}
                                />
                              ) : null}
                              <IconButton
                                icon={Trash2}
                                label={t("settings.hubRemove", { name })}
                                size={22}
                                disabled={acting}
                                onClick={() => setConfirming(model.id)}
                              />
                            </>
                          ) : null}
                        </>
                      )}
                    </span>
                    <Toggle
                      label={t("settings.showModel", { name })}
                      checked={!hidden(model.id)}
                      onChange={(visible) =>
                        void api.setModelsHidden(provider, [model.id], !visible)
                      }
                    />
                  </div>
                </Fragment>
              )
            })
          ) : (
            <div className="settingsRow settings-message">
              {t(models.length ? "models.noMatches" : "settings.noHostedModels")}
            </div>
          )}
          {actionError ? (
            <div className="settingsRow settings-message settings-error">{actionError}</div>
          ) : null}
        </section>
      </div>
      <p className="settingsForm-note settingsGroup-note">{t("settings.hostedModelsNote")}</p>
    </div>
  )
}

const getLlamaCpp = (api: DesktopApi) => api.getLlamaCpp()

/** The llama.cpp build local models run on: the tested one, or a newer one the user moved to. */
function LlamaCppSettings() {
  const { api } = useDesktop()
  const { t } = useI18n()
  const llama = useSettingsList(getLlamaCpp)
  const [busy, setBusy] = useState<"latest" | "tested">()
  const status = llama.value
  const newer =
    status?.latest && Number(status.latest.slice(1)) > Number(status.build.slice(1))
      ? status.latest
      : undefined
  const setBuild = async (build: "latest" | "tested") => {
    setBusy(build)
    await llama.change(() => api.setLlamaCppBuild(build))
    setBusy(undefined)
  }
  return (
    <div className="settingsGroup">
      <h2 className="settings-section">llama.cpp</h2>
      <div className="settingsSurface">
        <div className="settingsRow">
          {/* The build tag stays out of sight, on hover, for whoever reports an issue upstream. */}
          <span className="settingsRow-label" title={status?.build}>
            {!status ? (
              t("updates.checking")
            ) : !status.latest ? (
              // GitHub did not answer, so whether a newer build is out goes unsaid.
              t(status.build === status.tested ? "settings.llamaTested" : "settings.llamaNewer")
            ) : (
              <>
                {t(newer ? "settings.llamaAvailable" : "settings.llamaCurrent")}
                <span className="settingsRow-meta">
                  {t(
                    status.build === status.tested ? "settings.llamaTested" : "settings.llamaNewer",
                  )}
                </span>
              </>
            )}
          </span>
          <span className="settingsSkills-actions">
            {status && status.build !== status.tested ? (
              <Button
                size="sm"
                busy={busy === "tested"}
                disabled={llama.pending}
                onClick={() => void setBuild("tested")}
              >
                {t("settings.llamaUseTested")}
              </Button>
            ) : null}
            {newer ? (
              <Button
                variant="primary"
                size="sm"
                busy={busy === "latest"}
                disabled={llama.pending}
                onClick={() => void setBuild("latest")}
              >
                {t("settings.llamaUpdate")}
              </Button>
            ) : null}
          </span>
        </div>
        <div className="settingsRow">
          <span className="settingsRow-label">
            {t("settings.llamaAutoUpdate")}
            <span className="settingsRow-meta">{t("settings.llamaAutoUpdateDetail")}</span>
          </span>
          <Toggle
            label={t("settings.llamaAutoUpdate")}
            checked={status?.autoUpdate ?? false}
            disabled={!status || llama.pending}
            onChange={(enabled) => void llama.change(() => api.setLlamaCppAutoUpdate(enabled))}
          />
        </div>
        {llama.error ? (
          <div className="settingsRow settings-message settings-error">{llama.error}</div>
        ) : null}
      </div>
      <p className="settingsForm-note settingsGroup-note">{t("settings.llamaNote")}</p>
    </div>
  )
}

/** A repository's model, without its publisher or the GGUF suffix. */
const hubName = (id: string) => id.slice(id.indexOf("/") + 1).replace(/[-_.]GGUF$/i, "")
const hubOwner = (id: string) => id.slice(0, id.indexOf("/"))

/**
 * A repository's size, window, and modality, as the model picker details a model; a row also
 * names its publisher and downloads, which a tile shows apart or not at all, and says so when
 * the model would not run here entirely in memory. A fit goes unsaid.
 */
function HubFacts({ repo, row }: { repo: HubRepoView; row?: boolean }) {
  const { locale, t } = useI18n()
  const parts: [string, ReactNode][] = row ? [["owner", hubOwner(repo.id)]] : []
  // As model names write it: 35B, 1.5B, 350M.
  const { parameters } = repo
  if (parameters)
    parts.push([
      "size",
      parameters >= 1e9
        ? `${Number((parameters / 1e9).toFixed(1))}B`
        : `${Math.round(parameters / 1e6)}M`,
    ])
  if (repo.contextLength) parts.push(["context", formatContextWindow(repo.contextLength)])
  const modality = repo.supportsImageInput ? "vision" : "text"
  parts.push([
    "modality",
    <span className="modelPicker-modality">
      <Icon icon={repo.supportsImageInput ? Eye : TextIcon} size={11} />
      {t(`models.${modality}`)}
    </span>,
  ])
  if (row) {
    const count = new Intl.NumberFormat(locale, { notation: "compact" }).format(repo.downloads)
    parts.push(["downloads", t("settings.hubDownloads", { downloads: count })])
  }
  if (repo.fit === "offload") parts.push(["fit", t("models.partlyOnCpu")])
  if (repo.fit === "large") parts.push(["fit", t("settings.hubLarge")])
  return parts.map(([key, part], index) => (
    <Fragment key={key}>
      {index > 0 ? <span aria-hidden>·</span> : null}
      {part}
    </Fragment>
  ))
}

/** Calls `ended` when a download stops: finished, cancelled, or failed. */
function useDownloadEnded(downloads: Record<string, ModelPickerStatus>, ended: () => void) {
  const running = Object.keys(downloads).filter((id) => downloads[id]?.kind === "progress")
  const key = running.join("\n")
  const previous = useRef<string[]>(running)
  const latest = useRef(ended)
  latest.current = ended
  useEffect(() => {
    const now = key ? key.split("\n") : []
    if (previous.current.some((id) => !now.includes(id))) latest.current()
    previous.current = now
  }, [key])
}

/**
 * GGUF models on Hugging Face. With nothing searched: what would run here and use tools, and what
 * is trending, each roughly sized; else a search's or a publisher's repositories. A repository
 * opens to its quantizations, each sized exactly for this computer before it downloads, with its
 * progress on its row and in Library.
 */
function ModelDiscovery({ downloads }: { downloads: Record<string, ModelPickerStatus> }) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const [query, setQuery] = useState("")
  const [author, setAuthor] = useState<string>()
  const [discovery, setDiscovery] = useState<HubDiscovery>()
  const [repos, setRepos] = useState<HubRepoView[]>()
  const [repo, setRepo] = useState<string>()
  const [model, setModel] = useState<HubModelView>()
  // Each request's failure is its own, so one cannot stand in for another's answer.
  const [discoveryError, setDiscoveryError] = useState<string>()
  const [searchError, setSearchError] = useState<string>()
  const [repoError, setRepoError] = useState<string>()
  const [adding, setAdding] = useState<string>()
  const [addError, setAddError] = useState<string>()
  const text = query.trim()
  const listed = text || author ? repos : discovery?.trending
  const { shown, pager } = usePage(listed ?? [], MODELS_PAGE)
  useEffect(() => {
    let cancelled = false
    void api.discoverHuggingFace().then(
      (found) => {
        if (!cancelled) setDiscovery(found)
      },
      (error: Error) => {
        if (!cancelled) setDiscoveryError(error.message)
      },
    )
    return () => {
      cancelled = true
    }
  }, [api])
  useEffect(() => {
    setRepos(undefined)
    setSearchError(undefined)
    if (!text && !author) return
    let cancelled = false
    // Typing settles before Hugging Face is asked.
    const timer = setTimeout(() => {
      void api.searchHuggingFace({ query: text || undefined, author }).then(
        (found) => {
          if (!cancelled) setRepos(found)
        },
        (error: Error) => {
          if (!cancelled) setSearchError(error.message)
        },
      )
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [api, text, author])
  useEffect(() => {
    setModel(undefined)
    setAddError(undefined)
    setRepoError(undefined)
    if (!repo) return
    let cancelled = false
    void api.getHuggingFaceModel(repo).then(
      (found) => {
        if (!cancelled) setModel(found)
      },
      (error: Error) => {
        if (!cancelled) setRepoError(error.message)
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, repo])
  // A finished download marks its row; a cancelled one clears it.
  useDownloadEnded(downloads, () => {
    if (!repo) return
    void api.getHuggingFaceModel(repo).then(
      (found) => setModel((shown) => (shown?.repo === found.repo ? found : shown)),
      () => {},
    )
  })
  const add = async (quant: HubQuant) => {
    setAdding(quant.id)
    setAddError(undefined)
    const result = await api.addLocalModel(quant.id)
    setAdding(undefined)
    if (!result.ok) setAddError(result.reason)
  }
  const error = (message: string) => (
    <div className="settingsRow settings-message settings-error">{message}</div>
  )
  const note = <p className="settingsForm-note settingsGroup-note">{t("settings.hubNote")}</p>

  if (repo)
    return (
      <div className="settingsGroup">
        <div className="settingsSurface">
          <div className="settingsRow settingsHub-head">
            <IconButton
              icon={ChevronLeft}
              label={t("settings.hubBack")}
              size={22}
              onClick={() => setRepo(undefined)}
            />
            <span className="settingsRow-label">
              {model?.displayName ?? hubName(repo)}
              <span className="settingsRow-meta">
                {[
                  repo,
                  model &&
                    t("settings.hubContext", {
                      context: formatContextWindow(model.contextLength),
                    }),
                  model?.supportsImageInput && t("models.vision"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </div>
          {repoError ? (
            error(repoError)
          ) : !model ? (
            <CubeLoader label={t("settings.hubReading")} />
          ) : (
            model.quants.map((quant) => {
              const download = downloads[quant.id]
              const misfit = !quant.fits || download?.kind === "error"
              return (
                <div className="settingsRow" key={quant.id}>
                  <span className="settingsRow-label">
                    <span>
                      {quant.quant}
                      {quant.recommended ? (
                        <span className="accentBadge">{t("settings.hubRecommended")}</span>
                      ) : null}
                    </span>
                    <span className={`settingsRow-meta${misfit ? " settings-error" : ""}`}>
                      {download?.label ?? (
                        <>
                          {t("settings.hubDownload", { size: formatMemory(quant.sizeBytes) })}
                          {" · "}
                          {!quant.fits
                            ? t("settings.hubNeeds", { memory: formatMemory(quant.memoryBytes) })
                            : t(quant.cpuOffload ? "settings.hubFitsOffload" : "settings.hubFits", {
                                context: formatContextWindow(quant.contextLength),
                                memory: formatMemory(quant.memoryBytes),
                              })}
                        </>
                      )}
                    </span>
                  </span>
                  {download?.kind === "progress" ? (
                    <ProgressStop
                      percent={download.percent}
                      label={t("settings.hubCancel", { name: quant.quant })}
                      onClick={() => void api.cancelModelDownload(quant.id)}
                    />
                  ) : (
                    <Button
                      size="sm"
                      variant={quant.recommended && !quant.downloaded ? "primary" : undefined}
                      busy={adding === quant.id}
                      disabled={
                        !quant.fits || (quant.downloaded && !quant.update) || adding !== undefined
                      }
                      onClick={() => void add(quant)}
                    >
                      {t(
                        quant.update
                          ? "settings.hubUpdate"
                          : quant.downloaded
                            ? "settings.hubDownloaded"
                            : "settings.hubGet",
                      )}
                    </Button>
                  )}
                </div>
              )
            })
          )}
          {model?.templateTakesTools === false ? error(t("settings.hubNoTools")) : null}
          {addError ? error(addError) : null}
        </div>
        {note}
      </div>
    )

  if (!discovery)
    return discoveryError ? (
      <div className="settingsGroup">
        <div className="settingsSurface">{error(discoveryError)}</div>
      </div>
    ) : (
      <CubeLoader label={t("settings.hubDiscovering")} />
    )
  return (
    <>
      {discovery.recommended.length ? (
        <div className="settingsGroup">
          <h2 className="settings-section">{t("settings.hubForThisComputer")}</h2>
          <div className="settingsHub-grid">
            {discovery.recommended.map((found) => {
              const name = hubName(found.id)
              return (
                <button
                  type="button"
                  key={found.id}
                  className="settingsSurface settingsHub-tile"
                  onClick={() => setRepo(found.id)}
                >
                  <VendorMark vendor={modelVendor({ displayName: name })} label={name} />
                  <span className="settingsHub-tileName">{name}</span>
                  <span className="settingsRow-meta">{hubOwner(found.id)}</span>
                  <span className="settingsRow-meta settingsRow-detail">
                    <HubFacts repo={found} />
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
      <div className="settingsGroup">
        <div className="settingsSurface">
          <div className="settingsModels-providers" role="tablist">
            {[undefined, ...discovery.publishers].map((name) => (
              <button
                key={name ?? ""}
                type="button"
                role="tab"
                aria-selected={author === name}
                onClick={() => {
                  setAuthor(name)
                  pager.onPage(0)
                }}
              >
                {name ?? t("settings.hubTrending")}
              </button>
            ))}
          </div>
          <section role="tabpanel" aria-label={author ?? t("settings.hubTrending")}>
            <div className="settingsModels-tools">
              <TextField
                icon={Search}
                aria-label={t("settings.hubSearch")}
                placeholder={t("settings.hubSearch")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  pager.onPage(0)
                }}
                spellCheck={false}
                autoComplete="off"
              />
              <Pager {...pager} />
            </div>
            {searchError ? (
              error(searchError)
            ) : !listed ? (
              <CubeLoader label={t("settings.hubSearching")} />
            ) : shown.length ? (
              shown.map((found) => {
                const name = hubName(found.id)
                const large = found.fit === "large" ? " settingsHub-repo-large" : ""
                return (
                  <button
                    key={found.id}
                    type="button"
                    className={`settingsRow settingsRow-expand settingsHub-repo${large}`}
                    onClick={() => setRepo(found.id)}
                  >
                    <VendorMark vendor={modelVendor({ displayName: name })} label={name} />
                    <span className="settingsRow-label">
                      {name}
                      <span className="settingsRow-meta settingsRow-detail">
                        <HubFacts repo={found} row />
                      </span>
                    </span>
                    <Icon icon={ChevronRight} size={12} />
                  </button>
                )
              })
            ) : (
              <div className="settingsRow settings-message">{t("settings.hubNoResults")}</div>
            )}
          </section>
        </div>
        {note}
      </div>
    </>
  )
}

/**
 * The hosted models you can use, compared: a Pareto chart of score against cost and a table ranked
 * by score. Scores come from OpenRouter's benchmarks and reach every provider's models by name; a
 * model several providers serve counts once, at its lowest listed price. A dot or a row opens the
 * model's card.
 */
function ModelComparison({ openrouter }: { openrouter: boolean }) {
  const { api } = useDesktop()
  const { t, locale } = useI18n()
  const [catalogs, setCatalogs] = useState<ModelCatalogs>()
  // Null when the scores could not load.
  const [scores, setScores] = useState<ModelScores | null>()
  const [axis, setAxis] = useState<"intelligence" | "gpqa">("intelligence")
  const [detailKey, setDetailKey] = useState<string>()
  useEffect(() => {
    if (!openrouter) return
    let cancelled = false
    void Promise.all([api.listModelCatalogs(), api.listModelScores()]).then(
      ([nextCatalogs, nextScores]) => {
        if (cancelled) return
        setCatalogs(nextCatalogs)
        setScores(nextScores)
      },
      () => {
        if (!cancelled) setScores(null)
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, openrouter])
  // Each scored model once, at its lowest listed price, blended three input tokens to one output
  // as Artificial Analysis blends it. OpenRouter's free variants are rate-limited and set none.
  const byModel = new Map<
    string,
    { model: HostedModel; score: ModelScores[string]; price?: number }
  >()
  for (const provider of HOSTED_PROVIDERS) {
    for (const model of catalogs?.[provider] ?? []) {
      const key = scoreKey(model.id)
      const score = scores?.[key]
      if (!score) continue
      const price =
        model.price && !model.id.endsWith(":free")
          ? (3 * model.price.input + model.price.output) / 4
          : undefined
      const kept = byModel.get(key)
      if (!kept || (price !== undefined && (kept.price === undefined || price < kept.price)))
        byModel.set(key, { model, score, price })
    }
  }
  const measure = (score: ModelScores[string]) =>
    axis === "gpqa" ? (score.gpqa ? score.gpqa.accuracy * 100 : undefined) : score.intelligence
  // GPQA's cost is what a question cost on OpenRouter, where it was measured.
  const points = [...byModel].flatMap(([key, { model, score, price }]) => {
    const value = measure(score)
    const cost = axis === "gpqa" ? score.gpqa?.costPerTask : price
    return value === undefined || cost === undefined ? [] : [{ key, model, score: value, cost }]
  })
  // Cheapest first, a model is on the front when it scores above every cheaper one.
  const front = new Set<string>()
  let best = Number.NEGATIVE_INFINITY
  for (const point of [...points].sort((a, b) => a.cost - b.cost || b.score - a.score)) {
    if (point.score <= best) continue
    front.add(point.key)
    best = point.score
  }
  const ranked = [...byModel].sort(
    ([, a], [, b]) => (measure(b.score) ?? -1) - (measure(a.score) ?? -1),
  )
  const { shown, pager } = usePage(ranked, MODELS_PAGE)
  const total = new Set(
    HOSTED_PROVIDERS.flatMap((provider) => (catalogs?.[provider] ?? []).map((m) => scoreKey(m.id))),
  ).size
  if (!openrouter) return <p className="settingsForm-note">{t("settings.compareNoKey")}</p>
  if (scores === null)
    return <div className="settings-message settings-error">{t("settings.paretoFailed")}</div>
  if (!catalogs || !scores) return <CubeLoader label={t("common.loadingModels")} />
  const detail = detailKey ? byModel.get(detailKey) : undefined
  // In each area, the model you can use that scores highest there.
  const bestFor = (Object.keys(SCORE_AREAS) as ScoreArea[]).flatMap((area) => {
    const top = [...byModel]
      .filter(([, entry]) => entry.score.areas?.[area] !== undefined)
      .sort(([, a], [, b]) => (b.score.areas?.[area] ?? 0) - (a.score.areas?.[area] ?? 0))[0]
    return top ? [{ area, key: top[0], model: top[1].model }] : []
  })
  // The score a bar fills to: the best on the page's ranking.
  const top = Math.max(...ranked.map(([, entry]) => measure(entry.score) ?? 0), 1)
  return (
    <div className="settingsGroup settingsCompare">
      {detail && detailKey ? (
        <ModelCardDialog
          item={{ kind: "model", ...detail.model, available: true, active: false }}
          score={{ ...detail.score, front: front.has(detailKey) }}
          onClose={() => setDetailKey(undefined)}
        />
      ) : null}
      {points.length ? (
        <ParetoChart
          points={points}
          front={front}
          axis={axis}
          onAxis={setAxis}
          onOpen={setDetailKey}
        />
      ) : null}
      {bestFor.length ? (
        <section className="settingsBest" aria-label={t("settings.bestFor")}>
          <h3 className="settingsCompare-heading">{t("settings.bestFor")}</h3>
          <div className="settingsBest-list">
            {bestFor.map(({ area, key, model }) => (
              <button
                type="button"
                key={area}
                className="settingsBest-row"
                onClick={() => setDetailKey(key)}
              >
                <span className="settingsBest-area">{t(`settings.area.${area}`)}</span>
                <span className="settingsBest-model">
                  <VendorMark vendor={modelVendor(model)} label={model.displayName} />
                  {model.displayName}
                </span>
              </button>
            ))}
          </div>
          <p className="settingsForm-note">{t("settings.bestForNote")}</p>
        </section>
      ) : null}
      <section className="settingsBoard" aria-label={t("settings.compareModel")}>
        <div className="settingsBoard-head">
          <h3 className="settingsCompare-heading">
            {t(axis === "gpqa" ? "models.factGpqaTerm" : "models.factIntelligenceTerm")}
          </h3>
          <Pager {...pager} />
        </div>
        <div className="settingsCompare-row settingsCompare-colhead">
          <span>#</span>
          <span>{t("settings.compareModel")}</span>
          <span>{t(axis === "gpqa" ? "models.factGpqaTerm" : "models.factIntelligenceTerm")}</span>
          <span>{t(axis === "gpqa" ? "models.factIntelligenceTerm" : "models.factGpqaTerm")}</span>
          <span>{t("models.factPriceTerm")}</span>
        </div>
        {shown.map(([key, { model, score, price }], index) => {
          const value = measure(score)
          const other = axis === "gpqa" ? score.intelligence : score.gpqa
          return (
            <button
              type="button"
              key={key}
              className={`settingsCompare-row vendor-${modelVendor(model)?.id ?? "other"}`}
              onClick={() => setDetailKey(key)}
            >
              <span className="settingsCompare-rank">{pager.page * MODELS_PAGE + index + 1}</span>
              <span className="settingsCompare-model">
                <VendorMark vendor={modelVendor(model)} label={model.displayName} />
                <span className="settingsRow-label">
                  <span className="settingsCompare-name">
                    {model.displayName}
                    {front.has(key) ? (
                      <span className="accentBadge" data-tip={t("settings.paretoNote")}>
                        {t("models.paretoFront")}
                      </span>
                    ) : null}
                  </span>
                  <span className="settingsRow-meta">
                    {HOSTED_PROVIDER_INFO[model.provider].name}
                  </span>
                </span>
              </span>
              <span className="settingsCompare-score">
                <span
                  className="settingsCompare-bar"
                  style={{ "--fill": `${((value ?? 0) / top) * 100}%` } as CSSProperties}
                />
                <strong>
                  {value === undefined ? "–" : axis === "gpqa" ? `${Math.round(value)}%` : value}
                </strong>
              </span>
              <span>
                {other === undefined
                  ? "–"
                  : typeof other === "number"
                    ? other
                    : `${Math.round(other.accuracy * 100)}%`}
              </span>
              <span>{price === undefined ? "–" : formatUsd(price, locale)}</span>
            </button>
          )
        })}
        <p className="settingsForm-note">
          {t("settings.compareCoverage", { scored: byModel.size, total })}
        </p>
      </section>
    </div>
  )
}

/**
 * Scored models on one chart: score up, cost along a log scale, a dot per model. The line joins
 * the Pareto front, where nothing scores higher for less, and names its models. The pointer picks
 * the nearest dot, whose figures show in a tip as in the Usage charts, and a click opens its card;
 * the table under the chart reaches the same cards from the keyboard. A toggle picks the score.
 */
function ParetoChart({
  points,
  front,
  axis,
  onAxis,
  onOpen,
}: {
  points: { key: string; model: HostedModel; score: number; cost: number }[]
  front: Set<string>
  axis: "intelligence" | "gpqa"
  onAxis: (axis: "intelligence" | "gpqa") => void
  onOpen: (key: string) => void
}) {
  const { t, locale } = useI18n()
  const [hovered, setHovered] = useState<string>()
  const [width, height, left, right, top, bottom] = [720, 340, 36, 14, 18, 40]
  // A free model sits at the left edge, since a log scale has no zero.
  const costs = points.map((point) => point.cost).filter((cost) => cost > 0)
  const [low, high] = [Math.min(...costs) / 1.6, Math.max(...costs) * 1.6]
  const x = (cost: number) =>
    left + (Math.log10(Math.max(cost, low) / low) / Math.log10(high / low)) * (width - left - right)
  const scores = points.map((point) => point.score)
  const [floor, ceiling] = [
    Math.floor(Math.min(...scores) / 10) * 10,
    Math.ceil(Math.max(...scores) / 10) * 10,
  ]
  const y = (score: number) =>
    top + (1 - (score - floor) / (ceiling - floor || 10)) * (height - top - bottom)
  const step = ceiling - floor > 50 ? 20 : 10
  const scoreTicks = Array.from(
    { length: (ceiling - floor) / step + 1 },
    (_, i) => floor + i * step,
  )
  const costTicks = Array.from(
    { length: Math.floor(Math.log10(high)) - Math.ceil(Math.log10(low)) + 1 },
    (_, i) => 10 ** (Math.ceil(Math.log10(low)) + i),
  )
  // A tick is a power of ten, shown bare: $0.1, $1, $10.
  const tickLabel = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumSignificantDigits: 1,
  })
  const figure = (score: number) => (axis === "gpqa" ? `${Math.round(score)}%` : String(score))
  const line = points.filter((point) => front.has(point.key)).sort((a, b) => a.cost - b.cost)
  // Each name on the front takes the first spot beside its dot, above or below and to either
  // side, that stays inside the chart, off the front's dots and the line between them, and clear
  // of the names placed before it. A name with no such spot is left out; its dot keeps its tip.
  // Each front dot and sixteen spots along the line on from it; the last dot's stay on it.
  const obstacles = line.flatMap((dot, index) => {
    const next = line[index + 1] ?? dot
    return Array.from({ length: 16 }, (_, step) => ({
      x: x(dot.cost) + ((x(next.cost) - x(dot.cost)) * step) / 16,
      y: y(dot.score) + ((y(next.score) - y(dot.score)) * step) / 16,
    }))
  })
  const placed: { left: number; top: number; width: number }[] = []
  const labels = line.flatMap(({ key, model, score, cost }) => {
    // The name at ten units a letter's height, after its vendor's mark and a gap; generous, as
    // digits and capitals run wider than the average letter.
    const span = model.displayName.length * 6.2 + 16
    for (const [dx, dy] of [
      [8, -8],
      [8, 16],
      [-8, -8],
      [-8, 16],
    ]) {
      const box = {
        left: dx > 0 ? x(cost) + dx : x(cost) + dx - span,
        top: y(score) + dy - 10,
        width: span,
      }
      const fits =
        box.left >= left &&
        box.left + span <= width - right &&
        box.top >= 0 &&
        obstacles.every(
          (spot) =>
            spot.x < box.left - 4 ||
            spot.x > box.left + span + 4 ||
            spot.y < box.top - 4 ||
            spot.y > box.top + 14,
        )
      const clear = placed.every(
        (other) =>
          Math.abs(box.top - other.top) >= 13 ||
          box.left >= other.left + other.width + 4 ||
          other.left >= box.left + span + 4,
      )
      if (!fits || !clear) continue
      placed.push(box)
      return [{ key, model, box }]
    }
    return []
  })
  const pick = points.find((point) => point.key === hovered)
  return (
    <figure className="settingsPareto">
      <div className="settingsPareto-head">
        <span className="settingsPareto-title">{t("settings.paretoTitle")}</span>
        <TabStrip
          tabs={[
            ["intelligence", t("settings.paretoIntelligence")],
            ["gpqa", t("settings.paretoGpqa")],
          ]}
          selected={axis}
          onSelect={onAxis}
        />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the table below opens the same cards from the keyboard */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the table below opens the same cards from the keyboard */}
      <div
        className={`settingsPareto-canvas${pick ? " picking" : ""}`}
        onPointerMove={(event) => {
          // The nearest dot within reach of the pointer, in the chart's own units.
          const box = event.currentTarget.getBoundingClientRect()
          const at = {
            x: ((event.clientX - box.left) / box.width) * width,
            y: ((event.clientY - box.top) / box.height) * height,
          }
          let near: { key?: string; distance: number } = { distance: 16 }
          for (const point of points) {
            const distance = Math.hypot(x(point.cost) - at.x, y(point.score) - at.y)
            if (distance < near.distance) near = { key: point.key, distance }
          }
          setHovered(near.key)
        }}
        onPointerLeave={() => setHovered(undefined)}
        onClick={() => {
          if (hovered) onOpen(hovered)
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {scoreTicks.map((tick) => (
            <g key={`s${tick}`}>
              <line
                className="settingsPareto-grid"
                x1={left}
                x2={width - right}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text
                className="settingsPareto-tick"
                x={left - 8}
                y={y(tick)}
                textAnchor="end"
                dominantBaseline="middle"
              >
                {axis === "gpqa" ? `${tick}%` : tick}
              </text>
            </g>
          ))}
          {costTicks.map((tick) => (
            <text
              key={`c${tick}`}
              className="settingsPareto-tick"
              x={x(tick)}
              y={height - bottom + 16}
              textAnchor="middle"
            >
              {tickLabel.format(tick)}
            </text>
          ))}
          <text
            className="settingsPareto-axis"
            x={(left + width - right) / 2}
            y={height - 6}
            textAnchor="middle"
          >
            {t(axis === "gpqa" ? "settings.paretoCostAxis" : "settings.paretoPriceAxis")}
          </text>
          <polyline
            className="settingsPareto-front"
            points={line.map((point) => `${x(point.cost)},${y(point.score)}`).join(" ")}
          />
          {pick ? (
            <>
              <line
                className="settingsUsage-crosshair"
                x1={x(pick.cost)}
                x2={x(pick.cost)}
                y1={top}
                y2={height - bottom}
              />
              <line
                className="settingsUsage-crosshair"
                x1={left}
                x2={width - right}
                y1={y(pick.score)}
                y2={y(pick.score)}
              />
            </>
          ) : null}
          {/* Each dot in its vendor's color; the front's dots full and ringed. */}
          {points.map(({ key, model, score, cost }) => (
            <circle
              key={key}
              className={[
                "settingsPareto-dot",
                `vendor-${modelVendor(model)?.id ?? "other"}`,
                front.has(key) ? "front" : "",
                key === hovered ? "picked" : "",
              ].join(" ")}
              cx={x(cost)}
              cy={y(score)}
              r={key === hovered ? 6 : front.has(key) ? 4.5 : 3.5}
            />
          ))}
          {/* A front model's name with its vendor's mark, drawn as HTML inside the chart. */}
          {labels.map(({ key, model, box }) => (
            <foreignObject key={`l${key}`} x={box.left} y={box.top} width={box.width} height={14}>
              <span className="settingsPareto-label">
                <VendorMark vendor={modelVendor(model)} label={model.displayName} />
                {model.displayName}
              </span>
            </foreignObject>
          ))}
        </svg>
        {pick ? (
          <div
            className="settingsUsage-tip settingsPareto-tip"
            data-side={x(pick.cost) > width / 2 ? "left" : "right"}
            style={
              {
                "--usage-at": `${(x(pick.cost) / width) * 100}%`,
                top: `${(y(pick.score) / height) * 100}%`,
              } as CSSProperties
            }
          >
            <strong>{pick.model.displayName}</strong>
            <span className="settingsUsage-tipRow">
              <span className="settingsUsage-dim">
                {t(axis === "gpqa" ? "models.factGpqaTerm" : "models.factIntelligenceTerm")}
              </span>
              <strong>{figure(pick.score)}</strong>
            </span>
            <span className="settingsUsage-tipRow">
              <span className="settingsUsage-dim">
                {t(axis === "gpqa" ? "settings.paretoCostAxis" : "models.factPriceTerm")}
              </span>
              <strong>{formatUsd(pick.cost, locale)}</strong>
            </span>
            <span className="settingsUsage-dim">
              {HOSTED_PROVIDER_INFO[pick.model.provider].name}
              {front.has(pick.key) ? ` · ${t("models.paretoFront")}` : ""}
            </span>
          </div>
        ) : null}
      </div>
      <figcaption className="settingsForm-note">
        {t(axis === "gpqa" ? "settings.paretoGpqaSource" : "settings.paretoIntelligenceSource")}{" "}
        {t("settings.paretoNote")}
      </figcaption>
    </figure>
  )
}

/**
 * Where the runtime runs: this machine, or an `otis serve` daemon. The row names the current one;
 * its inline editor pairs with a daemon, like a provider row takes a key. Either change restarts
 * the app.
 */
function ServerSettings({
  remote,
  remoteSaved,
  platform,
}: {
  remote: string | null
  remoteSaved: string | null
  platform: NodeJS.Platform
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState(remoteSaved ?? "")
  const [token, setToken] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // The saved token applies while the address is the one it was saved for.
  const tokenSaved = remoteSaved !== null && url.trim() === remoteSaved
  const ready = Boolean(url.trim() && (token.trim() || tokenSaved)) && !pending
  const connect = async () => {
    if (!ready) return
    setPending(true)
    setError(undefined)
    const result = await api.connectRemote(url, token)
    if (!result.ok) {
      setError(result.reason)
      setPending(false)
    }
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void connect()
    if (event.key === "Escape") setOpen(false)
  }
  return (
    <div className="settingsProvider">
      <div className="settingsRow">
        <span className="settingsRow-label">
          {t("settings.serverRunsOn")}
          <span className={`settingsRow-meta${remote ? " settingsProvider-connected" : ""}`}>
            {remote ?? t("settings.serverThisMachine")}
          </span>
        </span>
        {remote ? (
          <Button size="sm" onClick={() => void api.disconnectRemote()}>
            {t("settings.serverUseThisMachine")}
          </Button>
        ) : (
          <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("common.cancel") : t("settings.serverConnect")}
          </Button>
        )}
      </div>
      {open && !remote ? (
        <div className="settingsProvider-editor">
          <TextField
            className="settingsProvider-key"
            icon={Globe}
            aria-label={t("settings.remoteUrl")}
            placeholder={t("settings.remoteUrlPlaceholder")}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={onKeyDown}
            autoFocus
            spellCheck={false}
            autoComplete="off"
          />
          <TextField
            type="password"
            className="settingsProvider-key"
            icon={KeyRound}
            aria-label={t("settings.remoteToken")}
            placeholder={t(tokenSaved ? "settings.remoteTokenHint" : "settings.remoteToken")}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
          />
          <Button
            variant="primary"
            size="sm"
            busy={pending}
            disabled={!ready}
            onClick={() => void connect()}
          >
            {t("common.connect")}
          </Button>
          {error ? (
            <div className="settings-message settings-error settingsProvider-message">{error}</div>
          ) : null}
          <p className="settingsForm-note settingsProvider-message">{t("settings.remoteNote")}</p>
          <CommandLine
            label={t("settings.serverInstall")}
            command={INSTALL_COMMANDS[platform === "win32" ? "windows" : "posix"]}
          />
          <CommandLine
            label={t("settings.serverStart")}
            command="otis serve --host <this machine's private address>"
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * Serving this machine to the app on other devices: one switch, the network it listens on, and
 * what to pair those devices with. A daemon-backed window has none of this; the daemon serves.
 */
function ServeSettings({ serve }: { serve: ServeStatus }) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const apply = async (enabled: boolean, host: string) => {
    setPending(true)
    setError(undefined)
    const result = await api.setServe(enabled, host)
    if (!result.ok) setError(result.reason)
    setPending(false)
  }
  const problem = error ?? serve.error
  return (
    <div className="settingsProvider">
      <div className="settingsRow">
        <span className="settingsRow-label">
          {t("settings.remoteAccess")}
          <span
            className={`settingsRow-meta${serve.listening ? " settingsProvider-connected" : ""}`}
          >
            {!serve.listening
              ? t("settings.remoteAccessDetail")
              : serve.host === "0.0.0.0"
                ? t("settings.serveListeningAll", { port: serve.listening.port })
                : t("settings.serveListeningAt", { url: serve.listening.urls[0]?.url ?? "" })}
          </span>
        </span>
        <Toggle
          label={t("settings.remoteAccess")}
          checked={serve.enabled}
          disabled={pending}
          onChange={(enabled) => void apply(enabled, serve.host)}
        />
      </div>
      {serve.enabled || problem ? (
        <div className="settingsServe">
          <div className="settingsRow settingsServe-row">
            <label className="settingsRow-label" htmlFor="settings-serve-host">
              {t("settings.serveListenOn")}
            </label>
            <select
              id="settings-serve-host"
              className="settingsSelect"
              value={serve.host}
              disabled={pending}
              onChange={(event) => void apply(true, event.target.value)}
            >
              {serve.networks.map((network) => (
                <option key={network.address} value={network.address}>
                  {network.via} · {network.address}
                </option>
              ))}
              {serve.host === "0.0.0.0" ||
              serve.networks.some((network) => network.address === serve.host) ? null : (
                <option value={serve.host}>{serve.host}</option>
              )}
              <option value="0.0.0.0">{t("settings.serveAllNetworks")}</option>
            </select>
          </div>
          {problem ? (
            <div className="settings-message settings-error settingsProvider-message">
              {problem}
            </div>
          ) : null}
          {serve.listening?.urls.map(({ url, via }) => (
            <CommandLine
              key={url}
              label={via ? t("settings.serveAddressOn", { via }) : t("settings.remoteUrl")}
              command={url}
            />
          ))}
          {serve.listening ? (
            <CommandLine label={t("settings.serveToken")} command={serve.listening.token} secret />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function SoftwareUpdates({
  installing,
  onInstall,
}: {
  installing: boolean
  onInstall: () => void
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const state = useDesktopState("update", "version", "cli")
  const [requesting, setRequesting] = useState(false)
  const [requestFailed, setRequestFailed] = useState(false)
  // "You're up to date." is a check result, not a resting status: it only appears after a manual
  // check.
  const [hasChecked, setHasChecked] = useState(false)
  if (!state) return null

  const { update } = state
  const downloading = update.status === "downloading"
  const ready = update.status === "ready"
  const unavailable = update.status === "unavailable"
  const checking =
    update.status === "checking" ||
    (requesting && !downloading && !ready && update.status !== "error")
  const failed = requestFailed || update.status === "error"

  const news =
    checking || downloading || ready || installing
      ? undefined
      : requestFailed
        ? t("updates.checkFailed")
        : update.status === "error"
          ? update.message
          : unavailable
            ? t("updates.unavailableBuild")
            : hasChecked && update.status === "current"
              ? t("updates.upToDate")
              : undefined
  // The otis command follows the app on its own; only its failure is news, after the app's own.
  const { cli } = state
  const message = news ?? (cli?.status === "failed" ? cli.message : undefined)

  return (
    <div className="settingsRow settingsUpdate">
      <span className="settingsRow-label">
        Otis <span className="settingsRow-meta">{state.version}</span>
      </span>
      {message ? (
        <span
          className={`settingsUpdate-status${failed || (!news && cli?.status === "failed") ? " settings-error" : ""}`}
          role="status"
        >
          {message}
        </span>
      ) : null}
      <Button
        size="sm"
        busy={installing || checking || downloading}
        disabled={unavailable}
        onClick={
          ready
            ? onInstall
            : async () => {
                setRequesting(true)
                setRequestFailed(false)
                setHasChecked(true)
                try {
                  await api.checkForUpdates()
                } catch {
                  setRequestFailed(true)
                } finally {
                  setRequesting(false)
                }
              }
        }
        aria-live="polite"
        title={
          ready
            ? t("updates.versionReady", { version: update.version })
            : downloading
              ? t("updates.downloadingVersion", { version: update.version })
              : undefined
        }
      >
        {installing
          ? t("shell.restarting")
          : checking
            ? t("updates.checking")
            : downloading
              ? `${t("updates.downloading")}${update.percent === undefined ? "" : ` ${update.percent}%`}`
              : ready
                ? t("updates.restartInstall")
                : t("updates.check")}
      </Button>
    </div>
  )
}

/** A command to run elsewhere, with a copy button; the text is not translated. */
/**
 * A field like the ones above it, holding a command or address to copy rather than a value to
 * type. A secret shows as dots until revealed; the copy button copies it either way.
 */
function CommandLine({
  label,
  command,
  secret = false,
}: {
  label: string
  command: string
  secret?: boolean
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [shown, setShown] = useState(!secret)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <div className="settingsCommand">
      <span className="settingsCommand-label">{label}</span>
      <div className="field settingsCommand-field">
        <code className="settingsCommand-text">{shown ? command : "•".repeat(32)}</code>
        {secret ? (
          <IconButton
            icon={shown ? EyeOff : Eye}
            label={t(shown ? "settings.hideToken" : "settings.showToken")}
            size={22}
            onClick={() => setShown(!shown)}
          />
        ) : null}
        <IconButton
          icon={copied ? Check : Copy}
          label={copied ? t("markdown.copied") : t("common.copy")}
          size={22}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(command)
              setCopied(true)
              clearTimeout(timer.current)
              timer.current = setTimeout(() => setCopied(false), 1600)
            } catch {
              // Clipboard can be unavailable; the button stays as it was.
            }
          }}
        />
      </div>
    </div>
  )
}

/**
 * Local usage: an overview card with the all-time total beside the token mix, the headline counts
 * and each model's share, then a card per chart over the last 7 or 30 days: tokens, messages,
 * tools and skills. Colors come from the theme, so every theme draws it in its own palette.
 */
function UsageStats({ stats }: { stats: LocalStats | undefined }) {
  const { locale, t } = useI18n()
  const [activeDate, setActiveDate] = useState<string>()
  const [allModels, setAllModels] = useState(false)
  const [range, setRange] = useState<"7" | "30">("30")

  if (!stats) {
    return (
      <section className="settingsSurface" aria-busy="true">
        <CubeLoader label={t("settings.usageLoading")} />
      </section>
    )
  }

  const days = stats.recentActivity.slice(-Number(range))
  const maxDailyTokens = Math.max(1, ...days.map((day) => day.tokens))
  const number = new Intl.NumberFormat(locale)
  const activeIndex = days.findIndex((day) => day.date === activeDate)
  const countedTokens = stats.promptTokens + stats.completionTokens
  const share = (tokens: number) => (countedTokens === 0 ? 0 : tokens / countedTokens)
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 })
  const breakdown = usageBreakdown(stats, t, locale)
  // Each bar is relative to the leader.
  const models = Object.entries(stats.modelUsage)
    .map(([name, usage]) => ({
      name,
      ...usage,
      vendor: modelVendor({ id: usage.model, displayName: name }),
      total: usage.promptTokens + usage.completionTokens,
    }))
    .sort((a, b) => b.total - a.total)
  const sessionTime =
    stats.avgSessionSeconds >= 3_600
      ? `${(stats.avgSessionSeconds / 3_600).toFixed(1)}h`
      : stats.avgSessionSeconds >= 60
        ? `${Math.round(stats.avgSessionSeconds / 60)}m`
        : `${Math.round(stats.avgSessionSeconds)}s`
  const metrics = [
    [t("settings.usageSessions"), number.format(stats.sessionCount)],
    [t("settings.usageActiveDays"), number.format(stats.activeDays)],
    [t("settings.usageStreak"), number.format(stats.streak)],
    [t("settings.usageToday"), formatTokenCount(stats.todayTokens)],
  ]
  // Each tool kind's line: its group's, else the last, "other".
  const groupOf = new Map<string, number>(
    TOOL_GROUPS.flatMap(([, kinds], index) => kinds.map((kind) => [kind, index] as const)),
  )
  const toolLabels = [...TOOL_GROUPS.map(([label]) => t(label)), t("settings.usageOther")]
  const charts = [
    {
      title: t("settings.usageMessages"),
      lines: rankedLines(days, (day) => day.messages, t("settings.usageOther")),
    },
    {
      title: t("settings.usageToolActivity"),
      lines: toolLabels.map((label, index) => ({
        label,
        color: index < TOOL_GROUPS.length ? `var(--chart-${index + 1})` : "var(--chart-other)",
        values: days.map((day) =>
          Object.entries(day.tools).reduce(
            (sum, [kind, count]) =>
              sum + ((groupOf.get(kind) ?? TOOL_GROUPS.length) === index ? count : 0),
            0,
          ),
        ),
      })),
    },
    // Skills appear once any was used in the last thirty days, so the range never hides the chart.
    ...(stats.recentActivity.some((day) => Object.keys(day.skills).length)
      ? [
          {
            title: t("settings.usageSkillsUsed"),
            lines: rankedLines(days, (day) => day.skills, t("settings.usageOther")),
          },
        ]
      : []),
  ]

  return (
    <section className="settingsUsage" aria-label={t("settings.usage")}>
      <div className="settingsSurface settingsUsage-overview">
        <div className="settingsUsage-hero">
          <div className="settingsUsage-total">
            <span className="settingsUsage-dim">{t("settings.usageTotal")}</span>
            <strong title={number.format(stats.totalTokens)}>
              {formatTokenCount(stats.totalTokens)}
            </strong>
            <span className="settingsUsage-dim">{t("settings.usagePrivate")}</span>
            <span className="settingsUsage-dim">
              {t("settings.usageAverageTokens", {
                tokens: formatTokenCount(Math.round(stats.avgTokensPerSession)),
              })}
              {" · "}
              {t("settings.usageAverageTime", { duration: sessionTime })}
            </span>
          </div>
          <div className="settingsUsage-mix">
            <div className="settingsUsage-caption">
              <span>{t("settings.usageTokenMix")}</span>
              {breakdown.hitRate ? (
                <span className="settingsUsage-dim">{breakdown.hitRate}</span>
              ) : null}
            </div>
            {/* One segment per legend item, in legend order, each as wide as its share. */}
            <div
              className="settingsUsage-mixTrack"
              data-empty={countedTokens === 0 ? "true" : undefined}
              aria-hidden="true"
            >
              {breakdown.rows
                .filter((row) => row.tokens > 0)
                .map((row) => (
                  <i
                    key={row.id}
                    className={`settingsUsage-mixSegment settingsUsage-mix-${row.id}`}
                    style={{ flexGrow: share(row.tokens) }}
                  />
                ))}
            </div>
            <div className="settingsUsage-legend">
              {breakdown.rows.map((row) => (
                <span key={row.id} className="settingsUsage-mixRow">
                  <i className={`settingsUsage-mixDot settingsUsage-mix-${row.id}`} />
                  <span className="settingsUsage-dim">{row.label}</span>
                  <strong>{formatTokenCount(row.tokens)}</strong>
                  <span className="settingsUsage-dim">{percent.format(share(row.tokens))}</span>
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="settingsUsage-metrics">
          {metrics.map(([label, value]) => (
            <div key={label} className="settingsUsage-metric">
              <strong>{value}</strong>
              <span className="settingsUsage-dim">{label}</span>
            </div>
          ))}
        </div>

        {models.length ? (
          <div className="settingsUsage-band">
            <div className="settingsUsage-caption">
              <span>{t("settings.usageByModel")}</span>
            </div>
            {models
              .slice(0, allModels ? undefined : MODELS_SHOWN)
              .map(
                ({
                  name,
                  hosted,
                  promptTokens,
                  completionTokens,
                  cachedPromptTokens,
                  total,
                  cacheReportedPromptTokens,
                  vendor,
                }) => (
                  <div
                    key={name}
                    className={`settingsUsage-model vendor-${vendor?.id ?? "other"}`}
                    style={
                      { "--usage-share": `${(total / models[0].total) * 100}%` } as CSSProperties
                    }
                  >
                    <VendorMark vendor={vendor} label={name} />
                    <span className="settingsUsage-modelName" title={name}>
                      {name}
                    </span>
                    <span
                      className="settingsUsage-modelWhere"
                      title={t(hosted ? "common.hosted" : "common.local")}
                    >
                      <Icon icon={hosted ? Cloud : Laptop} size={13} />
                    </span>
                    <span className="settingsUsage-dim settingsUsage-modelSplit">
                      {cacheReportedPromptTokens > 0
                        ? t("settings.usageModelSplitCached", {
                            input: formatTokenCount(promptTokens),
                            cached: formatTokenCount(cachedPromptTokens),
                            output: formatTokenCount(completionTokens),
                          })
                        : t("settings.usageModelSplit", {
                            input: formatTokenCount(promptTokens),
                            output: formatTokenCount(completionTokens),
                          })}
                    </span>
                    <strong title={number.format(total)}>{formatTokenCount(total)}</strong>
                    <i className="settingsUsage-modelBar" aria-hidden="true" />
                  </div>
                ),
              )}
            {models.length > MODELS_SHOWN && !allModels ? (
              <Button variant="ghost" size="sm" onClick={() => setAllModels(true)}>
                {t("settings.skillsMore")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="settingsGroup">
        <div className="settingsUsage-heading">
          <h2 className="settings-section">{t("settings.usageRecent", { count: range })}</h2>
          <TabStrip
            tabs={(["7", "30"] as const).map((days) => [
              days,
              t("settings.usageDays", { count: days }),
            ])}
            selected={range}
            onSelect={setRange}
          />
        </div>
        <div className="settingsUsage-charts">
          <div className="settingsSurface settingsUsage-chartCard">
            <div className="settingsUsage-caption">
              <span>{t("settings.usageTokens")}</span>
              <strong className="settingsUsage-count">
                {formatTokenCount(sumOf(days.map((day) => day.tokens)))}
              </strong>
            </div>
            <div className="settingsUsage-chart">
              {activeIndex === -1 ? null : (
                <div
                  className="settingsUsage-tip"
                  data-side={activeIndex >= days.length / 2 ? "left" : "right"}
                  style={
                    {
                      "--usage-at": `${((activeIndex + 0.5) / days.length) * 100}%`,
                    } as CSSProperties
                  }
                >
                  {t("settings.usageDay", {
                    date: formatLongDate(days[activeIndex].date, locale),
                    tokens: number.format(days[activeIndex].tokens),
                  })}
                </div>
              )}
              {days.map((day) => {
                const level = Math.round((day.tokens / maxDailyTokens) * 100)
                const label = t("settings.usageDay", {
                  date: formatLongDate(day.date, locale),
                  tokens: number.format(day.tokens),
                })
                return (
                  <button
                    type="button"
                    key={day.date}
                    className="settingsUsage-barSlot"
                    data-empty={day.tokens === 0 ? "true" : undefined}
                    style={{ "--usage-level": `${level}%` } as CSSProperties}
                    aria-label={label}
                    onPointerEnter={() => setActiveDate(day.date)}
                    onPointerLeave={() => setActiveDate(undefined)}
                    onFocus={() => setActiveDate(day.date)}
                    onBlur={() => setActiveDate(undefined)}
                  >
                    <span className="settingsUsage-bar" />
                  </button>
                )
              })}
            </div>
            <UsageDates days={days} />
          </div>
          {charts.map(({ title, lines }) => (
            <div key={title} className="settingsSurface settingsUsage-chartCard">
              <div className="settingsUsage-caption">
                <span>{title}</span>
                <strong className="settingsUsage-count">
                  {number.format(lines.reduce((sum, line) => sum + sumOf(line.values), 0))}
                </strong>
              </div>
              <UsageLines days={days} lines={lines} />
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

const sumOf = (values: number[]) => values.reduce((sum, value) => sum + value, 0)

/** The first, middle and last of the days shown, under a chart. */
function UsageDates({ days }: { days: LocalUsageDay[] }) {
  const { locale } = useI18n()
  return (
    <div className="settingsUsage-dates settingsUsage-dim" aria-hidden="true">
      {[days[0], days[Math.floor((days.length - 1) / 2)], days.at(-1)].map((day, index) => (
        <span key={index}>{day ? formatShortDate(day.date, locale) : null}</span>
      ))}
    </div>
  )
}

/**
 * Lines over the days shown, one SVG stretched to the card's width: a gridline per tick, the
 * dates below, and a legend with each line's total. Hovering a day draws a crosshair and lists
 * that day's counts.
 */
function UsageLines({ days, lines }: { days: LocalUsageDay[]; lines: UsageLine[] }) {
  const { locale } = useI18n()
  const [hovered, setHovered] = useState<number>()
  const number = new Intl.NumberFormat(locale)
  const peak = Math.max(1, ...lines.flatMap((line) => line.values))
  // Whole-number ticks at 1, 2 or 5 times a power of ten, no more than four of them above zero.
  const magnitude = 10 ** Math.max(0, Math.floor(Math.log10(peak / 4)))
  const step = magnitude * ([1, 2, 5].find((factor) => peak / (factor * magnitude) <= 4) ?? 10)
  const top = Math.ceil(peak / step) * step
  const ticks = Array.from({ length: top / step + 1 }, (_, index) => index * step)
  const last = days.length - 1
  const day = hovered === undefined ? undefined : days[hovered]
  return (
    <div className="settingsUsage-lines">
      <div className="settingsUsage-plot">
        <div className="settingsUsage-ticks settingsUsage-dim" aria-hidden="true">
          {ticks.toReversed().map((tick) => (
            <span key={tick}>{number.format(tick)}</span>
          ))}
        </div>
        <div
          className="settingsUsage-canvas"
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            setHovered(Math.round(((event.clientX - box.left) / box.width) * last))
          }}
          onPointerLeave={() => setHovered(undefined)}
        >
          <svg
            viewBox={`0 0 ${last} ${top}`}
            preserveAspectRatio="none"
            overflow="visible"
            aria-hidden="true"
          >
            {ticks.map((tick) => (
              <line
                key={tick}
                className="settingsUsage-grid"
                x1={0}
                x2={last}
                y1={top - tick}
                y2={top - tick}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hovered === undefined ? null : (
              <line
                className="settingsUsage-crosshair"
                x1={hovered}
                x2={hovered}
                y1={0}
                y2={top}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {/* The biggest line is drawn last, on top. */}
            {lines.toReversed().map((line) => (
              <polyline
                key={line.label}
                points={line.values.map((value, x) => `${x},${top - value}`).join(" ")}
                fill="none"
                stroke={line.color}
                strokeWidth={1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {day && hovered !== undefined ? (
            <div
              className="settingsUsage-tip"
              data-side={hovered > last / 2 ? "left" : "right"}
              style={{ "--usage-at": `${(hovered / last) * 100}%` } as CSSProperties}
            >
              <span>{formatLongDate(day.date, locale)}</span>
              {lines.map((line) => (
                <span key={line.label} className="settingsUsage-tipRow">
                  <i className="settingsUsage-mixDot" style={{ background: line.color }} />
                  <span className="settingsUsage-dim">{line.label}</span>
                  <strong>{number.format(line.values[hovered])}</strong>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      <UsageDates days={days} />
      <div className="settingsUsage-legend">
        {lines.map((line) => (
          <span key={line.label} className="settingsUsage-mixRow">
            <i className="settingsUsage-mixDot" style={{ background: line.color }} />
            <span className="settingsUsage-dim">{line.label}</span>
            <strong>{number.format(sumOf(line.values))}</strong>
          </span>
        ))}
      </div>
    </div>
  )
}

/** Month and day, with the year once it is not this one. */
function formatShortDate(date: string, locale: string) {
  const day = localDate(date)
  const year = day.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" as const }
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...year }).format(day)
}

function formatLongDate(date: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", year: "numeric" }).format(
    localDate(date),
  )
}

function localDate(date: string) {
  return new Date(`${date}T12:00:00`)
}

/**
 * The skills the agent can load, reread from disk each time the tab opens, and the Git collections
 * Otis manages: install by URL, fast-forward, remove. Personal and project skills are files the
 * user places; the note says where.
 */
function SkillsSettings() {
  const { api } = useDesktop()
  const { t } = useI18n()
  const [url, setUrl] = useState("")
  const [limit, setLimit] = useState(SKILLS_PAGE)
  const { value: summary, pending, error, change } = useSettingsList(listSkills)
  // Which button's work is under way, so it alone spins while the rest wait.
  const [busy, setBusy] = useState<string>()
  const run = async (key: string, operation: () => Promise<SessionOpResult>) => {
    setBusy(key)
    const ok = await change(operation)
    setBusy(undefined)
    return ok
  }
  const install = async () => {
    const target = url.trim()
    if (target && (await run("install", () => api.installSkills(target)))) setUrl("")
  }
  return (
    <>
      <div className="settingsGroup">
        <h2 className="settings-section">{t("settings.skillsInstalled")}</h2>
        <div className="settingsSurface">
          {summary?.sources.length === 0 ? (
            <div className="settingsRow settings-message">{t("settings.noSkillsInstalled")}</div>
          ) : null}
          {summary?.sources.map((source) => (
            <div className="settingsRow" key={source.id}>
              <span className="settingsRow-label">
                <span>
                  {source.id}
                  {source.plugin?.version ? (
                    <span className="settingsRow-meta"> {source.plugin.version}</span>
                  ) : null}
                </span>
                <span className="settingsRow-meta" title={source.plugin?.description}>
                  {t("settings.skillCollectionSkills", { count: source.skills.length })} ·{" "}
                  {source.url}
                </span>
              </span>
              <span className="settingsSkills-actions">
                <Button
                  size="sm"
                  busy={busy === `update:${source.id}`}
                  disabled={pending}
                  onClick={() => void run(`update:${source.id}`, () => api.updateSkills(source.id))}
                >
                  {t("settings.skillUpdate")}
                </Button>
                <Button
                  size="sm"
                  busy={busy === `remove:${source.id}`}
                  disabled={pending}
                  onClick={() => void run(`remove:${source.id}`, () => api.removeSkills(source.id))}
                >
                  {t("settings.skillRemove")}
                </Button>
              </span>
            </div>
          ))}
          <div className="settingsForm settingsSurface-form">
            <label className="settingsForm-label" htmlFor="settings-skill-url">
              {t("settings.skillUrl")}
            </label>
            <TextField
              id="settings-skill-url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void install()
              }}
              placeholder="https://github.com/…"
              spellCheck={false}
              autoComplete="off"
            />
            <div className="settingsForm-actions">
              <Button
                variant="primary"
                size="sm"
                busy={busy === "install"}
                disabled={pending || !url.trim()}
                onClick={() => void install()}
              >
                {t("settings.skillInstall")}
              </Button>
            </div>
            {error ? <div className="settings-message settings-error">{error}</div> : null}
          </div>
        </div>
      </div>
      <div className="settingsGroup">
        <h2 className="settings-section">{t("settings.skillsAll")}</h2>
        <div className="settingsSurface">
          {summary === undefined ? (
            <div className="settingsRow settings-message">{t("settings.skillsLoading")}</div>
          ) : null}
          {summary?.skills.length === 0 ? (
            <div className="settingsRow settings-message">{t("settings.noSkills")}</div>
          ) : null}
          {summary?.skills.slice(0, limit).map((skill) => (
            <div className="settingsRow" key={skill.name}>
              <span className="settingsRow-label settingsSkill">
                <span>
                  {skill.name}
                  {skill.modelInvocable ? null : (
                    <span
                      className="settingsSkill-tag"
                      title={t("settings.skillManualHint", { name: skill.name })}
                    >
                      {t("settings.skillManual")}
                    </span>
                  )}
                </span>
                <span className="settingsRow-meta settingsRow-truncate" title={skill.description}>
                  {skill.description}
                </span>
              </span>
              <span className="settingsRow-meta settingsSkill-origin">
                {typeof skill.origin === "string"
                  ? t(SKILL_ORIGINS[skill.origin])
                  : skill.origin.collection}
              </span>
              <Toggle
                label={t("settings.showSkill", { name: skill.name })}
                checked={!skill.hidden}
                disabled={pending}
                onChange={(shown) =>
                  void change(() =>
                    api.setSkillHidden(skill.name, !shown).then(() => ({ ok: true as const })),
                  )
                }
              />
            </div>
          ))}
          {summary?.problems.map((problem) => (
            <div className="settingsRow settings-message settings-error" key={problem}>
              {problem}
            </div>
          ))}
          {summary && summary.skills.length > limit ? (
            <div className="settingsRow">
              <span className="settingsRow-meta">
                {t("settings.skillsShown", { shown: limit, total: summary.skills.length })}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setLimit(limit + SKILLS_PAGE)}>
                {t("settings.skillsMore")}
              </Button>
            </div>
          ) : null}
        </div>
        <p className="settingsForm-note settingsGroup-note">{t("settings.skillsNote")}</p>
      </div>
    </>
  )
}

const listMemory = (api: DesktopApi) => api.listMemory()
const listSkills = (api: DesktopApi) => api.listSkills()

/**
 * A settings list read from the API and reread after each change: the change runs alone, its
 * failure shows as the reason, and success rereads the list.
 */
/**
 * Other agents on this machine: whether their instruction files and skills are read in place, and
 * what each holds that can be taken over, with the picked items imported at once. Items already
 * imported stay listed, checked and disabled, so a second visit shows what came from where.
 */
function OtherAgentsSettings() {
  const { api } = useDesktop()
  const { t } = useI18n()
  const enabled = useDesktopSelector((state) => state?.otherAgentsEnabled ?? true)
  const { value: agents, pending, error, change } = useSettingsList(listOtherAgents)
  // What is picked per agent: fact texts, plus "instructions" for the file. Unset means
  // everything not yet imported.
  const [picks, setPicks] = useState<Partial<Record<OtherAgentId, Set<string>>>>({})
  const picked = (agent: OtherAgentImport) =>
    picks[agent.id] ??
    new Set([
      ...(agent.instructions && !agent.instructions.imported ? ["instructions"] : []),
      ...agent.facts.filter((fact) => !fact.imported).map((fact) => fact.text),
    ])
  const importPicked = async (agent: OtherAgentImport) => {
    const chosen = picked(agent)
    const facts = agent.facts.filter((fact) => chosen.has(fact.text)).map((fact) => fact.text)
    if (
      await change(() =>
        api.importOtherAgent(agent.id, { instructions: chosen.has("instructions"), facts }),
      )
    )
      setPicks((current) => ({ ...current, [agent.id]: undefined }))
  }
  // Each agent's rows are paged like the skills list.
  const [limits, setLimits] = useState<Partial<Record<OtherAgentId, number>>>({})
  return (
    <>
      <div className="settingsGroup">
        <h2 className="settings-section">{t("settings.otherAgents")}</h2>
        <div className="settingsSurface">
          <div className="settingsRow">
            <span className="settingsRow-label">{t("settings.otherAgentsRead")}</span>
            <Toggle
              label={t("settings.otherAgentsRead")}
              checked={enabled}
              onChange={(next) => void api.setOtherAgentsEnabled(next)}
            />
          </div>
        </div>
        <p className="settingsForm-note settingsGroup-note">{t("settings.otherAgentsReadNote")}</p>
      </div>
      <div className="settingsGroup">
        <h2 className="settings-section">{t("settings.otherAgentsImport")}</h2>
        {agents?.length === 0 ? (
          <div className="settingsSurface">
            <div className="settingsRow settings-message">{t("settings.otherAgentsNone")}</div>
          </div>
        ) : null}
        {agents?.map((agent) => {
          const chosen = picked(agent)
          const limit = limits[agent.id] ?? AGENT_PAGE
          const rows = [
            ...(agent.instructions
              ? [
                  {
                    key: "instructions",
                    text: t("settings.otherAgentsInstructions", { path: agent.instructions.path }),
                    meta: agent.instructions.text,
                    imported: agent.instructions.imported,
                  },
                ]
              : []),
            ...agent.facts.map((fact) => ({
              key: fact.text,
              text: fact.text,
              meta: `${t(fact.scope === "global" ? "settings.memoryGlobal" : "settings.memoryWorkspace")} · ${fact.topic}`,
              imported: fact.imported,
            })),
          ]
          return (
            <div className="settingsSurface" key={agent.id}>
              <div className="settingsRow">
                <span className="settingsRow-label">{agent.name}</span>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={pending || chosen.size === 0}
                  onClick={() => void importPicked(agent)}
                >
                  {t("settings.otherAgentsImportAction")}
                </Button>
              </div>
              {rows.slice(0, limit).map((row) => (
                <label className="settingsRow settingsRow-pick" key={row.key}>
                  <input
                    type="checkbox"
                    checked={row.imported || chosen.has(row.key)}
                    disabled={row.imported || pending}
                    onChange={() => {
                      const next = new Set(chosen)
                      if (!next.delete(row.key)) next.add(row.key)
                      setPicks((current) => ({ ...current, [agent.id]: next }))
                    }}
                  />
                  <span className="settingsRow-label">
                    <span className="settingsRow-truncate" title={row.text}>
                      {row.text}
                    </span>
                    <span className="settingsRow-meta settingsRow-truncate" title={row.meta}>
                      {row.imported ? t("settings.otherAgentsImported") : row.meta}
                    </span>
                  </span>
                </label>
              ))}
              {rows.length > limit ? (
                <div className="settingsRow">
                  <span className="settingsRow-meta">
                    {t("settings.otherAgentsShown", { shown: limit, total: rows.length })}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setLimits((current) => ({ ...current, [agent.id]: limit + AGENT_PAGE }))
                    }
                  >
                    {t("settings.skillsMore")}
                  </Button>
                </div>
              ) : null}
            </div>
          )
        })}
        {error ? <div className="settings-message settings-error">{error}</div> : null}
        <p className="settingsForm-note settingsGroup-note">
          {t("settings.otherAgentsImportNote")}
        </p>
      </div>
    </>
  )
}

const listOtherAgents = (api: DesktopApi) => api.listOtherAgents()

function useSettingsList<T>(list: (api: DesktopApi) => Promise<T>) {
  const { api } = useDesktop()
  const [value, setValue] = useState<T>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    void list(api).then(setValue)
  }, [api, list])
  const change = async (operation: () => Promise<SessionOpResult>) => {
    setPending(true)
    setError(undefined)
    const result = await operation()
    setPending(false)
    if (result.ok) setValue(await list(api))
    else setError(result.reason)
    return result.ok
  }
  return { value, pending, error, change }
}

/** What Otis remembers, in file order; added for this workspace, forgotten one by one. */
function MemorySettings() {
  const { api } = useDesktop()
  const { locale, t } = useI18n()
  const [fact, setFact] = useState("")
  const [limit, setLimit] = useState(MEMORY_PAGE)
  const { value: entries, pending, error, change } = useSettingsList(listMemory)
  const rememberFact = async () => {
    const text = fact.trim()
    if (text && (await change(() => api.rememberFact("workspace", text)))) setFact("")
  }
  return (
    <div className="settingsGroup">
      <h2 className="settings-section">{t("settings.memory")}</h2>
      <div className="settingsSurface">
        {entries?.length === 0 ? (
          <div className="settingsRow settings-message">{t("settings.memoryEmpty")}</div>
        ) : null}
        {entries?.slice(0, limit).map((entry) => (
          <div className="settingsRow" key={`${entry.scope}:${entry.topic}:${entry.text}`}>
            <span className="settingsRow-label">
              <span className="settingsRow-truncate" title={entry.text}>
                {entry.text}
              </span>
              <span className="settingsRow-meta">
                {t(entry.scope === "global" ? "settings.memoryGlobal" : "settings.memoryWorkspace")}
                {` · ${entry.topic}`}
                {entry.date ? ` · ${formatShortDate(entry.date, locale)}` : ""}
              </span>
            </span>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => void change(() => api.forgetFact(entry.scope, entry.text))}
            >
              {t("settings.memoryForget")}
            </Button>
          </div>
        ))}
        {entries && entries.length > limit ? (
          <div className="settingsRow">
            <span className="settingsRow-meta">
              {t("settings.memoryShown", { shown: limit, total: entries.length })}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setLimit(limit + MEMORY_PAGE)}>
              {t("settings.skillsMore")}
            </Button>
          </div>
        ) : null}
        <div className="settingsForm settingsSurface-form">
          <label className="settingsForm-label" htmlFor="settings-memory-fact">
            {t("settings.memoryFact")}
          </label>
          <TextField
            id="settings-memory-fact"
            value={fact}
            onChange={(event) => setFact(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void rememberFact()
            }}
            spellCheck={false}
            autoComplete="off"
          />
          <div className="settingsForm-actions">
            <Button
              variant="primary"
              size="sm"
              disabled={pending || !fact.trim()}
              onClick={rememberFact}
            >
              {t("settings.memoryRemember")}
            </Button>
          </div>
          {error ? <div className="settings-message settings-error">{error}</div> : null}
        </div>
      </div>
      <p className="settingsForm-note settingsGroup-note">{t("settings.memoryNote")}</p>
    </div>
  )
}
