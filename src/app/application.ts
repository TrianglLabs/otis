import { randomUUID } from "node:crypto"
import { stat } from "node:fs/promises"
import { homedir, networkInterfaces } from "node:os"
import { basename, isAbsolute, parse, relative, resolve, sep } from "node:path"
import { requestContextEstimator } from "../core/compaction.js"
import { loadProjectContext } from "../core/context.js"
import { validateAttachments } from "../inference/attachments.js"
import { hostedProviderReachable } from "../inference/catalog.js"
import { listHostedModels } from "../inference/client.js"
import { LOCAL_MIN_CONTEXT_LENGTH, requireLocalContextLength } from "../inference/context-policy.js"
import { describeError } from "../inference/errors.js"
import {
  deleteLocalGguf,
  ensureLocalGguf,
  isLocalGgufDownloaded,
  listDownloadedLocalModels,
  removeRetiredLocalModels,
} from "../inference/gguf-cache.js"
import { detectHardware, type HardwareProbe } from "../inference/hardware.js"
import {
  HUB_PUBLISHERS,
  type HubRepo,
  hubCommit,
  hubFamily,
  hubModel,
  hubName,
  searchHubModels,
} from "../inference/huggingface.js"
import { validateImageAttachments } from "../inference/images.js"
import {
  latestLlamaCppRelease,
  llamaRuntimeReleaseTag,
  supportsLlamaCppTarget,
} from "../inference/llama-binary.js"
import { localLoadStatus } from "../inference/llama-runtime.js"
import {
  ADDED_MODEL_PREFIX,
  catalogModelFromSpec,
  findLocalModel,
  LOCAL_MODELS,
  type LocalModelSpec,
  localModelFiles,
  localModelWeightBytes,
  RETIRED_LOCAL_MODELS,
} from "../inference/local-catalog.js"
import { estimateLocalFit, fitLocalModel, type LocalFitEstimate } from "../inference/local-fit.js"
import type { LocalThinkingState } from "../inference/local-thinking.js"
import { createUserMessage, imageAttachmentsFromMessages } from "../inference/messages.js"
import {
  createPairClient,
  type PairEndpoints,
  pairEndpointForEngine,
  pairModelKey,
} from "../inference/pair.js"
import {
  type HostedPickerChoice,
  isSelectablePickerItem,
  isServerPickerChoice,
  type LocalPickerChoice,
  listModelPickerItems,
  type ModelPickerChoice,
  type ModelPickerStatus,
  toLocalCatalogModel,
  toPairCatalogModel,
  toServerCatalogModel,
} from "../inference/picker-catalog.js"
import { modelKey } from "../inference/picker-filter.js"
import {
  type AttachmentContentPart,
  type CatalogModel,
  type ChatMessage,
  type ContextFile,
  HOSTED_PROVIDER_INFO,
  HOSTED_PROVIDERS,
  type HostedApiKeys,
  type HostedModel,
  type HostedProvider,
  isHostedModel,
  isHostedProvider,
  isServerCatalogModel,
  isServerProvider,
  type MemoryIndex,
  type ModelProvider,
  type OutputCapabilities,
  SERVER_INFO,
  type ServerProvider,
  type SessionUsage,
  type UserChatMessage,
} from "../inference/types.js"
import { holdAwake } from "../local/keep-awake.js"
import { loadRoutines, ROUTINES_UNAVAILABLE } from "../local/routines.js"
import {
  clearSelectedModel,
  hostedApiKeys,
  type LocalSettings,
  loadLocalSettings,
  type ProjectSettings,
  type SettingsList,
  saveAddedModels,
  saveHostedApiKey,
  saveKeepAwake,
  saveLlamaCpp,
  saveLocalServers,
  saveLocalThinking,
  saveOfflineFallback,
  savePermissionMode,
  savePrimeTeamId,
  saveProject,
  saveSelectedModel,
  saveSessionPin,
  saveSettingsList,
  sessionPinKey,
} from "../local/settings.js"
import { publishOmarchyUsage } from "../local/stats.js"
import { memoryIndex } from "../memory/memory.js"
import {
  createPermissionPolicy,
  DEFAULT_PERMISSION_MODE,
  loadProjectPermissionRules,
  type PermissionMode,
  type PermissionRule,
} from "../permissions/policy.js"
import {
  loadSkillCatalog,
  type SkillCatalog,
  type SkillsSummary,
  skillInstructions,
} from "../skills/catalog.js"
import type { SkillManager } from "../skills/manager.js"
import { forkSession } from "../storage/session.js"
import type { AnswerAddress, AnswerLevel } from "../storage/session-events.js"
import { defaultSessionDirectory, sessionFile } from "../storage/session-files.js"
import {
  projectInstructionsFile,
  readProjectInstructions,
  writeProjectInstructions,
} from "../storage/workspace-registry.js"
import { providerTools } from "../tools/index.js"
import { WebClient } from "../web/client.js"
import { ArtifactStore } from "./artifacts.js"
import {
  Conversation,
  type ConversationEvent,
  type PendingPermission,
  PermissionBroker,
  type TurnPhase,
  type TurnSpeed,
} from "./conversation.js"
import {
  type LocalServerDiscoveryOptions,
  type LocalServerInputs,
  prepareLocalServers,
} from "./local-servers.js"
import {
  isAbortError,
  ModelHost,
  type ModelLoad,
  type ModelSelection,
  type ModelState,
  resolveHostedModel,
} from "./models.js"
import { Routines } from "./routines.js"
import { type OpenSession, SESSION_REASONS, SessionCoordinator } from "./sessions.js"
import { type SubagentStatus, SubagentTraces } from "./subagents.js"
import {
  type TranscriptChange,
  type TranscriptEntry,
  type TranscriptNote,
  TranscriptStore,
  type TranscriptZoom,
} from "./transcript.js"

type ApplicationOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  isExiting?: () => boolean
  outputCapabilities?: OutputCapabilities
}

/** One delegated run as a panel lists it: identity, lifecycle, and its tool-call count. */
export type SubagentSummary = {
  toolCallId: string
  title: string
  status: SubagentStatus
  durationMs?: number
  tools: number
}

/** One open session runtime as a tab strip or picker lists it. */
export type RuntimeSummary = {
  runtime: number
  session: { id: string; title: string; dirName: string } | null
  /** The folder this session works in. */
  workspace: { label: string; path: string }
  focused: boolean
  busy: boolean
  unseen: boolean
  /** An unseen completion that ended in error. */
  failed: boolean
  diffs: { added: number; removed: number }
  contextTokens: number
}

/** What a zoom writes: an answer at another length, or a note on a phrase of it. */
type ZoomRequest =
  | { kind: "answer"; level: Exclude<AnswerLevel, 0> }
  | { kind: "note"; quote: string }

/**
 * Notes and lengths are written outside the conversation, from the question and the answer
 * alone, so they take these few lines instead of the working agent's instructions and tools.
 */
const ZOOM_SYSTEM_PROMPT = `You help a reader with an answer they were given: you rewrite it at another length, or write a short margin note on a phrase they highlighted. Work only from the question and the answer provided; you cannot run tools or look anything up. Output only the text asked for, with no preamble.`

const ANSWER_ZOOM = {
  [-2]: "as a single sentence",
  [-1]: "in about half as many words, keeping only what matters most",
  1: "in about twice as many words, adding the detail and reasons a reader would want next",
  2: "thoroughly, with the context, details, examples and caveats a careful reader would want",
} as const

/** A connected server as adapters show it: the address and what was entered beside it. */
export type ServerStatus = {
  baseURL: string
  hasApiKey: boolean
  model?: string
  contextLength?: number
}

/**
 * The mutable application state outside the transcript, shared by every interface. Session
 * fields describe the focused runtime; `runtimes` lists every open one.
 */
export type AppStatus = {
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
  modelLoad: ModelLoad | null
  /**
   * Models from Hugging Face downloading since they were added, by id: progress, or the error
   * that stopped one, until it is retried or removed.
   */
  modelDownloads: Record<string, ModelPickerStatus>
  session: { id: string; title: string } | null
  diffs: { added: number; removed: number }
  contextTokens: number
  contextLimit: number
  /** The approval request at the head of the shared broker queue, from any runtime. */
  permission: PendingPermission | null
  /** Approval requests waiting behind `permission`. */
  permissionQueue: number
  localThinking: LocalThinkingState | null
  permissionMode: PermissionMode
  hostedConfigured: Record<HostedProvider, boolean>
  /** Hosted models hidden from the picker, as `modelKey` strings. */
  hiddenModels: string[]
  /** Picker rows the user favorited, as `pickerItemKey` strings. */
  favoriteModels: string[]
  /** The Prime Intellect team billed for inference, or null for the personal wallet. */
  primeTeamId: string | null
  pairEndpoints: PairEndpoints
  /** The connected user-managed servers; keys never leave the process. */
  servers: Partial<Record<ServerProvider, ServerStatus>>
  subagents: SubagentSummary[]
  runtimes: RuntimeSummary[]
  /** Busy runtimes other than the focused one. */
  working: number
  /**
   * Hosted providers stopped answering, and the hosted model the focused session returns to once
   * one does, when it moved to an on-device model meanwhile.
   */
  offline: { returnsTo: string | null } | null
}

type AppEventBody =
  | { type: "status" }
  | { type: "transcript"; change: TranscriptChange }
  | { type: "permission"; request: PendingPermission | null }
  | ConversationEvent

/**
 * Status-affecting changes carry no payload: adapters diff `status()`. Transcript edits, the
 * approval head, and conversation events carry theirs. Every event names the runtime it came
 * from: app-wide changes (model, focus) carry the focused runtime, an approval head its asker's.
 */
export type AppEvent = AppEventBody & { runtime: number }

/**
 * The outcome of a model transaction. A superseded or aborted request reports
 * SELECTION_SUPERSEDED or SELECTION_CANCELLED rather than a failure.
 */
export type SelectionResult = { ok: true } | { ok: false; reason: string }

/** A quantization on Hugging Face, sized against this machine as the local fit sizes it. */
export type HubQuant = {
  /** The id it takes once added: `hf.co/<repository>:<quantization>`. */
  id: string
  quant: string
  /** Bytes to download, the vision projector included. */
  sizeBytes: number
  /** It runs here, at `contextLength` in `memoryBytes`; otherwise it needs `memoryBytes`. */
  fits: boolean
  /** It fits only with some layers on the CPU, which is slower. */
  cpuOffload: boolean
  contextLength: number
  memoryBytes: number
  /** Its files are here; downloading ones are in the status' `modelDownloads`. */
  downloaded: boolean
  /** Downloaded at a commit whose files the repository has since changed. */
  update: boolean
  recommended: boolean
}

/** A Hugging Face repository with how it would likely run here; no fit when its size is unknown. */
export type HubRepoView = HubRepo & { fit?: LocalFitEstimate }

export type HubDiscovery = {
  /** Publishers to browse by. */
  publishers: string[]
  recommended: HubRepoView[]
  trending: HubRepoView[]
}

export type HubModelView = {
  repo: string
  displayName: string
  /** The model's native window, from its GGUF header. */
  contextLength: number
  supportsImageInput: boolean
  /** Whether its chat template takes tools; absent when the repository publishes none. */
  templateTakesTools?: boolean
  /** Smallest first. */
  quants: HubQuant[]
}

/** Builds are upstream tags such as `b13489`. */
export type LlamaCppStatus = {
  /** What local models run on. */
  build: string
  /** What this release of Otis pins and was tested with. */
  tested: string
  /** The newest upstream build for this computer; absent when GitHub does not answer. */
  latest?: string
  autoUpdate: boolean
}

export type SelectModelOptions = {
  signal?: AbortSignal
  /** The session to put on the model; the focused one by default. */
  runtime?: SessionRuntime
  /** The target's provider key, not yet saved (onboarding); kept once the selection commits. */
  hostedApiKey?: string
  /** Replaces the default `saveSelectedModel`, e.g. to save a new key and model together. */
  persist?: (serving: CatalogModel) => Promise<void>
  /**
   * The session's own running turn moves with it, as when it reruns offline; other sessions'
   * turns still refuse the switch.
   */
  inTurn?: boolean
}

const MODEL_START_CANCELLED = "The model start was cancelled."
const MODEL_STARTING = "The model is still starting. Try again in a moment."
const MODEL_SWITCHING = "A model switch is in progress. Try again in a moment."
const NO_MODEL = "No model is configured. Set up inference with the Otis CLI first."
export const SELECTION_CANCELLED = "The selection was cancelled."
export const SELECTION_SUPERSEDED = "The selection was superseded."
export const NO_TOOL_MODELS = "The hosted provider returned no public models with tool support."
const CANCELLED: SelectionResult = { ok: false, reason: SELECTION_CANCELLED }
const SUPERSEDED: SelectionResult = { ok: false, reason: SELECTION_SUPERSEDED }

/** A repository with how it would likely run here, once its size is known. */
function sizedRepo(repo: HubRepo, hardware: HardwareProbe): HubRepoView {
  if (repo.parameters === undefined) return repo
  const runs = supportsLlamaCppTarget(hardware)
  return { ...repo, fit: runs ? estimateLocalFit(repo.parameters, hardware) : "large" }
}

/** The catalog model behind a hosted picker row, without the row's own fields. */
function hostedCatalogModel(choice: HostedPickerChoice): HostedModel {
  const {
    kind: _kind,
    available: _available,
    availabilityLabel: _label,
    active: _active,
    status: _status,
    ...model
  } = choice
  return model
}

/**
 * One folder's loaded state, shared by every session in it: the folder, its AGENTS.md context,
 * the skills visible from it, and its project permission rules.
 */
export class Workspace {
  readonly label: string
  /** The name of this folder's session store: how settings and history refer to the project. */
  readonly dirName: string

  private constructor(
    readonly cwd: string,
    public projectContext: ContextFile[],
    public skills: SkillCatalog,
    /**
     * Each memory scope's index, for the prompt. Reread when a turn settles: it changes only
     * when a topic appears, which is when the model should learn of it, so the cached prompt
     * prefix otherwise holds.
     */
    public memory: MemoryIndex[],
    readonly rules: PermissionRule[],
  ) {
    this.label = formatWorkspaceLabel(cwd)
    this.dirName = basename(defaultSessionDirectory(cwd))
  }

  /** `otherAgents` reads other agents' instruction files and skills in place. */
  static async load(cwd: string, otherAgents = true) {
    return new Workspace(
      cwd,
      await Workspace.context(cwd, otherAgents),
      await loadSkillCatalog(cwd, { otherAgents }),
      await memoryIndex(cwd),
      await loadProjectPermissionRules(cwd),
    )
  }

  /** The folder's instruction files, then the project's own instructions from Otis's data. */
  static async context(cwd: string, otherAgents: boolean) {
    const files = loadProjectContext(cwd, otherAgents)
    const store = defaultSessionDirectory(cwd)
    const content = await readProjectInstructions(store)
    return content.trim() ? [...files, { path: projectInstructionsFile(store), content }] : files
  }
}

/**
 * One open session: its own transcript, delegated runs, artifacts, session file and lock, and
 * turn loop. Its id is the conversation's — the owner id at the inference gate and the permission
 * broker.
 */
export class SessionRuntime {
  /** The model this session runs on; a new runtime starts on the focused one's. */
  selection: ModelSelection | undefined
  /** The request estimator for the inputs it was built from; rebuilt when any of them changes. */
  estimator:
    | {
        workspace: Workspace
        skills: Workspace["skills"]
        memory: Workspace["memory"]
        provider: ModelProvider
        estimate: (messages: readonly ChatMessage[]) => number
      }
    | undefined
  /** An in-place open whose working folder is unknown or gone; prompts wait for a locate. */
  readOnly: { dirName: string; sessionId: string } | undefined
  /** While offline: the hosted model this session left, and the on-device model it moved to. */
  fallback: { from: HostedModel; to: CatalogModel } | undefined
  /** Settled while not focused; cleared on focus. */
  unseen = false
  failed = false
  readonly #detach: () => void

  constructor(
    readonly workspace: Workspace,
    /** A routine's run approves its tools under this mode; other sessions follow the setting. */
    readonly permissionMode: PermissionMode | undefined,
    readonly models: ModelHost,
    selection: ModelSelection | undefined,
    readonly transcript: TranscriptStore,
    readonly subagents: SubagentTraces,
    readonly artifacts: ArtifactStore,
    readonly sessions: SessionCoordinator,
    readonly conversation: Conversation,
    attach: (runtime: SessionRuntime) => () => void,
  ) {
    this.selection = selection
    this.#detach = attach(this)
  }

  get id() {
    return this.conversation.id
  }

  get busy() {
    return this.conversation.busy
  }

  /** The gated client this session's requests go through; none until its model serves. */
  get client() {
    return this.models.clientFor(this.id, this.selection)
  }

  /** A live client is the ready state; without one, the host says why, and a failed start is a
   * failure even before any selection took. */
  get modelState(): ModelState {
    if (this.client) return "ready"
    if (this.models.state === "failed") return "failed"
    return this.selection ? this.models.state : "unconfigured"
  }

  get modelError() {
    return this.client ? undefined : this.models.error
  }

  /** Stops the turn, waits it out, and releases the session lock; the runtime is done after. */
  async dispose() {
    this.conversation.stop()
    await this.conversation.wait()
    this.#detach()
    this.artifacts.dispose()
    this.models.releaseClient(this.id)
    await this.sessions.releaseLock()
  }
}

export class Application {
  readonly outputCapabilities: OutputCapabilities
  readonly models: ModelHost
  /** The saved routines and their scheduler; undefined when routines.json does not parse. */
  routines: Routines | undefined
  /** Why routines are unavailable, for the places that would otherwise offer them. */
  routinesError: string | undefined
  /** The approval surface every runtime asks through; `status().permission` is its head. */
  readonly permissions = new PermissionBroker()
  // A web request that cannot get through makes the network be checked at once.
  readonly webClient = new WebClient({
    onUnreachable: () => {
      if (this.#networkWatch) void this.checkNetwork()
    },
  })
  settings: LocalSettings
  permissionMode: PermissionMode
  /** The user's own rules from settings; each workspace adds its project's. */
  #settingsRules: PermissionRule[]
  /** Every folder a session has been opened in this process, loaded once. */
  readonly #workspaces = new Map<string, Promise<Workspace>>()
  readonly hostedApiKeys: HostedApiKeys
  pairEndpoints: PairEndpoints
  /**
   * An adapter's own reasons not to admit a prompt or drive the queue (shutting down, switching
   * workspaces, opening a session), checked before the model's.
   */
  extraGate: (() => string | undefined) | undefined
  readonly #listeners = new Set<(event: AppEvent) => void>()
  readonly #isExiting: () => boolean
  readonly #runtimes: SessionRuntime[] = []
  #focused!: SessionRuntime
  #debug = false
  /** Ends the hold on idle sleep taken while a runtime works with keep-awake on. */
  #releaseAwake: (() => void) | undefined
  /** A local-model deletion is in flight; other model transactions are refused until it settles. */
  #deleting = false
  /** Added models downloading, or stopped by an error; see `modelDownloads` in the status. */
  readonly #downloads = new Map<
    string,
    {
      status: ModelPickerStatus
      abort: AbortController
      /** The pin being downloaded; for an update, it replaces the model's once done. */
      spec: LocalModelSpec
      update: boolean
      done: Promise<void>
    }
  >()
  /** Sessions whose own selection is in flight; their prompts wait for it to settle. */
  readonly #switching = new Set<SessionRuntime>()
  /** One catalog lookup at a time resolves an unknown image capability for the selected model. */
  #imageSupport: { modelId: string; promise: Promise<void> } | undefined
  /** Hosted providers stopped answering; cleared when one answers again. */
  #offline = false
  /** Neither web service answers, Exa or Parallel; cleared when one answers again. */
  #webOffline = false
  /** Sessions already told this time offline that nothing on this machine can take over. */
  #stranded = new WeakSet<SessionRuntime>()
  /** The network watch of an interface that shows it; headless runs keep the model they name. */
  #networkWatch: ReturnType<typeof setInterval> | undefined
  /** Checks and the moves they cause run one at a time, so no move supersedes another. */
  #networkWork: Promise<unknown> = Promise.resolve()
  /** The background install of the runtime the offline move would need, while it runs. */
  #preparing: AbortController | undefined

  static async create(options: ApplicationOptions = {}) {
    const settings = await loadLocalSettings({ env: options.env })
    const workspace = await Workspace.load(
      resolve(options.cwd ?? process.cwd()),
      settings.otherAgents ?? true,
    )
    const app = new Application(workspace, settings, options)
    app.routines = await loadRoutines().then(
      (routines) => new Routines(app, routines),
      (error) => {
        app.routinesError = `${ROUTINES_UNAVAILABLE} ${describeError(error)}`
        return undefined
      },
    )
    app.models.applySettings(settings)
    app.#focused.selection = app.models.savedSelection(settings)
    // A saved selection without a client still needs its server (local, oMLX) or its key.
    if (!app.#focused.client)
      app.models.setState(app.hasConfiguredSelection() ? "starting" : "unconfigured")
    void app.publishUsage()
    void removeRetiredLocalModels().catch(() => undefined)
    return app
  }

  /** Otis' entry in Omarchy's agents bar panel; best effort, from the sessions on disk. */
  publishUsage() {
    return publishOmarchyUsage(this.#focused.selection?.model.provider).catch(() => undefined)
  }

  private constructor(workspace: Workspace, settings: LocalSettings, options: ApplicationOptions) {
    this.#isExiting = options.isExiting ?? (() => false)
    this.#workspaces.set(workspace.cwd, Promise.resolve(workspace))
    this.outputCapabilities = options.outputCapabilities ?? {}
    this.settings = settings
    this.hostedApiKeys = hostedApiKeys(settings)
    this.pairEndpoints = { ...settings.pairEndpoints }
    this.permissionMode = settings.permissions?.defaultMode ?? DEFAULT_PERMISSION_MODE
    this.#settingsRules = [...(settings.permissions?.rules ?? [])]
    this.models = new ModelHost({ env: options.env })
    this.models.onLocal = (selection) => {
      for (const runtime of this.#runtimes)
        if (runtime.selection?.model.provider === "local")
          runtime.selection = selection
            ? { ...selection }
            : { ...runtime.selection, client: undefined }
    }
    this.models.subscribe(() => {
      this.#notify({ type: "status" })
      // Follow-ups parked by a model switch resume on the settled model, whether the switch
      // committed, failed, or was superseded.
      if (!this.models.selecting) for (const runtime of this.#runtimes) runtime.conversation.drain()
    })
    this.permissions.subscribe((request) =>
      this.#notify({ type: "permission", request }, request?.runtime),
    )
    this.#focused = this.#createRuntime(workspace)
    this.#runtimes.push(this.#focused)
  }

  /** The focused session's folder; the one an interface shows and acts in by default. */
  get cwd() {
    return this.#focused.workspace.cwd
  }

  get projectContext() {
    return this.#focused.workspace.projectContext
  }

  get skills() {
    return this.#focused.workspace.skills
  }

  /** The folder's catalog less the skills switched off in settings. */
  get offeredSkills(): SkillCatalog {
    const catalog = this.#focused.workspace.skills
    const hidden = this.settings.hiddenSkills ?? []
    if (hidden.length === 0) return catalog
    const skills = catalog.skills.filter((skill) => !hidden.includes(skill.name))
    return { ...catalog, skills, byName: new Map(skills.map((skill) => [skill.name, skill])) }
  }

  get memory() {
    return this.#focused.workspace.memory
  }

  /** The user's rules followed by the focused workspace's project rules. */
  get permissionRules(): PermissionRule[] {
    return [...this.#settingsRules, ...this.#focused.workspace.rules]
  }

  /** The loaded state of a folder, read once per process and shared by its sessions. */
  workspace(path: string): Promise<Workspace> {
    const cwd = resolve(path)
    let loading = this.#workspaces.get(cwd)
    if (!loading) {
      loading = Workspace.load(cwd, this.settings.otherAgents ?? true)
      this.#workspaces.set(cwd, loading)
      loading.catch(() => this.#workspaces.delete(cwd))
    }
    return loading
  }

  /** A runtime with its own stores, coordinator, and turn loop, reporting events under its id. */
  #createRuntime(workspace: Workspace, permissionMode?: PermissionMode): SessionRuntime {
    const selection = this.#focused?.selection && { ...this.#focused.selection }
    const transcript = new TranscriptStore(workspace.cwd)
    const subagents = new SubagentTraces(workspace.cwd)
    const artifacts = new ArtifactStore(workspace.cwd)
    let runtime!: SessionRuntime
    const sessions = new SessionCoordinator({
      cwd: workspace.cwd,
      transcript,
      subagents,
      client: () => runtime.client,
      isBusy: () => runtime.busy,
      isExiting: this.#isExiting,
      onReset: () => {
        artifacts.clear()
        conversation.clearSpeed()
      },
      onReplay: (messages, activities, session) => {
        artifacts.restore(messages, activities, session.artifactDirectory)
        conversation.clearSpeed()
      },
    })
    const conversation = new Conversation({
      sessions,
      transcript,
      subagents,
      webClient: this.webClient,
      cwd: workspace.cwd,
      serving: () => {
        const client = runtime.client
        const model = runtime.selection?.model
        if (!client || !model) return undefined
        return {
          client,
          provider: model.provider,
          model: model.id,
          modelName: model.displayName,
          autoCompactAtTokens: this.models.autoCompactAtTokens(model),
        }
      },
      projectContext: () => workspace.projectContext,
      memory: () => workspace.memory,
      skills: () => this.offeredSkills,
      routines: () => this.routines ?? { error: this.routinesError ?? ROUTINES_UNAVAILABLE },
      permissionPolicy: () => this.createPermissionPolicy(workspace, permissionMode),
      broker: this.permissions,
      isExiting: this.#isExiting,
      outputCapabilities: this.outputCapabilities,
      artifacts,
      gate: () => this.admissionGate(runtime),
      // A turn failed before it changed anything: when no hosted provider answers, the session
      // moves to an on-device model mid-turn, and the turn runs again there.
      recover: async (moving) => {
        const model = runtime.selection?.model
        if (!this.#networkWatch || !model || !isHostedModel(model)) return false
        await this.checkNetwork()
        return (
          this.#offline && this.#serialNetwork(() => this.#followNetwork(runtime, true, moving))
        )
      },
      webReachable: () => !this.#webOffline,
    })
    conversation.debug = this.#debug
    runtime = new SessionRuntime(
      workspace,
      permissionMode,
      this.models,
      selection,
      transcript,
      subagents,
      artifacts,
      sessions,
      conversation,
      (self) => {
        const unsubscribe = [
          sessions.subscribe(() => this.#notify({ type: "status" }, self.id)),
          transcript.subscribe((change) => this.#notify({ type: "transcript", change }, self.id)),
          conversation.subscribe((event) => {
            if (event.type === "busy") {
              this.#syncAwake()
              // A session that worked through a change of network catches up once idle.
              if (!self.busy && this.#networkWatch)
                void this.#serialNetwork(() => this.#followNetwork(self)).catch(() => {})
            }
            if (event.type === "settled") {
              if (self !== this.#focused) {
                self.unseen = true
                self.failed = event.result.status === "error"
              }
              void this.publishUsage()
              void memoryIndex(workspace.cwd).then((memory) => {
                workspace.memory = memory
              })
            }
            this.#notify(event, self.id)
          }),
        ]
        return () => {
          for (const stop of unsubscribe) stop()
        }
      },
    )
    // A session opened while offline starts where the focused one is, and returns with it.
    runtime.fallback = this.#focused?.fallback
    return runtime
  }

  /** The runtime whose session the interface shows; every session alias below reads it. */
  get focused() {
    return this.#focused
  }

  get runtimes(): readonly SessionRuntime[] {
    return this.#runtimes
  }

  /** Any runtime mid-turn; model and server transactions would cut every one of them off. */
  get anyBusy() {
    return this.#runtimes.some((runtime) => runtime.busy)
  }

  get transcript() {
    return this.#focused.transcript
  }

  get artifacts() {
    return this.#focused.artifacts
  }

  get subagents() {
    return this.#focused.subagents
  }

  get sessions() {
    return this.#focused.sessions
  }

  get conversation() {
    return this.#focused.conversation
  }

  /** Session-only debug mode for every runtime, open now or later; applies from the next turn. */
  get debug() {
    return this.#debug
  }

  set debug(enabled: boolean) {
    this.#debug = enabled
    for (const runtime of this.#runtimes) runtime.conversation.debug = enabled
  }

  /** Keeps the machine out of idle sleep while any runtime works, from now on or off. */
  async setKeepAwake(enabled: boolean) {
    this.settings.keepAwake = enabled
    this.#syncAwake()
    await saveKeepAwake(enabled)
    this.#notify({ type: "status" })
  }

  #syncAwake() {
    const hold = this.settings.keepAwake && this.anyBusy
    if (hold && !this.#releaseAwake) this.#releaseAwake = holdAwake()
    if (hold || !this.#releaseAwake) return
    this.#releaseAwake()
    this.#releaseAwake = undefined
  }

  /**
   * While no hosted provider answers, what the picker greys out: the model the focused session
   * returns to.
   */
  get offline(): { returnsTo?: HostedModel } | undefined {
    return this.#offline ? { returnsTo: this.#focused.fallback?.from } : undefined
  }

  /**
   * Turns the move to an on-device model while offline on or off. Off leaves sessions that
   * already moved where they are; each still returns once the network does.
   */
  async setOfflineFallback(enabled: boolean) {
    this.settings.offlineFallback = enabled
    await saveOfflineFallback(enabled)
    this.#notify({ type: "status" })
    if (enabled && this.#networkWatch) void this.checkNetwork()
  }

  /**
   * Starts following the network for an interface that shows it. The machine's addresses are
   * compared every few seconds, which sends nothing; the hosted providers in use and the web
   * services are asked when those change, when a request cannot get through, and every half
   * minute while either does not answer.
   */
  watchNetwork() {
    if (this.#networkWatch) return
    let addresses = interfaceAddresses()
    let ticks = 0
    this.#networkWatch = setInterval(() => {
      const next = interfaceAddresses()
      ticks += 1
      const unreachable = this.#offline || this.#webOffline
      if (next !== addresses || (unreachable && ticks % OFFLINE_RECHECK_TICKS === 0))
        void this.checkNetwork()
      addresses = next
    }, NETWORK_POLL_MS)
    this.#networkWatch.unref()
    void this.checkNetwork()
  }

  /**
   * Asks the hosted providers the sessions use, and the web services, whether they answer, then
   * puts every idle session where that allows: on an on-device model while no provider does, back
   * on its own once one does. Turns offer the web tools only while Exa or Parallel answers. Never
   * rejects: a check that could not finish waits for the next one.
   */
  checkNetwork() {
    return this.#serialNetwork(async () => {
      const providers = new Set(
        this.#runtimes.flatMap((runtime) => {
          const model = runtime.fallback?.from ?? runtime.selection?.model
          return model && isHostedModel(model) ? [model.provider] : []
        }),
      )
      const [reachable, web] = await Promise.all([
        Promise.all([...providers].map(hostedProviderReachable)),
        this.webClient.reachable(),
      ])
      this.#webOffline = !web
      const offline = providers.size > 0 && !reachable.some(Boolean)
      if (offline !== this.#offline) {
        this.#offline = offline
        this.models.setOffline(offline)
        if (!offline) {
          // A session told nothing could take over hears that it is over; one that moved is told
          // as it moves back.
          for (const runtime of this.#runtimes)
            if (this.#stranded.has(runtime))
              runtime.transcript.addNotice("Hosted models are reachable again", "online")
          this.#stranded = new WeakSet()
        }
        this.#notify({ type: "status" })
      }
      for (const runtime of [...this.#runtimes]) await this.#followNetwork(runtime)
      // Online, the runtime of the model a session would move to offline installs in the
      // background, since none can download then; a failure waits for the next check.
      if (offline || !providers.size || this.settings.offlineFallback === false || this.#preparing)
        return
      const preparing = new AbortController()
      this.#preparing = preparing
      void this.#onDevice()
        .then(async ([first]) => {
          const start = first?.start
          if (start && !(await this.models.llama.runtimeInstalled(start.hardware)))
            await this.models.llama.installRuntime(start.hardware, preparing.signal)
        })
        .catch(() => {})
        .finally(() => {
          this.#preparing = undefined
        })
    }).catch(() => {})
  }

  /**
   * What could take over while offline, best first: models on a running oMLX or custom server,
   * else downloaded managed-local models this machine can run, the last on-device model selected
   * leading. A managed-local one carries what its runtime is resolved from.
   */
  async #onDevice(): Promise<
    { model: CatalogModel; start?: { spec: LocalModelSpec; hardware: HardwareProbe } }[]
  > {
    const lastFirst = <T extends CatalogModel>(models: T[]) => {
      const last = models.filter(
        (model) => modelKey(model.provider, model.id) === this.settings.lastLocalModel,
      )
      return [...last, ...models.filter((model) => !last.includes(model))]
    }
    const servers = Object.values(await this.models.discoverServers()).flat()
    if (servers.length) return lastFirst(servers).map((model) => ({ model }))
    const hardware = await detectHardware()
    const local = (
      await listModelPickerItems({
        hardware,
        addedModels: this.models.added,
        llamaRelease: this.models.llama.release,
      })
    ).filter(
      (item): item is LocalPickerChoice =>
        item.kind === "model" && item.provider === "local" && item.downloaded && item.available,
    )
    return lastFirst(local).map((item) => {
      const spec = findLocalModel(item.id, this.models.added)
      if (!spec) throw new Error(`Unknown local model: ${item.id}`)
      return {
        model: toLocalCatalogModel(item),
        start: { spec: fitLocalModel(spec, hardware).model, hardware },
      }
    })
  }

  #serialNetwork<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#networkWork.then(work)
    this.#networkWork = result.catch(() => undefined)
    return result
  }

  /**
   * Puts a session where the network allows: on an on-device model while offline, when the
   * setting allows, and back on the hosted model it left once online, unless the user picked
   * another meanwhile. A busy session is left to catch up once idle.
   */
  async #followNetwork(runtime: SessionRuntime, inTurn = false, moving?: () => void) {
    if ((runtime.busy && !inTurn) || !this.#runtimes.includes(runtime)) return false
    const { fallback } = runtime
    if (!this.#offline) {
      if (!fallback) return false
      runtime.fallback = undefined
      const current = runtime.selection?.model
      if (current?.provider !== fallback.to.provider || current.id !== fallback.to.id) {
        this.#notify({ type: "status" })
        return false
      }
      const { from } = fallback
      const result = await this.selectModel(from, { runtime, persist: async () => {} })
      runtime.transcript.addNotice(
        result.ok
          ? `Switched back to ${from.displayName}`
          : `${from.displayName} could not be restored: ${result.reason}`,
        "online",
      )
      this.#notify({ type: "status" })
      return result.ok
    }
    const from = runtime.selection?.model
    if (fallback || !from || !isHostedModel(from) || this.settings.offlineFallback === false)
      return false
    // Offline, a downloaded model starts only on a runtime already installed: none downloads.
    const candidates = await this.#onDevice()
    const startable: CatalogModel[] = []
    for (const { model, start } of candidates)
      if (!start || (await this.models.llama.runtimeInstalled(start.hardware)))
        startable.push(model)
    // One whose window holds the conversation keeps it whole; any other compacts it to fit, and
    // the summary is what the hosted model continues from once back.
    const tokens = this.contextTokens(undefined, runtime)
    const to =
      startable.find((model) => tokens < this.models.autoCompactAtTokens(model)) ?? startable[0]
    // Why nothing took over is told once each time offline, as soon as the session has a
    // conversation to tell it in; the move is tried at every check.
    const { transcript } = runtime
    if (!to) {
      const text = candidates.length
        ? "Downloaded models need their llama.cpp runtime, which downloads next time you're online"
        : "No model on this machine can take over. " +
          "Download one from the model picker to keep working offline"
      if (!this.#stranded.has(runtime) && transcript.addNotice(text, "offline") !== undefined)
        this.#stranded.add(runtime)
      return false
    }
    // A model can take a while to load, so the move is told as it starts and the notice then says
    // how it went; after a failed start, retries this time offline go untold until one works.
    const where = isServerProvider(to.provider) ? SERVER_INFO[to.provider].name : "this machine"
    const notice = this.#stranded.has(runtime)
      ? undefined
      : transcript.addNotice(`Starting ${to.displayName} on ${where}…`, "offline")
    moving?.()
    const result = await this.selectModel(to, { runtime, persist: async () => {}, inTurn })
    if (!result.ok) {
      if (notice === undefined) return false
      const text = `${to.displayName} could not start: ${result.reason}`
      transcript.updateEntry(notice, { text })
      this.#stranded.add(runtime)
      return false
    }
    runtime.fallback = { from, to }
    const text = `Switched to ${to.displayName} on ${where}`
    if (notice === undefined) transcript.addNotice(text, "offline")
    else transcript.updateEntry(notice, { text })
    this.#notify({ type: "status" })
    return true
  }

  /**
   * Rereads the skills on disk for every open folder, and the instruction files too when asked;
   * conversations pick them up next turn.
   */
  async reloadSkills(instructions = false) {
    const otherAgents = this.settings.otherAgents ?? true
    for (const loading of this.#workspaces.values()) {
      const workspace = await loading
      workspace.skills = await loadSkillCatalog(workspace.cwd, { otherAgents })
      workspace.memory = await memoryIndex(workspace.cwd)
      if (instructions)
        workspace.projectContext = await Workspace.context(workspace.cwd, otherAgents)
    }
  }

  /** Keeps a skill loaded but out of the model's offer, from the next turn on, or back in. */
  setSkillHidden(name: string, hidden: boolean) {
    return this.#setListed("hiddenSkills", [name], hidden)
  }

  /** The skills reread from disk as the pickers list them, each with where it comes from. */
  async listSkills(manager: SkillManager): Promise<SkillsSummary> {
    await this.reloadSkills()
    const sources = await manager.list()
    const managed = new Map(
      sources.flatMap((source) => source.skills.map((skill) => [skill.name, source.id] as const)),
    )
    return {
      skills: this.skills.skills.map((skill) => {
        const collection = managed.get(skill.name)
        return {
          name: skill.name,
          description: skill.description,
          hidden: this.settings.hiddenSkills?.includes(skill.name) ?? false,
          modelInvocable: skill.modelInvocable,
          userInvocable: skill.userInvocable,
          // Personal: from the home folder, Otis' own or another agent's; project: from a folder
          // on the way to the workspace.
          origin: collection
            ? { collection }
            : skill.bundled
              ? "bundled"
              : skill.root.startsWith(`${homedir()}${sep}`) &&
                  !skill.root.startsWith(`${this.cwd}${sep}`)
                ? "personal"
                : "project",
        }
      }),
      sources,
      problems: this.skills.problems,
    }
  }

  /** The sessions open in this process; `shown` are on screen, the focused one alone by default. */
  openSessions(shown: readonly SessionRuntime[] = [this.#focused]): OpenSession[] {
    return this.#runtimes.flatMap((runtime) => {
      const { current, currentDirName } = runtime.sessions
      if (!current || !currentDirName) return []
      return [
        {
          id: current.id,
          dirName: currentDirName,
          shown: shown.includes(runtime),
          working: runtime.busy,
          unseen: runtime.unseen,
        },
      ]
    })
  }

  /**
   * Why a prompt cannot be admitted to a runtime right now. Model switching and prompt admission
   * are mutually exclusive: preparation may stop the server the prompt would run on, and the busy
   * window alone does not cover the asynchronous selection span.
   */
  admissionGate(runtime = this.#focused): string | undefined {
    const extra = this.extraGate?.()
    if (extra) return extra
    if (runtime.readOnly) return "Locate the working folder to continue this session."
    if (runtime.modelState === "starting") return MODEL_STARTING
    // A switch may stop the managed server or reconnect a user-managed one, and always changes
    // the session that asked for it; a hosted session with its client is otherwise unaffected.
    const hosted = isHostedProvider(runtime.selection?.model.provider)
    if (this.models.selecting && (!hosted || !runtime.client || this.#switching.has(runtime)))
      return MODEL_SWITCHING
    if (runtime.client) return undefined
    return runtime.modelError ?? NO_MODEL
  }

  /**
   * Fan-in of model, session, transcript, and conversation changes. Returns an unsubscribe
   * function.
   */
  subscribe(listener: (event: AppEvent) => void) {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  #notify(event: AppEventBody, runtime = this.#focused.id) {
    for (const listener of this.#listeners) listener({ ...event, runtime })
  }

  /**
   * Opens a session in this process: focuses the runtime that already has it, refuses one another
   * process holds, and otherwise loads it — into the focused runtime when that one is idle and in
   * the session's folder, else into a new runtime that takes focus. Never refused for being busy.
   * `cwd` names the session's folder when it is not the focused one.
   */
  async openSession(
    sessionId: string,
    storage?: { directory?: string; cwd?: string },
  ): Promise<"focused" | "opened" | "locked"> {
    const open = this.#runtimes.find((runtime) =>
      runtime.sessions.isCurrent(sessionId, storage?.directory),
    )
    if (open) {
      this.focus(open)
      return "focused"
    }
    const workspace = storage?.cwd ? await this.workspace(storage.cwd) : this.#focused.workspace
    const reuse = !this.#focused.busy && this.#focused.workspace === workspace
    const runtime = reuse ? this.#focused : this.#createRuntime(workspace)
    let result: "noop" | "loaded" | "locked" | undefined
    try {
      result = await runtime.sessions.select(sessionId, storage?.directory)
    } finally {
      if (result !== "loaded" && runtime !== this.#focused) await runtime.dispose()
    }
    if (result !== "loaded") return result === "locked" ? "locked" : "focused"
    runtime.readOnly = undefined
    if (runtime !== this.#focused) {
      this.#runtimes.push(runtime)
      this.focus(runtime)
    }
    return "opened"
  }

  /**
   * Opens a session in a runtime that does not take focus, for placing beside the focused one:
   * the runtime already holding it, else a new one in the session's folder (the focused one's by
   * default). Refused sessions leave nothing behind.
   */
  async openBeside(
    sessionId: string,
    storage?: { directory?: string; cwd?: string },
  ): Promise<SessionRuntime | "locked" | undefined> {
    const open = this.#runtimes.find((runtime) =>
      runtime.sessions.isCurrent(sessionId, storage?.directory),
    )
    if (open) return open
    // Opening creates what is missing; a session deleted since is not brought back empty.
    const where = { cwd: storage?.cwd ?? this.cwd, directory: storage?.directory }
    if (!(await stat(sessionFile(where, sessionId)).catch(() => undefined))) return undefined
    const workspace = storage?.cwd ? await this.workspace(storage.cwd) : this.#focused.workspace
    const runtime = this.#createRuntime(workspace)
    if ((await runtime.sessions.select(sessionId, storage?.directory)) !== "loaded") {
      await runtime.dispose()
      return "locked"
    }
    this.#runtimes.push(runtime)
    this.#notify({ type: "status" })
    return runtime
  }

  /** A fresh session: the focused runtime resets in place when idle, else a new one takes focus. */
  openNew(): SessionRuntime {
    if (this.#focused.busy) {
      const runtime = this.addRuntime()
      this.focus(runtime)
      return runtime
    }
    this.#focused.sessions.startNew()
    this.#focused.readOnly = undefined
    return this.#focused
  }

  /**
   * A fresh, unfocused runtime in a folder (the focused one's by default); the caller
   * places it.
   */
  addRuntime(workspace = this.#focused.workspace, permissionMode?: PermissionMode): SessionRuntime {
    const runtime = this.#createRuntime(workspace, permissionMode)
    this.#runtimes.push(runtime)
    return runtime
  }

  /**
   * A fresh session in a folder: the focused runtime resets in place when it is idle and already
   * there, else a new runtime in that folder takes focus. The caller decides what becomes of the
   * runtime it left.
   */
  async openFolder(path: string): Promise<SessionRuntime> {
    const workspace = await this.workspace(path)
    if (workspace === this.#focused.workspace) return this.openNew()
    const runtime = this.addRuntime(workspace)
    this.focus(runtime)
    return runtime
  }

  /** Shows a runtime: its transcript replaces the view and its completion is seen. */
  focus(runtime: SessionRuntime) {
    runtime.unseen = false
    runtime.failed = false
    if (runtime === this.#focused) return
    this.#focused = runtime
    this.#notify({ type: "transcript", change: { op: "reset" } }, runtime.id)
    this.#notify({ type: "status" }, runtime.id)
  }

  /** A runtime the interface no longer shows, with no session and no work, has nothing to keep. */
  closeIfEmpty(runtime: SessionRuntime) {
    if (!runtime.busy && !runtime.sessions.current) void this.closeRuntime(runtime)
  }

  /** Refused while the runtime is mid-turn. Closing the last runtime leaves a fresh empty one. */
  async closeRuntime(runtime: SessionRuntime): Promise<"closed" | "working"> {
    if (runtime.busy) return "working"
    const index = this.#runtimes.indexOf(runtime)
    if (index < 0) throw new Error("That session runtime is not open.")
    this.#runtimes.splice(index, 1)
    if (this.#runtimes.length === 0) this.#runtimes.push(this.#createRuntime(runtime.workspace))
    if (runtime === this.#focused)
      this.focus(this.#runtimes[Math.min(index, this.#runtimes.length - 1)])
    else this.#notify({ type: "status" })
    // A folder's loaded state leaves with its last session; the home folder stays for the next.
    const { cwd } = runtime.workspace
    if (cwd !== this.cwd && !this.#runtimes.some((open) => open.workspace.cwd === cwd))
      this.#workspaces.delete(cwd)
    await runtime.dispose()
    return "closed"
  }

  /**
   * Deletes a stored session. Refused while a runtime holding it is mid-turn; an idle runtime
   * holding it closes first (the focused one resets in place, as a fresh session).
   */
  async deleteSession(
    sessionId: string,
    storage?: { directory: string },
  ): Promise<"deleted" | "working" | "locked"> {
    const open = this.#runtimes.find((runtime) =>
      runtime.sessions.isCurrent(sessionId, storage?.directory),
    )
    if (open?.busy) return "working"
    if (open && open !== this.#focused) await this.closeRuntime(open)
    const runtime = this.#focused
    const result = await runtime.sessions.delete(sessionId, storage)
    if (result === "busy") return "working"
    if (result === "deleted" && !runtime.sessions.current) runtime.readOnly = undefined
    // A deleted session's pin goes with it.
    const dirName = storage ? basename(storage.directory) : runtime.workspace.dirName
    if (result === "deleted" && this.pinnedSessions.has(sessionPinKey(sessionId, dirName)))
      await this.pinSession(sessionId, dirName, false)
    return result
  }

  /**
   * Branches a stored session at the end of one of its turns (its last by default) into a new
   * session in the same store, and opens the branch where `openSession` would.
   */
  async forkSession(
    sessionId: string,
    storage?: { directory?: string; cwd?: string },
    throughSeq?: number,
  ): Promise<{ id: string; result: "focused" | "opened" | "locked" }> {
    const cwd = storage?.cwd ?? this.#focused.workspace.cwd
    const id = await forkSession({ cwd, directory: storage?.directory, sessionId }, throughSeq)
    return { id, result: await this.openSession(id, storage) }
  }

  /** Compacts a runtime's context; returns the reason when it is mid-turn. */
  async compact(instructions?: string, runtime = this.#focused): Promise<string | undefined> {
    if (runtime.busy) return SESSION_REASONS.working
    await runtime.conversation.compact(instructions, this.contextEstimator(runtime))
    return undefined
  }

  status(): AppStatus {
    const { models, sessions, conversation } = this
    const selection = this.#focused.selection
    const model = selection?.model
    return {
      busy: conversation.busy,
      phase: conversation.phase,
      speed: conversation.speed,
      usage: sessions.current?.usage() ?? null,
      model: model
        ? {
            id: model.id,
            provider: model.provider,
            supportsImageInput: selection?.supportsImageInput === true,
            displayName: model.displayName,
          }
        : null,
      modelState: this.#focused.modelState,
      modelError: this.#focused.modelError,
      modelLoad: models.load ?? null,
      modelDownloads: Object.fromEntries(
        [...this.#downloads].map(([id, download]) => [id, download.status]),
      ),
      offline: this.#offline
        ? { returnsTo: this.#focused.fallback?.from.displayName ?? null }
        : null,
      session: sessions.current ? { id: sessions.current.id, title: sessions.activeLabel() } : null,
      diffs: sessions.diffs,
      contextTokens: this.contextTokens(),
      contextLimit: models.autoCompactAtTokens(model),
      permission: this.permissions.current,
      permissionQueue: Math.max(0, this.permissions.pending.length - 1),
      localThinking: models.thinkingState(model),
      permissionMode: this.permissionMode,
      hostedConfigured: this.hostedConfigured(),
      hiddenModels: [...(this.settings.hiddenModels ?? [])],
      favoriteModels: [...(this.settings.favoriteModels ?? [])],
      primeTeamId: models.primeTeamId ?? null,
      pairEndpoints: { ...this.pairEndpoints },
      servers: Object.fromEntries(
        Object.entries(models.servers).map(([provider, { apiKey, ...server }]) => [
          provider,
          { ...server, hasApiKey: Boolean(apiKey) },
        ]),
      ),
      subagents: this.subagents.all.map((trace) => ({
        toolCallId: trace.toolCallId,
        title: trace.title,
        status: trace.status,
        ...(trace.durationMs === undefined ? {} : { durationMs: trace.durationMs }),
        tools: trace.transcript.entries.filter((entry) => entry.kind === "tool").length,
      })),
      runtimes: this.#runtimes.map((runtime) => {
        const { current, currentDirName } = runtime.sessions
        return {
          runtime: runtime.id,
          session:
            current && currentDirName
              ? { id: current.id, title: runtime.sessions.activeLabel(), dirName: currentDirName }
              : null,
          workspace: { label: this.labelFor(runtime.workspace), path: runtime.workspace.cwd },
          focused: runtime === this.#focused,
          busy: runtime.busy,
          unseen: runtime.unseen,
          failed: runtime.failed,
          diffs: runtime.sessions.diffs,
          contextTokens: this.contextTokens(undefined, runtime),
        }
      }),
      working: this.#runtimes.filter((runtime) => runtime !== this.#focused && runtime.busy).length,
    }
  }

  /** Thinking effort is per local model, so every session on it changes together. */
  async setLocalThinking(model: string, level: string) {
    const local = this.#runtimes.filter((runtime) => runtime.selection?.model.provider === "local")
    if (local.some((runtime) => runtime.busy))
      throw new Error("Finish the current work before changing thinking effort.")
    if (!local.some((runtime) => runtime.selection?.model.id === model))
      throw new Error("The selected local model has changed.")
    const preferences = await saveLocalThinking(model, level)
    this.settings.localThinking = preferences
    this.models.localThinking = preferences
    for (const runtime of local) runtime.transcript.invalidateContext()
  }

  /** Applies and persists the permission behavior for subsequent tool calls. */
  async setPermissionMode(mode: PermissionMode) {
    this.permissionMode = mode
    this.settings.permissions = {
      defaultMode: mode,
      rules: [...(this.settings.permissions?.rules ?? [])],
    }
    this.#notify({ type: "status" })
    await savePermissionMode(mode)
  }

  createPermissionPolicy(workspace = this.#focused.workspace, mode = this.permissionMode) {
    return createPermissionPolicy({
      cwd: workspace.cwd,
      mode,
      rules: [...this.#settingsRules, ...workspace.rules],
    })
  }

  /**
   * The estimator for a runtime's requests. Building one renders the system prompt and tokenizes
   * it with the tool schemas, so it is kept until the workspace, its skills, or the provider
   * changes; every status read asks for it.
   */
  contextEstimator(runtime = this.#focused) {
    const { workspace } = runtime
    const provider = runtime.selection?.model.provider ?? "fireworks"
    const memo = runtime.estimator
    if (
      memo?.workspace === workspace &&
      memo.skills === workspace.skills &&
      memo.memory === workspace.memory &&
      memo.provider === provider
    )
      return memo.estimate
    const { projectContext, skills, memory } = workspace
    const tools = providerTools(provider).filter(
      (tool) => tool.name !== "skill" || skills.skills.length > 0,
    )
    const estimate = requestContextEstimator({
      tools,
      projectContext,
      memory,
      skills: tools.some((tool) => tool.name === "skill") ? skills.skills : [],
      outputCapabilities: this.outputCapabilities,
    })
    runtime.estimator = { workspace, skills, memory, provider, estimate }
    return estimate
  }

  contextTokens(pendingInput?: UserChatMessage, runtime = this.#focused) {
    const estimate = this.contextEstimator(runtime)
    const { transcript } = runtime
    const tokens =
      transcript.contextTokens(runtime.selection?.client) ?? transcript.estimateHistory(estimate)
    return pendingInput ? tokens + estimate([pendingInput]) - estimate([]) : tokens
  }

  /**
   * The prompt for one submission: attachments validated on their own and, together with the
   * images already in the conversation, against the model. An image capability the saved
   * selection predates is resolved once from the hosted catalog and remembered.
   */
  async buildPrompt(
    text: string,
    attachments: readonly AttachmentContentPart[],
    options: { history?: readonly ChatMessage[]; signal?: AbortSignal } = {},
  ): Promise<UserChatMessage> {
    validateAttachments(attachments)
    // `/name arguments` runs a skill the user may invoke: the model gets its instructions, the
    // transcript the command. Any other slash text is the user's own words.
    const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/u.exec(text.trim())
    const skill = match && this.offeredSkills.byName.get(match[1])
    const message: UserChatMessage =
      match && skill?.userInvocable
        ? {
            role: "user",
            content: [
              ...attachments,
              {
                type: "skill",
                name: skill.name,
                arguments: match[2]?.trim() ?? "",
                instructions: await skillInstructions(skill),
              },
            ],
          }
        : createUserMessage(text, attachments)
    const images = imageAttachmentsFromMessages([
      ...(options.history ?? this.transcript.history),
      message,
    ])
    if (images.length === 0) return message
    validateImageAttachments(images)
    await this.ensureImageSupport(options.signal)
    return message
  }

  /**
   * Throws unless the selected model takes images. Local models answer from the catalog spec;
   * a hosted model whose saved selection predates the capability is looked up once and its
   * serving entry persisted. Server-discovered models (PAIR, user-managed) answer from their
   * discovery.
   */
  async ensureImageSupport(signal?: AbortSignal): Promise<void> {
    const runtime = this.#focused
    const selection = runtime.selection
    if (!selection) throw new Error("Select a model first.")
    if (selection.supportsImageInput === true) return
    const { model } = selection
    const unsupported = () =>
      new Error(`${model.displayName} does not support image input. Choose a vision model.`)
    if (selection.supportsImageInput === false) throw unsupported()
    const apiKey = isHostedModel(model) ? this.hostedApiKeys[model.provider] : undefined
    if (!isHostedModel(model) || !apiKey) {
      selection.supportsImageInput =
        model.provider === "local" &&
        findLocalModel(model.id, this.models.added)?.supportsImageInput === true
      this.#notify({ type: "status" })
      if (!selection.supportsImageInput) throw unsupported()
      return
    }
    if (this.#imageSupport?.modelId !== model.id) {
      const promise = (async () => {
        const listed = await resolveHostedModel(model.provider, apiKey, model.id, signal)
        if (runtime.selection !== selection)
          throw new Error("The selected model changed while checking image support.")
        selection.supportsImageInput = listed.supportsImageInput
        await saveSelectedModel(listed)
        this.#notify({ type: "status" })
      })().finally(() => {
        if (this.#imageSupport?.promise === promise) this.#imageSupport = undefined
      })
      this.#imageSupport = { modelId: model.id, promise }
    }
    await this.#imageSupport.promise
    if (!selection.supportsImageInput) throw unsupported()
  }

  hasConfiguredSelection() {
    const model = this.#focused.selection?.model
    return Boolean(
      model &&
        ((isHostedModel(model) && this.hostedApiKeys[model.provider]) ||
          model.provider === "local" ||
          (isServerProvider(model.provider) && this.models.servers[model.provider]) ||
          (model.provider === "pair" && pairEndpointForEngine(this.pairEndpoints, model.engine))),
    )
  }

  /** The focused session's model, for adapters that show one. */
  get selection() {
    return this.#focused.selection
  }

  /** Connects a model outright for the focused session, outside the selection queue. */
  async connectModel(options: Parameters<ModelHost["connect"]>[0]) {
    const selection = await this.models.connect(options)
    this.#focused.selection = selection
    return selection
  }

  /**
   * Probes and persists local servers, refreshing the active PAIR or server client onto the new
   * endpoints. A selection whose server no longer answers is invalidated and reported as failed.
   */
  async connectLocalServers(input: LocalServerInputs, options: LocalServerDiscoveryOptions = {}) {
    if (this.anyBusy) throw new Error("Wait for the current turn before changing local servers.")
    try {
      return await this.#connectLocalServers(input, options)
    } catch (error) {
      if (this.#runtimes.some((runtime) => runtime.selection && !runtime.client))
        this.models.setState("failed", describeError(error))
      throw error
    }
  }

  async #connectLocalServers(input: LocalServerInputs, options: LocalServerDiscoveryOptions) {
    const models = this.models
    const connection = await models.enqueueSelection(async (signal) => {
      const combined = options.signal ? AbortSignal.any([signal, options.signal]) : signal
      const servers = await prepareLocalServers(input, models.servers, {
        ...options,
        signal: combined,
      })
      combined.throwIfAborted()
      // The sessions on a user-managed server follow its refreshed endpoints and models.
      const served = this.#runtimes.flatMap((runtime) => {
        const selection = runtime.selection
        const provider = selection?.model.provider
        return selection && (provider === "pair" || isServerProvider(provider))
          ? [{ runtime, selection }]
          : []
      })
      const refreshedServerModel = (model: CatalogModel) =>
        isServerCatalogModel(model)
          ? servers.serverModels[model.provider]?.find((entry) => entry.id === model.id)
          : undefined
      for (const { runtime, selection } of served) {
        const refreshed = refreshedServerModel(selection.model)
        if (!refreshed) continue
        try {
          requireLocalContextLength(refreshed.contextLength, SERVER_INFO[refreshed.provider].name)
        } catch (error) {
          // A refreshed limit invalidates the existing client only when it describes the same
          // server.
          if (refreshed.baseURL === models.servers[refreshed.provider]?.baseURL) {
            runtime.selection = { ...selection, client: undefined }
            runtime.transcript.invalidateContext()
          }
          throw error
        }
      }
      await saveLocalServers({ pairEndpoints: servers.pairEndpoints, ...servers.servers })
      this.pairEndpoints = servers.pairEndpoints
      models.servers = servers.servers
      for (const { runtime, selection } of served) {
        const { model } = selection
        const refreshed =
          model.provider === "pair"
            ? servers.pairModels.find(
                (entry) => entry.id === model.id && entry.engine === model.engine,
              )
            : refreshedServerModel(model)
        const client =
          refreshed?.provider === "pair"
            ? createPairClient({
                baseURL: refreshed.baseURL,
                model: model.id,
                engine: refreshed.engine,
              })
            : refreshed
              ? models.serverClient(refreshed.provider, model.id, refreshed.baseURL)
              : undefined
        runtime.selection = {
          model: refreshed ?? model,
          supportsImageInput: refreshed?.supportsImageInput ?? selection.supportsImageInput,
          client,
        }
      }
      if (served.some(({ runtime }) => !runtime.client)) {
        models.setState(
          "failed",
          "The local model server for the selected model is no longer available. Reconnect or choose another model.",
        )
      }
      for (const runtime of this.#runtimes) runtime.transcript.invalidateContext()
      return servers
    })
    if (!connection) throw new Error("The connection was cancelled.")
    return connection
  }

  /**
   * Activates the saved selection through the selection queue: a model picked while the saved one
   * is still loading supersedes startup, so its late commit can never reactivate the old model
   * over the new one. Fireworks and PAIR clients already exist from `savedSelection`; a
   * saved local model still needs its managed llama-server started before any conversation can
   * run, and a saved oMLX model its server reached. Throws with the serving error when startup
   * fails and marks the host failed. Once startup is over, however it went, the host no longer
   * reads as starting; a failure keeps its message. The previous selection is left untouched.
   */
  async startSavedSelection(
    options: { signal?: AbortSignal; isExiting?: () => boolean } = {},
  ): Promise<"ready" | "unconfigured" | "superseded"> {
    const models = this.models
    const runtime = this.#focused
    try {
      if (runtime.client) return "ready"
      if (!runtime.selection) return "unconfigured"
      const result = await models.enqueueSelection(async (queued) => {
        const signal = options.signal ? AbortSignal.any([queued, options.signal]) : queued
        const superseded = () => signal.aborted || options.isExiting?.() === true
        let result: "ready" | "unconfigured"
        try {
          result = await this.#startSavedSelection(runtime, signal, options.isExiting)
        } catch (error) {
          if (queued.aborted) return "superseded" as const
          if (superseded() || isAbortError(error)) throw error
          models.setLoad(undefined)
          models.setState("failed", describeError(error))
          throw error
        }
        if (!superseded()) models.setLoad(undefined)
        return result
      })
      return result ?? "superseded"
    } finally {
      if (models.state === "starting") models.setState("unconfigured")
    }
  }

  async #startSavedSelection(
    runtime: SessionRuntime,
    signal: AbortSignal,
    isExiting?: () => boolean,
  ): Promise<"ready" | "unconfigured"> {
    const models = this.models
    if (runtime.client) return "ready"
    const model = runtime.selection?.model
    if (!model) return "unconfigured"
    if (isServerCatalogModel(model)) {
      runtime.selection = await models.connect({
        provider: model.provider,
        modelId: model.id,
        signal,
      })
      return "ready"
    }
    if (model.provider !== "local") return "unconfigured"
    const prepared = await models.prepare(model, {
      hostedApiKeys: this.hostedApiKeys,
      signal,
      isExiting,
      onLocalProgress: (progress) => {
        models.setLoad({ modelId: model.id, status: localLoadStatus(progress) })
      },
    })
    if (signal.aborted) {
      await prepared.rollback({ restorePrevious: false })
      signal.throwIfAborted()
    }
    prepared.commit()
    return "ready"
  }

  /**
   * Cancels an in-flight selection and waits for it to settle. A selection aborted before it
   * started never ran its own cleanup, so a stale progress row is cleared here; cancelling the
   * saved model's startup leaves nothing to serve prompts, so it surfaces as a failed start and
   * the picker's active row becomes a real retry instead of a dead shortcut.
   */
  async cancelModelSelection() {
    const models = this.models
    models.cancelSelection()
    await models.waitForSelection()
    if (models.load?.status.kind === "progress") models.setLoad(undefined)
    if (models.state === "starting") models.setState("failed", MODEL_START_CANCELLED)
  }

  /**
   * Switches the selected model. The request joins the selection queue in click order (a newer
   * request supersedes one in flight), is prepared, persisted, and committed as one transaction,
   * and reports progress and failure on its picker row. A row that is already active with a live
   * client is a no-op; without a client it is a failed start and selecting it prepares again.
   */
  async selectModel(
    target: ModelPickerChoice | CatalogModel,
    options: SelectModelOptions = {},
  ): Promise<SelectionResult> {
    const runtime = options.runtime ?? this.#focused
    const refusal = this.#switchRefusal(runtime, target.provider, options.inTurn)
    if (refusal) return refusal
    const models = this.models
    const choice = "kind" in target ? target : undefined
    if (choice && !isSelectablePickerItem(choice)) {
      const label = "availabilityLabel" in choice ? choice.availabilityLabel : undefined
      return { ok: false, reason: label ?? "This model is not available on this machine." }
    }
    this.#switching.add(runtime)
    const selection = await models
      .enqueueSelection(async (queued): Promise<SelectionResult> => {
        const signal = options.signal ? AbortSignal.any([queued, options.signal]) : queued
        if (signal.aborted) return SUPERSEDED
        const current = runtime.selection?.model
        const active = choice
          ? choice.active
          : current?.id === target.id && current.provider === target.provider
        // A managed server that died since it was ready must be restarted, not shortcut.
        const serving = target.provider !== "local" || models.llama.alive
        if (active && runtime.client && serving && !isServerProvider(target.provider))
          return { ok: true }
        // Defense in depth: no session a switch affects can start a turn while one is queued, so
        // running work here means a turn outlived the entry check.
        const refusal = this.#switchRefusal(runtime, target.provider, options.inTurn)
        if (refusal) return refusal
        const selected: CatalogModel = !choice
          ? target
          : choice.provider === "local"
            ? toLocalCatalogModel(choice)
            : choice.provider === "pair"
              ? toPairCatalogModel(choice)
              : isServerPickerChoice(choice)
                ? toServerCatalogModel(choice)
                : hostedCatalogModel(choice)
        const unsavedKey =
          options.hostedApiKey && isHostedModel(selected)
            ? { [selected.provider]: options.hostedApiKey }
            : {}
        try {
          runtime.selection = await models.persistSelection(selected, {
            signal,
            hostedApiKeys: { ...this.hostedApiKeys, ...unsavedKey },
            keepLocal: this.#localElsewhere(runtime),
            persist: options.persist ?? ((serving) => saveSelectedModel(serving)),
            // The picker row's key, under which the selection reports its load progress.
            loadKey:
              selected.provider === "pair"
                ? pairModelKey(selected)
                : modelKey(selected.provider, selected.id),
          })
        } catch (error) {
          if (signal.aborted || isAbortError(error)) return CANCELLED
          return { ok: false, reason: describeError(error) }
        }
        Object.assign(this.hostedApiKeys, unsavedKey)
        runtime.conversation.clearSpeed()
        this.#notify({ type: "status" })
        return { ok: true }
      })
      .finally(() => this.#switching.delete(runtime))
    return selection ?? SUPERSEDED
  }

  /** Sessions other than `runtime` that run on the managed server. */
  #localElsewhere(runtime: SessionRuntime) {
    return this.#runtimes.some(
      (other) => other !== runtime && other.selection?.model.provider === "local",
    )
  }

  /**
   * A switch is refused while its session works, and a switch of the managed server while any
   * session on it works, since the server restart would cut those turns off.
   */
  #switchRefusal(
    runtime: SessionRuntime,
    provider: ModelProvider,
    inTurn = false,
  ): SelectionResult | undefined {
    const restartsServer =
      provider === "local" ||
      (runtime.selection?.model.provider === "local" && !this.#localElsewhere(runtime))
    const affected = restartsServer
      ? this.#runtimes.filter(
          (other) => other === runtime || other.selection?.model.provider === "local",
        )
      : [runtime]
    if (this.#deleting || affected.some((other) => other.busy && !(inTurn && other === runtime)))
      return { ok: false, reason: "Finish the current work before switching models." }
    return undefined
  }

  /**
   * Semantic zoom on an answer of `runtime`'s session, written by its own model outside the
   * conversation, which neither sees nor keeps it; its usage counts toward the session. The model
   * reads the whole answer as it was given, which already fit its context, and the start of the
   * question it replies to.
   */
  async #zoomText(runtime: SessionRuntime, entry: TranscriptEntry, request: ZoomRequest) {
    const client = runtime.client
    if (!client) return { ok: false as const, reason: "The model is not ready." }
    const session = runtime.sessions.current
    const entries = runtime.transcript.entries
    const question = entries
      .slice(0, entries.indexOf(entry))
      .findLast((row) => row.kind === "message" && row.speaker === "You")
    const context = `${
      question ? `Question:\n${(question.messageText ?? question.text).slice(0, 2_000)}\n\n` : ""
    }Answer:\n${entry.text}`
    const prompt =
      request.kind === "answer"
        ? `Rewrite this answer ${ANSWER_ZOOM[request.level]}. Keep its facts, language and formatting style, and add nothing it would not stand behind.

${context}`
        : `${context}

Highlighted phrase: "${request.quote}"

Write the note in two to four sentences: what the phrase means in this answer, and anything it leaves vague, gets wrong, or leaves out. Bold the one or two terms that matter most, as Markdown; use no headings, lists, or quote of the phrase.`
    try {
      const text = await client.complete([{ role: "user", content: prompt }], {
        systemPrompt: ZOOM_SYSTEM_PROMPT,
        sessionId: session?.id,
        onUsage: async (usage) => {
          await session?.recordUsage(usage, "zoom")
        },
      })
      return text
        ? { ok: true as const, text }
        : { ok: false as const, reason: "The model wrote nothing." }
    } catch (error) {
      return { ok: false as const, reason: describeError(error) }
    }
  }

  /**
   * A margin note on a phrase of an answer in `runtimeId`'s session: it shows while the model
   * writes it, and is kept with the session once written.
   */
  async addNote(runtimeId: number, answer: AnswerAddress, quote: string) {
    const runtime = this.#runtimes.find((entry) => entry.id === runtimeId)
    if (!runtime?.transcript.answerAt(answer)) return
    const id = `note_${randomUUID()}`
    runtime.transcript.updateAnswer(answer, (entry) => ({
      notes: [...(entry.notes ?? []), { id, answer, quote }],
    }))
    await this.writeNote(runtimeId, id)
  }

  /**
   * Writes a note that has no text yet, a new one or one whose write failed, and keeps it with
   * the session once written, unless it was removed meanwhile.
   */
  async writeNote(runtimeId: number, noteId: string) {
    const runtime = this.#runtimes.find((entry) => entry.id === runtimeId)
    const entry = runtime?.transcript.entries.find((row) =>
      row.notes?.some((note) => note.id === noteId),
    )
    const answer = entry?.answer
    const note = entry?.notes?.find(({ id }) => id === noteId)
    if (!runtime || !entry || !answer || !note || note.text !== undefined) return
    const update = (change: Partial<TranscriptNote>) =>
      runtime.transcript.updateAnswer(answer, (row) => ({
        notes: row.notes?.map((each) => (each.id === noteId ? { ...each, ...change } : each)),
      }))
    update({ error: undefined })
    const result = await this.#zoomText(runtime, entry, { kind: "note", quote: note.quote })
    if (!result.ok) return update({ error: result.reason })
    update({ text: result.text })
    if (!runtime.transcript.answerAt(answer)?.notes?.some(({ id }) => id === noteId)) return
    await runtime.sessions.current?.saveNote({ ...note, text: result.text })
  }

  async removeNote(runtimeId: number, noteId: string) {
    const runtime = this.#runtimes.find((entry) => entry.id === runtimeId)
    const answer = runtime?.transcript.entries.find((row) =>
      row.notes?.some((note) => note.id === noteId),
    )?.answer
    if (!runtime || !answer) return
    runtime.transcript.updateAnswer(answer, (row) => ({
      notes: row.notes?.filter((note) => note.id !== noteId),
    }))
    await runtime.sessions.current?.removeNote(noteId)
  }

  /**
   * Shows an answer at `level`, from a sentence to a thorough account, its own length being 0. A
   * length not yet written is written first, and one written after another was asked for keeps
   * its text without taking the answer back to it. Each change is kept with the session.
   */
  async setAnswerLength(runtimeId: number, answer: AnswerAddress, level: AnswerLevel) {
    const runtime = this.#runtimes.find((entry) => entry.id === runtimeId)
    const entry = runtime?.transcript.answerAt(answer)
    if (!runtime || !entry) return
    const zoom = () => runtime.transcript.answerAt(answer)?.zoom ?? { level: 0 as const, texts: {} }
    const update = (change: (zoom: TranscriptZoom) => TranscriptZoom) =>
      runtime.transcript.updateAnswer(answer, () => ({ zoom: change(zoom()) }))
    const shown = ({ writing: _, error: __, ...rest }: TranscriptZoom) => ({ ...rest, level })
    // The session keeps each version once, as it is written, and every change of length.
    let texts: TranscriptZoom["texts"] = {}
    if (level === 0 || zoom().texts[level] !== undefined) update(shown)
    else {
      update((each) => ({ ...each, writing: level, error: undefined }))
      const result = await this.#zoomText(runtime, entry, { kind: "answer", level })
      update((each) => {
        const asked = each.writing === level
        if (!result.ok) return asked ? { ...each, writing: undefined, error: result.reason } : each
        const written = { ...each, texts: { ...each.texts, [level]: result.text } }
        return asked ? shown(written) : written
      })
      if (!result.ok) return
      texts = { [level]: result.text }
    }
    await runtime.sessions.current?.saveZoom({ answer, level: zoom().level, texts })
  }

  /**
   * Hides hosted or managed local models from the picker, or shows them again, in one save; the
   * active model stays listed.
   */
  async setModelsHidden(
    provider: HostedProvider | "local",
    ids: readonly string[],
    hidden: boolean,
  ) {
    await this.#setListed(
      "hiddenModels",
      ids.map((id) => modelKey(provider, id)),
      hidden,
    )
    this.#notify({ type: "status" })
  }

  /** Favorites a picker row, keyed by `pickerItemKey`, so it lists on top, or unfavorites it. */
  async setModelFavorite(key: string, favorite: boolean) {
    await this.#setListed("favoriteModels", [key], favorite)
    this.#notify({ type: "status" })
  }

  /** Adds entries to one of the saved settings lists or removes them; an emptied list clears. */
  async #setListed(field: SettingsList, entries: readonly string[], listed: boolean) {
    const values = new Set(this.settings[field] ?? [])
    for (const entry of entries) {
      if (listed) values.add(entry)
      else values.delete(entry)
    }
    const next = [...values]
    this.settings[field] = next.length ? next : undefined
    await saveSettingsList(field, next)
  }

  /** The user's name for the workspace, else its folder's. */
  labelFor(workspace: Workspace) {
    return this.projectNames[workspace.dirName] ?? workspace.label
  }

  /** What the user calls each workspace, by session store dir name. */
  get projectNames(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.settings.projects ?? {}).flatMap(([dirName, project]) =>
        project.name ? [[dirName, project.name]] : [],
      ),
    )
  }

  /** Names or pins a project, from now on; blank name and no pin drop the entry. */
  async setProject(dirName: string, project: ProjectSettings) {
    this.settings.projects = await saveProject(dirName, project)
    this.#notify({ type: "status" })
  }

  /** The sessions kept on the desktop's home screen, by `sessionPinKey`. */
  get pinnedSessions(): ReadonlySet<string> {
    return new Set(this.settings.pinnedSessions)
  }

  async pinSession(id: string, dirName: string, pinned: boolean) {
    this.settings.pinnedSessions = await saveSessionPin(id, dirName, pinned)
    this.#notify({ type: "status" })
  }

  /**
   * Writes a project's instructions into its session store; sessions open in that folder read
   * them next turn.
   */
  async writeProjectInstructions(sessionDir: string, text: string) {
    await writeProjectInstructions(sessionDir, text)
    const otherAgents = this.settings.otherAgents ?? true
    for (const loading of this.#workspaces.values()) {
      const workspace = await loading
      if (workspace.dirName === basename(sessionDir))
        workspace.projectContext = await Workspace.context(workspace.cwd, otherAgents)
    }
  }

  /** Bills Prime Intellect requests to `teamId`'s wallet (blank: the personal one) from now on. */
  async setPrimeTeamId(teamId: string) {
    const team = teamId.trim() || undefined
    await savePrimeTeamId(team)
    this.models.primeTeamId = team
    const apiKey = this.hostedApiKeys.primeintellect
    if (apiKey) this.#rebuildHostedClients("primeintellect", apiKey)
    this.#notify({ type: "status" })
  }

  /** Points every session on `provider` at a client built from the current key and team. */
  #rebuildHostedClients(provider: HostedProvider, apiKey: string) {
    for (const runtime of this.#runtimes) {
      const selection = runtime.selection
      if (selection?.model.provider === provider)
        runtime.selection = {
          ...selection,
          client: this.models.hostedClient(provider, apiKey, selection.model.id),
        }
    }
  }

  /** Which hosted providers have a key. */
  hostedConfigured(): Record<HostedProvider, boolean> {
    const configured = {} as Record<HostedProvider, boolean>
    for (const provider of HOSTED_PROVIDERS)
      configured[provider] = Boolean(this.hostedApiKeys[provider])
    return configured
  }

  /**
   * Validates a hosted provider's API key against its catalog, then persists and activates it: a
   * saved model of that provider waiting on a key becomes chat-ready the moment the key lands.
   * Returns the verified catalog. `list` is the desktop's catalog seam.
   */
  async setHostedApiKey(
    provider: HostedProvider,
    apiKey: string,
    options: { signal?: AbortSignal; list?: typeof listHostedModels } = {},
  ): Promise<HostedModel[]> {
    const key = apiKey.trim()
    if (!key) throw new Error(`${HOSTED_PROVIDER_INFO[provider].name} API key is required.`)
    const list = options.list ?? listHostedModels
    const catalog = await list(provider, key, { signal: options.signal })
    options.signal?.throwIfAborted()
    if (catalog.length === 0) throw new Error(NO_TOOL_MODELS)
    await saveHostedApiKey(provider, key)
    this.hostedApiKeys[provider] = key
    this.#rebuildHostedClients(provider, key)
    this.#notify({ type: "status" })
    return catalog
  }

  /**
   * Deletes a downloaded local model from the catalog, clearing the selection first when it is
   * active and restoring it if the removal fails. Runs inside the selection queue, so prompts are
   * refused meanwhile and shutdown waits for it; an open selection refuses the deletion instead of
   * being cancelled by it.
   */
  async deleteLocalModel(
    modelId: string,
  ): Promise<{ wasActive: boolean; remaining: LocalModelSpec[] }> {
    const models = this.models
    if (this.#deleting || this.anyBusy || models.selecting)
      throw new Error("Finish the current work before deleting a model.")
    const found = findLocalModel(modelId, models.added)
    if (!found) throw new Error("That model is not in the local catalog.")
    this.#deleting = true
    try {
      const deleted = await models.enqueueSelection(async () => {
        // A download in flight stops first, its files going with the rest; an update that
        // finished meanwhile is the model now.
        const download = this.#downloads.get(modelId)
        download?.abort.abort()
        await download?.done
        const spec = findLocalModel(modelId, models.added) ?? found
        const others = models.added.filter((model) => model.id !== modelId)
        const users = this.#runtimes.filter(
          (runtime) =>
            runtime.selection?.model.provider === "local" && runtime.selection.model.id === spec.id,
        )
        const active = users.length > 0
        const previousActive = models.activeLocal
        let settingsCleared = false
        try {
          const downloaded = await listDownloadedLocalModels(models.added)
          const deletingLast = downloaded.length === 1 && downloaded[0]?.id === spec.id
          if ((await loadLocalSettings()).model === spec.id) {
            await clearSelectedModel()
            settingsCleared = true
          }
          if (active || deletingLast) await models.stopLocal()
          await deleteLocalGguf(spec, undefined, others)
          if (download) await deleteLocalGguf(download.spec, undefined, others)
          this.#downloads.delete(modelId)
        } catch (error) {
          let failure = error
          if (settingsCleared) {
            try {
              await saveSelectedModel(catalogModelFromSpec(spec, previousActive?.contextLength))
              if (previousActive) await models.restorePrevious(previousActive)
            } catch (rollbackError) {
              failure = new AggregateError(
                [error, rollbackError],
                `${describeError(error)} The active local model could not be restored.`,
              )
            }
          }
          throw new Error(`Could not delete ${spec.displayName}: ${describeError(failure)}`)
        }
        for (const runtime of users) runtime.selection = undefined
        // An added model goes with its files.
        if (others.length < models.added.length) await this.#saveAddedModels(others)
        if (active) {
          models.cancelPrepare()
          models.setState("unconfigured")
        }
        return { wasActive: active, remaining: await listDownloadedLocalModels(models.added) }
      })
      if (!deleted) throw new Error(SELECTION_CANCELLED)
      return deleted
    } finally {
      this.#deleting = false
    }
  }

  /**
   * A Hugging Face repository's GGUF quantizations, each with what it would take on this
   * machine: the context the fit allows and the memory at it, or the memory it needs at the
   * least context when it does not fit. The recommended one is the largest that runs wholly on
   * the GPU, which the fit allows only with Otis' 64K minimum context, short of full precision.
   */
  async huggingFaceModel(repo: string): Promise<HubModelView> {
    const [model, hardware] = await Promise.all([hubModel(repo), detectHardware()])
    const runs = supportsLlamaCppTarget(hardware)
    const quants = await Promise.all(
      model.quants.map(async (spec): Promise<HubQuant> => {
        const fit = fitLocalModel(spec, hardware)
        // One pinned here counts as downloaded at its pin, and updatable when that differs.
        const pin = findLocalModel(spec.id, this.models.added)
        const downloaded = await isLocalGgufDownloaded(pin ?? spec)
        return {
          id: spec.id,
          quant: spec.quant,
          sizeBytes: localModelWeightBytes(spec),
          fits: fit.available && runs,
          cpuOffload: fit.requiresCpuOffload,
          contextLength: fit.contextLength,
          memoryBytes: fit.memoryRequiredBytes,
          downloaded,
          update: downloaded && pin !== undefined && changedFiles(pin, spec),
          recommended: false,
        }
      }),
    )
    // The quantizations come smallest first and share one header.
    const [spec] = model.quants
    const best = quants
      .filter((quant) => quant.fits && !quant.cpuOffload && !/^(B?F16|F32)$/i.test(quant.quant))
      .at(-1)
    if (best) best.recommended = true
    return {
      repo: model.repo,
      displayName: spec.displayName,
      contextLength: spec.nativeContextLength,
      supportsImageInput: spec.supportsImageInput,
      templateTakesTools: model.templateTakesTools,
      quants,
    }
  }

  /** GGUF repositories on Hugging Face a query or publisher names, each roughly sized for here. */
  async searchHuggingFace(filter: { query?: string; author?: string }) {
    const [repos, hardware] = await Promise.all([searchHubModels(filter), detectHardware()])
    return repos.map((repo) => sizedRepo(repo, hardware))
  }

  /**
   * What to add when nothing is searched, from the official publishers alone: what they convert
   * now that Otis can chat with and size, trending first; and of it, up to three general models of
   * text or text and images that would run here on the GPU, take tools, and have at least Otis'
   * 64K of context: one a family, its largest that fits, and none of a release the curated
   * catalog holds or retired, or an earlier one of its line.
   */
  async discoverHuggingFace(): Promise<HubDiscovery> {
    const [hardware, ...published] = await Promise.all([
      detectHardware(),
      ...HUB_PUBLISHERS.map((author) => searchHubModels({ author })),
    ])
    const trending = published
      .flat()
      .filter((repo) => repo.use !== "none")
      .sort((left, right) => right.trending - left.trending)
      .map((repo) => sizedRepo(repo, hardware))
      .filter((repo) => repo.fit)
    const model = (repo: string) => hubName(repo).toLowerCase()
    // A model one publisher tags as a specialist is one under another's bare tags too.
    const specialists = new Set(
      trending.filter((repo) => repo.use === "special").map((repo) => model(repo.id)),
    )
    // A family's line and release: its words before the first number, and that number. Qwen3.5
    // 9B is Qwen's 3.5, and Muse Glimmer 30B the first Muse Glimmer, before 1.5.
    const release = (family: string) =>
      [family.replace(/[-_.v]*\d.*$/, ""), Number(/\d+(?:\.\d+)?/.exec(family)?.[0] ?? 0)] as const
    // The newest release of each line the curated list holds or retired, which stands for that
    // release's other models and outdoes the earlier ones.
    const curated = new Map<string, number>()
    const names = [
      ...LOCAL_MODELS.flatMap((spec) => [spec.ggufRepo, spec.sourceModel]),
      ...RETIRED_LOCAL_MODELS.map((retired) => retired.sourceModel),
    ]
    for (const [line, version] of names.map((name) => release(hubFamily(name))))
      curated.set(line, Math.max(version, curated.get(line) ?? 0))
    // One model a family, the largest that runs here, in the order its family first trends.
    const families = new Map<string, HubRepoView>()
    for (const repo of trending) {
      // A window Hugging Face does not report may be any size.
      const short = (repo.contextLength ?? 0) < LOCAL_MIN_CONTEXT_LENGTH
      if (repo.use !== "general" || repo.fit !== "fits" || !repo.templateTakesTools || short)
        continue
      const family = hubFamily(repo.id)
      const [line, version] = release(family)
      if (specialists.has(model(repo.id)) || version <= (curated.get(line) ?? -1)) continue
      const kept = families.get(family)
      if (!kept || (repo.parameters ?? 0) > (kept.parameters ?? 0)) families.set(family, repo)
    }
    return { publishers: HUB_PUBLISHERS, recommended: [...families.values()].slice(0, 3), trending }
  }

  /**
   * Adds a quantization from Hugging Face to the local models, pinned to the repository's current
   * commit, and downloads it in the background, its progress in `modelDownloads`. Adding one again
   * retries a download an error stopped, or updates a downloaded one to the newest commit. An
   * update's files land beside the old ones, which serve until the new pin replaces them.
   */
  async addLocalModel(id: string) {
    if (this.#deleting) throw new Error("Finish the current work before adding a model.")
    if (this.#downloads.get(id)?.status.kind === "progress") return
    const repo = id.slice(ADDED_MODEL_PREFIX.length, id.lastIndexOf(":"))
    const spec = (await hubModel(repo)).quants.find((quant) => quant.id === id)
    if (!spec) throw new Error("The repository no longer publishes that quantization.")
    const previous = findLocalModel(id, this.models.added)
    // The version an update replaces, once the new one is here.
    const old = previous && (await isLocalGgufDownloaded(previous)) ? previous : undefined
    const update = old !== undefined
    // Windows cannot remove the old files while llama-server holds them open.
    if (update && process.platform === "win32" && this.models.activeLocal?.spec.id === id)
      throw new Error("Switch to another model before updating this one.")
    const pin = () =>
      this.#saveAddedModels([...this.models.added.filter((model) => model.id !== id), spec])
    if (!update) await pin()
    // Two adds racing past the check above: the later one's download replaces the earlier's.
    this.#downloads.get(id)?.abort.abort()
    const abort = new AbortController()
    const status = localLoadStatus({ phase: "download", percent: 0 })
    const download = { status, abort, spec, update, done: Promise.resolve() }
    this.#downloads.set(id, download)
    // A stopped download is left to whatever stopped it, which clears it once it has cleaned up.
    download.done = (async () => {
      try {
        await ensureLocalGguf(spec, {
          signal: abort.signal,
          onProgress: (progress) => {
            download.status = localLoadStatus(progress)
            this.#notify({ type: "status" })
          },
        })
        if (old) {
          await pin()
          await deleteLocalGguf(old, undefined, this.models.added)
        }
        if (this.#downloads.get(id) === download) this.#downloads.delete(id)
      } catch (error) {
        if (!abort.signal.aborted) download.status = { kind: "error", label: describeError(error) }
      } finally {
        this.#notify({ type: "status" })
      }
    })()
    this.#notify({ type: "status" })
  }

  /**
   * Stops a model's download. A new model goes with its partial files; an update leaves the model
   * as it was, without the new files.
   */
  async cancelModelDownload(id: string) {
    const download = this.#downloads.get(id)
    if (!download) return
    download.abort.abort()
    await download.done
    const others = this.models.added.filter((model) => model.id !== id)
    // The download is over even when its files cannot go, so it never stays stuck as running.
    try {
      await deleteLocalGguf(download.spec, undefined, download.update ? this.models.added : others)
      if (!download.update) await this.#saveAddedModels(others)
    } finally {
      if (this.#downloads.get(id) === download) this.#downloads.delete(id)
      this.#notify({ type: "status" })
    }
  }

  /**
   * Downloaded models from Hugging Face whose repository has changed their files since, by id. A
   * repository still at the pinned commit costs one small request; one out of reach is skipped.
   */
  async localModelUpdates(): Promise<string[]> {
    // One that failed is offered again; one downloading is not asked about.
    const downloading = (id: string) => this.#downloads.get(id)?.status.kind === "progress"
    const added = this.models.added.filter((spec) => !downloading(spec.id))
    const downloaded = await Promise.all(added.map((spec) => isLocalGgufDownloaded(spec)))
    const pinned = added.filter((_, index) => downloaded[index])
    const repos = [...new Set(pinned.map((spec) => spec.ggufRepo))]
    const latest = await Promise.all(
      repos.map(async (repo) => {
        const commit = await hubCommit(repo).catch(() => undefined)
        const moved = pinned.some((spec) => spec.ggufRepo === repo && spec.ggufRevision !== commit)
        return commit && moved ? (await hubModel(repo).catch(() => undefined))?.quants : undefined
      }),
    )
    return pinned
      .filter((spec) => {
        const next = latest[repos.indexOf(spec.ggufRepo)]?.find((quant) => quant.id === spec.id)
        return next !== undefined && changedFiles(spec, next)
      })
      .map((spec) => spec.id)
  }

  // The list changes before the write, so a change racing it starts from this one.
  async #saveAddedModels(added: LocalModelSpec[]) {
    this.settings.addedModels = added
    this.models.added = added
    await saveAddedModels(added)
    this.#notify({ type: "status" })
  }

  /**
   * The llama.cpp build local models run on, the one this release of Otis was tested with, and
   * the newest upstream build for this computer; none when GitHub does not answer.
   */
  async llamaCppStatus(): Promise<LlamaCppStatus> {
    const hardware = await detectHardware()
    const latest = await latestLlamaCppRelease(hardware).catch(() => undefined)
    return {
      build: llamaRuntimeReleaseTag(hardware, this.models.llama.release),
      tested: llamaRuntimeReleaseTag(hardware),
      latest: latest?.tag,
      autoUpdate: this.models.llamaAutoUpdate,
    }
  }

  /**
   * Moves local models to the newest llama.cpp build, or back to the tested one, in the selection
   * queue so no load starts meanwhile. The build is downloaded and verified first, so a failed
   * download changes nothing; a local model being served then restarts on it, and a restart that
   * fails leaves the new build saved and the error to the caller.
   */
  async setLlamaCppBuild(build: "latest" | "tested") {
    const models = this.models
    if (this.anyBusy || models.selecting)
      throw new Error("Finish the current work before changing llama.cpp.")
    const { llama } = models
    const changed = await models.enqueueSelection(async (signal) => {
      const hardware = await detectHardware()
      const previous = llama.release
      llama.release =
        build === "latest" ? await latestLlamaCppRelease(hardware, { signal }) : undefined
      try {
        await llama.installRuntime(hardware, signal)
      } catch (error) {
        llama.release = previous
        throw error
      }
      await saveLlamaCpp({ release: llama.release })
      if (models.activeLocal) await models.restorePrevious(models.activeLocal, undefined, signal)
      return true
    })
    if (!changed) throw new Error(SELECTION_CANCELLED)
  }

  async setLlamaCppAutoUpdate(enabled: boolean) {
    this.models.llamaAutoUpdate = enabled
    // The build stays as saved: one being installed is saved once it is.
    await saveLlamaCpp({ autoUpdate: enabled })
  }

  /** Disposes every runtime (turns stopped, locks released), then stops the models. */
  async shutdown() {
    clearInterval(this.#networkWatch)
    this.#preparing?.abort()
    for (const runtime of this.#runtimes) runtime.conversation.stop()
    for (const { id } of this.permissions.pending) this.permissions.respond(id, false)
    this.models.cancelPrepare()
    this.models.cancelSelection()
    for (const download of this.#downloads.values()) download.abort.abort()
    await Promise.allSettled([
      ...this.#runtimes.map((runtime) => runtime.dispose()),
      ...[...this.#downloads.values()].map((download) => download.done),
      this.models.waitForSelection(),
    ])
    await this.models.stop()
  }
}

/** Whether a newer pin of a model changes its files, not just the commit they sit in. */
function changedFiles(pinned: LocalModelSpec, latest: LocalModelSpec) {
  const hashes = (spec: LocalModelSpec) => localModelFiles(spec).map((file) => file.sha256)
  return hashes(pinned).join() !== hashes(latest).join()
}

const MAX_VISIBLE_SEGMENTS = 3
const NETWORK_POLL_MS = 5_000
/** Poll ticks between reachability checks while offline: half a minute. */
const OFFLINE_RECHECK_TICKS = 6

/** This machine's external addresses, which change as networks come and go. */
function interfaceAddresses() {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => !address.internal)
    .map((address) => address.address)
    .sort()
    .join(" ")
}

export function formatWorkspaceLabel(cwd: string, userHome = homedir()) {
  const absoluteCwd = resolve(cwd)
  const fromHome = relative(resolve(userHome), absoluteCwd)
  const inHome =
    fromHome === "" ||
    (fromHome !== ".." && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome))
  const root = inHome ? "~" : parse(absoluteCwd).root
  const parts = (inHome ? fromHome : relative(root, absoluteCwd)).split(sep).filter(Boolean)
  if (parts.length === 0) return root
  const visible = parts.length <= MAX_VISIBLE_SEGMENTS ? parts : ["…", ...parts.slice(-2)]
  return inHome ? `~${sep}${visible.join(sep)}` : `${root}${visible.join(sep)}`
}
