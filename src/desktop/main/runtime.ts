import { stat } from "node:fs/promises"
import { basename, extname, join, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Application, SELECTION_SUPERSEDED, type SessionRuntime } from "../../app/application.js"
import {
  type GlobalHistory,
  type GlobalSessionPickerItem,
  listGlobalHistory,
  searchGlobalSessionPickerItems,
  type WorkspaceHistory,
  workspaceLabel,
} from "../../app/global-sessions.js"
import type { LocalServerInputs } from "../../app/local-servers.js"
import { isAbortError } from "../../app/models.js"
import { importOtherAgent, listOtherAgents, type OtherAgentPicks } from "../../app/other-agents.js"
import { SESSION_REASONS } from "../../app/sessions.js"
import type { TranscriptChange, TranscriptEntry } from "../../app/transcript.js"
import type { ArtifactReference } from "../../artifacts/types.js"
import type { OtherAgentId } from "../../core/context.js"
import { createAttachment } from "../../inference/attachments.js"
import { listHostedModels, listModelScores } from "../../inference/catalog.js"
import { describeError } from "../../inference/errors.js"
import { discoverPairModels, type PairDiscovery } from "../../inference/pair.js"
import {
  type LocalPickerChoice,
  listModelPickerItems,
  type ModelPickerChoice,
  type ModelPickerItem,
} from "../../inference/picker-catalog.js"
import { pickerItemKey } from "../../inference/picker-filter.js"
import type { discoverServerModels } from "../../inference/servers.js"
import {
  type AttachmentContentPart,
  HOSTED_PROVIDERS,
  type HostedProvider,
  type ModelScores,
  SUPPORTED_IMAGE_EXTENSIONS,
  type UserChatMessage,
} from "../../inference/types.js"
import { ROUTINES_UNAVAILABLE, type RoutineInput } from "../../local/routines.js"
import {
  type AppIcon,
  DEFAULT_APP_ICON,
  isThemeName,
  saveAchievementsSeen,
  saveAlertSound,
  saveAppIcon,
  saveLastWorkspace,
  saveNotifyOnCompletion,
  saveOtherAgents,
  saveSelectedTheme,
  saveServe,
  saveSubagentPanelVisible,
  saveTextSize,
  saveThinkingVisible,
  saveUiLanguage,
  saveWorkspacePanelWidth,
  type TextSize,
  UI_LANGUAGES,
  type WorkspacePanelTab,
  withWorkspacePanelWidth,
} from "../../local/settings.js"
import { type AchievementId, calculateLocalStats } from "../../local/stats.js"
import { forget, listMemory, type MemoryScope, remember } from "../../memory/memory.js"
import { SkillManager } from "../../skills/manager.js"
import {
  defaultSessionDirectory,
  sessionFile,
  sessionRootDirectory,
} from "../../storage/session-files.js"
import {
  readProjectInstructions,
  readWorkspacePath,
  registerWorkspacePath,
} from "../../storage/workspace-registry.js"
import {
  type AnswerAddress,
  type AnswerLevel,
  type ArtifactAssetResult,
  type ArtifactResult,
  type CatalogProvider,
  type DesktopAttachmentInput,
  type DesktopEvent,
  type DesktopSnapshot,
  type DesktopStatus,
  MAX_PANES,
  type ModelCatalogs,
  type ModelSelectResult,
  type PaneAxis,
  type PaneDrop,
  type PaneSide,
  type ProjectSummary,
  type SendPromptResult,
  type ServeStatus,
  type SessionOpResult,
  type SkillsSummary,
  type SubagentTraceView,
  type TranscriptPatchOp,
} from "../contracts.js"
import { listenDesktop, privateNetworks, serveToken } from "../serve.js"
import { SERVE_PORT, type SessionNotice } from "../wire.js"
import { desktopCall } from "./api.js"
import { type SpawnPty, WorkspaceTerminal } from "./terminal.js"

type DesktopRuntimeOptions = {
  cwd: string
  version: string
  platform: NodeJS.Platform
  /** Whether this app's window can change its icon; a daemon has no window and leaves it off. */
  appIconSupported?: boolean
  /**
   * The terminal UI's runtime: it renders no Canvas, and leaves routines and serving other devices
   * to the desktop app or daemon on this machine.
   */
  terminal?: boolean
  /** Delivers the ordered event stream to the renderer. */
  send: (event: DesktopEvent) => void
  /** Delivers the workspace shell's output; not state, so it rides its own channel. */
  sendTerminal: (data: string) => void
  /** node-pty, from wherever the build put it. */
  spawnPty: () => SpawnPty
  /** Test seam for the picker catalog; production uses the real implementations. */
  listPickerItems?: typeof listModelPickerItems
  discoverPair?: typeof discoverPairModels
  discoverServer?: typeof discoverServerModels
  /** Test seam for the hosted catalogs: picker listing and key verification. */
  listHostedModels?: typeof listHostedModels
  /** Test seam for OpenRouter's model scores. */
  listModelScores?: typeof listModelScores
  /** Test seam for the Git collections of skills; production manages the real checkouts. */
  skills?: SkillManager
  /**
   * Quits and installs the downloaded update; provided by the main process once a release is ready.
   */
  installUpdate?: () => Promise<void>
  checkForUpdates?: () => Promise<void>
  /** Tells the user a session finished, when the window is not where they are looking. */
  notify?: (notice: SessionNotice) => void
  /**
   * Serving other devices: `host` starts listening at creation whatever the settings say (the
   * daemon's flags); `port` replaces the standard one.
   */
  serve?: { host?: string; port?: number }
}

/**
 * Maximum prompt size accepted from the renderer, matching what a session file can reasonably hold.
 */
const MAX_PROMPT_CHARS = 200_000

/** Streaming changes are batched so a fast token stream does not flood the IPC channel. */
const FLUSH_INTERVAL_MS = 32

/** Home-screen document rows. */
const RECENT_ARTIFACTS = 3

const RESTARTING = "Otis is restarting to finish an update."
/** What the desktop renders that the model may lean on. */
const CANVAS = { mermaid: true, math: true }
const LOCATING = "Locating the working folder — try again in a moment."
/** Never shown: a live renderer resets the flag before it submits. Parks the queue meanwhile. */
const RENDERER_GONE = "The window is reloading."

/**
 * Owns the shared Application for one workspace and exposes explicit operations to the GUI.
 * Electron-free so the whole command path is testable; window and IPC wiring live in index.ts and
 * ipc.ts.
 */
export class DesktopRuntime {
  #app!: Application
  #unsubscribe = () => {}
  #revision = 0
  /**
   * Invalidates prompt preparation when the conversation is replaced, including empty-to-empty
   * resets.
   */
  #conversationVersion = 0
  /** A session open is in flight; prompts are rejected until its workspace state settles. */
  #sessionSelecting = 0
  /**
   * A locate is completing; session changes are refused so recovery can't attach to the wrong
   * session.
   */
  #locating = false
  /** The most recent picker listing, which spares a fetch when a picker choice is re-read. */
  #lastPickerItems: ModelPickerItem[] | undefined
  /** OpenRouter's model scores as last asked for, and when; callers meanwhile share the fetch. */
  #scores: { at: number; value: Promise<ModelScores> } | undefined
  /** What the renderer holds; the next status event carries only the fields that differ. */
  #sentStatus: DesktopStatus | undefined
  /** Session-only debug mode. */
  #debug = false
  /**
   * Global session listing is disk-heavy; the shared promise coalesces concurrent status snapshots.
   */
  #historyCache: Promise<GlobalHistory> | undefined
  #terminal: WorkspaceTerminal | undefined
  /** Per session, the entry objects the renderer last received, so flushes can ship only growth. */
  readonly #shipped = new WeakMap<SessionRuntime, Map<number, TranscriptEntry>>()
  #stats: DesktopStatus["stats"]
  /** The listener other devices connect to, its token, and the address it was asked to bind. */
  #server:
    | { host: string; token: string; listener: Awaited<ReturnType<typeof listenDesktop>> }
    | undefined
  /** A listen in flight counts as serving; the switch reads on while it is. */
  #listening: Promise<void> | undefined
  #serveError: string | undefined
  #update: DesktopStatus["update"] = { status: "idle" }
  #cli: DesktopStatus["cli"] = null
  /** The focused runtime as of the last focus move the renderer was told about. */
  #shown!: SessionRuntime
  /** The sessions on screen in display order; the focused one is always among them. */
  #panes: SessionRuntime[] = []
  #paneAxis: PaneAxis = "row"
  /** Store mutations not yet delivered, per session on screen. */
  readonly #queued = new Map<SessionRuntime, TranscriptChange[]>()
  #stateDirty = false
  #flushTimer: ReturnType<typeof setTimeout> | undefined
  #flushing: Promise<void> | undefined
  /** The arrangement records still being written; a session's view reads them once they land. */
  #viewWrites: Promise<unknown> = Promise.resolve()
  #disposed = false
  /**
   * Set when the renderer process died; queue draining is suspended until the user sends another
   * prompt.
   */
  #rendererGone = false

  readonly #skills: SkillManager

  private constructor(
    app: Application,
    private readonly options: DesktopRuntimeOptions,
  ) {
    this.#skills = options.skills ?? new SkillManager()
    this.#attach(app)
  }

  static async create(options: DesktopRuntimeOptions) {
    const app = await Application.create({
      cwd: options.cwd,
      outputCapabilities: options.terminal ? {} : CANVAS,
    })
    const runtime = DesktopRuntime.forApplication(app, options)
    app.watchNetwork()
    if (options.serve?.host) await runtime.#listen(options.serve.host)
    return runtime
  }

  /**
   * Builds a runtime around an existing application and starts its saved selection. A saved local
   * model needs its managed server started before any prompt can run; hosted and PAIR selections
   * already have their client from `savedSelection`. This
   * is the test seam for DesktopRuntime.
   */
  static forApplication(app: Application, options: DesktopRuntimeOptions) {
    const runtime = new DesktopRuntime(app, options)
    void runtime.#startSavedSelection()
    void runtime.#refreshStats()
    if (options.terminal) return runtime
    runtime.#startRoutines()
    const serve = app.settings.serve
    // The daemon's flags decide for it; the app serves again when it was serving.
    if (serve?.enabled && !options.serve?.host) void runtime.#listen(serve.host).catch(() => {})
    return runtime
  }

  /** Serving as the status reports it; the daemon prints where it listens from here. */
  get serving(): ServeStatus {
    const networks = privateNetworks()
    const server = this.#server
    const host =
      server?.host ??
      this.app.settings.serve?.host ??
      networks.find((n) => n.via === "Tailscale")?.address ??
      networks[0]?.address ??
      "0.0.0.0"
    const bound = !server
      ? []
      : server.host === "0.0.0.0"
        ? networks
        : [{ address: server.host, via: networks.find((n) => n.address === server.host)?.via }]
    return {
      enabled: server !== undefined || this.#listening !== undefined,
      host,
      networks,
      listening: server
        ? {
            port: server.listener.port,
            urls: bound.map(({ address, via }) => ({
              url: `ws://${address}:${server.listener.port}`,
              ...(via ? { via } : {}),
            })),
            token: server.token,
          }
        : null,
      ...(this.#serveError ? { error: this.#serveError } : {}),
    }
  }

  /**
   * Starts or stops serving other devices and remembers the choice; a failure to listen names
   * the reason and leaves serving off.
   */
  async setServe(enabled: boolean, host: string): Promise<SessionOpResult> {
    await this.#stopServing()
    this.#serveError = undefined
    const remember = async (on: boolean) => {
      this.app.settings.serve = { enabled: on, host }
      await saveServe({ enabled: on, host })
    }
    await remember(enabled)
    this.#markStateDirty()
    if (!enabled) return { ok: true }
    try {
      await this.#listen(host)
    } catch (error) {
      await remember(false)
      this.#markStateDirty()
      return { ok: false, reason: describeError(error) }
    }
    return { ok: true }
  }

  #listen(host: string) {
    const listening = serveToken()
      .then(async (token) => {
        const listener = await listenDesktop({
          host,
          port: this.options.serve?.port ?? SERVE_PORT,
          token,
          call: desktopCall(this),
        })
        this.#server = { host, token, listener }
      })
      .catch((error) => {
        this.#serveError = describeError(error)
        throw error
      })
      .finally(() => {
        if (this.#listening === listening) this.#listening = undefined
        this.#markStateDirty()
      })
    this.#listening = listening
    return listening
  }

  async #stopServing() {
    await this.#listening?.catch(() => {})
    const server = this.#server
    this.#server = undefined
    await server?.listener.close()
  }

  /** Every window and every paired device sees the same ordered stream. */
  #send(event: DesktopEvent) {
    this.options.send(event)
    this.#server?.listener.broadcast({ event })
  }

  /** Runs the routines that are due, now and on; a run stays on screen while it is watched. */
  #startRoutines() {
    const routines = this.app.routines
    if (!routines) return
    routines.attach({
      // A run watched to its end has been seen; one off screen closes, unless the user already did.
      release: async (runtime) => {
        const sessionId = runtime.sessions.current?.id
        if (this.#panes.includes(runtime) && sessionId) await routines.seen(sessionId)
        else if (this.app.runtimes.includes(runtime)) await this.app.closeRuntime(runtime)
      },
      // A run keeps its own model; the saved selection stays the user's.
      selectModel: async (runtime, key) => {
        const item = await this.#pickerChoice(key)
        if (!item.ok) return item
        return this.app.selectModel(item.choice, { runtime, persist: async () => {} })
      },
    })
    routines.subscribe(() => this.#markStateDirty())
    routines.start()
  }

  async saveRoutine(routine: RoutineInput): Promise<SessionOpResult> {
    if (!this.app.routines) return { ok: false, reason: this.#routinesUnavailable }
    try {
      await this.app.routines.save(routine)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: describeError(error) }
    }
  }

  async deleteRoutine(id: string) {
    await this.app.routines?.remove(id)
  }

  async runRoutine(id: string): Promise<SessionOpResult> {
    if (!this.app.routines) return { ok: false, reason: this.#routinesUnavailable }
    try {
      void this.app.routines.run(id)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: describeError(error) }
    }
  }

  async cancelRoutine(id: string) {
    this.app.routines?.cancel(id)
  }

  get #routinesUnavailable() {
    return this.app.routinesError ?? ROUTINES_UNAVAILABLE
  }

  /**
   * The focused session opened in place with its working folder unknown or gone; agent work is
   * blocked until located.
   */
  get #pendingWorkspace() {
    return this.app.focused.readOnly
  }

  set #pendingWorkspace(value: { dirName: string; sessionId: string } | undefined) {
    this.app.focused.readOnly = value
  }

  /** Points the runtime at an application and its change stream. */
  #attach(app: Application) {
    this.#app = app
    this.#shown = app.focused
    this.#panes = [app.focused]
    this.#paneAxis = "row"
    this.#queued.clear()
    app.extraGate = () => this.#extraGate()
    app.debug = this.#debug
    // A backend fallback during a local model start reaches the transcript like a start failure.
    app.models.onNotice = (message) => {
      if (!this.#disposed) app.transcript.addAssistantMessage(message)
    }
    // The focused transcript's mutations reach the renderer as patch ops; everything else is
    // status. Every open session's artifact store is subscribed (a subscription runs its file
    // watchers), since each contributes Canvas tabs; the set follows the runtimes.
    const stores = new Map<SessionRuntime, () => void>()
    const syncStores = () => {
      for (const runtime of app.runtimes)
        if (!stores.has(runtime))
          stores.set(
            runtime,
            runtime.artifacts.subscribe(() => this.#markStateDirty()),
          )
      for (const [runtime, stop] of stores)
        if (!app.runtimes.includes(runtime)) {
          stop()
          stores.delete(runtime)
        }
    }
    syncStores()
    const events = app.subscribe((event) => {
      // Streamed text reaches the renderer as transcript changes, and a delegate's through the
      // trace overlay's own polling; neither moves anything in the status.
      if (event.type === "render" || (event.type === "subagents" && event.streamed)) return
      if (event.type === "transcript") {
        const runtime = app.runtimes.find((entry) => entry.id === event.runtime)
        if (!runtime) return
        if (runtime === app.focused && runtime !== this.#shown) {
          // Focus moved, which the application announces with a reset. A session already on
          // screen keeps the transcript the renderer has, so that reset is not sent; one that was
          // off screen takes the slot of the session focus left, and arrives whole.
          const shown = this.#panes.includes(runtime)
          if (!shown) {
            this.#panes[this.#panes.indexOf(this.#shown)] = runtime
            app.closeIfEmpty(this.#shown)
          }
          this.#shown = runtime
          this.#conversationVersion += 1
          this.#markStateDirty()
          if (shown) return
        }
        if (this.#panes.includes(runtime)) this.#queue(runtime, event.change)
      } else if (event.type === "settled") {
        void this.#refreshStats()
        const runtime = app.runtimes.find((entry) => entry.id === event.runtime)
        if (runtime && app.settings.notifyOnCompletion !== false) {
          const notice = {
            runtime: runtime.id,
            title: runtime.sessions.activeLabel(),
            failed: event.result.status === "error",
          }
          this.options.notify?.(notice)
          this.#server?.listener.broadcast({ notify: notice })
        }
      } else if (event.type === "busy" && !event.busy) {
        this.#historyCache = undefined
        this.#markStateDirty()
        this.#flushNow()
      } else {
        if (event.type === "status") {
          syncStores()
          this.#panes = this.#panes.filter((runtime) => app.runtimes.includes(runtime))
        }
        this.#markStateDirty()
      }
    })
    this.#unsubscribe = () => {
      events()
      for (const stop of stores.values()) stop()
    }
  }

  async snapshot(): Promise<DesktopSnapshot> {
    // Whoever snapshots holds a status no push was diffed against; the next push is whole.
    this.#sentStatus = undefined
    return {
      platform: this.options.platform,
      appIconSupported: this.options.appIconSupported ?? false,
      version: this.options.version,
      entries: [...this.app.transcript.entries],
      transcripts: Object.fromEntries(
        this.#panes
          .filter((runtime) => runtime !== this.app.focused)
          .map((runtime) => [runtime.id, [...runtime.transcript.entries]]),
      ),
      revision: this.#revision,
      ...(await this.#status()),
    }
  }

  /** The artifact store of an open session; undefined once the session closed. */
  #storeOf(runtime: number) {
    return this.app.runtimes.find((entry) => entry.id === runtime)?.artifacts
  }

  addNote(runtime: number, answer: AnswerAddress, quote: string) {
    return this.app.addNote(runtime, answer, quote)
  }

  writeNote(runtime: number, noteId: string) {
    return this.app.writeNote(runtime, noteId)
  }

  removeNote(runtime: number, noteId: string) {
    return this.app.removeNote(runtime, noteId)
  }

  setAnswerLength(runtime: number, answer: AnswerAddress, level: AnswerLevel) {
    return this.app.setAnswerLength(runtime, answer, level)
  }

  async getArtifact(runtime: number, id: string, revision: number): Promise<ArtifactResult> {
    try {
      const payload = await this.#storeOf(runtime)?.load(id, revision)
      return payload
        ? { ok: true, payload }
        : { ok: false, stale: true, reason: "This preview changed." }
    } catch (error) {
      return { ok: false, reason: describeError(error) }
    }
  }

  async getArtifactAsset(
    runtime: number,
    id: string,
    revision: number,
    src: string,
  ): Promise<ArtifactAssetResult> {
    try {
      const asset = await this.#storeOf(runtime)?.loadAsset(id, revision, src)
      return asset
        ? { ok: true, asset }
        : { ok: false, stale: true, reason: "This preview changed." }
    } catch (error) {
      return { ok: false, reason: describeError(error) }
    }
  }

  /** The store answers only while the tab still shows that revision, so a swap cannot leak. */
  getArtifactFile(runtime: number, id: string, revision: number) {
    return this.#storeOf(runtime)?.exportFile(id, revision)
  }

  /** Opens a document as a Canvas tab of the focused session, or of the session given. */
  async openArtifact(
    reference: ArtifactReference,
    version?: number,
    runtime?: number,
  ): Promise<SessionOpResult> {
    const store = runtime === undefined ? this.app.artifacts : this.#storeOf(runtime)
    if (!store?.open(reference, version))
      return { ok: false, reason: "This artifact is no longer available." }
    return { ok: true }
  }

  async openPublishedArtifact(artifactId: string, runtime?: number): Promise<SessionOpResult> {
    const store = runtime === undefined ? this.app.artifacts : this.#storeOf(runtime)
    return store?.openPublished(artifactId)
      ? { ok: true }
      : { ok: false, reason: "This artifact is no longer available." }
  }

  closeArtifact(runtime: number, id: string) {
    this.#storeOf(runtime)?.close(id)
  }

  async sendPrompt(
    text: string,
    inputs: readonly DesktopAttachmentInput[] = [],
    queue = false,
  ): Promise<SendPromptResult> {
    // A live renderer sending a prompt un-gates the queue after a renderer crash.
    this.#rendererGone = false
    const rejection = this.app.admissionGate()
    if (rejection) return { accepted: false, reason: rejection }
    const app = this.app
    const client = app.focused.selection?.client
    const conversationVersion = this.#conversationVersion
    if (!text.trim() && inputs.length === 0)
      return { accepted: false, reason: "The prompt is empty." }
    if (text.length > MAX_PROMPT_CHARS)
      return { accepted: false, reason: "The prompt is too long." }
    const claimsImage = inputs.some(
      (input) =>
        input.mimeType.toLowerCase().startsWith("image/") ||
        (SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(
          extname(input.name).toLowerCase(),
        ),
    )
    let message: UserChatMessage
    try {
      // An image the model cannot take is refused before its bytes are parsed.
      if (claimsImage) await app.ensureImageSupport()
      const attachments: AttachmentContentPart[] = []
      for (const input of inputs) {
        attachments.push(
          await createAttachment(input.bytes, input.name, input.mimeType || undefined),
        )
      }
      message = await app.buildPrompt(text, attachments)
    } catch (error) {
      return { accepted: false, reason: describeError(error) }
    }
    // Parsing can yield while a session, workspace, model, or renderer changes. Admission must
    // still target the conversation and model for which the user submitted these attachments.
    const changed = app.admissionGate()
    if (changed) return { accepted: false, reason: changed }
    if (
      this.#rendererGone ||
      this.app !== app ||
      this.#conversationVersion !== conversationVersion ||
      app.focused.selection?.client !== client
    ) {
      return {
        accepted: false,
        reason: "The conversation or model changed while reading attachments. Please send again.",
      }
    }
    try {
      const { delivery } = await app.conversation.submit(message, queue)
      this.#markStateDirty()
      return { accepted: true, delivery }
    } catch (error) {
      return { accepted: false, reason: describeError(error) }
    }
  }

  /** The window's own reasons to refuse a prompt or park the queue, ahead of the model's. */
  #extraGate(): string | undefined {
    // Once shutdown starts (update install), the session lock is released and no renderer receives
    // updates.
    if (this.#disposed) return RESTARTING
    if (this.#rendererGone) return RENDERER_GONE
    // A foreign session's read-only restriction is set after its async open; prompts must not slip
    // through first.
    if (this.#sessionSelecting > 0) return "Opening the session — try again in a moment."
    return undefined
  }

  /** Stops the focused session's turn, or a given session's from the status bar item. */
  stop(runtime?: number) {
    const target =
      runtime === undefined
        ? this.app.focused
        : this.app.runtimes.find((entry) => entry.id === runtime)
    target?.conversation.stop()
  }

  respondToPermission(id: number, allow: boolean) {
    this.app.permissions.respond(id, allow)
  }

  /** Update state belongs to the main-process updater and survives Settings being closed. */
  setUpdateState(update: DesktopStatus["update"]): void {
    this.#update = update
    this.#markStateDirty()
  }

  setCliState(cli: DesktopStatus["cli"]): void {
    this.#cli = cli
    this.#markStateDirty()
  }

  async checkForUpdates(): Promise<void> {
    if (this.#disposed) return
    await this.options.checkForUpdates?.()
  }

  async installUpdate(): Promise<void> {
    if (this.#disposed || this.#update.status !== "ready") return
    await this.options.installUpdate?.()
  }

  async selectSession(
    sessionId: string,
    dirName?: string,
    at?: PaneDrop,
  ): Promise<SessionOpResult> {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    if (this.#locating) return { ok: false, reason: LOCATING }
    if (!sessionId) return { ok: false, reason: "Invalid session id." }
    // Held synchronously from here until the open settles: a prompt admitted in between would run
    // against the wrong workspace state (the read-only restriction lands only after the load).
    this.#sessionSelecting += 1
    try {
      // The palette row may be stale: another instance can register the dir's workspace after the
      // list loaded. Re-resolve now — a known, present, different folder means this session opens
      // in a runtime there.
      if (dirName !== undefined && dirName !== this.#home) {
        const registered = await readWorkspacePath(sessionDir(dirName))
        if (registered && resolve(registered) !== this.app.cwd && (await pathExists(registered))) {
          return await this.#openSession(sessionId, dirName, at, resolve(registered))
        }
      }
      return await this.#openSession(sessionId, dirName, at)
    } finally {
      this.#sessionSelecting -= 1
    }
  }

  /**
   * Opens a session in this window, in a runtime on `cwd` when the session belongs to another
   * folder. Sessions from before workspace registration — or whose folder was since removed —
   * open in place so their history is readable, but agent work stays blocked until the user
   * locates the folder (file tools would otherwise run in the wrong place); the locate flow
   * follows from the banner.
   */
  async #openSession(
    sessionId: string,
    dirName: string | undefined,
    at?: PaneDrop,
    cwd?: string,
  ): Promise<SessionOpResult> {
    // Held through the load as defense in depth: no prompt slips in mid-load.
    this.#sessionSelecting += 1
    try {
      const { focused } = this.app
      // Dropped on a side, a session of this workspace's store joins the ones on screen. An empty
      // card alone is no company: the session takes its place instead.
      const empty = this.#panes.length === 1 && !focused.busy && !focused.sessions.current
      const storage = { directory: dirName === undefined ? undefined : sessionDir(dirName), cwd }
      if (at && "side" in at && !empty) {
        // Beside live work there is no place for a read-only view waiting on a locate.
        const folder = await this.#storeFolder(dirName)
        if (!folder) return { ok: false, reason: SESSION_REASONS.unlocated }
        const runtime = await this.app.openBeside(sessionId, { ...storage, cwd: folder })
        if (typeof runtime !== "object")
          return { ok: false, reason: SESSION_REASONS[runtime === "locked" ? "locked" : "gone"] }
        this.openPane(runtime.id, at.side)
        this.#historyCache = undefined
        return { ok: true }
      }
      const open = this.app.runtimes.find((runtime) =>
        runtime.sessions.isCurrent(sessionId, storage.directory),
      )
      // Dropped on a card, it takes that card's place; one already on screen trades places.
      if (at && "replace" in at) {
        if (open) {
          this.replacePane(at.replace, open.id)
          return { ok: true }
        }
        const card = this.#panes.find((entry) => entry.id === at.replace)
        if (card) this.app.focus(card)
      }
      // The session in the active card leaves the screen when another takes the card.
      if (!open || !this.#panes.includes(open)) this.#recordView([this.app.focused])
      const result = await this.app.openSession(sessionId, storage)
      if (result === "locked") return { ok: false, reason: SESSION_REASONS.locked }
      // Opening a routine's run is seeing it.
      void this.app.routines?.seen(sessionId)
      // GUI relaunches resume the folder of the session last opened.
      if (cwd && result === "opened") await saveLastWorkspace(cwd)
      const current = this.app.sessions.current
      const currentDir = this.app.sessions.currentDirName
      // The workspace's own store is home; any other dir must resolve to a present folder.
      if (result === "opened" && current && currentDir && currentDir !== this.#home) {
        const registered = await readWorkspacePath(join(sessionRootDirectory(), currentDir))
        if (!registered || !(await pathExists(registered))) {
          this.#pendingWorkspace = { dirName: currentDir, sessionId: current.id }
          // An in-place session is a read-only view (prompts are rejected): drop the write lock so
          // the locate switch — or another Otis instance — can acquire it. Writes resume only after
          // the workspace is real.
          await this.app.sessions.releaseLock()
        }
      }
      // A drop places the session itself. Opened from history, a session takes the screen unless
      // the sessions it was last on screen with come back beside it, in their order, each in its
      // own folder; members whose folder cannot be found are skipped.
      if (at) this.#recordView()
      else {
        const shown = this.app.focused
        // The arrangement it was last shown in may still be on its way to disk.
        await this.#viewWrites
        const view = this.#pendingWorkspace ? undefined : shown.sessions.current?.view()
        const panes: SessionRuntime[] = []
        for (const member of view?.members ?? []) {
          if (panes.length >= MAX_PANES) break
          const folder = await this.#storeFolder(member.dirName)
          if (!folder) continue
          const runtime = await this.app.openBeside(member.id, {
            directory: sessionDir(member.dirName),
            cwd: folder,
          })
          if (typeof runtime === "object") panes.push(runtime)
        }
        if (view && panes.length >= 2) {
          const displaced = this.#panes.filter((other) => !panes.includes(other))
          for (const runtime of panes)
            if (!this.#panes.includes(runtime)) this.#queue(runtime, { op: "reset" })
          for (const other of displaced) this.app.closeIfEmpty(other)
          this.#panes = panes
          this.#paneAxis = view.axis
          this.#recordView(displaced)
        } else this.soloPane(shown.id)
      }
      this.#historyCache = undefined
      this.#markStateDirty()
      return { ok: true }
    } finally {
      this.#sessionSelecting -= 1
    }
  }

  /** The name of this workspace's own session store. */
  get #home() {
    return basename(defaultSessionDirectory(this.app.cwd))
  }

  /**
   * The folder a session store belongs to, for a runtime there: the focused folder for its own
   * store, else the store's registered folder while it is present.
   */
  async #storeFolder(dirName: string | undefined): Promise<string | undefined> {
    if (dirName === undefined || dirName === this.#home) return this.app.cwd
    const registered = await readWorkspacePath(sessionDir(dirName))
    return registered && (await pathExists(registered)) ? resolve(registered) : undefined
  }

  /**
   * The palette recomputes history when it opens, so sessions a TUI instance created get listed.
   */
  refreshSessions(): void {
    this.#historyCache = undefined
    this.#markStateDirty()
  }

  /**
   * Opens a folder in this window: a stored session from its history, or a fresh session there.
   * Other folders' sessions keep running; the new runtime takes the screen.
   */
  async switchWorkspace(
    path: string,
    sessionId?: string,
    dirName?: string,
  ): Promise<SessionOpResult> {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    if (this.#locating) return { ok: false, reason: LOCATING }
    const cwd = resolve(path)
    if (!(await pathExists(cwd)) || !(await stat(cwd)).isDirectory()) {
      // Folder gone but history present: open the session in place; the locate flow takes it
      // from there.
      if (sessionId && dirName) return await this.#openSession(sessionId, dirName)
      return { ok: false, reason: "That folder is no longer available." }
    }
    if (sessionId) {
      const directory = dirName ? sessionDir(dirName) : defaultSessionDirectory(cwd)
      if (!(await pathExists(sessionFile({ cwd, directory }, sessionId))))
        return { ok: false, reason: "That session is no longer available." }
      return await this.#openSession(sessionId, dirName, undefined, cwd)
    }
    try {
      await this.app.openFolder(cwd)
    } catch (error) {
      return { ok: false, reason: `Could not open that folder: ${describeError(error)}` }
    }
    this.#historyCache = undefined
    this.#markStateDirty()
    await saveLastWorkspace(cwd)
    return { ok: true }
  }

  /** "Open Folder": a fresh session in that folder, never a locate; history stays unregistered. */
  async openWorkspace(path: string): Promise<SessionOpResult> {
    return this.switchWorkspace(path)
  }

  /**
   * The locate banner's action: associates the pending read-only session with the picked folder and
   * completes recovery. Picking the folder already open in this window reacquires the session's
   * write lock in place — selecting it again would no-op against itself and leave the session stuck
   * read-only.
   */
  async locateWorkspace(path: string): Promise<SessionOpResult> {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    // Mutual exclusion, both directions: session operations refuse while a locate runs, and a
    // locate refuses while any of them is in flight — otherwise an earlier selection settling
    // mid-locate could be relocked.
    if (this.#locating) return { ok: false, reason: LOCATING }
    if (this.#sessionSelecting > 0)
      return { ok: false, reason: "A session is still opening — try again in a moment." }
    const pending = this.#pendingWorkspace
    if (!pending) return { ok: false, reason: "Nothing is waiting for a working folder." }
    if (!path) return { ok: false, reason: "No folder was picked." }
    // Held synchronously from here: session operations are refused until recovery completes, so the
    // session that gets its write access back is provably the one whose folder was registered.
    this.#locating = true
    try {
      if (!(await pathExists(path)))
        return { ok: false, reason: "That folder is no longer available." }
      await registerWorkspacePath(join(sessionRootDirectory(), pending.dirName), path)
      // Registered first: even if the switch is refused (busy elsewhere), the folder association
      // survives. Verify the pending session is still the active one before touching write access —
      // the guard makes a mismatch impossible through the public API, so one here means internal
      // drift: fail, don't unlock.
      if (
        this.#pendingWorkspace !== pending ||
        this.app.sessions.current?.id !== pending.sessionId ||
        this.app.sessions.currentDirName !== pending.dirName
      ) {
        return { ok: false, reason: "The session changed while locating — try again." }
      }
      if (resolve(path) !== this.app.cwd) {
        // The read-only runtime sits in the wrong folder; it has no lock and no work to lose. Its
        // pane goes with it; the opened session takes the screen.
        await this.app.closeRuntime(this.app.focused)
        this.#panes = this.#panes.filter((runtime) => this.app.runtimes.includes(runtime))
        return await this.#openSession(pending.sessionId, pending.dirName, undefined, resolve(path))
      }
      if ((await this.app.sessions.relock()) === "locked") {
        return { ok: false, reason: "That session is open in another Otis window." }
      }
      this.#pendingWorkspace = undefined
      this.#historyCache = undefined
      this.#markStateDirty()
      return { ok: true }
    } finally {
      this.#locating = false
    }
  }

  /**
   * "Locate workspace": a folder the user picked for history that predates workspace registration.
   */
  async registerWorkspace(dirName: string, path: string): Promise<SessionOpResult> {
    const directory = sessionDir(dirName)
    if (!path) return { ok: false, reason: "No folder was picked." }
    if (!(await pathExists(path)))
      return { ok: false, reason: "That folder is no longer available." }
    await registerWorkspacePath(directory, path)
    this.#historyCache = undefined
    this.#markStateDirty()
    return { ok: true }
  }

  /** The home screen's recent documents: published Canvas artifacts from every workspace. */
  /** The command palette's session search, across every workspace's stored sessions. */
  async searchSessions(query: string): Promise<GlobalSessionPickerItem[]> {
    return searchGlobalSessionPickerItems(query, {
      open: this.app.openSessions(this.#panes),
      seeds: [this.app.cwd],
      names: this.app.projectNames,
      pinned: this.app.pinnedSessions,
    })
  }

  startNewSession(): SessionOpResult {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    if (this.#locating) return { ok: false, reason: LOCATING }
    const { focused } = this.app
    if (this.#panes.length > 1) {
      // The fresh session takes the screen; the others drop to the strip, still working. An
      // empty active card is already a fresh session and simply stays.
      const runtime = focused.busy || focused.sessions.current ? this.app.addRuntime() : focused
      const others = this.#panes.filter((entry) => entry !== runtime)
      this.#panes = [runtime]
      this.app.focus(runtime)
      for (const other of others) this.app.closeIfEmpty(other)
    } else this.app.openNew()
    // A fresh session starts on a clean screen: the rail hides rather than staying for the shell
    // alone, which keeps running for ⌃` and the chevron.
    if (this.#terminal) void this.setAgentsPanelVisible(false)
    this.#historyCache = undefined
    this.#markStateDirty()
    return { ok: true }
  }

  async deleteSession(sessionId: string, dirName?: string): Promise<SessionOpResult> {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    if (this.#locating) return { ok: false, reason: LOCATING }
    if (!sessionId) return { ok: false, reason: "Invalid session id." }
    const result = await this.app.deleteSession(
      sessionId,
      dirName === undefined ? undefined : { directory: sessionDir(dirName) },
    )
    if (result !== "deleted") return { ok: false, reason: SESSION_REASONS[result] }
    // Deleting a session on screen closed its runtime; its pane goes with it.
    this.#panes = this.#panes.filter((runtime) => this.app.runtimes.includes(runtime))
    this.#recordView()
    this.#historyCache = undefined
    void this.#refreshStats()
    this.#markStateDirty()
    return { ok: true }
  }

  /**
   * The workspaces with a known folder as projects: the user's name and pin from settings, the
   * session count and last activity from history; the most recent first, then by name.
   */
  #projects(workspaces: WorkspaceHistory[]): ProjectSummary[] {
    const settings = this.app.settings.projects ?? {}
    const names = this.app.projectNames
    const openDirs = new Set(this.app.runtimes.map((runtime) => runtime.workspace.dirName))
    return workspaces
      .flatMap(({ dirName, path, sessions, updatedAt }): ProjectSummary[] =>
        path === undefined
          ? []
          : [
              {
                dirName,
                path,
                label: workspaceLabel(dirName, path, names),
                pinned: settings[dirName]?.pinned === true,
                sessions,
                ...(updatedAt === undefined ? {} : { updatedAt }),
                open: openDirs.has(dirName),
              },
            ],
      )
      .sort(
        (left, right) =>
          (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") ||
          left.label.localeCompare(right.label),
      )
  }

  async setProject(dirName: string, project: { name?: string; pinned?: boolean }) {
    await this.app.setProject(dirName, {
      ...(project.name === undefined ? {} : { name: project.name.trim() || undefined }),
      ...(project.pinned === undefined ? {} : { pinned: project.pinned }),
    })
    // Labels ride on every history row, so the scan is redone.
    this.#historyCache = undefined
    this.#markStateDirty()
  }

  async pinSession(id: string, dirName: string, pinned: boolean) {
    await this.app.pinSession(id, dirName, pinned)
    this.#historyCache = undefined
    this.#markStateDirty()
  }

  readProjectInstructions(dirName: string) {
    return readProjectInstructions(sessionDir(dirName))
  }

  writeProjectInstructions(dirName: string, text: string) {
    return this.app.writeProjectInstructions(sessionDir(dirName), text)
  }

  /** Branches a stored session at one of its turns and shows the branch in the active card. */
  async forkSession(
    sessionId: string,
    dirName?: string,
    throughSeq?: number,
  ): Promise<SessionOpResult> {
    if (this.#disposed) return { ok: false, reason: RESTARTING }
    if (this.#locating) return { ok: false, reason: LOCATING }
    if (!sessionId) return { ok: false, reason: "Invalid session id." }
    const folder = await this.#storeFolder(dirName)
    if (!folder) return { ok: false, reason: SESSION_REASONS.unlocated }
    this.#sessionSelecting += 1
    try {
      this.#recordView([this.app.focused])
      const { result } = await this.app.forkSession(
        sessionId,
        { directory: dirName === undefined ? undefined : sessionDir(dirName), cwd: folder },
        throughSeq,
      )
      if (result === "locked") return { ok: false, reason: SESSION_REASONS.locked }
      this.soloPane(this.app.focused.id)
      this.#historyCache = undefined
      this.#markStateDirty()
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    } finally {
      this.#sessionSelecting -= 1
    }
  }

  /**
   * Lists the picker catalog for this machine. PAIR endpoints are user-managed and often offline: a
   * discovery failure empties that section instead of blanking the whole picker, matching the
   * hosted-list behavior.
   */
  async listModels(): Promise<ModelPickerItem[]> {
    const endpoints = this.app.pairEndpoints
    const discovery: Partial<PairDiscovery> =
      endpoints.ollama || endpoints.lmStudio
        ? await (this.options.discoverPair ?? discoverPairModels)(endpoints).catch(() => ({}))
        : {}
    const serverModels = await this.app.models.discoverServers({
      discover: this.options.discoverServer,
    })
    const activeLocal = this.app.models.activeLocal
    const model = this.app.selection?.model
    const items = await (this.options.listPickerItems ?? listModelPickerItems)({
      hostedApiKeys: this.app.hostedApiKeys,
      hiddenModels: new Set(this.app.settings.hiddenModels),
      listHosted: this.options.listHostedModels,
      currentModel: model?.id,
      currentProvider: model?.provider,
      currentPairEngine: model?.provider === "pair" ? model.engine : undefined,
      pairModels: [...(discovery.ollama ?? []), ...(discovery.lmStudio ?? [])],
      serverModels,
      offline: this.app.offline,
      addedModels: this.app.models.added,
      llamaRelease: this.app.models.llama.release,
      loadStatus: this.app.models.load,
      loadedLocalModel: activeLocal
        ? { model: activeLocal.spec.id, contextLength: activeLocal.contextLength }
        : undefined,
      // Over-budget cached models stay listed (selection disabled) so they remain deletable from
      // the catalog.
      includeDownloadedUnavailable: true,
    })
    this.#lastPickerItems = items
    return items
  }

  /**
   * The local models this machine can run and every keyed hosted provider's catalog, hidden
   * models included, fetched together. One provider's failure empties its list without blanking
   * the others.
   */
  async listModelCatalogs(): Promise<ModelCatalogs> {
    const list = this.options.listHostedModels ?? listHostedModels
    const keyed = HOSTED_PROVIDERS.flatMap((provider) => {
      const apiKey = this.app.hostedApiKeys[provider]
      return apiKey ? [{ provider, apiKey }] : []
    })
    const model = this.app.selection?.model
    const [local, ...catalogs] = await Promise.all([
      (this.options.listPickerItems ?? listModelPickerItems)({
        currentModel: model?.id,
        currentProvider: model?.provider,
        addedModels: this.app.models.added,
        llamaRelease: this.app.models.llama.release,
        includeDownloadedUnavailable: true,
      }),
      ...keyed.map(({ provider, apiKey }) => list(provider, apiKey).catch(() => [])),
    ])
    return {
      local: local.filter(
        (item): item is LocalPickerChoice => item.kind === "model" && item.provider === "local",
      ),
      ...Object.fromEntries(keyed.map(({ provider }, index) => [provider, catalogs[index]])),
    }
  }

  /**
   * OpenRouter's model scores, kept for an hour: they change daily at most, and the endpoint
   * allows 500 requests a day. Lists asking at once share one fetch; a failed one is dropped, so
   * the next ask tries again. None without an OpenRouter key.
   */
  async listModelScores(): Promise<ModelScores> {
    const apiKey = this.app.hostedApiKeys.openrouter
    if (!apiKey) return {}
    if (!this.#scores || Date.now() - this.#scores.at >= 3_600_000) {
      const entry = {
        at: Date.now(),
        value: (this.options.listModelScores ?? listModelScores)(apiKey),
      }
      this.#scores = entry
      entry.value.catch(() => {
        if (this.#scores === entry) this.#scores = undefined
      })
    }
    return this.#scores.value
  }

  /**
   * Persists a hosted model's picker visibility; the application's status notice carries it to
   * the renderer, and the next listing reflects it.
   */
  async setModelsHidden(provider: CatalogProvider, ids: string[], hidden: boolean) {
    await this.app.setModelsHidden(provider, ids, hidden)
    this.#lastPickerItems = undefined
  }

  setModelFavorite(key: string, favorite: boolean) {
    return this.app.setModelFavorite(key, favorite)
  }

  setPrimeTeamId(teamId: string) {
    return this.app.setPrimeTeamId(teamId)
  }

  /**
   * Switches the selected model. `id` is the picker item id, or the selectionKey for PAIR entries
   * whose plain ids collide across engines; the row comes from the last listing, refreshed only
   * when the renderer's row is unknown to it. The transaction itself, including click ordering
   * and progress on the row, is the application's.
   */
  async selectModel(id: string): Promise<ModelSelectResult> {
    const item = await this.#pickerChoice(id)
    return item.ok ? this.app.selectModel(item.choice) : item
  }

  /** The picker row for a selection key, from the last listing or a fresh one. */
  async #pickerChoice(
    id: string,
  ): Promise<{ ok: true; choice: ModelPickerChoice } | { ok: false; reason: string }> {
    if (!id) return { ok: false, reason: "Invalid model id." }
    const match = (entry: ModelPickerItem): entry is ModelPickerChoice =>
      entry.kind === "model" && pickerItemKey(entry) === id
    let item = this.#lastPickerItems?.find(match)
    if (!item) {
      try {
        item = (await this.listModels()).find(match)
      } catch (error) {
        return { ok: false, reason: describeError(error) }
      }
      if (this.#disposed) return { ok: false, reason: SELECTION_SUPERSEDED }
      if (!item) return { ok: false, reason: "That model is no longer in the catalog." }
    }
    return { ok: true, choice: item }
  }

  /** Applies and persists a color theme; unknown names are ignored. */
  async setTheme(theme: string) {
    if (!isThemeName(theme)) return
    await saveSelectedTheme(theme)
    this.app.settings.theme = theme
    this.#markStateDirty()
  }

  async setAppIcon(appIcon: AppIcon) {
    await saveAppIcon(appIcon)
    this.app.settings.appIcon = appIcon
    this.#markStateDirty()
  }

  async setTextSize(textSize: TextSize) {
    await saveTextSize(textSize)
    this.app.settings.textSize = textSize
    this.#markStateDirty()
  }

  async setLanguage(language: string) {
    const selected = UI_LANGUAGES.find((known) => known === language)
    if (!selected) return
    this.app.settings.language = selected
    await saveUiLanguage(selected)
    this.#markStateDirty()
  }

  /**
   * Switches reasoning between trace cards and plain muted text, mirroring the TUI's /thinking
   * toggle.
   */
  async setThinkingVisible(visible: boolean) {
    await saveThinkingVisible(visible)
    this.app.settings.thinkingVisible = visible
    this.#markStateDirty()
  }

  async setNotifyOnCompletion(enabled: boolean) {
    await saveNotifyOnCompletion(enabled)
    this.app.settings.notifyOnCompletion = enabled
    this.#markStateDirty()
  }

  setKeepAwake(enabled: boolean) {
    return this.app.setKeepAwake(enabled)
  }

  setOfflineFallback(enabled: boolean) {
    return this.app.setOfflineFallback(enabled)
  }

  async setAlertSound(enabled: boolean) {
    await saveAlertSound(enabled)
    this.app.settings.alertSound = enabled
    this.#markStateDirty()
  }

  async setLocalThinking(model: string, level: string) {
    const draining = this.app.runtimes.some((runtime) => runtime.conversation.draining)
    if (draining || this.app.focused.modelState !== "ready")
      throw new Error("Wait until the local model is ready.")
    await this.app.setLocalThinking(model, level)
    this.#markStateDirty()
  }

  async setPermissionMode(mode: "ask" | "auto") {
    await this.app.setPermissionMode(mode)
    this.#markStateDirty()
  }

  /** Validates a provider's API key against its catalog, then persists and activates it. */
  setHostedApiKey(provider: HostedProvider, apiKey: string): Promise<ModelSelectResult> {
    return attempt(async () => {
      await this.app.setHostedApiKey(provider, apiKey, { list: this.options.listHostedModels })
      this.#lastPickerItems = undefined
      this.#markStateDirty()
    })
  }

  /** Shares discovery, persistence, and active-client refresh with terminal setup. */
  async connectLocalServers(input: LocalServerInputs): Promise<ModelSelectResult> {
    if (this.app.anyBusy) {
      return { ok: false, reason: "Finish the current work before changing local servers." }
    }
    return attempt(async () => {
      await this.app.connectLocalServers(input, {
        discoverPair: this.options.discoverPair,
        discoverServer: this.options.discoverServer,
      })
      this.#lastPickerItems = undefined
      this.#markStateDirty()
    })
  }

  /** Deletes a downloaded local model, clearing the selection first when it is active. */
  deleteLocalModel(modelId: string): Promise<ModelSelectResult> {
    return attempt(async () => {
      await this.app.deleteLocalModel(modelId)
      this.#lastPickerItems = undefined
      this.#markStateDirty()
    })
  }

  discoverHuggingFace() {
    return this.app.discoverHuggingFace()
  }

  searchHuggingFace(filter: { query?: string; author?: string }) {
    return this.app.searchHuggingFace(filter)
  }

  getHuggingFaceModel(repo: string) {
    return this.app.huggingFaceModel(repo)
  }

  addLocalModel(id: string): Promise<SessionOpResult> {
    return attempt(async () => {
      await this.app.addLocalModel(id)
      this.#lastPickerItems = undefined
    })
  }

  async cancelModelDownload(id: string) {
    await this.app.cancelModelDownload(id)
    this.#lastPickerItems = undefined
  }

  checkLocalModelUpdates() {
    return this.app.localModelUpdates()
  }

  getLlamaCpp() {
    return this.app.llamaCppStatus()
  }

  setLlamaCppBuild(build: "latest" | "tested"): Promise<SessionOpResult> {
    return attempt(async () => {
      await this.app.setLlamaCppBuild(build)
      this.#lastPickerItems = undefined
    })
  }

  setLlamaCppAutoUpdate(enabled: boolean): Promise<SessionOpResult> {
    return attempt(() => this.app.setLlamaCppAutoUpdate(enabled))
  }

  listSkills(): Promise<SkillsSummary> {
    return this.app.listSkills(this.#skills)
  }

  setSkillHidden(name: string, hidden: boolean) {
    return this.app.setSkillHidden(name, hidden)
  }

  installSkills(url: string) {
    return this.#manageSkills(() => this.#skills.install(url))
  }

  updateSkills(id: string) {
    return this.#manageSkills(() => this.#skills.update(id))
  }

  removeSkills(id: string) {
    return this.#manageSkills(() => this.#skills.remove(id))
  }

  listMemory() {
    return listMemory(this.app.cwd)
  }

  listOtherAgents() {
    return listOtherAgents(this.app.cwd)
  }

  importOtherAgent(id: OtherAgentId, picks: OtherAgentPicks) {
    return attempt(async () => {
      const { instructions } = await importOtherAgent(this.app.cwd, id, picks)
      // A new ~/AGENTS.md section is instructions for every folder.
      if (instructions) await this.app.reloadSkills(true)
    })
  }

  async setOtherAgentsEnabled(enabled: boolean) {
    await saveOtherAgents(enabled)
    this.app.settings.otherAgents = enabled
    await this.app.reloadSkills(true)
    this.#markStateDirty()
  }

  rememberFact(scope: MemoryScope, fact: string) {
    return attempt(() => remember(scope, fact, this.app.cwd))
  }

  forgetFact(scope: MemoryScope, fact: string) {
    return attempt(() => forget(scope, fact, this.app.cwd))
  }

  /** The catalog is reread so the next turn has the change. */
  #manageSkills(change: () => Promise<unknown>) {
    return attempt(async () => {
      await change()
      await this.app.reloadSkills()
    })
  }

  /** Session-only debug mode; applies from the next turn. */
  setDebugMode(enabled: boolean) {
    this.#debug = enabled
    this.app.debug = enabled
    this.#markStateDirty()
  }

  /** Summarizes the focused session's older turns to free context; refused while it works. */
  async compact(instructions?: string): Promise<SessionOpResult> {
    const refused = await this.app.compact(instructions)
    this.#markStateDirty()
    return refused ? { ok: false, reason: refused } : { ok: true }
  }

  cancelModelSelection() {
    return this.app.cancelModelSelection()
  }

  /** The transcript of one delegated run for the trace view, unless `seen` is still current. */
  getSubagentTrace(toolCallId: string, seen?: number): SubagentTraceView {
    const transcript = this.app.subagents.get(toolCallId)?.transcript
    const revision = transcript?.revision ?? 0
    return revision === seen
      ? { revision }
      : { revision, entries: transcript ? [...transcript.entries] : [] }
  }

  /** Persists the delegated-runs rail preference. */
  async setAgentsPanelVisible(visible: boolean) {
    this.app.settings.subagentPanelVisible = visible
    await saveSubagentPanelVisible(visible)
    this.#markStateDirty()
  }

  async setWorkspacePanelWidth(tab: WorkspacePanelTab, width: number | undefined) {
    const { settings } = this.app
    settings.workspacePanelWidths = withWorkspacePanelWidth(
      settings.workspacePanelWidths,
      tab,
      width,
    )
    await saveWorkspacePanelWidth(tab, width)
    this.#markStateDirty()
  }

  /**
   * Opens the workspace shell unless one is open, and returns what it has printed so far. It starts
   * once the view reports its size, and outlives the renderer: a reload attaches to it again.
   */
  openTerminal() {
    if (this.#terminal) return this.#terminal.history
    this.#terminal = new WorkspaceTerminal(
      this.options.spawnPty(),
      this.app.cwd,
      this.options.sendTerminal,
      () => {
        this.#terminal = undefined
        this.#markStateDirty()
      },
      this.options.platform,
    )
    this.#markStateDirty()
    return ""
  }

  writeTerminal(data: string) {
    this.#terminal?.write(data)
  }

  resizeTerminal(cols: number, rows: number) {
    this.#terminal?.resize(cols, rows)
  }

  closeTerminal() {
    this.#terminal?.kill()
  }

  async markAchievementsSeen() {
    const seen = Object.keys(this.#stats?.achievements ?? {}) as AchievementId[]
    this.app.settings.achievementsSeen = seen
    await saveAchievementsSeen(seen)
    this.#markStateDirty()
  }

  /** The renderer process is gone: every session stops and any unanswered approval is denied. */
  handleRendererGone() {
    this.#rendererGone = true
    for (const runtime of this.app.runtimes) runtime.conversation.stop()
  }

  /** The status bar item's session rows and the session strip: shows an open session. */
  focusSession(id: number) {
    const runtime = this.app.runtimes.find((runtime) => runtime.id === id)
    if (!runtime) return
    // One off screen takes the active card's place; the session there leaves the screen.
    const left = this.#panes.includes(runtime) ? undefined : this.app.focused
    this.app.focus(runtime)
    if (left) this.#recordView([left])
    this.#historyCache = undefined
    this.#markStateDirty()
  }

  /**
   * Shows an open session on one side of the ones on screen: left and top put it first, right
   * and bottom last, and two panes take the axis of that side. A session already on screen moves
   * instead. Beyond MAX_PANES a new one is refused.
   */
  openPane(id: number, side: PaneSide) {
    const runtime = this.app.runtimes.find((entry) => entry.id === id)
    if (!runtime) return
    const fresh = !this.#panes.includes(runtime)
    if (fresh && this.#panes.length >= MAX_PANES) return
    const others = this.#panes.filter((entry) => entry !== runtime)
    this.#panes = side === "left" || side === "top" ? [runtime, ...others] : [...others, runtime]
    if (this.#panes.length === 2)
      this.#paneAxis = side === "left" || side === "right" ? "row" : "column"
    if (fresh) this.#queue(runtime, { op: "reset" })
    this.#recordView()
    this.#markStateDirty()
  }

  /**
   * Puts a session where another is on screen. One arriving from the strip takes the slot and
   * the session there goes back to the strip; two already on screen trade places.
   */
  replacePane(targetId: number, id: number) {
    const target = this.#panes.find((entry) => entry.id === targetId)
    const runtime = this.app.runtimes.find((entry) => entry.id === id)
    if (!target || !runtime || target === runtime) return
    const slot = this.#panes.indexOf(target)
    const shown = this.#panes.indexOf(runtime)
    if (shown >= 0) {
      this.#panes[shown] = target
      this.#panes[slot] = runtime
    } else {
      this.#panes[slot] = runtime
      this.#queued.delete(target)
      this.#queue(runtime, { op: "reset" })
      if (target === this.app.focused) {
        this.app.focus(runtime)
        this.#historyCache = undefined
      }
      this.app.closeIfEmpty(target)
    }
    this.#recordView(shown >= 0 ? [] : [target])
    this.#markStateDirty()
  }

  /** Keeps only one session on screen, as the active one; the others go back to the strip. */
  soloPane(id: number) {
    const runtime = this.#panes.find((entry) => entry.id === id)
    if (!runtime || this.#panes.length === 1) return
    const others = this.#panes.filter((other) => other !== runtime)
    for (const other of others) this.#queued.delete(other)
    this.#panes = [runtime]
    if (runtime !== this.app.focused) {
      this.app.focus(runtime)
      this.#historyCache = undefined
    }
    for (const other of others) this.app.closeIfEmpty(other)
    this.#recordView(others)
    this.#markStateDirty()
  }

  /** Takes a session off screen; closing the active one hands focus to its neighbor. */
  closePane(id: number) {
    const index = this.#panes.findIndex((entry) => entry.id === id)
    if (index < 0 || this.#panes.length === 1) return
    const [runtime] = this.#panes.splice(index, 1)
    this.#queued.delete(runtime)
    if (runtime === this.app.focused) {
      this.app.focus(this.#panes[Math.min(index, this.#panes.length - 1)])
      this.#historyCache = undefined
    }
    this.app.closeIfEmpty(runtime)
    this.#recordView([runtime])
    this.#markStateDirty()
  }

  /**
   * Each session on screen remembers this arrangement, and one the user just took off screen is
   * alone again. Sessions a fresh start pushes off screen together keep theirs.
   */
  #recordView(left: readonly SessionRuntime[] = []) {
    const member = (runtime: SessionRuntime) => {
      const { current, currentDirName } = runtime.sessions
      return current && currentDirName ? [{ id: current.id, dirName: currentDirName }] : []
    }
    const members = this.#panes.flatMap(member)
    const arrange = (runtime: SessionRuntime, shown: typeof members) =>
      runtime.sessions.current?.arrangeView({ members: shown, axis: this.#paneAxis })
    this.#viewWrites = Promise.allSettled([
      this.#viewWrites,
      ...this.#panes
        .filter((runtime) => !left.includes(runtime))
        .map((runtime) => arrange(runtime, members)),
      ...left.map((runtime) => arrange(runtime, member(runtime))),
    ])
  }

  async shutdown() {
    this.#disposed = true
    this.app.routines?.stop()
    if (this.#flushTimer) clearTimeout(this.#flushTimer)
    this.app.models.cancelSelection()
    this.app.conversation.stop()
    this.#terminal?.kill()
    this.#unsubscribe()
    await this.#stopServing()
    await this.#flushing
    await this.#viewWrites
    await this.app.shutdown()
  }

  /** The live application for the current workspace; re-pointed by switchWorkspace. */
  get app(): Application {
    return this.#app
  }

  /** Starts the saved selection; a failure that was not superseded is told in the transcript. */
  async #startSavedSelection() {
    try {
      await this.app.startSavedSelection({ isExiting: () => this.#disposed })
    } catch (error) {
      if (this.#disposed || isAbortError(error)) return
      const name = this.app.selection?.model.displayName ?? "model"
      this.app.transcript.addAssistantMessage(`Could not start ${name}: ${describeError(error)}`)
    }
    this.#markStateDirty()
    this.#flushNow()
  }

  async #refreshStats() {
    // A damaged skills manifest costs the skill achievement, not the whole usage panel.
    const sources = await this.#skills.list().catch(() => [])
    const installs = sources.flatMap((source) => source.installedAt ?? [])
    try {
      this.#stats = await calculateLocalStats({ skillInstalledAt: installs.sort()[0] })
    } catch {
      // Stats are informational; a read failure must not surface as an app error.
      return
    }
    if (!this.#disposed) this.#markStateDirty()
  }

  /** A focused session replaced in place invalidates a prompt whose attachments are being read. */
  #queue(runtime: SessionRuntime, change: TranscriptChange) {
    if (runtime === this.app.focused && change.op === "reset") this.#conversationVersion += 1
    const changes = this.#queued.get(runtime)
    if (changes) changes.push(change)
    else this.#queued.set(runtime, [change])
    this.#scheduleFlush()
  }

  #shippedFor(runtime: SessionRuntime) {
    let shipped = this.#shipped.get(runtime)
    if (!shipped) {
      shipped = new Map()
      this.#shipped.set(runtime, shipped)
    }
    return shipped
  }

  #markStateDirty() {
    this.#stateDirty = true
    this.#scheduleFlush()
  }

  #scheduleFlush() {
    if (this.#disposed || this.#flushTimer) return
    this.#flushTimer = setTimeout(() => this.#flushNow(), FLUSH_INTERVAL_MS)
  }

  #flushNow() {
    if (this.#flushTimer) {
      clearTimeout(this.#flushTimer)
      this.#flushTimer = undefined
    }
    if (this.#disposed) return
    if (this.#flushing) {
      this.#scheduleFlush()
      return
    }
    const queued = [...this.#queued]
    this.#queued.clear()
    const sendState = this.#stateDirty
    this.#stateDirty = false
    if (queued.length === 0 && !sendState) return
    this.#flushing = this.#deliver(queued, sendState).finally(() => {
      this.#flushing = undefined
      if (this.#queued.size > 0 || this.#stateDirty) this.#scheduleFlush()
    })
  }

  /**
   * Compacts queued store mutations into renderer ops and sends them. A session reset and its
   * metadata are one display transaction: keeping the old view intact while history is scanned,
   * where a standalone reset would show Home with the previous session's title and subagents. The
   * other panes' ops ride the same status when one is sent, so a pane appears with its content.
   */
  async #deliver(queued: [SessionRuntime, TranscriptChange[]][], sendState: boolean) {
    const { focused } = this.app
    const ops = compactChanges(
      queued.find(([runtime]) => runtime === focused)?.[1] ?? [],
      focused.transcript.entries,
      this.#shippedFor(focused),
    )
    const panes = queued
      .filter(([runtime]) => runtime !== focused && this.#panes.includes(runtime))
      .map(([runtime, changes]) => ({
        runtime: runtime.id,
        ops: compactChanges(changes, runtime.transcript.entries, this.#shippedFor(runtime)),
      }))
      .filter((pane) => pane.ops.length > 0)
    const reset = ops[0]?.op === "reset"
    if (!reset && ops.length > 0)
      this.#send({ type: "transcript", revision: ++this.#revision, ops })
    if (!reset && !sendState) {
      if (panes.length > 0) this.#send({ type: "transcript", revision: ++this.#revision, panes })
      return
    }
    const revision = ++this.#revision
    const status = await this.#status()
    const sent = this.#sentStatus
    // The baseline is a copy: parts of a status alias state the application mutates in place
    // (a routine's last run is marked seen), and a shared object would hide its own change.
    this.#sentStatus = structuredClone(status)
    this.#send({
      type: "status",
      revision,
      status: sent
        ? Object.fromEntries(
            Object.entries(status).filter(
              ([key, value]) => !isDeepStrictEqual(sent[key as keyof DesktopStatus], value),
            ),
          )
        : status,
      ...(reset ? { ops } : {}),
      ...(panes.length > 0 ? { panes } : {}),
    })
  }

  async #status(): Promise<DesktopStatus> {
    const app = this.app
    // The cached global session scan; invalidated by every operation that creates, opens, or
    // removes one.
    if (this.#historyCache === undefined) {
      const pending = listGlobalHistory(RECENT_ARTIFACTS, {
        open: app.openSessions(this.#panes),
        seeds: [...new Set(app.runtimes.map((runtime) => runtime.workspace.cwd))],
        names: app.projectNames,
        pinned: app.pinnedSessions,
      })
      this.#historyCache = pending
      void pending.catch(() => {
        if (this.#historyCache === pending) this.#historyCache = undefined
      })
    }
    const status = app.status()
    return {
      ...status,
      artifacts: this.#panes.flatMap((runtime) =>
        runtime.artifacts.tabs.map((tab) => ({ runtime: runtime.id, ...tab })),
      ),
      panes: this.#panes.map((runtime) => runtime.id),
      paneAxis: this.#paneAxis,
      needsWorkspace: this.#pendingWorkspace !== undefined,
      routines: this.app.routines?.list() ?? [],
      workspace: { label: app.labelFor(app.focused.workspace), path: app.cwd },
      stats: this.#stats,
      freshAchievements: (Object.keys(this.#stats?.achievements ?? {}) as AchievementId[]).filter(
        (id) => !app.settings.achievementsSeen?.includes(id),
      ),
      agentsPanelVisible: app.settings.subagentPanelVisible ?? true,
      terminal: this.#terminal !== undefined,
      workspacePanelWidths: app.settings.workspacePanelWidths ?? {},
      theme: app.settings.theme ?? "default",
      textSize: app.settings.textSize ?? "default",
      appIcon: app.settings.appIcon ?? DEFAULT_APP_ICON,
      language: app.settings.language ?? "system",
      thinkingVisible: app.settings.thinkingVisible ?? false,
      otherAgentsEnabled: app.settings.otherAgents ?? true,
      notifyOnCompletion: app.settings.notifyOnCompletion ?? true,
      keepAwake: app.settings.keepAwake ?? false,
      alertSound: app.settings.alertSound ?? false,
      offlineFallback: app.settings.offlineFallback ?? true,
      pairConfigured: Boolean(app.pairEndpoints.ollama || app.pairEndpoints.lmStudio),
      debug: this.#debug,
      update: this.#update,
      cli: this.#cli,
      remote: null,
      remoteSaved: app.settings.remote?.url ?? null,
      serve: this.serving,
      runtimePlatform: this.options.platform,
      // Capture all live fields before yielding so a slow history scan cannot mix two sessions'
      // metadata.
      ...(await this.#historyCache.then(({ sessions, artifacts, workspaces }) => ({
        sessions,
        recentArtifacts: artifacts,
        projects: this.#projects(workspaces),
      }))),
    }
  }
}

/**
 * Compacts queued store mutations into renderer ops. `shipped` is what the renderer holds per
 * entry; a streaming message whose text merely grew ships the new tail, not the whole text again.
 */
function compactChanges(
  changes: TranscriptChange[],
  entries: readonly TranscriptEntry[],
  shipped: Map<number, TranscriptEntry>,
) {
  // A reset carries the store's current state, which every change in the batch already reflects.
  if (changes.some((change) => change.op === "reset")) {
    shipped.clear()
    for (const entry of entries) shipped.set(entry.id, entry)
    return [{ op: "reset", entries: [...entries] }] as TranscriptPatchOp[]
  }
  const ops: TranscriptPatchOp[] = []
  const upserted = new Set<number>()
  for (const change of changes) {
    if (change.op === "upsert") {
      const entry = entries.findLast((entry) => entry.id === change.id)
      if (!entry || upserted.has(entry.id)) continue
      upserted.add(entry.id)
      const previous = shipped.get(entry.id)
      shipped.set(entry.id, entry)
      const keys = [
        ...Object.keys(entry),
        ...Object.keys(previous ?? {}),
      ] as (keyof TranscriptEntry)[]
      const grew =
        previous &&
        entry.text.startsWith(previous.text) &&
        keys.every((key) => key === "text" || previous[key] === entry[key])
      ops.push(
        grew
          ? {
              op: "append",
              id: entry.id,
              at: previous.text.length,
              text: entry.text.slice(previous.text.length),
            }
          : { op: "upsert", entry },
      )
    } else if (change.op === "remove") {
      shipped.delete(change.id)
      if (upserted.delete(change.id)) {
        const index = ops.findIndex(
          (op) =>
            (op.op === "upsert" && op.entry.id === change.id) ||
            (op.op === "append" && op.id === change.id),
        )
        if (index !== -1) ops.splice(index, 1)
      }
      ops.push({ op: "remove", id: change.id })
    }
  }
  return ops
}

/**
 * Storage identity for a session row: its dir under the shared sessions root, validated against
 * traversal.
 */
function sessionDir(dirName: string) {
  if (!/^[A-Za-z0-9._-]+$/.test(dirName)) throw new Error("Invalid session directory")
  return join(sessionRootDirectory(), dirName)
}

async function pathExists(path: string) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** The change's complaint is the reason a settings action shows. */
async function attempt(change: () => Promise<unknown>): Promise<SessionOpResult> {
  try {
    await change()
  } catch (error) {
    return { ok: false, reason: describeError(error) }
  }
  return { ok: true }
}
