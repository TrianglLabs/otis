// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  DesktopApi,
  DesktopEvent,
  DesktopSnapshot,
  PendingPermission,
} from "../../../src/desktop/contracts.js"
import { ConversationView } from "../../../src/desktop/renderer/features/conversation/Transcript.js"
import { DesktopProvider } from "../../../src/desktop/renderer/runtime.js"
import { DesktopViewStore } from "../../../src/desktop/renderer/state.js"

// Happy DOM has no layout; the footer slot is all the approval card needs from the virtualizer.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    components,
    context,
  }: {
    components?: { Footer?: (props: { context: unknown }) => ReactNode }
    context: unknown
  }) => <div>{components?.Footer ? <components.Footer context={context} /> : null}</div>,
}))

afterEach(() => cleanup())

const permission: PendingPermission = {
  id: 7,
  kind: "shell",
  label: "Running command: bun test",
  resources: ["bun test"],
  runtime: 1,
  sessionTitle: "Test session",
}

const SNAPSHOT: DesktopSnapshot = {
  busy: true,
  phase: "working",
  speed: null,
  usage: null,
  model: { id: "m", provider: "fireworks", supportsImageInput: false },
  modelState: "ready",
  modelError: undefined,
  session: { id: "session-1", title: "Test session" },
  artifacts: [],
  needsWorkspace: false,
  sessions: [],
  recentArtifacts: [],
  projects: [],
  contextTokens: undefined,
  contextLimit: 32_768,
  diffs: { added: 0, removed: 0 },
  permission,
  permissionQueue: 0,
  runtimes: [
    {
      runtime: 1,
      session: { id: "session-1", title: "Test session", dirName: "ws" },
      focused: true,
      busy: true,
      unseen: false,
      failed: false,
      diffs: { added: 0, removed: 0 },
      workspace: { label: "ws", path: "/ws" },
      contextTokens: 0,
    },
  ],
  working: 0,
  panes: [1],
  paneAxis: "row",
  stats: undefined,
  modelLoad: null,
  modelDownloads: {},
  subagents: [],
  agentsPanelVisible: true,
  terminal: false,
  workspacePanelWidths: {},
  freshAchievements: [],
  theme: "default",
  textSize: "default",
  appIcon: "obsidian",
  language: "system",
  thinkingVisible: false,
  notifyOnCompletion: true,
  keepAwake: false,
  alertSound: false,
  offlineFallback: true,
  offline: null,
  otherAgentsEnabled: true,
  cli: null,
  permissionMode: "ask",
  localThinking: null,
  hostedConfigured: {
    fireworks: true,
    together: false,
    baseten: false,
    primeintellect: false,
    river: false,
    openrouter: false,
  },
  hiddenModels: [],
  favoriteModels: [],
  primeTeamId: null,
  pairConfigured: false,
  pairEndpoints: {},
  servers: {},
  routines: [],
  debug: false,
  platform: "darwin",
  appIconSupported: true,
  version: "0.0.0-test",
  update: { status: "idle" },
  remote: null,
  remoteSaved: null,
  serve: null,
  runtimePlatform: "darwin",
  workspace: { label: "ws", path: "/ws" },
  entries: [],
  transcripts: {},
  revision: 1,
}

/** The conversation with the given approval request pinned to the transcript's end. */
async function renderConversation(pending: PendingPermission) {
  let listener: ((event: DesktopEvent) => void) | undefined
  const respondToPermission = vi.fn(async () => {})
  const api = {
    getSnapshot: async () => ({ ...SNAPSHOT, permission: pending }),
    getWindowState: async () => ({ fullscreen: false }),
    subscribeWindowState: () => () => {},
    listModels: async () => [],
    listModelScores: async () => ({}),
    respondToPermission,
    subscribe: (next: (event: DesktopEvent) => void) => {
      listener = next
      return () => {
        listener = undefined
      }
    },
  } as unknown as DesktopApi
  const store = new DesktopViewStore(api)
  await store.start()
  const view = render(
    <DesktopProvider value={{ api, store }}>
      <ConversationView homeView="home" onHomeView={() => {}} />
    </DesktopProvider>,
  )
  return {
    ...view,
    respondToPermission,
    /** A newer request replaces the card, the way the main process supersedes a cancelled one. */
    replace: (next: PendingPermission, status: Partial<DesktopSnapshot> = {}) =>
      act(() =>
        listener?.({
          type: "status",
          revision: 2,
          status: { ...SNAPSHOT, ...status, permission: next },
        }),
      ),
  }
}

describe("PermissionCard", () => {
  it.each([
    ["Deny", false],
    ["Allow once", true],
  ] as const)("%s responds to the currently displayed request", async (name, allow) => {
    const { getByRole, respondToPermission, replace } = await renderConversation(permission)
    replace({
      ...permission,
      id: 8,
      label: "Running command: bun run check",
      resources: ["bun run check"],
    })
    expect(respondToPermission).not.toHaveBeenCalled()
    fireEvent.click(getByRole("button", { name }))
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(8, allow)
  })

  it("names the asking session when it is not the one on screen, and counts the queue", async () => {
    const focused = {
      runtime: 2,
      session: { id: "session-2", title: "On screen", dirName: "ws" },
      focused: true,
      busy: false,
      unseen: false,
      failed: false,
      diffs: { added: 0, removed: 0 },
      workspace: { label: "ws", path: "/ws" },
      contextTokens: 0,
    }
    const { queryByText, replace } = await renderConversation(permission)
    expect(queryByText("Test session")).toBeNull()
    await act(() =>
      replace(
        { ...permission, runtime: 1 },
        { runtimes: [focused], panes: [2], permissionQueue: 2 },
      ),
    )
    expect(queryByText("Test session")).not.toBeNull()
    expect(queryByText("+2 waiting")).not.toBeNull()
  })

  it("keeps complete multiline commands and paths readable as literal text", async () => {
    const command = `printf '<script>not markup</script>'\n${"long_argument_".repeat(100)}`
    const resources = [command, "../shared/folder with spaces/settings.json"]
    const { getByRole, queryByText, container } = await renderConversation({
      ...permission,
      resources,
    })
    const list = getByRole("list", { name: "Requested resources" })
    expect(Array.from(list.querySelectorAll("code"), (code) => code.textContent)).toEqual(resources)
    expect(container.querySelector("script")).toBeNull()
    expect(list.tabIndex).toBe(0)
    expect(queryByText("Run this command?")).toBeNull()
    expect(queryByText(permission.label)).toBeNull()
  })

  it("describes the request without requiring a resources list", async () => {
    const { getByRole, queryByRole } = await renderConversation({ ...permission, resources: [] })
    const dialog = getByRole("alertdialog", { name: "Approval needed" })
    const descriptions = dialog
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent)
    expect(descriptions).toEqual([permission.label])
    expect(queryByRole("list")).toBeNull()
    expect(getByRole("button", { name: "Deny" })).toBeTruthy()
    expect(getByRole("button", { name: "Allow once" })).toBeTruthy()
  })
})
