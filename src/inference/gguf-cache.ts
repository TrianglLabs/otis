import { createHash, type Hash, randomUUID } from "node:crypto"
import { constants, createReadStream } from "node:fs"
import {
  chmod,
  copyFile,
  link,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  utimes,
  writeFile,
} from "node:fs/promises"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { llamaModelCacheDirectory } from "../local/paths.js"
import { describeError } from "./errors.js"
import { HUB, hubHeaders } from "./huggingface.js"
import {
  ADDED_MODEL_PREFIX,
  LOCAL_MODELS,
  type LocalGgufFile,
  type LocalModelSpec,
  localFileSource,
  localModelFiles,
  localModelPackings,
  localModelWeightBytes,
} from "./local-catalog.js"

const DOWNLOAD_LOCK_POLL_MS = 250
/** A dropped or stalled connection is retried this many times, resuming the partial file. */
const DOWNLOAD_ATTEMPTS = 3
const DOWNLOAD_RETRY_BASE_MS = 500
/** Maximum wait for response headers or further bytes, not a total transfer deadline. */
const DOWNLOAD_STALL_MS = 2 * 60 * 1000

/** The connection failed before the file was complete; the next attempt resumes the partial. */
class RetryableDownloadError extends Error {}
/** A live holder refreshes the lock's mtime; after a reboot its pid may belong to anything. */
const DOWNLOAD_LOCK_HEARTBEAT_MS = 15_000
const DOWNLOAD_LOCK_STALE_MS = 60_000
const GGUF_MANIFEST_VERSION = 1

function modelCacheRoot(dataDirectory?: string) {
  return dataDirectory ? join(dataDirectory, "models") : llamaModelCacheDirectory()
}

/**
 * Where a file is cached: a curated one by its name; an added one under its repository and its
 * checksum, since two repositories may publish files of one name and a repository may publish a
 * file's new version under the old one. An update so downloads beside the version it replaces,
 * and two quantizations share a projector only while its bytes are the same.
 */
function localGgufPath(model: LocalModelSpec, file: LocalGgufFile, dataDirectory?: string) {
  const root = modelCacheRoot(dataDirectory)
  if (!model.id.startsWith(ADDED_MODEL_PREFIX)) return join(root, file.name)
  const version = normalizedSha256(file.sha256).slice(0, 12)
  return join(root, "huggingface", model.ggufRepo, version, file.name)
}

function localGgufPaths(model: LocalModelSpec, dataDirectory?: string) {
  return localModelFiles(model).map((file) => localGgufPath(model, file, dataDirectory))
}

/** Where the model's projector is cached, for llama-server's `--mmproj`; none for a text model. */
export function localMmprojPath(model: LocalModelSpec, dataDirectory?: string) {
  return model.mmproj && localGgufPath(model, model.mmproj, dataDirectory)
}

export async function isLocalGgufDownloaded(model: LocalModelSpec, dataDirectory?: string) {
  const states = await Promise.all(
    localModelFiles(model).map((file) =>
      hasPinnedFileSize(localGgufPath(model, file, dataDirectory), file.size),
    ),
  )
  return states.every(Boolean)
}

export async function isAnyLocalModelPackingDownloaded(
  model: LocalModelSpec,
  dataDirectory?: string,
) {
  return (await downloadedLocalPacking(model, dataDirectory)) !== undefined
}

export async function listDownloadedLocalModels(
  added: readonly LocalModelSpec[],
  dataDirectory?: string,
) {
  const downloaded = await Promise.all(
    [...LOCAL_MODELS, ...added].map((model) => downloadedLocalPacking(model, dataDirectory)),
  )
  return downloaded.filter((model): model is LocalModelSpec => model !== undefined)
}

async function downloadedLocalPacking(model: LocalModelSpec, dataDirectory?: string) {
  for (const packing of localModelPackings(model)) {
    if (await isLocalGgufDownloaded(packing, dataDirectory)) return packing
  }
  return undefined
}

/** Files of models the catalog no longer offers, so nothing else would ever list or delete them. */
const RETIRED_GGUF_FILES = [
  // Bonsai 2 27B, retired with Prism's llama.cpp fork in v0.3.3.
  "Ternary-Bonsai-2-27B-PTQ1_0.gguf",
  "Ternary-Bonsai-2-27B-PQ2_0.gguf",
  "Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf",
  // gpt-oss 20B, outclassed at its size and retired in v0.3.8.
  "gpt-oss-20b-MXFP4.gguf",
]

/** Deletes retired models' weights, with their manifests and partial downloads. */
export async function removeRetiredLocalModels(dataDirectory?: string) {
  const root = modelCacheRoot(dataDirectory)
  await Promise.all(
    RETIRED_GGUF_FILES.flatMap((name) => {
      const dest = join(root, name)
      return [dest, manifestPath(dest), partialPath(dest)].map((path) => rm(path, { force: true }))
    }),
  )
}

/**
 * Removes a model's files, every packing's, with their partial downloads, except a file one of
 * `kept` also uses: two quantizations from one repository share its projector, and an update the
 * files it did not change.
 */
export async function deleteLocalGguf(
  model: LocalModelSpec,
  dataDirectory?: string,
  kept: readonly LocalModelSpec[] = [],
) {
  const shared = new Set(kept.flatMap((other) => localGgufPaths(other, dataDirectory)))
  const destinations = localModelPackings(model)
    .flatMap((packing) => localGgufPaths(packing, dataDirectory))
    .filter((dest) => !shared.has(dest))
  const release = await lockAll(destinations)
  try {
    await Promise.all(
      destinations.flatMap((dest) => [
        rm(dest, { force: true }),
        rm(manifestPath(dest), { force: true }),
        rm(partialPath(dest), { force: true }),
      ]),
    )
  } finally {
    await release()
  }
}

/**
 * Locks every path, in one order so that two holders of overlapping sets, such as quantizations
 * sharing a projector, cannot deadlock. The returned function releases them.
 */
async function lockAll(paths: readonly string[], signal?: AbortSignal) {
  const releases: Array<() => Promise<void>> = []
  const release = async () => {
    for (const unlock of releases.reverse()) await unlock()
  }
  try {
    for (const path of [...new Set(paths)].sort()) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      releases.push(await acquireDownloadLock(lockPath(path), signal))
    }
  } catch (error) {
    await release()
    throw error
  }
  return release
}

/**
 * Reuse a complete download in another profile, with independently writable and deletable
 * files.
 */
export async function cloneLocalGguf(
  model: LocalModelSpec,
  sourceDirectory: string,
  dataDirectory: string,
) {
  if (!(await isLocalGgufDownloaded(model, sourceDirectory))) return
  const sources = localGgufPaths(model, sourceDirectory)
  const destinations = localGgufPaths(model, dataDirectory)
  const releaseLock = await lockAll(destinations)
  try {
    for (const [index, file] of localModelFiles(model).entries()) {
      const dest = destinations[index]
      try {
        await stat(dest)
        continue
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
      const temporary = `${dest}.${process.pid}.${randomUUID()}.tmp`
      try {
        // Reflink where supported; otherwise a local copy. Never share writable inodes or
        // cache directories.
        await copyFile(
          sources[index],
          temporary,
          constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
        )
        await chmod(temporary, 0o600)
        if (!(await hasPinnedFileSize(temporary, file.size))) continue
        await link(temporary, dest)
        const sha256 = normalizedSha256(file.sha256)
        if (await hasMatchingManifest(sources[index], file, sha256)) {
          await writeGgufManifest(dest, file, sha256)
        }
        // Without a matching manifest, the usual load path verifies the clone's hash before
        // using it.
      } catch (error) {
        // The installed app may remove a source while it is being copied; never recreate it there.
        if (!isNotFound(error) && !isAlreadyExists(error)) throw error
      } finally {
        await rm(temporary, { force: true })
      }
    }
  } finally {
    await releaseLock()
  }
}

/** Percent of the model's bytes downloaded, or hashed while a cached file is verified. */
export type GgufProgress = { phase: "download" | "verifying"; percent: number }

type DownloadGgufOptions = {
  dataDirectory?: string
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  signal?: AbortSignal
  onProgress?: (progress: GgufProgress) => void
  statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>
  stallTimeoutMs?: number
}

export async function ensureLocalGguf(model: LocalModelSpec, options: DownloadGgufOptions = {}) {
  const files = localModelFiles(model)
  const destinations = localGgufPaths(model, options.dataDirectory)
  const totalBytes = localModelWeightBytes(model)
  const releaseLock = await lockAll(destinations, options.signal)
  try {
    let lastReport = ""
    const report = (phase: GgufProgress["phase"], bytes: number) => {
      const percent = Math.min(100, Math.floor((bytes / totalBytes) * 100))
      if (`${phase}:${percent}` === lastReport) return
      lastReport = `${phase}:${percent}`
      options.onProgress?.({ phase, percent })
    }
    // Verify every file first so the space check counts only bytes still to download.
    const pending: Array<{
      dest: string
      file: LocalGgufFile
      sha256: string
      partial: string
      resumedBytes: number
    }> = []
    let checkedBytes = 0
    for (const [index, pinnedFile] of files.entries()) {
      const dest = destinations[index]
      const expectedSha256 = normalizedSha256(pinnedFile.sha256)
      const checked = checkedBytes
      const verifying = (hashed: number) => report("verifying", checked + hashed)
      checkedBytes += pinnedFile.size
      let verified = await hasPinnedFileSize(dest, pinnedFile.size)
      if (verified && !(await hasMatchingManifest(dest, pinnedFile, expectedSha256))) {
        verified = (await sha256File(dest, verifying)) === expectedSha256
        if (verified) await writeGgufManifest(dest, pinnedFile, expectedSha256)
      }
      if (verified) continue
      const partial = partialPath(dest)
      let resumedBytes = 0
      try {
        const info = await stat(partial)
        resumedBytes = info.isFile() && info.size <= pinnedFile.size ? info.size : -1
        if (
          resumedBytes === pinnedFile.size &&
          (await sha256File(partial, verifying)) !== expectedSha256
        )
          resumedBytes = -1
        if (resumedBytes < 0) {
          await rm(partial, { force: true })
          resumedBytes = 0
        }
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
      pending.push({ dest, file: pinnedFile, sha256: expectedSha256, partial, resumedBytes })
    }
    const neededBytes = pending.reduce((sum, work) => sum + work.file.size - work.resumedBytes, 0)
    if (neededBytes > 0) {
      const directory = dirname(destinations[0])
      const space = await (options.statfs ?? statfs)(directory)
      const availableBytes = Number(space.bavail) * Number(space.bsize)
      if (availableBytes < neededBytes) {
        const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
        throw new Error(
          `Not enough disk space to download ${model.displayName}: ${gigabytes(neededBytes)} GB ` +
            `needed, ${gigabytes(availableBytes)} GB available in ${directory}.`,
        )
      }
    }

    // Progress counts the files already here as done.
    let completedBytes = pending.reduce((sum, work) => sum - work.file.size, totalBytes)
    for (const work of pending) {
      // A CDN that drops or stalls a multi-gigabyte transfer gets another go from the bytes
      // that arrived; anything else about the response is final.
      for (let attempt = 1; work.resumedBytes !== work.file.size; attempt += 1) {
        try {
          await downloadGgufFile(
            model,
            work.file,
            work.partial,
            work.resumedBytes,
            work.sha256,
            options,
            (phase, fileBytes) => report(phase, completedBytes + fileBytes),
          )
          break
        } catch (error) {
          if (!(error instanceof RetryableDownloadError)) throw error
          if (attempt >= DOWNLOAD_ATTEMPTS)
            throw new Error(`Could not download ${model.displayName}: ${error.message}`)
          work.resumedBytes = await stat(work.partial).then(
            (info) => info.size,
            () => 0,
          )
          await delay(DOWNLOAD_RETRY_BASE_MS * attempt, undefined, { signal: options.signal })
        }
      }
      completedBytes += work.file.size
      report("download", completedBytes)
    }
    // Every part verified before any is put in place, so a download stopped partway never leaves
    // a mix of versions under one name, as a curated model's new revision would.
    for (const { dest, file, sha256, partial } of pending) {
      await rename(partial, dest)
      await writeGgufManifest(dest, file, sha256)
    }
    if (lastReport !== "download:100") options.onProgress?.({ phase: "download", percent: 100 })
    return destinations[0]
  } finally {
    await releaseLock()
  }
}

/**
 * Stream the pinned file into `partial`, appending to a verified prefix of `resumedBytes` when
 * the server honors the range.
 */
async function downloadGgufFile(
  model: LocalModelSpec,
  pinnedFile: LocalGgufFile,
  partial: string,
  resumedBytes: number,
  expectedSha256: string,
  options: DownloadGgufOptions,
  progress: (phase: GgufProgress["phase"], fileBytes: number) => void,
) {
  options.signal?.throwIfAborted()
  const headers = hubHeaders(options.env ?? process.env)
  if (resumedBytes > 0) headers.range = `bytes=${resumedBytes}-`
  const source = localFileSource(model, pinnedFile)
  // The stall timer rearms on every chunk; a user's abort keeps its own reason.
  const stall = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stall.signal]) : stall.signal
  let timer: ReturnType<typeof setTimeout> | undefined
  const rearm = () => {
    clearTimeout(timer)
    timer = setTimeout(
      () => stall.abort(new RetryableDownloadError("The server stopped sending data.")),
      options.stallTimeoutMs ?? DOWNLOAD_STALL_MS,
    )
  }
  const transient = (error: unknown) => {
    options.signal?.throwIfAborted()
    return stall.signal.aborted
      ? stall.signal.reason
      : new RetryableDownloadError(describeError(error))
  }
  rearm()
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(
      `${HUB}/${source.repo}/resolve/${source.revision}/${pinnedFile.name}`,
      { headers, signal, redirect: "follow" },
    )
  } catch (error) {
    throw transient(error)
  }
  // Headers arrived; the timer runs again once the body is read.
  clearTimeout(timer)
  if (!response.ok || !response.body) {
    throw new Error(`Could not download ${model.displayName} (HTTP ${response.status}).`)
  }

  const start = resumedBytes > 0 && response.status === 206 ? resumedBytes : 0
  if (start > 0) {
    const match = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
    if (
      !match ||
      Number(match[1]) !== start ||
      Number(match[2]) !== pinnedFile.size - 1 ||
      Number(match[3]) !== pinnedFile.size
    ) {
      throw new Error(
        `Could not resume ${model.displayName}: the server returned an invalid byte range.`,
      )
    }
  }
  const contentLengthHeader = response.headers.get("content-length")
  const contentLength = contentLengthHeader === null ? undefined : Number(contentLengthHeader)
  if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0)) {
    throw new Error(
      `Could not download ${model.displayName}: the server returned an invalid content length.`,
    )
  }
  if (contentLength !== undefined && contentLength !== pinnedFile.size - start) {
    throw new Error(
      `Could not download ${model.displayName}: expected ${pinnedFile.size - start} response bytes but received ${contentLength}.`,
    )
  }

  const hash = createHash("sha256")
  if (start > 0) await hashFile(partial, hash, (hashed) => progress("verifying", hashed))
  const file = await open(partial, start > 0 ? "a" : "w", 0o600)
  let received = start
  let discardPartial = false
  progress("download", received)
  // A read waits on the body or on the abort, whichever comes first: a stalled body never
  // delivers the abort by itself.
  const aborted = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  )
  aborted.catch(() => undefined)
  const reader = response.body.getReader()
  try {
    rearm()
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await Promise.race([reader.read(), aborted])
      } catch (error) {
        throw transient(error)
      }
      rearm()
      const { done, value } = chunk
      if (done) break
      options.signal?.throwIfAborted()
      if (!value?.byteLength) continue
      if (received + value.byteLength > pinnedFile.size) {
        discardPartial = true
        throw new Error(
          `Could not download ${model.displayName}: the response exceeded the pinned file size.`,
        )
      }
      await file.writeFile(value)
      hash.update(value)
      received += value.byteLength
      progress("download", received)
    }
    options.signal?.throwIfAborted()
    // A body that ends early is a connection cut short, not a wrong file.
    if (received !== pinnedFile.size)
      throw new RetryableDownloadError(
        `expected ${pinnedFile.size} bytes but received ${received}.`,
      )
    if (hash.digest("hex") !== expectedSha256) {
      discardPartial = true
      throw new Error(`Could not download ${model.displayName}: SHA-256 verification failed.`)
    }
  } finally {
    clearTimeout(timer)
    await reader.cancel().catch(() => undefined)
    await file.close().catch(() => undefined)
    if (discardPartial) await rm(partial, { force: true }).catch(() => undefined)
  }
}

async function hasPinnedFileSize(path: string, expectedBytes: number) {
  try {
    const info = await stat(path)
    return info.isFile() && info.size === expectedBytes
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

/**
 * Whether the file was verified against this checksum, so loading it again skips the hash. The
 * bytes are what is checked, whichever model or revision pinned them: two quantizations share a
 * projector, each pinned at its own commit.
 */
async function hasMatchingManifest(dest: string, pinnedFile: LocalGgufFile, sha256: string) {
  try {
    const value = JSON.parse(await readFile(manifestPath(dest), "utf8")) as Record<string, unknown>
    return (
      value.version === GGUF_MANIFEST_VERSION &&
      value.sha256 === sha256 &&
      value.size === pinnedFile.size
    )
  } catch {
    return false
  }
}

async function writeGgufManifest(dest: string, pinnedFile: LocalGgufFile, sha256: string) {
  const path = manifestPath(dest)
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const manifest = { version: GGUF_MANIFEST_VERSION, sha256, size: pinnedFile.size }
  try {
    await writeFile(temporary, `${JSON.stringify(manifest)}\n`, { encoding: "utf8", mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function sha256File(path: string, onProgress?: (bytes: number) => void) {
  const hash = createHash("sha256")
  await hashFile(path, hash, onProgress)
  return hash.digest("hex")
}

/** Feeds a file into `hash`, reporting the bytes hashed so far after each chunk. */
export async function hashFile(path: string, hash: Hash, onProgress?: (bytes: number) => void) {
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
    bytes += chunk.length
    onProgress?.(bytes)
  }
}

function normalizedSha256(value: string) {
  const digest = value.toLowerCase().replace(/^sha256:/, "")
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Expected a valid SHA-256 digest.")
  return digest
}

function partialPath(dest: string) {
  return `${dest}.partial`
}

function manifestPath(dest: string) {
  return `${dest}.otis.json`
}

function lockPath(dest: string) {
  return `${dest}.download.lock`
}

/**
 * An exclusive, heartbeat-refreshed lock file; the returned function releases it. A holder that
 * stops refreshing loses the lock after a minute, so a crashed process cannot block the next.
 */
export async function acquireDownloadLock(path: string, signal?: AbortSignal) {
  for (;;) {
    signal?.throwIfAborted()
    try {
      const handle = await open(path, "wx", 0o600)
      try {
        const lock = { pid: process.pid, startedAt: new Date().toISOString() }
        await handle.writeFile(`${JSON.stringify(lock)}\n`, "utf8")
      } catch (error) {
        await rm(path, { force: true })
        throw error
      } finally {
        await handle.close().catch(() => undefined)
      }
      const heartbeat = setInterval(() => {
        const now = new Date()
        void utimes(path, now, now).catch(() => undefined)
      }, DOWNLOAD_LOCK_HEARTBEAT_MS)
      heartbeat.unref?.()
      return async () => {
        clearInterval(heartbeat)
        await rm(path, { force: true })
      }
    } catch (error) {
      if (!isAlreadyExists(error)) throw error
      if (await isStaleLock(path)) {
        await rm(path, { force: true })
        continue
      }
      signal?.throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer)
          reject(signal?.reason)
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", abort)
          resolve()
        }, DOWNLOAD_LOCK_POLL_MS)
        signal?.addEventListener("abort", abort, { once: true })
      })
    }
  }
}

async function isStaleLock(path: string) {
  try {
    const contents = await readFile(path, "utf8")
    let value: { pid?: unknown }
    try {
      value = JSON.parse(contents) as { pid?: unknown }
    } catch {
      // A lock still being written has no JSON yet; only an old one is abandoned.
      return Date.now() - (await stat(path)).mtimeMs > 5_000
    }
    if (!Number.isSafeInteger(value.pid) || Number(value.pid) <= 0) return true
    // The holder refreshes the mtime while alive; a stale one is abandoned even when its pid
    // has been reused by an unrelated process since a reboot.
    if (Date.now() - (await stat(path)).mtimeMs > DOWNLOAD_LOCK_STALE_MS) return true
    try {
      process.kill(Number(value.pid), 0)
      return false
    } catch (error) {
      return errorCode(error) !== "EPERM"
    }
  } catch (error) {
    if (isNotFound(error)) return true
    throw error
  }
}

function isNotFound(error: unknown) {
  return errorCode(error) === "ENOENT"
}

function isAlreadyExists(error: unknown) {
  return errorCode(error) === "EEXIST"
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}
