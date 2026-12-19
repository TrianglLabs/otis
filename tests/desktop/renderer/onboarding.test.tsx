// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  DesktopApi,
  DesktopEvent,
  DesktopSnapshot,
  UiLanguage,
} from "../../../src/desktop/contracts.js"
import { App } from "../../../src/desktop/renderer/App.js"
import {
  I18nProvider,
  LANGUAGE_OPTIONS,
  type Translate,
  useI18n,
} from "../../../src/desktop/renderer/i18n/index.js"
import { DesktopProvider } from "../../../src/desktop/renderer/runtime.js"
import { DesktopViewStore } from "../../../src/desktop/renderer/state.js"
import type { ModelPickerItem } from "../../../src/inference/picker-catalog.js"
import {
  fakeApi as fakeDesktopApi,
  hostedConfigured,
  snapshotFixture,
} from "../support/desktop-api.js"

/**
 * First-run onboarding: it owns the window until a model is configured and exposes every inference
 * path.
 */

const SNAPSHOT: DesktopSnapshot = snapshotFixture({
  session: { id: "session-1", title: "New session" },
  workspace: { label: "otis", path: "/tmp/otis" },
})

const FIREWORKS_ITEM: ModelPickerItem = {
  kind: "model",
  provider: "fireworks",
  id: "accounts/fireworks/models/kimi-k2p6",
  displayName: "Kimi K2.6",
  supportsImageInput: false,
  available: true,
  active: false,
}

const TOGETHER_ITEM: ModelPickerItem = {
  kind: "model",
  provider: "together",
  id: "moonshotai/Kimi-K2.5",
  displayName: "Kimi K2.5 on Together",
  supportsImageInput: false,
  available: true,
  active: false,
}

const LOCAL_ITEM: ModelPickerItem = {
  kind: "model",
  provider: "local",
  id: "Qwen/Qwen3.5-9B",
  displayName: "Qwen 3.5 9B",
  contextLength: 32_768,
  supportsImageInput: false,
  available: true,
  availabilityLabel: "Est. 32K · Q4_K_M",
  recommended: true,
  hasDownloadedPacking: false,
  added: false,
  cpuOffload: false,
  downloaded: false,
  active: false,
}

const OTHER_LOCAL_ITEM: ModelPickerItem = {
  kind: "model",
  provider: "local",
  id: "Qwen/Qwen3.5-27B",
  displayName: "Qwen 3.5 27B",
  contextLength: 32_768,
  supportsImageInput: false,
  available: true,
  recommended: false,
  availabilityLabel: "Est. 32K · Q4_K_M",
  hasDownloadedPacking: false,
  added: false,
  cpuOffload: false,
  downloaded: false,
  active: false,
}

const PAIR_ITEM: ModelPickerItem = {
  kind: "model",
  provider: "pair",
  id: "qwen3:32b",
  displayName: "PAIR cluster model",
  baseURL: "http://127.0.0.1:11434",
  engine: "ollama",
  supportsImageInput: false,
  available: true,
  active: false,
  selectionKey: "ollama:qwen3:32b",
}

function fakeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return fakeDesktopApi(SNAPSHOT, {
    listModels: vi.fn(async () => [
      FIREWORKS_ITEM,
      TOGETHER_ITEM,
      LOCAL_ITEM,
      OTHER_LOCAL_ITEM,
      PAIR_ITEM,
    ]),
    ...overrides,
  })
}

const LOCALES = LANGUAGE_OPTIONS.flatMap((option) =>
  option.value === "system" ? [] : [option.value],
)

/** Renders the app under the language and hands back the translator the UI itself is using. */
async function renderApp(api: DesktopApi, language: UiLanguage = "system") {
  const store = new DesktopViewStore(api)
  await store.start()
  let t: Translate | undefined
  function Probe() {
    t = useI18n().t
    return null
  }
  render(
    <DesktopProvider value={{ api, store }}>
      <I18nProvider language={language}>
        <App />
        <Probe />
      </I18nProvider>
    </DesktopProvider>,
  )
  if (!t) throw new Error("app did not render")
  return t
}

afterEach(() => cleanup())

function rowButton(name: HTMLElement): HTMLButtonElement {
  const row = name.closest("button")
  if (!row) throw new Error("row button not found")
  return row
}

describe("OnboardingPage", () => {
  it.each(LOCALES)("omits oMLX from Linux onboarding and settings in %s", async (language) => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        platform: "linux" as const,
        runtimePlatform: "linux" as const,
        language,
      })),
    })
    const t = await renderApp(api, language)
    expect(document.body.textContent).not.toContain("Mac")
    fireEvent.click(rowButton(await screen.findByText(t("common.local"))))
    const servers = rowButton(await screen.findByText(t("onboarding.server")))
    expect(servers.querySelectorAll("img")).toHaveLength(2)
    expect(document.body.textContent).not.toContain("oMLX")
    fireEvent.click(servers)
    expect(screen.queryByLabelText("oMLX")).toBeNull()
    expect(document.querySelector("#onboarding-omlx-key")).toBeNull()
    expect(document.body.textContent).not.toContain("oMLX")
    // A custom OpenAI-compatible server is offered on every platform, prefilled with its default.
    const endpoints = {
      ollama: "http://127.0.0.1:11434",
      lmStudio: "http://127.0.0.1:1234",
      custom: { baseURL: "http://127.0.0.1:8080", model: "", contextLength: "" },
    }
    fireEvent.click(screen.getByRole("button", { name: t("common.connect") }))
    expect(api.connectLocalServers).toHaveBeenLastCalledWith(endpoints)
    await screen.findByText(t("onboarding.chooseModel"))

    fireEvent.click(screen.getByRole("button", { name: t("common.settings") }))
    await screen.findByRole("heading", { name: t("settings.localServers") })
    expect(screen.queryByText("oMLX")).toBeNull()
    expect(document.querySelector("#settings-omlx-key")).toBeNull()
    expect(document.body.textContent).not.toContain("oMLX")
    const customRow = screen.getByText("Custom server").closest(".settingsRow")
    if (!(customRow instanceof HTMLElement)) throw new Error("no Custom server row")
    fireEvent.click(within(customRow).getByRole("button", { name: t("common.connect") }))
    const editor = customRow.nextElementSibling
    if (!(editor instanceof HTMLElement)) throw new Error("no Custom server editor")
    fireEvent.click(within(editor).getByRole("button", { name: t("common.connect") }))
    expect(api.connectLocalServers).toHaveBeenLastCalledWith({
      custom: endpoints.custom,
      target: "custom",
    })
  })

  it("owns the window until a model is configured — no composer, no transcript", async () => {
    await renderApp(fakeApi())
    expect(await screen.findByRole("heading", { name: "Welcome to Otis" })).toBeTruthy()
    expect(
      await screen.findByText(/Your personal AI agent, on your computer or in the cloud/),
    ).toBeTruthy()
    expect(screen.getByText("Welcome to Otis")).toBeTruthy()
    expect(screen.queryByLabelText("Prompt")).toBeNull()
    // The workspace header stays out of onboarding (no Search / context meter)…
    expect(screen.queryByRole("button", { name: /search/i })).toBeNull()
    // …but Settings is reachable — PAIR setup lives there and may be the user's first provider.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Appearance" }))
    expect(await screen.findByText("Theme")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    expect(await screen.findByText(/Your personal AI agent/)).toBeTruthy()
  })

  it("never shows the subagents panel while onboarding owns the window", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        subagents: [
          {
            toolCallId: "stale-run",
            title: "Stale delegated run",
            status: "complete" as const,
            tools: 1,
            durationMs: 100,
          },
        ],
        agentsPanelVisible: true,
        terminal: false,
      })),
    })
    await renderApp(api)

    expect(await screen.findByRole("heading", { name: "Welcome to Otis" })).toBeTruthy()
    expect(screen.queryByLabelText("Subagents")).toBeNull()
  })

  it("cloud path saves the Fireworks key, then lists hosted models without PAIR entries", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        hostedConfigured: hostedConfigured("fireworks"),
      })),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /Hosted/ }))

    // Key already configured → straight to the hosted model list; PAIR inventory and the other
    // providers' catalogs never appear.
    const row = rowButton(await screen.findByText("Kimi K2.6"))
    expect(screen.queryByText("PAIR cluster model")).toBeNull()
    expect(screen.queryByText("Qwen 3.5 9B")).toBeNull()
    expect(screen.queryByText("Kimi K2.5 on Together")).toBeNull()
    fireEvent.click(row)
    expect(api.selectModel).toHaveBeenCalledWith("fireworks:accounts/fireworks/models/kimi-k2p6")
  })

  it("groups hosted models by vendor, newest first, and narrows them as the user types", async () => {
    const openrouter = (id: string, displayName: string, releasedAt?: number) =>
      ({
        kind: "model",
        provider: "openrouter",
        id,
        displayName,
        supportsImageInput: false,
        available: true,
        active: false,
        ...(releasedAt === undefined ? {} : { releasedAt }),
      }) satisfies ModelPickerItem
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        hostedConfigured: hostedConfigured("openrouter"),
      })),
      listModels: vi.fn(async () => [
        openrouter("openai/gpt-6.2", "GPT-6.2", 300),
        openrouter("anthropic/claude-opus-5", "Claude Opus 5", 100),
        openrouter("anthropic/claude-opus-5.5", "Claude Opus 5.5", 200),
        openrouter("openai/gpt-5", "GPT-5", 50),
        FIREWORKS_ITEM,
      ]),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /Hosted/ }))

    // Vendors alphabetically under their own headings, each vendor's newest model first, and
    // names without the vendor prefix; another provider's rows stay out.
    await screen.findByText("Claude Opus 5.5")
    const list = document.querySelector(".onboarding-list")
    if (!list) throw new Error("missing model list")
    const lines = [...list.querySelectorAll(".onboarding-group, .onboarding-rowName")].map(
      (node) => node.textContent,
    )
    expect(lines).toEqual([
      "Anthropic",
      "Claude Opus 5.5",
      "Claude Opus 5",
      "OpenAI",
      "GPT-6.2",
      "GPT-5",
    ])

    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "gpt" } })
    expect(screen.queryByText("Anthropic")).toBeNull()
    expect(screen.getByText("GPT-6.2")).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "gemini" } })
    expect(screen.getByText("No models match")).toBeTruthy()

    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "opus 5.5" } })
    fireEvent.click(rowButton(screen.getByText("Claude Opus 5.5")))
    expect(api.selectModel).toHaveBeenCalledWith("openrouter:anthropic/claude-opus-5.5")
  })

  it("cloud path without a key shows the key form and saves it", async () => {
    const api = fakeApi()
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /Hosted/ }))
    // With no key anywhere, OpenRouter leads and is chosen first.
    expect(screen.getByRole("button", { name: "OpenRouter" }).getAttribute("aria-pressed")).toBe(
      "true",
    )
    expect(screen.getByText(/Pay-as-you-go with your OpenRouter account/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Fireworks AI" }))
    expect(screen.getByText(/Pay-as-you-go with your Fireworks AI account/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Get a key" }))
    expect(api.openHostedKeyPage).toHaveBeenCalledWith("fireworks")
    fireEvent.change(screen.getByLabelText("Fireworks AI API key"), {
      target: { value: "fw_test_key" },
    })
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }))
    expect(api.setHostedApiKey).toHaveBeenCalledWith("fireworks", "fw_test_key")
    // No model rows until the key is in place.
    expect(screen.queryByText("Kimi K2.6")).toBeNull()
  })

  it("cloud path lets the user set up another hosted provider instead of Fireworks", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const api = fakeApi({
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /Hosted/ }))
    const together = screen.getByRole("button", { name: "Together AI" })
    expect(together.getAttribute("aria-pressed")).toBe("false")
    fireEvent.click(together)
    expect(together.getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByText(/Pay-as-you-go with your Together AI account/)).toBeTruthy()
    expect(screen.queryByLabelText("Fireworks AI API key")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Get a key" }))
    expect(api.openHostedKeyPage).toHaveBeenCalledWith("together")
    fireEvent.change(screen.getByLabelText("Together AI API key"), {
      target: { value: "tg_test_key" },
    })
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }))
    expect(api.setHostedApiKey).toHaveBeenCalledWith("together", "tg_test_key")

    // The key lands: only Together's models are offered, not Fireworks'.
    const { entries: _e, revision: _r, ...status } = SNAPSHOT
    await act(async () =>
      listener?.({
        type: "status",
        revision: 2,
        status: { ...status, hostedConfigured: hostedConfigured("together") },
      }),
    )
    const row = rowButton(await screen.findByText("Kimi K2.5 on Together"))
    expect(screen.queryByText("Kimi K2.6")).toBeNull()
    fireEvent.click(row)
    expect(api.selectModel).toHaveBeenCalledWith("together:moonshotai/Kimi-K2.5")
  })

  it("reloads the catalog when saving the key flips hostedConfigured", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const api = fakeApi({
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /Hosted/ }))
    expect(api.listModels).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Fireworks AI" }))
    fireEvent.change(screen.getByLabelText("Fireworks AI API key"), {
      target: { value: "fw_test_key" },
    })
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }))
    // The runtime accepts the key and echoes hostedConfigured through a status event.
    const { entries: _e, revision: _r, ...status } = SNAPSHOT
    await act(async () =>
      listener?.({
        type: "status",
        revision: 2,
        status: { ...status, hostedConfigured: hostedConfigured("fireworks") },
      }),
    )
    expect(api.listModels).toHaveBeenCalled()
    expect(await screen.findByText("Kimi K2.6")).toBeTruthy()
  })

  it("local path shows only the top recommended model with a download-and-continue action", async () => {
    const api = fakeApi()
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    const managed = await screen.findByRole("button", { name: /Managed by Otis/ })
    expect(managed.querySelector(".onboarding-choiceOtisMark")).toBeTruthy()
    fireEvent.click(managed)

    expect(await screen.findByText("Qwen 3.5 9B")).toBeTruthy()
    // The figures are explained, not just listed; this fixture carries no measured memory or quant.
    expect(screen.getByText("32K tokens")).toBeTruthy()
    expect(screen.getByText(/about 25,000 words it keeps in mind/)).toBeTruthy()
    expect(screen.getByText("Text only")).toBeTruthy()
    expect(screen.queryByText("Memory")).toBeNull()
    // No list to dig through: other local models, hosted models, and PAIR inventory stay hidden.
    expect(screen.queryByText("Qwen 3.5 27B")).toBeNull()
    expect(screen.queryByText("Kimi K2.6")).toBeNull()
    expect(screen.queryByText("PAIR cluster model")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /Download and continue/ }))
    expect(api.selectModel).toHaveBeenCalledWith("local:Qwen/Qwen3.5-9B")
  })

  it("falls back to the first selectable local row when nothing is recommended", async () => {
    const api = fakeApi({
      listModels: vi.fn(async () => [
        { ...LOCAL_ITEM, recommended: false, available: false, availabilityLabel: "Needs 9 GB" },
        { ...OTHER_LOCAL_ITEM, downloaded: true },
      ]),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))

    expect(await screen.findByText("Qwen 3.5 27B")).toBeTruthy()
    expect(screen.queryByText("Qwen 3.5 9B")).toBeNull()
    expect(screen.queryByText(/download/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }))
    expect(api.selectModel).toHaveBeenCalledWith("local:Qwen/Qwen3.5-27B")
  })

  it("marks a model that spills layers to the CPU with a chip icon, not label text", async () => {
    const api = fakeApi({
      listModels: vi.fn(async () => [
        {
          ...LOCAL_ITEM,
          recommended: false,
          cpuOffload: true,
          availabilityLabel: "Est. 64K · Q4_K_M · 9 GB",
        },
      ]),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))

    expect(await screen.findByTitle("Runs partly on the CPU")).toBeTruthy()
    expect(screen.queryByText(/system RAM|CPU/)).toBeNull()
  })

  it("explains an unsupported platform instead of claiming nothing fits", async () => {
    const reason = "Local inference is not supported on win32/x64."
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        platform: "win32" as const,
        runtimePlatform: "win32" as const,
      })),
      listModels: vi.fn(async () => [
        { ...LOCAL_ITEM, available: false, recommended: false, availabilityLabel: reason },
        { ...OTHER_LOCAL_ITEM, available: false, availabilityLabel: reason },
      ]),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))

    expect(await screen.findByText(reason)).toBeTruthy()
    expect(screen.queryByText(/No local model fits this computer/)).toBeNull()
    expect(screen.queryByRole("button", { name: /Download and continue/ })).toBeNull()
  })

  it("keeps the no-fit message when rows are unavailable for different memory reasons", async () => {
    const api = fakeApi({
      listModels: vi.fn(async () => [
        { ...LOCAL_ITEM, available: false, recommended: false, availabilityLabel: "Needs 9 GB" },
        { ...OTHER_LOCAL_ITEM, available: false, availabilityLabel: "Needs 19 GB" },
      ]),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))

    expect(await screen.findByText(/No local model fits this computer/)).toBeTruthy()
  })

  it.each([
    [
      "a reported failure",
      "download failed",
      vi.fn(async () => ({ ok: false as const, reason: "download failed" })),
    ],
    [
      "a rejected desktop call",
      "bridge disconnected",
      vi.fn(async () => {
        throw new Error("bridge disconnected")
      }),
    ],
  ])("keeps %s visible inside the centered local model panel", async (_case, expectedMessage, selectModel) => {
    await renderApp(fakeApi({ selectModel }))
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Download and continue/ }))

    const message = await screen.findByText(expectedMessage)
    expect(message.classList.contains("onboarding-error")).toBe(true)
    expect(message.closest(".onboarding-local")).toBeTruthy()
  })

  it("draws a measured managed download as a bar under the picked model", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        modelLoad: {
          modelId: `local:${LOCAL_ITEM.id}`,
          status: { label: "Downloading 42%", kind: "progress" as const, percent: 42 },
        },
      })),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))
    const pick = (await screen.findByText("Downloading 42%")).closest(
      ".onboarding-localPick",
    ) as HTMLElement
    const bar = within(pick).getByRole("progressbar", { name: "Downloading 42%" })
    expect(bar.getAttribute("aria-valuenow")).toBe("42")
    expect(bar.classList.contains("onboarding-pickProgress")).toBe(true)
    expect(pick.querySelector(".onboarding-specs")).toBeNull()
  })

  it("deduplicates the managed load status and final action error below the button", async () => {
    const failure = "Could not download llama.cpp (HTTP 504)."
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        modelLoad: {
          modelId: `local:${LOCAL_ITEM.id}`,
          status: { label: `Failed: ${failure}`, kind: "error" as const },
        },
      })),
      selectModel: vi.fn(async () => ({ ok: false as const, reason: failure })),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Download and continue/ }))

    const messages = await screen.findAllByText(failure)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.classList.contains("onboarding-error")).toBe(true)
    expect(messages[0]?.previousElementSibling?.classList.contains("onboarding-actions")).toBe(true)
    expect(screen.queryByText(`Failed: ${failure}`)).toBeNull()
  })

  it("shows a managed catalog failure instead of leaving the local recommendation loading", async () => {
    const api = fakeApi({
      listModels: vi.fn(async () => {
        throw new Error("catalog unavailable")
      }),
    })
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Managed by Otis/ }))

    const message = await screen.findByText("catalog unavailable")
    expect(message.classList.contains("onboarding-error")).toBe(true)
    expect(message.closest(".onboarding-local")).toBeTruthy()
    expect(screen.queryByText("Loading models…")).toBeNull()
  })

  it("connects directly to Ollama, LM Studio, or PAIR during local onboarding", async () => {
    const api = fakeApi()
    await renderApp(api)
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    const servers = await screen.findByRole("button", { name: /Your existing setup/ })
    expect(servers.querySelectorAll("img")).toHaveLength(3)
    fireEvent.click(servers)

    expect(screen.getByText(/default address is already filled in/)).toBeTruthy()
    // One server shows at a time; the tabs switch which address is edited.
    expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:11434",
    )
    fireEvent.click(screen.getByRole("button", { name: "LM Studio" }))
    expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:1234",
    )
    fireEvent.click(screen.getByRole("button", { name: "Custom server" }))
    expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:8080",
    )
    expect(screen.getByLabelText("Model id, if the server lists none")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Connect" }))

    expect(api.connectLocalServers).toHaveBeenCalledWith({
      ollama: "http://127.0.0.1:11434",
      lmStudio: "http://127.0.0.1:1234",
      omlx: { baseURL: "http://127.0.0.1:8000", model: "", contextLength: "" },
      custom: { baseURL: "http://127.0.0.1:8080", model: "", contextLength: "" },
    })
    expect(await screen.findByText("Choose a model")).toBeTruthy()
    expect(screen.queryByLabelText("Address")).toBeNull()
    const row = rowButton(await screen.findByText("PAIR cluster model"))
    fireEvent.click(row)
    expect(api.selectModel).toHaveBeenCalledWith("ollama:qwen3:32b")
  })

  it("Settings offers a row per local server like Hosted and connects, preserves, and edits them", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        pairConfigured: true,
        pairEndpoints: { ollama: "http://127.0.0.1:11434" },
        servers: { omlx: { baseURL: "http://127.0.0.1:8000", hasApiKey: true } },
      })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    const section = (await screen.findByRole("heading", { name: "Local model servers" })).closest(
      ".settingsGroup",
    )
    if (!(section instanceof HTMLElement)) throw new Error("no local servers section")
    const panel = within(section)
    expect(panel.getAllByText("Connected")).toHaveLength(2)
    expect(panel.getAllByText("Not connected")).toHaveLength(2)
    expect(panel.getByText("http://127.0.0.1:11434")).toBeTruthy()
    expect(panel.getByText("http://127.0.0.1:8000")).toBeTruthy()
    expect(panel.getAllByRole("button", { name: "Edit" })).toHaveLength(2)
    expect(panel.getAllByRole("button", { name: "Connect" })).toHaveLength(2)
    expect(screen.queryByLabelText("Address")).toBeNull()

    const openRow = (name: string, action: "Connect" | "Edit") => {
      const row = panel.getByText(name).closest(".settingsRow")
      if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`)
      fireEvent.click(within(row).getByRole("button", { name: action }))
      const editor = row.nextElementSibling
      if (!(editor instanceof HTMLElement)) throw new Error(`no editor for ${name}`)
      return within(editor)
    }

    // Editing a connected oMLX server shows a masked blank key field keeping the saved key.
    const omlxEditor = openRow("oMLX", "Edit")
    const key = document.querySelector("#settings-omlx-key") as HTMLInputElement
    expect(key.type).toBe("password")
    expect(key.value).toBe("")
    expect(key.placeholder).toBe("Leave blank to keep the saved key")
    fireEvent.click(omlxEditor.getByRole("button", { name: "Connect" }))
    await act(async () => {})
    expect(api.connectLocalServers).toHaveBeenLastCalledWith({
      ollama: "http://127.0.0.1:11434",
      omlx: { baseURL: "http://127.0.0.1:8000" },
      target: "omlx",
    })
    expect(screen.queryByLabelText("Address")).toBeNull()

    // A refused connect keeps the editor open with the error beside it; Cancel drops it.
    vi.mocked(api.connectLocalServers).mockResolvedValueOnce({
      ok: false,
      reason: "Server unreachable",
    })
    const lmEditor = openRow("LM Studio", "Connect")
    const address = lmEditor.getByLabelText("Address") as HTMLInputElement
    expect(address.value).toBe("http://127.0.0.1:1234")
    fireEvent.keyDown(address, { key: "Enter" })
    await act(async () => {})
    expect(api.connectLocalServers).toHaveBeenLastCalledWith({
      ollama: "http://127.0.0.1:11434",
      omlx: { baseURL: "http://127.0.0.1:8000", model: "", contextLength: "" },
      lmStudio: "http://127.0.0.1:1234",
      target: "lmStudio",
    })
    expect(panel.getByText("Server unreachable")).toBeTruthy()
    fireEvent.click(panel.getByRole("button", { name: "Cancel" }))
    expect(screen.queryByLabelText("Address")).toBeNull()

    // Custom server exposes model id and context limit and sends them alongside saved servers.
    const customEditor = openRow("Custom server", "Connect")
    fireEvent.change(customEditor.getByLabelText("Model id, if the server lists none"), {
      target: { value: "qwen3" },
    })
    fireEvent.change(customEditor.getByLabelText("Context limit in tokens, if not reported"), {
      target: { value: "131072" },
    })
    fireEvent.click(customEditor.getByRole("button", { name: "Connect" }))
    await act(async () => {})
    expect(api.connectLocalServers).toHaveBeenLastCalledWith({
      ollama: "http://127.0.0.1:11434",
      omlx: { baseURL: "http://127.0.0.1:8000", model: "", contextLength: "" },
      custom: { baseURL: "http://127.0.0.1:8080", model: "qwen3", contextLength: "131072" },
      target: "custom",
    })
    expect(screen.queryByLabelText("Address")).toBeNull()

    // Only a connected server offers Disconnect, which sends the others without it.
    expect(openRow("LM Studio", "Connect").queryByRole("button", { name: "Disconnect" })).toBeNull()
    fireEvent.click(panel.getByRole("button", { name: "Cancel" }))
    fireEvent.click(openRow("Ollama", "Edit").getByRole("button", { name: "Disconnect" }))
    await act(async () => {})
    expect(api.connectLocalServers).toHaveBeenLastCalledWith({
      omlx: { baseURL: "http://127.0.0.1:8000", model: "", contextLength: "" },
      target: "ollama",
    })
    expect(screen.queryByLabelText("Address")).toBeNull()
  })

  it("Settings offers a key form per hosted provider and saves a Together key", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        hostedConfigured: hostedConfigured("fireworks"),
      })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    // One row per provider, listed open, with its connection state; only the keyed one reads
    // Connected.
    const section = (await screen.findByRole("heading", { name: "Hosted inference" })).closest(
      ".settingsGroup",
    )
    if (!(section instanceof HTMLElement)) throw new Error("no hosted section")
    const panel = within(section)
    expect(panel.getAllByText("Connected")).toHaveLength(1)
    expect(panel.getAllByText("Not connected")).toHaveLength(5)
    expect(panel.getByRole("button", { name: "Replace key" })).toBeTruthy()
    expect(panel.getAllByRole("button", { name: "Add key" })).toHaveLength(5)
    expect(screen.queryByLabelText("Together AI API key")).toBeNull()

    // Connect opens one inline field; saving a key closes it again.
    const addKey = (provider: string) => {
      const row = panel.getByText(provider).closest(".settingsRow")
      if (!(row instanceof HTMLElement)) throw new Error(`no row for ${provider}`)
      fireEvent.click(within(row).getByRole("button", { name: "Add key" }))
    }
    addKey("Together AI")
    const togetherKey = screen.getByLabelText("Together AI API key") as HTMLInputElement
    expect(togetherKey.type).toBe("password")
    expect(screen.queryByLabelText("Baseten API key")).toBeNull()
    fireEvent.click(panel.getByRole("button", { name: "Get a key" }))
    expect(api.openHostedKeyPage).toHaveBeenLastCalledWith("together")
    fireEvent.change(togetherKey, { target: { value: "tg_settings_key" } })
    fireEvent.click(panel.getByRole("button", { name: "Save" }))
    await act(async () => {})
    expect(api.setHostedApiKey).toHaveBeenCalledWith("together", "tg_settings_key")
    expect(screen.queryByLabelText("Together AI API key")).toBeNull()

    // A refused key stays in the open field with the reason beside it.
    vi.mocked(api.setHostedApiKey).mockResolvedValueOnce({ ok: false, reason: "Bad key" })
    addKey("Baseten")
    const basetenKey = screen.getByLabelText("Baseten API key") as HTMLInputElement
    fireEvent.change(basetenKey, { target: { value: "nope" } })
    fireEvent.keyDown(basetenKey, { key: "Enter" })
    await act(async () => {})
    expect(api.setHostedApiKey).toHaveBeenLastCalledWith("baseten", "nope")
    expect(panel.getByText("Bad key")).toBeTruthy()
    expect((screen.getByLabelText("Baseten API key") as HTMLInputElement).value).toBe("nope")
    // Cancel closes the editor without saving.
    fireEvent.click(panel.getByRole("button", { name: "Cancel" }))
    expect(screen.queryByLabelText("Baseten API key")).toBeNull()

    // Only Prime Intellect offers a team to bill; saving just the team needs no key.
    addKey("Prime Intellect")
    expect(screen.getByLabelText("Prime Intellect API key")).toBeTruthy()
    const team = screen.getByLabelText("Team ID (optional)") as HTMLInputElement
    expect(team.value).toBe("")
    fireEvent.change(team, { target: { value: "team_abc" } })
    fireEvent.click(panel.getByRole("button", { name: "Save" }))
    await act(async () => {})
    expect(api.setPrimeTeamId).toHaveBeenCalledWith("team_abc")
    expect(api.setHostedApiKey).not.toHaveBeenCalledWith("primeintellect", expect.anything())
    expect(screen.queryByLabelText("Prime Intellect API key")).toBeNull()
  })

  it("back returns to the path cards", async () => {
    await renderApp(fakeApi())
    fireEvent.click(await screen.findByRole("button", { name: /^Local/ }))
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    expect(
      await screen.findByText(/Your personal AI agent, on your computer or in the cloud/),
    ).toBeTruthy()
  })
})
