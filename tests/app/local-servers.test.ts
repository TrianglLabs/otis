import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Application } from "../../src/app/application.js"
import { prepareLocalServers } from "../../src/app/local-servers.js"
import { autoCompactThreshold } from "../../src/core/compaction.js"
import { DesktopRuntime } from "../../src/desktop/main/runtime.js"
import type { discoverServerModels } from "../../src/inference/servers.js"
import type { ServerCatalogModel } from "../../src/inference/types.js"
import { localConfigDirectory } from "../../src/local/paths.js"
import {
  clearSelectedModel,
  loadLocalSettings,
  saveSelectedModel,
  saveSelectedTheme,
} from "../../src/local/settings.js"
import { providerTools } from "../../src/tools/index.js"
import { useOtisHome } from "./support/otis-home.js"

const isolate = useOtisHome()
afterEach(() => vi.unstubAllGlobals())
const model: ServerCatalogModel = {
  provider: "omlx",
  id: "chat",
  displayName: "Chat",
  baseURL: "http://127.0.0.1:8000",
  contextLength: 131072,
  supportsImageInput: true,
}
const discoverPair = vi.fn(async () => ({ errors: [] }))
const discoverServer = vi.fn(async () => [model])

/** Puts the focused session on the oMLX model with a live client, as a committed selection. */
function serve(app: Application) {
  app.focused.selection = {
    model,
    supportsImageInput: model.supportsImageInput,
    client: app.models.serverClient("omlx", model.id, model.baseURL),
  }
}

function runtimeFor(
  app: Application,
  cwd: string,
  discover: typeof discoverServerModels = discoverServer,
) {
  return DesktopRuntime.forApplication(app, {
    cwd,
    version: "test",
    platform: "darwin",
    send: () => {},
    sendTerminal: () => {},
    spawnPty: () => {
      throw new Error("The tests run no shell.")
    },
    discoverPair,
    discoverServer: discover,
  })
}

describe("local server coordination", () => {
  it("saves oMLX privately, selects without inference, and exposes no key to the renderer", async () => {
    const cwd = await isolate("otis-omlx-")
    const app = await Application.create({ cwd, env: {} })
    const runtime = runtimeFor(app, cwd)
    const stop = vi.spyOn(app.models.llama, "stop").mockResolvedValue()
    const network = vi.fn(() => {
      throw new Error("unexpected network call")
    })
    vi.stubGlobal("fetch", network)
    expect(
      await runtime.connectLocalServers({
        omlx: { baseURL: `${model.baseURL}/v1`, apiKey: "private-omlx-key" },
      }),
    ).toEqual({ ok: true })
    expect(discoverServer).toHaveBeenLastCalledWith(
      "omlx",
      { baseURL: model.baseURL, apiKey: "private-omlx-key" },
      expect.anything(),
    )
    expect(
      (await runtime.listModels()).filter(
        (item) => item.kind === "model" && item.provider === "omlx",
      ),
    ).toMatchObject([{ selectionKey: "omlx:chat", supportsImageInput: true }])
    expect(await runtime.selectModel("omlx:chat")).toEqual({ ok: true })
    expect(stop).toHaveBeenCalled()
    expect(network).not.toHaveBeenCalled()
    expect(app.models.autoCompactAtTokens(app.selection?.model)).toBe(autoCompactThreshold(131072))
    expect(providerTools("omlx").some((tool) => tool.name === "agent")).toBe(true)
    const snapshot = await runtime.snapshot()
    expect(snapshot.servers).toEqual({ omlx: { baseURL: model.baseURL, hasApiKey: true } })
    expect(JSON.stringify(snapshot)).not.toContain("private-omlx-key")
    await saveSelectedTheme("nord")
    expect(await loadLocalSettings({ env: {} })).toMatchObject({
      modelProvider: "omlx",
      omlx: { baseURL: model.baseURL, apiKey: "private-omlx-key" },
    })
    if (process.platform !== "win32")
      expect((await stat(join(localConfigDirectory(), "config.json"))).mode & 0o777).toBe(0o600)
    await clearSelectedModel()
    expect(await loadLocalSettings({ env: {} })).toMatchObject({
      omlx: { apiKey: "private-omlx-key" },
    })
    await app.shutdown()
  })

  it("connects a custom server with the model and context limit it does not report", async () => {
    const cwd = await isolate("otis-custom-")
    const app = await Application.create({ cwd, env: {} })
    const served: ServerCatalogModel = {
      provider: "custom",
      id: "qwen3.8-27b",
      displayName: "qwen3.8-27b",
      baseURL: "http://127.0.0.1:8080",
      contextLength: 131072,
      supportsImageInput: false,
    }
    const discover = vi.fn(async () => [served])
    const runtime = runtimeFor(app, cwd, discover)
    expect(
      await runtime.connectLocalServers({
        custom: { baseURL: served.baseURL, model: " qwen3.8-27b ", contextLength: "131072" },
      }),
    ).toEqual({ ok: true })
    // What the user entered reaches discovery as settings, numbers parsed and names trimmed.
    expect(discover).toHaveBeenLastCalledWith(
      "custom",
      { baseURL: served.baseURL, model: "qwen3.8-27b", contextLength: 131072 },
      expect.anything(),
    )
    expect(await runtime.selectModel("custom:qwen3.8-27b")).toEqual({ ok: true })
    expect((await runtime.snapshot()).servers).toEqual({
      custom: {
        baseURL: served.baseURL,
        hasApiKey: false,
        model: "qwen3.8-27b",
        contextLength: 131072,
      },
    })
    expect(await loadLocalSettings({ env: {} })).toMatchObject({
      modelProvider: "custom",
      custom: { baseURL: served.baseURL, model: "qwen3.8-27b", contextLength: 131072 },
    })
    // A limit that is not a number is refused before anything is probed.
    expect(
      await runtime.connectLocalServers({
        custom: { baseURL: served.baseURL, contextLength: "lots" },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("context limit in tokens") })
    await app.shutdown()
  })

  it("rebuilds the active client on reconnect, preserves a blank key on the same endpoint, and invalidates removed servers", async () => {
    const cwd = await isolate("otis-omlx-reconnect-")
    const app = await Application.create({ cwd, env: {} })
    const options = { discoverPair, discoverServer }
    await app.connectLocalServers({ omlx: { baseURL: model.baseURL, apiKey: "key-one" } }, options)
    serve(app)
    const previous = app.focused.selection?.client
    await app.connectLocalServers({ omlx: { baseURL: model.baseURL, apiKey: "" } }, options)
    expect(app.models.servers.omlx?.apiKey).toBe("key-one")
    expect(app.focused.selection?.client).not.toBe(previous)
    const beforeFailure = await readFile(join(localConfigDirectory(), "config.json"), "utf8")
    await expect(
      app.connectLocalServers(
        { omlx: { baseURL: model.baseURL, apiKey: "bad-key" } },
        {
          discoverPair,
          discoverServer: async () => {
            throw new Error("HTTP 401")
          },
        },
      ),
    ).rejects.toThrow("401")
    expect(await readFile(join(localConfigDirectory(), "config.json"), "utf8")).toBe(beforeFailure)
    const changed = { ...model, baseURL: "http://127.0.0.1:8001", contextLength: 65536 }
    await app.connectLocalServers(
      { omlx: { baseURL: changed.baseURL } },
      { discoverPair, discoverServer: async () => [changed] },
    )
    expect(app.models.servers.omlx).toEqual({ baseURL: changed.baseURL })
    expect(app.models.autoCompactAtTokens(app.selection?.model)).toBe(autoCompactThreshold(65536))
    await app.connectLocalServers(
      { ollama: "http://127.0.0.1:11434" },
      {
        discoverPair: async () => ({
          ollama: [
            {
              provider: "pair",
              engine: "ollama",
              id: "other",
              displayName: "Other",
              baseURL: "http://127.0.0.1:11434",
              supportsImageInput: false,
            },
          ],
          errors: [],
        }),
      },
    )
    expect(app.models.servers).toEqual({})
    expect(app.focused.client).toBeUndefined()
    expect(app.hasConfiguredSelection()).toBe(false)
    await app.shutdown()
  })

  it.each([
    65536, 8192,
  ])("validates the refreshed serving limit %i on restart without loading models or invoking inference", async (contextLength) => {
    const cwd = await isolate("otis-omlx-restore-")
    const app = await Application.create({ cwd, env: {} })
    await app.connectLocalServers(
      { omlx: { baseURL: model.baseURL } },
      { discoverPair, discoverServer },
    )
    await saveSelectedModel(model)
    await app.shutdown()
    const fetch = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith("/status")
        ? Response.json({ models: [{ id: "chat", model_type: "llm" }] })
        : Response.json({ data: [{ id: "chat", max_model_len: contextLength }] }),
    )
    vi.stubGlobal("fetch", fetch)
    const restored = await Application.create({ cwd, env: {} })
    if (contextLength < 65536) {
      await expect(restored.startSavedSelection()).rejects.toThrow("at least 65,536 tokens (64K)")
      expect(restored.focused.client).toBeUndefined()
    } else {
      expect(await restored.startSavedSelection()).toBe("ready")
      expect(restored.models.autoCompactAtTokens(restored.selection?.model)).toBe(
        autoCompactThreshold(contextLength),
      )
      expect(restored.selection?.supportsImageInput).toBe(false)
    }
    expect(fetch).toHaveBeenCalledTimes(2)
    await restored.shutdown()
  })

  it.each([
    "same",
    "different",
  ])("rejects an undersized reconnect to the %s server and preserves valid selection state", async (destination) => {
    const cwd = await isolate("otis-omlx-minimum-")
    const app = await Application.create({ cwd, env: {} })
    await app.connectLocalServers(
      { omlx: { baseURL: model.baseURL } },
      { discoverPair, discoverServer },
    )
    serve(app)
    const previous = app.focused.selection?.client
    const before = await readFile(join(localConfigDirectory(), "config.json"), "utf8")
    const undersized = {
      ...model,
      baseURL: destination === "same" ? model.baseURL : "http://127.0.0.1:8001",
      contextLength: 8192,
    }
    const runtime = runtimeFor(app, cwd, async () => [undersized])
    expect(
      await runtime.connectLocalServers({ omlx: { baseURL: undersized.baseURL } }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("at least 65,536 tokens (64K)"),
    })
    expect(await readFile(join(localConfigDirectory(), "config.json"), "utf8")).toBe(before)
    expect(app.focused.selection?.client).toBe(destination === "same" ? undefined : previous)
    if (destination === "same") {
      const snapshot = await runtime.snapshot()
      expect(snapshot.modelState).toBe("failed")
      expect(snapshot.modelError).toContain("64K")
    }
    await runtime.shutdown()
  })

  it("propagates cancellation and rejects empty or malformed setup", async () => {
    await expect(prepareLocalServers({}, {})).rejects.toThrow("Enter at least one")
    await expect(
      prepareLocalServers({ omlx: { baseURL: "http://example.com" } }, {}),
    ).rejects.toThrow("127.0.0.1")
    await expect(
      prepareLocalServers(
        { omlx: { baseURL: model.baseURL } },
        {},
        {
          discoverPair,
          discoverServer: async () => [],
        },
      ),
    ).rejects.toThrow("no available models")
    const controller = new AbortController()
    controller.abort()
    await expect(
      prepareLocalServers(
        { omlx: { baseURL: model.baseURL } },
        {},
        {
          signal: controller.signal,
          discoverPair,
          discoverServer,
        },
      ),
    ).rejects.toMatchObject({ name: "AbortError" })
  })

  it("reports a failing targeted server even when another connected server answers", async () => {
    const healthyOllama = vi.fn(async () => ({
      ollama: [
        {
          provider: "pair" as const,
          engine: "ollama" as const,
          id: "qwen3:32b",
          displayName: "Qwen3 32B",
          baseURL: "http://127.0.0.1:11434",
          supportsImageInput: false,
        },
      ],
      errors: [],
    }))
    await expect(
      prepareLocalServers(
        {
          ollama: "http://127.0.0.1:11434",
          omlx: { baseURL: "http://127.0.0.1:9999" },
          target: "omlx",
        },
        {},
        {
          discoverPair: healthyOllama,
          discoverServer: async () => {
            throw new Error("Could not reach oMLX")
          },
        },
      ),
    ).rejects.toThrow("Could not reach oMLX")
    await expect(
      prepareLocalServers(
        {
          ollama: "http://127.0.0.1:11434",
          omlx: { baseURL: model.baseURL },
          target: "omlx",
        },
        {},
        {
          discoverPair: healthyOllama,
          discoverServer: async () => [],
        },
      ),
    ).rejects.toThrow("no available models")
    await expect(
      prepareLocalServers(
        {
          lmStudio: "http://127.0.0.1:9998",
          omlx: { baseURL: model.baseURL },
          target: "lmStudio",
        },
        {},
        {
          discoverPair: async () => ({
            errors: [
              {
                engine: "lmstudio" as const,
                baseURL: "http://127.0.0.1:9998",
                error: new Error("LM Studio unreachable"),
              },
            ],
          }),
          discoverServer,
        },
      ),
    ).rejects.toThrow("LM Studio unreachable")
  })

  it("keeps the other saved servers when only the targeted one answers", async () => {
    const custom = { baseURL: "http://127.0.0.1:9000", model: "local", contextLength: "65536" }
    const connection = await prepareLocalServers(
      {
        ollama: "http://127.0.0.1:11434",
        omlx: { baseURL: model.baseURL },
        custom,
        target: "omlx",
      },
      { custom: { baseURL: custom.baseURL, apiKey: "saved-key" } },
      {
        discoverPair: async () => ({
          errors: [
            {
              engine: "ollama" as const,
              baseURL: "http://127.0.0.1:11434",
              error: new Error("Ollama is off"),
            },
          ],
        }),
        discoverServer: async (provider) => {
          if (provider === "custom") throw new Error("Custom server is off")
          return [model]
        },
      },
    )

    expect(connection.pairEndpoints).toEqual({ ollama: "http://127.0.0.1:11434" })
    expect(connection.servers).toEqual({
      omlx: { baseURL: model.baseURL },
      custom: {
        baseURL: custom.baseURL,
        apiKey: "saved-key",
        model: "local",
        contextLength: 65536,
      },
    })
    expect(connection.serverModels).toEqual({ omlx: [model] })
  })

  it("disconnects the targeted server, the last one included, without probing it", async () => {
    const probe = vi.fn(async () => [model])
    const custom = { baseURL: "http://127.0.0.1:9000", model: "local", contextLength: "65536" }

    const remaining = await prepareLocalServers(
      { custom, target: "omlx" },
      { omlx: { baseURL: model.baseURL }, custom: { baseURL: custom.baseURL } },
      { discoverPair, discoverServer: probe },
    )
    expect(remaining.servers).toEqual({
      custom: { baseURL: custom.baseURL, model: "local", contextLength: 65536 },
    })
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith("custom", expect.anything(), expect.anything())

    await expect(
      prepareLocalServers({ target: "lmStudio" }, {}, { discoverPair, discoverServer: probe }),
    ).resolves.toEqual({ pairEndpoints: {}, servers: {}, pairModels: [], serverModels: {} })
    // Without a target, an empty form is still a mistake to report.
    await expect(prepareLocalServers({}, {}, { discoverPair, discoverServer })).rejects.toThrow(
      "Enter at least one local model server endpoint.",
    )
  })
})
