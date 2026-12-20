// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { DetachedWindowAPI } from "happy-dom"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HubQuant, HubRepoView } from "../../../src/app/application.js"
import type { GlobalSessionPickerItem } from "../../../src/app/global-sessions.js"
import type { TranscriptEntry } from "../../../src/app/transcript.js"
import type { ModelPickerItem, ModelPickerStatus } from "../../../src/inference/picker-catalog.js"
import type { AchievementId, LocalUsageDay } from "../../../src/local/stats.js"

const WS = "/ws"

// Happy DOM has no layout/scroll measurements. Shell tests exercise the rows and footer; the
// production virtualizer, scrolling, and bounded DOM are covered by `bun run test:desktop:ui` in
// real Electron.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data = [],
    itemContent,
    className,
    components,
    context,
  }: {
    data?: { id?: number; kind?: string }[]
    itemContent: (index: number, item: unknown) => ReactNode
    className?: string
    components?: { Footer?: (props: { context: unknown }) => ReactNode }
    context: unknown
  }) => (
    <div className={className}>
      {data.map((item, index) => (
        // A run row and its first flattened entry share a numeric id; kind keeps keys unique.
        <div key={`${item.kind ?? "item"}-${item.id ?? index}`}>{itemContent(index, item)}</div>
      ))}
      {components?.Footer ? <components.Footer context={context} /> : null}
    </div>
  ),
}))

function sessionItem(partial: {
  id: string
  title: string
  detail: string
  active?: boolean
  snippet?: string
  workspacePath?: string
}): GlobalSessionPickerItem {
  return {
    dirName: "ws-0123456789ab",
    workspaceLabel: "ws",
    workspacePath: WS,
    ...partial,
  }
}

import type {
  DesktopApi,
  DesktopEvent,
  DesktopSnapshot,
  DesktopStatus,
  DesktopUpdateState,
  PendingPermission,
} from "../../../src/desktop/contracts.js"
import { App } from "../../../src/desktop/renderer/App.js"
import { DesktopProvider } from "../../../src/desktop/renderer/runtime.js"
import { DesktopViewStore } from "../../../src/desktop/renderer/state.js"
import { docxWithBody } from "../../inference/support/document-fixtures.js"
import { fakeApi as fakeDesktopApi, snapshotFixture } from "../support/desktop-api.js"

// Ghostty paints to a canvas; the shell tests care about the tab around it.
vi.mock("../../../src/desktop/renderer/features/terminal/TerminalView.js", () => ({
  TerminalView: () => <div className="terminal" />,
}))

/**
 * The shell regression: routing to Settings must not unmount the conversation column, or the
 * composer's unsent draft (and the transcript's scroll position and expanded cards) are thrown
 * away.
 */

/** A workspace document open in Canvas, where a test needs the Canvas tab to exist. */
const DOC = {
  id: "workspace:resume.md",
  revision: 1,
  source: "workspace" as const,
  kind: "markdown" as const,
  title: "resume.md",
  mimeType: "text/markdown",
  editable: true,
  path: "resume.md",
}

const SNAPSHOT: DesktopSnapshot = snapshotFixture({
  model: {
    id: "openai/gpt-oss-20b",
    provider: "fireworks",
    displayName: "gpt-oss 20B",
    supportsImageInput: false,
  },
  modelState: "ready",
  session: { id: "session-1", title: "Test session" },
  sessions: [
    {
      id: "session-1",
      title: "Test session",
      detail: "just now",
      active: true,
      dirName: "ws-0123456789ab",
      workspaceLabel: "ws",
      workspacePath: "/ws",
    },
  ],
  hostedConfigured: {
    fireworks: true,
    together: false,
    baseten: false,
    primeintellect: false,
    river: false,
    openrouter: false,
  },
})

function fakeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return fakeDesktopApi(SNAPSHOT, overrides)
}

async function renderApp(api: DesktopApi) {
  const store = new DesktopViewStore(api)
  await store.start()
  render(
    <DesktopProvider value={{ api, store }}>
      <App />
    </DesktopProvider>,
  )
  return store
}

const happyDOM = (window as typeof window & { happyDOM: DetachedWindowAPI }).happyDOM
beforeEach(() => {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request, window: frameWindow }) =>
      ["/canvas.html", "/webpage.html"].includes(new URL(request.url).pathname)
        ? new frameWindow.Response("<!doctype html><title>Canvas test frame</title>", {
            headers: { "content-type": "text/html" },
          })
        : undefined,
  }
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  happyDOM.settings.fetch.interceptor = null
  document.documentElement.removeAttribute("data-theme")
  document.documentElement.style.removeProperty("--text")
})

describe("local thinking control", () => {
  const localThinking = {
    modelId: "Qwen/Qwen3.8-27B",
    levels: ["off", "low", "medium", "xhigh"] as const,
    defaultLevel: "xhigh" as const,
    selected: "default" as const,
  }
  const snapshot = {
    ...SNAPSHOT,
    model: { id: localThinking.modelId, provider: "local" as const, supportsImageInput: false },
    localThinking,
  }

  it("saves the chosen segment, follows the default on the model's own, and closes with Escape", async () => {
    const api = fakeApi({ getSnapshot: vi.fn(async () => snapshot) })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: /Thinking Extra High/ }))
    const dialog = screen.getByRole("dialog", { name: "Thinking effort" })
    const tab = (name: string) => within(dialog).getByRole("tab", { name })
    // Every level is a segment; the pill opens on the current one, tagged as the default.
    expect(
      within(dialog)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Off", "Low", "Medium", "Extra High"])
    expect(document.activeElement).toBe(tab("Extra High"))
    expect(within(dialog).getByText("Default")).toBeTruthy()
    await act(async () => fireEvent.click(tab("Medium")))
    expect(api.setLocalThinking).toHaveBeenLastCalledWith(localThinking.modelId, "medium")
    expect(tab("Medium").getAttribute("aria-selected")).toBe("true")
    expect(within(dialog).queryByText("Default")).toBeNull()
    await act(async () => fireEvent.click(tab("Extra High")))
    expect(api.setLocalThinking).toHaveBeenLastCalledWith(localThinking.modelId, "default")
    fireEvent.keyDown(tab("Extra High"), { key: "Escape" })
    expect(screen.queryByRole("dialog", { name: "Thinking effort" })).toBeNull()
  })

  it("restores the saved value and displays a persistence failure", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => snapshot),
      setLocalThinking: vi.fn(async () => {
        throw new Error("Could not save preference")
      }),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: /Thinking Extra High/ }))
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Low" })))
    expect(screen.getByRole("alert").textContent).toContain("Could not save preference")
    expect(screen.getByRole("tab", { name: "Extra High" }).getAttribute("aria-selected")).toBe(
      "true",
    )
  })

  it("hides unsupported controls and prevents changes while busy", async () => {
    const store = await renderApp(fakeApi())
    expect(screen.queryByRole("button", { name: /Thinking Extra High/ })).toBeNull()
    store.dispose()
    cleanup()
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...snapshot, busy: true })) }))
    expect(
      (screen.getByRole("button", { name: /Thinking Extra High/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})

describe("Dashboard session navigation", () => {
  it("opens each recent session by its storage directory even when ids repeat across folders", async () => {
    const local = sessionItem({ id: "default", title: "Current folder history", detail: "1h ago" })
    const foreign = {
      ...sessionItem({
        id: "default",
        title: "Other folder history",
        detail: "2h ago",
        workspacePath: "/other/notes",
      }),
      dirName: "notes-0123456789ab",
      workspaceLabel: "notes",
    }
    const legacy = {
      ...sessionItem({ id: "default", title: "Unregistered folder history", detail: "3h ago" }),
      dirName: "legacy-0123456789ab",
      workspacePath: undefined,
    }
    // Finished out of view, all three are Home's next steps.
    const sessions = [local, foreign, legacy].map((session) => ({
      ...session,
      unseen: true as const,
    }))
    const api = fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions })) })
    await renderApp(api)

    for (const session of sessions) {
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: new RegExp(session.title) })),
      )
      expect(api.selectSession).toHaveBeenLastCalledWith(session.id, session.dirName)
    }
    expect(api.selectSession).toHaveBeenCalledTimes(sessions.length)
    expect(api.startNewSession).not.toHaveBeenCalled()
  })
})

describe("session views in history", () => {
  it("shades the sessions that come back with the one under the pointer", async () => {
    const alpha = sessionItem({ id: "alpha", title: "Alpha work", detail: "1h ago" })
    const beta = sessionItem({ id: "beta", title: "Beta work", detail: "2h ago" })
    const gamma = sessionItem({ id: "gamma", title: "Gamma work", detail: "3h ago" })
    const view = {
      members: [
        { id: "alpha", dirName: alpha.dirName },
        { id: "beta", dirName: beta.dirName },
      ],
      axis: "row" as const,
    }
    const sessions = [{ ...alpha, view }, { ...beta, view }, gamma].map((session) => ({
      ...session,
      unseen: true as const,
    }))
    const api = fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions })) })
    await renderApp(api)

    const tile = (title: string) => screen.getByRole("button", { name: new RegExp(title) })
    const grouped = (title: string) => tile(title).classList.contains("homeNext-row-grouped")
    fireEvent.mouseEnter(tile("Alpha work"))
    expect([grouped("Alpha work"), grouped("Beta work"), grouped("Gamma work")]).toEqual([
      false,
      true,
      false,
    ])
    fireEvent.mouseLeave(tile("Alpha work"))
    expect(grouped("Beta work")).toBe(false)
    expect(tile("Alpha work").hasAttribute("draggable")).toBe(false)

    // The palette's selected row shades them the same way.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(screen.getByRole("dialog"))
    const row = (title: string) => palette.getByText(title).closest(".palette-row")
    const lit = (title: string) => row(title)?.classList.contains("palette-row-grouped")
    fireEvent.mouseEnter(palette.getByText("Beta work"))
    expect([lit("Alpha work"), lit("Beta work"), lit("Gamma work")]).toEqual([true, false, false])
  })

  it("offers the latest document, its opening line in the row's title", async () => {
    const document = {
      reference: {
        source: "published" as const,
        artifactId: "doc-1",
        version: 2,
        sha256: "a".repeat(64),
        name: "plan.md",
        kind: "markdown" as const,
        sourcePath: "/ws/plan.md",
        excerpt: "Plan\nShip it",
      },
      name: "plan.md",
      kind: "markdown" as const,
      sessionId: "s1",
      dirName: "ws-abc",
      workspaceLabel: "ws",
      updatedAt: new Date().toISOString(),
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, recentArtifacts: [document] })),
    })
    await renderApp(api)
    const card = screen.getByRole("button", { name: /Open plan\.md/ })
    expect(card.getAttribute("title")).toBe("Open plan.md — Plan")
    fireEvent.click(card)
    await waitFor(() => expect(api.selectSession).toHaveBeenCalledWith("s1", "ws-abc"))
  })

  it("drags a palette row onto the conversation, the palette stepping aside until the drop", async () => {
    const item = sessionItem({ id: "alpha", title: "Alpha work", detail: "1h ago" })
    const selectSession = vi.fn(async () => ({
      ok: false as const,
      reason: "That session is open elsewhere.",
    }))
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [item] })),
      selectSession,
    })
    await renderApp(api)
    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      get types() {
        return [...data.keys()]
      },
      setDragImage: () => {},
      effectAllowed: "none",
      dropEffect: "none",
    }
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = screen.getByRole("dialog")
    const row = within(palette).getByText("Alpha work")

    fireEvent.dragStart(row, { dataTransfer })
    expect(JSON.parse(data.get("application/x-otis-session") ?? "")).toEqual({
      id: "alpha",
      dirName: item.dirName,
    })
    expect(palette.classList.contains("lifted")).toBe(true)
    expect(row.closest(".palette-rowMain")?.classList.contains("lifted")).toBe(true)
    const area = document.querySelector(".conversationArea")
    if (!area) throw new Error("expected the conversation area")
    fireEvent.drop(area, { dataTransfer })
    expect(selectSession).toHaveBeenCalledWith("alpha", item.dirName, { side: "left" })
    fireEvent.dragEnd(row, { dataTransfer: { ...dataTransfer, dropEffect: "move" } })
    expect(screen.queryByRole("dialog")).toBeNull()
    // Closed overlays hide rather than unmount (Chromium keeps a removed, once-animated subtree).
    expect(document.querySelector<HTMLElement>(".palette")?.hidden).toBe(true)
    // A refused drop says why, where the composer reports its own refusals.
    expect((await screen.findByRole("alert")).textContent).toBe("That session is open elsewhere.")

    // A drag that lands nowhere brings the palette back.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const again = screen.getByRole("dialog")
    fireEvent.dragStart(within(again).getByText("Alpha work"), { dataTransfer })
    fireEvent.dragEnd(within(again).getByText("Alpha work"), { dataTransfer })
    expect(again.classList.contains("lifted")).toBe(false)
  })
})

describe("AppShell settings navigation", () => {
  it("switches settings sections from an accessible vertical tab list", async () => {
    await renderApp(fakeApi())
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})

    const sidebar = screen
      .getAllByRole("tablist")
      .find((list) => list.getAttribute("aria-orientation") === "vertical")
    if (!sidebar) throw new Error("settings sidebar not found")
    const tabs = within(sidebar).getAllByRole("tab")
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Inference",
      "Models",
      "Extensions",
      "Appearance",
      "General",
      "Usage",
      "Achievements",
    ])
    expect(tabs[0].getAttribute("aria-selected")).toBe("true")
    expect(screen.getByRole("tabpanel", { name: "Inference" })).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Hosted inference" })).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Local model servers" })).toBeTruthy()

    fireEvent.keyDown(tabs[0], { key: "ArrowDown" })
    expect(screen.getByRole("tabpanel", { name: "Models" })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole("tab", { name: "Models" }), { key: "ArrowDown" })
    expect(screen.getByRole("tabpanel", { name: "Extensions" })).toBeTruthy()
    expect(screen.getByText("Installed skills")).toBeTruthy()

    fireEvent.keyDown(screen.getByRole("tab", { name: "Extensions" }), { key: "ArrowDown" })
    expect(screen.getByRole("tab", { name: "Appearance" }).getAttribute("aria-selected")).toBe(
      "true",
    )
    expect(screen.getByRole("tabpanel", { name: "Appearance" })).toBeTruthy()
    expect(screen.getByText("Theme")).toBeTruthy()

    fireEvent.keyDown(screen.getByRole("tab", { name: "Appearance" }), { key: "ArrowDown" })
    expect(screen.getByRole("tabpanel", { name: "General" })).toBeTruthy()
    expect(screen.getByText("Security")).toBeTruthy()
    expect(screen.getByText("Behavior")).toBeTruthy()
    expect(screen.getByText("Updates")).toBeTruthy()

    fireEvent.keyDown(screen.getByRole("tab", { name: "General" }), { key: "ArrowDown" })
    expect(screen.getByRole("tabpanel", { name: "Usage" })).toBeTruthy()
    expect(screen.getByText("Calculating local usage…")).toBeTruthy()
  })

  it("lists skills with their origins and manages installed skills from the Extensions tab", async () => {
    const listSkills = vi.fn(async () => ({
      skills: [
        {
          name: "documents",
          description: "PDF and Word deliverables.",
          origin: "bundled" as const,
          modelInvocable: true,
          userInvocable: true,
          hidden: false,
        },
        {
          name: "brainstorming",
          description: "Explore before building.",
          origin: { collection: "superpowers" },
          modelInvocable: true,
          userInvocable: true,
          hidden: true,
        },
        {
          name: "release-notes",
          description: "Changelogs.",
          origin: "project" as const,
          modelInvocable: true,
          userInvocable: true,
          hidden: false,
        },
      ],
      sources: [
        {
          id: "superpowers",
          url: "https://github.com/obra/superpowers",
          skills: [{ name: "brainstorming", relativePath: "skills/brainstorming" }],
        },
      ],
      problems: [
        "Invalid skill /home/you/.agents/skills/broken/SKILL.md: closed YAML frontmatter is required.",
      ],
    }))
    const installSkills = vi.fn(async () => ({ ok: false as const, reason: "Git said no." }))
    const api = fakeApi({ listSkills, installSkills })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Extensions" }))
    await act(async () => {})

    const panel = within(screen.getByRole("tabpanel", { name: "Extensions" }))
    expect(panel.getByText("documents").parentElement?.parentElement?.textContent).toContain(
      "Bundled",
    )
    expect(panel.getByText("brainstorming").parentElement?.parentElement?.textContent).toContain(
      "superpowers",
    )
    expect(panel.getByText("release-notes").parentElement?.parentElement?.textContent).toContain(
      "Project",
    )
    expect(panel.getByText("1 skill · https://github.com/obra/superpowers")).toBeTruthy()
    // A skill that failed to load is named where the rest are listed.
    expect(panel.getByText(/broken\/SKILL\.md: closed YAML frontmatter/)).toBeTruthy()
    // Each skill's switch shows whether the model is offered it, and flips it, then relists.
    const offered = (name: string) =>
      panel.getByRole("switch", { name: `Offer ${name} to the model` })
    expect(offered("documents").getAttribute("aria-checked")).toBe("true")
    expect(offered("brainstorming").getAttribute("aria-checked")).toBe("false")
    fireEvent.click(offered("documents"))
    await act(async () => {})
    expect(api.setSkillHidden).toHaveBeenCalledExactlyOnceWith("documents", true)
    expect(listSkills).toHaveBeenCalledTimes(2)

    fireEvent.change(panel.getByLabelText("Git URL"), {
      target: { value: " https://github.com/acme/skills " },
    })
    fireEvent.click(panel.getByRole("button", { name: "Install" }))
    await act(async () => {})
    expect(installSkills).toHaveBeenCalledWith("https://github.com/acme/skills")
    expect(panel.getByText("Git said no.")).toBeTruthy()
    expect(listSkills).toHaveBeenCalledTimes(2)

    fireEvent.click(panel.getByRole("button", { name: "Remove" }))
    await act(async () => {})
    expect(api.removeSkills).toHaveBeenCalledWith("superpowers")
    expect(listSkills).toHaveBeenCalledTimes(3)
  })

  it("marks manual-only skills and shows a plugin's version in the Extensions tab", async () => {
    const listSkills = vi.fn(async () => ({
      skills: [
        {
          name: "tdd",
          description: "Test first.",
          origin: { collection: "pstack" },
          hidden: false,
          modelInvocable: false,
          userInvocable: true,
        },
        {
          name: "review",
          description: "Review changes.",
          origin: "project" as const,
          hidden: false,
          modelInvocable: true,
          userInvocable: true,
        },
      ],
      sources: [
        {
          id: "pstack",
          url: "https://github.com/cursor/plugins/tree/main/pstack",
          path: "pstack",
          plugin: { name: "pstack", version: "0.15.24", description: "rigorous workflows" },
          skills: [{ name: "tdd", relativePath: "pstack/skills/tdd" }],
        },
      ],
      problems: [],
    }))
    await renderApp(fakeApi({ listSkills }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Extensions" }))
    await act(async () => {})

    const panel = within(screen.getByRole("tabpanel", { name: "Extensions" }))
    const manual = panel.getByText("Manual")
    expect(manual.getAttribute("title")).toBe("Runs only when you type /tdd")
    expect(manual.closest(".settingsRow")?.textContent).toContain("tdd")
    expect(panel.getByText("review").closest(".settingsRow")?.textContent).not.toContain("Manual")
    expect(
      panel.getByText("1 skill · https://github.com/cursor/plugins/tree/main/pstack").parentElement
        ?.textContent,
    ).toContain("pstack 0.15.24")
  })

  it("completes a skill's /name in the composer and sends the command", async () => {
    const listSkills = vi.fn(async () => ({
      skills: [
        {
          name: "tdd",
          description: "Test first.",
          origin: "project" as const,
          hidden: false,
          modelInvocable: false,
          userInvocable: true,
        },
        {
          name: "teach",
          description: "Explain the change.",
          origin: "project" as const,
          hidden: false,
          modelInvocable: true,
          userInvocable: true,
        },
        {
          name: "house-style",
          description: "Model only.",
          origin: "project" as const,
          hidden: false,
          modelInvocable: true,
          userInvocable: false,
        },
        {
          name: "hidden-one",
          description: "Switched off.",
          origin: "project" as const,
          hidden: true,
          modelInvocable: true,
          userInvocable: true,
        },
      ],
      sources: [],
      problems: [],
    }))
    const sendPrompt = vi.fn<DesktopApi["sendPrompt"]>(async () => ({
      accepted: true,
      delivery: "started",
    }))
    await renderApp(fakeApi({ listSkills, sendPrompt }))
    const textarea = screen.getByLabelText("Prompt") as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: "/" } })
    await act(async () => {})
    const menu = within(screen.getByRole("listbox", { name: "Skills" }))
    // Only skills the user may run, and only shown ones.
    expect(menu.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "/tddTest first.",
      "/teachExplain the change.",
    ])
    fireEvent.change(textarea, { target: { value: "/te" } })
    expect(menu.getAllByRole("option")).toHaveLength(1)
    // Enter completes the name, then Enter on the full name sends it.
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(textarea.value).toBe("/teach ")
    expect(sendPrompt).not.toHaveBeenCalled()
    fireEvent.change(textarea, { target: { value: "/teach the lock fix" } })
    expect(screen.queryByRole("listbox", { name: "Skills" })).toBeNull()
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith("/teach the lock fix", [])

    // Arrow keys pick, Escape puts the menu away, and an exact name sends on Enter.
    fireEvent.change(textarea, { target: { value: "/t" } })
    await act(async () => {})
    fireEvent.keyDown(textarea, { key: "ArrowDown" })
    expect(
      screen.getByRole("listbox", { name: "Skills" }).querySelector('[aria-selected="true"]')
        ?.textContent,
    ).toBe("/teachExplain the change.")
    fireEvent.keyDown(textarea, { key: "Escape" })
    expect(screen.queryByRole("listbox", { name: "Skills" })).toBeNull()
    fireEvent.change(textarea, { target: { value: "/tdd" } })
    await act(async () => {})
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(sendPrompt).toHaveBeenLastCalledWith("/tdd", [])
  })

  it("pages a long skills list", async () => {
    const skills = Array.from({ length: 60 }, (_, index) => ({
      name: `skill-${String(index).padStart(2, "0")}`,
      description: "One of many.",
      origin: "project" as const,
      modelInvocable: true,
      userInvocable: true,
      hidden: false,
    }))
    const api = fakeApi({
      listSkills: vi.fn(async () => ({ skills, sources: [], problems: [] })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Extensions" }))
    await act(async () => {})

    const panel = within(screen.getByRole("tabpanel", { name: "Extensions" }))
    expect(panel.getByText("skill-09")).toBeTruthy()
    expect(panel.queryByText("skill-10")).toBeNull()
    expect(panel.getByText("10 of 60 skills")).toBeTruthy()
    fireEvent.click(panel.getByRole("button", { name: "Show more" }))
    expect(panel.getByText("skill-19")).toBeTruthy()
    expect(panel.getByText("20 of 60 skills")).toBeTruthy()
    for (let page = 2; page < 6; page += 1)
      fireEvent.click(panel.getByRole("button", { name: "Show more" }))
    expect(panel.getByText("skill-59")).toBeTruthy()
    expect(panel.queryByRole("button", { name: "Show more" })).toBeNull()

    // Collections and their installer come before the skills list; memory lives behind its own tab.
    const sections = panel.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    expect(sections).toEqual(["Installed skills", "All skills"])
    fireEvent.click(panel.getByRole("tab", { name: "Memory" }))
    expect(panel.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Memory",
    ])
  })

  it("lists each keyed provider's hosted models with picker visibility switches", async () => {
    const listModelCatalogs = vi.fn(async () => ({
      fireworks: [
        {
          provider: "fireworks" as const,
          id: "accounts/fireworks/models/kimi",
          displayName: "Kimi",
          contextLength: 262_144,
          supportsImageInput: false,
          description: "Moonshot's agentic coding model.",
        },
        {
          provider: "fireworks" as const,
          id: "accounts/fireworks/models/glm",
          displayName: "GLM",
          contextLength: 131_072,
          supportsImageInput: true,
        },
      ],
      together: [],
      local: [],
    }))
    const setModelsHidden = vi.fn(async () => {})
    const snapshot: DesktopSnapshot = {
      ...SNAPSHOT,
      hostedConfigured: {
        fireworks: true,
        together: true,
        baseten: false,
        primeintellect: false,
        river: false,
        openrouter: false,
      },
      hiddenModels: ["fireworks:accounts/fireworks/models/glm"],
    }
    let emit!: (event: DesktopEvent) => void
    const api = fakeApi({
      listModelCatalogs,
      setModelsHidden,
      getSnapshot: vi.fn(async () => snapshot),
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    await act(async () => {})

    // The library opens first, beside Discover and Compare.
    const panel = within(screen.getByRole("tabpanel", { name: "Models" }))
    expect(listModelCatalogs).toHaveBeenCalledOnce()
    // One provider at a time behind a tab strip, local last; the first keyed provider opens.
    expect(panel.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Library",
      "Discover",
      "Compare",
      "Fireworks AI",
      "Together AI",
      "Local",
    ])
    const fireworks = within(panel.getByRole("tabpanel", { name: "Fireworks AI" }))
    // The detail line is the picker's: context, then the modality with its icon.
    expect(fireworks.getByText("256K")).toBeTruthy()
    expect(fireworks.getByText("Text").querySelector("svg")).toBeTruthy()
    expect(fireworks.getByText("Vision").querySelector("svg")).toBeTruthy()
    const kimi = fireworks.getByRole("switch", { name: "Show Kimi in the model picker" })
    const glm = fireworks.getByRole("switch", { name: "Show GLM in the model picker" })
    expect(kimi.getAttribute("aria-checked")).toBe("true")
    expect(glm.getAttribute("aria-checked")).toBe("false")

    fireEvent.click(kimi)
    expect(setModelsHidden).toHaveBeenLastCalledWith(
      "fireworks",
      ["accounts/fireworks/models/kimi"],
      true,
    )
    fireEvent.click(glm)
    expect(setModelsHidden).toHaveBeenLastCalledWith(
      "fireworks",
      ["accounts/fireworks/models/glm"],
      false,
    )
    // The switch follows the status stream, not the click.
    expect(kimi.getAttribute("aria-checked")).toBe("true")
    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...snapshot, hiddenModels: ["fireworks:accounts/fireworks/models/kimi"] },
      }),
    )
    expect(
      fireworks
        .getByRole("switch", { name: "Show Kimi in the model picker" })
        .getAttribute("aria-checked"),
    ).toBe("false")
    expect(
      fireworks
        .getByRole("switch", { name: "Show GLM in the model picker" })
        .getAttribute("aria-checked"),
    ).toBe("true")

    // A model's info button opens its card over the list, which stays as it was. Settings only
    // shows models, so the card has no button to use one; Escape closes the card, not Settings.
    fireEvent.click(fireworks.getByRole("button", { name: "About Kimi" }))
    const dialog = screen.getByRole("dialog", { name: "Kimi" })
    const card = within(dialog)
    expect(card.getByText("Moonshot AI · Fireworks AI")).toBeTruthy()
    expect(card.getByText("Moonshot's agentic coding model.")).toBeTruthy()
    expect(card.queryByRole("button", { name: "Use this model" })).toBeNull()
    expect(fireworks.getAllByRole("switch")).toHaveLength(2)
    fireEvent.keyDown(dialog, { key: "Escape" })
    expect(screen.queryByRole("dialog", { name: "Kimi" })).toBeNull()
    expect(screen.getByRole("tabpanel", { name: "Models" })).toBeTruthy()

    // A keyed provider without models says so once its tab is chosen; an unkeyed one has no tab.
    fireEvent.click(panel.getByRole("tab", { name: "Together AI" }))
    expect(
      within(panel.getByRole("tabpanel", { name: "Together AI" })).getByText("No models listed."),
    ).toBeTruthy()
    expect(panel.queryByRole("tab", { name: "Baseten" })).toBeNull()
  })

  it("compares every provider's scored models on a Pareto chart and a ranked table", async () => {
    const openrouter = (id: string, name: string, input: number, output: number) => ({
      provider: "openrouter" as const,
      id,
      displayName: name,
      supportsImageInput: false,
      price: { input, output },
      canonicalSlug: `${id}-20261001`,
    })
    const listModelCatalogs = vi.fn(async () => ({
      openrouter: [
        openrouter("z-ai/glm-5.3", "GLM 5.3", 1, 3),
        openrouter("acme/cheap", "Cheap", 0.1, 0.2),
        openrouter("acme/pricey", "Pricey", 10, 30),
      ],
      // The same GLM 5.3, cheaper here: it counts once, at this price.
      together: [
        {
          provider: "together" as const,
          id: "zai-org/GLM-5.3",
          displayName: "GLM 5.3",
          supportsImageInput: false,
          price: { input: 0.6, output: 1.2 },
        },
        // No benchmark covers it: it stays out of the comparison, counted as unscored.
        {
          provider: "together" as const,
          id: "acme/unscored",
          displayName: "Unscored",
          supportsImageInput: false,
          price: { input: 0.2, output: 0.2 },
        },
      ],
      local: [],
    }))
    // Keyed by scoreKey, which every provider's copy of a model shares.
    const listModelScores = vi.fn(async () => ({
      glm53: {
        intelligence: 51,
        gpqa: { accuracy: 0.91, costPerTask: 0.01 },
        areas: { websites: 1500, legal: 60 },
      },
      cheap: { intelligence: 20, areas: { websites: 1600 } },
      pricey: { intelligence: 40 },
    }))
    const configured = {
      fireworks: false,
      together: true,
      baseten: false,
      primeintellect: false,
      river: false,
      openrouter: true,
    }
    await renderApp(
      fakeApi({
        listModelCatalogs,
        listModelScores,
        getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, hostedConfigured: configured })),
      }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    fireEvent.click(screen.getByRole("tab", { name: "Compare" }))
    const page = within(screen.getByRole("tabpanel", { name: "Models" }))
    await page.findByRole("heading", { name: "Pareto front" })

    // Ranked by score; GLM 5.3 at Together's price, blended three input to one output.
    const rows = [...document.querySelectorAll("button.settingsCompare-row")]
    expect(rows.map((row) => row.querySelector(".settingsCompare-name")?.textContent)).toEqual([
      "GLM 5.3Best at its price",
      "Pricey",
      "CheapBest at its price",
    ])
    expect(rows[0].textContent).toContain("Together AI")
    expect(rows[0].textContent).toContain("$0.75")
    // A dot per model; the cheapest model and the best for its price make the front.
    expect(document.querySelectorAll(".settingsPareto-dot")).toHaveLength(3)
    expect(document.querySelectorAll(".settingsPareto-dot.front")).toHaveLength(2)
    expect(
      page.getByText("3 of the 4 hosted models you can use have scores.", { exact: false }),
    ).toBeTruthy()

    // Best for: in each area, the model you can use that scores highest there.
    const best = within(page.getByRole("region", { name: "Best for" }))
    expect(
      best
        .getAllByRole("button")
        .map((tile) => [
          tile.querySelector(".settingsBest-area")?.textContent,
          tile.querySelector(".settingsBest-model")?.lastChild?.textContent,
        ]),
    ).toEqual([
      ["Websites", "Cheap"],
      ["Legal", "GLM 5.3"],
    ])

    // The pointer picks the nearest dot and shows its figures in a tip; a click opens its card.
    const canvas = document.querySelector(".settingsPareto-canvas") as HTMLElement
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 340 }) as DOMRect
    const dots = [...document.querySelectorAll<SVGCircleElement>(".settingsPareto-dot")]
    const pricey = dots.find((dot) => !dot.classList.contains("front")) as SVGCircleElement
    fireEvent.pointerMove(canvas, {
      clientX: Number(pricey.getAttribute("cx")) + 3,
      clientY: Number(pricey.getAttribute("cy")) - 2,
    })
    const tip = document.querySelector(".settingsPareto-tip") as HTMLElement
    expect(tip.textContent).toContain("Pricey")
    expect(tip.textContent).toContain("Intelligence40")
    expect(pricey.classList.contains("picked")).toBe(true)
    fireEvent.pointerLeave(canvas)
    expect(document.querySelector(".settingsPareto-tip")).toBeNull()

    // A row opens the model's card over the page, with its scores and its place on the front.
    fireEvent.click(rows[0])
    const dialog = screen.getByRole("dialog", { name: "GLM 5.3" })
    const card = within(dialog)
    expect(card.getByText("Z.ai · Together AI")).toBeTruthy()
    expect(card.getByText("Best at its price")).toBeTruthy()
    // Each score a headline figure: its name, the figure, then where it comes from.
    const scores = [...dialog.querySelectorAll(".statFigure")].map((tile) => tile.textContent)
    expect(scores).toEqual([
      "Intelligence51Artificial Analysis Intelligence Index",
      "GPQA91%OpenRouter's GPQA Diamond accuracy, at $0.01 a question",
    ])
    expect(page.getByRole("region", { name: "Best for" })).toBeTruthy()
    fireEvent.click(card.getByRole("button", { name: "Models" }))
    expect(screen.queryByRole("dialog", { name: "GLM 5.3" })).toBeNull()
  })

  it("asks for an OpenRouter key before comparing models", async () => {
    const listModelScores = vi.fn(async () => ({}))
    await renderApp(fakeApi({ listModelScores, getSnapshot: vi.fn(async () => SNAPSHOT) }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    // The hidden model picker asked at mount, which costs nothing without a key; the page does not.
    const asked = listModelScores.mock.calls.length
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    fireEvent.click(screen.getByRole("tab", { name: "Compare" }))
    expect(screen.getByText(/Add an OpenRouter key under Inference/)).toBeTruthy()
    expect(listModelScores).toHaveBeenCalledTimes(asked)
  })

  it("sizes a Hugging Face model's quantizations and downloads one", async () => {
    const quant = (name: string, fit: Partial<HubQuant>): HubQuant => ({
      id: `hf.co/unsloth/Ornith-9B-GGUF:${name}`,
      quant: name,
      sizeBytes: 5 * 1024 ** 3,
      fits: true,
      cpuOffload: false,
      contextLength: 131_072,
      memoryBytes: 9 * 1024 ** 3,
      downloaded: false,
      update: false,
      recommended: false,
      ...fit,
    })
    const repo = (id: string, fit: HubRepoView["fit"], billions: number): HubRepoView => ({
      id,
      downloads: 48_200,
      likes: 310,
      trending: 9,
      parameters: billions * 1e9,
      contextLength: 262_144,
      supportsImageInput: true,
      templateTakesTools: true,
      use: "general",
      fit,
    })
    const ornith = repo("unsloth/Ornith-9B-GGUF", "fits", 9)
    const discoverHuggingFace = vi.fn(async () => ({
      publishers: ["unsloth", "ggml-org"],
      recommended: [ornith],
      trending: [
        ornith,
        repo("unsloth/Saluki-40B-GGUF", "offload", 40),
        repo("unsloth/DeepSeek-V4.1-Flash-GGUF", "large", 748),
      ],
    }))
    const searchHuggingFace = vi.fn(async () => [ornith])
    let downloaded = false
    let update = false
    const getHuggingFaceModel = vi.fn(async (repo: string) => ({
      repo,
      displayName: "Ornith-9B",
      contextLength: 262_144,
      supportsImageInput: true,
      templateTakesTools: false,
      quants: [
        quant("Q4_K_M", { recommended: true, downloaded, update }),
        quant("Q8_0", { cpuOffload: true, contextLength: 32_768, memoryBytes: 14 * 1024 ** 3 }),
        quant("BF16", { fits: false, memoryBytes: 40 * 1024 ** 3 }),
      ],
    }))
    const addLocalModel = vi.fn(async () => ({ ok: true as const }))
    const cancelModelDownload = vi.fn(async () => {})
    let emit!: (event: DesktopEvent) => void
    await renderApp(
      fakeApi({
        discoverHuggingFace,
        searchHuggingFace,
        getHuggingFaceModel,
        addLocalModel,
        cancelModelDownload,
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )
    const downloading = (revision: number, status?: ModelPickerStatus) =>
      act(() =>
        emit({
          type: "status",
          revision,
          status: {
            ...SNAPSHOT,
            modelDownloads: status ? { "hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M": status } : {},
          },
        }),
      )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    fireEvent.click(screen.getByRole("tab", { name: "Discover" }))
    const page = within(screen.getByRole("tabpanel", { name: "Models" }))

    // With nothing searched: the recommendation as a tile, and trending. A fit goes unsaid; a
    // model that would spill to the CPU says so, and one too large recedes.
    expect(await page.findByText("Recommended for this computer")).toBeTruthy()
    const tile = document.querySelector(".settingsHub-tile")
    expect(tile?.textContent).toContain("Ornith-9B")
    expect(tile?.textContent).toContain("9B·256K·Vision")
    const trending = [...document.querySelectorAll(".settingsHub-repo")]
    expect(trending[0].textContent).toMatch(/unsloth·9B·256K·Vision·48K downloads$/)
    expect(trending[1].textContent).toMatch(/48K downloads·Runs partly on the CPU$/)
    expect(trending[2].textContent).toMatch(/48K downloads·Too large for this computer$/)
    expect(trending.map((row) => row.classList.contains("settingsHub-repo-large"))).toEqual([
      false,
      false,
      true,
    ])

    // A publisher's tab narrows the list; text searches within it.
    expect(page.getByRole("tab", { name: "Trending" }).getAttribute("aria-selected")).toBe("true")
    fireEvent.click(page.getByRole("tab", { name: "ggml-org" }))
    await waitFor(() => expect(searchHuggingFace).toHaveBeenCalledWith({ author: "ggml-org" }))
    expect(page.getByRole("tab", { name: "ggml-org" }).getAttribute("aria-selected")).toBe("true")
    fireEvent.change(page.getByRole("textbox", { name: "Search Hugging Face or paste a link" }), {
      target: { value: "ornith" },
    })
    await waitFor(() =>
      expect(searchHuggingFace).toHaveBeenCalledWith({ query: "ornith", author: "ggml-org" }),
    )
    const results = within(page.getByRole("tabpanel", { name: "ggml-org" }))
    fireEvent.click(await results.findByRole("button", { name: /Ornith-9B/ }))
    expect(getHuggingFaceModel).toHaveBeenCalledWith("unsloth/Ornith-9B-GGUF")
    expect(await page.findByText(/runs at 128K context in 9 GB/)).toBeTruthy()
    expect(page.getByText(/runs at 32K context in 14 GB, partly on the CPU/)).toBeTruthy()
    expect(page.getByText(/needs 40 GB, more than this computer has/)).toBeTruthy()
    expect(page.getByText("Best fit")).toBeTruthy()
    expect(page.getByText(/cannot use Otis' tools/)).toBeTruthy()

    const downloads = page.getAllByRole("button", { name: "Download" })
    // The full-precision packing does not fit, so it cannot be downloaded.
    expect(downloads.map((button) => button.hasAttribute("disabled"))).toEqual([false, false, true])
    fireEvent.click(downloads[0])
    await waitFor(() =>
      expect(addLocalModel).toHaveBeenCalledWith("hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M"),
    )

    // The row shows its progress, with a stop that cancels it.
    downloading(2, { kind: "progress", label: "Downloading 42%", percent: 42 })
    expect(page.getByText("Downloading 42%")).toBeTruthy()
    fireEvent.click(page.getByRole("button", { name: "Cancel downloading Q4_K_M" }))
    expect(cancelModelDownload).toHaveBeenCalledWith("hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M")

    // One that failed says why, and can be tried again.
    downloading(3, { kind: "error", label: "Hugging Face answered 503" })
    expect(page.getByText("Hugging Face answered 503")).toBeTruthy()
    expect(page.getAllByRole("button", { name: "Download" })).toHaveLength(3)

    // Once it finishes, the row says so.
    downloading(4, { kind: "progress", label: "Verifying 99%", percent: 99 })
    downloaded = true
    downloading(5)
    const done = await page.findByRole("button", { name: "Downloaded" })
    expect(done.hasAttribute("disabled")).toBe(true)

    // Files the repository has changed since can be downloaded again.
    update = true
    fireEvent.click(page.getByRole("button", { name: "Back" }))
    const again = within(await page.findByRole("tabpanel", { name: "ggml-org" }))
    fireEvent.click(await again.findByRole("button", { name: /Ornith-9B/ }))
    fireEvent.click(await page.findByRole("button", { name: "Update" }))
    await waitFor(() => expect(addLocalModel).toHaveBeenCalledTimes(2))
  })

  it("moves llama.cpp to a newer build from Inference", async () => {
    const setLlamaCppBuild = vi.fn(async () => ({ ok: true as const }))
    const getLlamaCpp = vi.fn(async () => ({
      build: "b13489",
      tested: "b13489",
      latest: "b13518",
      autoUpdate: false,
    }))
    await renderApp(fakeApi({ getLlamaCpp, setLlamaCppBuild }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    const panel = await screen.findByRole("tabpanel", { name: "Inference" })
    const page = within(panel)
    expect(await page.findByText("Update available")).toBeTruthy()
    expect(page.getByText("Tested with this version of Otis")).toBeTruthy()
    // Build tags are not something to read; only a hover reveals the running one.
    expect(panel.textContent).not.toMatch(/b13\d+/)
    expect(page.getByText("Update available").getAttribute("title")).toBe("b13489")
    fireEvent.click(page.getByRole("button", { name: "Update" }))
    await waitFor(() => expect(setLlamaCppBuild).toHaveBeenCalledWith("latest"))
  })

  it("offers the tested llama.cpp back once on a newer one", async () => {
    const setLlamaCppBuild = vi.fn(async () => ({ ok: true as const }))
    const getLlamaCpp = vi.fn(async () => ({
      build: "b13518",
      tested: "b13489",
      latest: "b13518",
      autoUpdate: true,
    }))
    await renderApp(fakeApi({ getLlamaCpp, setLlamaCppBuild }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    const page = within(await screen.findByRole("tabpanel", { name: "Inference" }))
    expect(await page.findByText("Up to date")).toBeTruthy()
    expect(page.getByText("Newer than the version Otis was tested with")).toBeTruthy()
    expect(page.queryByRole("button", { name: "Update" })).toBeNull()
    fireEvent.click(page.getByRole("button", { name: "Use tested version" }))
    await waitFor(() => expect(setLlamaCppBuild).toHaveBeenCalledWith("tested"))
  })

  it("marks, updates, and removes a model added from Hugging Face in Library", async () => {
    const added = {
      kind: "model" as const,
      provider: "local" as const,
      id: "hf.co/unsloth/Ornith-9B-GGUF:Q4_K_M",
      displayName: "Ornith-9B",
      contextLength: 65_536,
      supportsImageInput: true,
      available: true,
      recommended: false,
      availabilityLabel: "Est. 64K · Q4_K_M · 9 GB",
      quant: "Q4_K_M",
      memoryBytes: 9 * 1024 ** 3,
      hasDownloadedPacking: false,
      cpuOffload: false,
      downloaded: false,
      added: true,
      active: false,
    }
    const listModelCatalogs = vi
      .fn()
      .mockResolvedValueOnce({ local: [added] })
      .mockResolvedValue({ local: [] })
    const deleteLocalModel = vi.fn(async () => ({ ok: true as const }))
    const addLocalModel = vi.fn(async () => ({
      ok: false as const,
      reason: "The repository no longer publishes that quantization.",
    }))
    const checkLocalModelUpdates = vi.fn(async () => [added.id])
    await renderApp(
      fakeApi({ listModelCatalogs, deleteLocalModel, addLocalModel, checkLocalModelUpdates }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    const page = within(screen.getByRole("tabpanel", { name: "Models" }))
    fireEvent.click(await page.findByRole("tab", { name: "Local" }))
    expect(await page.findByText("Hugging Face")).toBeTruthy()

    // Hugging Face is asked whether its files changed; an update that cannot happen says why.
    fireEvent.click(await page.findByRole("button", { name: "Update Ornith-9B" }))
    await waitFor(() => expect(addLocalModel).toHaveBeenCalledWith(added.id))
    expect(await page.findByText(/no longer publishes that quantization/)).toBeTruthy()

    // Removing asks first; keeping it leaves the model, deleting it reloads the list without it.
    fireEvent.click(page.getByRole("button", { name: "Remove Ornith-9B" }))
    fireEvent.click(await page.findByRole("button", { name: "Keep" }))
    expect(deleteLocalModel).not.toHaveBeenCalled()
    fireEvent.click(page.getByRole("button", { name: "Remove Ornith-9B" }))
    fireEvent.click(await page.findByRole("button", { name: "Delete" }))
    await waitFor(() => expect(deleteLocalModel).toHaveBeenCalledWith(added.id))
    await waitFor(() => expect(page.queryByText("Ornith-9B")).toBeNull())
  })

  it("searches, groups, pages, and bulk-toggles a long hosted catalog", async () => {
    // 22 Anthropic and 3 OpenAI models: past one page of 20, so search and pages appear.
    const anthropic = Array.from({ length: 22 }, (_, index) => ({
      provider: "openrouter" as const,
      id: `anthropic/claude-${index}`,
      displayName: `Claude ${index}`,
      supportsImageInput: false,
      releasedAt: index,
    }))
    const openai = ["gpt-a", "gpt-b", "gpt-c"].map((name, index) => ({
      provider: "openrouter" as const,
      id: `openai/${name}`,
      displayName: name.toUpperCase(),
      supportsImageInput: false,
      releasedAt: index,
    }))
    const setModelsHidden = vi.fn(async (_provider: string, _ids: string[], _hidden: boolean) => {})
    const api = fakeApi({
      listModelCatalogs: vi.fn(async () => ({ local: [], openrouter: [...anthropic, ...openai] })),
      setModelsHidden,
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        hostedConfigured: {
          fireworks: false,
          together: false,
          baseten: false,
          primeintellect: false,
          river: false,
          openrouter: true,
        },
        hiddenModels: [],
      })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Models" }))
    await act(async () => {})
    const panel = within(screen.getByRole("tabpanel", { name: "Models" }))
    const list = within(await panel.findByRole("tabpanel", { name: "OpenRouter" }))

    // Newest first under the vendor's heading, named without it, twenty to a page.
    expect(list.getByText("Anthropic")).toBeTruthy()
    const names = () =>
      list
        .getAllByRole("switch")
        .map((toggle) => toggle.getAttribute("aria-label")?.replace(/^Show | in the.*$/g, ""))
    expect(names().slice(0, 2)).toEqual(["Claude 21", "Claude 20"])
    expect(list.getByText("Claude 21")).toBeTruthy()
    expect(names()).toHaveLength(20)
    expect(panel.getByText("1 of 2")).toBeTruthy()

    // The next page carries the rest, its OpenAI models under their own heading.
    fireEvent.click(panel.getByRole("button", { name: "Next page" }))
    expect(names()).toEqual(["Claude 1", "Claude 0", "GPT-C", "GPT-B", "GPT-A"])
    expect(list.getByText("OpenAI")).toBeTruthy()

    // Hide all acts on every match, across pages, in one call; a search narrows it.
    fireEvent.click(panel.getByRole("button", { name: "Hide all" }))
    const allIds = [...anthropic, ...openai].map((model) => model.id)
    expect(setModelsHidden).toHaveBeenLastCalledWith(
      "openrouter",
      expect.arrayContaining(allIds),
      true,
    )
    expect(setModelsHidden.mock.lastCall?.[1]).toHaveLength(allIds.length)
    fireEvent.change(panel.getByLabelText("Search models"), { target: { value: "gpt" } })
    expect(panel.queryByText("1 of 2")).toBeNull()
    expect(names()).toEqual(["GPT-C", "GPT-B", "GPT-A"])
    fireEvent.click(panel.getByRole("button", { name: "Hide all" }))
    expect(setModelsHidden).toHaveBeenLastCalledWith(
      "openrouter",
      ["openai/gpt-a", "openai/gpt-b", "openai/gpt-c"],
      true,
    )
    fireEvent.change(panel.getByLabelText("Search models"), { target: { value: "gemini" } })
    expect(list.getByText("No models match")).toBeTruthy()
  })

  it("shows locally recorded usage on its own Usage tab", async () => {
    const recentActivity: LocalUsageDay[] = [
      {
        date: "2026-09-18",
        tokens: 12_000,
        messages: { "GLM-5.3": 3 },
        tools: { file_read: 4, shell: 2, agent: 1 },
        skills: {},
      },
      {
        date: "2026-09-19",
        tokens: 44_000,
        messages: { "GLM-5.3": 2, "Qwen3.8 27B": 1 },
        tools: { file_edit: 3, web_search: 1 },
        skills: { docx: 1 },
      },
    ]
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          stats: {
            streak: 4,
            totalTokens: 1_482_300,
            sessionCount: 24,
            avgTokensPerSession: 61_763,
            avgSessionSeconds: 252,
            activeDays: 11,
            workspaces: 3,
            promptTokens: 1_119_400,
            completionTokens: 362_900,
            cachedPromptTokens: 700_000,
            cacheReportedPromptTokens: 819_400,
            todayTokens: 44_000,
            recentActivity,
            modelUsage: {
              "Qwen3.8 27B": {
                hosted: false,
                promptTokens: 300_000,
                completionTokens: 100_000,
                totalTokens: 400_000,
                cachedPromptTokens: 0,
                cacheReportedPromptTokens: 0,
              },
              "GLM-5.3": {
                hosted: true,
                promptTokens: 819_400,
                completionTokens: 262_900,
                totalTokens: 1_082_300,
                cachedPromptTokens: 700_000,
                cacheReportedPromptTokens: 819_400,
              },
            },
            achievements: {},
          },
        })),
      }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    expect(screen.queryByRole("region", { name: "Usage" })).toBeNull()
    fireEvent.click(screen.getByRole("tab", { name: "Usage" }))

    const usage = screen.getByRole("region", { name: "Usage" })
    // Four figures, each a label, a number and a note; today's is the one marked.
    const figures = [...usage.querySelectorAll(".statFigure")]
    expect(figures.map((e) => e.textContent)).toEqual([
      "All-time tokens1.5MRecorded locally across all providers",
      "Today44KSeptember 19, 2026",
      "Sessions2461.8K tokens per session · 4m active per session",
      "Current streak4Active days 11",
    ])
    expect(figures.map((e) => e.getAttribute("data-today"))).toEqual([null, "true", null, null])
    // The figure's unit is set apart so it can step back.
    expect(figures[0].querySelector(".statFigure-unit")?.textContent).toBe("M")
    // Each part of a key: its name and amount.
    const key = (within: Element) =>
      [...within.querySelectorAll(".settingsUsage-key > span")].map((e) => e.textContent)
    // GLM's 819.4K prompt tokens came with a cache count, so the hit rate is 700K of those; Qwen's
    // 300K have no cache data and are neither hit nor miss.
    expect(within(usage).getByText("85% cache hit")).toBeTruthy()
    const mix = within(usage).getByText("Token mix").closest(".settingsGroup") as HTMLElement
    expect(key(mix)).toEqual([
      "Uncached input119.4K",
      "Cached input700K",
      "Input without cache data300K",
      "Output362.9K",
    ])
    // Models list biggest first: where each ran, its share, its split (cached when reported).
    const models = [...usage.querySelectorAll(".settingsUsage-model")].map((model) => [
      model.querySelector(".settingsUsage-name")?.textContent,
      model.querySelector<HTMLElement>(".settingsUsage-where")?.title,
      model.querySelector(".settingsRow-meta")?.textContent,
      model.querySelector(".settingsUsage-total")?.textContent,
    ])
    expect(models).toEqual([
      ["GLM-5.3", "Hosted", "73% · 819.4K in · 700K cached · 262.9K out", "1.1M"],
      ["Qwen3.8 27B", "Local", "27% · 300K in · 100K out", "400K"],
    ])

    // The matrix opens on tokens: a tile is a round 10K so the busiest day, 44K, fits its rows, as
    // four whole tiles and a lighter one for the rest. Today is marked until another day is hovered.
    // The scale reads as a key: a tile, then what it counts.
    const chart = () => within(usage).getByRole("tabpanel")
    expect(chart().querySelector(".settingsUsage-sum")?.textContent).toBe("56K")
    expect(chart().querySelector(".settingsUsage-scale")?.textContent).toBe("10K")
    const days = [...chart().querySelectorAll(".settingsUsage-day")]
    const fills = (day: Element) =>
      [...day.querySelectorAll("i")].map((dot) => dot.getAttribute("data-fill") ?? "-").join(" ")
    expect(days.map(fills)).toEqual([
      "whole part - - - - - -",
      "whole whole whole whole part - - -",
    ])
    expect(days.map((day) => day.getAttribute("data-active"))).toEqual([null, "true"])
    fireEvent.pointerEnter(days[0])
    expect(days.map((day) => day.getAttribute("data-active"))).toEqual(["true", null])
    const tip = chart().querySelector(".settingsUsage-tip")
    expect(tip?.textContent).toBe("September 18, 2026Tokens12,000")
    fireEvent.pointerLeave(chart().querySelector(".settingsUsage-tiles") as Element)
    expect(chart().querySelector(".settingsUsage-tip")).toBeNull()

    // Messages, tools and skills over the days shown, each with a key of its parts.
    const pick = (name: string) => {
      fireEvent.click(within(usage).getByRole("tab", { name }))
      return [chart().querySelector(".settingsUsage-sum")?.textContent, key(chart())]
    }
    expect(pick("Messages")).toEqual(["6", ["GLM-5.35", "Qwen3.8 27B1"]])
    // Delegation has no group of its own and counts as other.
    expect(pick("Tool activity")).toEqual([
      "11",
      ["Reading files4", "Editing files3", "Commands2", "Web1", "Other1"],
    ])
    // One series needs no key.
    expect(pick("Skills used")).toEqual(["1", []])
    expect(within(usage).getByText("Last 30 days")).toBeTruthy()
    fireEvent.click(within(usage).getByRole("tab", { name: "7d" }))
    expect(within(usage).getByText("Last 7 days")).toBeTruthy()

    // Settings mounts on first open and hides afterwards instead of unmounting; reopening lands
    // on the requested tab again.
    fireEvent.keyDown(window, { key: "Escape" })
    await act(async () => {})
    expect(screen.queryByRole("region", { name: "Usage" })).toBeNull()
    expect(document.querySelector<HTMLElement>(".settingsLayer")?.hidden).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    expect(document.querySelector<HTMLElement>(".settingsLayer")?.hidden).toBe(false)
    expect(screen.queryByRole("region", { name: "Usage" })).toBeNull()
  })

  it("marks each model in usage by the vendor its id names, as the picker does", async () => {
    const usage = (promptTokens: number, model?: string) => ({
      hosted: true,
      ...(model ? { model } : {}),
      promptTokens,
      completionTokens: 0,
      totalTokens: promptTokens,
      cachedPromptTokens: 0,
      cacheReportedPromptTokens: 0,
    })
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          stats: {
            streak: 1,
            totalTokens: 600,
            sessionCount: 3,
            avgTokensPerSession: 200,
            avgSessionSeconds: 60,
            activeDays: 1,
            workspaces: 1,
            promptTokens: 600,
            completionTokens: 0,
            cachedPromptTokens: 0,
            cacheReportedPromptTokens: 0,
            todayTokens: 600,
            recentActivity: [
              { date: "2026-09-19", tokens: 600, messages: {}, tools: {}, skills: {} },
            ],
            modelUsage: {
              // No family names Ergo; only the id's organization says it is Amazon's.
              "Amazon Ergo": usage(300, "amazon/ergo-1.0"),
              "RadixArk: DaisyRose 27B": usage(200, "radixark/daisyrose-27b"),
              "Mystery 7B": usage(100),
            },
            achievements: {},
          },
        })),
      }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Usage" }))

    const rows = [...document.querySelectorAll(".settingsUsage-model")]
    expect(rows.map((row) => row.querySelector(".settingsUsage-name")?.textContent)).toEqual([
      "Amazon Ergo",
      "RadixArk: DaisyRose 27B",
      "Mystery 7B",
    ])
    const marks = rows.map((row) => row.querySelector(".vendorMark"))
    expect(marks[0]?.classList.contains("vendorMark-letter")).toBe(false)
    expect(marks[1]?.tagName).toBe("IMG")
    expect(marks[2]?.classList.contains("vendorMark-letter")).toBe(true)
  })

  it("shows achievements with fresh marks and dots, and announces later unlocks", async () => {
    let emit!: (event: DesktopEvent) => void
    const fresh: AchievementId[] = ["night-owl"]
    const stats = {
      streak: 1,
      totalTokens: 10,
      sessionCount: 1,
      avgTokensPerSession: 10,
      avgSessionSeconds: 5,
      activeDays: 1,
      workspaces: 4,
      promptTokens: 6,
      completionTokens: 4,
      cachedPromptTokens: 0,
      cacheReportedPromptTokens: 0,
      todayTokens: 10,
      recentActivity: [],
      modelUsage: {},
      achievements: {
        "first-session": { at: "2026-09-01T10:00:00.000Z", count: 1 },
        "night-owl": { at: "2026-09-02T01:00:00.000Z", count: 2 },
      },
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, stats, freshAchievements: fresh })),
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    const gear = screen.getByRole("button", { name: "Settings" })
    expect(gear.className).toContain("iconBtn-dot")
    fireEvent.click(gear)
    await act(async () => {})
    expect(
      screen.getByRole("tab", { name: "Achievements" }).querySelector(".settingsSidebar-dot"),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "Achievements" }))
    // Earned secrets show themselves; the other secret stays hidden. Fresh ones are marked new.
    expect(screen.getByText("Night owl")).toBeTruthy()
    expect(screen.getByText("×2")).toBeTruthy()
    expect(screen.getAllByText("Hidden")).toHaveLength(1)
    expect(document.querySelectorAll('.achievement[data-new="true"]')).toHaveLength(1)
    // Headline figures over the medal columns: medals, times and secrets earned, the streak.
    expect(
      [...document.querySelectorAll(".achievementsPage .statFigure")].map((f) => f.textContent),
    ).toEqual([
      "Earned2/12Latest: Night owl",
      "Times earned3Repeats included",
      "Secrets found1/2Hidden until earned",
      "Current streak1Active days 1",
    ])
    // A counted medal still locked shows the way there as tiles, the steps taken filled.
    const goals = [...document.querySelectorAll(".achievement")].flatMap((medal) => {
      const dots = [...medal.querySelectorAll(".achievement-goal > i")]
      if (!dots.length) return []
      return [
        [
          medal.querySelector(".achievement-title")?.textContent,
          dots.length,
          dots.filter((dot) => dot.hasAttribute("data-fill")).length,
          medal.querySelector(".achievement-date")?.textContent,
        ],
      ]
    })
    expect(goals).toEqual([
      ["On a roll", 7, 1, "1 of 7"],
      ["Well traveled", 10, 4, "4 of 10"],
      ["Regular", 30, 1, "1 of 30"],
    ])
    expect(screen.getAllByText("Locked")).toHaveLength(7)
    expect(api.markAchievementsSeen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(api.markAchievementsSeen).toHaveBeenCalledOnce()
    // Closing Settings from the tab counts as having looked too, although the page stays mounted.
    fireEvent.click(screen.getByRole("tab", { name: "Achievements" }))
    fireEvent.keyDown(window, { key: "Escape" })
    await act(async () => {})
    expect(api.markAchievementsSeen).toHaveBeenCalledTimes(2)

    // What the first snapshot listed is history; an id appearing later earns a banner.
    expect(document.querySelector(".unlockCard")).toBeNull()
    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...SNAPSHOT, stats, freshAchievements: [...fresh, "subagent"] },
      }),
    )
    expect(document.querySelector(".unlockCard-title")?.textContent).toBe("Delegator")
    expect(document.querySelector(".unlockCard-eyebrow")?.textContent).toBe("Achievement unlocked")
  })

  it("shows the workspace shell as a rail tab while one runs", async () => {
    let emit!: (event: DesktopEvent) => void
    // A conversation is on screen: the home screen keeps the header's terminal button away.
    const conversation: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "hi" }],
    }
    const api = fakeDesktopApi(conversation, {
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    expect(document.querySelector(".workspaceRail")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Terminal (⌃`)" }))
    expect(api.openTerminal).toHaveBeenCalledOnce()
    act(() => emit({ type: "status", revision: 2, status: { ...conversation, terminal: true } }))
    expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("true")
    expect(document.querySelector(".workspaceRail-view-terminal .terminal")).toBeTruthy()
    // The tab is the way in now; the header button waits for the shell to go.
    expect(screen.queryByRole("button", { name: "Terminal (⌃`)" })).toBeNull()
    // Ghostty bakes its palette in at creation, so a theme change gets a fresh view.
    const before = document.querySelector(".workspaceRail-view-terminal .terminal")
    act(() =>
      emit({
        type: "status",
        revision: 3,
        status: { ...SNAPSHOT, terminal: true, theme: "pearl" },
      }),
    )
    expect(document.querySelector(".workspaceRail-view-terminal .terminal")).not.toBe(before)
    fireEvent.click(screen.getByRole("button", { name: "Close terminal" }))
    expect(api.closeTerminal).toHaveBeenCalledOnce()
    act(() => emit({ type: "status", revision: 4, status: { ...conversation, terminal: false } }))
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull()
    expect(document.querySelector(".workspaceRail")).toBeNull()
    expect(screen.getByRole("button", { name: "Terminal (⌃`)" })).toBeTruthy()
  })

  it("never announces the history that arrives with the first stats", async () => {
    let emit!: (event: DesktopEvent) => void
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, stats: undefined, freshAchievements: [] })),
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    const stats = {
      streak: 0,
      totalTokens: 0,
      sessionCount: 0,
      avgTokensPerSession: 0,
      avgSessionSeconds: 0,
      activeDays: 0,
      workspaces: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedPromptTokens: 0,
      cacheReportedPromptTokens: 0,
      todayTokens: 0,
      recentActivity: [],
      modelUsage: {},
      achievements: {},
    }
    // The stats scan lands after the snapshot, carrying everything unseen from earlier launches.
    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...SNAPSHOT, stats, freshAchievements: ["first-session", "subagent"] },
      }),
    )
    expect(document.querySelector(".unlockCard")).toBeNull()
    vi.useFakeTimers()
    act(() =>
      emit({
        type: "status",
        revision: 3,
        status: { ...SNAPSHOT, stats, freshAchievements: ["first-session", "subagent", "skill"] },
      }),
    )
    expect(document.querySelectorAll(".unlockCard")).toHaveLength(1)
    expect(document.querySelector(".unlockCard-title")?.textContent).toBe("Extended")

    // Two at once queue in earned order: the front card takes its time, then the next steps up.
    act(() =>
      emit({
        type: "status",
        revision: 4,
        status: {
          ...SNAPSHOT,
          stats,
          freshAchievements: ["first-session", "subagent", "skill", "document", "deep-work"],
        },
      }),
    )
    const titles = () =>
      [...document.querySelectorAll(".unlockCard-title")].map((node) => node.textContent)
    expect(titles()).toEqual(["Extended", "Author", "Deep work"])
    act(() => vi.advanceTimersByTime(4000))
    expect(titles()).toEqual(["Author", "Deep work"])
    act(() => vi.advanceTimersByTime(4000))
    expect(titles()).toEqual(["Deep work"])
    act(() => vi.advanceTimersByTime(4000))
    expect(titles()).toEqual([])
  })

  it("lists remembered facts on the Extensions tab and adds or forgets them", async () => {
    const entries = [
      {
        scope: "workspace" as const,
        topic: "deploy",
        date: "2026-09-12",
        text: "Deploys go through CI.",
      },
      { scope: "global" as const, topic: "general", text: "Prefer bun over npm." },
    ]
    const api = fakeApi({
      listMemory: vi.fn(async () => entries),
      rememberFact: vi.fn(async () => ({ ok: true as const })),
      forgetFact: vi.fn(async () => ({ ok: false as const, reason: "Nothing matches." })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "Extensions" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "Memory" }))
    await act(async () => {})
    const memory = screen.getByRole("heading", { name: "Memory" }).parentElement as HTMLElement
    expect(within(memory).getByText("Deploys go through CI.")).toBeTruthy()
    expect(within(memory).getByText("This workspace · deploy · Sep 12")).toBeTruthy()
    expect(within(memory).getByText("Everywhere · general")).toBeTruthy()

    const input = within(memory).getByLabelText("Remember for this workspace") as HTMLInputElement
    fireEvent.change(input, { target: { value: "Tests run with bun test." } })
    fireEvent.keyDown(input, { key: "Enter" })
    await act(async () => {})
    expect(api.rememberFact).toHaveBeenCalledWith("workspace", "Tests run with bun test.")
    expect(input.value).toBe("")

    fireEvent.click(within(memory).getAllByRole("button", { name: "Forget" })[1])
    await act(async () => {})
    expect(api.forgetFact).toHaveBeenCalledWith("global", "Prefer bun over npm.")
    expect(within(memory).getByText("Nothing matches.")).toBeTruthy()
  })

  it("pages a long memory list ten facts at a time", async () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      scope: "workspace" as const,
      topic: "general",
      text: `Fact number ${index + 1}.`,
    }))
    const api = fakeApi({ listMemory: vi.fn(async () => entries) })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "Extensions" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "Memory" }))
    await act(async () => {})
    const memory = screen.getByRole("heading", { name: "Memory" }).parentElement as HTMLElement
    expect(within(memory).getAllByRole("button", { name: "Forget" })).toHaveLength(10)
    expect(within(memory).getByText("10 of 12 facts")).toBeTruthy()
    fireEvent.click(within(memory).getByRole("button", { name: "Show more" }))
    expect(within(memory).getAllByRole("button", { name: "Forget" })).toHaveLength(12)
    expect(within(memory).queryByText("Show more")).toBeNull()
  })

  it("keeps the composer's unsent draft when settings is opened and closed", async () => {
    await renderApp(fakeApi())

    const textarea = screen.getByLabelText("Prompt") as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "refactor the view store" } })
    expect(textarea.value).toBe("refactor the view store")

    // Open Settings from the header gear: the page takes over the window…
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {}) // flush SettingsPage's mount effects
    expect(screen.getByRole("heading", { name: "Inference", level: 1 })).toBeTruthy()

    // The hidden workspace retains the very same textarea node.
    expect(textarea.isConnected).toBe(true)
    const workspace = textarea.closest(".workspaceView") as HTMLElement
    expect(workspace.classList.contains("workspaceView-hidden")).toBe(true)
    expect(workspace.inert).toBe(true)
    expect(textarea.value).toBe("refactor the view store")
    const settings = screen
      .getByRole("tab", { name: "Inference" })
      .closest(".settingsLayer") as HTMLElement
    // Closing unmounts Settings immediately and restores the same conversation node.
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    const restored = screen.getByLabelText("Prompt") as HTMLTextAreaElement
    expect(restored).toBe(textarea)
    expect(restored.value).toBe("refactor the view store")
    expect(workspace.classList.contains("workspaceView-hidden")).toBe(false)
    expect(workspace.inert).toBe(false)
    // Settings stays mounted but hidden; Chromium keeps a removed, once-animated subtree alive.
    expect(settings.isConnected).toBe(true)
    expect(settings.hidden).toBe(true)

    // Its capture listener must be gone, so Escape reaches the conversation again.
    const onEscape = vi.fn()
    restored.addEventListener("keydown", onEscape)
    fireEvent.keyDown(restored, { key: "Escape" })
    expect(onEscape).toHaveBeenCalledOnce()
  })

  it("attaches an image from the upload control and sends an image-only message", async () => {
    const createObjectURL = vi.fn(() => "blob:screen")
    const revokeObjectURL = vi.fn()
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL })
    const sendPrompt = vi.fn<DesktopApi["sendPrompt"]>(async () => ({
      accepted: true,
      delivery: "started",
    }))
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          model: { id: "vision-model", provider: "fireworks" as const, supportsImageInput: true },
        })),
        sendPrompt,
      }),
    )

    const file = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "screen.png",
      {
        type: "image/png",
      },
    )
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error("expected image input")
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByRole("button", { name: "Remove screen.png" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    await act(async () => {})

    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith("", [
      expect.objectContaining({ name: "screen.png", mimeType: "image/png" }),
    ])
    expect(screen.queryByRole("button", { name: "Remove screen.png" })).toBeNull()
    expect(createObjectURL).toHaveBeenCalledWith(file)
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:screen")
  })

  it("accepts text documents on a text-only model", async () => {
    const sendPrompt = vi.fn<DesktopApi["sendPrompt"]>(async () => ({
      accepted: true,
      delivery: "started",
    }))
    await renderApp(fakeApi({ sendPrompt }))

    const upload = screen.getByRole("button", { name: "Add files" }) as HTMLButtonElement
    expect(upload.disabled).toBe(false)
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error("expected file input")
    const file = new File(["Document text"], "notes.txt", { type: "text/plain" })
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByRole("button", { name: "Remove notes.txt" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    await act(async () => {})
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith("", [
      expect.objectContaining({ name: "notes.txt", mimeType: "text/plain" }),
    ])
  })

  it("accepts dropped images and keeps them when submission is rejected", async () => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: () => "blob:dropped",
      revokeObjectURL: vi.fn(),
    })
    const sendPrompt = vi.fn<DesktopApi["sendPrompt"]>(async () => ({
      accepted: false,
      reason: "Session is locked.",
    }))
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          model: { id: "vision-model", provider: "fireworks" as const, supportsImageInput: true },
        })),
        sendPrompt,
      }),
    )
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "photo.jpg", { type: "image/jpeg" })
    const box = document.querySelector(".composer-box")
    if (!box) throw new Error("expected composer")

    fireEvent.drop(box, { dataTransfer: { files: [file], types: ["Files"], dropEffect: "none" } })
    expect(await screen.findByRole("button", { name: "Remove photo.jpg" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByText("Session is locked. Your message was kept.")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Remove photo.jpg" })).toBeTruthy()
  })

  it("clears only the submitted text on acceptance, keeping edits typed while the send was in flight", async () => {
    let resolveSend: (result: { accepted: true; delivery: "started" }) => void = () => {}
    const sendPrompt = vi.fn<DesktopApi["sendPrompt"]>(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve
        }),
    )
    await renderApp(fakeApi({ sendPrompt }))
    const textarea = screen.getByLabelText("Prompt") as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: "hello" } })
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith("hello", [])
    fireEvent.change(textarea, { target: { value: "hello, and one more thing" } })
    await act(async () => resolveSend({ accepted: true, delivery: "started" }))
    expect(textarea.value).toBe("hello, and one more thing")

    fireEvent.change(textarea, { target: { value: "second" } })
    fireEvent.keyDown(textarea, { key: "Enter" })
    await act(async () => resolveSend({ accepted: true, delivery: "started" }))
    expect(textarea.value).toBe("")
  })

  it("changes the interactive permission mode from Settings", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, permissionMode: "ask" as const })),
      setPermissionMode: vi.fn(async () => {}),
    })
    await renderApp(api)

    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.getByText("Security")).toBeTruthy()
    const select = screen.getByRole("combobox", { name: "Permission mode" }) as HTMLSelectElement
    expect(select.value).toBe("ask")
    expect(Array.from(select.options, (option) => option.text)).toEqual(["Ask", "Auto"])

    fireEvent.change(select, { target: { value: "auto" } })
    expect(api.setPermissionMode).toHaveBeenCalledExactlyOnceWith("auto")
  })

  it("offers the supported interface languages and persists an explicit choice", async () => {
    const api = fakeApi({ setLanguage: vi.fn(async () => {}) })
    await renderApp(api)

    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }))
    const select = screen.getByRole("combobox", { name: "Language" }) as HTMLSelectElement
    expect(select.value).toBe("system")
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      "system",
      "en",
      "zh-CN",
      "ja",
      "ko",
      "es",
      "fr",
      "de",
      "pl",
      "uk",
      "pt-BR",
    ])

    fireEvent.change(select, { target: { value: "fr" } })
    expect(api.setLanguage).toHaveBeenCalledExactlyOnceWith("fr")
  })

  it("shows text and vision capability icons in the model catalog", async () => {
    const models: ModelPickerItem[] = [
      {
        kind: "model",
        provider: "fireworks",
        id: "text-model",
        displayName: "Text model",
        supportsImageInput: false,
        available: true,
        active: true,
      },
      {
        kind: "model",
        provider: "fireworks",
        id: "vision-model",
        displayName: "Vision model",
        supportsImageInput: true,
        available: true,
        active: false,
      },
    ]
    let resolveModels!: (models: ModelPickerItem[]) => void
    const catalog = new Promise<ModelPickerItem[]>((resolve) => {
      resolveModels = resolve
    })
    await renderApp(fakeApi({ listModels: vi.fn(() => catalog) }))

    fireEvent.click(screen.getByRole("button", { name: /gpt-oss 20B/i }))
    const dialog = await screen.findByRole("dialog", { name: "Select a model" })
    expect(within(dialog).queryByText("Text")).toBeNull()
    expect(within(dialog).queryByText("Vision")).toBeNull()

    await act(async () => resolveModels(models))
    const text = await within(dialog).findByText("Text")
    const vision = await within(dialog).findByText("Vision")
    expect(text.querySelector("svg")).toBeTruthy()
    expect(vision.querySelector("svg")).toBeTruthy()
  })

  it("deletes a downloaded local model from the model catalog with confirmation", async () => {
    const cached: ModelPickerItem = {
      kind: "model",
      provider: "local",
      id: "Qwen/Qwen3.8-27B",
      displayName: "Qwen3.8 27B",
      contextLength: 32_768,
      supportsImageInput: false,
      available: true,
      availabilityLabel: "32K · Q4_K_M · 18 GB",
      recommended: false,
      hasDownloadedPacking: true,
      cpuOffload: false,
      downloaded: true,
      added: false,
      active: false,
    }
    const uncached: ModelPickerItem = {
      kind: "model",
      provider: "local",
      id: "openai/gpt-oss-120b",
      displayName: "gpt-oss 120B",
      contextLength: 65_536,
      supportsImageInput: false,
      available: true,
      availabilityLabel: "Est. 64K · MXFP4 · 63 GB",
      recommended: false,
      hasDownloadedPacking: false,
      cpuOffload: false,
      downloaded: false,
      added: false,
      active: false,
    }
    const overBudget: ModelPickerItem = {
      // Cached on a bigger machine: too large to run here, but the weights can still be deleted.
      kind: "model",
      provider: "local",
      id: "zai-org/GLM-5.3",
      displayName: "GLM-5.3",
      contextLength: 65_536,
      supportsImageInput: false,
      available: false,
      availabilityLabel: "Needs 390 GB",
      recommended: false,
      hasDownloadedPacking: true,
      cpuOffload: false,
      downloaded: true,
      added: false,
      active: false,
    }
    let catalog: ModelPickerItem[] = [cached, uncached, overBudget]
    // Deletion stays pending until the test resolves it, like a real multi-GB removal.
    let resolveDelete: ((result: { ok: true }) => void) | undefined
    const deleteLocalModel = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveDelete = resolve
        }),
    )
    const api = fakeApi({
      listModels: vi.fn(async () => catalog),
      deleteLocalModel,
    })
    await renderApp(api)

    // Open the catalog from the composer's model chip; it loaded once already, at mount.
    fireEvent.click(screen.getByRole("button", { name: "gpt-oss 20B" }))
    await act(async () => {})
    const loads = vi.mocked(api.listModels).mock.calls.length
    expect(screen.getByRole("dialog", { name: "Select a model" })).toBeTruthy()
    expect(screen.queryByRole("heading", { name: "Select a model" })).toBeNull()

    // Downloaded managed-local rows carry the delete affordance — including the over-budget cache,
    // which cannot run on this machine but can still be freed.
    expect(screen.getByRole("button", { name: "Delete Qwen3.8 27B" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Delete GLM-5.3" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Delete gpt-oss 120B" })).toBeNull()
    // The over-budget row is listed with selection disabled.
    const overBudgetSelect = screen
      .getByText(/Needs 390 GB/)
      .closest(".modelPicker-row")
      ?.querySelector(".modelPicker-select")
    expect((overBudgetSelect as HTMLButtonElement).disabled).toBe(true)

    // Requesting deletion replaces the row with a confirmation.
    fireEvent.click(screen.getByRole("button", { name: "Delete Qwen3.8 27B" }))
    expect(screen.getByText("Delete Qwen3.8 27B?")).toBeTruthy()

    // The first Escape cancels the confirmation, not the catalog.
    fireEvent.keyDown(window, { key: "Escape" })
    expect(screen.queryByText("Delete Qwen3.8 27B?")).toBeNull()
    expect(screen.getByRole("dialog", { name: "Select a model" })).toBeTruthy()

    // Keep backs out without touching the disk.
    fireEvent.click(screen.getByRole("button", { name: "Delete Qwen3.8 27B" }))
    fireEvent.click(screen.getByRole("button", { name: "Keep" }))
    expect(deleteLocalModel).not.toHaveBeenCalled()

    // Confirming hands the removal to the main process; until it settles, the row shows progress
    // and every conflicting control is disabled.
    fireEvent.click(screen.getByRole("button", { name: "Delete Qwen3.8 27B" }))
    fireEvent.click(screen.getByRole("button", { name: "Delete" }))
    await act(async () => {})
    expect(deleteLocalModel).toHaveBeenCalledWith("Qwen/Qwen3.8-27B")
    expect(screen.getByText("Deleting Qwen3.8 27B…")).toBeTruthy()
    expect(
      (screen.getByRole("button", { name: "Delete GLM-5.3" }) as HTMLButtonElement).disabled,
    ).toBe(true)
    const uncachedSelect = screen
      .getByText(/Est\. 64K · MXFP4 · 63 GB/)
      .closest(".modelPicker-row")
      ?.querySelector(".modelPicker-select")
    expect((uncachedSelect as HTMLButtonElement).disabled).toBe(true)
    expect(api.listModels).toHaveBeenCalledTimes(loads) // no refetch while the deletion is pending

    // The removal settles: the catalog refetches and the disabled controls come back.
    catalog = catalog.map((item) =>
      "downloaded" in item && item.id === cached.id
        ? { ...item, downloaded: false, hasDownloadedPacking: false }
        : item,
    )
    await act(async () => {
      resolveDelete?.({ ok: true })
    })
    await act(async () => {})
    expect(api.listModels).toHaveBeenCalledTimes(loads + 1)
    expect(screen.queryByText("Deleting Qwen3.8 27B…")).toBeNull()
    // The row is back to its downloadable state: no delete affordance, name still listed, selection
    // live.
    expect(screen.queryByRole("button", { name: "Delete Qwen3.8 27B" })).toBeNull()
    expect(screen.getByText("Qwen3.8 27B")).toBeTruthy()
    expect((uncachedSelect as HTMLButtonElement).disabled).toBe(false)

    // Like the ⌘K palette there is no title bar; the backdrop dismisses the catalog.
    fireEvent.change(within(screen.getByRole("dialog")).getByRole("textbox"), {
      target: { value: "qwen" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Close model picker" }))
    await act(async () => {})
    expect(screen.queryByRole("dialog", { name: "Select a model" })).toBeNull()
    expect(document.querySelector<HTMLElement>(".modelPicker")?.hidden).toBe(true)
    // Reopening clears the search and reloads the catalog into the rows kept from last time.
    fireEvent.click(document.querySelector(".composer-model") as HTMLElement)
    await act(async () => {})
    expect(screen.getByRole("dialog", { name: "Select a model" })).toBeTruthy()
    expect(
      (within(screen.getByRole("dialog")).getByRole("textbox") as HTMLInputElement).value,
    ).toBe("")
    expect(api.listModels).toHaveBeenCalledTimes(loads + 2)
  })

  it("shows the Debug mode toggle only outside production builds", async () => {
    await renderApp(fakeApi())
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.getByRole("switch", { name: "Toggle debug mode" })).toBeTruthy()

    cleanup()
    vi.stubEnv("PROD", true)
    try {
      await renderApp(fakeApi())
      fireEvent.click(screen.getByRole("button", { name: "Settings" }))
      await act(async () => {})
      fireEvent.click(screen.getByRole("tab", { name: "General" }))
      expect(screen.queryByRole("switch", { name: "Toggle debug mode" })).toBeNull()
      // Only the debug row is gated; the rest of the Behavior section stays.
      expect(
        screen.getByRole("switch", { name: "Show or hide model thinking traces" }),
      ).toBeTruthy()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("fills a header ring while an update downloads, then restarts into it", async () => {
    await renderApp(fakeApi())
    expect(document.querySelector(".updateButton")).toBeNull()
    cleanup()

    let emit!: (event: DesktopEvent) => void
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        update: { status: "downloading" as const, version: "9.9.9" },
      })),
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    // Before any progress, the ring spins and no figure is guessed.
    expect(
      screen.getByRole("button", { name: "Downloading Otis 9.9.9 in the background…" }),
    ).toBeTruthy()
    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...SNAPSHOT, update: { status: "downloading", version: "9.9.9", percent: 42 } },
      }),
    )
    const downloading = screen.getByRole("button", {
      name: "Downloading Otis 9.9.9 in the background… 42%",
    })
    // While it downloads, the button opens the update's row in Settings.
    fireEvent.click(downloading)
    await act(async () => {})
    expect(screen.getByRole("tab", { name: "General", selected: true })).toBeTruthy()
    expect(api.installUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    act(() =>
      emit({
        type: "status",
        revision: 3,
        status: { ...SNAPSHOT, update: { status: "ready", version: "9.9.9" } },
      }),
    )
    fireEvent.click(
      screen.getByRole("button", { name: "Otis 9.9.9 is ready to install. Restart and install" }),
    )
    expect(api.installUpdate).toHaveBeenCalledOnce()
    const restarting = screen.getByRole("button", { name: "Restarting into the update…" })
    expect((restarting as HTMLButtonElement).disabled).toBe(true)
  })

  it("sends feedback from Settings, naming the address after a click", async () => {
    const sendFeedback = vi
      .fn()
      .mockResolvedValueOnce({ opened: true, address: "dev@example.com" })
      .mockResolvedValueOnce({ opened: false, address: "dev@example.com" })
    const api = fakeApi({ sendFeedback })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.getByText(/Opens an email draft with your Otis version/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }))
    await act(async () => {})
    expect(screen.getByText(/Draft opened in your email app.*dev@example\.com/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }))
    await act(async () => {})
    expect(screen.getByText("No email app opened. Write to dev@example.com.")).toBeTruthy()
    expect(sendFeedback).toHaveBeenCalledTimes(2)
  })

  it("checks for updates only from Settings and keeps download progress when Settings reopens", async () => {
    let emit!: (event: DesktopEvent) => void
    let finish!: () => void
    const api = fakeApi({
      checkForUpdates: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      ),
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.getByText("0.0.0-test")).toBeTruthy()
    expect(api.checkForUpdates).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }))
    expect(api.checkForUpdates).toHaveBeenCalledOnce()
    expect((screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...SNAPSHOT, update: { status: "downloading", version: "9.9.9" } },
      }),
    )
    expect(screen.queryByRole("status")).toBeNull()
    expect(screen.getByRole("button", { name: "Downloading…" }).title).toContain(
      "Downloading Otis 9.9.9",
    )
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(
      (screen.getByRole("button", { name: "Downloading…" }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await act(async () => {
      emit({
        type: "status",
        revision: 3,
        status: { ...SNAPSHOT, update: { status: "ready", version: "9.9.9" } },
      })
      finish()
    })
    expect(screen.queryByRole("status")).toBeNull()
    const install = screen.getByRole("button", { name: "Restart and install" }) as HTMLButtonElement
    expect(install.disabled).toBe(false)
    expect(install.title).toContain("9.9.9")
    expect(api.installUpdate).not.toHaveBeenCalled()
    fireEvent.click(install)
    expect(api.installUpdate).toHaveBeenCalledOnce()
    expect(
      (screen.getByRole("button", { name: "Restarting…" }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    expect(
      (screen.getByRole("button", { name: "Restarting into the update…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(screen.getByPlaceholderText("Restarting into the update…")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    fireEvent.click(screen.getByRole("button", { name: "Restarting…" }))
    expect(api.installUpdate).toHaveBeenCalledOnce()
  })

  it.each<{ update: DesktopUpdateState; message: string; disabled: boolean }>([
    {
      update: { status: "error", message: "The update couldn’t be downloaded. Please try again." },
      message: "The update couldn’t be downloaded. Please try again.",
      disabled: false,
    },
    {
      update: { status: "unavailable" },
      message: "Update checks aren’t available in this build of Otis.",
      disabled: true,
    },
  ])("shows $update.status update feedback in Settings", async ({ update, message, disabled }) => {
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, update })) }))
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.getByRole("status").textContent).toBe(message)
    expect(
      (screen.getByRole("button", { name: "Check for updates" }) as HTMLButtonElement).disabled,
    ).toBe(disabled)
    expect(document.querySelector(".updateButton")).toBeNull()
  })

  it("shows a failed bridge request and lets the user retry to an up-to-date result", async () => {
    let emit!: (event: DesktopEvent) => void
    const check = vi
      .fn<DesktopApi["checkForUpdates"]>()
      .mockRejectedValueOnce(new Error("bridge unavailable"))
    const api = fakeApi({
      checkForUpdates: check,
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Check for updates" })),
    )
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn’t check for updates. Please try again.",
    )
    check.mockImplementationOnce(async () => {
      emit({ type: "status", revision: 2, status: { ...SNAPSHOT, update: { status: "current" } } })
    })
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Check for updates" })),
    )
    expect(check).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("status").textContent).toBe("You’re up to date.")
  })

  it("stays quiet about being current until the user checks for updates", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, update: { status: "current" as const } })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("lists every session in the palette — no recents cap", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      sessionItem({
        id: `session-${i}`,
        title: `Session number ${i}`,
        detail: "just now",
        active: i === 0,
      }),
    )
    const api = fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: many })) })
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))
    expect(palette.getByText("Session number 11")).toBeTruthy()
  })

  it("opens the ⌘K palette, searches sessions, and opens the picked session", async () => {
    const hit = sessionItem({
      id: "session-2",
      title: "Refactor the view store",
      detail: "2h ago",
      snippet: "…keep selectors stable…",
    })
    const api = fakeApi({ searchSessions: vi.fn(async () => [hit]) })
    await renderApp(api)

    // ⌘K opens the palette with recents and actions.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const input = screen.getByLabelText("Search sessions and actions")
    const palette = within(screen.getByRole("dialog"))
    expect(palette.getByText("Recent sessions")).toBeTruthy()
    expect(palette.getByText("Fresh start")).toBeTruthy()

    vi.useFakeTimers()
    fireEvent.change(input, { target: { value: "zephyr" } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await act(async () => {}) // flush the debounced search promise
    vi.useRealTimers()

    expect(api.searchSessions).toHaveBeenCalledWith("zephyr")
    fireEvent.click(screen.getByText("Refactor the view store"))
    await act(async () => {})

    expect(api.selectSession).toHaveBeenCalledWith("session-2", "ws-0123456789ab")
    expect(screen.queryByRole("dialog")).toBeNull()
    // The hidden palette comes back empty and refreshes history again.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    expect((screen.getByLabelText("Search sessions and actions") as HTMLInputElement).value).toBe(
      "",
    )
    expect(api.refreshSessions).toHaveBeenCalledTimes(2)
  })

  it("shows the header's Fresh start button only once a conversation exists", async () => {
    await renderApp(fakeApi())
    // Home screen: an empty session is already a fresh start, so the button is redundant.
    expect(screen.queryByRole("button", { name: "Fresh start" })).toBeNull()
    cleanup()

    const withConversation: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "hello" }],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withConversation) }))
    expect(screen.getByRole("button", { name: "Fresh start" })).toBeTruthy()
  })

  it.each([
    "button",
    "shortcut",
    "palette",
  ])("starts a fresh session immediately from the %s", async (trigger) => {
    let emit: ((event: DesktopEvent) => void) | undefined
    const withConversation: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "hello" }],
    }
    const { entries: _entries, revision: _revision, ...status } = withConversation
    const startNewSession = vi.fn<DesktopApi["startNewSession"]>(async () => {
      emit?.({
        type: "status",
        revision: 2,
        status: { ...status, session: null, diffs: { added: 0, removed: 0 }, subagents: [] },
        ops: [{ op: "reset", entries: [] }],
      })
      return { ok: true }
    })
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => withConversation),
        startNewSession,
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )

    const workspace = document.querySelector(".workspaceView") as HTMLElement
    if (trigger === "shortcut") {
      fireEvent.keyDown(window, { key: "n", metaKey: true })
    } else {
      if (trigger === "palette") fireEvent.keyDown(window, { key: "k", metaKey: true })
      const scope = trigger === "palette" ? within(screen.getByRole("dialog")) : screen
      fireEvent.click(scope.getByRole("button", { name: /Fresh start/ }))
    }
    expect(startNewSession).toHaveBeenCalledOnce()
    await act(async () => {})
    expect(screen.getByRole("button", { name: "Scramble and solve the cube" })).toBeTruthy()
    expect(workspace.className).toBe("workspaceView")
    expect(workspace.inert).toBe(false)
    expect(screen.queryByRole("button", { name: "Fresh start" })).toBeNull()
  })

  it("keeps the current session visible if Fresh start is rejected", async () => {
    const withConversation: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "keep me" }],
    }
    const startNewSession = vi.fn<DesktopApi["startNewSession"]>(async () => ({
      ok: false,
      reason: "Could not start a new session.",
    }))
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withConversation), startNewSession }))

    const workspace = document.querySelector(".workspaceView") as HTMLElement
    fireEvent.click(screen.getByRole("button", { name: "Fresh start" }))
    await act(async () => {})

    expect(startNewSession).toHaveBeenCalledOnce()
    expect(workspace.className).toBe("workspaceView")
    expect(screen.getByText("keep me")).toBeTruthy()
  })

  it.each([
    "n",
    "N",
    "o",
    "O",
  ])("reveals the workspace after the Command-%s shortcut succeeds in Settings", async (key) => {
    const api = fakeApi({ pickWorkspaceFolder: vi.fn(async () => "/picked/ws") })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.keyDown(window, { key, metaKey: true })
    await act(async () => {})
    expect(screen.queryByRole("button", { name: "Close settings (Esc)" })).toBeNull()
    if (key.toLowerCase() === "n") expect(api.startNewSession).toHaveBeenCalledOnce()
    else expect(api.openWorkspace).toHaveBeenCalledExactlyOnceWith("/picked/ws")
  })

  it.each([
    "n",
    "o",
    "cancel",
  ])("keeps Settings open when a workspace shortcut is rejected or cancelled (%s)", async (key) => {
    const api = fakeApi({
      pickWorkspaceFolder: vi.fn(async () => (key === "cancel" ? undefined : "/picked/ws")),
      startNewSession: vi.fn(async () => ({ ok: false, reason: "Restarting" })),
      openWorkspace: vi.fn(async () => ({ ok: false, reason: "Restarting" })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.keyDown(window, { key: key === "n" ? "n" : "o", metaKey: true })
    await act(async () => {})
    expect(screen.getByRole("button", { name: "Close settings (Esc)" })).toBeTruthy()
    if (key === "cancel") expect(api.openWorkspace).not.toHaveBeenCalled()
  })

  it("releases the macOS traffic-light inset while the window is fullscreen", async () => {
    let publishWindowState: ((state: { fullscreen: boolean }) => void) | undefined
    const withConversation: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "hello" }],
    }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => withConversation),
        subscribeWindowState: vi.fn((listener) => {
          publishWindowState = listener
          return () => {}
        }),
      }),
    )

    const shell = document.querySelector(".appShell")
    expect(shell?.classList.contains("windowFullscreen")).toBe(false)
    act(() => publishWindowState?.({ fullscreen: true }))
    expect(shell?.classList.contains("windowFullscreen")).toBe(true)
    act(() => publishWindowState?.({ fullscreen: false }))
    expect(shell?.classList.contains("windowFullscreen")).toBe(false)
  })

  it("never opens a result from a stale query", async () => {
    const alpha = sessionItem({ id: "session-alpha", title: "Alpha session", detail: "1h ago" })
    const api = fakeApi({
      searchSessions: vi.fn(async (q: string) => (q === "alpha" ? [alpha] : [])),
    })
    await renderApp(api)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const input = screen.getByLabelText("Search sessions and actions")
    const palette = within(screen.getByRole("dialog"))

    vi.useFakeTimers()
    fireEvent.change(input, { target: { value: "alpha" } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await act(async () => {})
    expect(palette.getByText("Alpha session")).toBeTruthy()

    // Retype and press Enter before the new search completes: the alpha result is gone, nothing
    // activates.
    fireEvent.change(input, { target: { value: "beta" } })
    expect(palette.queryByText("Alpha session")).toBeNull()
    fireEvent.keyDown(input, { key: "Enter" })
    await act(async () => {})
    expect(api.selectSession).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it("keeps a valid selection when results arrive after an ArrowDown during loading", async () => {
    const hit = sessionItem({ id: "session-z", title: "Zephyr notes", detail: "1d ago" })
    const api = fakeApi({ searchSessions: vi.fn(async () => [hit]) })
    await renderApp(api)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const input = screen.getByLabelText("Search sessions and actions")
    const palette = within(screen.getByRole("dialog"))

    vi.useFakeTimers()
    fireEvent.change(input, { target: { value: "zephyr" } })
    // No rows yet: pressing Down must not park the selection at -1.
    fireEvent.keyDown(input, { key: "ArrowDown" })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    await act(async () => {})
    vi.useRealTimers()

    const row = palette.getByText("Zephyr notes").closest(".palette-row")
    expect(row?.classList.contains("palette-row-selected")).toBe(true)
    fireEvent.keyDown(input, { key: "Enter" })
    await act(async () => {})
    expect(api.selectSession).toHaveBeenCalledWith("session-z", "ws-0123456789ab")
  })

  it("keeps Tab focus inside the palette and restores it to the composer on close", async () => {
    await renderApp(fakeApi())

    const textarea = screen.getByLabelText("Prompt") as HTMLTextAreaElement
    textarea.focus()
    expect(document.activeElement).toBe(textarea)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const input = screen.getByLabelText("Search sessions and actions")
    expect(document.activeElement).toBe(input)

    // Shift+Tab on the first focusable wraps to the last instead of escaping to the workspace.
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true })
    const dialog = screen.getByRole("dialog")
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(input)

    fireEvent.keyDown(window, { key: "Escape" })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(document.activeElement).toBe(textarea)
  })

  it("hides finished traces when the toggle is off, showing live thinking as plain text only", async () => {
    const withThinking: DesktopSnapshot = {
      ...SNAPSHOT,
      thinkingVisible: false,
      entries: [
        { id: 1, kind: "message", speaker: "You", text: "hello" },
        {
          id: 2,
          kind: "reasoning",
          speaker: "Thinking",
          text: "old finished trace",
          streaming: false,
        },
        {
          id: 3,
          kind: "reasoning",
          speaker: "Thinking",
          text: "live current thought",
          streaming: true,
        },
      ],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withThinking) }))

    expect(screen.queryByText("old finished trace")).toBeNull()
    // Trace content never renders in hidden mode — just the quiet status line.
    expect(screen.queryByText("live current thought")).toBeNull()
    const status = await screen.findByRole("status")
    expect(status.textContent).toBe("Thinking…")
    expect(status.closest(".reasoning-text")).not.toBeNull()
    expect(document.querySelector(".reasoning-header")).toBeNull()
    expect(document.querySelector(".reasoning-preview")).toBeNull()
  })

  it("auto-expands the subagents rail when runs newly appear, but not on a settings remount", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const hiddenNoRuns: DesktopSnapshot = { ...SNAPSHOT, agentsPanelVisible: false, subagents: [] }
    const { entries: _entries, revision: _revision, ...hiddenStatus } = hiddenNoRuns
    const api = fakeApi({
      getSnapshot: vi.fn(async () => hiddenNoRuns),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)
    expect(api.setAgentsPanelVisible).not.toHaveBeenCalled()

    // Runs arrive while the rail is hidden → the panel asks the runtime to open it.
    const run = {
      toolCallId: "t1",
      title: "Survey the shell",
      status: "running" as const,
      tools: 0,
    }
    act(() =>
      listener?.({ type: "status", revision: 2, status: { ...hiddenStatus, subagents: [run] } }),
    )
    expect(api.setAgentsPanelVisible).toHaveBeenCalledWith(true)
    // The runtime applies the preference and echoes it back.
    act(() =>
      listener?.({
        type: "status",
        revision: 3,
        status: { ...hiddenStatus, subagents: [run], agentsPanelVisible: true },
      }),
    )

    // The user hides the rail with the run still present…
    act(() =>
      listener?.({
        type: "status",
        revision: 4,
        status: { ...hiddenStatus, subagents: [run], agentsPanelVisible: false },
      }),
    )
    expect(
      document.querySelector(".workspaceRail")?.classList.contains("workspaceRail-hidden"),
    ).toBe(true)
    // …opens and closes Settings: the preserved panel must not interpret the existing run as newly
    // arrived.
    act(() =>
      listener?.({ type: "status", revision: 5, status: { ...hiddenStatus, subagents: [run] } }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }))
    await act(async () => {})
    expect(api.setAgentsPanelVisible).toHaveBeenCalledTimes(1)
  })

  it("resizes the workspace rail with pointer and keyboard controls", async () => {
    const withRun: DesktopSnapshot = {
      ...SNAPSHOT,
      subagents: [{ toolCallId: "t1", title: "Check the runtime", status: "running", tools: 0 }],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withRun) }))

    const panel = screen.getByLabelText("Workspace panel") as HTMLElement
    // A running agent gets the loader: the corners are gone and the centre holds steady.
    const dots = [...panel.querySelectorAll(".matrix i")] as HTMLElement[]
    expect(dots).toHaveLength(16)
    expect(dots.filter((dot) => dot.style.visibility === "hidden")).toHaveLength(4)
    expect(dots.filter((dot) => dot.style.animation === "none")).toHaveLength(4)
    const resize = within(panel).getByRole("separator", { name: "Resize side panel" })
    expect(resize.getAttribute("aria-valuenow")).toBe("320")

    fireEvent.keyDown(resize, { key: "ArrowLeft" })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("336px")
    fireEvent.keyDown(resize, { key: "Home" })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("240px")

    fireEvent.doubleClick(resize)
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("320px")
    const capture = vi.fn()
    const release = vi.fn()
    Object.assign(resize, {
      setPointerCapture: capture,
      hasPointerCapture: () => true,
      releasePointerCapture: release,
    })
    fireEvent.pointerDown(resize, { button: 0, clientX: 500, pointerId: 1 })
    expect(capture).toHaveBeenCalledWith(1)
    expect(document.activeElement).toBe(resize)
    fireEvent.pointerMove(window, { clientX: 460, pointerId: 2 })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("320px")
    fireEvent.pointerMove(window, { clientX: 460, pointerId: 1 })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("360px")
    fireEvent.pointerUp(window, { clientX: 460, pointerId: 1 })
    expect(release).toHaveBeenCalledWith(1)
    expect(panel.classList.contains("workspaceRail-resizing")).toBe(false)
    fireEvent.pointerMove(window, { clientX: 400, pointerId: 1 })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("360px")

    for (const reason of ["pointercancel", "lostpointercapture", "blur"]) {
      fireEvent.pointerDown(resize, { button: 0, clientX: 500, pointerId: 1 })
      fireEvent(
        reason === "lostpointercapture" ? resize : window,
        reason === "blur" ? new Event(reason) : new PointerEvent(reason, { pointerId: 1 }),
      )
      expect(panel.classList.contains("workspaceRail-resizing"), reason).toBe(false)
    }
  })

  it("measures full tab labels when the first subagent arrives in an existing session", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("workspaceRail-tabs") ? 320 : 0
    })
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("iconBtn") ? 26 : 0
    })
    let listener: ((event: DesktopEvent) => void) | undefined
    await renderApp(
      fakeApi({
        subscribe: (fn) => {
          listener = fn
          return () => {}
        },
      }),
    )
    expect(screen.queryByLabelText("Workspace panel")).toBeNull()
    act(() =>
      listener?.({
        type: "status",
        revision: 2,
        status: {
          ...SNAPSHOT,
          subagents: [
            { toolCallId: "first", title: "First subagent", status: "running", tools: 0 },
          ],
        },
      }),
    )
    const resize = screen.getByRole("separator", { name: "Resize side panel" })
    expect(resize.getAttribute("aria-valuemin")).toBe("346")
    fireEvent.keyDown(resize, { key: "Home" })
    expect(resize.getAttribute("aria-valuenow")).toBe("346")
  })

  it("keeps responsive Canvas width, keyboard resizing, and ARIA bounds in sync with window size", async () => {
    let viewport = 1000
    vi.spyOn(window, "innerWidth", "get").mockImplementation(() => viewport)
    const api = fakeApi({
      getSnapshot: async () => ({
        ...SNAPSHOT,
        subagents: [{ toolCallId: "one", title: "Subagent", status: "complete", tools: 1 }],
        artifacts: [{ runtime: 1, artifact: DOC, activated: 1 }],
      }),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("tab", { name: "Canvas" }))
    const resize = screen.getByRole("separator", { name: "Resize side panel" })
    const panel = screen.getByLabelText("Workspace panel") as HTMLElement
    expect(resize.getAttribute("aria-valuenow")).toBe("380")
    viewport = 1600
    fireEvent(window, new Event("resize"))
    expect(resize.getAttribute("aria-valuenow")).toBe("560")
    expect(resize.getAttribute("aria-valuemax")).toBe("720")
    fireEvent.keyDown(resize, { key: "ArrowRight" })
    expect(panel.style.getPropertyValue("--workspace-rail-width")).toBe("544px")
    expect(api.setWorkspacePanelWidth).toHaveBeenLastCalledWith("canvas", 544)
    viewport = 960
    fireEvent(window, new Event("resize"))
    expect(resize.getAttribute("aria-valuenow")).toBe("480")
    expect(resize.getAttribute("aria-valuemax")).toBe("480")
    viewport = 1600
    fireEvent(window, new Event("resize"))
    expect(resize.getAttribute("aria-valuenow")).toBe("544")
    // The width is the Canvas tab's own: Subagents keeps its default beside a widened document.
    fireEvent.click(screen.getByRole("tab", { name: "Subagents" }))
    expect(resize.getAttribute("aria-valuenow")).toBe("320")
    fireEvent.click(screen.getByRole("tab", { name: "Canvas" }))
    expect(resize.getAttribute("aria-valuenow")).toBe("544")
    fireEvent.doubleClick(resize)
    expect(resize.getAttribute("aria-valuenow")).toBe("560")
    expect(api.setWorkspacePanelWidth).toHaveBeenLastCalledWith("canvas", undefined)
    expect(api.setWorkspacePanelWidth).toHaveBeenCalledTimes(2)
  })

  it("brings Subagents forward when a subagent starts, even while Canvas is showing", async () => {
    let emit!: (event: DesktopEvent) => void
    const run = (id: string) => ({
      toolCallId: id,
      title: `Subagent ${id}`,
      status: "running" as const,
      tools: 0,
    })
    const status = {
      ...SNAPSHOT,
      subagents: [run("one")],
      artifacts: [{ runtime: 1, artifact: DOC, activated: 1 }],
    }
    const api = fakeApi({
      getSnapshot: async () => status,
      subscribe: vi.fn((listener) => {
        emit = listener
        return () => {}
      }),
    })
    await renderApp(api)
    const subagents = screen.getByRole("tab", { name: "Subagents" })
    const canvas = screen.getByRole("tab", { name: "Canvas" })
    fireEvent.click(canvas)
    expect(canvas.getAttribute("aria-selected")).toBe("true")

    act(() =>
      emit({
        type: "status",
        revision: 2,
        status: { ...status, subagents: [run("one"), run("two")] },
      }),
    )
    expect(subagents.getAttribute("aria-selected")).toBe("true")
    // Both tabs keep their width whichever is selected, so neither moves.
    expect(getComputedStyle(subagents).paddingInline).toBe(getComputedStyle(canvas).paddingInline)
  })

  it("starts from the saved panel width and exposes accessible, keyboard-driven tabs", async () => {
    const api = fakeApi({
      getSnapshot: async () => ({
        ...SNAPSHOT,
        workspacePanelWidths: { canvas: 500 },
        subagents: [{ toolCallId: "one", title: "Subagent", status: "complete", tools: 1 }],
        artifacts: [{ runtime: 1, artifact: DOC, activated: 1 }],
      }),
    })
    await renderApp(api)
    const panel = screen.getByLabelText("Workspace panel")
    expect(
      screen.getByRole("separator", { name: "Resize side panel" }).getAttribute("aria-valuenow"),
    ).toBe("500")
    expect(api.setWorkspacePanelWidth).not.toHaveBeenCalled()

    const subagents = screen.getByRole("tab", { name: "Subagents" })
    const canvas = screen.getByRole("tab", { name: "Canvas" })
    // A document on screen opens on Canvas; the keyboard walk starts from Subagents.
    fireEvent.click(subagents)
    const viewOf = (tab: HTMLElement) => {
      const view = document.getElementById(tab.getAttribute("aria-controls") ?? "")
      if (!view) throw new Error("tab panel is missing")
      expect(view.getAttribute("role")).toBe("tabpanel")
      expect(view.getAttribute("aria-labelledby")).toBe(tab.id)
      return view
    }
    expect(viewOf(canvas).getAttribute("aria-hidden")).toBe("true")
    expect(viewOf(subagents).getAttribute("aria-hidden")).toBe("false")
    expect(canvas.tabIndex).toBe(-1)
    fireEvent.keyDown(subagents, { key: "ArrowRight" })
    expect(canvas.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(canvas)
    expect(viewOf(canvas).getAttribute("aria-hidden")).toBe("false")
    expect(subagents.tabIndex).toBe(-1)
    fireEvent.keyDown(canvas, { key: "ArrowRight" })
    expect(subagents.getAttribute("aria-selected")).toBe("true")
    fireEvent.keyDown(subagents, { key: "End" })
    expect(canvas.getAttribute("aria-selected")).toBe("true")
    fireEvent.keyDown(canvas, { key: "Home" })
    expect(subagents.getAttribute("aria-selected")).toBe("true")

    fireEvent.keyDown(subagents, { key: "Escape" })
    expect(api.setAgentsPanelVisible).toHaveBeenCalledWith(false)
    expect(panel.getAttribute("aria-label")).toBe("Workspace panel")
  })

  it("drops a diagram opened from a card when the session changes", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const withDiagram: DesktopSnapshot = {
      ...SNAPSHOT,
      session: { id: "first", title: "First" },
      entries: [
        {
          id: 1,
          kind: "message",
          speaker: "Otis",
          text: "```mermaid\nflowchart LR\n  A --> B\n```",
          streaming: false,
        },
      ],
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => withDiagram),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: /^Open in Canvas:/ }))
    expect(screen.getByLabelText("Workspace panel")).toBeTruthy()

    const { entries: _entries, revision: _revision, ...status } = withDiagram
    act(() =>
      listener?.({
        type: "status",
        revision: 2,
        status: { ...status, session: null },
      }),
    )
    expect(screen.queryByLabelText("Workspace panel")).toBeNull()
  })

  it("opens only the requested completed Mermaid block in one sandboxed Canvas renderer", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const source = "sequenceDiagram\n  Alice->>Bob: Hello"
    const withDiagram: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [
        {
          id: 1,
          kind: "message",
          speaker: "Otis",
          text: `Here are the views.\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  A --> B\n\`\`\``,
          streaming: false,
        },
      ],
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => withDiagram),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)

    expect(screen.queryByLabelText("Workspace panel")).toBeNull()
    const openButtons = screen.getAllByRole("button", { name: /^Open in Canvas:/ })
    expect(openButtons).toHaveLength(2)
    fireEvent.click(openButtons[1])
    const panel = screen.getByLabelText("Workspace panel")
    expect(within(panel).getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe(
      "true",
    )
    expect(panel.querySelector(".canvas-tabs")).toBeNull()
    const frame = within(panel).getByTitle("Mermaid diagram")
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("src")).toMatch(/canvas\.html$/)
    expect(frame.getAttribute("srcdoc")).toBeNull()
    expect(api.setAgentsPanelVisible).not.toHaveBeenCalled()

    const frameWindow = (frame as HTMLIFrameElement).contentWindow
    expect(frameWindow).toBeTruthy()
    const postMessage = vi.spyOn(frameWindow as Window, "postMessage")
    document.documentElement.style.setProperty("--text", "#123456")
    fireEvent.load(frame)
    expect(postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ colors: { text: "#123456" } })

    const { entries: _entries, revision: _revision, ...status } = withDiagram
    document.documentElement.style.setProperty("--text", "#654321")
    act(() =>
      listener?.({
        type: "status",
        revision: 2,
        status: {
          ...status,
          theme: "bright",
          subagents: [
            { toolCallId: "t1", title: "Check the runtime", status: "running", tools: 0 },
          ],
        },
      }),
    )
    // The subagent brings its tab forward; the diagram stays mounted behind it and keeps its theme.
    expect(
      within(panel).getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected"),
    ).toBe("true")
    expect(postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ colors: { text: "#654321" } })

    act(() => window.dispatchEvent(new Event("otis:canvas-reload")))
    expect(within(panel).getByTitle("Mermaid diagram")).not.toBe(frame)
  })

  it("announces Mermaid render failures reported by the sandboxed frame", async () => {
    const withDiagram: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [
        {
          id: 1,
          kind: "message",
          speaker: "Otis",
          text: "```mermaid\nflowchart LR\n  A --> B\n```",
          streaming: false,
        },
      ],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withDiagram) }))
    fireEvent.click(screen.getByRole("button", { name: /^Open in Canvas:/ }))
    const frame = screen.getByTitle("Mermaid diagram") as HTMLIFrameElement
    const report = (source: Window | null, data: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, source }))
      })
    report({} as unknown as Window, { type: "otis-canvas-render", ok: false, message: "Spoofed" })
    expect(screen.queryByRole("alert")).toBeNull()
    report(frame.contentWindow, { type: "otis-canvas-render", ok: false, message: "Parse error" })
    expect(screen.getByRole("alert").textContent).toBe("Parse error")
    report(frame.contentWindow, { type: "otis-canvas-render", ok: true })
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps an opened diagram across revisions of the same artifact and yields to a new one", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const artifact = {
      id: "workspace:resume.md",
      revision: 1,
      source: "workspace" as const,
      kind: "markdown" as const,
      title: "resume.md",
      mimeType: "text/markdown",
      editable: true,
      path: "resume.md",
    }
    const withDiagram: DesktopSnapshot = {
      ...SNAPSHOT,
      artifacts: [{ runtime: 1, artifact, activated: 1 }],
      entries: [
        {
          id: 1,
          kind: "message",
          speaker: "Otis",
          text: "```mermaid\nflowchart LR\n  A --> B\n```",
          streaming: false,
        },
      ],
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => withDiagram),
      getArtifact: vi.fn(async (_runtime: number, _id: string, revision: number) => ({
        ok: true as const,
        payload: { ...artifact, revision, encoding: "utf8" as const, content: "# Resume" },
      })),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)
    const panel = screen.getByLabelText("Workspace panel")
    expect(await within(panel).findByRole("heading", { name: "Resume" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /^Open in Canvas:/ }))
    expect(within(panel).getByTitle("Mermaid diagram")).toBeTruthy()
    const { entries: _entries, revision: _revision, ...status } = withDiagram
    // A refreshed revision of the same document does not take the view back from the diagram.
    act(() =>
      listener?.({
        type: "status",
        revision: 2,
        status: {
          ...status,
          artifacts: [{ runtime: 1, artifact: { ...artifact, revision: 2 }, activated: 1 }],
        },
      }),
    )
    expect(within(panel).getByTitle("Mermaid diagram")).toBeTruthy()
    // A newly produced document takes the view; the diagram stays open as a tab beside it.
    const cover = { ...artifact, id: "workspace:cover.md", title: "cover.md", revision: 3 }
    act(() =>
      listener?.({
        type: "status",
        revision: 3,
        status: {
          ...status,
          artifacts: [
            { runtime: 1, artifact: { ...artifact, revision: 2 }, activated: 1 },
            { runtime: 1, artifact: cover, activated: Date.now() },
          ],
        },
      }),
    )
    expect(within(panel).queryByTitle("Mermaid diagram")).toBeNull()
    expect(await within(panel).findByRole("heading", { name: "Resume" })).toBeTruthy()
    const tabs = within(panel).getByLabelText("Open documents")
    expect(
      within(tabs)
        .getAllByRole("tab", { selected: true })
        .map((b) => b.textContent),
    ).toEqual(["cover.md"])
    fireEvent.click(within(tabs).getByRole("tab", { name: "Mermaid diagram" }))
    expect(within(panel).getByTitle("Mermaid diagram")).toBeTruthy()
  })

  it("opens workspace documents in Canvas and refreshes them on artifact revisions", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const artifact = {
      id: "workspace:resume.md",
      revision: 1,
      source: "workspace" as const,
      kind: "markdown" as const,
      title: "resume.md",
      mimeType: "text/markdown",
      editable: true,
      path: "resume.md",
    }
    const getArtifact = vi.fn(async (_runtime: number, _id: string, revision: number) => ({
      ok: true as const,
      payload: {
        ...artifact,
        revision,
        encoding: "utf8" as const,
        content: revision === 1 ? "# First draft" : "# Updated draft",
      },
    }))
    const withArtifact: DesktopSnapshot = {
      ...SNAPSHOT,
      artifacts: [{ runtime: 1, artifact, activated: 1 }],
    }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => withArtifact),
      getArtifact,
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)

    const panel = screen.getByLabelText("Workspace panel")
    expect(within(panel).getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe(
      "true",
    )
    expect(await within(panel).findByRole("heading", { name: "First draft" })).toBeTruthy()
    expect(getArtifact).toHaveBeenCalledWith(1, artifact.id, 1)

    const { entries: _entries, revision: _revision, ...status } = withArtifact
    act(() =>
      listener?.({
        type: "status",
        revision: 2,
        status: {
          ...status,
          artifacts: [{ runtime: 1, artifact: { ...artifact, revision: 2 }, activated: 2 }],
        },
      }),
    )
    expect(await within(panel).findByRole("heading", { name: "Updated draft" })).toBeTruthy()
    expect(getArtifact).toHaveBeenCalledWith(1, artifact.id, 2)
  })

  it("renders document outputs and attachments as artifact cards that reopen in Canvas", async () => {
    const attachment = {
      source: "attachment" as const,
      sha256: "a".repeat(64),
      name: "brief.pdf",
      kind: "pdf" as const,
      mimeType: "application/pdf",
    }
    const workspace = {
      source: "workspace" as const,
      path: "docs/plan.docx",
      kind: "docx" as const,
    }
    const openArtifact = vi.fn(async () => ({ ok: true as const }))
    const entries: TranscriptEntry[] = [
      {
        id: 1,
        kind: "message",
        speaker: "You",
        text: "Review this\n📄 brief.pdf",
        messageText: "Review this",
        artifacts: [attachment],
      },
      {
        id: 2,
        kind: "tool",
        speaker: "Tool",
        text: "Read: docs/plan.docx",
        activityKind: "file_read",
        artifact: workspace,
      },
    ]
    await renderApp(
      fakeApi({
        openArtifact,
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          entries,
        })),
      }),
    )

    expect(screen.getByText("Review this")).toBeTruthy()
    expect(screen.queryByText("📄 brief.pdf")).toBeNull()
    expect(screen.getByText("brief.pdf")).toBeTruthy()
    expect(screen.getByText("plan.docx")).toBeTruthy()
    const cards = screen.getAllByRole("button", { name: /^Open in Canvas:/ })
    expect(cards).toHaveLength(2)
    fireEvent.click(cards[0] as HTMLElement)
    fireEvent.click(cards[1] as HTMLElement)
    expect(openArtifact).toHaveBeenNthCalledWith(1, attachment, undefined, 1)
    expect(openArtifact).toHaveBeenNthCalledWith(2, workspace, undefined, 1)
  })

  it("renders HTML artifacts in a script-capable but network-blocked sandbox", async () => {
    const artifact = {
      id: "workspace:page.html",
      revision: 1,
      source: "workspace" as const,
      kind: "html" as const,
      title: "page.html",
      mimeType: "text/html",
      editable: true,
      path: "page.html",
    }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          artifacts: [{ runtime: 1, artifact, activated: 1 }],
        })),
        getArtifact: vi.fn(async () => ({
          ok: true as const,
          payload: {
            ...artifact,
            encoding: "utf8" as const,
            content:
              "<!doctype html><html><head><title>Page</title></head><body><h1>Hello</h1></body></html>",
          },
        })),
      }),
    )

    await screen.findByTitle("page.html")
    const frame = document.querySelector('iframe[title="page.html"]')
    expect(frame).toBeTruthy()
    if (!frame) throw new Error("HTML Canvas frame is missing")
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("srcdoc")).toBeNull()
    expect(frame.getAttribute("src")).toMatch(/webpage\.html$/)
    const frameWindow = (frame as HTMLIFrameElement).contentWindow
    if (!frameWindow) throw new Error("Webpage preview window is missing")
    const postMessage = vi.spyOn(frameWindow, "postMessage")
    fireEvent.load(frame)
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "otis-webpage-source",
        source: expect.stringContaining("<h1>Hello</h1>"),
      }),
      "*",
    )

    // Link clicks relayed by the preview open in the system browser through the window-open path.
    const open = vi.spyOn(window, "open").mockImplementation(() => null)
    const relay = (source: Window | null, url: unknown) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", { data: { type: "otis-frame-link", url }, source }),
        )
      })
    const current = () => (frame as HTMLIFrameElement).contentWindow
    await relay({} as unknown as Window, "https://example.com/")
    await relay(current(), "javascript:alert(1)")
    await relay(current(), "file:///etc/passwd")
    expect(open).not.toHaveBeenCalled()
    await relay(current(), "https://example.com/docs")
    expect(open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs", "_blank", "noopener")
  })

  it("lays Word artifacts out with their own styles, without script access", async () => {
    const artifact = {
      id: "workspace:plan.docx",
      revision: 1,
      source: "workspace" as const,
      kind: "docx" as const,
      title: "plan.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      editable: false,
      path: "plan.docx",
    }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          artifacts: [{ runtime: 1, artifact, activated: 1 }],
        })),
        getArtifact: vi.fn(async () => ({
          ok: true as const,
          payload: {
            ...artifact,
            encoding: "bytes" as const,
            content: await docxWithBody(
              '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:color w:val="C00000"/><w:sz w:val="40"/></w:rPr><w:t>Launch plan</w:t></w:r></w:p>' +
                '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>',
            ),
          },
        })),
      }),
    )

    // The pages are laid out asynchronously, then framed.
    const frame = await waitFor(() => {
      const found = document.querySelector('iframe[title="plan.docx"]')
      if (!found)
        throw new Error(document.querySelector(".canvas-empty")?.textContent ?? "no frame")
      return found
    })
    // The converted document goes through the same policy-owning host as source HTML.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("srcdoc")).toBeNull()
    expect(frame.getAttribute("src")).toMatch(/webpage\.html$/)
    const frameWindow = (frame as HTMLIFrameElement).contentWindow
    if (!frameWindow) throw new Error("Webpage preview window is missing")
    const postMessage = vi.spyOn(frameWindow, "postMessage")
    fireEvent.load(frame)
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "otis-webpage-source",
        // A page of the document's own section, its runs carrying Word's formatting. (happy-dom
        // keeps only some of the inline styles Chromium does.)
        source: expect.stringMatching(
          /<div class="docx-wrapper"><section class="docx"[^>]*><article><p[^>]*><span style="font-weight: bold;[^"]*">Launch plan<\/span>/,
        ),
      }),
      "*",
    )
    // Its pages are laid out by measuring, and fit the frame's width as PDF pages fit the panel.
    const source = postMessage.mock.calls
      .map(([message]) => String((message as { source?: string }).source))
      .join("")
    expect(source).toContain("page.after(next)")
    expect(source).toContain(
      "page.style.zoom = String((innerWidth - 32) / parseFloat(getComputedStyle(page).width))",
    )
  })

  it("does not offer an incomplete streaming Mermaid block to Canvas", async () => {
    const streaming: DesktopSnapshot = {
      ...SNAPSHOT,
      entries: [
        {
          id: 1,
          kind: "message",
          speaker: "Otis",
          text: "```mermaid\nsequenceDiagram\nAlice->>Bob: still writing\n```",
          streaming: true,
        },
      ],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => streaming) }))
    expect(screen.queryByLabelText("Workspace panel")).toBeNull()
    expect(screen.queryByRole("button", { name: /^Open in Canvas:/ })).toBeNull()
  })

  it("reopens a hidden panel on the Canvas tab when a Mermaid block is requested", async () => {
    let listener: ((event: DesktopEvent) => void) | undefined
    const entry: TranscriptEntry = {
      id: 1,
      kind: "message",
      speaker: "Otis",
      text: "```mermaid\nflowchart LR\nA --> B\n```",
      streaming: false,
    }
    const hidden: DesktopSnapshot = { ...SNAPSHOT, entries: [entry], agentsPanelVisible: false }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => hidden),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        listener = fn
        return () => {}
      }),
    })
    await renderApp(api)

    fireEvent.click(screen.getByRole("button", { name: /^Open in Canvas:/ }))
    expect(api.setAgentsPanelVisible).toHaveBeenCalledExactlyOnceWith(true)

    const { entries: _entries, revision: _revision, ...status } = hidden
    act(() =>
      listener?.({ type: "status", revision: 2, status: { ...status, agentsPanelVisible: true } }),
    )
    expect(screen.getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe("true")
  })

  it("opens a live reply's last Mermaid diagram when the reply finishes, never a past one", async () => {
    let emit!: (event: DesktopEvent) => void
    const past: TranscriptEntry = {
      id: 1,
      kind: "message",
      speaker: "Otis",
      text: "```mermaid\nflowchart LR\nOld --> Diagram\n```",
      streaming: false,
    }
    // The session is opened while its agent is already working: the finished reply stays closed.
    const working = { ...SNAPSHOT, runtimes: [{ ...SNAPSHOT.runtimes[0], busy: true }] }
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...working, entries: [past] })),
      subscribe: vi.fn((fn: (event: DesktopEvent) => void) => {
        emit = fn
        return () => {}
      }),
    })
    await renderApp(api)
    expect(screen.queryByLabelText("Workspace panel")).toBeNull()

    const text = [
      "Two views.",
      "```mermaid\nflowchart LR\n  A --> B\n```",
      "- In a list:\n\n  ~~~~ Mermaid\n  sequenceDiagram\n    Alice->>Bob: Hi\n  ~~~~",
      "```ts\nconst after = 1\n```",
    ].join("\n\n")
    // A short reply can land finished between two updates; arriving while working is enough.
    const done: TranscriptEntry = {
      id: 2,
      kind: "message",
      speaker: "Otis",
      text,
      streaming: false,
    }
    act(() => emit({ type: "transcript", revision: 3, ops: [{ op: "upsert", entry: done }] }))
    const panel = screen.getByLabelText("Workspace panel")
    expect(within(panel).getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe(
      "true",
    )
    const frame = within(panel).getByTitle("Mermaid diagram") as HTMLIFrameElement
    const postMessage = vi.spyOn(frame.contentWindow as Window, "postMessage")
    fireEvent.load(frame)
    expect(postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "otis-canvas-source",
      source: "sequenceDiagram\n  Alice->>Bob: Hi",
    })

    // A reply opens once: a later update to it leaves the diagram as it is.
    act(() => emit({ type: "transcript", revision: 4, ops: [{ op: "upsert", entry: done }] }))
    expect(within(panel).getByTitle("Mermaid diagram")).toBe(frame)
  })

  it("lists the documents the session produced, each once at its latest revision", async () => {
    const report = (version: number) => ({
      source: "published" as const,
      artifactId: "report",
      version,
      sha256: String(version).repeat(64),
      name: "report.pdf",
      kind: "pdf" as const,
      sourcePath: "/ws/report.pdf",
    })
    const workspace = (path: string) => ({
      source: "workspace" as const,
      path,
      kind: "markdown" as const,
    })
    const tool = (
      id: number,
      activityKind: TranscriptEntry["activityKind"],
      artifact: TranscriptEntry["artifact"],
      artifactDisplay: TranscriptEntry["artifactDisplay"] = "ready",
    ): TranscriptEntry => ({
      id,
      kind: "tool",
      speaker: "Tool",
      text: "",
      activityKind,
      artifact,
      artifactDisplay,
    })
    const entries = [
      tool(1, "file_write", workspace("docs/plan.md")),
      // Read, not produced.
      tool(2, "file_read", workspace("notes.md")),
      tool(3, "file_read", report(1)),
      tool(4, "file_edit", workspace("docs/plan.md")),
      tool(5, "file_read", report(2)),
      // Still in flight, and an earlier revision from the same turn.
      tool(6, "file_write", workspace("draft.md"), "pending"),
      tool(7, "file_write", workspace("old.md"), "superseded"),
    ]
    const openArtifact = vi.fn(async () => ({ ok: true as const }))
    await renderApp(
      fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries })), openArtifact }),
    )

    fireEvent.click(screen.getByRole("tab", { name: "Documents" }))
    const view = document.querySelector(".workspaceRail-view-documents") as HTMLElement
    const rows = within(view).getAllByRole("button")
    expect(rows.map((row) => row.textContent)).toEqual([
      "report.pdfSaved · version 2",
      "plan.mddocs/plan.md",
    ])
    fireEvent.click(rows[0])
    expect(openArtifact).toHaveBeenCalledExactlyOnceWith(report(2))
  })

  it("rings the composer while the agent is working, and only then", async () => {
    await renderApp(fakeApi())
    expect(document.querySelector(".composer-beam")?.hasAttribute("data-active")).toBe(false)
    cleanup()

    const working: DesktopSnapshot = { ...SNAPSHOT, busy: true }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => working) }))
    expect(document.querySelector(".composer-beam")?.hasAttribute("data-active")).toBe(true)
    const upload = screen.getByRole("button", { name: "Add files" })
    const stop = screen.getByRole("button", { name: "Stop" })
    expect(upload.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("deletes a session from the palette via right-click, only after the confirm step", async () => {
    const api = fakeApi()
    await renderApp(api)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(screen.getByRole("dialog"))

    // The recents list shows the active session; deletion hides behind a right-click context menu.
    const activeSession = palette.getByText("Test session")
    expect(activeSession.closest(".palette-row")?.classList.contains("palette-row-active")).toBe(
      true,
    )
    // It is announced as the current session, a check after its title.
    expect(activeSession.closest("button")?.getAttribute("aria-current")).toBe("true")
    expect(
      activeSession.closest(".palette-rowTitle")?.querySelector(".palette-rowCheck"),
    ).not.toBeNull()
    fireEvent.contextMenu(activeSession)
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete session" }))
    expect(palette.getByText("Delete this session?")).toBeTruthy()
    expect(api.deleteSession).not.toHaveBeenCalled()

    // Backing out keeps the session; the confirm state collapses.
    fireEvent.click(palette.getByRole("button", { name: "Keep" }))
    expect(palette.queryByText("Delete this session?")).toBeNull()
    expect(api.deleteSession).not.toHaveBeenCalled()

    fireEvent.contextMenu(palette.getByText("Test session"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete session" }))
    fireEvent.click(palette.getByRole("button", { name: "Delete" }))
    await act(async () => {})
    expect(api.deleteSession).toHaveBeenCalledWith("session-1", "ws-0123456789ab")
  })
})

describe("pinned sessions", () => {
  it("puts pinned sessions on Home ahead of plain recents", async () => {
    const pinned = Array.from({ length: 5 }, (_, i) => ({
      ...sessionItem({ id: `p${i}`, title: `Pinned work ${i}`, detail: "3d ago" }),
      pinned: true as const,
    }))
    const recent = sessionItem({ id: "r", title: "Recent work", detail: "1h ago" })
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [recent, ...pinned] })),
    })
    await renderApp(api)
    // Three steps at most come from history; the pinned ones take them before the recents.
    const steps = [...document.querySelectorAll(".homeNext-row")].map((row) => row.textContent)
    expect(steps.slice(0, 3)).toEqual([
      "Continue Pinned work 03d ago",
      "Continue Pinned work 13d ago",
      "Continue Pinned work 23d ago",
    ])
    expect(screen.queryByRole("button", { name: /Recent work/ })).toBeNull()
    // The palette's menu offers the same, worded for the home screen.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(screen.getByRole("dialog"))
    fireEvent.contextMenu(palette.getByText("Pinned work 0"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin from Home" }))
    expect(api.pinSession).toHaveBeenLastCalledWith("p0", "ws-0123456789ab", false)
    fireEvent.contextMenu(palette.getByText("Recent work"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin to Home" }))
    expect(api.pinSession).toHaveBeenLastCalledWith("r", "ws-0123456789ab", true)
  })
})

describe("Home's next steps", () => {
  it("leads with what needs you, then starters", async () => {
    const working = {
      ...sessionItem({ id: "w", title: "Running job", detail: "now" }),
      working: true as const,
    }
    const finished = {
      ...sessionItem({ id: "f", title: "Done job", detail: "1h ago" }),
      unseen: true as const,
    }
    const plain = sessionItem({ id: "p", title: "Old job", detail: "2d ago" })
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [plain, finished, working] })),
    })
    await renderApp(api)
    const steps = () =>
      [...document.querySelectorAll(".homeNext-row")].map(
        (row) => row.querySelector(".homeNext-label")?.textContent,
      )
    expect(steps()).toEqual([
      "Check on Running job",
      "Review Done job",
      "Continue Old job",
      "Search the web",
    ])
    // A starter puts its prompt in the composer to finish, and focuses it.
    fireEvent.click(screen.getByRole("button", { name: "Search the web" }))
    const composer = screen.getByPlaceholderText("Ask Otis anything…") as HTMLTextAreaElement
    expect(composer.value).toBe("Search the web for ")
    expect(document.activeElement).toBe(composer)
  })

  it("fills spare rows with more recent sessions before the starters", async () => {
    const sessions = ["One", "Two", "Three", "Four"].map((title, i) =>
      sessionItem({ id: `s${i}`, title, detail: `${i + 1}h ago` }),
    )
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions, recentArtifacts: [] })),
    })
    await renderApp(api)
    expect(
      [...document.querySelectorAll(".homeNext-label")].map((label) => label.textContent),
    ).toEqual(["Continue One", "Continue Two", "Continue Three", "Search the web"])
  })

  it("shows starters alone when there is no history", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [], recentArtifacts: [] })),
    })
    await renderApp(api)
    expect(
      [...document.querySelectorAll(".homeNext-label")].map((label) => label.textContent),
    ).toEqual(["Search the web", "Write a document"])
  })
})

describe("session branching from the palette", () => {
  it("branches a session from its right-click menu and closes on success", async () => {
    const api = fakeApi()
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(screen.getByRole("dialog"))
    fireEvent.contextMenu(palette.getByText("Test session"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate session" }))
    await act(async () => {})
    expect(api.forkSession).toHaveBeenCalledWith("session-1", "ws-0123456789ab")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("global session history", () => {
  it.each([
    { name: "another workspace", workspacePath: "/other/project" },
    { name: "an unknown workspace", workspacePath: undefined },
  ])("allows confirmed deletion from $name without opening its folder", async ({
    workspacePath,
  }) => {
    const item = sessionItem({
      id: "foreign",
      title: "Foreign history",
      detail: "1d ago",
      workspacePath,
    })
    item.dirName = "foreign-0123456789ab"
    const api = fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [item] })) })
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))

    fireEvent.contextMenu(palette.getByText("Foreign history"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete session" }))
    expect(api.deleteSession).not.toHaveBeenCalled()
    fireEvent.click(palette.getByRole("button", { name: "Delete" }))
    await act(async () => {})

    expect(api.deleteSession).toHaveBeenCalledWith("foreign", item.dirName)
    expect(api.openSessionAt).not.toHaveBeenCalled()
    expect(api.selectSession).not.toHaveBeenCalled()
    expect(api.pickWorkspaceFolder).not.toHaveBeenCalled()
  })

  it("removes only the deleted search result when different folders share a session id", async () => {
    const first = sessionItem({ id: "default", title: "First shared history", detail: "1d ago" })
    const second = {
      ...first,
      dirName: "other-0123456789ab",
      title: "Second shared history",
      workspacePath: "/other",
    }
    const api = fakeApi({ searchSessions: vi.fn(async () => [first, second]) })
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))
    fireEvent.change(palette.getByRole("textbox"), { target: { value: "shared" } })

    fireEvent.contextMenu(await palette.findByText(second.title))
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete session" }))
    fireEvent.click(palette.getByRole("button", { name: "Delete" }))
    await act(async () => {})

    expect(api.deleteSession).toHaveBeenCalledWith("default", second.dirName)
    expect(palette.queryByText(second.title)).toBeNull()
    expect(palette.getByText(first.title)).toBeTruthy()
  })

  it.each([
    "locked",
    "failed",
  ])("keeps foreign history visible and explains a %s deletion", async (failure) => {
    const item = sessionItem({
      id: "foreign",
      title: "Foreign history",
      detail: "1d ago",
      workspacePath: "/other",
    })
    const reason =
      failure === "locked"
        ? "That session is open in another Otis window."
        : "Could not remove the session file."
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [item] })),
      deleteSession: vi.fn(async () => {
        if (failure === "failed") throw new Error(reason)
        return { ok: false as const, reason }
      }),
    })
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))
    fireEvent.contextMenu(palette.getByText(item.title))
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete session" }))
    fireEvent.click(palette.getByRole("button", { name: "Delete" }))
    await act(async () => {})
    expect(palette.getByText(reason)).toBeTruthy()
    expect(palette.getByText(item.title)).toBeTruthy()
  })

  it("refreshes history when the palette opens", async () => {
    const api = fakeApi()
    await renderApp(api)
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await screen.findByRole("dialog")
    expect(api.refreshSessions).toHaveBeenCalled()
  })

  it("labels sessions from other workspaces and opens them via openSessionAt", async () => {
    const foreign = sessionItem({
      id: "session-foreign",
      title: "Notes cleanup",
      detail: "1d ago",
      workspacePath: "/other/notes",
    })
    foreign.workspaceLabel = "notes"
    const api = fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [foreign] })) })
    await renderApp(api)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))

    fireEvent.click(palette.getByText("Notes cleanup"))
    await act(async () => {})
    expect(api.openSessionAt).toHaveBeenCalledWith(
      "/other/notes",
      "session-foreign",
      "ws-0123456789ab",
    )
    expect(api.selectSession).not.toHaveBeenCalled()
  })

  it("opens history without a registered folder in place — no folder dialog first", async () => {
    const legacy = sessionItem({ id: "session-legacy", title: "Old stuff", detail: "2w ago" })
    delete legacy.workspacePath
    legacy.workspaceLabel = "oldstuff"
    legacy.dirName = "oldstuff-0123456789ab"
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, sessions: [legacy] })),
      pickWorkspaceFolder: vi.fn(async () => "/picked/oldstuff"),
    })
    await renderApp(api)

    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const palette = within(await screen.findByRole("dialog"))
    // The workspace label sits beside the session row.
    expect(palette.getByText("oldstuff")).toBeTruthy()
    fireEvent.click(palette.getByText("Old stuff"))
    await act(async () => {})
    await act(async () => {})
    expect(api.pickWorkspaceFolder).not.toHaveBeenCalled()
    expect(api.selectSession).toHaveBeenCalledWith("session-legacy", "oldstuff-0123456789ab")
  })

  it("locate banner picks a folder and completes the pending session's recovery", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, needsWorkspace: true })),
      pickWorkspaceFolder: vi.fn(async () => "/picked/oldstuff"),
    })
    await renderApp(api)

    fireEvent.click(await screen.findByRole("button", { name: /Locate working folder/ }))
    await act(async () => {})
    await act(async () => {})
    expect(api.openWorkspace).not.toHaveBeenCalled()
    expect(api.locateWorkspace).toHaveBeenCalledWith("/picked/oldstuff")
  })

  it("locate banner shows the failure reason instead of hiding it", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, needsWorkspace: true })),
      pickWorkspaceFolder: vi.fn(async () => "/picked/oldstuff"),
      locateWorkspace: vi.fn(async () => ({
        ok: false as const,
        reason: "That session is open in another Otis window.",
      })),
    })
    await renderApp(api)

    fireEvent.click(await screen.findByRole("button", { name: /Locate working folder/ }))
    await act(async () => {})
    await act(async () => {})
    expect(await screen.findByText(/open in another Otis window/)).toBeTruthy()
  })

  it.each([
    "palette action",
    "keyboard shortcut",
    "composer workspace chip",
  ] as const)("opens a folder from the %s", async (trigger) => {
    const api = fakeApi({ pickWorkspaceFolder: vi.fn(async () => "/picked/ws") })
    await renderApp(api)

    if (trigger === "palette action") {
      fireEvent.keyDown(window, { key: "k", metaKey: true })
      const palette = within(await screen.findByRole("dialog"))
      expect(palette.getByText("⌘O")).toBeTruthy()
      fireEvent.click(palette.getByText("Open Folder"))
    } else if (trigger === "keyboard shortcut") {
      fireEvent.keyDown(window, { key: "o", metaKey: true })
    } else {
      // The active workspace sits next to the model in the composer footer, moved out of the header.
      const footer = document.querySelector(".composer-footer")
      expect(footer?.textContent).toContain("ws")
      const chip = footer?.querySelector(".composer-workspace")
      expect(chip).toBeTruthy()
      expect(document.querySelector(".workspaceHeader-workspace")).toBeNull()
      fireEvent.click(chip as Element)
    }
    await act(async () => {})
    await act(async () => {})

    expect(api.pickWorkspaceFolder).toHaveBeenCalledOnce()
    expect(api.openWorkspace).toHaveBeenCalledWith("/picked/ws")
  })
})

describe("working on a daemon", () => {
  it("names the host, takes a typed folder instead of the native picker, and offers the way back", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, remote: "linux-box:7331" })),
    })
    await renderApp(api)
    expect(screen.getByTitle("Working on linux-box:7331")).toBeTruthy()

    // ⌘O opens a prompt for a path on that machine; the native picker only sees this one.
    await act(async () => {
      fireEvent.keyDown(window, { key: "o", metaKey: true })
    })
    const prompt = screen.getByRole("dialog", { name: "Folder on linux-box:7331" })
    expect(api.pickWorkspaceFolder).not.toHaveBeenCalled()
    fireEvent.change(within(prompt).getByRole("textbox"), { target: { value: " /srv/notes " } })
    await act(async () => {
      fireEvent.click(within(prompt).getByRole("button", { name: "Open" }))
    })
    expect(api.openWorkspace).toHaveBeenCalledExactlyOnceWith("/srv/notes")
    expect(screen.queryByRole("dialog", { name: "Folder on linux-box:7331" })).toBeNull()

    // Cancelling opens nothing.
    await act(async () => {
      fireEvent.keyDown(window, { key: "o", metaKey: true })
    })
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("dialog", { name: "Folder on linux-box:7331" })).getByRole(
          "button",
          { name: "Cancel" },
        ),
      )
    })
    expect(api.openWorkspace).toHaveBeenCalledTimes(1)

    // Settings shows the host and the way back to this machine's runtime.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "General" }))
    })
    expect(screen.getByText("linux-box:7331")).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use this machine" }))
    })
    expect(api.disconnectRemote).toHaveBeenCalledOnce()
  })

  it("pairs from Settings and shows the daemon's refusal in place", async () => {
    const api = fakeApi({
      connectRemote: vi.fn(async () => ({
        ok: false as const,
        reason: "linux-box:7331 rejected the pairing token.",
      })),
    })
    await renderApp(api)
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "General" }))
    })
    expect(screen.getByText("This machine")).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect to a server…" }))
    })
    const connect = screen.getByRole("button", { name: "Connect" })
    expect(connect).toHaveProperty("disabled", true)
    fireEvent.change(screen.getByRole("textbox", { name: "Address" }), {
      target: { value: " ws://linux-box:7331 " },
    })
    fireEvent.change(screen.getByLabelText("Pairing token"), { target: { value: "abc" } })
    await act(async () => {
      fireEvent.click(connect)
    })
    expect(api.connectRemote).toHaveBeenCalledExactlyOnceWith(" ws://linux-box:7331 ", "abc")
    expect(screen.getByText("linux-box:7331 rejected the pairing token.")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty("disabled", false)
    // The editor says how to get the other machine ready, with the commands to copy.
    expect(screen.getByText("Install Otis CLI on the other machine")).toBeTruthy()
    expect(screen.getByText("Start the server")).toBeTruthy()
    expect(
      screen.getByText(
        "curl -fsSL https://github.com/triangllabs/otis/releases/latest/download/install.sh | bash",
      ),
    ).toBeTruthy()
    expect(screen.getByText("otis serve --host <this machine's private address>")).toBeTruthy()
  })

  it("reports an otis command that could not follow the app in the update row", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({
        ...SNAPSHOT,
        cli: {
          status: "failed" as const,
          path: "/opt/otis",
          version: "0.0.0",
          message: "Cannot write.",
        },
      })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    // A command that could not follow the app says why in the row's status; nothing else shows.
    expect(screen.getByRole("status").textContent).toBe("Cannot write.")
    expect(screen.queryByText(/install\.sh \| bash/)).toBeNull()
    expect(screen.queryByText(/Otis CLI/)).toBeNull()
  })

  it("remembers the last pairing: the address is prefilled and a blank token reuses the saved one", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, remoteSaved: "ws://linux-box:7331" })),
    })
    await renderApp(api)
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "General" }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect to a server…" }))
    })
    const address = screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement
    expect(address.value).toBe("ws://linux-box:7331")
    const token = screen.getByLabelText("Pairing token") as HTMLInputElement
    expect(token.value).toBe("")
    expect(token.placeholder).toBe("Blank keeps the saved token")
    const connect = screen.getByRole("button", { name: "Connect" })
    expect(connect).toHaveProperty("disabled", false)
    // Another address needs its own token.
    fireEvent.change(address, { target: { value: "ws://other:7331" } })
    expect(token.placeholder).toBe("Pairing token")
    expect(connect).toHaveProperty("disabled", true)
    fireEvent.change(address, { target: { value: "ws://linux-box:7331" } })
    await act(async () => {
      fireEvent.click(connect)
    })
    expect(api.connectRemote).toHaveBeenCalledExactlyOnceWith("ws://linux-box:7331", "")
  })
})

describe("context ring", () => {
  it("labels the external-server guard as the auto-compaction threshold", async () => {
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          model: { id: "external", provider: "pair" as const, supportsImageInput: false },
          contextTokens: 26_214,
          contextLimit: 52_428,
          entries: [{ id: 1, kind: "message" as const, speaker: "You" as const, text: "hello" }],
        })),
      }),
    )
    const rows = [...document.querySelectorAll(".contextMeter-rows")[0].children].map(
      (cell) => cell.textContent,
    )
    expect(document.querySelector(".contextMeter-section")?.textContent).toBe("Context50% used")
    expect(rows).toEqual(["Used", "26.2K", "Auto-compact at", "52.4K"])
    // The share as a row of tiles, half of them filled.
    const tiles = [...document.querySelectorAll(".contextMeter-tiles > i")]
    expect(tiles).toHaveLength(24)
    expect(tiles.filter((tile) => tile.hasAttribute("data-fill"))).toHaveLength(12)
    // The ring sits in the composer beside the model, not in the header, and turns amber near the
    // compaction point.
    const ring = document.querySelector(".composer-footer .contextRing") as HTMLElement
    expect(ring.querySelector(".contextRing-value")?.textContent).toBe("50%")
    expect(ring.classList.contains("contextRing-near")).toBe(false)
    expect(screen.getByRole("button", { name: "50% used" })).toBeTruthy()
    expect(document.querySelector(".workspaceHeader .contextRing")).toBeNull()
  })

  it("swings the speed needle against the session's peak and settles on the exact figure", async () => {
    let emit!: (event: DesktopEvent) => void
    const snapshot = {
      ...SNAPSHOT,
      model: { id: "local/model", provider: "local" as const, supportsImageInput: false },
    }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => snapshot),
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )
    expect(document.querySelector(".composer-speed")).toBeNull()
    const status = (revision: number, speed: DesktopStatus["speed"]) =>
      act(() => emit({ type: "status", revision, status: { ...snapshot, speed } }))
    status(2, { tokensPerSecond: 30, exact: false })
    status(3, { tokensPerSecond: 40, exact: false })
    const readout = () => document.querySelector(".composer-speed") as HTMLElement
    expect(readout().textContent).toBe("~40 tok/s")
    // The needle swings from -135° at rest to +135° at the session's peak.
    const needle = () =>
      Number(
        (readout().querySelector(".composer-gaugeNeedle") as SVGElement).style.transform.match(
          /rotate\((-?[\d.]+)deg\)/,
        )?.[1],
      )
    expect(needle()).toBe(135)
    status(4, { tokensPerSecond: 38.4, prefillMs: 1_420, exact: true })
    expect(readout().textContent).toBe("38 tok/s")
    expect(readout().getAttribute("title")).toBe("Generation speed · 1.4s prefill")
    expect(needle()).toBeCloseTo(124.2)
    // The next request starts the readout over; the dial keeps the session's peak.
    status(5, null)
    expect(document.querySelector(".composer-speed")).toBeNull()
    status(6, { tokensPerSecond: 20, exact: false })
    expect(needle()).toBe(0)
  })

  it("breaks the session's tokens down in its popover", async () => {
    const usage = {
      last: {
        promptTokens: 18_000,
        completionTokens: 600,
        totalTokens: 18_600,
        cachedPromptTokens: 17_100,
      },
      total: {
        promptTokens: 60_000,
        completionTokens: 2_000,
        totalTokens: 62_000,
        cachedPromptTokens: 10_000,
        cacheReportedPromptTokens: 40_000,
      },
    }
    const snapshot = {
      ...SNAPSHOT,
      contextTokens: 18_000,
      entries: [{ id: 1, kind: "message" as const, speaker: "You" as const, text: "hello" }],
      usage,
      speed: { tokensPerSecond: 41.6, prefillMs: 320, exact: true },
    }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...snapshot,
          model: { id: "local/model", provider: "local" as const, supportsImageInput: false },
        })),
      }),
    )
    const popover = document.querySelector(".contextMeter-popover")
    if (!popover) throw new Error("expected the context popover")
    const sections = [...popover.querySelectorAll(".contextMeter-section")].map(
      (e) => e.textContent,
    )
    expect(sections).toEqual([
      "Context55% used",
      "Last request95% cache hit",
      "This session25% cache hit",
    ])
    const rows = [...popover.querySelectorAll(".contextMeter-rows")].map((list) =>
      [...list.children].map((cell) => cell.textContent),
    )
    expect(rows).toEqual([
      ["Used", "18K", "Auto-compact at", "32.8K"],
      ["Uncached input", "900", "Cached input", "17.1K", "Output", "600"],
      [
        "Uncached input",
        "30K",
        "Cached input",
        "10K",
        "Input without cache data",
        "20K",
        "Output",
        "2K",
      ],
    ])
    // Each usage is a bar of ink over its parts, a part's segment as wide as its tokens, and each
    // row keyed by a swatch.
    const bars = [...popover.querySelectorAll(".partsBar")].map((bar) =>
      [...bar.children].map((part) => (part as HTMLElement).style.flexGrow),
    )
    expect(bars).toEqual([
      ["900", "17100", "600"],
      ["30000", "10000", "20000", "2000"],
    ])
    expect(popover.querySelectorAll(".contextMeter-rows .swatch")).toHaveLength(7)
    // Speed stays the composer's readout, for local models only.
    expect(document.querySelector(".composer-speed")?.textContent).toBe("42 tok/s")
    expect(document.querySelector(".composer-speed")?.getAttribute("title")).toBe(
      "Generation speed · 0.3s prefill",
    )
    cleanup()

    // Hosted serving is not the user's hardware, so its speed is not shown; a request whose server
    // reported no cache count shows plain input rather than a cache miss.
    const unreported = { promptTokens: 1_200, completionTokens: 50, totalTokens: 1_250 }
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({ ...snapshot, usage: { ...usage, last: unreported } })),
      }),
    )
    expect(document.querySelector(".composer-speed")).toBeNull()
    const lists = [...document.querySelectorAll(".contextMeter-rows")]
    expect(lists).toHaveLength(3)
    expect([...lists[1].children].map((cell) => cell.textContent)).toEqual([
      "Input",
      "1.2K",
      "Output",
      "50",
    ])
    expect(document.querySelectorAll(".contextMeter-section")[1]?.textContent).toBe("Last request")
  })

  it("stays hidden on the home screen and appears once a conversation exists", async () => {
    const withTokens: DesktopSnapshot = { ...SNAPSHOT, contextTokens: 12_400 }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => withTokens) }))
    expect(document.body.querySelector(".contextRing")).toBeNull()
    cleanup()

    const inConversation: DesktopSnapshot = {
      ...withTokens,
      entries: [{ id: 1, kind: "message", speaker: "You", text: "hello" }],
    }
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => inConversation) }))
    expect(document.body.querySelector(".contextRing")).toBeTruthy()
  })
})

describe("text size", () => {
  it("sizes chat text from a four-step slider in Appearance", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, textSize: "large" as const })),
    })
    await renderApp(api)
    expect(document.documentElement.dataset.textSize).toBe("large")
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }))
    await act(async () => {})
    const panel = within(screen.getByRole("tabpanel", { name: "Appearance" }))
    const slider = panel.getByRole("slider", { name: "Text size" }) as HTMLInputElement
    expect(slider.value).toBe("2")
    expect(slider.getAttribute("aria-valuetext")).toBe("Large")
    expect(panel.getByText("Large")).toBeTruthy()
    fireEvent.change(slider, { target: { value: "3" } })
    expect(api.setTextSize).toHaveBeenCalledWith("larger")
  })
})

describe("offline fallback", () => {
  it("marks the model chip offline and names the model the session returns to", async () => {
    await renderApp(
      fakeDesktopApi({
        ...SNAPSHOT,
        model: {
          id: "Qwen/Qwen3.8-27B",
          provider: "local",
          displayName: "Qwen3.8 27B",
          supportsImageInput: false,
        },
        offline: { returnsTo: "gpt-oss 20B" },
        entries: [
          { id: 1, kind: "message", speaker: "You", text: "hello" },
          {
            id: 2,
            kind: "notice",
            speaker: "Otis",
            network: "offline",
            text: "Switched to Qwen3.8 27B on this machine",
          },
        ],
      }),
    )
    const chip = document.querySelector(".composer-model") as HTMLElement
    expect(chip.classList.contains("composer-model-offline")).toBe(true)
    expect(chip.textContent).toBe("OfflineQwen3.8 27B")
    expect(chip.getAttribute("title")).toBe(
      "Offline — returns to gpt-oss 20B when the network is back",
    )
    const notice = document.querySelector(".networkNotice") as HTMLElement
    expect(notice.getAttribute("role")).toBe("status")
    expect(notice.classList.contains("networkNotice-offline")).toBe(true)
    expect(notice.textContent).toBe("OfflineSwitched to Qwen3.8 27B on this machine")
  })

  it("switches the move to a local model off from General settings", async () => {
    const api = fakeDesktopApi(SNAPSHOT)
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    await act(async () => {})
    const toggle = screen.getByRole("switch", { name: "Local model when offline" })
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(toggle)
    expect(api.setOfflineFallback).toHaveBeenCalledWith(false)
  })
})

describe("app icon", () => {
  it("picks the app icon from tiles in Appearance", async () => {
    const api = fakeApi({
      getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, appIcon: "obsidian" as const })),
    })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }))
    await act(async () => {})
    const panel = within(screen.getByRole("tabpanel", { name: "Appearance" }))
    // The Ember theme tile shares its name with the Ember icon tile.
    const icons = within(
      panel.getByRole("heading", { name: "App icon" }).closest(".settingsGroup") as HTMLElement,
    )
    const pressed = (name: string) =>
      icons.getByRole("button", { name }).getAttribute("aria-pressed")
    expect(
      ["Default", "Obsidian Dark", "Macro", "Aqua", "Night", "Ember"].map((name) => pressed(name)),
    ).toEqual(["true", "false", "false", "false", "false", "false"])
    fireEvent.click(icons.getByRole("button", { name: "Obsidian Dark" }))
    expect(api.setAppIcon).toHaveBeenCalledWith("obsidian-dark")
  })
  it("names every theme in the interface language, as a word, and applies the one chosen", async () => {
    const api = fakeApi({ setTheme: vi.fn(async () => {}) })
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }))
    await act(async () => {})
    const panel = within(screen.getByRole("tabpanel", { name: "Appearance" }))
    // The default app icon tile shares its name with the default theme tile.
    const themes = within(
      panel.getByRole("heading", { name: "Theme" }).closest(".settingsGroup") as HTMLElement,
    )
    expect(themes.getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe(
      "true",
    )
    expect(themes.queryByRole("button", { name: "midnight" })).toBeNull()
    fireEvent.click(themes.getByRole("button", { name: "Midnight" }))
    expect(api.setTheme).toHaveBeenCalledWith("midnight")
  })
  it("leaves the app icon out of Appearance where the system ignores it", async () => {
    await renderApp(
      fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, appIconSupported: false })) }),
    )
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }))
    await act(async () => {})
    const panel = within(screen.getByRole("tabpanel", { name: "Appearance" }))
    expect(panel.queryByText("App icon")).toBeNull()
    expect(panel.getByText("Theme")).toBeTruthy()
  })
})

describe("theme application", () => {
  it("applies the workspace theme to the document and remembers it for the next boot", async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    await renderApp(
      fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, theme: "matrix" as const })) }),
    )
    expect(document.documentElement.dataset.theme).toBe("matrix")
    expect(storage.get("otis.theme")).toBe("matrix")
  })
})

describe("tool run condensing", () => {
  const entries = [
    { id: 1, kind: "message", speaker: "You", text: "fix the shell" },
    {
      id: 2,
      kind: "tool",
      speaker: "Tool",
      text: "Searching files: keydown",
      activityKind: "file_search",
    },
    {
      id: 3,
      kind: "tool",
      speaker: "Tool",
      text: "Reading files: AppShell.tsx",
      activityKind: "file_read",
    },
    {
      id: 4,
      kind: "tool",
      speaker: "Tool",
      text: "Running command: bun test",
      activityKind: "shell",
    },
    {
      id: 5,
      kind: "tool",
      speaker: "Tool",
      text: "Editing file: AppShell.tsx",
      activityKind: "file_edit",
      diff: "@@ -1 +1 @@\n-old\n+new",
    },
    { id: 6, kind: "message", speaker: "Otis", text: "Done." },
  ] satisfies TranscriptEntry[]

  it("condenses consecutive tool activity behind one row that expands into list rows on click", async () => {
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries })) }))

    // Collapsed: user message, one run row, answer — the edit joins the run, and the run's
    // actions mount nothing.
    expect(document.querySelectorAll(".transcriptEntry")).toHaveLength(3)
    const run = screen.getByRole("button", {
      name: "4 tool actions, latest: Editing file: AppShell.tsx",
    })
    // A settled run sums up what it did kind by kind, the edit with the lines it changed, each
    // part after the first led by its dot.
    expect([...run.querySelectorAll(".toolRun-part")].map((part) => part.textContent)).toEqual([
      "1 search",
      "·1 file read",
      "·1 command",
      "·1 change+1−1",
    ])
    expect(screen.queryByText("Searching files: keydown")).toBeNull()
    expect(screen.queryByText("Reading files: AppShell.tsx")).toBeNull()

    fireEvent.click(run)
    // Expanding flattens the actions into ordinary virtualized rows beside the run's row, indented
    // as its.
    expect(document.querySelectorAll(".transcriptEntry")).toHaveLength(7)
    expect(document.querySelectorAll(".transcriptEntry-inRun")).toHaveLength(4)
    expect(screen.getByText("Searching files: keydown")).toBeTruthy()
    expect(screen.getByText("Reading files: AppShell.tsx")).toBeTruthy()
    expect(screen.getAllByText("Running command: bun test")).toHaveLength(1)
    // The edit's row keeps its line counts, and its patch unfolds on click.
    const transcript = document.querySelector(".conversation") as HTMLElement
    const edit = transcript.querySelector(".toolCard-toggle") as HTMLElement
    expect(edit.title).toBe("Editing file: AppShell.tsx")
    expect(edit.querySelector(".headerDiff")?.textContent).toBe("+1−1")
    expect(transcript.querySelector(".diffLine")).toBeNull()
    fireEvent.click(edit)
    expect(transcript.querySelectorAll(".diffLine")).toHaveLength(2)
    fireEvent.click(edit)
    expect(transcript.querySelector(".diffLine")).toBeNull()

    fireEvent.click(run)
    expect(document.querySelectorAll(".transcriptEntry")).toHaveLength(3)
    expect(screen.queryByText("Searching files: keydown")).toBeNull()
  })
})

describe("find in session", () => {
  const entries = [
    { id: 1, kind: "message", speaker: "You", text: "Where is the keydown handler?" },
    { id: 2, kind: "message", speaker: "Otis", text: "The handler lives in AppShell." },
    {
      id: 3,
      kind: "tool",
      speaker: "Tool",
      text: "Reading files: AppShell.tsx",
      activityKind: "file_read",
    },
    { id: 4, kind: "message", speaker: "Otis", text: "It binds the palette and the terminal." },
  ] satisfies TranscriptEntry[]
  const found = () => document.querySelector('[aria-current="true"]')?.getAttribute("data-entry-id")

  it("opens on ⌘F, steps through occurrences with wraparound, and closes on Escape", async () => {
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries })) }))
    expect(screen.queryByLabelText("Find in session")).toBeNull()
    const prompt = screen.getByLabelText("Prompt")
    prompt.focus()
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    await act(async () => {})
    const input = screen.getByLabelText("Find in session") as HTMLInputElement
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: "handler" } })
    await act(async () => {})
    expect(screen.getByText("1 of 2")).toBeTruthy()
    expect(found()).toBe("1")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(screen.getByText("2 of 2")).toBeTruthy()
    expect(found()).toBe("2")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(screen.getByText("1 of 2")).toBeTruthy()
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true })
    expect(screen.getByText("2 of 2")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Previous match" }))
    expect(screen.getByText("1 of 2")).toBeTruthy()
    // Tool rows count: the file name is in the activity text.
    fireEvent.change(input, { target: { value: "appshell" } })
    await act(async () => {})
    expect(screen.getByText("1 of 2")).toBeTruthy()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(found()).toBe("3")
    fireEvent.change(input, { target: { value: "nowhere" } })
    await act(async () => {})
    expect(screen.getByText("No matches")).toBeTruthy()
    expect(document.querySelector('[aria-current="true"]')).toBeNull()
    // Closing hands focus back to the composer.
    fireEvent.keyDown(input, { key: "Escape" })
    expect(screen.queryByLabelText("Find in session")).toBeNull()
    expect(document.activeElement).toBe(prompt)
  })

  it("is a palette action and stays closed on an empty session, even once entries arrive", async () => {
    let emit!: (event: DesktopEvent) => void
    await renderApp(
      fakeApi({
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    await act(async () => {})
    expect(screen.queryByLabelText("Find in session")).toBeNull()
    // The palette offers no find on the home screen either.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Find in session/ })).toBeNull()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    act(() => emit({ type: "transcript", revision: 2, ops: [{ op: "upsert", entry: entries[0] }] }))
    expect(screen.getByText("Where is the keydown handler?")).toBeTruthy()
    expect(screen.queryByLabelText("Find in session")).toBeNull()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    fireEvent.click(screen.getByRole("button", { name: /Find in session/ }))
    await act(async () => {})
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByLabelText("Find in session")).toBeTruthy()
  })

  it("opens in the active pane only, and a focus change opens nothing", async () => {
    let emit!: (event: DesktopEvent) => void
    // Two sessions side by side; focusing one makes its session the snapshot's, as the daemon does.
    const sessions = [
      { id: "session-1", title: "Test session", dirName: "ws-0123456789ab" },
      { id: "other", title: "Other", dirName: "ws-0123456789ab" },
    ]
    const focusOn = (focused: number) => ({
      session: { id: sessions[focused - 1].id, title: sessions[focused - 1].title },
      runtimes: sessions.map((session, index) => ({
        ...SNAPSHOT.runtimes[0],
        runtime: index + 1,
        session,
        focused: focused === index + 1,
      })),
    })
    const other = [
      { id: 9, kind: "message", speaker: "Otis", text: "Other pane." },
    ] satisfies TranscriptEntry[]
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          entries,
          ...focusOn(1),
          panes: [1, 2],
          transcripts: { 2: other },
        })),
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )
    const pane = (runtime: number) =>
      document.querySelector(`.conversation[data-runtime="${runtime}"]`) as HTMLElement
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    await act(async () => {})
    expect(screen.getAllByLabelText("Find in session")).toHaveLength(1)
    // With an empty pane focused, the palette offers no find: there is nothing to search there.
    act(() => emit({ type: "status", revision: 2, status: focusOn(2) }))
    act(() => emit({ type: "transcript", revision: 3, ops: [{ op: "reset", entries: [] }] }))
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Find in session/ })).toBeNull()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => {})
    act(() => emit({ type: "transcript", revision: 4, ops: [{ op: "reset", entries: other }] }))
    expect(within(pane(1)).getByLabelText("Find in session")).toBeTruthy()
    expect(screen.getAllByLabelText("Find in session")).toHaveLength(1)
    expect(within(pane(2)).queryByLabelText("Find in session")).toBeNull()
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    await act(async () => {})
    expect(within(pane(2)).getByLabelText("Find in session")).toBeTruthy()
  })
})

describe("changes tab", () => {
  const edit = (id: number, path: string, diff: string): TranscriptEntry => ({
    id,
    kind: "tool",
    speaker: "Tool",
    text: `Editing file: ${path.slice(path.lastIndexOf("/") + 1)}`,
    activityKind: "file_edit",
    activityAction: "edit",
    activitySubject: path,
    diff,
  })
  const entries = [
    { id: 1, kind: "message", speaker: "You", text: "Rename the handler." },
    edit(2, "src/shell/AppShell.tsx", "@@ -1,2 +1,2 @@\n-const a = 1\n+const b = 1\n context"),
    edit(3, "README.md", "@@ -1 +1,2 @@\n # Otis\n+A terminal agent."),
    edit(4, "src/shell/AppShell.tsx", "@@ -5 +5 @@\n-old\n+new"),
    { id: 5, kind: "message", speaker: "Otis", text: "Done." },
  ] satisfies TranscriptEntry[]

  it("lists the session's edited files with their totals and patches in the side panel", async () => {
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries })) }))
    const rail = document.querySelector(".workspaceRail") as HTMLElement
    fireEvent.click(within(rail).getByRole("tab", { name: "Changes" }))
    const files = rail.querySelectorAll(".changeFile")
    expect(files).toHaveLength(2)
    // Files in the order first touched; both edits of one file add up and show in sequence.
    expect(files[0].querySelector(".changeFile-name")?.textContent).toBe("AppShell.tsx")
    expect(files[0].querySelector(".changeFile-folder")?.textContent).toBe("src/shell")
    expect(files[0].querySelector(".headerDiff")?.textContent).toBe("+2−2")
    expect(files[0].querySelectorAll(".diffView")).toHaveLength(2)
    expect(files[1].querySelector(".changeFile-name")?.textContent).toBe("README.md")
    expect(files[1].querySelector(".changeFile-folder")).toBeNull()
    expect(files[1].querySelector(".headerDiff")?.textContent).toBe("+1−0")
    expect(files[1].querySelectorAll(".diffLine-add")).toHaveLength(1)
  })

  it("follows the focused pane", async () => {
    let emit!: (event: DesktopEvent) => void
    // Two sessions side by side; focusing one makes its session the snapshot's, as the daemon does.
    const sessions = [
      { id: "session-1", title: "Test session", dirName: "ws-0123456789ab" },
      { id: "other", title: "Other", dirName: "ws-0123456789ab" },
    ]
    const focusOn = (focused: number) => ({
      session: { id: sessions[focused - 1].id, title: sessions[focused - 1].title },
      runtimes: sessions.map((session, index) => ({
        ...SNAPSHOT.runtimes[0],
        runtime: index + 1,
        session,
        focused: focused === index + 1,
      })),
    })
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({
          ...SNAPSHOT,
          entries,
          ...focusOn(1),
          panes: [1, 2],
          transcripts: {
            2: [
              { id: 9, kind: "message", speaker: "Otis", text: "No edits." },
            ] satisfies TranscriptEntry[],
          },
        })),
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      }),
    )
    const rail = () => document.querySelector(".workspaceRail") as HTMLElement
    fireEvent.click(within(rail()).getByRole("tab", { name: "Changes" }))
    expect(rail().querySelectorAll(".changeFile")).toHaveLength(2)
    // The other pane has no edits and nothing else fills the rail, so it leaves; back again, the
    // tab returns still selected.
    act(() => emit({ type: "status", revision: 2, status: focusOn(2) }))
    expect(document.querySelector(".workspaceRail")).toBeNull()
    act(() => emit({ type: "status", revision: 3, status: focusOn(1) }))
    expect(within(rail()).getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe(
      "true",
    )
    expect(rail().querySelectorAll(".changeFile")).toHaveLength(2)
  })

  it("is the only tab when nothing else has content", async () => {
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries })) }))
    const rail = document.querySelector(".workspaceRail") as HTMLElement
    expect(
      within(rail)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Changes"])
    expect(within(rail).getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe(
      "true",
    )
  })

  it("is reason enough to offer the hidden side panel", async () => {
    await renderApp(
      fakeApi({
        getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries, agentsPanelVisible: false })),
      }),
    )
    expect(screen.getByRole("button", { name: "Show side panel" })).toBeTruthy()
    cleanup()
    await renderApp(fakeApi({ getSnapshot: vi.fn(async () => ({ ...SNAPSHOT, entries: [] })) }))
    expect(document.querySelector(".workspaceRail")).toBeNull()
  })
})

describe("alert sound", () => {
  const session = (runtime: number, busy: boolean): DesktopSnapshot["runtimes"][0] => ({
    runtime,
    session: { id: `s${runtime}`, title: `Session ${runtime}`, dirName: "ws" },
    focused: runtime === 1,
    busy,
    unseen: false,
    failed: false,
    diffs: { added: 0, removed: 0 },
    workspace: { label: "ws", path: WS },
    contextTokens: 0,
  })
  const ask = (id: number): PendingPermission => ({
    id,
    kind: "shell",
    label: "Running command: bun test",
    resources: ["bun test"],
    runtime: 1,
    sessionTitle: "Session 1",
  })

  it("sounds once per finished session or new request, only off screen and only when on", async () => {
    let emit!: (event: DesktopEvent) => void
    const api = fakeDesktopApi(
      { ...SNAPSHOT, alertSound: true, runtimes: [session(1, true), session(2, true)] },
      {
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      },
    )
    const plays: string[] = []
    vi.stubGlobal(
      "Audio",
      class {
        constructor(readonly src: string) {}
        play() {
          plays.push(this.src)
          return Promise.resolve()
        }
      },
    )
    const hasFocus = vi.fn(() => false)
    Object.defineProperty(document, "hasFocus", { value: hasFocus, configurable: true })
    try {
      await renderApp(api)
      expect(plays).toHaveLength(0)
      const status = (revision: number, status: Partial<DesktopSnapshot>) =>
        act(() => emit({ type: "status", revision, status }))

      // One session finishes while the other keeps working: one sound.
      status(2, { runtimes: [session(1, false), session(2, true)] })
      expect(plays).toHaveLength(1)
      expect(plays[0]).toMatch(/task_completed/)
      // A tool asks; the same request restated is not a new ask, the next one is.
      status(3, { permission: ask(7) })
      status(4, { permission: ask(7), busy: true })
      expect(plays).toHaveLength(2)
      status(5, { permission: ask(8) })
      expect(plays).toHaveLength(3)
      // In front, the window already shows it.
      hasFocus.mockReturnValue(true)
      status(6, { permission: ask(9), runtimes: [session(1, false), session(2, false)] })
      expect(plays).toHaveLength(3)
      // Off, nothing sounds.
      hasFocus.mockReturnValue(false)
      status(7, { alertSound: false, runtimes: [session(1, true)] })
      status(8, { permission: ask(10), runtimes: [session(1, false)] })
      expect(plays).toHaveLength(3)
    } finally {
      vi.unstubAllGlobals()
      delete (document as { hasFocus?: unknown }).hasFocus
    }
  })
})

describe("serving other devices from Settings", () => {
  it("turns serving on and off, picks the network, and shows where to pair with the token hidden", async () => {
    let emit!: (event: DesktopEvent) => void
    const api = fakeDesktopApi(
      snapshotFixture({
        serve: {
          enabled: false,
          host: "100.101.2.3",
          networks: [
            { address: "100.101.2.3", via: "Tailscale" },
            { address: "192.168.1.24", via: "en0" },
          ],
          listening: null,
        },
      }),
      {
        subscribe: vi.fn((listener) => {
          emit = listener
          return () => {}
        }),
      },
    )
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    const toggle = screen.getByRole("switch", { name: "Remote access" })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(screen.queryByRole("combobox", { name: "Listen on" })).toBeNull()
    expect(screen.getByText(/Work on this machine from Otis on another device/)).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(api.setServe).toHaveBeenCalledWith(true, "100.101.2.3"))
    // The runtime answers through its status: now listening, with addresses and the token.
    await act(async () => {
      emit({
        type: "status",
        revision: 99,
        status: {
          serve: {
            enabled: true,
            host: "100.101.2.3",
            networks: [
              { address: "100.101.2.3", via: "Tailscale" },
              { address: "192.168.1.24", via: "en0" },
            ],
            listening: {
              port: 7331,
              urls: [{ url: "ws://100.101.2.3:7331", via: "Tailscale" }],
              token: "a".repeat(64),
            },
          },
        },
      })
    })
    expect(screen.getByRole("switch", { name: "Remote access" }).getAttribute("aria-checked")).toBe(
      "true",
    )
    expect(screen.getByText("Listening at ws://100.101.2.3:7331")).toBeTruthy()
    expect(screen.getByText("ws://100.101.2.3:7331")).toBeTruthy()
    expect(screen.getByText("Address on Tailscale")).toBeTruthy()
    expect(screen.queryByText("a".repeat(64))).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Show token" }))
    expect(screen.getByText("a".repeat(64))).toBeTruthy()
    const address = screen.getByRole("combobox", { name: "Listen on" }) as HTMLSelectElement
    expect(Array.from(address.options).map((option) => option.textContent)).toEqual([
      "Tailscale · 100.101.2.3",
      "en0 · 192.168.1.24",
      "All networks",
    ])
    fireEvent.change(address, { target: { value: "0.0.0.0" } })
    await waitFor(() => expect(api.setServe).toHaveBeenLastCalledWith(true, "0.0.0.0"))
    // The switch stays disabled until that change settles, so it takes a click only after.
    const toggleOff = screen.getByRole("switch", { name: "Remote access" }) as HTMLButtonElement
    await waitFor(() => expect(toggleOff.disabled).toBe(false))
    fireEvent.click(toggleOff)
    await waitFor(() => expect(api.setServe).toHaveBeenLastCalledWith(false, "100.101.2.3"))
  })

  it("shows why serving could not start and keeps the switch off", async () => {
    const api = fakeDesktopApi(
      snapshotFixture({
        serve: { enabled: false, host: "192.168.1.24", networks: [], listening: null },
      }),
      { setServe: vi.fn(async () => ({ ok: false as const, reason: "Port 7331 is in use." })) },
    )
    await renderApp(api)
    fireEvent.click(screen.getByRole("button", { name: "Settings" }))
    await act(async () => {})
    fireEvent.click(screen.getByRole("tab", { name: "General" }))
    fireEvent.click(screen.getByRole("switch", { name: "Remote access" }))
    expect(await screen.findByText("Port 7331 is in use.")).toBeTruthy()
    expect(screen.getByRole("switch", { name: "Remote access" }).getAttribute("aria-checked")).toBe(
      "false",
    )
  })
})
