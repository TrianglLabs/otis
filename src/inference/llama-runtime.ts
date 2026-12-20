import { type ChildProcess, execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, type Dirent, openSync, writeSync } from "node:fs"
import {
  chmod,
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import {
  extractZip,
  llamaBinaryDirectory,
  llamaModelCacheDirectory,
  llamaServerRecordsDirectory,
  tarExecutable,
} from "../local/paths.js"
import { LOCAL_MIN_CONTEXT_LENGTH } from "./context-policy.js"
import { describeError, inferenceResponseError } from "./errors.js"
import {
  acquireDownloadLock,
  ensureLocalGguf,
  type GgufProgress,
  hashFile,
  localMmprojPath,
  sha256File,
} from "./gguf-cache.js"
import { type HardwareBackend, type HardwareProbe, inferenceMemoryBudget } from "./hardware.js"
import {
  CUDA_13_4_RELEASE_TAG,
  type LlamaBinaryTarget,
  type LlamaCppArchive,
  type LlamaCppAsset,
  type LlamaCppRelease,
  llamaCppAsset,
  llamaRuntimeReleaseTag,
  llamaRuntimeRuns,
  supportsLlamaCppTarget,
  unsupportedLlamaCppTargetMessage,
} from "./llama-binary.js"
import { type LocalModelSpec, localModelFiles } from "./local-catalog.js"
import {
  fitLocalModel,
  formatMemoryLabel,
  type LocalModelFit,
  memoryRequiredFor,
} from "./local-fit.js"
import { localThinkingParameters, minimalLocalThinkingLevel } from "./local-thinking.js"
import type { ModelPickerStatus } from "./picker-catalog.js"
import { parseChatCompletionStream } from "./stream-parser.js"

const DEFAULT_READY_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_RUNTIME_DOWNLOAD_ATTEMPTS = 3
const DEFAULT_RUNTIME_DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000
const RUNTIME_DOWNLOAD_RETRY_BASE_MS = 500
const MAX_RETRY_AFTER_MS = 30_000
const GENERATION_CHECK_TIMEOUT_MS = 120_000
/** Layers held in system RAM decode slowly; a large model can need minutes for a few tokens. */
const SLOW_GENERATION_CHECK_TIMEOUT_MS = 10 * 60 * 1000
const STOP_TIMEOUT_MS = 5_000
const KILL_WAIT_MS = 1_000
const EXIT_TAIL_BYTES = 2_048
const RUNTIME_MANIFEST = ".otis-runtime.json"
const RUNTIME_DOWNLOADS = "downloads"
const execFileAsync = promisify(execFile)

// Retry on the next backend only for diagnostics identifying this backend. A generic model,
// context, host-memory, or HTTP failure must retain its original error.
const BACKEND_FAILURES: Partial<Record<HardwareBackend, readonly RegExp[]>> = {
  cuda: [
    /\bCUDA error:/i,
    /\binvalid device:\s*CUDA\d+\b/i,
    /\bCUBLAS_STATUS_(?:NOT_INITIALIZED|ALLOC_FAILED|ARCH_MISMATCH|EXECUTION_FAILED|INTERNAL_ERROR|NOT_SUPPORTED)\b/,
    /\bggml_(?:backend_)?cuda\w*:[^\n]*(?:failed|error|out of memory)/i,
    /\blib(?:cuda|cudart|cublas(?:Lt)?)\.so[^\n]*(?:cannot open|undefined symbol|not found)/i,
  ],
  vulkan: [
    /\bggml_vulkan\b/i,
    /\bvk::\w+/,
    /\bVK_ERROR_\w+/,
    /\bVulkan\b[^\n]*(?:error|failed|lost|unavailable|no devices)/i,
    /\blibvulkan\.so[^\n]*(?:cannot open|undefined symbol|not found)/i,
  ],
}
const BACKEND_LABEL: Record<HardwareBackend, string> = {
  cuda: "CUDA",
  vulkan: "Vulkan",
  metal: "Metal",
  cpu: "CPU",
}
/** llama.cpp's load error for a GGUF of an architecture the build predates. */
const UNKNOWN_ARCHITECTURE = /unknown model architecture: '([^']+)'/
const BIND_FAILURE =
  /\b(?:couldn't|could not|failed to|unable to) bind\b|\baddress already in use\b|\bEADDRINUSE\b/i

// llama-server needs loader, GPU, locale, and display settings only, plus on Windows the system
// and profile locations its runtime resolves. Hugging Face and provider credentials in the parent
// environment never reach the server or its device probe. Windows variable names are
// case-insensitive, so they are matched in upper case there.
const SERVER_ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
])
const SERVER_ENV_PREFIXES = ["LC_", "LD_", "CUDA_", "NVIDIA_", "GGML_", "VK_", "MTL_", "XDG_"]

/** Otis-owned llama-server serves this many parallel sequences (`--parallel`); one today. */
const LOCAL_SLOTS = 1

export type LocalServingEndpoint = {
  model: string
  inferenceURL: string
  contextLength: number
  /** Concurrent requests the server accepts before it queues them. */
  slots: number
}

type ResolvedRuntime = {
  binaryPath: string
  hardware: HardwareProbe
  managed: boolean
  devices?: string[]
  /**
   * What the devices have free as the server starts, after Otis' own stopped, as llama.cpp's
   * fitter measures it: what other programs leave.
   */
  freeMemoryBytes?: number
}

type ServerLogs = { value: string; spawnError?: Error }

type ServerExit = { code: number | null; signal: NodeJS.Signals | null; tail: string }

class LlamaServerExitError extends Error {
  constructor(
    readonly output: string,
    child: ChildProcess,
  ) {
    const termination = child.signalCode
      ? `signal ${child.signalCode}`
      : `code ${child.exitCode ?? "unknown"}`
    const last = output.trim().split("\n").at(-1)?.trim() ?? ""
    super(
      `The local model server stopped before it was ready (${termination}): ${
        last.length > 200 ? `…${last.slice(-200)}` : last || "no diagnostic output"
      }`,
    )
  }
}

class RetryableRuntimeDownloadError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message)
  }
}

export type LocalLoadProgress = { phase: "runtime-download" } | GgufProgress | { phase: "loading" }

const LOCAL_RUNTIME_DOWNLOADING_LABEL = "Downloading llama.cpp"
const LOCAL_DOWNLOADING_LABEL = "Downloading"
const LOCAL_VERIFYING_LABEL = "Verifying"
const LOCAL_LOADING_LABEL = "Loading"

/**
 * Picker-row status for a managed local model being downloaded, verified, or loaded: a short
 * label, and the percentage when the phase can measure itself. Shared by the TUI and desktop.
 */
export function localLoadStatus(progress: LocalLoadProgress): ModelPickerStatus {
  if (progress.phase === "runtime-download")
    return { label: LOCAL_RUNTIME_DOWNLOADING_LABEL, kind: "progress" }
  if (progress.phase === "loading") return { label: LOCAL_LOADING_LABEL, kind: "progress" }
  const verb = progress.phase === "download" ? LOCAL_DOWNLOADING_LABEL : LOCAL_VERIFYING_LABEL
  return { label: `${verb} ${progress.percent}%`, kind: "progress", percent: progress.percent }
}

type EnsureServingOptions = {
  signal?: AbortSignal
  onProgress?: (progress: LocalLoadProgress) => void
  /** One-time human-readable notices, such as a backend fallback and its cause. */
  onNotice?: (message: string) => void
}

type StartContext = Omit<EnsureServingOptions, "signal"> & { signal: AbortSignal }

type LlamaCppRuntimeOptions = {
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  spawn?: typeof spawn
  extractArchive?: (archivePath: string, destination: string) => Promise<void>
  allocatePort?: () => Promise<number>
  runtimeAsset?: (target: LlamaBinaryTarget, release?: LlamaCppRelease) => LlamaCppAsset
  listDevices?: (
    binaryPath: string,
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
  ) => Promise<string>
  /** The command line of a recorded server pid (`ps -o args=`); empty when it is gone. */
  processCommand?: (pid: number) => Promise<string>
  /** `process.kill`, including the liveness probe with signal 0. */
  signalProcess?: (pid: number, signal: NodeJS.Signals | 0) => void
  dataDirectory?: string
  readyTimeoutMs?: number
  generationCheckTimeoutMs?: number
  runtimeDownloadAttempts?: number
  /** Maximum wait for response headers or further archive bytes, not a total transfer deadline. */
  runtimeDownloadTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export class LlamaCppRuntime {
  /** The build the user updated to; none runs the pinned one. A change restarts the next load. */
  release: LlamaCppRelease | undefined
  #process: ChildProcess | undefined
  #serving: LocalServingEndpoint | undefined
  #servingKey: string | undefined
  #exit: ServerExit | undefined
  #abort: AbortController | undefined
  #inflight: { key: string; promise: Promise<LocalServingEndpoint> } | undefined
  readonly #options: LlamaCppRuntimeOptions

  constructor(options: LlamaCppRuntimeOptions = {}) {
    this.#options = options
  }

  get serving() {
    return this.#serving
  }

  /** False once the managed server exited after it was last known ready. */
  get alive() {
    return this.#exit === undefined
  }

  /** Throws when the managed server exited after it was last known ready. */
  assertServing() {
    if (!this.#exit) return
    const { code, signal, tail } = this.#exit
    const termination = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`
    throw new Error(
      `The local model server exited unexpectedly (${termination}).` +
        `${tail ? `\n${tail}` : ""}\nReselect the model to restart it.`,
    )
  }

  async ensureServing(
    model: LocalModelSpec,
    fit: LocalModelFit,
    hardware: HardwareProbe,
    options: EnsureServingOptions = {},
  ): Promise<LocalServingEndpoint> {
    if (!supportsLlamaCppTarget(hardware))
      throw new Error(unsupportedLlamaCppTargetMessage(hardware))
    model = fit.model
    if (!llamaRuntimeRuns(hardware, model.minimumLlamaBuild, this.release))
      throw new Error(
        `${model.displayName} needs llama.cpp b${model.minimumLlamaBuild} or newer, which ` +
          "upstream does not build for this machine.",
      )
    if (!fit.available) throw unavailableError(fit)
    const key = JSON.stringify([
      model.id,
      llamaRuntimeReleaseTag(hardware, this.release),
      model.ggufRepo,
      model.ggufRevision,
      model.quant,
      localModelFiles(model),
      hardware.platform,
      hardware.arch,
      hardware.backend,
      hardware.cudaVersion,
      inferenceMemoryBudget(hardware).deviceHeadroomBytes / 1024 ** 2,
    ])
    if (
      this.#servingKey === key &&
      this.#serving?.model === model.id &&
      this.#process &&
      !processHasTerminated(this.#process)
    ) {
      return this.#serving
    }
    if (this.#inflight?.key === key) return this.#inflight.promise

    this.#abort?.abort()
    await this.#killProcess()
    this.#serving = undefined
    this.#servingKey = undefined
    this.#exit = undefined

    const abort = new AbortController()
    this.#abort = abort
    const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal
    const promise = this.#start(key, fit, hardware, { ...options, signal })
    this.#inflight = { key, promise }
    try {
      return await promise
    } finally {
      if (this.#inflight?.promise === promise) this.#inflight = undefined
    }
  }

  async stop() {
    this.#abort?.abort()
    this.#abort = undefined
    this.#inflight = undefined
    this.#serving = undefined
    this.#servingKey = undefined
    this.#exit = undefined
    await this.#killProcess()
  }

  async #killProcess(child = this.#process) {
    if (this.#process === child) this.#process = undefined
    if (!child) return
    if (!processHasTerminated(child)) {
      await this.#terminate(
        (signal) => child.kill(signal),
        () => processHasTerminated(child),
      )
    }
    // A child that survived SIGKILL keeps its record, so the next start reaps it.
    if (processHasTerminated(child)) await this.#forgetServer(child.pid)
  }

  async #terminate(kill: (signal: NodeJS.Signals) => void, terminated: () => boolean) {
    const sleep = this.#options.sleep ?? delay
    for (const [signal, waitMs] of [
      ["SIGTERM", STOP_TIMEOUT_MS],
      ["SIGKILL", KILL_WAIT_MS],
    ] as const) {
      kill(signal)
      const deadline = Date.now() + waitMs
      while (!terminated() && Date.now() < deadline) await sleep(50)
      if (terminated()) return
    }
  }

  #processAlive(pid: number) {
    try {
      ;(this.#options.signalProcess ?? signalProcess)(pid, 0)
      return true
    } catch (error) {
      return errorCode(error) === "EPERM"
    }
  }

  /** One record per owning Otis process, named by that process's pid. */
  #recordsDirectory() {
    return this.#options.dataDirectory
      ? join(this.#options.dataDirectory, "servers")
      : llamaServerRecordsDirectory()
  }

  #recordPath() {
    return join(this.#recordsDirectory(), `${process.pid}.json`)
  }

  async #recordServer(child: ChildProcess, port: number, binaryPath: string) {
    if (child.pid === undefined) return
    const record = {
      pid: child.pid,
      ownerPid: process.pid,
      port,
      binaryPath,
      startedAt: new Date().toISOString(),
    }
    const path = this.#recordPath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 })
  }

  async #forgetServer(pid: number | undefined) {
    if (pid === undefined) return
    const path = this.#recordPath()
    try {
      const record = JSON.parse(await readFile(path, "utf8")) as { pid?: unknown } | null
      if (record?.pid === pid) await rm(path, { force: true })
    } catch {
      // Absent, or a newer server's record.
    }
  }

  /**
   * A crashed Otis leaves its llama-server running; reap every orphan whose owner is gone before
   * starting another. Records of live owners are theirs. The single-file record of earlier
   * releases is dropped without reading it.
   */
  async #reapRecordedServers() {
    const directory = this.#recordsDirectory()
    await rm(join(dirname(directory), "server.json"), { force: true })
    let names: string[]
    try {
      names = await readdir(directory)
    } catch (error) {
      if (isNotFound(error)) return
      throw error
    }
    for (const name of names.filter((name) => name.endsWith(".json"))) {
      const path = join(directory, name)
      let record: { pid?: unknown; ownerPid?: unknown; binaryPath?: unknown } | null = null
      try {
        record = JSON.parse(await readFile(path, "utf8"))
      } catch {
        // Unreadable or malformed: removed below.
      }
      const pid = Number(record?.pid)
      const owner = Number(record?.ownerPid)
      if (
        owner !== process.pid &&
        Number.isSafeInteger(owner) &&
        owner > 0 &&
        this.#processAlive(owner)
      )
        continue
      if (Number.isSafeInteger(pid) && pid > 0 && this.#processAlive(pid)) {
        const command = await (this.#options.processCommand ?? processCommand)(pid)
        if (typeof record?.binaryPath === "string" && command.includes(record.binaryPath)) {
          const signal = this.#options.signalProcess ?? signalProcess
          await this.#terminate(
            (name) => {
              try {
                signal(pid, name)
              } catch {
                // Gone between the liveness probe and the signal.
              }
            },
            () => !this.#processAlive(pid),
          )
        }
      }
      await rm(path, { force: true })
    }
  }

  async #start(key: string, fit: LocalModelFit, hardware: HardwareProbe, context: StartContext) {
    const { signal } = context
    const { model } = fit
    await this.#reapRecordedServers()
    signal.throwIfAborted()
    // Backends fall back in one direction only: CUDA to Vulkan to CPU, never back.
    const failures: string[] = []
    try {
      let runtime = await this.#resolveBinary(hardware, context, failures)
      for (;;) {
        signal.throwIfAborted()
        try {
          return await this.#loadAndStartServer(key, model, fit, runtime, context)
        } catch (error) {
          signal.throwIfAborted()
          const architecture =
            runtime.managed &&
            error instanceof LlamaServerExitError &&
            UNKNOWN_ARCHITECTURE.exec(error.output)?.[1]
          if (architecture)
            throw new Error(
              `${model.displayName} is a ${architecture} model, which llama.cpp ` +
                `${llamaRuntimeReleaseTag(runtime.hardware, this.release)} cannot run. ` +
                "Update llama.cpp in Settings, under Inference.",
            )
          const { backend } = runtime.hardware
          const next: HardwareBackend | undefined =
            backend === "cuda" ? "vulkan" : backend === "vulkan" ? "cpu" : undefined
          if (
            !runtime.managed ||
            !next ||
            !(error instanceof LlamaServerExitError) ||
            !isBackendFailure(backend, error.output)
          )
            throw error
          failures.push(`${BACKEND_LABEL[backend]} failed (${briefCause(backend, error.output)})`)
          const fallback = { ...runtime.hardware, backend: next, cudaVersion: undefined }
          runtime = await this.#resolveBinary(fallback, context, failures)
        }
      }
    } catch (error) {
      // Keep the abandoned backend's cause with whatever failed after it.
      if (!failures.length || signal.aborted) throw error
      throw new Error(`${describeError(error)}\nEarlier: ${failures.join("; ")}.`, { cause: error })
    }
  }

  async #loadAndStartServer(
    key: string,
    model: LocalModelSpec,
    fit: LocalModelFit,
    runtime: ResolvedRuntime,
    context: StartContext,
  ) {
    const { signal, onProgress } = context
    // Resolve packing after device validation, and again on startup fallback.
    // Keep the original serving key so subsequent turns reuse the fallback process.
    if (runtime.managed) {
      fit = fitLocalModel(model, runtime.hardware)
      if (!fit.available) throw unavailableError(fit)
      model = fit.model
      // A model planned for a dedicated GPU that other programs have crowded off it would spill
      // into host memory, which llama.cpp's fitter does not weigh against what is free, until the
      // system kills it. Its minimum context must fit in what they leave, past the fitter's
      // margins. Integrated graphics share host RAM, of which Vulkan reports only a part.
      const { freeMemoryBytes: free, devices = [], hardware } = runtime
      const needed =
        memoryRequiredFor(model, LOCAL_MIN_CONTEXT_LENGTH) +
        devices.length * inferenceMemoryBudget(hardware).deviceHeadroomBytes
      const planned = !fit.requiresCpuOffload && !hardware.unifiedMemory
      if (planned && free !== undefined && needed > free)
        throw new Error(
          `${model.displayName} needs ${formatMemoryLabel(needed)} of GPU memory, and other ` +
            `programs leave ${formatMemoryLabel(free)} free. Close them and try again.`,
        )
    }
    const modelPath = await ensureLocalGguf(model, {
      dataDirectory: this.#options.dataDirectory,
      env: this.#options.env,
      fetch: this.#options.fetch,
      signal,
      onProgress,
    })
    signal.throwIfAborted()
    onProgress?.({ phase: "loading" })

    for (let attempt = 1; ; attempt += 1) {
      const port = await (this.#options.allocatePort ?? allocatePort)()
      signal.throwIfAborted()
      try {
        return await this.#serve(key, model, fit, runtime, modelPath, port, signal)
      } catch (error) {
        // Another process can take the port between allocation and bind; try one fresh port.
        if (
          attempt > 1 ||
          !(error instanceof LlamaServerExitError) ||
          !BIND_FAILURE.test(error.output)
        )
          throw error
      }
    }
  }

  async #serve(
    key: string,
    model: LocalModelSpec,
    fit: LocalModelFit,
    runtime: ResolvedRuntime,
    modelPath: string,
    port: number,
    signal: AbortSignal,
  ) {
    const inferenceURL = `http://127.0.0.1:${port}/v1/chat/completions`
    const fitTargetMiB = inferenceMemoryBudget(runtime.hardware).deviceHeadroomBytes / 1024 ** 2
    const args = [
      "--model",
      modelPath,
      "--alias",
      model.id,
      "--jinja",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--parallel",
      String(LOCAL_SLOTS),
      "--fit",
      "on",
      "--fit-target",
      String(fitTargetMiB),
      "--fit-ctx",
      String(LOCAL_MIN_CONTEXT_LENGTH),
      "--no-webui",
    ]
    const mmproj = localMmprojPath(model, this.#options.dataDirectory)
    if (mmproj) args.push("--mmproj", mmproj)
    if (runtime.devices?.length) args.push("--device", runtime.devices.join(","))
    // The last start's complete output, for a server that fails on a machine without a terminal.
    // Written as it arrives and closed once the pipes drain, after the exit.
    const logPath = join(dirname(this.#recordsDirectory()), "server.log")
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 })
    const logFile = openSync(logPath, "w", 0o600)
    const child = (this.#options.spawn ?? spawn)(runtime.binaryPath, args, {
      env: this.#serverEnvironment(runtime),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    this.#process = child
    const logs: ServerLogs = { value: "" }
    child.on("error", (error) => {
      logs.spawnError = error
    })
    const append = (chunk: Buffer | string) => {
      logs.value = `${logs.value}${String(chunk)}`.slice(-20_000)
      writeSync(logFile, String(chunk))
    }
    child.stdout?.on("data", append)
    child.stderr?.on("data", append)
    // This listener outlives startup: a server that dies mid-session is reported by
    // assertServing on the next request, and its record stops naming a live process.
    child.once("exit", (code, exitSignal) => {
      if (this.#process === child && this.#serving)
        this.#exit = { code, signal: exitSignal, tail: logs.value.slice(-EXIT_TAIL_BYTES).trim() }
      void this.#forgetServer(child.pid)
    })
    child.once("close", () => closeSync(logFile))

    const exited = new AbortController()
    const onExit = () => exited.abort(new LlamaServerExitError(logs.value, child))
    child.once("exit", onExit)
    const startupSignal = AbortSignal.any([signal, exited.signal])
    try {
      await this.#recordServer(child, port, runtime.binaryPath)
      const contextLength = await this.#waitUntilReady(port, child, logs, startupSignal)
      const slow = fit.requiresCpuOffload || runtime.hardware.backend === "cpu"
      await checkLlamaGeneration({
        model: model.id,
        inferenceURL,
        signal: startupSignal,
        fetch: this.#options.fetch,
        timeoutMs:
          this.#options.generationCheckTimeoutMs ??
          (slow ? SLOW_GENERATION_CHECK_TIMEOUT_MS : GENERATION_CHECK_TIMEOUT_MS),
      })
      startupSignal.throwIfAborted()
      if (logs.spawnError) throw logs.spawnError
      if (processHasTerminated(child)) throw new LlamaServerExitError(logs.value, child)
      if (this.#process !== child)
        throw new DOMException("Local model startup was superseded.", "AbortError")
      this.#serving = { model: model.id, inferenceURL, contextLength, slots: LOCAL_SLOTS }
      this.#servingKey = key
      return this.#serving
    } catch (error) {
      // Only clean up the child owned by this start attempt. A newer request
      // may already have installed its own child in #process.
      await this.#killProcess(child)
      throw error
    } finally {
      child.off("exit", onExit)
    }
  }

  #serverEnvironment(runtime: ResolvedRuntime) {
    const env = this.#options.env ?? process.env
    const prefixes =
      runtime.hardware.platform === "darwin"
        ? [...SERVER_ENV_PREFIXES, "DYLD_"]
        : SERVER_ENV_PREFIXES
    const childEnv: NodeJS.ProcessEnv = {}
    for (const [name, value] of Object.entries(env)) {
      const key = runtime.hardware.platform === "win32" ? name.toUpperCase() : name
      if (SERVER_ENV_NAMES.has(key) || prefixes.some((prefix) => key.startsWith(prefix)))
        childEnv[name] = value
    }
    childEnv.LLAMA_CACHE = this.#options.dataDirectory
      ? join(this.#options.dataDirectory, "models")
      : llamaModelCacheDirectory()
    if (runtime.managed && runtime.hardware.platform === "linux") {
      // Prefer the verified bundle without discarding container/WSL driver paths.
      // Only this child receives the changes; custom server overrides retain their
      // own loader configuration. Preloaded libraries could defeat this ordering.
      childEnv.LD_LIBRARY_PATH = [
        dirname(runtime.binaryPath),
        ...(env.LD_LIBRARY_PATH?.split(/[:;]/).filter(Boolean) ?? []),
      ].join(":")
      delete childEnv.LD_PRELOAD
      delete childEnv.LD_AUDIT
      delete childEnv.GGML_BACKEND_PATH
    }
    return childEnv
  }

  /**
   * Whether the runtime a model starts on is installed and verified, so it starts without a
   * download, as it must offline. A custom server executable always counts.
   */
  async runtimeInstalled(hardware: HardwareProbe) {
    if ((this.#options.env ?? process.env).OTIS_LLAMA_SERVER?.trim()) return true
    const { binaryDir, releaseTag, artifactSha256 } = this.#bundle(hardware)
    return isUsableRuntimeBundle(binaryDir, releaseTag, hardware, artifactSha256)
  }

  /**
   * Downloads and installs the runtime a model starts on ahead of its first start, so it can start
   * later without a network, then removes the bundles no release pins any more.
   */
  async installRuntime(
    hardware: HardwareProbe,
    signal: AbortSignal,
    onProgress?: (progress: LocalLoadProgress) => void,
  ) {
    const { binaryRoot } = await this.#ensureBundle(hardware, signal, onProgress)
    await removeUnpinnedRuntimeBundles(binaryRoot, hardware, this.release)
  }

  /** The verified runtime bundle for this hardware, downloaded and installed when missing. */
  async #ensureBundle(
    hardware: HardwareProbe,
    signal: AbortSignal,
    onProgress?: (progress: LocalLoadProgress) => void,
  ) {
    const { binaryRoot, releaseTag, bundleName, binaryDir, asset, artifactSha256 } =
      this.#bundle(hardware)
    const binaryPath = join(binaryDir, serverExecutable(hardware))
    const usable = () => isUsableRuntimeBundle(binaryDir, releaseTag, hardware, artifactSha256)
    if (!(await usable())) {
      // Archives and partial downloads persist beside the bundle root, so a retry after a failed
      // companion download or a dropped connection resumes instead of starting over. One
      // process downloads a bundle at a time.
      const downloads = join(dirname(binaryRoot), RUNTIME_DOWNLOADS)
      await mkdir(binaryRoot, { recursive: true, mode: 0o700 })
      await mkdir(downloads, { recursive: true, mode: 0o700 })
      onProgress?.({ phase: "runtime-download" })
      const releaseLock = await acquireDownloadLock(join(downloads, `${bundleName}.lock`), signal)
      try {
        if (!(await usable())) {
          await this.#installBundle(
            { asset, hardware, releaseTag, artifactSha256, binaryDir, downloads },
            signal,
          )
        }
      } finally {
        await releaseLock()
      }
      await assertExecutable(binaryPath)
    }
    return { binaryRoot, binaryPath }
  }

  /** Where the runtime bundle lives for this hardware, and the archives it comes from. */
  #bundle(hardware: HardwareProbe) {
    const binaryRoot = this.#options.dataDirectory
      ? join(this.#options.dataDirectory, "bin")
      : dirname(llamaBinaryDirectory("release"))
    const asset = (this.#options.runtimeAsset ?? llamaCppAsset)(
      {
        platform: hardware.platform,
        arch: hardware.arch,
        backend: hardware.backend,
        cudaVersion: hardware.cudaVersion,
      },
      this.release,
    )
    const releaseTag = asset.tag
    // Keep CUDA, Vulkan, and the CPU bundle side by side so a failed device probe can reuse the
    // next backend without redownloading either runtime on every model load. macOS has one build.
    const bundleName =
      hardware.backend === "cuda"
        ? `${releaseTag}-cuda-${hardware.cudaVersion}`
        : hardware.backend === "cpu" && hardware.platform !== "darwin"
          ? `${releaseTag}-cpu`
          : releaseTag
    const artifactSha256 = asset.companion
      ? createHash("sha256").update(`${asset.sha256}:${asset.companion.sha256}`).digest("hex")
      : asset.sha256
    return {
      binaryRoot,
      releaseTag,
      bundleName,
      binaryDir: join(binaryRoot, bundleName),
      asset,
      artifactSha256,
    }
  }

  async #resolveBinary(
    hardware: HardwareProbe,
    context: StartContext,
    failures: string[],
  ): Promise<ResolvedRuntime> {
    const { signal, onProgress, onNotice } = context
    const configured = (this.#options.env ?? process.env).OTIS_LLAMA_SERVER?.trim()
    if (configured) {
      await assertExecutable(configured)
      return { binaryPath: configured, hardware, managed: false }
    }

    const { binaryRoot, binaryPath } = await this.#ensureBundle(hardware, signal, onProgress)
    const runtime = { binaryPath, hardware, managed: true }
    const label = BACKEND_LABEL[hardware.backend]
    const notice = () => {
      if (failures.length) onNotice?.(`${failures.join(" and ")}; running on ${label}.`)
    }
    if (hardware.backend !== "cuda" && hardware.backend !== "vulkan") {
      await removeUnpinnedRuntimeBundles(binaryRoot, hardware, this.release)
      notice()
      return runtime
    }
    let failure = `no ${label} device was reported`
    try {
      const env = this.#serverEnvironment(runtime)
      const devices = await (this.#options.listDevices ?? listRuntimeDevices)(
        binaryPath,
        env,
        signal,
      )
      signal.throwIfAborted()
      // `  CUDA0: NVIDIA GeForce RTX 5090 (32162 MiB, 31000 MiB free)`
      const expectedDevice =
        hardware.backend === "cuda"
          ? /^\s*(CUDA\d+):(?:.*, (\d+) MiB free\))?/gm
          : /^\s*(Vulkan\d+):(?:.*, (\d+) MiB free\))?/gm
      const listed = Array.from(devices.matchAll(expectedDevice))
      if (listed.length) {
        await removeUnpinnedRuntimeBundles(binaryRoot, hardware, this.release)
        notice()
        const free = listed.reduce((sum, [, , mib]) => sum + Number(mib) * 1024 ** 2, 0)
        return {
          ...runtime,
          devices: listed.map(([, name]) => name),
          ...(Number.isFinite(free) ? { freeMemoryBytes: free } : {}),
        }
      }
    } catch (error) {
      // A driver can be installed while unavailable inside this process/container.
      failure = describeError(error).replace(/\.$/, "")
    }
    signal.throwIfAborted()
    failures.push(`${label} failed (${failure})`)
    const next: HardwareBackend = hardware.backend === "cuda" ? "vulkan" : "cpu"
    const fallback = { ...hardware, backend: next, cudaVersion: undefined }
    return await this.#resolveBinary(fallback, context, failures)
  }

  async #installBundle(
    bundle: {
      asset: LlamaCppAsset
      hardware: HardwareProbe
      releaseTag: string
      artifactSha256: string
      binaryDir: string
      downloads: string
    },
    signal: AbortSignal,
  ) {
    const { asset, hardware, releaseTag, artifactSha256, binaryDir, downloads } = bundle
    const extract = this.#options.extractArchive ?? extractArchive
    const archivePath = await this.#downloadArchive(asset, downloads, signal)
    let extractDir: string | undefined
    let candidateDir: string | undefined
    try {
      extractDir = await mkdtemp(join(dirname(binaryDir), `.${releaseTag}-extract-`))
      candidateDir = `${extractDir}.bundle`
      await extract(archivePath, extractDir)
      signal.throwIfAborted()
      const found = await findNamedFile(extractDir, serverExecutable(hardware))
      if (!found) throw new Error("llama.cpp archive did not include llama-server.")
      if (asset.companion) {
        const companionPath = await this.#downloadArchive(asset.companion, downloads, signal)
        const companionDir = join(extractDir, "cuda-runtime")
        await mkdir(companionDir)
        await extract(companionPath, companionDir)
        for (const library of cudaRuntimeLibraries(hardware)) {
          const source = await findNamedFile(companionDir, library)
          if (!source) throw new Error(`CUDA runtime archive did not include ${library}.`)
          await rename(source, join(dirname(found), library))
        }
      }
      signal.throwIfAborted()
      await chmod(found, 0o755)
      const manifest = {
        version: 2,
        releaseTag,
        platform: hardware.platform,
        arch: hardware.arch,
        backend: hardware.backend,
        cudaVersion: hardware.cudaVersion,
        artifactSha256,
      }
      await writeFile(join(dirname(found), RUNTIME_MANIFEST), `${JSON.stringify(manifest)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      })
      if (!(await isUsableRuntimeBundle(dirname(found), releaseTag, hardware, artifactSha256))) {
        throw new Error("llama.cpp archive did not include the required runtime libraries.")
      }

      // llama-server dynamically loads the libraries and backend assets shipped
      // beside it. Publish that directory atomically as one runtime bundle.
      await rename(dirname(found), candidateDir)
      const usable = () => isUsableRuntimeBundle(binaryDir, releaseTag, hardware, artifactSha256)
      await publishRuntimeBundle(candidateDir, binaryDir, `${extractDir}.previous`, usable)
      // Installed: nothing is left for a retry to reuse.
      await rm(archivePath, { force: true })
      if (asset.companion) await rm(join(downloads, asset.companion.name), { force: true })
    } finally {
      if (extractDir) await rm(extractDir, { recursive: true, force: true })
      if (candidateDir) await rm(candidateDir, { recursive: true, force: true })
    }
  }

  async #waitUntilReady(port: number, child: ChildProcess, logs: ServerLogs, signal: AbortSignal) {
    const sleep = this.#options.sleep ?? delay
    const fetchImpl = this.#options.fetch ?? fetch
    const deadline = Date.now() + (this.#options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS)
    const assertRunning = () => {
      signal.throwIfAborted()
      if (logs.spawnError) throw logs.spawnError
      if (processHasTerminated(child)) throw new LlamaServerExitError(logs.value, child)
    }
    const request = (path: string) =>
      fetchImpl(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
      })
    while (Date.now() < deadline) {
      assertRunning()
      // Keep polling until the server binds and loads the GGUF.
      const healthy = await request("/health").then(
        (response) => response.ok,
        () => false,
      )
      assertRunning()
      if (!healthy) {
        await sleep(200)
        continue
      }
      let response: Response
      try {
        response = await request("/props")
      } catch (error) {
        signal.throwIfAborted()
        throw new Error(
          `Could not read the context selected by llama-server: ${describeError(error)}`,
        )
      }
      if (!response.ok) {
        throw new Error(
          `Could not read the context selected by llama-server (HTTP ${response.status}).`,
        )
      }
      let body: unknown
      try {
        body = await response.json()
      } catch (error) {
        throw new Error(`llama-server returned invalid runtime properties: ${describeError(error)}`)
      }
      const settings = (body as { default_generation_settings?: { n_ctx?: unknown } } | null)
        ?.default_generation_settings
      const contextLength = settings?.n_ctx
      if (
        !Number.isSafeInteger(contextLength) ||
        Number(contextLength) < LOCAL_MIN_CONTEXT_LENGTH
      ) {
        throw new Error("llama-server did not report a valid context size.")
      }
      return Number(contextLength)
    }
    throw new Error("Timed out waiting for the local model server to start.")
  }

  /**
   * Downloads a pinned archive into `directory`, resuming a partial file from an earlier attempt
   * or run by byte range. A verified archive already there is reused; the caller removes it once
   * the bundle is installed.
   */
  async #downloadArchive(asset: LlamaCppArchive, directory: string, signal?: AbortSignal) {
    const archivePath = join(directory, asset.name)
    const partial = `${archivePath}.partial`
    if (
      (await hasSize(archivePath, asset.size)) &&
      (await sha256File(archivePath)) === asset.sha256
    )
      return archivePath
    await rm(archivePath, { force: true })
    const fetchImpl = this.#options.fetch ?? fetch
    const attempts = Math.max(
      1,
      this.#options.runtimeDownloadAttempts ?? DEFAULT_RUNTIME_DOWNLOAD_ATTEMPTS,
    )
    const timeoutMs = this.#options.runtimeDownloadTimeoutMs ?? DEFAULT_RUNTIME_DOWNLOAD_TIMEOUT_MS
    const retryable = (detail: string) =>
      new RetryableRuntimeDownloadError(`Could not download llama.cpp: ${detail}`)
    for (let attempt = 1; ; attempt += 1) {
      const request = new AbortController()
      const requestSignal = signal ? AbortSignal.any([signal, request.signal]) : request.signal
      let timeout: ReturnType<typeof setTimeout> | undefined
      const resetTimeout = () => {
        clearTimeout(timeout)
        timeout = setTimeout(() => request.abort(retryable("The request timed out.")), timeoutMs)
      }
      let response: Response | undefined
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      let file: FileHandle | undefined
      let discardPartial = false
      let complete = false
      try {
        try {
          requestSignal.throwIfAborted()
          const resumedBytes = await partialSize(partial, asset.size)
          resetTimeout()
          try {
            response = await fetchImpl(asset.url, {
              headers: {
                "user-agent": "otis",
                ...(resumedBytes > 0 ? { range: `bytes=${resumedBytes}-` } : {}),
              },
              signal: requestSignal,
            })
          } catch (error) {
            requestSignal.throwIfAborted()
            throw retryable(describeError(error))
          }
          requestSignal.throwIfAborted()
          resetTimeout()
          if (response.status === 416) {
            discardPartial = true
            throw retryable("The server rejected the resumed byte range.")
          }
          if (!response.ok) {
            const message = `Could not download llama.cpp (HTTP ${response.status}).`
            const status = response.status
            if (status !== 408 && status !== 429 && (status < 500 || status > 599))
              throw new Error(message)
            const retryAfter = response.headers.get("retry-after")
            const seconds = Number(retryAfter)
            const ms = !retryAfter
              ? Number.NaN
              : Number.isFinite(seconds) && seconds >= 0
                ? seconds * 1_000
                : Date.parse(retryAfter) - Date.now()
            const retryAfterMs =
              Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined
            throw new RetryableRuntimeDownloadError(message, retryAfterMs)
          }
          if (!response.body) throw retryable("Empty response body.")
          const start = resumedBytes > 0 && response.status === 206 ? resumedBytes : 0
          if (start > 0) {
            const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
            if (
              !range ||
              Number(range[1]) !== start ||
              Number(range[2]) !== asset.size - 1 ||
              Number(range[3]) !== asset.size
            ) {
              discardPartial = true
              throw retryable("The server returned an invalid byte range.")
            }
          }
          const contentLengthHeader = response.headers.get("content-length")
          const contentLength =
            contentLengthHeader === null ? undefined : Number(contentLengthHeader)
          if (
            contentLength !== undefined &&
            (!Number.isSafeInteger(contentLength) || contentLength < 0)
          ) {
            throw retryable("The server returned an invalid content length.")
          }
          if (contentLength !== undefined && contentLength !== asset.size - start) {
            throw retryable(`Expected ${asset.size - start} bytes but received ${contentLength}.`)
          }
          const hash = createHash("sha256")
          if (start > 0) await hashFile(partial, hash)
          file = await open(partial, start > 0 ? "a" : "w", 0o600)
          let received = start
          reader = response.body.getReader()
          for (;;) {
            let chunk: ReadableStreamReadResult<Uint8Array>
            try {
              chunk = await reader.read()
            } catch (error) {
              requestSignal.throwIfAborted()
              throw retryable(describeError(error))
            }
            requestSignal.throwIfAborted()
            const { done, value } = chunk
            if (done) break
            if (!value?.byteLength) continue
            resetTimeout()
            if (received + value.byteLength > asset.size) {
              discardPartial = true
              throw retryable("The response exceeded the pinned artifact size.")
            }
            await file.writeFile(value)
            hash.update(value)
            received += value.byteLength
          }
          clearTimeout(timeout)
          signal?.throwIfAborted()
          if (received !== asset.size)
            throw retryable(`Expected ${asset.size} bytes but received ${received}.`)
          if (hash.digest("hex") !== asset.sha256) {
            discardPartial = true
            throw retryable("SHA-256 verification failed.")
          }
          await file.close()
          file = undefined
          await rename(partial, archivePath)
          complete = true
          return archivePath
        } finally {
          clearTimeout(timeout)
          if (!complete) {
            request.abort()
            await (reader ?? response?.body)?.cancel().catch(() => undefined)
          }
          reader?.releaseLock()
          await file?.close().catch(() => undefined)
          if (discardPartial) await rm(partial, { force: true })
        }
      } catch (error) {
        signal?.throwIfAborted()
        if (!(error instanceof RetryableRuntimeDownloadError) || attempt >= attempts) throw error
        const retryDelay = error.retryAfterMs ?? RUNTIME_DOWNLOAD_RETRY_BASE_MS * 2 ** (attempt - 1)
        if (this.#options.sleep) {
          await this.#options.sleep(retryDelay)
          signal?.throwIfAborted()
        } else if (!signal) {
          await delay(retryDelay)
        } else {
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer)
              reject(signal.reason)
            }
            const timer = setTimeout(() => {
              signal.removeEventListener("abort", abort)
              resolve()
            }, retryDelay)
            signal.addEventListener("abort", abort, { once: true })
          })
        }
      }
    }
  }
}

function isBackendFailure(backend: HardwareBackend, output: string) {
  return BACKEND_FAILURES[backend]?.some((pattern) => pattern.test(output)) ?? false
}

/** The diagnostic line that identified the backend failure, for notices and carried errors. */
function briefCause(backend: HardwareBackend, output: string) {
  const lines = output.trim().split("\n").reverse()
  const line = (lines.find((line) => isBackendFailure(backend, line)) ?? lines[0] ?? "").trim()
  return line.length > 200 ? `…${line.slice(-200)}` : line || "no diagnostic output"
}

/** Startup-only probe for an Otis-owned server. No conversation, tools, or usage recording. */
async function checkLlamaGeneration(options: {
  model: string
  inferenceURL: string
  signal: AbortSignal
  fetch?: typeof fetch
  timeoutMs?: number
}): Promise<void> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? GENERATION_CHECK_TIMEOUT_MS)
  const signal = AbortSignal.any([options.signal, timeout])
  let response: Response | undefined
  try {
    signal.throwIfAborted()
    response = await (options.fetch ?? fetch)(options.inferenceURL, {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({
        model: options.model,
        messages: [{ role: "user", content: "Say hello." }],
        stream: true,
        // The probe proves the server generates; the least thinking the template allows keeps
        // it short even where a maximum-effort thinker would otherwise reason for minutes.
        max_tokens: 8,
        ...localThinkingParameters(options.model, minimalLocalThinkingLevel(options.model)),
      }),
      signal,
      redirect: "error",
    })
    if (!response.ok) throw await inferenceResponseError(response, "Local model generation check")
    if (!response.body) throw new Error("The server returned no response body.")

    let generated = false
    let finished = false
    for await (const event of parseChatCompletionStream(response.body)) {
      signal.throwIfAborted()
      if (event.type === "text_delta" || event.type === "reasoning_delta") {
        if (event.text.trim()) generated = true
      }
      if (event.type === "tool_call")
        throw new Error("The server returned an unexpected tool call.")
      if (event.type === "finish") finished = event.reason === "stop" || event.reason === "length"
    }
    signal.throwIfAborted()
    // A reasoning model may spend the entire probe thinking. A bounded, finished reasoning
    // response still proves generation works; neither a particular answer nor a completed
    // thought is required.
    if (!generated) throw new Error("The server produced no text or reasoning.")
    if (!finished) throw new Error("The server did not finish the generation response.")
  } catch (error) {
    options.signal.throwIfAborted()
    if (timeout.aborted)
      throw new Error("The local model loaded, but its generation check timed out.")
    throw new Error(
      `The local model loaded, but its generation check failed: ${describeError(error)}`,
    )
  } finally {
    await response?.body?.cancel().catch(() => {})
  }
}

/** The tarballs through tar; the Windows builds' zips in-process (extractZip says why). */
async function extractArchive(archivePath: string, destination: string) {
  await mkdir(destination, { recursive: true })
  if (archivePath.endsWith(".zip")) {
    await extractZip(archivePath, destination)
    return
  }
  const child = spawn(tarExecutable(), ["-xf", archivePath, "-C", destination], {
    stdio: "pipe",
    windowsHide: true,
  })
  const status = await new Promise<number>((resolve) =>
    child.once("exit", (code) => resolve(code ?? 1)),
  )
  if (status !== 0) throw new Error("Could not extract the llama.cpp archive.")
}

async function findNamedFile(root: string, fileName: string): Promise<string | undefined> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const nested = await findNamedFile(path, fileName)
      if (nested) return nested
    } else if (entry.name === fileName) {
      return path
    }
  }
  return undefined
}

/**
 * Removes the bundles of builds neither pinned nor updated to. The pinned build stays beside an
 * update, so returning to it needs no network.
 */
async function removeUnpinnedRuntimeBundles(
  binaryRoot: string,
  hardware: HardwareProbe,
  release: LlamaCppRelease | undefined,
) {
  let entries: Dirent[]
  try {
    entries = await readdir(binaryRoot, { withFileTypes: true })
  } catch (error) {
    if (isNotFound(error)) return
    throw error
  }
  const { platform, arch } = hardware
  const pinned = llamaRuntimeReleaseTag({ platform, arch, backend: "cpu" })
  // An update this release of Otis has pinned past is stale too.
  const current = llamaRuntimeReleaseTag(hardware, release)
  // The 13.4 release is pinned for its CUDA 13.4 bundle alone.
  const cuda13_4 = `${CUDA_13_4_RELEASE_TAG}-cuda-13.4`
  // Bundles of Prism's retired llama.cpp fork (prism-b…) count as stale too.
  const stale = entries.filter((entry) => {
    const tag = /^(b\d+|prism-b\d+-[a-f0-9]+)(?:-cuda-\d+\.\d+|-cpu)?$/.exec(entry.name)?.[1]
    return (
      entry.isDirectory() &&
      tag !== undefined &&
      tag !== pinned &&
      tag !== current &&
      entry.name !== cuda13_4
    )
  })
  await Promise.allSettled(
    stale.map((entry) => rm(join(binaryRoot, entry.name), { recursive: true, force: true })),
  )
}

async function publishRuntimeBundle(
  candidateDir: string,
  binaryDir: string,
  previousDir: string,
  installed: () => Promise<boolean>,
) {
  try {
    await rename(candidateDir, binaryDir)
    return
  } catch (error) {
    // Another process may have completed the same install first. A rename onto an occupied
    // directory is ENOTEMPTY or EEXIST on POSIX and EPERM on Windows.
    if (await installed()) return
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined
    if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM") throw error
  }

  let displaced = false
  try {
    try {
      await rename(binaryDir, previousDir)
      displaced = true
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
    try {
      await rename(candidateDir, binaryDir)
    } catch (error) {
      if (!(await installed())) throw error
    }
  } catch (error) {
    if (
      displaced &&
      !(await stat(binaryDir).then(
        () => true,
        () => false,
      ))
    ) {
      await rename(previousDir, binaryDir).catch(() => undefined)
    }
    throw error
  } finally {
    await rm(previousDir, { recursive: true, force: true })
  }
}

async function isUsableRuntimeBundle(
  bundleDir: string,
  releaseTag: string,
  hardware: HardwareProbe,
  artifactSha256: string,
) {
  if (!(await isExecutable(join(bundleDir, serverExecutable(hardware))))) return false

  let names: string[]
  try {
    names = await readdir(bundleDir)
  } catch {
    return false
  }
  const windows = hardware.platform === "win32"
  const suffix = windows
    ? /\.dll$/
    : hardware.platform === "darwin"
      ? /\.dylib$/
      : /\.so(?:\.\d+)*$/
  const hasLibrary = (stem: string) =>
    names.some((name) => name.startsWith(windows ? stem : `lib${stem}`) && suffix.test(name))
  if (!hasLibrary("llama") || !hasLibrary("ggml")) return false
  if (hardware.backend === "cuda") {
    if (!hardware.cudaVersion || !names.includes(windows ? "ggml-cuda.dll" : "libggml-cuda.so"))
      return false
    for (const library of cudaRuntimeLibraries(hardware)) {
      if (
        !names.includes(library) ||
        !(await stat(join(bundleDir, library)).catch(() => undefined))?.isFile()
      )
        return false
    }
  }

  try {
    const manifest = JSON.parse(
      await readFile(join(bundleDir, RUNTIME_MANIFEST), "utf8"),
    ) as Record<string, unknown> | null
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      manifest.releaseTag !== releaseTag ||
      manifest.platform !== hardware.platform ||
      manifest.arch !== hardware.arch ||
      manifest.backend !== hardware.backend ||
      (hardware.backend === "cuda" && manifest.cudaVersion !== hardware.cudaVersion)
    ) {
      return false
    }
    if (manifest.version === 1) return hardware.backend !== "cuda"
    return manifest.version === 2 && manifest.artifactSha256 === artifactSha256
  } catch (error) {
    if (!isNotFound(error)) return false
  }

  // Bundles installed before manifests were introduced remain reusable if
  // they contain the platform's shared-library companions. A lone executable
  // is the incomplete legacy layout and must be repaired.
  return hardware.backend !== "cuda"
}

function cudaRuntimeLibraries(hardware: HardwareProbe) {
  if (hardware.backend !== "cuda" || !hardware.cudaVersion) return []
  const major = hardware.cudaVersion.split(".")[0]
  return hardware.platform === "win32"
    ? [`cudart64_${major}.dll`, `cublas64_${major}.dll`, `cublasLt64_${major}.dll`]
    : [`libcudart.so.${major}`, `libcublas.so.${major}`, `libcublasLt.so.${major}`]
}

function serverExecutable(target: Pick<HardwareProbe, "platform">) {
  return target.platform === "win32" ? "llama-server.exe" : "llama-server"
}

async function listRuntimeDevices(
  binaryPath: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const result = await execFileAsync(binaryPath, ["--list-devices"], {
    env,
    signal,
    timeout: 15_000,
    maxBuffer: 1024 ** 2,
  })
  return result.stdout
}

async function processCommand(pid: number) {
  const [command, args] =
    process.platform === "win32"
      ? [
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`,
          ],
        ]
      : ["ps", ["-o", "args=", "-p", String(pid)]]
  try {
    return (await execFileAsync(command, args, { windowsHide: true })).stdout.trim()
  } catch {
    return ""
  }
}

function signalProcess(pid: number, signal: NodeJS.Signals | 0) {
  process.kill(pid, signal)
}

async function allocatePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!port) throw new Error("Could not allocate a local inference port.")
  return port
}

function processHasTerminated(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode != null
}

/** The resumable size of a partial download; an oversized one is discarded. */
async function partialSize(partial: string, expectedBytes: number) {
  try {
    const info = await stat(partial)
    if (info.isFile() && info.size <= expectedBytes) return info.size
  } catch (error) {
    if (!isNotFound(error)) throw error
    return 0
  }
  await rm(partial, { force: true })
  return 0
}

async function hasSize(path: string, expectedBytes: number) {
  try {
    const info = await stat(path)
    return info.isFile() && info.size === expectedBytes
  } catch {
    return false
  }
}

async function assertExecutable(path: string) {
  if (!(await isExecutable(path))) throw new Error(`llama-server is not executable: ${path}`)
}

/** Windows has no execute bit; any regular file named for execution runs. */
async function isExecutable(path: string) {
  try {
    const info = await stat(path)
    return info.isFile() && (process.platform === "win32" || (info.mode & 0o111) !== 0)
  } catch {
    return false
  }
}

function unavailableError(fit: LocalModelFit) {
  const gigabytes = Math.max(1, Math.round(fit.memoryRequiredBytes / 1024 ** 3))
  return new Error(`${fit.model.displayName} needs ${gigabytes} GB to run on this machine.`)
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}

function isNotFound(error: unknown) {
  return errorCode(error) === "ENOENT"
}
