import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, parse, resolve, sep } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { type AppEvent, Application, formatWorkspaceLabel } from "../../src/app/application.js"
import type { ModelSelection } from "../../src/app/models.js"
import { SESSION_REASONS } from "../../src/app/sessions.js"
import type { TurnResult, TurnRunnerOptions } from "../../src/app/turn-runner.js"
import { describeError } from "../../src/inference/errors.js"
import type { HardwareProbe } from "../../src/inference/hardware.js"
import type { HubModel, HubRepo } from "../../src/inference/huggingface.js"
import { findLocalModel, type LocalModelSpec } from "../../src/inference/local-catalog.js"
import { userMessageText } from "../../src/inference/messages.js"
import type {
  HostedPickerChoice,
  LocalPickerChoice,
  PairPickerChoice,
} from "../../src/inference/picker-catalog.js"
import {
  addUsage,
  type CatalogModel,
  type ChatMessage,
  emptyUsage,
  type FireworksModel,
  type HostedModel,
  type InferenceClient,
  type LocalCatalogModel,
} from "../../src/inference/types.js"
import { localConfigDirectory } from "../../src/local/paths.js"
import { loadLocalSettings, saveSelectedModel } from "../../src/local/settings.js"
import { remember } from "../../src/memory/memory.js"
import type { PermissionRequest } from "../../src/permissions/policy.js"
import type { SkillCatalog } from "../../src/skills/catalog.js"
import { SkillManager } from "../../src/skills/manager.js"
import { createSession, listSessions } from "../../src/storage/session.js"
import { defaultSessionDirectory } from "../../src/storage/session-files.js"
import { acquireSessionLock } from "../../src/storage/session-lock.js"
import { WebClient } from "../../src/web/client.js"
import { useOtisHome } from "./support/otis-home.js"

const mocks = vi.hoisted(() => ({
  executeTurn: vi.fn(),
  listDownloaded: vi.fn<() => Promise<unknown[]>>(async () => []),
  deleteGguf: vi.fn<() => Promise<void>>(async () => {}),
  ensureGguf: vi.fn<typeof import("../../src/inference/gguf-cache.js").ensureLocalGguf>(),
  ggufDownloaded: vi.fn<(spec: LocalModelSpec) => Promise<boolean>>(async () => false),
  listHostedModels: vi.fn<() => Promise<unknown[]>>(async () => []),
  releaseAwake: vi.fn(),
  holdAwake: vi.fn(),
  reachable: vi.fn<() => Promise<boolean>>(async () => true),
  pickerItems: vi.fn<() => Promise<unknown[]>>(async () => []),
  hubModel: vi.fn<(repo: string) => Promise<HubModel>>(),
  hubCommit: vi.fn<(repo: string) => Promise<string>>(),
  searchHubModels: vi.fn<(filter: { query?: string; author?: string }) => Promise<HubRepo[]>>(),
  hardware: undefined as HardwareProbe | undefined,
}))
vi.mock("../../src/inference/huggingface.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/inference/huggingface.js")>()),
  hubModel: mocks.hubModel,
  hubCommit: mocks.hubCommit,
  searchHubModels: mocks.searchHubModels,
}))
// A test that sets `mocks.hardware` sizes models for that computer instead of this one.
vi.mock("../../src/inference/hardware.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/inference/hardware.js")>()
  return {
    ...original,
    detectHardware: async () => mocks.hardware ?? (await original.detectHardware()),
  }
})
vi.mock("../../src/inference/catalog.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/inference/catalog.js")>()),
  hostedProviderReachable: mocks.reachable,
}))
vi.mock("../../src/inference/picker-catalog.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/inference/picker-catalog.js")>()),
  listModelPickerItems: mocks.pickerItems,
}))
vi.mock("../../src/local/keep-awake.js", () => ({ holdAwake: mocks.holdAwake }))
vi.mock("../../src/app/turn-runner.js", () => ({ executeTurn: mocks.executeTurn }))
vi.mock("../../src/inference/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/inference/client.js")>()),
  listHostedModels: mocks.listHostedModels,
}))
vi.mock("../../src/inference/gguf-cache.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/inference/gguf-cache.js")>()
  return {
    ...original,
    ensureLocalGguf: mocks.ensureGguf,
    isLocalGgufDownloaded: mocks.ggufDownloaded,
    listDownloadedLocalModels: mocks.listDownloaded,
    deleteLocalGguf: mocks.deleteGguf,
  }
})

const isolate = useOtisHome()
const fakeClient: InferenceClient = { model: "fake", streamChat: vi.fn(), complete: vi.fn() }
const fakeModel: FireworksModel = {
  provider: "fireworks",
  id: "accounts/fireworks/models/fake",
  displayName: "accounts/fireworks/models/fake",
  supportsImageInput: false,
}
const lfm24: LocalCatalogModel = {
  provider: "local",
  id: "LiquidAI/LFM2.5-24B-A2B",
  displayName: "LFM2.5 24B A2B",
  contextLength: 32_768,
  supportsImageInput: false,
}

/** Puts the focused session on `model` with `client`, the way a committed selection would. */
function serve(
  app: Application,
  client: InferenceClient | undefined,
  model: CatalogModel = fakeModel,
) {
  app.focused.selection = { model, supportsImageInput: model.supportsImageInput, client }
}

beforeEach(() => {
  mocks.executeTurn.mockReset()
  mocks.reachable.mockReset().mockResolvedValue(true)
  // Network checks also ask Parallel; tests never reach it.
  vi.spyOn(WebClient.prototype, "reachable").mockResolvedValue(true)
  mocks.pickerItems.mockReset().mockResolvedValue([])
})

function turnEvents(text: string) {
  return async (options: TurnRunnerOptions): Promise<TurnResult> => {
    await options.onEvent?.({ type: "delta", text })
    const messages: ChatMessage[] = [{ role: "assistant", content: [{ type: "text", text }] }]
    await options.onEvent?.({ type: "complete", messages })
    return { status: "complete", messages, details: {} }
  }
}

/** A real application with a live fake client, the way the desktop suites build one. */
async function ready(prefix = "otis-app-ready-") {
  const app = await Application.create({ cwd: await isolate(prefix), env: {} })
  serve(app, fakeClient)
  return app
}

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Stands in for model preparation: the selection commits by serving the fake client. */
function preparing(
  app: Application,
  during?: (signal: AbortSignal, model: CatalogModel) => Promise<void>,
) {
  return vi.spyOn(app.models, "prepare").mockImplementation(async (model, options) => {
    await during?.(options.signal, model)
    const selection: ModelSelection = {
      model,
      supportsImageInput: model.supportsImageInput,
      client: undefined,
    }
    return {
      selection,
      commit: () => {
        selection.client = fakeClient
      },
      rollback: async () => {},
    }
  })
}

const savedLocal = {
  provider: "local" as const,
  id: "Qwen/Qwen3.8-27B",
  displayName: "Qwen3.8 27B",
  contextLength: 32_768,
  supportsImageInput: false,
}
const localChoice: LocalPickerChoice = {
  kind: "model",
  ...savedLocal,
  available: true,
  recommended: true,
  availabilityLabel: "Est. 32K · Q4_K_M · 18 GB",
  hasDownloadedPacking: true,
  added: false,
  cpuOffload: false,
  downloaded: true,
  active: false,
}
const kimiChoice: HostedPickerChoice = {
  kind: "model",
  provider: "fireworks",
  id: "accounts/fireworks/models/kimi",
  displayName: "Kimi",
  supportsImageInput: false,
  available: true,
  active: false,
}

describe("Application", () => {
  it("retains observed context during input refreshes and resets it for another model or session", async () => {
    const home = await isolate("otis-app-context-")
    const app = await Application.create({ cwd: home, env: {} })
    const client = { model: "fake", streamChat: vi.fn(), complete: vi.fn() }
    serve(app, client)
    const pending = { role: "user" as const, content: "next prompt" }
    app.transcript.observeContext(client, 90_000)
    expect(app.contextTokens()).toBe(90_000)
    expect(app.contextTokens(pending)).toBe(
      90_000 + app.contextEstimator()([pending]) - app.contextEstimator()([]),
    )
    serve(app, { ...client })
    expect(app.contextTokens()).toBe(app.contextEstimator()([]))
    serve(app, client)
    app.transcript.loadCompacted("Summary.", [])
    expect(app.contextTokens()).toBe(app.contextEstimator()(app.transcript.history))
    app.transcript.observeContext(client, 90_000)
    app.sessions.startNew()
    expect(app.contextTokens()).toBe(app.contextEstimator()([]))
    await app.shutdown()
  })

  it("composes workspace, session, and model coordinators without a frontend", async () => {
    const home = await isolate("otis-app-")

    const app = await Application.create({
      cwd: home,
      env: { FIREWORKS_API_KEY: "fw_test" },
    })

    expect(app.cwd).toBe(home)
    expect(app.hostedApiKeys).toEqual({ fireworks: "fw_test" })
    expect(app.settings.model).toBeUndefined()
    expect(app.settings.theme).toBeUndefined()
    expect(app.transcript.entries).toEqual([])
    expect(app.subagents.all).toEqual([])
    expect(app.sessions.current).toBeUndefined()
    expect(app.conversation.busy).toBe(false)
    expect(app.createPermissionPolicy()).toBeDefined()
    await app.shutdown()
  })

  it("shutdown finishes while a permission prompt is unanswered", async () => {
    const home = await isolate("otis-app-quit-")
    const app = await Application.create({
      cwd: home,
      env: { FIREWORKS_API_KEY: "fw_test" },
    })
    serve(app, fakeClient)

    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        await options.agent.onPermissionRequest?.({
          call: { name: "bash", input: { command: "ls" } },
          decision: { effect: "ask", resources: [] },
        })
        return { status: "interrupted", messages: [], details: {} }
      },
    )

    const started = app.conversation.start({ role: "user", content: "run ls" })
    await vi.waitFor(() => expect(app.conversation.busy).toBe(true))
    await app.shutdown()
    expect(app.conversation.busy).toBe(false)
    await expect(started).resolves.toMatchObject({ status: "interrupted" })
  })
})

describe("Application keep awake", () => {
  beforeEach(() => {
    mocks.releaseAwake.mockReset()
    mocks.holdAwake.mockReset().mockReturnValue(mocks.releaseAwake)
  })

  it("holds off sleep only while a turn runs with the setting on, and remembers it", async () => {
    const app = await ready("otis-app-awake-")
    let finish = gate()
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      await finish.promise
      return turnEvents("done")(options)
    })

    finish.resolve()
    await app.conversation.start({ role: "user", content: "off" })
    expect(mocks.holdAwake).not.toHaveBeenCalled()

    await app.setKeepAwake(true)
    expect(mocks.holdAwake).not.toHaveBeenCalled()
    expect((await loadLocalSettings()).keepAwake).toBe(true)

    finish = gate()
    const started = app.conversation.start({ role: "user", content: "on" })
    await vi.waitFor(() => expect(app.conversation.busy).toBe(true))
    expect(mocks.holdAwake).toHaveBeenCalledTimes(1)
    finish.resolve()
    await started
    expect(mocks.releaseAwake).toHaveBeenCalledTimes(1)
    await app.shutdown()
  })

  it("takes and drops the hold when the setting changes mid-turn, releasing it once at the end", async () => {
    const app = await ready("otis-app-awake-toggle-")
    const finish = gate()
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      await finish.promise
      return turnEvents("done")(options)
    })
    const started = app.conversation.start({ role: "user", content: "long" })
    await vi.waitFor(() => expect(app.conversation.busy).toBe(true))

    await app.setKeepAwake(true)
    expect(mocks.holdAwake).toHaveBeenCalledTimes(1)
    await app.setKeepAwake(false)
    expect(mocks.releaseAwake).toHaveBeenCalledTimes(1)
    await app.setKeepAwake(true)
    expect(mocks.holdAwake).toHaveBeenCalledTimes(2)

    const closing = app.shutdown()
    finish.resolve()
    await Promise.all([closing, started])
    expect(mocks.releaseAwake).toHaveBeenCalledTimes(2)
    expect(mocks.holdAwake).toHaveBeenCalledTimes(2)
  })
})

describe("Application prompt admission", () => {
  it("queues a separate follow-up behind a turn whose steering inbox is open", async () => {
    const app = await ready()
    const first = gate()
    let calls = 0
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        calls += 1
        if (calls === 1) await first.promise
        return turnEvents(`reply ${calls}`)(options)
      },
    )
    const { conversation } = app
    await conversation.submit({ role: "user", content: "first" })
    expect(await conversation.submit({ role: "user", content: "later" }, true)).toEqual({
      delivery: "queued",
    })
    expect(calls).toBe(1)
    first.resolve()
    await vi.waitFor(() => expect(calls).toBe(2))
    await conversation.idle()
    const userEntries = app.transcript.entries.filter((entry) => entry.speaker === "You")
    expect(userEntries.map((entry) => entry.text)).toEqual(["first", "later"])
    await app.shutdown()
  })

  it("starts, steers into the running turn, and queues behind it, draining in order", async () => {
    const app = await ready()
    const first = gate()
    let calls = 0
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        calls += 1
        // Close the steering inbox so the follow-up is queued instead of steered.
        await options.agent.steering?.drainOrClose()
        if (calls === 1) await first.promise
        return turnEvents(`reply ${calls}`)(options)
      },
    )
    const { conversation } = app
    expect(await conversation.submit({ role: "user", content: "first" })).toEqual({
      delivery: "started",
    })
    expect(conversation.busy).toBe(true)
    expect(await conversation.submit({ role: "user", content: "second" })).toEqual({
      delivery: "queued",
    })
    expect(calls).toBe(1)

    first.resolve()
    await conversation.idle()
    expect(calls).toBe(2)
    const userEntries = app.transcript.entries.filter((entry) => entry.speaker === "You")
    expect(userEntries.map((entry) => entry.text)).toEqual(["first", "second"])
    expect(userEntries.every((entry) => entry.delivery === undefined)).toBe(true)
    expect(app.status()).toMatchObject({ busy: false, phase: "idle" })
    await app.shutdown()
  })

  it("rejects a prompt whose admission fails and records nothing for it", async () => {
    const app = await ready()
    vi.spyOn(app.sessions, "ensure").mockRejectedValue(new Error("disk full"))
    mocks.executeTurn.mockImplementation(turnEvents("unreachable"))

    await expect(app.conversation.submit({ role: "user", content: "hello" })).rejects.toThrow(
      "The prompt could not be submitted.",
    )
    expect(mocks.executeTurn).not.toHaveBeenCalled()
    expect(app.transcript.entries.some((entry) => entry.speaker === "You")).toBe(false)
    expect(app.transcript.entries.some((entry) => entry.text.includes("disk full"))).toBe(true)
    await app.shutdown()
  })

  it("drains a follow-up whose admission finished after its predecessor completed", async () => {
    const app = await ready()
    const finishFirst = gate()
    const permitAdmission = gate()
    const admissionStarted = gate()
    let calls = 0
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        calls++
        await options.agent.steering?.drainOrClose()
        if (calls === 1) await finishFirst.promise
        return turnEvents("done")(options)
      },
    )
    await app.conversation.submit({ role: "user", content: "first" })
    const ensure = app.sessions.ensure.bind(app.sessions)
    vi.spyOn(app.sessions, "ensure").mockImplementation(async () => {
      admissionStarted.resolve()
      await permitAdmission.promise
      return ensure()
    })
    const followup = app.conversation.submit({ role: "user", content: "second" })
    await admissionStarted.promise
    finishFirst.resolve()
    await app.conversation.idle()
    permitAdmission.resolve()
    expect(await followup).toEqual({ delivery: "queued" })
    await vi.waitFor(() => expect(calls).toBe(2))
    await app.shutdown()
  })

  it("tells the caller why a prompt cannot run instead of dropping it", async () => {
    const app = await ready()
    const { models, conversation } = app
    serve(app, undefined)
    models.setState("starting")
    await expect(conversation.submit({ role: "user", content: "x" })).rejects.toThrow(
      "The model is still starting. Try again in a moment.",
    )
    models.setState("failed", "server did not start")
    await expect(conversation.submit({ role: "user", content: "x" })).rejects.toThrow(
      "server did not start",
    )
    models.setState("unconfigured")
    await expect(conversation.submit({ role: "user", content: "x" })).rejects.toThrow(
      "No model is configured. Set up inference with the Otis CLI first.",
    )
    // A switch may restart the managed server, so a local session waits it out; a hosted one
    // with its client is unaffected.
    serve(app, fakeClient, lfm24)
    let release!: () => void
    const selecting = models.enqueueSelection(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    await expect(conversation.submit({ role: "user", content: "x" })).rejects.toThrow(
      "A model switch is in progress. Try again in a moment.",
    )
    app.extraGate = () => "The window is busy."
    expect(app.admissionGate()).toBe("The window is busy.")
    app.extraGate = undefined
    await vi.waitFor(() => expect(release).toBeDefined())
    release()
    await selecting
    expect(app.admissionGate()).toBeUndefined()
    expect(app.transcript.entries).toHaveLength(0)
    await app.shutdown()
  })

  it("keeps queued work parked while no model can serve it and resumes once one settles", async () => {
    const app = await ready()
    mocks.executeTurn.mockImplementation(turnEvents("ran"))
    serve(app, undefined)
    app.models.setState("failed", "model failed to load")
    // Admitted to the session, waiting for a driver: never lost, never run into the void.
    await app.conversation.queue({ role: "user", content: "hold this" })
    app.conversation.drain()
    expect(mocks.executeTurn).not.toHaveBeenCalled()
    const parked = () => app.transcript.entries.some((entry) => entry.delivery === "queued")
    expect(parked()).toBe(true)

    // A selection settling with a client re-drives the backlog.
    await app.models.enqueueSelection(async () => serve(app, fakeClient))
    await vi.waitFor(() => expect(mocks.executeTurn).toHaveBeenCalledOnce())
    expect(JSON.stringify(mocks.executeTurn.mock.calls[0]?.[0].input)).toContain("hold this")
    await app.conversation.idle()
    expect(parked()).toBe(false)
    await app.shutdown()
  })

  it("brokers permission requests, ignores stale replies, and denies them on stop", async () => {
    const app = await ready()
    const ask = (command: string): PermissionRequest => ({
      call: { name: "bash", input: { command } },
      decision: { effect: "ask", resources: [command] },
    })
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        const allowed = await options.agent.onPermissionRequest?.(ask("bun test"))
        return turnEvents(allowed ? "allowed" : "denied")(options)
      },
    )
    const requests: unknown[] = []
    app.subscribe((event) => {
      if (event.type === "permission") requests.push(event.request)
    })
    await app.conversation.submit({ role: "user", content: "run the tests" })
    await vi.waitFor(() => expect(app.permissions.current).not.toBeNull())
    expect(app.status().permission).toMatchObject({
      label: "Running command: bun test",
      kind: "shell",
      resources: ["bun test"],
    })
    const pending = app.permissions.current
    if (!pending) throw new Error("expected a pending permission request")
    app.permissions.respond(999_999, true)
    expect(app.permissions.current).toBe(pending)
    app.permissions.respond(pending.id, false)
    await app.conversation.idle()
    expect(app.permissions.current).toBeNull()
    expect(app.transcript.entries.some((entry) => entry.text === "denied")).toBe(true)
    expect(requests).toEqual([pending, null])

    // An unanswered request is denied by Stop, and the approval card clears with it.
    let observed: boolean | undefined
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        observed = await options.agent.onPermissionRequest?.(ask("rm -rf build"))
        return { status: "interrupted", messages: [], details: {} }
      },
    )
    await app.conversation.submit({ role: "user", content: "clean the build" })
    await vi.waitFor(() => expect(app.permissions.current).not.toBeNull())
    app.conversation.stop()
    await app.conversation.idle()
    expect(observed).toBe(false)
    expect(app.permissions.current).toBeNull()
    await app.shutdown()
  })
})

describe.runIf(process.platform === "linux")("Application Omarchy usage", () => {
  it("refreshes Otis' agents-panel record when a turn settles", async () => {
    const app = await ready()
    // The state root is the isolated home; Omarchy's directory marks the machine as Omarchy.
    const state = join(process.env.XDG_STATE_HOME as string, "omarchy")
    await mkdir(state)
    mocks.executeTurn.mockImplementation(turnEvents("done"))
    await app.conversation.submit({ role: "user", content: "hello" })
    await app.conversation.idle()

    const file = join(state, "agents", "usage", "otis.json")
    const record = await vi.waitFor(async () => JSON.parse(await readFile(file, "utf8")))
    expect(record).toMatchObject({
      id: "otis",
      name: "Otis",
      // No attributed usage yet, so the current hosted selection stands in.
      tierLabel: "Hosted",
      totalPrompts: 1,
      totalSessions: 1,
      todayPrompts: 1,
    })
  })
})

describe("Application runtime housekeeping", () => {
  it("closes an empty idle runtime an interface no longer shows", async () => {
    const app = await Application.create({ cwd: await isolate("otis-app-") })
    try {
      const spare = app.addRuntime()
      const statuses: number[] = []
      app.subscribe((event) => {
        if (event.type === "status") statuses.push(app.runtimes.length)
      })
      app.closeIfEmpty(spare)
      await vi.waitFor(() => expect(app.runtimes).toHaveLength(1))
      expect(statuses).toContain(1)
      // The focused runtime is never closed from under the interface this way.
      app.closeIfEmpty(app.focused)
      expect(app.runtimes).toHaveLength(1)
    } finally {
      await app.shutdown()
    }
  })
})

describe("Application offline fallback", () => {
  const downloaded = () => ({ ...localChoice, downloaded: true })
  const omlx = (id: string) => ({
    provider: "omlx" as const,
    id,
    displayName: id,
    contextLength: 32_768,
    supportsImageInput: false,
    baseURL: "http://127.0.0.1:8000/v1",
  })
  const notices = (app: Application) =>
    app.transcript.entries
      .filter((entry) => entry.network)
      .map(({ network, text }) => ({ network, text }))

  /**
   * A watching app with a conversation under way whose providers stop answering, with `pick` the
   * models it may move to.
   */
  async function offline(pick: unknown[] = [downloaded()]) {
    const app = await ready("otis-app-offline-")
    app.transcript.addUserMessage("hello")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue(pick)
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    return app
  }

  it("moves an idle hosted session on-device while offline, and back once online", async () => {
    const app = await offline()
    try {
      expect(app.focused.selection?.model).toMatchObject({ provider: "local", id: savedLocal.id })
      expect(app.status().offline).toEqual({ returnsTo: fakeModel.displayName })
      // The saved default stays the hosted model: a restart while offline moves again.
      expect((await loadLocalSettings()).model).toBeUndefined()

      mocks.reachable.mockResolvedValue(true)
      await app.checkNetwork()
      expect(app.focused.selection?.model).toEqual(fakeModel)
      expect(app.status().offline).toBeNull()
      expect(notices(app)).toEqual([
        { network: "offline", text: "Switched to Qwen3.8 27B on this machine" },
        { network: "online", text: `Switched back to ${fakeModel.displayName}` },
      ])
    } finally {
      await app.shutdown()
    }
  })

  it("moves an empty session without a word, so it stays empty", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toMatchObject({ provider: "local", id: savedLocal.id })
    mocks.reachable.mockResolvedValue(true)
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    expect(app.transcript.entries).toEqual([])
    await app.shutdown()
  })

  it("prefers a model whose window holds the conversation, else the first one", async () => {
    const small = { ...downloaded(), contextLength: 32_768 }
    const large = {
      ...downloaded(),
      id: "LiquidAI/LFM2.5-24B-A2B",
      displayName: "LFM2.5 24B",
      contextLength: 262_144,
    }
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([small, large])
    app.transcript.observeContext(fakeClient, 50_000)
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toMatchObject({ id: large.id })

    // Too long for either: the first one takes over and compacts it.
    mocks.reachable.mockResolvedValue(true)
    await app.checkNetwork()
    app.transcript.observeContext(fakeClient, 500_000)
    mocks.reachable.mockResolvedValue(false)
    await app.checkNetwork()
    expect(app.focused.selection?.model).toMatchObject({ id: small.id })
    await app.shutdown()
  })

  it("prefers a running server's model, the last one used first", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    app.transcript.addUserMessage("hello")
    app.settings.lastLocalModel = "omlx:qwen-coder"
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({
      omlx: [omlx("gemma"), omlx("qwen-coder")],
    })
    mocks.pickerItems.mockResolvedValue([downloaded()])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toMatchObject({ provider: "omlx", id: "qwen-coder" })
    expect(notices(app)).toEqual([{ network: "offline", text: "Switched to qwen-coder on oMLX" }])
    await app.shutdown()
  })

  it("stays on the hosted model with the setting off, still showing it is offline", async () => {
    const app = await ready("otis-app-offline-")
    await app.setOfflineFallback(false)
    expect((await loadLocalSettings()).offlineFallback).toBe(false)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    expect(app.status().offline).toEqual({ returnsTo: null })
    expect(notices(app)).toEqual([])
    await app.shutdown()
  })

  it("keeps a model the user picked while offline when the network returns", async () => {
    const app = await offline()
    await app.selectModel(lfm24, { persist: async () => {} })
    mocks.reachable.mockResolvedValue(true)
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(lfm24)
    expect(notices(app)).toEqual([
      { network: "offline", text: "Switched to Qwen3.8 27B on this machine" },
    ])
    await app.shutdown()
  })

  it("passes over a downloaded model whose runtime would have to download", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    app.transcript.addUserMessage("hello")
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(false)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    expect(notices(app)).toEqual([
      {
        network: "offline",
        text: "Downloaded models need their llama.cpp runtime, which downloads next time you're online",
      },
    ])
    await app.shutdown()
  })

  it("says once why the model it chose could not start", async () => {
    const app = await ready("otis-app-offline-")
    app.transcript.addUserMessage("hello")
    vi.spyOn(app.models, "prepare").mockRejectedValue(new Error("The disk is full."))
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    expect(notices(app)).toEqual([
      { network: "offline", text: "Qwen3.8 27B could not start: The disk is full." },
    ])
    await app.shutdown()
  })

  it("installs the runtime the offline move would need while still online", async () => {
    const app = await ready("otis-app-offline-")
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(false)
    const install = vi.spyOn(app.models.llama, "installRuntime").mockResolvedValue()
    mocks.pickerItems.mockResolvedValue([downloaded()])
    app.watchNetwork()
    await app.checkNetwork()
    await vi.waitFor(() => expect(install).toHaveBeenCalled())
    expect(app.focused.selection?.model).toEqual(fakeModel)
    await app.shutdown()
  })

  it("installs nothing ahead with the setting off or a server to move to", async () => {
    const app = await ready("otis-app-offline-")
    const discover = vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(false)
    const install = vi.spyOn(app.models.llama, "installRuntime").mockResolvedValue()
    mocks.pickerItems.mockResolvedValue([downloaded()])
    await app.setOfflineFallback(false)
    app.watchNetwork()
    await app.checkNetwork()
    await app.setOfflineFallback(true)
    discover.mockResolvedValue({ omlx: [omlx("gemma")] })
    await app.checkNetwork()
    // Online, only the ahead-of-time install looks for servers (turning the setting on checks
    // too): once it has, it chose the server.
    await vi.waitFor(() => expect(discover).toHaveBeenCalled())
    expect(install).not.toHaveBeenCalled()
    await app.shutdown()
  })

  it("survives a check that cannot read what is on this machine", async () => {
    const app = await ready("otis-app-offline-")
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    mocks.pickerItems.mockRejectedValue(new Error("The model cache is unreadable."))
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    // Background checks must never reject: an unhandled rejection ends the process.
    await expect(app.checkNetwork()).resolves.toBeUndefined()
    expect(app.status().offline).toEqual({ returnsTo: null })
    expect(app.focused.selection?.model).toEqual(fakeModel)
    await app.shutdown()
  })

  it("says once that nothing on this machine can take over", async () => {
    const app = await offline([])
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    expect(notices(app)).toEqual([
      {
        network: "offline",
        text: "No model on this machine can take over. Download one from the model picker to keep working offline",
      },
    ])
    mocks.reachable.mockResolvedValue(true)
    await app.checkNetwork()
    await app.checkNetwork()
    expect(notices(app).at(-1)).toEqual({
      network: "online",
      text: "Hosted models are reachable again",
    })
    expect(notices(app)).toHaveLength(2)
    await app.shutdown()
  })

  it("tells an empty session why nothing took over once it has a conversation", async () => {
    const app = await ready("otis-app-offline-")
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    mocks.pickerItems.mockResolvedValue([])
    mocks.reachable.mockResolvedValue(false)
    app.watchNetwork()
    await app.checkNetwork()
    expect(app.transcript.entries).toEqual([])
    app.transcript.addUserMessage("hello")
    await app.checkNetwork()
    expect(notices(app)).toEqual([
      {
        network: "offline",
        text: "No model on this machine can take over. Download one from the model picker to keep working offline",
      },
    ])
    mocks.reachable.mockResolvedValue(true)
    await app.checkNetwork()
    expect(notices(app).at(-1)).toEqual({
      network: "online",
      text: "Hosted models are reachable again",
    })
    await app.shutdown()
  })

  it("moves a session that was working once its turn ends", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    const turn = gate()
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      await turn.promise
      return turnEvents("done")(options)
    })
    app.watchNetwork()
    await app.conversation.submit({ role: "user", content: "hello" })
    mocks.reachable.mockResolvedValue(false)
    await app.checkNetwork()
    expect(app.focused.selection?.model).toEqual(fakeModel)
    turn.resolve()
    await app.conversation.idle()
    await vi.waitFor(() =>
      expect(app.focused.selection?.model).toMatchObject({ provider: "local" }),
    )
    await app.shutdown()
  })

  it("reruns a turn on-device when its first request fails because the network went", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    app.watchNetwork()
    await app.checkNetwork()
    const providers: string[] = []
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      providers.push(app.focused.selection?.model.provider ?? "")
      if (providers.length > 1) return turnEvents("answered offline")(options)
      mocks.reachable.mockResolvedValue(false)
      await options.onEvent?.({ type: "model" } as never)
      return {
        status: "error",
        message: "The server could not be reached.",
        messages: [],
        details: {},
      }
    })
    await app.conversation.submit({ role: "user", content: "hello" })
    await app.conversation.idle()
    expect(providers).toEqual(["fireworks", "local"])
    const shown = app.transcript.entries.map(({ kind, text }) => ({ kind, text }))
    expect(shown).toEqual([
      { kind: "message", text: "hello" },
      { kind: "notice", text: "Switched to Qwen3.8 27B on this machine" },
      { kind: "message", text: "answered offline" },
    ])
    await app.shutdown()
  })

  it("cuts a hosted stream the lost network left hanging and reruns the turn on-device", async () => {
    const app = await ready("otis-app-offline-")
    const thinking = () => app.transcript.entries.some((entry) => entry.kind === "reasoning")
    const texts = () => app.transcript.entries.map((entry) => entry.text)
    // What the session shows while the on-device model loads.
    let loading: { texts: string[]; thinking: boolean; phase: string } | undefined
    preparing(app, async () => {
      loading = { texts: texts(), thinking: thinking(), phase: app.conversation.phase }
    })
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    app.watchNetwork()
    await app.checkNetwork()
    // A response that starts thinking, then hangs on a dead connection until its request ends.
    const stalled: InferenceClient = {
      model: "stalled",
      async *streamChat(options) {
        yield { type: "reasoning_delta", field: "reasoning_content", text: "Let me think" }
        await new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(options.signal?.reason))
        })
      },
      complete: vi.fn(),
    }
    serve(app, stalled)
    const providers: string[] = []
    const steered: ChatMessage[] = []
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      providers.push(app.focused.selection?.model.provider ?? "")
      steered.push(...((await options.agent.steering?.drain()) ?? []))
      if (providers.length > 1) return turnEvents("answered offline")(options)
      // As the agent streams: the thinking shows, and a failure closes what was steered into
      // the failed turn.
      await options.onEvent?.({ type: "model" } as never)
      try {
        const request = { messages: [], signal: options.agent.signal }
        for await (const event of options.agent.client.streamChat(request)) {
          if (event.type !== "reasoning_delta") continue
          const reasoning = { type: "reasoning", reasoningId: "r1", field: event.field } as const
          await options.onEvent?.({ ...reasoning, phase: "start", startedAt: "" })
          await options.onEvent?.({ ...reasoning, phase: "delta", text: event.text })
          await options.onEvent?.({ type: "delta", text: "A partial answer" })
        }
        return { status: "complete", messages: [], details: {} }
      } catch (error) {
        const steering = (await options.agent.steering?.close()) ?? []
        const messages = [options.input as ChatMessage, ...steering]
        return { status: "error", message: describeError(error), messages, details: {} }
      }
    })
    const submitted = app.conversation.submit({ role: "user", content: "hello" })
    await vi.waitFor(() => expect(thinking()).toBe(true))
    await app.conversation.steer({ role: "user", content: "and be brief" })
    // Wi-Fi goes off: the watcher sees the addresses change and no provider answers.
    mocks.reachable.mockResolvedValue(false)
    await app.checkNetwork()
    await submitted
    await app.conversation.idle()
    expect(providers).toEqual(["fireworks", "local"])
    expect(steered).toEqual([{ role: "user", content: "and be brief" }])
    // The move is told as it starts, with the hosted attempt's output already gone, and the
    // same notice then says it is done.
    expect(loading).toEqual({
      texts: ["hello", "and be brief", "Starting Qwen3.8 27B on this machine…"],
      thinking: false,
      phase: "working",
    })
    expect(thinking()).toBe(false)
    expect(texts()).toEqual([
      "hello",
      "and be brief",
      "Switched to Qwen3.8 27B on this machine",
      "answered offline",
    ])
    await app.shutdown()
  })

  it("offers the web tools only while Parallel answers, on hosted and local models alike", async () => {
    const app = await ready("otis-app-offline-")
    serve(app, fakeClient, lfm24)
    const web = vi.mocked(WebClient.prototype.reachable).mockResolvedValue(false)
    const tools: string[][] = []
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      tools.push((options.agent.tools ?? []).map((tool) => tool.name))
      return turnEvents("done")(options)
    })
    app.watchNetwork()
    await app.checkNetwork()
    await app.conversation.submit({ role: "user", content: "no web" })
    await app.conversation.idle()
    web.mockResolvedValue(true)
    await app.checkNetwork()
    await app.conversation.submit({ role: "user", content: "web again" })
    await app.conversation.idle()
    expect(tools[0]).not.toContain("web_search")
    expect(tools[0]).not.toContain("web_read")
    expect(tools[1]).toContain("web_search")
    expect(tools[1]).toContain("web_read")
    // A local-only session never counts as offline: no hosted provider was asked.
    expect(app.status().offline).toBeNull()
    expect(mocks.reachable).not.toHaveBeenCalled()
    await app.shutdown()
  })

  it("does not rerun a turn that already ran a tool, which could repeat its work", async () => {
    const app = await ready("otis-app-offline-")
    preparing(app)
    vi.spyOn(app.models, "discoverServers").mockResolvedValue({})
    vi.spyOn(app.models.llama, "runtimeInstalled").mockResolvedValue(true)
    mocks.pickerItems.mockResolvedValue([downloaded()])
    app.watchNetwork()
    await app.checkNetwork()
    mocks.executeTurn.mockImplementation(async (options: TurnRunnerOptions) => {
      mocks.reachable.mockResolvedValue(false)
      await options.onEvent?.({ type: "delta", text: "partial" })
      const tool = { type: "tool", toolCallId: "t1", label: "Running command: ls" }
      await options.onEvent?.({ ...tool, phase: "start", activityKind: "command" } as never)
      return { status: "error", message: "The connection was closed.", messages: [], details: {} }
    })
    await app.conversation.submit({ role: "user", content: "hello" })
    await app.conversation.idle()
    expect(mocks.executeTurn).toHaveBeenCalledOnce()
    await app.shutdown()
  })
})

describe("Application permissions", () => {
  const ask = (command: string): PermissionRequest => ({
    call: { name: "bash", input: { command } },
    decision: { effect: "ask", resources: [command] },
  })

  it("shows the broker head with its session, counts the rest, and denies all on shutdown", async () => {
    const app = await ready()
    let allowed: boolean | undefined
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        allowed = await options.agent.onPermissionRequest?.(ask("bun test"))
        return { status: "interrupted", messages: [], details: {} }
      },
    )
    const heads: unknown[] = []
    app.subscribe((event) => {
      if (event.type === "permission") heads.push(event.request)
    })
    await app.conversation.submit({ role: "user", content: "run the tests" })
    await vi.waitFor(() => expect(app.status().permission).not.toBeNull())
    expect(app.status()).toMatchObject({
      permission: {
        label: "Running command: bun test",
        runtime: app.conversation.id,
        sessionTitle: app.sessions.activeLabel(),
      },
      permissionQueue: 0,
    })

    // Another runtime's request queues behind the head: counted, not shown, and not this
    // conversation's.
    const other = app.permissions.request(
      { runtime: 999, title: () => "Other" },
      ask("ls"),
      new AbortController().signal,
    )
    expect(app.status()).toMatchObject({
      permission: { runtime: app.conversation.id },
      permissionQueue: 1,
    })
    expect(app.permissions.pending.map((request) => request.runtime)).toEqual([
      app.conversation.id,
      999,
    ])
    expect(heads).toEqual([app.permissions.current])

    // Stopping the conversation denies its own request only; the other one becomes the head.
    app.conversation.stop()
    await app.conversation.idle()
    expect(allowed).toBe(false)
    expect(app.status()).toMatchObject({
      permission: { runtime: 999, sessionTitle: "Other", label: "Inspecting files: ls" },
      permissionQueue: 0,
    })
    expect(heads).toHaveLength(2)

    await app.shutdown()
    await expect(other).resolves.toBe(false)
    expect(app.status()).toMatchObject({ permission: null, permissionQueue: 0 })
    expect(heads.at(-1)).toBeNull()
  })
})

describe("Application status", () => {
  const kimi = {
    provider: "fireworks" as const,
    id: "accounts/fireworks/models/kimi",
    displayName: "Kimi",
    contextLength: 128_000,
    supportsImageInput: true,
  }

  it("reports the saved hosted selection as ready with its display metadata", async () => {
    const home = await isolate("otis-app-status-")
    await saveSelectedModel(kimi)
    const app = await Application.create({ cwd: home, env: { FIREWORKS_API_KEY: "fw_test" } })
    const status = app.status()
    expect(status).toMatchObject({
      busy: false,
      phase: "idle",
      model: { id: kimi.id, provider: "fireworks", displayName: "Kimi", supportsImageInput: true },
      modelState: "ready",
      modelError: undefined,
      modelLoad: null,
      session: null,
      diffs: { added: 0, removed: 0 },
      contextLimit: app.models.autoCompactAtTokens(kimi),
      permission: null,
      permissionQueue: 0,
      localThinking: null,
      permissionMode: "auto",
      hostedConfigured: {
        fireworks: true,
        together: false,
        baseten: false,
        primeintellect: false,
        river: false,
      },
      pairEndpoints: {},
      servers: {},
      subagents: [],
    })
    expect(status.contextTokens).toBe(app.contextTokens())

    // Losing the client exposes the explicit state; a live client always reads as ready.
    serve(app, undefined, kimi)
    app.models.setState("failed", "server went away")
    expect(app.status()).toMatchObject({ modelState: "failed", modelError: "server went away" })
    serve(app, fakeClient, kimi)
    expect(app.status()).toMatchObject({ modelState: "ready", modelError: undefined })
    await app.shutdown()
  })

  it("starts a saved local model as starting and reports a failed or cancelled start", async () => {
    const home = await isolate("otis-app-start-")
    await saveSelectedModel({
      provider: "local",
      id: "Qwen/Qwen3.8-27B",
      displayName: "Qwen3.8 27B",
      contextLength: 32_768,
      supportsImageInput: false,
    })
    const app = await Application.create({ cwd: home, env: {} })
    expect(app.status()).toMatchObject({ modelState: "starting", model: { provider: "local" } })

    vi.spyOn(app.models, "prepare").mockRejectedValueOnce(new Error("no space left"))
    await expect(app.startSavedSelection()).rejects.toThrow("no space left")
    expect(app.status()).toMatchObject({ modelState: "failed", modelError: "no space left" })

    // A cancelled start is not a failure of the model, but nothing can serve prompts either.
    app.models.setState("starting")
    await app.cancelModelSelection()
    expect(app.status()).toMatchObject({
      modelState: "failed",
      modelError: "The model start was cancelled.",
    })

    const unconfigured = await Application.create({ cwd: home, env: {} })
    unconfigured.focused.selection = undefined
    expect(await unconfigured.startSavedSelection()).toBe("unconfigured")
    expect(unconfigured.status().modelState).toBe("unconfigured")
    await app.shutdown()
    await unconfigured.shutdown()
  })

  it("fans model, session, and transcript changes into one subscription", async () => {
    const home = await isolate("otis-app-events-")
    const app = await Application.create({ cwd: home, env: {} })
    const events: AppEvent["type"][] = []
    const unsubscribe = app.subscribe((event) => events.push(event.type))

    app.models.setLoad({ modelId: "x", status: { label: "Loading", kind: "progress" } })
    app.sessions.addDiff(2, 1)
    app.transcript.addAssistantMessage("note")
    expect(events).toEqual(["status", "status", "transcript"])
    expect(app.status()).toMatchObject({
      modelLoad: { modelId: "x", status: { label: "Loading", kind: "progress" } },
      diffs: { added: 2, removed: 1 },
    })

    unsubscribe()
    app.models.setLoad(undefined)
    expect(events).toHaveLength(3)
    await app.shutdown()
  })
})

describe("Application model transactions", () => {
  beforeEach(() => {
    mocks.listDownloaded.mockReset().mockResolvedValue([])
    mocks.deleteGguf.mockReset().mockResolvedValue(undefined)
  })

  it("lets a model picked during the saved model's startup supersede it, never the reverse", async () => {
    const home = await isolate("otis-app-boot-")
    await saveSelectedModel(savedLocal)
    const app = await Application.create({ cwd: home, env: { FIREWORKS_API_KEY: "fw" } })
    // The saved model's startup is slow like a long download; a real prepare rejects when
    // aborted. If nothing aborts it, it commits late, over any selection made in the meantime.
    const prepare = preparing(app, async (signal, model) => {
      if (model.provider !== "local") return
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 100)
        signal.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        })
      })
    })
    const booting = app.startSavedSelection()
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
    expect(app.status().modelState).toBe("starting")

    expect(await app.selectModel(kimiChoice)).toEqual({ ok: true })
    expect(await booting).toBe("superseded")
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(app.selection?.model.id).toBe(kimiChoice.id)
    expect(app.status()).toMatchObject({ modelState: "ready", modelLoad: null })
    expect((await loadLocalSettings()).model).toBe(kimiChoice.id)
    await app.shutdown()
  })

  it("selects a picker row: shortcuts an active live row, refuses unavailable ones, keeps failures on the row", async () => {
    const app = await ready("otis-app-select-")
    const prepare = preparing(app)
    expect(await app.selectModel({ ...kimiChoice, id: fakeModel.id, active: true })).toEqual({
      ok: true,
    })
    expect(prepare).not.toHaveBeenCalled()
    expect(
      await app.selectModel({ ...localChoice, available: false, availabilityLabel: "Needs 48 GB" }),
    ).toEqual({ ok: false, reason: "Needs 48 GB" })

    prepare.mockRejectedValueOnce(new Error("server did not start"))
    expect(await app.selectModel(localChoice)).toEqual({
      ok: false,
      reason: "server did not start",
    })
    // A restored previous model stays ready; the failure stays on the row.
    expect(app.status()).toMatchObject({
      modelState: "ready",
      modelLoad: {
        modelId: `local:${localChoice.id}`,
        status: { label: "Failed: server did not start" },
      },
    })

    expect(await app.selectModel(localChoice)).toEqual({ ok: true })
    expect(app.selection?.model.id).toBe(localChoice.id)
    expect((await loadLocalSettings()).modelProvider).toBe("local")
    await app.shutdown()
  })

  it("bills Prime Intellect to a team once one is set and rebuilds that provider's client", async () => {
    const app = await ready("otis-app-team-")
    preparing(app)
    const glm = {
      provider: "primeintellect" as const,
      id: "z-ai/glm-5.3",
      displayName: "GLM 5.3",
      supportsImageInput: false,
    }
    await app.setHostedApiKey("primeintellect", "pi_key", { list: async () => [glm] })
    expect(await app.selectModel(glm)).toEqual({ ok: true })
    const before = app.focused.selection?.client
    expect(app.status().primeTeamId).toBeNull()
    await app.setPrimeTeamId(" team_abc ")
    expect(app.status().primeTeamId).toBe("team_abc")
    expect((await loadLocalSettings()).primeintellectTeamId).toBe("team_abc")
    expect(app.focused.selection?.client).not.toBe(before)
    await app.setPrimeTeamId("")
    expect(app.status().primeTeamId).toBeNull()
    await app.shutdown()
  })

  it("hides and shows hosted models for the picker and persists the choice", async () => {
    const app = await ready("otis-app-hidden-")
    expect(app.status().hiddenModels).toEqual([])
    await app.setModelsHidden("together", ["moonshotai/Kimi-K3"], true)
    await app.setModelsHidden("baseten", ["zai-org/GLM-5.3"], true)
    expect(app.status().hiddenModels).toEqual([
      "together:moonshotai/Kimi-K3",
      "baseten:zai-org/GLM-5.3",
    ])
    expect((await loadLocalSettings()).hiddenModels).toEqual([
      "together:moonshotai/Kimi-K3",
      "baseten:zai-org/GLM-5.3",
    ])
    await app.setModelsHidden("together", ["moonshotai/Kimi-K3"], false)
    expect(app.status().hiddenModels).toEqual(["baseten:zai-org/GLM-5.3"])
    // Several models at once land in one save, and showing them again removes each.
    await app.setModelsHidden("together", ["a/one", "a/two"], true)
    expect((await loadLocalSettings()).hiddenModels).toEqual([
      "baseten:zai-org/GLM-5.3",
      "together:a/one",
      "together:a/two",
    ])
    await app.setModelsHidden("together", ["a/one", "a/two"], false)
    expect(app.status().hiddenModels).toEqual(["baseten:zai-org/GLM-5.3"])
    await app.shutdown()
  })

  it("favorites picker rows of any provider, persists them, and reports them in status", async () => {
    const app = await ready("otis-app-favorite-")
    const events: string[] = []
    app.subscribe((event) => events.push(event.type))
    expect(app.status().favoriteModels).toEqual([])
    await app.setModelFavorite("local:LiquidAI/LFM2.5-24B-A2B", true)
    await app.setModelFavorite("pair:ollama:qwen3:8b", true)
    await app.setModelFavorite("local:LiquidAI/LFM2.5-24B-A2B", true)
    expect(app.status().favoriteModels).toEqual([
      "local:LiquidAI/LFM2.5-24B-A2B",
      "pair:ollama:qwen3:8b",
    ])
    expect((await loadLocalSettings()).favoriteModels).toEqual([
      "local:LiquidAI/LFM2.5-24B-A2B",
      "pair:ollama:qwen3:8b",
    ])
    expect(events).toContain("status")
    await app.setModelFavorite("local:LiquidAI/LFM2.5-24B-A2B", false)
    await app.setModelFavorite("pair:ollama:qwen3:8b", false)
    expect(app.status().favoriteModels).toEqual([])
    expect((await loadLocalSettings()).favoriteModels).toBeUndefined()
    await app.shutdown()
  })

  it("keeps a switched-off skill loaded but out of the model's offer, and remembers it", async () => {
    const app = await ready("otis-app-hidden-skill-")
    const directory = join(app.cwd, ".agents", "skills", "review")
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, "SKILL.md"),
      "---\nname: review\ndescription: Review changes.\n---\nLook closely.\n",
    )
    await app.reloadSkills()
    // What a turn is offered: the catalog the turn runner receives.
    mocks.executeTurn.mockImplementation(turnEvents("ok"))
    const offered = async () => {
      await app.conversation.start({ role: "user", content: "go" })
      const { skills } = mocks.executeTurn.mock.lastCall?.[0].agent as { skills: SkillCatalog }
      return skills
    }
    expect((await offered()).skills.map((skill) => skill.name)).toContain("review")

    await app.setSkillHidden("review", true)
    const without = await offered()
    expect(without.skills.map((skill) => skill.name)).not.toContain("review")
    expect(without.byName.has("review")).toBe(false)
    expect(app.skills.byName.has("review")).toBe(true)
    expect((await loadLocalSettings()).hiddenSkills).toEqual(["review"])

    await app.setSkillHidden("review", false)
    expect(await offered()).toBe(app.focused.workspace.skills)
    expect((await loadLocalSettings()).hiddenSkills).toBeUndefined()
    await app.shutdown()
  })

  it("drops the speed readout when the model switches or the session changes", async () => {
    const app = await ready("otis-app-speed-")
    preparing(app)
    const events: AppEvent[] = []
    app.subscribe((event) => events.push(event))
    const measured = { exact: true, prefillMs: 300, tokensPerSecond: 65 }

    // A hosted turn's readout is hidden for Fireworks; it must not surface on a local pick.
    app.conversation.speed = measured
    expect(await app.selectModel(localChoice)).toEqual({ ok: true })
    expect(app.status().speed).toBeNull()
    expect(events).toContainEqual({ type: "speed", speed: null, runtime: app.focused.id })

    // A failed switch keeps the previous model and its readout.
    app.conversation.speed = measured
    vi.spyOn(app.models, "prepare").mockRejectedValueOnce(new Error("server did not start"))
    expect(await app.selectModel(kimiChoice)).toMatchObject({ ok: false })
    expect(app.status().speed).toEqual(measured)

    // A fresh session in place and a loaded one both start without the old numbers.
    expect(app.openNew()).toBe(app.focused)
    expect(app.status().speed).toBeNull()
    const other = await createSession({ cwd: app.cwd })
    app.conversation.speed = measured
    expect(await app.openSession(other.id)).toBe("opened")
    expect(app.status().speed).toBeNull()
    // The status carries the open session's recorded usage for the header's breakdown.
    expect(app.status().usage).toEqual({ last: null, total: emptyUsage() })
    const usage = { promptTokens: 12, completionTokens: 3, totalTokens: 15, cachedPromptTokens: 8 }
    await app.sessions.current?.recordUsage(usage, "agent")
    expect(app.status().usage).toEqual({ last: usage, total: addUsage(emptyUsage(), usage) })
    await app.shutdown()
  })

  // Past where a prompt once cut an answer short.
  const LONG_TAIL = `${"More detail follows here. ".repeat(400)}The tail end.`

  it("writes notes and other lengths of an answer through the session's model and keeps them with the session", async () => {
    const app = await Application.create({ cwd: await isolate("otis-app-notes-"), env: {} })
    const saved = await createSession({ cwd: app.cwd })
    const admission = await saved.admitPrompt("Which version opens?")
    await saved.startTurn(admission)
    const ended = await saved.completeTurn(admission, [
      {
        role: "assistant",
        content: [{ type: "text", text: `Canvas opens on the latest version. ${LONG_TAIL}` }],
      },
    ])
    expect(await app.openSession(saved.id)).toBe("opened")
    const answer = { turnSeq: ended.seq, index: 0 }
    const usage = { promptTokens: 40, completionTokens: 12, totalTokens: 52 }
    let writes = 0
    const complete = vi.fn<InferenceClient["complete"]>(async (_messages, options) => {
      await options?.onUsage?.(usage)
      return `Written ${++writes}.`
    })
    serve(app, { model: "fake", streamChat: vi.fn(), complete })
    const current = app.sessions.current
    if (!current) throw new Error("expected the opened session")
    const record = vi.spyOn(current, "recordUsage")
    const history = app.transcript.history.length
    const entry = () => app.transcript.answerAt(answer)
    const prompt = (call: number) => String(complete.mock.calls[call]?.[0][0]?.content)

    // A note whose write fails shows why and is not kept; written again, it is.
    complete.mockRejectedValueOnce(new Error("provider is down"))
    await app.addNote(app.focused.id, answer, "the latest")
    const [note] = entry()?.notes ?? []
    expect(note).toMatchObject({ answer, quote: "the latest", error: "provider is down" })
    expect(note.text).toBeUndefined()
    expect(current.annotations().notes).toEqual([])
    await app.writeNote(app.focused.id, note.id)
    expect(entry()?.notes).toEqual([
      { id: note.id, answer, quote: "the latest", text: "Written 1." },
    ])
    expect(prompt(1)).toContain("Which version opens?")
    expect(prompt(1)).toContain("Canvas opens on the latest version.")
    expect(prompt(1)).toContain('Highlighted phrase: "the latest"')
    expect(complete.mock.calls[1]?.[1]?.sessionId).toBe(saved.id)
    // The whole answer, however long, under a few lines of instructions of its own rather than
    // the working agent's.
    expect(prompt(1)).toContain("The tail end.")
    expect(complete.mock.calls[1]?.[1]?.systemPrompt).toContain("margin note")
    // A written note asks for nothing more.
    await app.writeNote(app.focused.id, note.id)
    expect(complete).toHaveBeenCalledTimes(2)

    // The answer at another length, then back to its own, which asks for nothing.
    await app.setAnswerLength(app.focused.id, answer, -2)
    expect(prompt(2)).toContain("Rewrite this answer as a single sentence")
    expect(entry()?.zoom).toEqual({ level: -2, texts: { [-2]: "Written 2." } })
    await app.setAnswerLength(app.focused.id, answer, 0)
    expect(entry()?.zoom).toEqual({ level: 0, texts: { [-2]: "Written 2." } })
    expect(complete).toHaveBeenCalledTimes(3)
    // Usage counts toward the session as zoom; the conversation neither sees nor keeps any of it.
    expect(record).toHaveBeenCalledWith(usage, "zoom")
    expect(app.transcript.history).toHaveLength(history)
    // The session keeps the version once, as it was written, and the way back without it.
    expect(
      current.events.flatMap((event) =>
        event.type === "answer_zoomed" ? [[event.level, Object.keys(event.texts)]] : [],
      ),
    ).toEqual([
      [-2, ["-2"]],
      [0, []],
    ])

    // A length written after another was asked for keeps its text without taking the answer back.
    let finish!: (text: string) => void
    complete.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const longer = app.setAnswerLength(app.focused.id, answer, 1)
    expect(entry()?.zoom?.writing).toBe(1)
    await app.setAnswerLength(app.focused.id, answer, -2)
    finish("Longer.")
    await longer
    expect(entry()?.zoom).toEqual({ level: -2, texts: { [-2]: "Written 2.", 1: "Longer." } })

    // A note removed while it is written is not kept once the write lands.
    complete.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const adding = app.addNote(app.focused.id, answer, "Canvas")
    const removed = entry()?.notes?.find((each) => each.quote === "Canvas")
    if (!removed) throw new Error("expected the second note")
    await app.removeNote(app.focused.id, removed.id)
    finish("Too late.")
    await adding
    // Reopened, the session shows the note and the length as they were left.
    expect(app.openNew()).toBe(app.focused)
    expect(await app.openSession(saved.id)).toBe("opened")
    expect(entry()?.notes).toEqual([
      { id: note.id, answer, quote: "the latest", text: "Written 1." },
    ])
    expect(entry()?.zoom).toEqual({ level: -2, texts: { [-2]: "Written 2.", 1: "Longer." } })
    await app.shutdown()
  })

  it("reports a failed first selection as a failed host and a PAIR failure on its engine row", async () => {
    const app = await Application.create({ cwd: await isolate("otis-app-first-"), env: {} })
    vi.spyOn(app.models, "prepare").mockRejectedValue(new Error("out of memory"))
    expect(await app.selectModel(localChoice)).toEqual({ ok: false, reason: "out of memory" })
    // The session never got a selection, so it stays unconfigured; the host keeps the failure.
    expect(app.status()).toMatchObject({ modelState: "failed", modelError: "out of memory" })
    expect(app.models.state).toBe("failed")
    const pairItem: PairPickerChoice = {
      kind: "model",
      provider: "pair",
      id: "qwen3:32b",
      displayName: "qwen3:32b",
      baseURL: "http://127.0.0.1:11434",
      engine: "ollama",
      supportsImageInput: false,
      available: true,
      active: false,
      selectionKey: "pair:ollama:qwen3:32b",
    }
    expect(await app.selectModel(pairItem)).toEqual({ ok: false, reason: "out of memory" })
    expect(app.status().modelLoad?.modelId).toBe("pair:ollama:qwen3:32b")
    await app.shutdown()
  })

  it("refuses a switch during a turn and parks a follow-up until the switch settles", async () => {
    const app = await ready("otis-app-switch-")
    const first = gate()
    let calls = 0
    mocks.executeTurn.mockImplementation(
      async (options: TurnRunnerOptions): Promise<TurnResult> => {
        calls += 1
        await options.agent.steering?.drainOrClose()
        if (calls === 1) await first.promise
        return turnEvents("ran")(options)
      },
    )
    await app.conversation.submit({ role: "user", content: "hold" })
    expect(await app.selectModel(localChoice)).toEqual({
      ok: false,
      reason: "Finish the current work before switching models.",
    })
    first.resolve()
    await app.conversation.idle()

    // A session on the managed server waits out a switch, which may restart that server.
    serve(app, fakeClient, lfm24)
    let release!: () => void
    preparing(app, () => new Promise<void>((resolve) => (release = resolve)))
    const switching = app.selectModel(localChoice)
    await vi.waitFor(() => expect(release).toBeDefined())
    await expect(app.conversation.submit({ role: "user", content: "during" })).rejects.toThrow(
      "A model switch is in progress.",
    )
    await app.conversation.queue({ role: "user", content: "parked" })
    app.conversation.drain()
    expect(calls).toBe(1)
    release()
    expect(await switching).toEqual({ ok: true })
    await vi.waitFor(() => expect(calls).toBe(2))
    await app.shutdown()
  })

  it("validates a Fireworks key against the catalog before saving and activating it", async () => {
    const home = await isolate("otis-app-key-")
    await saveSelectedModel({ ...kimiChoice, kind: undefined } as never)
    const app = await Application.create({ cwd: home, env: {} })
    expect(app.status().modelState).toBe("unconfigured")
    await expect(app.setHostedApiKey("fireworks", "  ")).rejects.toThrow(
      "Fireworks AI API key is required.",
    )
    await expect(app.setHostedApiKey("fireworks", "bad", { list: async () => [] })).rejects.toThrow(
      "no public models with tool support",
    )
    await expect(
      app.setHostedApiKey("fireworks", "bad", {
        list: async () => {
          throw new Error("HTTP 401")
        },
      }),
    ).rejects.toThrow("HTTP 401")
    expect((await loadLocalSettings()).fireworksApiKey).toBeUndefined()

    const catalog = [kimiChoice]
    const list = vi.fn(async () => catalog as never)
    expect(await app.setHostedApiKey("fireworks", " good ", { list })).toBe(catalog)
    expect(list).toHaveBeenCalledWith("fireworks", "good", { signal: undefined })
    expect(app.hostedApiKeys).toEqual({ fireworks: "good" })
    expect((await loadLocalSettings()).fireworksApiKey).toBe("good")
    expect(app.status()).toMatchObject({
      modelState: "ready",
      hostedConfigured: { fireworks: true, together: false },
    })
    expect(app.focused.client?.model).toBe(kimiChoice.id)
    await app.shutdown()
  })

  it("activates a saved Together AI model with its key and leaves other providers' sessions alone", async () => {
    const home = await isolate("otis-app-together-key-")
    const together: HostedModel = {
      provider: "together",
      id: "moonshotai/Kimi-K3",
      displayName: "Kimi K3",
      contextLength: 262_144,
      supportsImageInput: true,
    }
    await saveSelectedModel(together)
    const app = await Application.create({ cwd: home, env: { FIREWORKS_API_KEY: "fw" } })
    expect(app.status()).toMatchObject({
      modelState: "unconfigured",
      hostedConfigured: {
        fireworks: true,
        together: false,
        baseten: false,
        primeintellect: false,
        river: false,
      },
    })
    // A second session runs on Fireworks with a live client; the Together key must not rebuild it.
    const fireworksSession = app.addRuntime()
    fireworksSession.selection = { model: fakeModel, supportsImageInput: false, client: fakeClient }
    expect(app.selection?.model.provider).toBe("together")

    await expect(app.setHostedApiKey("together", " ")).rejects.toThrow(
      "Together AI API key is required.",
    )
    await expect(
      app.setHostedApiKey("together", "bad", {
        list: async () => {
          throw new Error("Together AI rejected the API key.")
        },
      }),
    ).rejects.toThrow("Together AI rejected the API key.")
    expect(app.hostedApiKeys).toEqual({ fireworks: "fw" })

    const list = vi.fn(async () => [together])
    expect(await app.setHostedApiKey("together", " tg_good ", { list })).toEqual([together])
    expect(list).toHaveBeenCalledWith("together", "tg_good", { signal: undefined })
    expect(app.hostedApiKeys).toEqual({ fireworks: "fw", together: "tg_good" })
    // The Fireworks key came from the environment, so only the Together key lands in the file.
    expect(await loadLocalSettings({ env: {} })).toMatchObject({
      fireworksApiKey: undefined,
      togetherApiKey: "tg_good",
      model: together.id,
      modelProvider: "together",
    })
    expect(app.status()).toMatchObject({
      modelState: "ready",
      model: { id: together.id, provider: "together" },
      hostedConfigured: {
        fireworks: true,
        together: true,
        baseten: false,
        primeintellect: false,
        river: false,
      },
    })
    expect(app.focused.selection?.client).toMatchObject({
      provider: "together",
      model: together.id,
    })
    expect(fireworksSession.selection?.client).toBe(fakeClient)
    await app.shutdown()
  })

  it("deletes the active local model, clears the selection, and restores it when removal fails", async () => {
    const home = await isolate("otis-app-delete-")
    const spec = findLocalModel("LiquidAI/LFM2.5-24B-A2B")
    await saveSelectedModel(lfm24)
    const app = await Application.create({ cwd: home, env: {} })
    serve(app, fakeClient, lfm24)
    app.models.activeLocal = { spec, contextLength: 32_768 } as never
    const stop = vi.spyOn(app.models.llama, "stop").mockResolvedValue(undefined)
    const restore = vi.spyOn(app.models, "restorePrevious").mockResolvedValue(undefined)
    mocks.listDownloaded.mockResolvedValue([spec])

    mocks.deleteGguf.mockRejectedValueOnce(new Error("disk busy"))
    await expect(app.deleteLocalModel("LiquidAI/LFM2.5-24B-A2B")).rejects.toThrow(
      "Could not delete LFM2.5 24B A2B: disk busy",
    )
    expect((await loadLocalSettings()).model).toBe("LiquidAI/LFM2.5-24B-A2B")
    expect(restore).toHaveBeenCalled()
    expect(app.selection?.model.id).toBe("LiquidAI/LFM2.5-24B-A2B")

    mocks.listDownloaded.mockResolvedValueOnce([spec]).mockResolvedValueOnce([])
    expect(await app.deleteLocalModel("LiquidAI/LFM2.5-24B-A2B")).toEqual({
      wasActive: true,
      remaining: [],
    })
    expect(stop).toHaveBeenCalled()
    expect(app.focused.client).toBeUndefined()
    expect(app.status()).toMatchObject({ model: null, modelState: "unconfigured" })
    expect((await loadLocalSettings()).model).toBeUndefined()
    await expect(app.deleteLocalModel("nope/nope")).rejects.toThrow("not in the local catalog")
    await app.shutdown()
  })

  it("sizes a Hugging Face model for this computer, adds one quantization, and forgets it", async () => {
    mocks.hardware = {
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 36 * 1024 ** 3,
      gpuMemoryBytes: 27 * 1024 ** 3,
      gpuCount: 1,
      backend: "metal",
      unifiedMemory: true,
    }
    const quant = (name: string, gigabytes: number): LocalModelSpec => ({
      id: `hf.co/unsloth/Ornith-9B-GGUF:${name}`,
      displayName: "Ornith-9B",
      sourceModel: "unsloth/Ornith-9B-GGUF",
      ggufRepo: "unsloth/Ornith-9B-GGUF",
      ggufRevision: "c0ffee",
      ggufFiles: [
        { name: `Ornith-9B-${name}.gguf`, size: gigabytes * 1e9, sha256: "a".repeat(64) },
      ],
      quant: name,
      nativeContextLength: 131_072,
      supportsImageInput: false,
      attention: { groups: [{ layers: 36, bytesPerTokenPerLayer: 4096 }] },
      vocabSize: 151_936,
      hiddenSize: 4096,
    })
    const model: HubModel = {
      repo: "unsloth/Ornith-9B-GGUF",
      quants: [quant("Q4_K_M", 5.4), quant("Q8_0", 9.5), quant("BF16", 18), quant("Q9", 80)],
      templateTakesTools: true,
    }
    mocks.hubModel.mockResolvedValue(model)
    const app = await ready("otis-app-hub-")
    try {
      const view = await app.huggingFaceModel("unsloth/Ornith-9B-GGUF")
      expect(view).toMatchObject({
        repo: "unsloth/Ornith-9B-GGUF",
        displayName: "Ornith-9B",
        contextLength: 131_072,
        templateTakesTools: true,
      })
      // The best fit is the largest that leaves room for context, short of full precision.
      expect(view.quants.map(({ quant, fits, recommended }) => [quant, fits, recommended])).toEqual(
        [
          ["Q4_K_M", true, false],
          ["Q8_0", true, true],
          ["BF16", true, false],
          ["Q9", false, false],
        ],
      )
      expect(view.quants[3].memoryBytes).toBeGreaterThan(27 * 1024 ** 3)

      // Adding one downloads it at once, its progress in the status until it is done.
      const q8 = "hf.co/unsloth/Ornith-9B-GGUF:Q8_0"
      const q4 = "hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M"
      let finish = () => {}
      mocks.ensureGguf.mockImplementationOnce(async (_spec, options) => {
        options?.onProgress?.({ phase: "download", percent: 42 })
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        return ""
      })
      await app.addLocalModel(q8)
      expect(app.models.added).toEqual([model.quants[1]])
      expect((await loadLocalSettings()).addedModels).toEqual([model.quants[1]])
      expect(mocks.ensureGguf).toHaveBeenCalledWith(model.quants[1], expect.anything())
      expect(app.status().modelDownloads).toEqual({
        [q8]: { kind: "progress", label: "Downloading 42%", percent: 42 },
      })
      finish()
      await vi.waitFor(() => expect(app.status().modelDownloads).toEqual({}))
      mocks.ggufDownloaded.mockImplementation(async (spec) => spec.id === q8)
      const quants = (await app.huggingFaceModel("unsloth/Ornith-9B-GGUF")).quants
      expect(quants.map((each) => each.downloaded)).toEqual([false, true, false, false])
      mocks.ggufDownloaded.mockImplementation(async () => false)
      await expect(app.addLocalModel("hf.co/unsloth/Ornith-9B-GGUF:Q2_K")).rejects.toThrow(
        "no longer publishes that quantization",
      )

      // A failed download says why until it is added again.
      mocks.ensureGguf.mockRejectedValueOnce(new Error("Hugging Face answered 503"))
      await app.addLocalModel(q4)
      await vi.waitFor(() =>
        expect(app.status().modelDownloads[q4]).toEqual({
          kind: "error",
          label: expect.stringContaining("503"),
        }),
      )

      // The retry is cancelled: it stops, and the model goes with its partial files, sparing
      // any another model shares.
      let signal: AbortSignal | undefined
      const stoppable = (_spec: LocalModelSpec, options?: { signal?: AbortSignal }) =>
        new Promise<string>((_, reject) => {
          signal = options?.signal
          signal?.addEventListener("abort", () => reject(new Error("aborted")))
        })
      mocks.ensureGguf.mockImplementationOnce(stoppable)
      await app.addLocalModel(q4)
      expect(app.status().modelDownloads[q4]).toMatchObject({ kind: "progress", percent: 0 })
      mocks.deleteGguf.mockClear()
      await app.cancelModelDownload(q4)
      expect(signal?.aborted).toBe(true)
      expect(mocks.deleteGguf).toHaveBeenCalledWith(model.quants[0], undefined, [model.quants[1]])
      expect(app.status().modelDownloads).toEqual({})
      expect(app.models.added).toEqual([model.quants[1]])

      // The repository changes Q8_0's file. Its update downloads the new pin while the old one
      // still serves, and takes the new one only once it is complete.
      const file = model.quants[1].ggufFiles[0]
      const moved = {
        ...model.quants[1],
        ggufRevision: "dec0de",
        ggufFiles: [{ ...file, sha256: "b".repeat(64) }] as LocalModelSpec["ggufFiles"],
      }
      mocks.hubModel.mockResolvedValue({ ...model, quants: [model.quants[0], moved] })
      mocks.hubCommit.mockResolvedValue("dec0de")
      mocks.ggufDownloaded.mockImplementation(async (spec) => spec === model.quants[1])
      expect(await app.localModelUpdates()).toEqual([q8])
      expect((await app.huggingFaceModel("unsloth/Ornith-9B-GGUF")).quants[1]).toMatchObject({
        downloaded: true,
        update: true,
      })
      mocks.ensureGguf.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        return ""
      })
      await app.addLocalModel(q8)
      expect(mocks.ensureGguf).toHaveBeenLastCalledWith(moved, expect.anything())
      expect(app.models.added).toEqual([model.quants[1]])
      // Hugging Face is not asked about a model while it downloads.
      expect(await app.localModelUpdates()).toEqual([])
      mocks.deleteGguf.mockClear()
      finish()
      await vi.waitFor(() => expect(app.models.added).toEqual([moved]))
      expect((await loadLocalSettings()).addedModels).toEqual([moved])
      // Then the old version's files go, but for any the new one kept.
      await vi.waitFor(() =>
        expect(mocks.deleteGguf).toHaveBeenCalledWith(model.quants[1], undefined, [moved]),
      )

      // A repository at the pinned commit costs one request, and nothing to update.
      mocks.ggufDownloaded.mockImplementation(async () => true)
      mocks.hubModel.mockClear()
      expect(await app.localModelUpdates()).toEqual([])
      expect(mocks.hubModel).not.toHaveBeenCalled()

      // A stopped update keeps the model as it was; only the new version's files go.
      const newer = { ...moved, ggufRevision: "f00d" }
      newer.ggufFiles = [{ ...file, sha256: "c".repeat(64) }]
      mocks.hubModel.mockResolvedValue({ ...model, quants: [newer] })
      mocks.ensureGguf.mockImplementationOnce(stoppable)
      await app.addLocalModel(q8)
      mocks.deleteGguf.mockClear()
      await app.cancelModelDownload(q8)
      expect(mocks.deleteGguf).toHaveBeenCalledTimes(1)
      expect(mocks.deleteGguf).toHaveBeenCalledWith(newer, undefined, [moved])
      expect(app.models.added).toEqual([moved])
      expect(app.status().modelDownloads).toEqual({})

      // A stop whose files cannot go says so, and the download still ends rather than staying
      // stuck as running, so the model can be fetched again.
      mocks.ensureGguf.mockImplementationOnce(stoppable)
      await app.addLocalModel(q8)
      mocks.deleteGguf.mockRejectedValueOnce(new Error("EPERM: operation not permitted"))
      await expect(app.cancelModelDownload(q8)).rejects.toThrow("EPERM")
      expect(app.status().modelDownloads).toEqual({})
      expect(app.models.added).toEqual([moved])
      mocks.ggufDownloaded.mockImplementation(async () => false)

      // Never downloaded, deleting it still takes it off the list.
      mocks.listDownloaded.mockResolvedValue([])
      await app.deleteLocalModel("hf.co/unsloth/Ornith-9B-GGUF:Q8_0")
      expect(app.models.added).toEqual([])
      expect((await loadLocalSettings()).addedModels).toBeUndefined()
    } finally {
      mocks.hardware = undefined
      await app.shutdown()
    }
  })

  it("lists the official publishers' chat models and recommends general ones that run here", async () => {
    mocks.hardware = {
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 36 * 1024 ** 3,
      gpuMemoryBytes: 27 * 1024 ** 3,
      gpuCount: 1,
      backend: "metal",
      unifiedMemory: true,
    }
    const repo = (
      id: string,
      billions: number | undefined,
      trending: number,
      // A null window is one Hugging Face does not report.
      options: {
        tools?: boolean
        contextLength?: number | null
        use?: HubRepo["use"]
      } = {},
    ): HubRepo => ({
      id,
      downloads: 1,
      likes: 0,
      trending,
      parameters: billions && billions * 1e9,
      contextLength:
        options.contextLength === null ? undefined : (options.contextLength ?? 262_144),
      supportsImageInput: false,
      templateTakesTools: options.tools ?? true,
      use: options.use ?? "general",
    })
    const published: Record<string, HubRepo[]> = {
      unsloth: [
        // The curated catalog holds Ornith 1.5 9B already, and Gemma 4 26B A4B from Google's
        // QAT repository, whose name is not the model's.
        repo("unsloth/Ornith-1.5-9B-GGUF", 9, 60),
        repo("unsloth/gemma-4-26B-A4B-it-GGUF", 26, 55),
        repo("unsloth/gemma-4-26B-A4B-it-qat-GGUF", 26, 52),
        // An earlier Ornith, and another size and kind of the curated Gemma 4.
        repo("unsloth/Ornith-1-4B-GGUF", 4, 51),
        repo("unsloth/gemma-4-E2B-it-GGUF", 4.6, 51),
        repo("unsloth/Saluki-2-35B-GGUF", 35, 50),
        // A family trends by its smallest member; the largest that fits stands for it.
        repo("unsloth/Small-1B-GGUF", 1, 48),
        repo("unsloth/Big-120B-GGUF", 120, 45),
        repo("unsloth/Quiet-8B-GGUF", 8, 44, { tools: false }),
        // A window under Otis' 64K minimum, which llama-server cannot widen, or none reported.
        repo("unsloth/Narrow-7B-GGUF", 7, 43, { contextLength: 32_768 }),
        repo("unsloth/Unsized-6B-GGUF", 6, 42, { contextLength: null }),
        // Unsloth tags MedGemma medical; ggml-org's copy carries no such tag.
        repo("unsloth/medgemma-2-9B-it-GGUF", 9, 41, { use: "special" }),
        repo("unsloth/Painter-12B-GGUF", 12, 41, { use: "none" }),
      ],
      "ggml-org": [
        repo("ggml-org/Small-3B-GGUF", 3, 40),
        // Retired from the curated catalog as outclassed at its size, and its release's other size.
        repo("ggml-org/gpt-oss-20b-GGUF", 20, 39),
        repo("ggml-org/gpt-oss-12b-GGUF", 12, 39),
        repo("ggml-org/medgemma-2-9B-it-GGUF", 9, 38),
        repo("ggml-org/Listener-4B-GGUF", 4, 37, { use: "special" }),
        repo("ggml-org/Saluki-2-35B-GGUF", 35, 30),
        // A later Ornith than the curated list holds.
        repo("ggml-org/Ornith-2-12B-A2B-GGUF", 12, 20),
        repo("ggml-org/Mystery-GGUF", undefined, 9),
      ],
    }
    const listed = [repo("someone/Roomy-40B-GGUF", 40, 0), repo("someone/Big-120B-GGUF", 120, 0)]
    mocks.searchHubModels.mockImplementation(async ({ author, query }) => {
      if (query) return listed
      if (author) return published[author] ?? []
      throw new Error("Discover asks the official publishers alone.")
    })
    const app = await ready("otis-app-discover-")
    try {
      const discovery = await app.discoverHuggingFace()
      expect(discovery.publishers).toEqual(["unsloth", "ggml-org"])
      expect(mocks.searchHubModels.mock.calls.map(([filter]) => filter)).toEqual([
        { author: "unsloth" },
        { author: "ggml-org" },
      ])
      // Busiest first: the curated, too large, toolless, narrow, unsized, specialist, retired,
      // and outdone ones out, one Saluki 2 35B, and the Small family's 3B.
      expect(discovery.recommended.map(({ id, fit }) => [id, fit])).toEqual([
        ["unsloth/Saluki-2-35B-GGUF", "fits"],
        ["ggml-org/Small-3B-GGUF", "fits"],
        ["ggml-org/Ornith-2-12B-A2B-GGUF", "fits"],
      ])
      // Trending lists every publisher's chat models it can size, the specialists among them.
      expect(discovery.trending.map(({ id }) => id)).toEqual([
        "unsloth/Ornith-1.5-9B-GGUF",
        "unsloth/gemma-4-26B-A4B-it-GGUF",
        "unsloth/gemma-4-26B-A4B-it-qat-GGUF",
        "unsloth/Ornith-1-4B-GGUF",
        "unsloth/gemma-4-E2B-it-GGUF",
        "unsloth/Saluki-2-35B-GGUF",
        "unsloth/Small-1B-GGUF",
        "unsloth/Big-120B-GGUF",
        "unsloth/Quiet-8B-GGUF",
        "unsloth/Narrow-7B-GGUF",
        "unsloth/Unsized-6B-GGUF",
        "unsloth/medgemma-2-9B-it-GGUF",
        "ggml-org/Small-3B-GGUF",
        "ggml-org/gpt-oss-20b-GGUF",
        "ggml-org/gpt-oss-12b-GGUF",
        "ggml-org/medgemma-2-9B-it-GGUF",
        "ggml-org/Listener-4B-GGUF",
        "ggml-org/Saluki-2-35B-GGUF",
        "ggml-org/Ornith-2-12B-A2B-GGUF",
      ])

      // A search reaches any repository.
      const found = await app.searchHuggingFace({ query: "roomy" })
      expect(found.map(({ fit }) => fit)).toEqual(["offload", "large"])
    } finally {
      mocks.hardware = undefined
      await app.shutdown()
    }
  })

  it("refuses to delete while a selection is open, and shutdown waits for a deletion", async () => {
    const app = await ready("otis-app-delete-busy-")
    mocks.listDownloaded.mockResolvedValue([findLocalModel("LiquidAI/LFM2.5-24B-A2B")])
    let release!: () => void
    preparing(app, () => new Promise<void>((resolve) => (release = resolve)))
    const selecting = app.selectModel(localChoice)
    await vi.waitFor(() => expect(release).toBeDefined())
    await expect(app.deleteLocalModel("LiquidAI/LFM2.5-24B-A2B")).rejects.toThrow(
      "Finish the current work before deleting a model.",
    )
    release()
    expect(await selecting).toEqual({ ok: true })

    let finishDelete!: () => void
    mocks.deleteGguf.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve
        }),
    )
    const deleting = app.deleteLocalModel("LiquidAI/LFM2.5-24B-A2B")
    await vi.waitFor(() => expect(finishDelete).toBeDefined())
    // Prompts are refused for the deletion's span, like any other model transaction.
    await expect(app.conversation.submit({ role: "user", content: "x" })).rejects.toThrow(
      "A model switch is in progress.",
    )
    let shutDown = false
    const shutdown = app.shutdown().then(() => {
      shutDown = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(shutDown).toBe(false)
    finishDelete()
    await deleting
    await shutdown
    expect(shutDown).toBe(true)
  })
})

describe("Application prompts with attachments", () => {
  beforeEach(() => {
    mocks.listHostedModels.mockReset()
  })

  const png = {
    type: "image" as const,
    name: "screen.png",
    mimeType: "image/png" as const,
    data: "iVBORw0KGgo=",
    sizeBytes: 8,
  }

  it("resolves an unknown image capability from the catalog once and persists the serving entry", async () => {
    const home = await isolate("otis-app-vision-")
    // A saved selection from before image support was recorded.
    await saveSelectedModel({
      ...kimiChoice,
      kind: undefined,
      supportsImageInput: undefined,
    } as never)
    const app = await Application.create({ cwd: home, env: { FIREWORKS_API_KEY: "fw" } })
    expect(app.selection?.supportsImageInput).toBeUndefined()
    mocks.listHostedModels.mockResolvedValue([
      { ...kimiChoice, kind: undefined, supportsImageInput: true, contextLength: 128_000 },
    ])

    const [first, second] = await Promise.all([
      app.buildPrompt("what is this", [png]),
      app.buildPrompt("and this", [png]),
    ])
    expect(first).toEqual({
      role: "user",
      content: [png, { type: "text", text: "what is this" }],
    })
    expect(second.role).toBe("user")
    expect(mocks.listHostedModels).toHaveBeenCalledOnce()
    expect(app.selection?.supportsImageInput).toBe(true)
    expect(await loadLocalSettings()).toMatchObject({
      modelSupportsImageInput: true,
      modelContextLength: 128_000,
    })
    // Known from here on: no further lookups, text prompts never look.
    await app.buildPrompt("again", [png])
    await app.buildPrompt("plain", [])
    expect(mocks.listHostedModels).toHaveBeenCalledOnce()
    await app.shutdown()
  })

  it("refuses images for a model without vision, by catalog spec for local models", async () => {
    const app = await ready("otis-app-novision-")
    app.focused.selection = { model: fakeModel, supportsImageInput: undefined, client: fakeClient }
    delete app.hostedApiKeys.fireworks
    await expect(app.buildPrompt("see", [png])).rejects.toThrow(
      "accounts/fireworks/models/fake does not support image input. Choose a vision model.",
    )
    expect(mocks.listHostedModels).not.toHaveBeenCalled()

    app.focused.selection = { model: lfm24, supportsImageInput: undefined, client: fakeClient }
    await expect(app.buildPrompt("see", [png])).rejects.toThrow(
      "LFM2.5 24B A2B does not support image input. Choose a vision model.",
    )
    expect(app.selection?.supportsImageInput).toBe(false)
    expect(await app.buildPrompt("plain text", [])).toEqual({ role: "user", content: "plain text" })
    // Images already in the conversation count too, even for a text-only prompt.
    app.transcript.loadMessages([{ role: "user", content: [png] }])
    await expect(app.buildPrompt("continue", [])).rejects.toThrow("does not support image input")
    await app.shutdown()
  })
})

describe("Application session runtimes", () => {
  /** A turn that waits for `hold`, or ends interrupted when its signal aborts first. */
  function holding(hold: ReturnType<typeof gate>, text = "reply") {
    return async (options: TurnRunnerOptions): Promise<TurnResult> => {
      await options.agent.steering?.drainOrClose()
      const { signal } = options.agent
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true })
        void hold.promise.then(resolve)
      })
      if (signal?.aborted) return { status: "interrupted", messages: [], details: {} }
      return turnEvents(text)(options)
    }
  }

  async function stored(cwd: string, question: string, answer: string) {
    const session = await createSession({ cwd })
    const admission = await session.admitPrompt(question)
    await session.completeTurn(admission, [
      { role: "assistant", content: [{ type: "text", text: answer }] },
    ])
    return session
  }

  it("names a project over its folder and reads its instructions into every session there", async () => {
    const app = await ready("otis-app-project-")
    const { workspace } = app.focused
    expect(app.labelFor(workspace)).toBe(workspace.label)
    await app.setProject(workspace.dirName, { name: "Side quest", pinned: true })
    expect(app.settings.projects).toEqual({
      [workspace.dirName]: { name: "Side quest", pinned: true },
    })
    expect(app.projectNames).toEqual({ [workspace.dirName]: "Side quest" })
    expect(app.status().runtimes[0]?.workspace.label).toBe("Side quest")
    // Clearing the name keeps the pin and the folder's own label returns; neither drops the entry.
    await app.setProject(workspace.dirName, { name: undefined })
    expect(app.settings.projects?.[workspace.dirName]).toEqual({ pinned: true })
    expect(app.labelFor(workspace)).toBe(workspace.label)
    await app.setProject(workspace.dirName, { pinned: false })
    expect(app.settings.projects).toBeUndefined()
    // Session pins are kept the same way, keyed by store and id.
    await app.pinSession("s1", workspace.dirName, true)
    expect(app.pinnedSessions.has(`${workspace.dirName}/s1`)).toBe(true)
    await app.pinSession("s1", workspace.dirName, false)
    expect(app.settings.pinnedSessions).toBeUndefined()
    // Instructions reach the prompt context of the open folder on the next turn.
    const before = app.projectContext.length
    await app.writeProjectInstructions(
      defaultSessionDirectory(workspace.cwd),
      "Prefer bun over npm.",
    )
    expect(app.projectContext).toHaveLength(before + 1)
    expect(app.projectContext.at(-1)).toMatchObject({ content: "Prefer bun over npm." })
    await app.writeProjectInstructions(defaultSessionDirectory(workspace.cwd), "")
    expect(app.projectContext).toHaveLength(before)
    await app.shutdown()
  })

  it("branches a stored session at a turn and continues in the branch", async () => {
    const app = await ready("otis-app-fork-")
    const saved = await stored(app.cwd, "stored question", "stored answer")
    const second = await saved.admitPrompt("second question")
    await saved.completeTurn(second, [
      { role: "assistant", content: [{ type: "text", text: "second answer" }] },
    ])
    expect(await app.openSession(saved.id)).toBe("opened")
    // Replay hands each finished prompt the seq that ended its turn.
    const prompts = app.transcript.entries.filter((entry) => entry.speaker === "You")
    expect(prompts.map((entry) => entry.turnSeq)).toEqual([3, 5])

    const { id, result } = await app.forkSession(saved.id, undefined, 3)
    expect(result).toBe("opened")
    expect(id).not.toBe(saved.id)
    expect(app.sessions.current?.id).toBe(id)
    expect(app.transcript.entries.map((entry) => entry.text)).toEqual([
      "stored question",
      "stored answer",
    ])
    expect(app.transcript.history).toHaveLength(2)
    expect(app.sessions.current?.events.at(-1)).toMatchObject({
      type: "session_forked",
      from: { id: saved.id },
      throughSeq: 3,
    })
    await app.shutdown()
  })

  it("marks an unfocused session whose turn failed, until it is shown", async () => {
    const app = await ready("otis-app-failed-")
    const first = app.focused
    serve(app, fakeClient, lfm24)
    const hold = gate()
    mocks.executeTurn.mockImplementation(async (): Promise<TurnResult> => {
      await hold.promise
      return { status: "error", message: "boom", messages: [], details: {} }
    })
    await app.conversation.submit({ role: "user", content: "long task" })
    const saved = await stored(app.cwd, "stored question", "stored answer")
    expect(await app.openSession(saved.id)).toBe("opened")

    hold.resolve()
    await first.conversation.idle()
    expect(app.status().runtimes[0]).toMatchObject({ unseen: true, failed: true })
    app.focus(first)
    expect(app.status().runtimes[0]).toMatchObject({ unseen: false, failed: false })
    await app.shutdown()
  })

  it("opens a second session while the first works: it keeps running, unfocused, then reads as done", async () => {
    const app = await ready("otis-app-runtimes-")
    const first = app.focused
    // The first session runs on the managed server, so a server switch would cut it off.
    serve(app, fakeClient, lfm24)
    const hold = gate()
    mocks.executeTurn.mockImplementation(holding(hold, "first reply"))
    await app.conversation.submit({ role: "user", content: "long task" })
    const saved = await stored(app.cwd, "stored question", "stored answer")
    const events: AppEvent[] = []
    app.subscribe((event) => events.push(event))

    expect(await app.openSession(saved.id)).toBe("opened")
    const second = app.focused
    expect(second).not.toBe(first)
    expect(app.runtimes).toEqual([first, second])
    expect([app.transcript, app.sessions, app.conversation, app.artifacts, app.subagents]).toEqual([
      second.transcript,
      second.sessions,
      second.conversation,
      second.artifacts,
      second.subagents,
    ])
    expect(app.transcript.entries.map((entry) => entry.text)).toEqual([
      "stored question",
      "stored answer",
    ])
    expect(events).toContainEqual({
      type: "transcript",
      change: { op: "reset" },
      runtime: second.id,
    })
    expect(app.status()).toMatchObject({
      busy: false,
      working: 1,
      session: { id: saved.id },
      runtimes: [
        { runtime: first.id, focused: false, busy: true, unseen: false },
        { runtime: second.id, focused: true, busy: false, session: { id: saved.id } },
      ],
    })
    expect(app.anyBusy).toBe(true)
    expect(app.openSessions()).toMatchObject([
      { id: first.sessions.current?.id, shown: false, working: true },
      { id: saved.id, shown: true, working: false, unseen: false },
    ])
    expect(await app.openSession(saved.id)).toBe("focused")
    expect(app.runtimes).toHaveLength(2)

    // Nothing that would cut the working runtime off is allowed.
    expect(await app.closeRuntime(first)).toBe("working")
    expect(await app.compact(undefined, first)).toBe(SESSION_REASONS.working)
    expect(await app.deleteSession(first.sessions.current?.id ?? "")).toBe("working")
    expect(await app.selectModel(localChoice)).toEqual({
      ok: false,
      reason: "Finish the current work before switching models.",
    })

    events.length = 0
    hold.resolve()
    await first.conversation.idle()
    expect(events.find((event) => event.type === "settled")?.runtime).toBe(first.id)
    expect(events.filter((event) => event.type === "transcript")).not.toHaveLength(0)
    expect(events.every((event) => event.runtime === first.id)).toBe(true)
    expect(first.transcript.entries.some((entry) => entry.text === "first reply")).toBe(true)
    expect(app.transcript.entries.some((entry) => entry.text === "first reply")).toBe(false)
    expect(first.unseen).toBe(true)
    expect(app.status()).toMatchObject({
      working: 0,
      runtimes: [{ unseen: true, failed: false, busy: false }, { unseen: false }],
    })

    app.focus(first)
    expect(first.unseen).toBe(false)
    expect(app.transcript).toBe(first.transcript)
    expect(events.at(-1)).toEqual({ type: "status", runtime: first.id })
    expect(await app.closeRuntime(second)).toBe("closed")
    expect(app.runtimes).toEqual([first])
    expect(app.focused).toBe(first)
    await app.shutdown()
  })

  it("refuses a session another Otis holds, opens in place when idle, and deletes an idle open one by closing it", async () => {
    const app = await ready("otis-app-locked-")
    const other = await Application.create({ cwd: app.cwd, env: {} })
    const held = await other.sessions.ensure()
    expect(await app.openSession(held.id)).toBe("locked")
    expect(app.runtimes).toHaveLength(1)
    await other.shutdown()

    // An idle focused runtime takes the session in place, as a single-session switch always did.
    expect(await app.openSession(held.id)).toBe("opened")
    expect(app.runtimes).toHaveLength(1)
    expect(app.sessions.current?.id).toBe(held.id)

    // Starting fresh while that session works leaves it open beside the new focus.
    const hold = gate()
    mocks.executeTurn.mockImplementation(holding(hold))
    await app.conversation.submit({ role: "user", content: "work" })
    const working = app.focused
    const fresh = app.openNew()
    expect(fresh).not.toBe(working)
    expect(app.focused).toBe(fresh)
    expect(app.sessions.current).toBeUndefined()
    expect(await app.deleteSession(held.id)).toBe("working")

    hold.resolve()
    await working.conversation.idle()
    expect(await app.deleteSession(held.id)).toBe("deleted")
    expect(app.runtimes).toEqual([fresh])
    expect((await listSessions({ cwd: app.cwd })).map((session) => session.id)).not.toContain(
      held.id,
    )
    const lock = await acquireSessionLock({ cwd: app.cwd, sessionId: held.id })
    await lock.release()

    // Closing the last runtime leaves a fresh empty one.
    expect(await app.closeRuntime(fresh)).toBe("closed")
    expect(app.runtimes).toHaveLength(1)
    expect(app.focused).not.toBe(fresh)
    expect(app.sessions.current).toBeUndefined()
    await app.shutdown()
  })

  it("shutdown stops every runtime and releases every lock", async () => {
    const app = await ready("otis-app-shutdown-all-")
    const hold = gate()
    mocks.executeTurn.mockImplementation(holding(hold))
    await app.conversation.submit({ role: "user", content: "first" })
    const first = app.focused
    const second = app.openNew()
    await app.conversation.submit({ role: "user", content: "second" })
    expect(app.focused).toBe(second)
    expect(app.status()).toMatchObject({ busy: true, working: 1 })
    const ids = [first, second].map((runtime) => runtime.sessions.current?.id ?? "")
    expect(ids.every(Boolean)).toBe(true)

    await app.shutdown()
    expect(first.busy).toBe(false)
    expect(second.busy).toBe(false)
    for (const sessionId of ids) {
      const lock = await acquireSessionLock({ cwd: app.cwd, sessionId })
      await lock.release()
    }
  })
})

describe("workspace label", () => {
  it("abbreviates paths inside the home directory", () => {
    expect(formatWorkspaceLabel("/Users/test", "/Users/test")).toBe("~")
    expect(formatWorkspaceLabel("/Users/test/work/otis", "/Users/test")).toBe(
      ["~", "work", "otis"].join(sep),
    )
  })

  it("compacts deep paths while preserving the current directory and its parent", () => {
    expect(formatWorkspaceLabel("/Users/test/code/clients/triangl/otis", "/Users/test")).toBe(
      ["~", "…", "triangl", "otis"].join(sep),
    )
    expect(formatWorkspaceLabel("/opt/company/projects/otis", "/Users/test")).toBe(
      `${parse(resolve("/")).root}${["…", "projects", "otis"].join(sep)}`,
    )
  })

  it("does not treat a sibling path as part of the home directory", () => {
    expect(formatWorkspaceLabel("/Users/test-other/work/otis", "/Users/test")).toBe(
      `${parse(resolve("/")).root}${["…", "work", "otis"].join(sep)}`,
    )
  })
})

describe("Application session views", () => {
  it("opens a session beside the focused one, reusing the runtime already showing it", async () => {
    const app = await ready()
    const stored = await createSession({ cwd: app.cwd })
    const admission = await stored.admitPrompt("hello")
    await stored.completeTurn(admission, [
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ])

    const beside = await app.openBeside(stored.id)
    if (typeof beside !== "object") throw new Error("expected a runtime")
    expect(beside).not.toBe(app.focused)
    expect(beside.sessions.current?.id).toBe(stored.id)
    expect(app.runtimes).toContain(beside)
    expect(await app.openBeside(stored.id)).toBe(beside)
    expect(await app.openBeside("missing")).toBeUndefined()
    expect(app.runtimes).toHaveLength(2)
    await app.shutdown()
  })
})

describe("Application routines", () => {
  it("loads routines beside the settings and keeps a broken file from blocking startup", async () => {
    const home = await isolate("otis-app-routines-")
    const cwd = join(home, "work")
    await mkdir(cwd, { recursive: true })
    const good = await Application.create({ cwd, env: {} })
    expect(good.routines?.list()).toEqual([])
    expect(good.routinesError).toBeUndefined()
    await good.shutdown()

    await writeFile(join(localConfigDirectory(), "routines.json"), "{ not json")
    const broken = await Application.create({ cwd, env: {} })
    expect(broken.routines).toBeUndefined()
    expect(broken.routinesError).toContain("routines.json")
    await broken.shutdown()
  })
})

describe("Application workspaces", () => {
  it("opens sessions in other folders beside the focused one, each with its own project state", async () => {
    const app = await ready()
    const other = await mkdtemp(join(tmpdir(), "otis-other-"))
    await writeFile(join(other, "AGENTS.md"), "# Other\n\nBe terse.\n")
    await mkdir(join(other, ".otis"), { recursive: true })
    await writeFile(
      join(other, ".otis", "permissions.json"),
      JSON.stringify({ version: 1, rules: [{ tool: "bash", effect: "deny" }] }),
    )
    const home = app.focused

    // Opening another folder keeps the runtime the user came from and focuses a new one there.
    const runtime = await app.openFolder(other)
    expect(runtime).not.toBe(home)
    expect(app.focused).toBe(runtime)
    expect(app.runtimes).toEqual([home, runtime])
    expect(app.cwd).toBe(other)
    expect(runtime.workspace.cwd).toBe(other)
    expect(runtime.workspace.projectContext.map((file) => file.content)).toContain(
      "# Other\n\nBe terse.\n",
    )
    expect(app.permissionRules).toEqual([{ tool: "bash", effect: "deny" }])
    expect(home.workspace.projectContext).toEqual([])
    expect(app.runtimes.map((entry) => entry.workspace.label)).toEqual([
      formatWorkspaceLabel(home.workspace.cwd),
      formatWorkspaceLabel(other),
    ])
    // The same folder again is the same loaded workspace; opening it from its own runtime just
    // starts a fresh session there.
    expect(await app.workspace(other)).toBe(runtime.workspace)
    expect(await app.openFolder(other)).toBe(runtime)
    expect(app.runtimes).toHaveLength(2)

    // A stored session in the other folder opens into a runtime there, not the focused one.
    app.focus(home)
    const stored = await createSession({ cwd: other })
    const admission = await stored.admitPrompt("hello")
    await stored.completeTurn(admission, [
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ])
    // The request estimator is built once per folder, skills, and provider, and shared by
    // status reads; the folder's loaded state leaves with its last session, the home one stays.
    const estimate = app.contextEstimator(runtime)
    expect(app.contextEstimator(runtime)).toBe(estimate)
    expect(app.contextEstimator(home)).not.toBe(estimate)
    const loaded = runtime.workspace
    expect(await app.closeRuntime(runtime)).toBe("closed")
    expect(await app.workspace(home.workspace.cwd)).toBe(home.workspace)
    expect(await app.workspace(other)).not.toBe(loaded)
    expect(await app.openSession(stored.id, { cwd: other })).toBe("opened")
    expect(app.focused).not.toBe(home)
    expect(app.focused.workspace.cwd).toBe(other)
    expect(app.focused.sessions.current?.id).toBe(stored.id)
    expect(app.status().runtimes.map((entry) => entry.workspace.path)).toEqual([
      home.workspace.cwd,
      other,
    ])
    // Another stored session in that folder reuses the idle runtime already there.
    const second = await createSession({ cwd: other })
    const opened = app.focused
    expect(await app.openSession(second.id, { cwd: other })).toBe("opened")
    expect(app.focused).toBe(opened)
    expect(app.focused.sessions.current?.id).toBe(second.id)
    expect(app.runtimes).toHaveLength(2)
    await app.shutdown()
    await rm(other, { recursive: true, force: true })
  })

  it("places a session from another folder beside the focused one without taking focus", async () => {
    const app = await ready()
    const other = await mkdtemp(join(tmpdir(), "otis-other-"))
    const home = app.focused
    const stored = await createSession({ cwd: other })
    const admission = await stored.admitPrompt("hello")
    await stored.completeTurn(admission, [
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ])
    const beside = await app.openBeside(stored.id, { cwd: other })
    if (typeof beside !== "object") throw new Error(`Refused: ${beside}`)
    expect(app.focused).toBe(home)
    expect(app.cwd).toBe(home.workspace.cwd)
    expect(beside.workspace.cwd).toBe(other)
    expect(beside.sessions.current?.id).toBe(stored.id)
    expect(app.runtimes).toEqual([home, beside])
    // Asked again, by folder or by its store, the runtime already holding it is the answer.
    expect(await app.openBeside(stored.id, { cwd: other })).toBe(beside)
    expect(
      await app.openBeside(stored.id, { directory: defaultSessionDirectory(other), cwd: other }),
    ).toBe(beside)
    // A session that is not in that folder's store leaves nothing behind.
    expect(await app.openBeside("session_missing", { cwd: other })).toBeUndefined()
    expect(app.runtimes).toEqual([home, beside])
    await app.shutdown()
    await rm(other, { recursive: true, force: true })
  })
})

describe("Application memory", () => {
  it("carries each scope's index to the prompt and rereads it once a turn settles", async () => {
    const app = await ready()
    expect(app.memory).toEqual([])
    mocks.executeTurn.mockImplementation(turnEvents("done"))
    await remember("workspace", "Tests run with bun test.", app.cwd, undefined, "testing")
    // A topic that appeared since the session began reaches the prompt once a turn settles.
    expect(app.memory).toEqual([])
    const stale = app.contextEstimator()
    await app.conversation.submit({ role: "user", content: "first" })
    await app.conversation.idle()
    await vi.waitFor(() =>
      expect(app.memory).toEqual([
        { scope: "workspace", content: expect.stringContaining("- [[testing]]") },
      ]),
    )
    expect(app.contextEstimator()).not.toBe(stale)
    await app.shutdown()
  })
})

describe("Application skills", () => {
  it("runs /name arguments as that skill: the model reads its instructions, the transcript the command", async () => {
    const app = await ready("otis-app-skill-run-")
    const write = async (name: string, frontmatter: string, body: string) => {
      const directory = join(app.cwd, ".agents", "skills", name)
      await mkdir(directory, { recursive: true })
      await writeFile(
        join(directory, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${name}.\n${frontmatter}---\n\n${body}\n`,
      )
    }
    await write("review", "disable-model-invocation: true\n", "Look closely at $ARGUMENTS.")
    await write("house-style", "user-invocable: false\n", "Short sentences.")
    await app.reloadSkills()

    const message = await app.buildPrompt("/review the lock", [])
    expect(message).toEqual({
      role: "user",
      content: [
        {
          type: "skill",
          name: "review",
          arguments: "the lock",
          instructions: "Look closely at $ARGUMENTS.",
        },
      ],
    })
    expect(userMessageText(message)).toBe("/review the lock")
    // Surrounding space is dropped, arguments may span lines, and a bare name has none.
    expect(await app.buildPrompt("  /review\nthe lock  ", [])).toMatchObject({
      content: [{ type: "skill", arguments: "the lock" }],
    })
    expect(await app.buildPrompt("/review", [])).toMatchObject({
      content: [{ type: "skill", arguments: "" }],
    })
    // A model-only skill, a hidden skill, an unknown name, and a name mid-sentence are the
    // user's own words.
    expect(await app.buildPrompt("review please", [])).toEqual({
      role: "user",
      content: "review please",
    })
    expect(await app.buildPrompt("/house-style tighten", [])).toEqual({
      role: "user",
      content: "/house-style tighten",
    })
    await app.setSkillHidden("review", true)
    expect(await app.buildPrompt("/review the lock", [])).toEqual({
      role: "user",
      content: "/review the lock",
    })
    expect(await app.buildPrompt("/nothing here", [])).toEqual({
      role: "user",
      content: "/nothing here",
    })
    expect((await app.listSkills(new SkillManager())).skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "review", modelInvocable: false, userInvocable: true }),
        expect.objectContaining({
          name: "house-style",
          modelInvocable: true,
          userInvocable: false,
        }),
      ]),
    )
    await app.shutdown()
  })

  it("rereads the skills on disk so a new one is available without a restart", async () => {
    const app = await ready()
    expect(app.skills.byName.has("release-notes")).toBe(false)
    const skill = join(app.cwd, ".agents", "skills", "release-notes")
    await mkdir(skill, { recursive: true })
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: release-notes\ndescription: Prepare release notes.\n---\n\n# Notes\n",
    )
    const stale = app.contextEstimator()
    await app.reloadSkills()
    expect(app.skills.byName.get("release-notes")?.description).toBe("Prepare release notes.")
    expect(app.contextEstimator()).not.toBe(stale)
    await app.shutdown()
  })
})
