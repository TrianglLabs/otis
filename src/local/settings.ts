import { randomUUID } from "node:crypto"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { describeError, isRecord, positiveInteger } from "../inference/errors.js"
import type { LlamaCppRelease } from "../inference/llama-binary.js"
import {
  ADDED_MODEL_PREFIX,
  isLocalModelId,
  type LocalGgufFile,
  type LocalModelSpec,
} from "../inference/local-catalog.js"
import {
  type LocalThinkingLevel,
  type LocalThinkingPreferences,
  localThinkingCapability,
  validateLocalThinkingSelection,
} from "../inference/local-thinking.js"
import { normalizePairEndpoints, type PairEndpoints } from "../inference/pair.js"
import { modelKey } from "../inference/picker-filter.js"
import { normalizeServerSettings } from "../inference/servers.js"
import {
  type CatalogModel,
  HOSTED_PROVIDER_INFO,
  HOSTED_PROVIDERS,
  type HostedApiKeys,
  type HostedModel,
  type HostedProvider,
  isModelProvider,
  isServerProvider,
  type ModelProvider,
  type PairEngine,
  SERVER_PROVIDERS,
  type ServerProvider,
  type ServerSettings,
} from "../inference/types.js"
import {
  type PermissionConfig,
  type PermissionMode,
  parsePermissionConfig,
} from "../permissions/policy.js"
import { localConfigDirectory } from "./paths.js"
import { type AchievementId, isAchievementId } from "./stats.js"

export const WORKSPACE_PANEL_TABS = [
  "subagents",
  "canvas",
  "documents",
  "changes",
  "terminal",
] as const
export type WorkspacePanelTab = (typeof WORKSPACE_PANEL_TABS)[number]
export type WorkspacePanelWidths = Partial<Record<WorkspacePanelTab, number>>

export type LocalSettings = Partial<Record<ServerProvider, ServerSettings>> & {
  fireworksApiKey?: string
  togetherApiKey?: string
  basetenApiKey?: string
  primeintellectApiKey?: string
  riverApiKey?: string
  openrouterApiKey?: string
  /** The Prime Intellect team whose wallet pays for requests; omitted bills the personal one. */
  primeintellectTeamId?: string
  pairEndpoints?: PairEndpoints
  pairEngine?: PairEngine
  model?: string
  modelDisplayName?: string
  modelContextLength?: number
  modelSupportsImageInput?: boolean
  modelProvider?: ModelProvider
  theme?: ThemeName
  textSize?: TextSize
  /** The desktop app icon; omitted shows DEFAULT_APP_ICON. */
  appIcon?: AppIcon
  language?: UiLanguage
  lastWorkspace?: string
  thinkingVisible?: boolean
  /**
   * When false, other agents' instruction files and skills are not read in place. Omitted means
   * read.
   */
  otherAgents?: boolean
  /** A system notification when a session finishes while Otis is not the frontmost app. */
  notifyOnCompletion?: boolean
  /** Holds off idle system sleep while a session or routine works; displays still sleep. */
  keepAwake?: boolean
  /** A short sound when a session finishes or waits for approval while Otis is not in focus. */
  alertSound?: boolean
  /**
   * When false, a session on a hosted model stays on it while the provider is unreachable instead
   * of moving to a model on this machine until the network returns. Omitted means on.
   */
  offlineFallback?: boolean
  /** The last on-device model selected (managed local, oMLX, or custom), as a `modelKey`. */
  lastLocalModel?: string
  /** GGUF models the user added from Hugging Face, each pinned like a curated one. */
  addedModels?: LocalModelSpec[]
  /**
   * The llama.cpp build the user updated to, run instead of the pinned one, and whether Otis
   * moves to the newest build when a local model loads.
   */
  llamaCpp?: { release?: LlamaCppRelease; autoUpdate?: boolean }
  localThinking?: LocalThinkingPreferences
  /**
   * When false, the chat side panel that lists delegated runs stays hidden. Omitted means shown.
   */
  subagentPanelVisible?: boolean
  /** The desktop workspace panel width in CSS pixels per tab; a tab without one follows its default. */
  workspacePanelWidths?: WorkspacePanelWidths
  /** Achievements the user has looked at on the Achievements tab. */
  achievementsSeen?: AchievementId[]
  /**
   * The `otis serve` daemon the desktop app works on instead of its own runtime. Paused, it is
   * remembered for the next pairing while the app runs on this machine.
   */
  remote?: { url: string; token: string; paused?: boolean }
  /**
   * Whether this runtime serves desktop apps on other devices, and the address it listens on:
   * one of this machine's, or 0.0.0.0 for every network.
   */
  serve?: { enabled: boolean; host: string }
  /** Hosted models hidden from the picker, as `modelKey` strings. */
  hiddenModels?: string[]
  /** Picker rows the user favorited, as `pickerItemKey` strings. */
  favoriteModels?: string[]
  /** Skills by name that stay loaded but are not offered to the model. */
  hiddenSkills?: string[]
  permissions?: PermissionConfig
  /** What the user calls each workspace and which ones are pinned, by session store dir name. */
  projects?: Record<string, ProjectSettings>
  /** The sessions kept on the desktop's home screen, each as `sessionPinKey` spells it. */
  pinnedSessions?: string[]
}

export type ProjectSettings = { name?: string; pinned?: boolean }

export const THEME_NAMES = [
  "default",
  "nord",
  "bright",
  "matrix",
  "midnight",
  "graphite",
  "beige",
  "vice",
  "eagan",
  "pearl",
  "ember",
  "titanium",
  "porcelain",
  "arcade",
  "handheld",
] as const
export type ThemeName = (typeof THEME_NAMES)[number]

/**
 * Desktop app icons: Obsidian's pearl plate, the default and the bundled icon; its dark plate;
 * Macro (the cube cropped past the plate); Aqua; a starry Night; and Ember. Each id names its
 * file in resources/app-icons.
 */
export const APP_ICONS = ["obsidian", "obsidian-dark", "macro", "aqua", "night", "ember"] as const
export type AppIcon = (typeof APP_ICONS)[number]
export const DEFAULT_APP_ICON: AppIcon = "obsidian"

/** Chat prose sizes; the UI chrome keeps its own scale. */
export const TEXT_SIZES = ["small", "default", "large", "larger"] as const
export type TextSize = (typeof TEXT_SIZES)[number]

export const UI_LANGUAGES = [
  "system",
  "en",
  "zh-CN",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pl",
  "uk",
  "pt-BR",
] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]

type SettingsFileOptions = {
  file?: string
  env?: Record<string, string | undefined>
}

type SettingsFile = LocalSettings & { version: 1 }

export async function loadLocalSettings(options: SettingsFileOptions = {}): Promise<LocalSettings> {
  const env = options.env ?? process.env
  const saved = (await readSettingsFile(options)) ?? { version: 1 }
  const { version: _version, ...settings } = saved
  const keys: LocalSettings = {}
  for (const provider of HOSTED_PROVIDERS) {
    const field = hostedApiKeyField(provider)
    keys[field] = env[HOSTED_PROVIDER_INFO[provider].keyEnv]?.trim() || saved[field]
  }
  return {
    ...defined({
      ...settings,
      modelProvider: saved.modelProvider ?? inferModelProvider(saved.model),
    }),
    ...keys,
    primeintellectTeamId: env.PRIME_TEAM_ID?.trim() || saved.primeintellectTeamId,
    model: saved.model,
    modelDisplayName: saved.modelDisplayName,
    modelContextLength: saved.modelContextLength,
  }
}

/**
 * Every save helper reads the settings file and rewrites it whole. Chain those read-modify-write
 * pairs so overlapping updates — a model switch landing while a panel preference saves, for
 * example — cannot clobber one another with a stale read.
 */
let settingsWriteChain: Promise<unknown> = Promise.resolve()

function serializeSettingsWrite<T>(
  options: SettingsFileOptions,
  save: (pinned: SettingsFileOptions) => Promise<T>,
): Promise<T> {
  // Resolve the target file before queueing: read-modify-write must not span an env change.
  const pinned: SettingsFileOptions = { ...options, file: settingsFilePath(options) }
  const run = settingsWriteChain.then(() => save(pinned))
  settingsWriteChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function updateSettings(
  options: SettingsFileOptions,
  update: (saved: SettingsFile) => SettingsFile,
) {
  return serializeSettingsWrite(options, async (pinned) => {
    const next = update((await readSettingsFile(pinned)) ?? { version: 1 })
    await writeSettingsFile(next, pinned)
    return next
  })
}

/** Seed a new profile once, using the normal validation and private atomic writer. */
export async function initializeLocalSettings(
  sourceFile: string,
  options: SettingsFileOptions = {},
) {
  await serializeSettingsWrite(options, async (pinned) => {
    if (await readSettingsFile(pinned)) return
    const source = await readSettingsFile({ file: sourceFile })
    if (source) await writeSettingsFile(source, pinned)
  })
}

/** The settings field that holds a hosted provider's key. */
function hostedApiKeyField(provider: HostedProvider) {
  return `${provider}ApiKey` as const
}

/** The saved key of every hosted provider that has one. */
export function hostedApiKeys(settings: LocalSettings): HostedApiKeys {
  const keys: HostedApiKeys = {}
  for (const provider of HOSTED_PROVIDERS) {
    const key = settings[hostedApiKeyField(provider)]
    if (key) keys[provider] = key
  }
  return keys
}

/** Saves a hosted provider's key, with the model it was verified against when setup picks one. */
export async function saveHostedApiKey(
  provider: HostedProvider,
  apiKey: string,
  model?: HostedModel,
  options: SettingsFileOptions = {},
) {
  const key = required(apiKey, `${HOSTED_PROVIDER_INFO[provider].name} API key`)
  await updateSettings(options, (saved) => {
    const next = { ...saved, [hostedApiKeyField(provider)]: key }
    return model ? selectedModelSettings(next, model) : next
  })
}

export async function saveSelectedModel(model: CatalogModel, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => selectedModelSettings(saved, model))
}

export async function saveLocalServers(
  servers: { pairEndpoints: PairEndpoints } & Partial<Record<ServerProvider, ServerSettings>>,
  options: SettingsFileOptions = {},
) {
  const pairEndpoints = persistedPairEndpoints(servers.pairEndpoints)
  await updateSettings(options, (saved) =>
    defined({
      ...saved,
      pairEndpoints: hasPairEndpoints(pairEndpoints) ? pairEndpoints : undefined,
      ...Object.fromEntries(
        SERVER_PROVIDERS.map((provider) => {
          const server = servers[provider]
          return [provider, server && normalizeServerSettings(server)]
        }),
      ),
    }),
  )
}

export async function clearSelectedModel(options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => selectedModelSettings(saved))
}

export async function saveSelectedTheme(theme: ThemeName, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, theme }))
}

export async function saveAppIcon(appIcon: AppIcon, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, appIcon }))
}

export async function saveTextSize(textSize: TextSize, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, textSize }))
}

export async function saveUiLanguage(language: UiLanguage, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, language }))
}

export async function saveLastWorkspace(lastWorkspace: string, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, lastWorkspace }))
}

export async function saveAchievementsSeen(
  achievementsSeen: AchievementId[],
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({ ...saved, achievementsSeen }))
}

export async function saveThinkingVisible(
  thinkingVisible: boolean,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({ ...saved, thinkingVisible }))
}

export async function saveOtherAgents(otherAgents: boolean, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, otherAgents }))
}

export async function saveNotifyOnCompletion(
  notifyOnCompletion: boolean,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({ ...saved, notifyOnCompletion }))
}

export async function saveKeepAwake(keepAwake: boolean, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, keepAwake }))
}

export async function saveAlertSound(alertSound: boolean, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({ ...saved, alertSound }))
}

export async function saveOfflineFallback(
  offlineFallback: boolean,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({ ...saved, offlineFallback }))
}

export async function saveLocalThinking(
  model: string,
  level: string,
  options: SettingsFileOptions = {},
) {
  validateLocalThinkingSelection(model, level)
  const next = await updateSettings(options, (saved) => {
    const localThinking = { ...saved.localThinking }
    if (level === "default") delete localThinking[model]
    else localThinking[model] = level
    return { ...saved, localThinking }
  })
  return next.localThinking ?? {}
}

export async function savePermissionMode(mode: PermissionMode, options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => ({
    ...saved,
    permissions: { ...(saved.permissions ?? { rules: [] }), defaultMode: mode },
  }))
}

export async function saveSubagentPanelVisible(
  subagentPanelVisible: boolean,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({ ...saved, subagentPanelVisible }))
}

/** The widths with one tab's dragged width set, or cleared back to its default by undefined. */
export function withWorkspacePanelWidth(
  widths: WorkspacePanelWidths | undefined,
  tab: WorkspacePanelTab,
  width: number | undefined,
): WorkspacePanelWidths {
  return defined({ ...widths, [tab]: width })
}

export async function saveWorkspacePanelWidth(
  tab: WorkspacePanelTab,
  width: number | undefined,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => ({
    ...saved,
    workspacePanelWidths: withWorkspacePanelWidth(saved.workspacePanelWidths, tab, width),
  }))
}

export async function savePrimeTeamId(
  teamId: string | undefined,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => defined({ ...saved, primeintellectTeamId: teamId }))
}

export async function saveAddedModels(
  addedModels: LocalModelSpec[],
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) =>
    defined({ ...saved, addedModels: addedModels.length ? addedModels : undefined }),
  )
}

/** Changes the llama.cpp build, the auto-update switch, or both, leaving what is not given. */
export async function saveLlamaCpp(
  change: NonNullable<LocalSettings["llamaCpp"]>,
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => {
    const { release, autoUpdate } = { ...saved.llamaCpp, ...change }
    const kept = defined({ release, autoUpdate: autoUpdate || undefined })
    return defined({ ...saved, llamaCpp: Object.keys(kept).length ? kept : undefined })
  })
}

export async function saveRemote(
  remote: LocalSettings["remote"],
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) => defined({ ...saved, remote }))
}

export async function saveServe(serve: LocalSettings["serve"], options: SettingsFileOptions = {}) {
  await updateSettings(options, (saved) => defined({ ...saved, serve }))
}

export type SettingsList = "hiddenModels" | "favoriteModels" | "hiddenSkills"

/** Saves one of the settings' string lists; an empty list clears the field. */
export async function saveSettingsList(
  field: SettingsList,
  values: string[],
  options: SettingsFileOptions = {},
) {
  await updateSettings(options, (saved) =>
    defined({ ...saved, [field]: values.length ? values : undefined }),
  )
}

/** Merges a project's name or pin, dropping an entry with neither; returns what is saved. */
export async function saveProject(
  dirName: string,
  project: ProjectSettings,
  options: SettingsFileOptions = {},
) {
  const saved = await updateSettings(options, (saved) => {
    const projects = { ...saved.projects }
    const next = defined({ ...projects[dirName], ...project })
    if (next.name === undefined && !next.pinned) delete projects[dirName]
    else projects[dirName] = next
    return defined({ ...saved, projects: Object.keys(projects).length ? projects : undefined })
  })
  return saved.projects
}

/** A pinned session's key: its store dir name and its id. */
export function sessionPinKey(id: string, dirName: string) {
  return `${dirName}/${id}`
}

export async function saveSessionPin(
  id: string,
  dirName: string,
  pinned: boolean,
  options: SettingsFileOptions = {},
) {
  const saved = await updateSettings(options, (saved) => {
    const key = sessionPinKey(id, dirName)
    const keys = saved.pinnedSessions ?? []
    if (keys.includes(key) === pinned) return saved
    const next = pinned ? [...keys, key] : keys.filter((entry) => entry !== key)
    return defined({ ...saved, pinnedSessions: next.length ? next : undefined })
  })
  return saved.pinnedSessions
}

async function readSettingsFile(options: SettingsFileOptions): Promise<SettingsFile | undefined> {
  let content: string
  try {
    content = await readFile(settingsFilePath(options), "utf8")
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch (error) {
    throw new Error(`Invalid Otis config: ${describeError(error)}`)
  }
  if (!isRecord(value)) throw new Error("Invalid Otis config: expected an object.")
  if (value.version !== 1) throw new Error("Invalid Otis config: unsupported version.")

  const keys: LocalSettings = {}
  for (const provider of HOSTED_PROVIDERS) {
    const field = hostedApiKeyField(provider)
    keys[field] = optionalString(value[field], field)
  }
  if (value.pairEndpoints !== undefined && !isRecord(value.pairEndpoints)) {
    throw new Error("Invalid Otis config: pairEndpoints must be an object.")
  }
  const pairEndpoints = persistedPairEndpoints({
    ollama: optionalString(value.pairEndpoints?.ollama, "pairEndpoints.ollama"),
    lmStudio: optionalString(value.pairEndpoints?.lmStudio, "pairEndpoints.lmStudio"),
  })
  const servers: Partial<Record<ServerProvider, ServerSettings>> = {}
  for (const provider of SERVER_PROVIDERS) {
    const saved = value[provider]
    if (saved === undefined) continue
    if (!isRecord(saved) || typeof saved.baseURL !== "string")
      throw new Error(`Invalid Otis config: ${provider} must contain a baseURL.`)
    const contextLength = positiveInteger(saved.contextLength)
    if (saved.contextLength !== undefined && !contextLength)
      throw new Error(`Invalid Otis config: ${provider}.contextLength must be a positive integer.`)
    servers[provider] = normalizeServerSettings({
      baseURL: saved.baseURL,
      apiKey: optionalString(saved.apiKey, `${provider}.apiKey`),
      model: optionalString(saved.model, `${provider}.model`),
      contextLength,
    })
  }
  const pairEngine = optionalChoice(
    value.pairEngine,
    ["ollama", "lmstudio"],
    "Invalid Otis config: pairEngine must be ollama or lmstudio.",
  )
  const model = optionalString(value.model, "model")
  const modelDisplayName = optionalString(value.modelDisplayName, "modelDisplayName")
  const modelContextLength = value.modelContextLength
  if (
    modelContextLength !== undefined &&
    (typeof modelContextLength !== "number" ||
      !Number.isSafeInteger(modelContextLength) ||
      modelContextLength <= 0)
  ) {
    throw new Error("Invalid Otis config: modelContextLength must be a positive integer.")
  }
  const modelSupportsImageInput = optionalBoolean(
    value.modelSupportsImageInput,
    "modelSupportsImageInput",
  )
  const textSize = optionalChoice(
    value.textSize,
    TEXT_SIZES,
    `Invalid Otis config: textSize must be one of ${TEXT_SIZES.join(", ")}.`,
  )
  const language = optionalChoice(
    value.language,
    UI_LANGUAGES,
    `Invalid Otis config: language must be one of ${UI_LANGUAGES.join(", ")}.`,
  )
  const lastWorkspace = optionalString(value.lastWorkspace, "lastWorkspace")
  let localThinking: LocalThinkingPreferences | undefined
  if (value.localThinking !== undefined) {
    if (!isRecord(value.localThinking))
      throw new Error("Invalid Otis config: localThinking must be an object.")
    localThinking = {}
    for (const [thinkingModel, level] of Object.entries(value.localThinking)) {
      if (typeof level !== "string")
        throw new Error("Invalid Otis config: invalid local thinking effort.")
      // A model the catalog retired, or an effort it no longer offers, lapses rather than blocking
      // the whole config; the next save drops it.
      const effort = level as LocalThinkingLevel
      if (localThinkingCapability(thinkingModel)?.levels.includes(effort))
        localThinking[thinkingModel] = effort
    }
  }
  const thinkingVisible = optionalBoolean(value.thinkingVisible, "thinkingVisible")
  const otherAgents = optionalBoolean(value.otherAgents, "otherAgents")
  const notifyOnCompletion = optionalBoolean(value.notifyOnCompletion, "notifyOnCompletion")
  const keepAwake = optionalBoolean(value.keepAwake, "keepAwake")
  const alertSound = optionalBoolean(value.alertSound, "alertSound")
  const offlineFallback = optionalBoolean(value.offlineFallback, "offlineFallback")
  const subagentPanelVisible = optionalBoolean(value.subagentPanelVisible, "subagentPanelVisible")
  let workspacePanelWidths: WorkspacePanelWidths | undefined
  if (value.workspacePanelWidths !== undefined) {
    if (!isRecord(value.workspacePanelWidths))
      throw new Error("Invalid Otis config: workspacePanelWidths must be an object.")
    workspacePanelWidths = {}
    for (const tab of WORKSPACE_PANEL_TABS) {
      const width = value.workspacePanelWidths[tab]
      if (width === undefined) continue
      if (typeof width !== "number" || !Number.isFinite(width) || width <= 0)
        throw new Error(
          `Invalid Otis config: workspacePanelWidths.${tab} must be a positive number.`,
        )
      workspacePanelWidths[tab] = width
    }
  }
  if (value.achievementsSeen !== undefined && !Array.isArray(value.achievementsSeen)) {
    throw new Error("Invalid Otis config: achievementsSeen must be an array.")
  }
  // The subagent medal was the coworker medal, and one seen then stays seen.
  const achievementsSeen = value.achievementsSeen
    ?.map((id) => (id === "coworker" ? "subagent" : id))
    .filter(isAchievementId)
  const hiddenModels = optionalStringList(value.hiddenModels, "hiddenModels")
  const favoriteModels = optionalStringList(value.favoriteModels, "favoriteModels")
  const hiddenSkills = optionalStringList(value.hiddenSkills, "hiddenSkills")
  const projects = parseProjects(value.projects)
  const pinnedSessions = optionalStringList(value.pinnedSessions, "pinnedSessions")
  const modelProvider = value.modelProvider
  if (modelProvider !== undefined && !isModelProvider(modelProvider))
    throw new Error("Invalid Otis config: modelProvider is not a known provider.")
  const permissions =
    value.permissions === undefined
      ? undefined
      : parsePermissionConfig(value.permissions, "Invalid Otis config: permissions")
  if (value.remote !== undefined && !isRecord(value.remote))
    throw new Error("Invalid Otis config: remote must be an object.")
  const remote =
    value.remote === undefined
      ? undefined
      : {
          url: parsedString(value.remote.url, "remote.url"),
          token: parsedString(value.remote.token, "remote.token"),
          paused: optionalBoolean(value.remote.paused, "remote.paused"),
        }
  if (remote && !URL.canParse(remote.url))
    throw new Error("Invalid Otis config: remote.url must be a URL.")
  if (value.serve !== undefined && !isRecord(value.serve))
    throw new Error("Invalid Otis config: serve must be an object.")
  const serve =
    value.serve === undefined
      ? undefined
      : {
          enabled: optionalBoolean(value.serve.enabled, "serve.enabled") ?? false,
          host: parsedString(value.serve.host, "serve.host"),
        }
  return defined({
    version: 1 as const,
    ...keys,
    primeintellectTeamId: optionalString(value.primeintellectTeamId, "primeintellectTeamId"),
    pairEndpoints: hasPairEndpoints(pairEndpoints) ? pairEndpoints : undefined,
    ...servers,
    pairEngine,
    model,
    modelDisplayName,
    modelContextLength,
    modelSupportsImageInput,
    modelProvider,
    // The theme list changes across releases; an unrecognized saved name (e.g. a removed theme)
    // falls back to the default rather than blocking startup over a cosmetic preference.
    theme: isThemeName(value.theme) ? value.theme : undefined,
    // Same for an icon a later release removed.
    appIcon: APP_ICONS.find((icon) => icon === value.appIcon),
    textSize,
    language,
    lastWorkspace,
    localThinking,
    thinkingVisible,
    otherAgents,
    notifyOnCompletion,
    keepAwake,
    alertSound,
    offlineFallback,
    lastLocalModel: optionalString(value.lastLocalModel, "lastLocalModel"),
    addedModels: parseAddedModels(value.addedModels),
    llamaCpp: parseLlamaCpp(value.llamaCpp),
    subagentPanelVisible,
    workspacePanelWidths,
    achievementsSeen,
    hiddenModels,
    favoriteModels,
    hiddenSkills,
    projects,
    pinnedSessions,
    permissions,
    remote,
    serve,
  })
}

function parseProjects(value: unknown) {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error("Invalid Otis config: projects must be an object.")
  const projects: Record<string, ProjectSettings> = {}
  for (const [dirName, entry] of Object.entries(value)) {
    if (!isRecord(entry))
      throw new Error(`Invalid Otis config: projects.${dirName} must be an object.`)
    projects[dirName] = defined({
      name: optionalString(entry.name, `projects.${dirName}.name`),
      pinned: optionalBoolean(entry.pinned, `projects.${dirName}.pinned`),
    })
  }
  return projects
}

const SHA256 = /^[0-9a-f]{64}$/

/** Added models as Otis wrote them; one edited out of shape fails the config, naming where. */
function parseAddedModels(value: unknown) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error("Invalid Otis config: addedModels must be an array.")
  return value.map((model, index): LocalModelSpec => {
    const name = `addedModels[${index}]`
    const fail = (field: string): never => {
      throw new Error(`Invalid Otis config: ${name}${field} is not what Otis wrote.`)
    }
    if (!isRecord(model) || !isRecord(model.attention) || !Array.isArray(model.attention.groups))
      return fail("")
    const count = (key: string) => positiveInteger(model[key]) ?? fail(`.${key}`)
    const file = (entry: unknown, at: string): LocalGgufFile =>
      isRecord(entry) && typeof entry.sha256 === "string" && SHA256.test(entry.sha256)
        ? {
            name: parsedString(entry.name, `${name}${at}.name`),
            sha256: entry.sha256,
            size: positiveInteger(entry.size) ?? fail(`${at}.size`),
          }
        : fail(at)
    const files = Array.isArray(model.ggufFiles) ? model.ggufFiles : []
    const id = parsedString(model.id, `${name}.id`)
    if (!id.startsWith(ADDED_MODEL_PREFIX) || !files.length) fail("")
    return defined({
      id,
      displayName: parsedString(model.displayName, `${name}.displayName`),
      sourceModel: parsedString(model.sourceModel, `${name}.sourceModel`),
      ggufRepo: parsedString(model.ggufRepo, `${name}.ggufRepo`),
      ggufRevision: parsedString(model.ggufRevision, `${name}.ggufRevision`),
      ggufFiles: files.map((entry, at) => file(entry, `.ggufFiles[${at}]`)) as [
        LocalGgufFile,
        ...LocalGgufFile[],
      ],
      mmproj: model.mmproj === undefined ? undefined : file(model.mmproj, ".mmproj"),
      quant: parsedString(model.quant, `${name}.quant`),
      nativeContextLength: count("nativeContextLength"),
      supportsImageInput: model.mmproj !== undefined,
      attention: {
        groups: model.attention.groups.map((group, at) => {
          const where = `.attention.groups[${at}]`
          if (!isRecord(group) || !(Number(group.bytesPerTokenPerLayer) > 0)) return fail(where)
          return defined({
            layers: positiveInteger(group.layers) ?? fail(`${where}.layers`),
            bytesPerTokenPerLayer: Number(group.bytesPerTokenPerLayer),
            window:
              group.window === undefined
                ? undefined
                : (positiveInteger(group.window) ?? fail(`${where}.window`)),
          })
        }),
      },
      vocabSize: count("vocabSize"),
      hiddenSize: count("hiddenSize"),
    })
  })
}

function parseLlamaCpp(value: unknown): LocalSettings["llamaCpp"] {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error("Invalid Otis config: llamaCpp must be an object.")
  const { release } = value
  const verified = (asset: unknown) =>
    isRecord(asset) &&
    positiveInteger(asset.size) !== undefined &&
    typeof asset.sha256 === "string" &&
    SHA256.test(asset.sha256)
  if (
    release !== undefined &&
    !(
      isRecord(release) &&
      typeof release.tag === "string" &&
      /^b\d+$/.test(release.tag) &&
      isRecord(release.assets) &&
      Object.values(release.assets).every(verified)
    )
  )
    throw new Error("Invalid Otis config: llamaCpp.release is not a llama.cpp build.")
  return defined({
    release: release as LlamaCppRelease | undefined,
    autoUpdate: optionalBoolean(value.autoUpdate, "llamaCpp.autoUpdate"),
  })
}

function writeSettingsFile(settings: SettingsFile, options: SettingsFileOptions) {
  return writePrivateJson(settingsFilePath(options), settings)
}

/** Writes a private JSON file atomically: a temp file in a 0700 directory, renamed into place. */
export async function writePrivateJson(filePath: string, value: unknown) {
  const directory = dirname(filePath)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmodPrivate(directory, 0o700)
  const temporaryFile = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryFile, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    })
    await chmodPrivate(temporaryFile, 0o600)
    await rename(temporaryFile, filePath)
  } finally {
    await rm(temporaryFile, { force: true })
  }
}

/**
 * The settings with the model fields replaced by `model`, or cleared when no model is given.
 * Every other field is carried through untouched.
 */
function selectedModelSettings(settings: SettingsFile, model?: CatalogModel): SettingsFile {
  const contextLength = model && model.provider !== "pair" ? model.contextLength : undefined
  if (contextLength !== undefined && (!Number.isSafeInteger(contextLength) || contextLength <= 0)) {
    throw new Error("model context length must be a positive integer.")
  }
  const pairEndpoints = persistedPairEndpoints(
    model?.provider === "pair"
      ? {
          ...settings.pairEndpoints,
          [model.engine === "ollama" ? "ollama" : "lmStudio"]: model.baseURL,
        }
      : settings.pairEndpoints,
  )
  const {
    pairEngine: _pairEngine,
    model: _model,
    modelDisplayName: _modelDisplayName,
    modelProvider: _modelProvider,
    modelContextLength: _modelContextLength,
    modelSupportsImageInput: _modelSupportsImageInput,
    ...rest
  } = settings
  return defined({
    ...rest,
    pairEndpoints: hasPairEndpoints(pairEndpoints) ? pairEndpoints : undefined,
    ...(model
      ? {
          pairEngine: model.provider === "pair" ? model.engine : undefined,
          model: required(model.id, "model"),
          modelDisplayName: required(model.displayName, "model display name"),
          modelProvider: model.provider,
          modelContextLength: contextLength,
          modelSupportsImageInput: model.supportsImageInput,
          ...(model.provider === "local" || isServerProvider(model.provider)
            ? { lastLocalModel: modelKey(model.provider, model.id) }
            : {}),
        }
      : {}),
  })
}

function inferModelProvider(modelId: string | undefined): ModelProvider | undefined {
  if (!modelId) return undefined
  return isLocalModelId(modelId) ? "local" : "fireworks"
}

function persistedPairEndpoints(values: PairEndpoints | undefined): PairEndpoints {
  try {
    return normalizePairEndpoints(values ?? {})
  } catch (error) {
    throw new Error(`Invalid Otis config: ${describeError(error)}`)
  }
}

function hasPairEndpoints(endpoints: PairEndpoints) {
  return Boolean(endpoints.ollama || endpoints.lmStudio)
}

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === "string" && (THEME_NAMES as readonly string[]).includes(value)
}

function optionalChoice<T extends string>(
  value: unknown,
  choices: readonly T[],
  message: string,
): T | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string" && choices.includes(value as T)) return value as T
  throw new Error(message)
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value === "boolean") return value
  throw new Error(`Invalid Otis config: ${name} must be a boolean.`)
}

function optionalString(value: unknown, name: string) {
  return value === undefined ? undefined : parsedString(value, name)
}

function parsedString(value: unknown, name: string) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`Invalid Otis config: ${name} must be a string.`)
  return value.trim()
}

/** A list of non-empty strings, deduplicated; `undefined` when the field is absent. */
function optionalStringList(value: unknown, name: string) {
  if (value === undefined) return undefined
  if (!Array.isArray(value))
    throw new Error(`Invalid Otis config: ${name} must be an array of strings.`)
  return [...new Set(value.map((item) => parsedString(item, name)))]
}

function required(value: string, label: string) {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} is required.`)
  return trimmed
}

/**
 * Drops undefined entries so optional settings are omitted rather than written as explicit
 * absences.
 */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

function settingsFilePath(options: SettingsFileOptions) {
  return options.file ? resolve(options.file) : join(localConfigDirectory(), "config.json")
}

async function chmodPrivate(path: string, mode: number) {
  if (process.platform !== "win32") await chmod(path, mode)
}
