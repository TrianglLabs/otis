import type {
  HubDiscovery,
  HubModelView,
  HubRepoView,
  LlamaCppStatus,
  RuntimeSummary,
  ServerStatus,
  SubagentSummary,
} from "../app/application.js"
import type { PendingPermission, TurnPhase, TurnSpeed } from "../app/conversation.js"
import type { GlobalSessionPickerItem, RecentArtifact } from "../app/global-sessions.js"
import type { LocalServerInputs } from "../app/local-servers.js"
import type { ModelState } from "../app/models.js"
import type { OtherAgentImport, OtherAgentPicks } from "../app/other-agents.js"
import type { RoutineStatus } from "../app/routines.js"
import type { TranscriptEntry } from "../app/transcript.js"
import type {
  ArtifactAsset,
  ArtifactMetadata,
  ArtifactPayload,
  ArtifactReference,
} from "../artifacts/types.js"
import type { OtherAgentId } from "../core/context.js"
import type { LocalThinkingSelection, LocalThinkingState } from "../inference/local-thinking.js"
import type {
  LocalPickerChoice,
  ModelPickerItem,
  ModelPickerStatus,
} from "../inference/picker-catalog.js"
import type {
  HostedModel,
  HostedProvider,
  ModelProvider,
  ModelScores,
  ServerProvider,
  SessionUsage,
} from "../inference/types.js"
import type { RoutineInput } from "../local/routines.js"
import type {
  AppIcon,
  TextSize,
  ThemeName,
  UiLanguage,
  WorkspacePanelTab,
  WorkspacePanelWidths,
} from "../local/settings.js"
import type { MemoryEntry, MemoryScope } from "../memory/memory.js"
import type { PermissionMode } from "../permissions/policy.js"
import type { SkillsSummary } from "../skills/catalog.js"
import type { AnswerAddress, AnswerLevel } from "../storage/session-events.js"

export type {
  HubDiscovery,
  HubModelView,
  HubQuant,
  HubRepoView,
  LlamaCppStatus,
  RuntimeSummary,
  ServerStatus,
  SubagentSummary,
} from "../app/application.js"
export type { PendingPermission, TurnPhase, TurnSpeed } from "../app/conversation.js"
export type { RecentArtifact } from "../app/global-sessions.js"
export type { ModelState } from "../app/models.js"
export type { HostedModel, HostedProvider, ServerProvider } from "../inference/types.js"
export type {
  AppIcon,
  TextSize,
  ThemeName,
  UiLanguage,
  WorkspacePanelTab,
  WorkspacePanelWidths,
} from "../local/settings.js"
export type { PermissionMode } from "../permissions/policy.js"

import type { AchievementId, LocalStats } from "../local/stats.js"

export const DESKTOP_CHANNELS = {
  getSnapshot: "desktop:get-snapshot",
  getArtifact: "desktop:get-artifact",
  addNote: "desktop:add-note",
  writeNote: "desktop:write-note",
  removeNote: "desktop:remove-note",
  setAnswerLength: "desktop:set-answer-length",
  getArtifactAsset: "desktop:get-artifact-asset",
  openArtifact: "desktop:open-artifact",
  openPublishedArtifact: "desktop:open-published-artifact",
  closeArtifact: "desktop:close-artifact",
  saveArtifact: "desktop:save-artifact",
  sendPrompt: "desktop:send-prompt",
  stop: "desktop:stop",
  respondToPermission: "desktop:respond-to-permission",
  selectSession: "desktop:select-session",
  focusSession: "desktop:focus-session",
  openPane: "desktop:open-pane",
  closePane: "desktop:close-pane",
  soloPane: "desktop:solo-pane",
  replacePane: "desktop:replace-pane",
  searchSessions: "desktop:search-sessions",
  startNewSession: "desktop:start-new-session",
  openSessionAt: "desktop:open-session-at",
  openWorkspace: "desktop:open-workspace",
  setProject: "desktop:set-project",
  pinSession: "desktop:pin-session",
  readProjectInstructions: "desktop:read-project-instructions",
  writeProjectInstructions: "desktop:write-project-instructions",
  locateWorkspace: "desktop:locate-workspace",
  pickWorkspaceFolder: "desktop:pick-workspace-folder",
  registerWorkspace: "desktop:register-workspace",
  refreshSessions: "desktop:refresh-sessions",
  deleteSession: "desktop:delete-session",
  forkSession: "desktop:fork-session",
  listModels: "desktop:list-models",
  listModelCatalogs: "desktop:list-model-catalogs",
  listModelScores: "desktop:list-model-scores",
  setModelsHidden: "desktop:set-models-hidden",
  setModelFavorite: "desktop:set-model-favorite",
  setSkillHidden: "desktop:set-skill-hidden",
  setPrimeTeamId: "desktop:set-prime-team-id",
  selectModel: "desktop:select-model",
  cancelModelSelection: "desktop:cancel-model-selection",
  getSubagentTrace: "desktop:subagent-trace",
  setAgentsPanelVisible: "desktop:set-agents-panel-visible",
  setWorkspacePanelWidth: "desktop:set-workspace-panel-width",
  setServe: "desktop:set-serve",
  markAchievementsSeen: "desktop:mark-achievements-seen",
  setTheme: "desktop:set-theme",
  setTextSize: "desktop:set-text-size",
  setAppIcon: "desktop:set-app-icon",
  setLanguage: "desktop:set-language",
  setThinkingVisible: "desktop:set-thinking-visible",
  setNotifyOnCompletion: "desktop:set-notify-on-completion",
  setKeepAwake: "desktop:set-keep-awake",
  setOfflineFallback: "desktop:set-offline-fallback",
  setAlertSound: "desktop:set-alert-sound",
  setLocalThinking: "desktop:set-local-thinking",
  setPermissionMode: "desktop:set-permission-mode",
  openHostedKeyPage: "desktop:open-hosted-key-page",
  sendFeedback: "desktop:send-feedback",
  setHostedApiKey: "desktop:set-hosted-api-key",
  connectLocalServers: "desktop:connect-local-servers",
  deleteLocalModel: "desktop:delete-local-model",
  discoverHuggingFace: "desktop:discover-hugging-face",
  searchHuggingFace: "desktop:search-hugging-face",
  getHuggingFaceModel: "desktop:get-hugging-face-model",
  addLocalModel: "desktop:add-local-model",
  cancelModelDownload: "desktop:cancel-model-download",
  checkLocalModelUpdates: "desktop:check-local-model-updates",
  getLlamaCpp: "desktop:get-llama-cpp",
  setLlamaCppBuild: "desktop:set-llama-cpp-build",
  setLlamaCppAutoUpdate: "desktop:set-llama-cpp-auto-update",
  listSkills: "desktop:list-skills",
  installSkills: "desktop:install-skills",
  updateSkills: "desktop:update-skills",
  removeSkills: "desktop:remove-skills",
  saveRoutine: "desktop:save-routine",
  deleteRoutine: "desktop:delete-routine",
  runRoutine: "desktop:run-routine",
  cancelRoutine: "desktop:cancel-routine",
  listMemory: "desktop:list-memory",
  rememberFact: "desktop:remember-fact",
  forgetFact: "desktop:forget-fact",
  listOtherAgents: "desktop:list-other-agents",
  importOtherAgent: "desktop:import-other-agent",
  setOtherAgentsEnabled: "desktop:set-other-agents-enabled",
  setDebugMode: "desktop:set-debug-mode",
  checkForUpdates: "desktop:check-for-updates",
  installUpdate: "desktop:install-update",
  connectRemote: "desktop:connect-remote",
  disconnectRemote: "desktop:disconnect-remote",
  getWindowState: "desktop:get-window-state",
  windowState: "desktop:window-state",
  event: "desktop:event",
  openTerminal: "desktop:open-terminal",
  writeTerminal: "desktop:write-terminal",
  resizeTerminal: "desktop:resize-terminal",
  closeTerminal: "desktop:close-terminal",
  terminal: "desktop:terminal",
} as const

/**
 * The `otis` command installed on this machine, kept on the app's version: where it is, what it
 * reports, and how the last check went. Null when none is installed.
 */
export type DesktopCliState =
  | { status: "current" | "updating" | "updated"; path: string; version: string }
  | { status: "failed"; path: string; version: string; message: string }

/**
 * Serving desktop apps on other devices from this runtime: the switch and the address it binds,
 * this machine's private networks to choose from, and while it listens, where to connect and the
 * token to pair with. Null on a window that works on a daemon, which does the serving.
 */
export type ServeStatus = {
  enabled: boolean
  /** One of this machine's addresses, or 0.0.0.0 for every network. */
  host: string
  networks: { address: string; via: string }[]
  listening: { port: number; urls: { url: string; via?: string }[]; token: string } | null
  /** Why the last attempt to listen failed, until the next one. */
  error?: string
}

/** Update lifecycle shared by automatic checks, Settings, and the restart affordance. */
export type DesktopUpdateState =
  | { status: "idle" | "checking" | "current" | "unavailable" }
  /** `percent`, a whole number, once the download has reported progress. */
  | { status: "downloading"; version: string; percent?: number }
  | { status: "ready"; version: string }
  | { status: "error"; message: string }

/** A workspace as the home screen lists it: its folder, the user's name for it, its activity. */
export type ProjectSummary = {
  /** The session store's dir name: the key settings and history use for the workspace. */
  dirName: string
  path: string
  /** The user's name for it, else the folder's name. */
  label: string
  pinned: boolean
  sessions: number
  updatedAt?: string
  /** A session of this project is open in this window. */
  open: boolean
}

/**
 * The mutable application state outside the transcript. A snapshot carries it whole; a status
 * event carries the fields that changed since the last one.
 */
export type DesktopStatus = {
  busy: boolean
  phase: TurnPhase
  /** Generation speed of the latest model request; null until the current turn streams. */
  speed: TurnSpeed | null
  /** The focused session's recorded usage; null without a session. */
  usage: SessionUsage | null
  model: {
    id: string
    provider: ModelProvider
    displayName?: string
    supportsImageInput: boolean
  } | null
  modelState: ModelState
  modelError: string | undefined
  session: { id: string; title: string } | null
  /**
   * Every document open in Canvas across the sessions on screen, in opening order; a session's
   * documents leave with it and return with it. Contents are fetched once per tab revision.
   */
  artifacts: CanvasTab[]
  /**
   * The active session's working folder is unknown or gone; locate it before agent work continues.
   */
  needsWorkspace: boolean
  /** Global history: sessions from every registered workspace, recency-ordered. */
  sessions: GlobalSessionPickerItem[]
  /** The newest Canvas documents across every workspace, scanned together with the sessions. */
  recentArtifacts: RecentArtifact[]
  /** Every workspace as a project, by last activity. */
  projects: ProjectSummary[]
  /** The workspace this window is working in. */
  workspace: { label: string; path: string }
  contextTokens: number | undefined
  contextLimit: number
  diffs: { added: number; removed: number }
  /** The approval request at the head of the shared queue, from any open session. */
  permission: PendingPermission | null
  /** Approval requests waiting behind `permission`. */
  permissionQueue: number
  /** Local usage statistics; undefined until the first scan completes. */
  stats: LocalStats | undefined
  /** Earned achievements not yet looked at on the Achievements tab. */
  freshAchievements: AchievementId[]
  /**
   * Progress or terminal error of a model load in flight, keyed by picker item id. Progress entries
   * clear when the load completes; error entries stay until the next selection attempt so an open
   * picker can show the failure.
   */
  modelLoad: { modelId: string; status: ModelPickerStatus } | null
  /** As the application's `AppStatus.modelDownloads`. */
  modelDownloads: Record<string, ModelPickerStatus>
  /** The session's delegated runs, oldest first. */
  subagents: SubagentSummary[]
  /** Every session open in this window; exactly one is focused. */
  runtimes: RuntimeSummary[]
  /** Open sessions mid-turn other than the focused one. */
  working: number
  /** The open sessions on screen, in display order; the focused one is among them. */
  panes: number[]
  /** How two panes divide the column; three or four fill a grid. */
  paneAxis: PaneAxis
  /** The delegated-runs rail preference; persisted as subagentPanelVisible in local settings. */
  agentsPanelVisible: boolean
  /** A shell runs in the working folder; it outlives the renderer. */
  terminal: boolean
  /** The workspace panel width each tab was last dragged to; a tab without one follows its default. */
  workspacePanelWidths: WorkspacePanelWidths
  /** The active color theme; persisted in local settings. */
  theme: ThemeName
  /** Chat prose size from Appearance; the UI chrome keeps its own scale. */
  textSize: TextSize
  /** This app's icon from Appearance; a paired daemon does not share it. */
  appIcon: AppIcon
  /** Desktop interface language; system follows the operating system locale. */
  language: UiLanguage
  /**
   * Reasoning renders as trace cards when on; plain muted text when off. Persisted in local
   * settings.
   */
  thinkingVisible: boolean
  /** Other agents' instruction files and skills are read in place; persisted in local settings. */
  otherAgentsEnabled: boolean
  /** A system notification when a session finishes while Otis is not the frontmost app. */
  notifyOnCompletion: boolean
  /** Holds off idle system sleep while a session or routine works; displays still sleep. */
  keepAwake: boolean
  /** A short sound when a session finishes or waits for approval while Otis is not in focus. */
  alertSound: boolean
  /** Sessions move to an on-device model while hosted providers are unreachable. */
  offlineFallback: boolean
  /**
   * Hosted providers stopped answering, and the hosted model the focused session returns to once
   * one does, when it moved to an on-device model meanwhile.
   */
  offline: { returnsTo: string | null } | null
  localThinking: LocalThinkingState | null
  /** Permission behavior for mutating tools. Interactive controls offer ask and auto. */
  permissionMode: PermissionMode
  /** Which hosted providers have an API key. The keys themselves are never sent to the renderer. */
  hostedConfigured: Record<HostedProvider, boolean>
  /** Hosted models hidden from the picker, as `modelKey` strings; persisted in settings. */
  hiddenModels: string[]
  /** Picker rows the user favorited, as `pickerItemKey` strings; persisted in settings. */
  favoriteModels: string[]
  /** The Prime Intellect team billed for inference, or null for the personal wallet. */
  primeTeamId: string | null
  /** At least one NVIDIA PAIR endpoint is configured. */
  pairConfigured: boolean
  /** The saved PAIR endpoint addresses (loopback URLs), for prefilling the connect form. */
  pairEndpoints: { ollama?: string; lmStudio?: string }
  /** The connected user-managed servers, by provider; keys never reach the renderer. */
  servers: Partial<Record<ServerProvider, ServerStatus>>
  /** The saved routines with their run state; a running one names its runtime. */
  routines: RoutineStatus[]
  /** Session-only debug mode; applies from the next turn. */
  debug: boolean
  update: DesktopUpdateState
  cli: DesktopCliState | null
  /** The `otis serve` host this window works on, or null for the runtime in this app. */
  remote: string | null
  /** The last daemon address paired from here, prefilled to reconnect; its token stays on disk. */
  remoteSaved: string | null
  serve: ServeStatus | null
  /**
   * The operating system the runtime runs on, which decides the local model servers it can reach;
   * the daemon's when paired, unlike the snapshot's `platform`, which is this window's.
   */
  runtimePlatform: NodeJS.Platform
}

/** The edge a session is dropped on: left and top put it first, right and bottom last. */
export type PaneSide = "left" | "right" | "top" | "bottom"
/** Where a dropped session lands: a side of the ones on screen, or a card's place. */
export type PaneDrop = { side: PaneSide } | { replace: number }
export type PaneAxis = "row" | "column"
/** Sessions on screen at once; each is a live virtualized transcript. */
export const MAX_PANES = 4

/** One Canvas tab: a session's open document and the moment it last took the view. */
export type CanvasTab = { runtime: number; artifact: ArtifactMetadata; activated: number }

export type DesktopSnapshot = DesktopStatus & {
  platform: NodeJS.Platform
  /** Whether this system shows the icon a running app sets; Appearance offers icons only then. */
  appIconSupported: boolean
  version: string
  entries: TranscriptEntry[]
  /** The transcripts of the other sessions on screen, by runtime id. */
  transcripts: Record<number, TranscriptEntry[]>
  revision: number
}

export type TranscriptPatchOp =
  | { op: "reset"; entries: TranscriptEntry[] }
  | { op: "upsert"; entry: TranscriptEntry }
  /**
   * Text that grew on an entry the renderer already has; everything else on it is unchanged. `at`
   * is where the growth starts, so a renderer seeded from a newer snapshot applies it unchanged.
   */
  | { op: "append"; id: number; at: number; text: string }
  | { op: "remove"; id: number }

/**
 * Ordered updates from the main process. Every event carries the shared revision counter so a
 * renderer that reloaded can discard anything it already received in its snapshot. Status events
 * can include transcript operations so session resets update content and metadata together.
 */
/** Patch ops for one of the other sessions on screen. */
export type PaneOps = { runtime: number; ops: TranscriptPatchOp[] }

/**
 * `ops` patch the focused session's transcript and `panes` the others on screen. When a status
 * moves focus, lists follow their sessions first; a session not on screen before arrives whole in
 * the same event's `ops`.
 */
export type DesktopEvent =
  | { type: "transcript"; revision: number; ops?: TranscriptPatchOp[]; panes?: PaneOps[] }
  | {
      type: "status"
      revision: number
      status: Partial<DesktopStatus>
      ops?: TranscriptPatchOp[]
      panes?: PaneOps[]
    }

/**
 * One delegated run's transcript for the trace view. `entries` is left out when the caller
 * already holds `revision`; a run that is gone reads as empty at revision 0.
 */
export type SubagentTraceView = { revision: number; entries?: TranscriptEntry[] }

export type SendPromptResult =
  | { accepted: true; delivery: "started" | "steered" | "queued" }
  | { accepted: false; reason: string }

/**
 * Raw local file selected by the renderer. The main process validates and converts it before
 * session admission.
 */
export type DesktopAttachmentInput = {
  name: string
  mimeType: string
  bytes: Uint8Array
}

export type SessionOpResult = { ok: true } | { ok: false; reason: string }

export type { OtherAgentFact, OtherAgentImport, OtherAgentPicks } from "../app/other-agents.js"
export type { RoutineStatus } from "../app/routines.js"
export type { OtherAgentId } from "../core/context.js"
export type { ModelPickerItem } from "../inference/picker-catalog.js"
export type { AnswerAddress, AnswerLevel } from "../storage/session-events.js"

/** The providers whose models Settings can hide from the picker. */
export type CatalogProvider = HostedProvider | "local"

export type ModelCatalogs = { local: LocalPickerChoice[] } & Partial<
  Record<HostedProvider, HostedModel[]>
>
export type { RoutineInput, RoutineRun, RoutineSchedule } from "../local/routines.js"
export type { MemoryEntry, MemoryScope } from "../memory/memory.js"
export type { SkillSummary, SkillsSummary } from "../skills/catalog.js"

/**
 * A preview fetch: the payload for a live revision, a stale marker the renderer ignores, or a
 * reason shown verbatim.
 */
export type ArtifactResult =
  | { ok: true; payload: ArtifactPayload }
  | { ok: false; reason: string; stale?: boolean }

export type ArtifactAssetResult =
  | { ok: true; asset: ArtifactAsset }
  | { ok: false; reason: string; stale?: boolean }

export type ModelSelectResult = { ok: true } | { ok: false; reason: string }

export type DesktopWindowState = { fullscreen: boolean }

/** The API surface exposed to the renderer through the preload bridge. */
export type DesktopApi = {
  getSnapshot(): Promise<DesktopSnapshot>
  /** A tab's payload at the given revision; stale once the tab moved on. */
  getArtifact(runtime: number, id: string, revision: number): Promise<ArtifactResult>
  /**
   * A margin note on a phrase of an answer in `runtime`'s session, written by its model and kept
   * with the session; the answer's transcript entry carries it, with its progress.
   */
  addNote(runtime: number, answer: AnswerAddress, quote: string): Promise<void>
  /** Writes a note that has no text yet, as one whose first write failed. */
  writeNote(runtime: number, noteId: string): Promise<void>
  removeNote(runtime: number, noteId: string): Promise<void>
  /** Shows an answer at another length, writing that length first when it has not been. */
  setAnswerLength(runtime: number, answer: AnswerAddress, level: AnswerLevel): Promise<void>
  /** An image a Markdown working file references relative to itself, at the given revision. */
  getArtifactAsset(
    runtime: number,
    id: string,
    revision: number,
    src: string,
  ): Promise<ArtifactAssetResult>
  /** Opens a document in Canvas as the given session's tab; the focused session by default. */
  openArtifact(
    reference: ArtifactReference,
    version?: number,
    runtime?: number,
  ): Promise<SessionOpResult>
  /** Opens a publication's latest version, as an `artifact://<id>` link does; focused by default. */
  openPublishedArtifact(artifactId: string, runtime?: number): Promise<SessionOpResult>
  closeArtifact(runtime: number, id: string): Promise<void>
  saveArtifact(runtime: number, id: string, revision: number): Promise<SessionOpResult>
  getWindowState(): Promise<DesktopWindowState>
  /** Steers a running turn with the prompt, or with `queue` waits to run it after the turn. */
  sendPrompt(
    text: string,
    attachments?: readonly DesktopAttachmentInput[],
    queue?: boolean,
  ): Promise<SendPromptResult>
  stop(): Promise<void>
  respondToPermission(id: number, allow: boolean): Promise<void>
  /** Opens a session in place, or where it was dropped. */
  selectSession(id: string, dirName?: string, at?: PaneDrop): Promise<SessionOpResult>
  /** Shows a session already open in this window, by its runtime id from `runtimes`. */
  focusSession(runtime: number): Promise<void>
  /** Shows an open session on that side of the ones on screen, up to MAX_PANES. */
  openPane(runtime: number, side: PaneSide): Promise<void>
  /** Takes a session off screen; the last one stays. */
  closePane(runtime: number): Promise<void>
  /** Keeps only that session on screen, and makes it the active one. */
  soloPane(runtime: number): Promise<void>
  /** Puts a session in another's place on screen; two already on screen trade places. */
  replacePane(target: number, runtime: number): Promise<void>
  /** Title-first session search for the command palette; content matches carry a snippet. */
  searchSessions(query: string): Promise<GlobalSessionPickerItem[]>
  startNewSession(): Promise<SessionOpResult>
  deleteSession(id: string, dirName?: string): Promise<SessionOpResult>
  /**
   * Branches a stored session into a new one holding its events through `throughSeq` (a user
   * message's `turnSeq`; the whole session when omitted), and opens the branch in place.
   */
  forkSession(id: string, dirName?: string, throughSeq?: number): Promise<SessionOpResult>
  /**
   * Recomputes the global session list; the palette calls this when it opens so external (TUI)
   * sessions appear.
   */
  refreshSessions(): Promise<void>
  /** The newest Canvas documents published across every workspace, for the home screen. */
  /**
   * Opens a session from global history, switching workspace first when it lives elsewhere.
   * dirName pins the session's storage identity so a relocated or duplicate id can't resolve to a
   * different conversation.
   */
  openSessionAt(
    workspacePath: string,
    sessionId: string,
    dirName?: string,
  ): Promise<SessionOpResult>
  /** Switches the window to another workspace (validated, refused during active work). */
  openWorkspace(path: string): Promise<SessionOpResult>
  /** Names a project (blank restores the folder's name) or pins it to the front of the list. */
  setProject(dirName: string, project: { name?: string; pinned?: boolean }): Promise<void>
  /** Keeps a session on the home screen, or lets it fall back among the recents. */
  pinSession(id: string, dirName: string, pinned: boolean): Promise<void>
  /** The project's own instructions, read into every session in its folder; blank when none. */
  readProjectInstructions(dirName: string): Promise<string>
  writeProjectInstructions(dirName: string, text: string): Promise<void>
  /** Locates the working folder for a read-only pending session and completes its recovery. */
  locateWorkspace(path: string): Promise<SessionOpResult>
  /** Native folder picker; undefined when cancelled. */
  pickWorkspaceFolder(): Promise<string | undefined>
  /**
   * "Locate workspace": registers the folder for a session dir that predates workspace
   * registration.
   */
  registerWorkspace(dirName: string, path: string): Promise<SessionOpResult>
  /**
   * The picker catalog for this machine: local fits, saved PAIR endpoints, and the verified hosted
   * list.
   */
  listModels(): Promise<ModelPickerItem[]>
  /**
   * The local catalog this machine can run and every keyed hosted provider's full catalog, hidden
   * models included, for the visibility switches in Settings. A provider whose fetch fails lists
   * as empty.
   */
  listModelCatalogs(): Promise<ModelCatalogs>
  /**
   * OpenRouter's model scores, by `scoreKey`, for model cards and Model comparison; none without
   * an OpenRouter key.
   */
  listModelScores(): Promise<ModelScores>
  /** Hides models from the picker, or shows them again; the selected model always shows. */
  setModelsHidden(provider: CatalogProvider, ids: string[], hidden: boolean): Promise<void>
  /** Lists a picker row, by `pickerItemKey`, under Favorites on top, or returns it to its section. */
  setModelFavorite(key: string, favorite: boolean): Promise<void>
  /** Keeps a skill loaded but out of the model's offer; listSkills reports it as hidden. */
  setSkillHidden(name: string, hidden: boolean): Promise<void>
  /** Bills Prime Intellect requests to this team's wallet; blank returns to the personal one. */
  setPrimeTeamId(teamId: string): Promise<void>
  /**
   * Selects a picker item by its key (`pickerItemKey`: the provider-qualified id, or the row's
   * selectionKey), downloading and loading a managed local model when needed. Resolves when the
   * switch finishes.
   */
  selectModel(id: string): Promise<ModelSelectResult>
  /** Cancels an in-flight model selection; a completed or absent selection is a no-op. */
  cancelModelSelection(): Promise<void>
  /** The transcript of one delegated run, unless nothing changed since `seen`. */
  getSubagentTrace(toolCallId: string, seen?: number): Promise<SubagentTraceView>
  /** Shows or hides the delegated-runs rail; persisted across launches. */
  setAgentsPanelVisible(visible: boolean): Promise<void>
  /** Remembers a tab's dragged workspace panel width; undefined restores its default. */
  setWorkspacePanelWidth(tab: WorkspacePanelTab, width: number | undefined): Promise<void>
  /**
   * Serves desktop apps on other devices from this runtime at `host`, or stops; persisted, so
   * the app serves again at launch. A failure to listen names the reason and leaves it off.
   */
  setServe(enabled: boolean, host: string): Promise<SessionOpResult>
  /** Records that every earned achievement has been looked at. */
  markAchievementsSeen(): Promise<void>
  /** Applies and persists a color theme. Unknown theme names are ignored. */
  setTheme(theme: ThemeName): Promise<void>
  setTextSize(textSize: TextSize): Promise<void>
  /** Applies and persists the app icon; the Dock or taskbar changes at once. */
  setAppIcon(appIcon: AppIcon): Promise<void>
  /** Applies and persists the desktop interface language. */
  setLanguage(language: UiLanguage): Promise<void>
  /** Shows thinking as trace cards or as plain muted text; persisted in local settings. */
  setThinkingVisible(visible: boolean): Promise<void>
  setNotifyOnCompletion(enabled: boolean): Promise<void>
  setKeepAwake(enabled: boolean): Promise<void>
  setOfflineFallback(enabled: boolean): Promise<void>
  setAlertSound(enabled: boolean): Promise<void>
  setLocalThinking(model: string, level: LocalThinkingSelection): Promise<void>
  /** Persists the permission behavior used by subsequent tool calls. */
  setPermissionMode(mode: "ask" | "auto"): Promise<void>
  /** Opens the provider's API-key page in the system browser. */
  openHostedKeyPage(provider: HostedProvider): Promise<void>
  /**
   * Opens a feedback draft in this computer's email app, never the paired daemon's, and names the
   * address it is to, which the user can write to when no email app opened.
   */
  sendFeedback(): Promise<{ opened: boolean; address: string }>
  /** Validates a provider's API key against its catalog, then persists and activates it. */
  setHostedApiKey(provider: HostedProvider, apiKey: string): Promise<ModelSelectResult>
  /** Validates, probes, and persists NVIDIA PAIR endpoints, keeping only the ones that respond. */
  connectLocalServers(endpoints: LocalServerInputs): Promise<ModelSelectResult>
  /**
   * Deletes a downloaded local model from the model catalog, clearing the selection first when it
   * is active.
   */
  deleteLocalModel(id: string): Promise<ModelSelectResult>
  /** GGUF repositories to start from: recommended for this computer, and trending. */
  discoverHuggingFace(): Promise<HubDiscovery>
  /**
   * GGUF repositories a query or link names, most downloaded first, or a publisher's, trending
   * first; each roughly sized for this computer.
   */
  searchHuggingFace(filter: { query?: string; author?: string }): Promise<HubRepoView[]>
  /** A repository's quantizations, each sized against this machine. */
  getHuggingFaceModel(repo: string): Promise<HubModelView>
  /**
   * Adds a quantization by its `hf.co/` id to the local models and starts its download, whose
   * progress is in `modelDownloads`. On a downloaded one, it updates it to the newest commit.
   */
  addLocalModel(id: string): Promise<SessionOpResult>
  /** Stops a download: a new model goes with it; an updating one stays as it was. */
  cancelModelDownload(id: string): Promise<void>
  /** Downloaded Hugging Face models whose repository has changed their files, by id. */
  checkLocalModelUpdates(): Promise<string[]>
  /** The llama.cpp build local models run on, the tested one, and the newest upstream. */
  getLlamaCpp(): Promise<LlamaCppStatus>
  /** Moves to the newest llama.cpp build or back to the tested one, restarting a local model. */
  setLlamaCppBuild(build: "latest" | "tested"): Promise<SessionOpResult>
  /** Whether Otis moves to the newest llama.cpp build when a local model first loads in a run. */
  setLlamaCppAutoUpdate(enabled: boolean): Promise<SessionOpResult>
  /** Rereads the skills on disk and lists them with the Git collections Otis manages. */
  listSkills(): Promise<SkillsSummary>
  /** Installs a Git collection's skills; the agent has them from its next turn. */
  installSkills(url: string): Promise<SessionOpResult>
  /** Fast-forwards a collection. */
  updateSkills(id: string): Promise<SessionOpResult>
  /** Removes a collection and the skills it activated. */
  removeSkills(id: string): Promise<SessionOpResult>
  /** Adds or replaces a routine; the reason names the field when the input is refused. */
  saveRoutine(routine: RoutineInput): Promise<SessionOpResult>
  deleteRoutine(id: string): Promise<void>
  /** Starts a run now; refused while one is on. The run settles on its own. */
  runRoutine(id: string): Promise<SessionOpResult>
  cancelRoutine(id: string): Promise<void>
  /** What Otis remembers for this workspace and everywhere, in file order. */
  listMemory(): Promise<MemoryEntry[]>
  rememberFact(scope: MemoryScope, fact: string): Promise<SessionOpResult>
  forgetFact(scope: MemoryScope, fact: string): Promise<SessionOpResult>
  /**
   * The other agents on this machine with instructions or memory to take over, for the focused
   * folder; each with what it holds and what is already imported.
   */
  listOtherAgents(): Promise<OtherAgentImport[]>
  /** Takes the picked instructions and facts over; nothing changes on the other agent's side. */
  importOtherAgent(id: OtherAgentId, picks: OtherAgentPicks): Promise<SessionOpResult>
  /** Whether other agents' instruction files and skills are read in place; persisted. */
  setOtherAgentsEnabled(enabled: boolean): Promise<void>
  /** Session-only debug mode; applies from the next turn. */
  setDebugMode(enabled: boolean): Promise<void>
  /** Checks the release feed; progress and results arrive through the status stream. */
  checkForUpdates(): Promise<void>
  /** Restarts into the downloaded update. No-op when no update is ready. */
  installUpdate(): Promise<void>
  /**
   * Pairs this app with an `otis serve` daemon and restarts into it; a failure names the reason
   * and changes nothing.
   */
  connectRemote(url: string, token: string): Promise<SessionOpResult>
  /** Forgets the daemon and restarts on the runtime in this app. */
  disconnectRemote(): Promise<void>
  /**
   * Opens a login shell in the working folder unless one is open, and returns what it has printed
   * so far; what follows arrives through subscribeTerminal.
   */
  openTerminal(): Promise<string>
  /** Keystrokes and pastes, as the terminal emulator encodes them. */
  writeTerminal(data: string): Promise<void>
  /** The view's grid; the first one starts the shell, at that size. */
  resizeTerminal(cols: number, rows: number): Promise<void>
  /** Ends the shell; `terminal` in the status turns false once it has gone. */
  closeTerminal(): Promise<void>
  /** Live output only; what the shell printed before is openTerminal's return value. */
  subscribeTerminal(listener: (data: string) => void): () => void
  subscribeWindowState(listener: (state: DesktopWindowState) => void): () => void
  subscribe(listener: (event: DesktopEvent) => void): () => void
}
