import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dialog, ipcMain, shell } from "electron"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DESKTOP_CHANNELS } from "../../../src/desktop/contracts.js"
import { localBackend } from "../../../src/desktop/main/api.js"
import { registerDesktopIpc } from "../../../src/desktop/main/ipc.js"
import type { DesktopRuntime } from "../../../src/desktop/main/runtime.js"

vi.mock("electron", () => ({
  app: { getVersion: () => "9.9.9" },
  ipcMain: { handle: vi.fn() },
  dialog: { showSaveDialog: vi.fn() },
  BrowserWindow: { fromWebContents: () => undefined, getAllWindows: () => [] },
  shell: { openExternal: vi.fn() },
}))

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

/** The handler registered for a channel, invoked as our own renderer would. */
function handlerFor(channel: string, runtime: Partial<DesktopRuntime>) {
  vi.mocked(ipcMain.handle).mockClear()
  registerDesktopIpc(localBackend(runtime as DesktopRuntime), {
    connectRemote: async () => ({ ok: true }),
    disconnectRemote: async () => {},
  })
  const registered = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)?.[1] as
    | Handler
    | undefined
  if (!registered) throw new Error(`no handler for ${channel}`)
  const sender = { sender: {}, senderFrame: { url: "file:///app/out/renderer/index.html" } }
  return (...args: unknown[]) => registered(sender, ...args)
}

const directories: string[] = []
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("ELECTRON_RENDERER_URL", "")
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "otis-export-"))
  directories.push(root)
  return root
}

/** The native Save dialog resolves to `path`, or is cancelled when `path` is undefined. */
function saveDialogChooses(path: string | undefined) {
  vi.mocked(dialog.showSaveDialog).mockImplementationOnce(async () =>
    path ? { canceled: false, filePath: path } : { canceled: true, filePath: "" },
  )
}

describe("saveArtifact", () => {
  const save = (file: { name: string; bytes: Uint8Array } | undefined) =>
    handlerFor(DESKTOP_CHANNELS.saveArtifact, { getArtifactFile: async () => file })

  it("saves the exact captured bytes at the chosen path and replaces only the approved destination", async () => {
    const root = await setup()
    const path = join(root, "saved.docx")
    const file = { name: "original.docx", bytes: new Uint8Array([0x50, 0x4b, 0, 255, 17]) }
    await writeFile(path, "previous copy")
    saveDialogChooses(path)
    expect(await save(file)(1, "artifact-1", 3)).toEqual({ ok: true })
    expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(
      undefined,
      expect.objectContaining({
        defaultPath: "original.docx",
        filters: [{ name: "DOCX", extensions: ["docx"] }],
      }),
    )
    expect(await readFile(path)).toEqual(Buffer.from(file.bytes))
    expect(await readdir(root)).toEqual(["saved.docx"])
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it("cancels without writes and refuses extension changes without damaging an existing file", async () => {
    const root = await setup()
    const file = { name: "report.pdf", bytes: Buffer.from("captured PDF") }
    saveDialogChooses(undefined)
    expect(await save(file)(1, "artifact-1", 3)).toEqual({ ok: true })
    expect(await readdir(root)).toEqual([])
    const path = join(root, "report.docx")
    await writeFile(path, "original Word file")
    saveDialogChooses(path)
    expect(await save(file)(1, "artifact-1", 3)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("extension"),
    })
    expect(await readFile(path, "utf8")).toBe("original Word file")
  })

  it("cleans up a failed save and reports the failure", async () => {
    const root = await setup()
    const path = join(root, "directory.pdf")
    await mkdir(path)
    saveDialogChooses(path)
    expect(await save({ name: "report.pdf", bytes: Buffer.from("PDF") })(1, "a", 1)).toMatchObject({
      ok: false,
    })
    expect(await readdir(root)).toEqual(["directory.pdf"])
    expect((await stat(path)).isDirectory()).toBe(true)
  })

  it("refuses a revision that no longer exists before opening any dialog", async () => {
    expect(await save(undefined)(1, "artifact-1", 3)).toEqual({
      ok: false,
      reason: "This preview changed. Try saving the current version again.",
    })
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  })

  it("validates the payload at the boundary", async () => {
    const file = { name: "report.pdf", bytes: Buffer.from("PDF") }
    await expect(save(file)("1", "artifact-1", 3)).rejects.toThrow("runtime id")
    await expect(save(file)(1, "", 3)).rejects.toThrow("artifact id")
    await expect(save(file)(1, "artifact-1", -1)).rejects.toThrow("numeric revision")
    await expect(save(file)(1, "artifact-1", 1.5)).rejects.toThrow("numeric revision")
  })
})

it("rejects calls from anything but our own renderer", async () => {
  const handler = handlerFor(DESKTOP_CHANNELS.stop, { stop: async () => {} })
  await expect(handler()).resolves.toBeUndefined()
  const stop = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([name]) => name === DESKTOP_CHANNELS.stop)?.[1] as Handler
  for (const url of ["https://evil.example/index.html", "not a url", ""]) {
    await expect(stop({ sender: {}, senderFrame: { url } })).rejects.toThrow("untrusted sender")
  }
})

it("opens feedback in this computer's email app, never through the daemon", async () => {
  const handler = handlerFor(DESKTOP_CHANNELS.sendFeedback, {})
  vi.mocked(shell.openExternal).mockResolvedValueOnce()
  const opened = (await handler()) as { opened: boolean; address: string }
  expect(opened.opened).toBe(true)
  const draft = vi.mocked(shell.openExternal).mock.calls[0]?.[0] ?? ""
  expect(draft.startsWith(`mailto:${opened.address}?subject=Otis%20feedback&body=`)).toBe(true)
  expect(decodeURIComponent(draft)).toContain("Otis 9.9.9 (desktop)")
  // No email app to handle mailto: the address still comes back to show.
  vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error("no handler"))
  await expect(handler()).resolves.toEqual({ opened: false, address: opened.address })
})

it("validates and forwards the workspace panel width", async () => {
  const setWorkspacePanelWidth = vi.fn(async () => {})
  const handler = handlerFor(DESKTOP_CHANNELS.setWorkspacePanelWidth, { setWorkspacePanelWidth })
  await handler("canvas", 420)
  await handler("subagents", undefined)
  expect(setWorkspacePanelWidth.mock.calls).toEqual([
    ["canvas", 420],
    ["subagents", undefined],
  ])
  await expect(handler("sidebar", 420)).rejects.toThrow("Invalid panel tab")
  for (const width of [0, -5, Number.NaN, "420", null]) {
    await expect(handler("canvas", width)).rejects.toThrow("Invalid panel width")
  }
})

it("validates the model favorite call", async () => {
  const setModelFavorite = vi.fn(async () => {})
  const handler = handlerFor(DESKTOP_CHANNELS.setModelFavorite, { setModelFavorite })
  await handler("local:openai/gpt-oss-20b", true)
  expect(setModelFavorite).toHaveBeenCalledWith("local:openai/gpt-oss-20b", true)
  await expect(handler("", true)).rejects.toThrow("Invalid model favorite")
  await expect(handler(42, true)).rejects.toThrow("Invalid model favorite")
  await expect(handler("local:x", "yes")).rejects.toThrow("Invalid model favorite")
  expect(setModelFavorite).toHaveBeenCalledOnce()
})

it("validates note and length calls and forwards them to the pane's session", async () => {
  const answer = { turnSeq: 4, index: 0 }
  const addNote = vi.fn(async () => {})
  const writeNote = vi.fn(async () => {})
  const removeNote = vi.fn(async () => {})
  const setAnswerLength = vi.fn(async () => {})
  const runtime = { addNote, writeNote, removeNote, setAnswerLength }
  await handlerFor(DESKTOP_CHANNELS.addNote, runtime)(3, { ...answer, extra: 1 }, "the lock")
  expect(addNote).toHaveBeenCalledWith(3, answer, "the lock")
  await handlerFor(DESKTOP_CHANNELS.writeNote, runtime)(3, "note_a")
  expect(writeNote).toHaveBeenCalledWith(3, "note_a")
  await handlerFor(DESKTOP_CHANNELS.removeNote, runtime)(3, "note_a")
  expect(removeNote).toHaveBeenCalledWith(3, "note_a")
  await handlerFor(DESKTOP_CHANNELS.setAnswerLength, runtime)(3, answer, -2)
  expect(setAnswerLength).toHaveBeenCalledWith(3, answer, -2)

  const add = handlerFor(DESKTOP_CHANNELS.addNote, runtime)
  await expect(add("3", answer, "q")).rejects.toThrow("numeric runtime id")
  await expect(add(3, answer, " ")).rejects.toThrow("expects a quote")
  await expect(add(3, { turnSeq: 0, index: 0 }, "q")).rejects.toThrow("turn and index")
  await expect(add(3, { turnSeq: 4, index: -1 }, "q")).rejects.toThrow("turn and index")
  await expect(handlerFor(DESKTOP_CHANNELS.writeNote, runtime)(3, "")).rejects.toThrow(
    "expects a note id",
  )
  await expect(handlerFor(DESKTOP_CHANNELS.removeNote, runtime)(3, 7)).rejects.toThrow(
    "expects a note id",
  )
  const length = handlerFor(DESKTOP_CHANNELS.setAnswerLength, runtime)
  await expect(length(3, answer, 3)).rejects.toThrow("level from -2 to 2")
  await expect(length(3, "answer", 1)).rejects.toThrow("turn and index")
})

it("adds only a quantization of a repository Hugging Face could hold", async () => {
  const addLocalModel = vi.fn(async () => ({ ok: true as const }))
  const add = handlerFor(DESKTOP_CHANNELS.addLocalModel, { addLocalModel })
  await add("hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M")
  expect(addLocalModel).toHaveBeenCalledWith("hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M")
  for (const id of ["hf.co/a/bc", "hf.co/a/b:", "hf.co/x/..:Q4", "LiquidAI/LFM2:Q4", 7])
    await expect(add(id)).rejects.toThrow("Invalid model id")
  expect(addLocalModel).toHaveBeenCalledTimes(1)
})

it("validates the model visibility call and forwards the catalog listing", async () => {
  const setModelsHidden = vi.fn(async () => {})
  const handler = handlerFor(DESKTOP_CHANNELS.setModelsHidden, { setModelsHidden })
  await handler("fireworks", ["accounts/fireworks/models/kimi"], true)
  expect(setModelsHidden).toHaveBeenCalledWith(
    "fireworks",
    ["accounts/fireworks/models/kimi"],
    true,
  )
  await handler("local", ["qwen"], false)
  expect(setModelsHidden).toHaveBeenLastCalledWith("local", ["qwen"], false)
  await expect(handler("openai", ["gpt"], true)).rejects.toThrow("Invalid provider")
  await expect(handler("fireworks", "kimi", true)).rejects.toThrow("Invalid model ids")
  await expect(handler("fireworks", ["kimi", ""], true)).rejects.toThrow("Invalid model ids")
  await expect(handler("fireworks", ["kimi"], "yes")).rejects.toThrow("Invalid visibility flag")
  const setTextSize = vi.fn(async () => {})
  const size = handlerFor(DESKTOP_CHANNELS.setTextSize, { setTextSize })
  await size("large")
  expect(setTextSize).toHaveBeenCalledWith("large")
  await expect(size("huge")).rejects.toThrow("Invalid text size")
  const setPrimeTeamId = vi.fn(async () => {})
  const team = handlerFor(DESKTOP_CHANNELS.setPrimeTeamId, { setPrimeTeamId })
  await team("team_abc")
  expect(setPrimeTeamId).toHaveBeenCalledWith("team_abc")
  await expect(team(42)).rejects.toThrow("Invalid team id")
  const listModelCatalogs = vi.fn(async () => ({ local: [], fireworks: [] }))
  expect(await handlerFor(DESKTOP_CHANNELS.listModelCatalogs, { listModelCatalogs })()).toEqual({
    local: [],
    fireworks: [],
  })
})

it("forwards marking achievements as seen", async () => {
  const markAchievementsSeen = vi.fn(async () => {})
  await handlerFor(DESKTOP_CHANNELS.markAchievementsSeen, { markAchievementsSeen })()
  expect(markAchievementsSeen).toHaveBeenCalledOnce()
})

it("validates the memory calls", async () => {
  const rememberFact = vi.fn(async () => ({ ok: true as const }))
  const handler = handlerFor(DESKTOP_CHANNELS.rememberFact, { rememberFact })
  await handler("global", "Prefer bun.")
  expect(rememberFact).toHaveBeenCalledWith("global", "Prefer bun.")
  await expect(handler("elsewhere", "x")).rejects.toThrow("Invalid memory fact")
  await expect(handler("workspace", 4)).rejects.toThrow("Invalid memory fact")
  const forgetFact = vi.fn(async () => ({ ok: true as const }))
  await handlerFor(DESKTOP_CHANNELS.forgetFact, { forgetFact })("workspace", "Prefer bun.")
  expect(forgetFact).toHaveBeenCalledWith("workspace", "Prefer bun.")
})

it("validates the skill collection calls", async () => {
  const installSkills = vi.fn(async () => ({ ok: true as const }))
  const install = handlerFor(DESKTOP_CHANNELS.installSkills, { installSkills })
  await install("https://github.com/obra/superpowers")
  expect(installSkills).toHaveBeenCalledWith("https://github.com/obra/superpowers")
  await expect(install(42)).rejects.toThrow("Git URL")
  const updateSkills = vi.fn(async () => ({ ok: true as const }))
  const update = handlerFor(DESKTOP_CHANNELS.updateSkills, { updateSkills })
  await update("superpowers")
  expect(updateSkills).toHaveBeenCalledWith("superpowers")
  await expect(update(undefined)).rejects.toThrow("id")
  const remove = handlerFor(DESKTOP_CHANNELS.removeSkills, {
    removeSkills: async () => ({ ok: true }),
  })
  await expect(remove(null)).rejects.toThrow("id")
})

it("validates and forwards the serving switch", async () => {
  const setServe = vi.fn(async () => ({ ok: true as const }))
  const handler = handlerFor(DESKTOP_CHANNELS.setServe, { setServe })
  await handler(true, "100.101.2.3")
  await handler(false, "0.0.0.0")
  expect(setServe.mock.calls).toEqual([
    [true, "100.101.2.3"],
    [false, "0.0.0.0"],
  ])
  await expect(handler("yes", "0.0.0.0")).rejects.toThrow("Invalid serve flag")
  for (const host of ["linux-box", "", 7, null]) {
    await expect(handler(true, host)).rejects.toThrow("Invalid address")
  }
})
