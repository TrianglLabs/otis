// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DesktopApi, DesktopEvent } from "../../../src/desktop/contracts.js"
import { App } from "../../../src/desktop/renderer/App.js"
import { DesktopProvider } from "../../../src/desktop/renderer/runtime.js"
import { DesktopViewStore } from "../../../src/desktop/renderer/state.js"
import type { ModelPickerItem } from "../../../src/inference/picker-catalog.js"
import { fakeApi, hostedConfigured, snapshotFixture } from "../support/desktop-api.js"

/** The model catalog overlay's search box: it narrows the rows and yields to Escape first. */

const SNAPSHOT = snapshotFixture({
  model: {
    id: "accounts/fireworks/models/kimi-k2p6",
    provider: "fireworks",
    displayName: "Kimi K2.6",
    supportsImageInput: false,
  },
  modelState: "ready",
  session: { id: "session-1", title: "Test session" },
  hostedConfigured: hostedConfigured("fireworks", "together"),
})

const CATALOG: ModelPickerItem[] = [
  { kind: "header", id: "header-local", displayName: "Local" },
  {
    kind: "model",
    provider: "local",
    id: "Qwen/Qwen3.8-27B",
    displayName: "Qwen3.8 27B",
    contextLength: 65_536,
    supportsImageInput: false,
    available: true,
    recommended: true,
    availabilityLabel: "Est. 64K · Q4_K_M · 17 GB",
    quant: "Q4_K_M",
    hasDownloadedPacking: true,
    added: false,
    cpuOffload: false,
    downloaded: true,
    active: false,
  },
  { kind: "header", id: "header-fireworks", displayName: "Fireworks AI" },
  {
    kind: "model",
    provider: "fireworks",
    id: "accounts/fireworks/models/kimi-k2p6",
    displayName: "Kimi K2.6",
    supportsImageInput: false,
    available: true,
    active: true,
  },
  { kind: "header", id: "header-together", displayName: "Together AI" },
  {
    kind: "model",
    provider: "together",
    id: "moonshotai/Kimi-K2.5",
    displayName: "Kimi K2.5",
    supportsImageInput: true,
    contextLength: 262_144,
    description: "Moonshot's multimodal agent model.",
    maxOutputTokens: 32_768,
    reasoning: true,
    price: { input: 0.6, output: 2.5 },
    releasedAt: 1_792_000_000,
    available: true,
    active: false,
  },
]

async function openPicker(overrides: Partial<DesktopApi> = {}) {
  const api = fakeApi(SNAPSHOT, { listModels: vi.fn(async () => CATALOG), ...overrides })
  const store = new DesktopViewStore(api)
  await store.start()
  render(
    <DesktopProvider value={{ api, store }}>
      <App />
    </DesktopProvider>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Kimi K2.6" }))
  const dialog = await screen.findByRole("dialog", { name: "Select a model" })
  const list = dialog.querySelector(".modelPicker-list") as HTMLElement
  await within(list).findByText("Qwen3.8 27B")
  return {
    api,
    dialog,
    list,
    search: within(dialog).getByLabelText("Search models") as HTMLInputElement,
  }
}

afterEach(() => cleanup())

describe("model catalog loading", () => {
  it("loads at mount, so the first open shows rows, and keeps the newest load's answer", async () => {
    const answers: ((items: ModelPickerItem[]) => void)[] = []
    const listModels = vi.fn(
      () => new Promise<ModelPickerItem[]>((resolve) => answers.push(resolve)),
    )
    const api = fakeApi(SNAPSHOT, { listModels })
    const store = new DesktopViewStore(api)
    await store.start()
    render(
      <DesktopProvider value={{ api, store }}>
        <App />
      </DesktopProvider>,
    )
    await act(async () => {})
    // The picker, mounted closed, has already asked once.
    expect(listModels).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Kimi K2.6" }))
    await act(async () => {})
    expect(listModels).toHaveBeenCalledTimes(2)
    const list = screen
      .getByRole("dialog", { name: "Select a model" })
      .querySelector(".modelPicker-list") as HTMLElement
    // The open's load answers first; the mount's, older, answers last and is set aside.
    await act(async () => answers[1](CATALOG))
    await act(async () => answers[0](CATALOG.slice(0, 2)))
    expect(within(list).getByText("Kimi K2.5")).toBeTruthy()
  })
})

describe("model card", () => {
  it("pushes a local model's card over the list and selects from it", async () => {
    const { api, dialog, list } = await openPicker()
    fireEvent.click(within(list).getByRole("button", { name: "About Qwen3.8 27B" }))
    const card = within(dialog).getByRole("article", { name: "Qwen3.8 27B" })
    expect(within(card).getByRole("heading", { level: 2 }).textContent).toBe("Qwen3.8 27B")
    expect(within(card).getByText("Qwen")).toBeTruthy()
    expect(within(card).getByText(/Dense 27B with a vision encoder/)).toBeTruthy()
    expect(within(card).getByRole("heading", { name: "Best at" })).toBeTruthy()
    expect(within(card).getByText(/Image, document, and diagram understanding/)).toBeTruthy()
    expect(within(card).getByRole("heading", { name: "Worst at" })).toBeTruthy()
    expect(within(card).getByText(/about 23 GiB at a 64K context/)).toBeTruthy()
    // The figure tiles, each with its hint on hover: context, quality, and the thinking range.
    const tip = (text: string) =>
      within(card).getByText(text).closest(".modelCard-metric")?.getAttribute("data-tip")
    expect(tip("~64K")).toBe("about 49,000 words it keeps in mind at once")
    expect(tip("4-bit")).toBe(
      "4-bit compressed · near full quality at a fraction of the size (Q4_K_M)",
    )
    expect(tip("Off – Extra High")).toBe(
      "Thinking: Off, Low, Medium, Extra High, default Extra High",
    )
    expect(within(card).getByRole("link", { name: "Model card" }).getAttribute("href")).toBe(
      "https://huggingface.co/Qwen/Qwen3.8-27B",
    )
    // The catalog list is hidden behind the card, and the search box with it.
    expect(dialog.querySelector(".modelPicker-catalog")?.hasAttribute("hidden")).toBe(true)
    fireEvent.click(within(card).getByRole("button", { name: "Use this model" }))
    await act(async () => {})
    expect(api.selectModel).toHaveBeenCalledWith("local:Qwen/Qwen3.8-27B")
  })

  it("downloads an uncached local model from its row's download button", async () => {
    const uncached = CATALOG.map((item) =>
      item.kind === "model" && item.provider === "local"
        ? { ...item, downloaded: false, hasDownloadedPacking: false }
        : item,
    )
    const { api, list } = await openPicker({ listModels: vi.fn(async () => uncached) })
    expect(within(list).queryByRole("button", { name: "Delete Qwen3.8 27B" })).toBeNull()
    fireEvent.click(within(list).getByRole("button", { name: "Download and use Qwen3.8 27B" }))
    await act(async () => {})
    expect(api.selectModel).toHaveBeenCalledExactlyOnceWith("local:Qwen/Qwen3.8-27B")
    // Hosted rows have nothing to download.
    expect(within(list).queryByRole("button", { name: /^Download and use Kimi/ })).toBeNull()
  })

  it("shows the turning cube with its label while the catalog loads, and the list after", async () => {
    let finish!: (items: ModelPickerItem[]) => void
    const api = fakeApi(SNAPSHOT, {
      listModels: vi.fn(
        () =>
          new Promise<ModelPickerItem[]>((resolve) => {
            finish = resolve
          }),
      ),
    })
    const store = new DesktopViewStore(api)
    await store.start()
    render(
      <DesktopProvider value={{ api, store }}>
        <App />
      </DesktopProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "Kimi K2.6" }))
    const dialog = within(await screen.findByRole("dialog", { name: "Select a model" }))
    const loader = dialog.getByRole("status")
    expect(loader.textContent).toBe("Loading models…")
    expect(loader.querySelector("svg")).toBeTruthy()
    await act(async () => finish(CATALOG))
    expect(dialog.queryByText("Loading models…")).toBeNull()
    expect(dialog.getByText("Qwen3.8 27B")).toBeTruthy()
  })

  it("greys out hosted rows while offline and says why", async () => {
    const offline = CATALOG.map((item) =>
      item.kind === "model" && item.provider === "together"
        ? { ...item, available: false, availabilityLabel: "Not available offline" }
        : item,
    )
    const { api, list } = await openPicker({ listModels: vi.fn(async () => offline) })
    const row = within(list).getByText("Kimi K2.5").closest("button") as HTMLButtonElement
    expect(row.disabled).toBe(true)
    expect(row.textContent).toContain("Not available offline")
    fireEvent.click(row)
    expect(api.selectModel).not.toHaveBeenCalled()
  })

  it("scores a hosted model on its row and card, and a local model not at all", async () => {
    const listModelScores = vi.fn(async () => ({
      kimik26: { intelligence: 47, gpqa: { accuracy: 0.86, costPerTask: 0.004 } },
      // The same name as the local Qwen, whose compressed weights the score does not describe.
      qwen3827b: { intelligence: 30 },
    }))
    const { dialog, list } = await openPicker({ listModelScores })
    await act(async () => {})
    const row = (name: string) =>
      within(list)
        .getByRole("button", { name: new RegExp(`^${name}`) })
        .querySelector(".modelPicker-intelligence")?.textContent
    expect(row("Kimi K2.6")).toBe("47")
    expect(row("Qwen3.8 27B")).toBeUndefined()
    const figures = (name: string) => {
      fireEvent.click(within(list).getByRole("button", { name: `About ${name}` }))
      const card = within(dialog).getByRole("article", { name })
      const shown = [...card.querySelectorAll(".modelCard-score dd")].map(
        (figure) => figure.textContent,
      )
      fireEvent.click(within(card).getByRole("button", { name: "Models" }))
      return shown
    }
    expect(figures("Kimi K2.6")).toEqual(["47", "86%"])
    expect(figures("Qwen3.8 27B")).toEqual([])
  })

  it("pushes a hosted model's card with its provider's description and figures", async () => {
    const { api, dialog, list } = await openPicker()
    fireEvent.click(within(list).getByRole("button", { name: "About Kimi K2.5" }))
    const card = within(dialog).getByRole("article", { name: "Kimi K2.5" })
    // The maker, whose servers run it, and when it came out.
    expect(within(card).getByText("Moonshot AI · Together AI · Oct 2026")).toBeTruthy()
    expect(within(card).getByText("Moonshot's multimodal agent model.")).toBeTruthy()
    // The price tile says under its figure what the figure counts.
    const stats = [...card.querySelectorAll(".modelCard-metric")].map((stat) => stat.textContent)
    expect(stats).toEqual([
      "Context256K",
      "Max output32K",
      "InputVision",
      "ThinkingYes",
      "Price$0.60 / $2.50Per million input / output tokens",
    ])
    // No curated strengths for a hosted model; the copy names whose list it came from.
    expect(within(card).queryByRole("heading", { name: "Best at" })).toBeNull()
    expect(within(card).getByText("From Together AI's model list.")).toBeTruthy()
    fireEvent.click(within(card).getByRole("button", { name: "Use this model" }))
    await act(async () => {})
    expect(api.selectModel).toHaveBeenCalledWith("together:moonshotai/Kimi-K2.5")
  })

  it("leaves out a description the provider gives none of, and Escape returns to the list first", async () => {
    const { dialog, list, search } = await openPicker()
    fireEvent.change(search, { target: { value: "k2.6" } })
    fireEvent.click(within(list).getByRole("button", { name: "About Kimi K2.6" }))
    const card = within(dialog).getByRole("article", { name: "Kimi K2.6" })
    expect(card.querySelector(".modelCard-summary")).toBeNull()
    // Only what the provider reported: no price, output limit, or thinking from Fireworks.
    const stats = [...card.querySelectorAll(".modelCard-metric")].map((stat) => stat.textContent)
    expect(stats).toEqual(["InputText"])
    expect(within(card).getByText("Current model")).toBeTruthy()
    expect(within(card).queryByRole("button", { name: "Use this model" })).toBeNull()
    fireEvent.keyDown(window, { key: "Escape" })
    expect(within(dialog).queryByRole("article")).toBeNull()
    expect(search.value).toBe("k2.6")
    expect(screen.getByRole("dialog", { name: "Select a model" })).toBeTruthy()
  })
})

describe("ModelPicker download progress", () => {
  const loading = (status: { label: string; percent?: number }) =>
    openPicker({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        modelLoad: {
          modelId: "local:Qwen/Qwen3.8-27B",
          status: { kind: "progress" as const, ...status },
        },
      })),
    })

  it("rings the stop control with a measured download's progress", async () => {
    const { api, list } = await loading({ label: "Downloading 42%", percent: 42 })
    const row = within(list).getByText("Qwen3.8 27B").closest(".modelPicker-row") as HTMLElement
    const stop = within(row).getByRole("button", { name: "Cancel model load" })
    expect(stop.getAttribute("title")).toBe("Cancel model load · 42%")
    const arc = stop.querySelector(".progressStop-arc") as SVGElement
    expect(Number(arc.style.strokeDashoffset)).toBeCloseTo(0.58)
    expect(stop.querySelector(".progressStop-ring.indeterminate")).toBeNull()
    expect((row.querySelector(".modelPicker-select") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(stop)
    expect(api.cancelModelSelection).toHaveBeenCalled()
  })

  it("spins the ring for a phase that cannot measure itself", async () => {
    const { list } = await loading({ label: "Downloading llama.cpp" })
    const row = within(list).getByText("Qwen3.8 27B").closest(".modelPicker-row") as HTMLElement
    const stop = within(row).getByRole("button", { name: "Cancel model load" })
    expect(stop.getAttribute("title")).toBe("Cancel model load")
    expect(stop.querySelector(".progressStop-ring.indeterminate")).toBeTruthy()
    expect(within(row).getByText("Downloading llama.cpp")).toBeTruthy()
  })
})

describe("ModelPicker favorites", () => {
  it("hearts a row through the API and lists favorites on top as the status reports them", async () => {
    let emit!: (event: DesktopEvent) => void
    const { api, dialog, list } = await openPicker({
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    const heart = within(dialog).getByRole("button", { name: "Add Kimi K2.5 to favorites" })
    expect(heart.getAttribute("aria-pressed")).toBe("false")
    fireEvent.click(heart)
    expect(api.setModelFavorite).toHaveBeenCalledWith("together:moonshotai/Kimi-K2.5", true)
    // The list follows the status stream, not the click.
    let headers = [...dialog.querySelectorAll(".popover-section")].map((e) => e.textContent)
    expect(headers).toEqual(["Local", "Fireworks AI", "Together AI"])

    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: {
          ...SNAPSHOT,
          favoriteModels: ["together:moonshotai/Kimi-K2.5", "local:Qwen/Qwen3.8-27B"],
        },
      }),
    )
    headers = [...dialog.querySelectorAll(".popover-section")].map((e) => e.textContent)
    // Favorites keep catalog order; sections left empty drop their headers.
    expect(headers).toEqual(["Favorites", "Fireworks AI"])
    const rows = [...list.querySelectorAll(".modelPicker-row")]
    expect(rows.map((row) => row.querySelector(".modelPicker-name")?.textContent)).toEqual([
      "Qwen3.8 27B",
      "Kimi K2.5",
      "Kimi K2.6",
    ])
    // Away from their section header, favorites name their provider.
    expect(rows[0]?.querySelector(".modelPicker-detail")?.textContent).toMatch(/^Local·Est\. 64K/)
    expect(rows[1]?.querySelector(".modelPicker-detail")?.textContent).toMatch(/^Together AI·/)
    expect(rows[2]?.querySelector(".modelPicker-detail")?.textContent).not.toContain("Fireworks")
    const filled = within(dialog).getByRole("button", { name: "Remove Kimi K2.5 from favorites" })
    expect(filled.getAttribute("aria-pressed")).toBe("true")
    expect(filled.classList.contains("on")).toBe(true)
    fireEvent.click(filled)
    expect(api.setModelFavorite).toHaveBeenLastCalledWith("together:moonshotai/Kimi-K2.5", false)

    // A failed save says why in the picker instead of vanishing.
    vi.mocked(api.setModelFavorite).mockRejectedValueOnce(new Error("disk full"))
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Kimi K2.6 to favorites" }))
    expect(await within(dialog).findByText("disk full")).toBeTruthy()
  })
})

describe("ModelPicker search", () => {
  it("lands on the active model each time it opens, heading first", async () => {
    // Laid out as the list would be: 30px headings, 50px rows, one after another.
    let viewport = 400
    const heightOf = (element: Element) => (element.classList.contains("popover-section") ? 30 : 50)
    const geometry = [
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        const parent = this.parentElement
        if (!parent?.classList.contains("modelPicker-list")) return 0
        let top = 0
        for (const sibling of parent.children) {
          if (sibling === this) break
          top += heightOf(sibling)
        }
        return top
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return heightOf(this)
      }),
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => viewport),
    ]
    try {
      const { list } = await openPicker()
      const active = list.querySelector(".modelPicker-row.active") as HTMLElement
      expect(within(active).getByText("Kimi K2.6")).toBeTruthy()
      // The active model carries a check and is announced as current; no other row is.
      expect(active.querySelector(".modelPicker-check")).not.toBeNull()
      expect(list.querySelectorAll(".modelPicker-check")).toHaveLength(1)
      expect(active.querySelector("[aria-current='true']")).not.toBeNull()
      let heading = active.previousElementSibling as HTMLElement
      while (!heading.classList.contains("popover-section"))
        heading = heading.previousElementSibling as HTMLElement
      expect(heading.textContent).toBe("Fireworks AI")
      expect(list.scrollTop).toBe(heading.offsetTop - 6)
      // The rows stay mounted while closed, so a reopen lands on them again before the reload;
      // a viewport too short for heading and row together centres the row instead.
      fireEvent.keyDown(window, { key: "Escape" })
      list.scrollTop = 0
      viewport = 60
      fireEvent.click(screen.getByRole("button", { name: "Kimi K2.6" }))
      await act(async () => {})
      expect(list.scrollTop).toBe(active.offsetTop - (60 - 50) / 2)
    } finally {
      for (const spy of geometry) spy.mockRestore()
    }
  })

  it("opens focused on the search box and lists every provider under its own header", async () => {
    const { dialog, search } = await openPicker()
    expect(document.activeElement).toBe(search)
    expect(search.placeholder).toBe("Search models")
    const headers = [...dialog.querySelectorAll(".popover-section")].map((e) => e.textContent)
    expect(headers).toEqual(["Local", "Fireworks AI", "Together AI"])
    expect(within(dialog).queryByText("Hosted")).toBeNull()
  })

  it("narrows rows by name, id, or provider and drops the headers of empty groups", async () => {
    const { dialog, list, search } = await openPicker()
    fireEvent.change(search, { target: { value: "kimi" } })
    expect(within(list).queryByText("Qwen3.8 27B")).toBeNull()
    expect(within(list).getByText("Kimi K2.6")).toBeTruthy()
    expect(within(list).getByText("Kimi K2.5")).toBeTruthy()
    let headers = [...dialog.querySelectorAll(".popover-section")].map((e) => e.textContent)
    expect(headers).toEqual(["Fireworks AI", "Together AI"])

    // Provider names match too, so "together" finds a row whose name says nothing about it.
    fireEvent.change(search, { target: { value: "TOGETHER" } })
    headers = [...dialog.querySelectorAll(".popover-section")].map((e) => e.textContent)
    expect(headers).toEqual(["Together AI"])
    expect(within(list).getByText("Kimi K2.5")).toBeTruthy()
    expect(within(list).queryByText("Kimi K2.6")).toBeNull()

    // An id's slug matches; its folders and organization do not.
    fireEvent.change(search, { target: { value: "k2p6" } })
    expect(within(list).getByText("Kimi K2.6")).toBeTruthy()
    expect(within(list).queryByText("Kimi K2.5")).toBeNull()
    fireEvent.change(search, { target: { value: "accounts" } })
    expect(within(dialog).getByText("No models match")).toBeTruthy()

    fireEvent.change(search, { target: { value: "no such model" } })
    expect(within(dialog).getByText("No models match")).toBeTruthy()
    expect(dialog.querySelectorAll(".modelPicker-row")).toHaveLength(0)
    expect(dialog.querySelectorAll(".popover-section")).toHaveLength(0)
  })

  it("keeps selection and deletion working on filtered rows", async () => {
    const deleteLocalModel = vi.fn(async () => ({ ok: true as const }))
    const { api, dialog, list, search } = await openPicker({ deleteLocalModel })
    fireEvent.change(search, { target: { value: "qwen" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Qwen3.8 27B" }))
    expect(within(dialog).getByText("Delete Qwen3.8 27B?")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep" }))
    expect(deleteLocalModel).not.toHaveBeenCalled()

    fireEvent.change(search, { target: { value: "k2.5" } })
    fireEvent.click(within(list).getByText("Kimi K2.5"))
    await act(async () => {})
    expect(api.selectModel).toHaveBeenCalledWith("together:moonshotai/Kimi-K2.5")
  })

  it("Escape clears the query before it closes the catalog", async () => {
    const { list, search } = await openPicker()
    fireEvent.change(search, { target: { value: "kimi" } })
    expect(within(list).queryByText("Qwen3.8 27B")).toBeNull()

    fireEvent.keyDown(window, { key: "Escape" })
    expect(search.value).toBe("")
    expect(within(list).getByText("Qwen3.8 27B")).toBeTruthy()
    expect(screen.getByRole("dialog", { name: "Select a model" })).toBeTruthy()

    fireEvent.keyDown(window, { key: "Escape" })
    await act(async () => {})
    expect(screen.queryByRole("dialog", { name: "Select a model" })).toBeNull()
  })
})
