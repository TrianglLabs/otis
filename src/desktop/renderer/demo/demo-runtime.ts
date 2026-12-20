import type { GlobalSessionPickerItem, RecentArtifact } from "../../../app/global-sessions.js"
import type { TranscriptEntry } from "../../../app/transcript.js"
import { documentExcerpt } from "../../../artifacts/preview.js"
import type {
  ArtifactMetadata,
  ArtifactPayload,
  ArtifactReference,
  PublishedArtifactReference,
} from "../../../artifacts/types.js"
import { DOCX_MIME_TYPE } from "../../../inference/document-constraints.js"
import {
  type LocalThinkingPreferences,
  type LocalThinkingSelection,
  localThinkingCapability,
  validateLocalThinkingSelection,
} from "../../../inference/local-thinking.js"
import type {
  LocalPickerChoice,
  ModelPickerChoice,
  ModelPickerItem,
  ModelPickerStatus,
} from "../../../inference/picker-catalog.js"
import { modelKey, pickerItemKey } from "../../../inference/picker-filter.js"
import {
  HOSTED_PROVIDER_INFO,
  HOSTED_PROVIDERS,
  type HostedProvider,
  isHostedProvider,
  type ModelScores,
  SCORE_AREAS,
  type ScoreArea,
  scoreKey,
} from "../../../inference/types.js"
import type { LocalUsageDay } from "../../../local/stats.js"
import type { ManagedSkillSource } from "../../../skills/catalog.js"
import { describeToolAction, type ToolAction } from "../../../tools/activity.js"
import {
  type AnswerAddress,
  type AnswerLevel,
  type AppIcon,
  type ArtifactAssetResult,
  type ArtifactResult,
  type CatalogProvider,
  type DesktopApi,
  type DesktopAttachmentInput,
  type DesktopEvent,
  type DesktopSnapshot,
  type DesktopStatus,
  type HubDiscovery,
  type HubModelView,
  type HubRepoView,
  type LlamaCppStatus,
  MAX_PANES,
  type MemoryEntry,
  type MemoryScope,
  type ModelCatalogs,
  type ModelSelectResult,
  type OtherAgentId,
  type OtherAgentImport,
  type OtherAgentPicks,
  type PaneDrop,
  type PaneOps,
  type PaneSide,
  type ProjectSummary,
  type RoutineInput,
  type RoutineStatus,
  type RuntimeSummary,
  type SendPromptResult,
  type SessionOpResult,
  type SkillSummary,
  type SkillsSummary,
  type SubagentTraceView,
  type TextSize,
  type ThemeName,
  type TranscriptPatchOp,
  type TurnPhase,
  type WorkspacePanelTab,
} from "../../contracts.js"

/**
 * A fixture-backed DesktopApi for UI development (`?demo`). It mirrors real application semantics —
 * admission before acceptance, queued follow-ups, permission round-trips, stop — so the interface
 * is exercised honestly before it is connected to a workspace. Never used when the preload bridge
 * is present without `?demo`.
 */
type DemoHostApi = Pick<
  DesktopApi,
  "getWindowState" | "subscribeWindowState" | "getSnapshot" | "pickWorkspaceFolder"
>

const DEMO_PROMPT = "\x1b[1;32motis\x1b[0m \x1b[34m~/Projects/otis\x1b[0m % "
/** What the demo shell answers; anything else is not found. */
const DEMO_SHELL: Record<string, string> = {
  ls: "AGENTS.md    README.md    docs    package.json    src    tests\r\n",
  pwd: "/Users/you/Projects/otis\r\n",
  "git status": "On branch main\r\nnothing to commit, working tree clean\r\n",
  "bun test": " 1814 pass\r\n 0 fail\r\nRan 1814 tests across 127 files. [4.21s]\r\n",
}

/**
 * `start` is the demo query value: "onboarding", "failed" (a model that could not be prepared),
 * "local" (a managed model mid-session), "offline" (moved on-device while the network is gone),
 * "update" (an update downloading on its own, then waiting for its restart), a fixture session id
 * to show, or nothing.
 */
export function createDemoRuntime(hostApi?: DemoHostApi, start = ""): DesktopApi {
  return new DemoRuntime(hostApi, start)
}

/** The folder every demo session works in. */
const DEMO_WORKSPACE = { label: "otis", path: "/Users/you/otis" }
const DEMO_PROJECTS: ProjectSummary[] = [
  {
    dirName: "otis-demo",
    path: "/Users/dev/Projects/otis",
    label: "otis",
    pinned: true,
    sessions: 6,
    updatedAt: new Date().toISOString(),
    open: true,
  },
  {
    dirName: "notes-demo",
    path: "/Users/dev/Projects/notes",
    label: "notes",
    pinned: false,
    sessions: 1,
    updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    open: false,
  },
  {
    dirName: "oldstuff-demo",
    path: "/Users/dev/Projects/oldstuff",
    label: "oldstuff",
    pinned: false,
    sessions: 1,
    updatedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    open: false,
  },
]
/** A project's instructions, as the demo would read them from Otis's data folder. */
const DEMO_INSTRUCTIONS = new Map<string, string>([
  [
    "otis-demo",
    "Prefer bun over npm. Run the relevant tests before declaring work complete, and keep the\n" +
      "terminal UI as the center of the product.",
  ],
])

const DEMO_ROUTINE: RoutineStatus = {
  id: "routine_demo",
  name: "Morning digest",
  prompt:
    "Summarize what changed in this repository since yesterday and list what needs a decision.",
  cwd: "/Users/dev/Projects/otis",
  folder: "otis",
  schedule: { kind: "daily", time: "07:30" },
  auto: false,
  enabled: true,
  createdAt: "2026-09-28T07:00:00.000Z",
  lastRun: {
    startedAt: new Date(Date.now() - 5 * 3_600_000).toISOString(),
    finishedAt: new Date(Date.now() - 5 * 3_600_000 + 90_000).toISOString(),
    status: "complete",
    sessionId: "session_demo1",
    dirName: "otis-6b9c2f1d5a3e",
  },
  nextRunAt: new Date(Date.now() + 19 * 3_600_000).toISOString(),
}

const demoRoutine = (
  id: string,
  name: string,
  prompt: string,
  schedule: RoutineStatus["schedule"],
  over: Partial<RoutineStatus> = {},
): RoutineStatus => ({
  ...DEMO_ROUTINE,
  id,
  name,
  prompt,
  schedule,
  lastRun: undefined,
  nextRunAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  ...over,
})

/** Seven routines: enough to page the home grid, with every state a card can show. */
const DEMO_ROUTINES: RoutineStatus[] = [
  DEMO_ROUTINE,
  demoRoutine("routine_tests", "Nightly tests", "Run the full test suite and report failures.", {
    kind: "daily",
    time: "02:00",
  }),
  demoRoutine(
    "routine_deps",
    "Dependency check",
    "List outdated dependencies with their changelogs.",
    { kind: "interval", minutes: 1440 },
    {
      lastRun: {
        startedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
        finishedAt: new Date(Date.now() - 26 * 3_600_000 + 40_000).toISOString(),
        status: "error",
        error: "That model is no longer in the catalog.",
      },
    },
  ),
  demoRoutine("routine_inbox", "Inbox triage", "Sort new issues by area and urgency.", {
    kind: "interval",
    minutes: 60,
  }),
  demoRoutine(
    "routine_notes",
    "Release notes draft",
    "Draft release notes from merged pull requests.",
    { kind: "daily", time: "17:00" },
    { enabled: false, nextRunAt: undefined },
  ),
  demoRoutine("routine_lint", "Lint sweep", "Fix lint warnings and open a summary.", {
    kind: "interval",
    minutes: 180,
  }),
  demoRoutine("routine_docs", "Docs check", "Find documentation that disagrees with the code.", {
    kind: "daily",
    time: "11:30",
  }),
]

/**
 * `?demo=work`, the website's hero: a product lead's morning before a launch. Three other
 * conversations are open, two still working, and the launch plan waits to be updated.
 */
const WORK_FOLDER = { label: "Launch", path: "/Users/you/Documents/Launch" }
const workRuntime = (
  runtime: number,
  id: string,
  title: string,
  over: Partial<RuntimeSummary> = {},
): RuntimeSummary => ({
  runtime,
  session: { id, title, dirName: "launch-demo" },
  focused: false,
  busy: false,
  unseen: false,
  failed: false,
  diffs: { added: 0, removed: 0 },
  workspace: WORK_FOLDER,
  contextTokens: 9_400,
  ...over,
})
const workSession = (id: string, title: string, detail: string) => ({
  id,
  title,
  detail,
  dirName: "launch-demo",
  workspaceLabel: WORK_FOLDER.label,
  workspacePath: WORK_FOLDER.path,
})
const WORK_ROUTINES: RoutineStatus[] = [
  {
    ...DEMO_ROUTINE,
    id: "routine_brief",
    name: "Morning brief",
    prompt:
      "Summarize overnight news about our competitors, and flag anything in my inbox that needs a reply today.",
    cwd: WORK_FOLDER.path,
    folder: WORK_FOLDER.label,
    lastRun: {
      startedAt: new Date(new Date().setHours(7, 30, 0, 0)).toISOString(),
      finishedAt: new Date(new Date().setHours(7, 31, 20, 0)).toISOString(),
      status: "complete",
      sessionId: "work_brief",
      dirName: "launch-demo",
    },
  },
  demoRoutine(
    "routine_watch",
    "Competitor watch",
    "Check competitors' pricing pages and changelogs, and tell me what changed.",
    { kind: "daily", time: "12:00" },
    { cwd: WORK_FOLDER.path, folder: WORK_FOLDER.label },
  ),
  demoRoutine(
    "routine_metrics",
    "Weekly metrics",
    "Pull signups, activation, and churn from metrics.xlsx into a one-page summary.",
    { kind: "daily", time: "17:00" },
    { cwd: WORK_FOLDER.path, folder: WORK_FOLDER.label },
  ),
]
/** The answers the two working conversations stream once they are opened beside the plan. */
const WORK_ANSWERS: Record<string, string> = {
  work_announce: `Otis Canvas is here. Starting October 19, every Otis user can open documents, spreadsheets, and slides right beside the conversation. Ask for a change and watch it land in the file, with every saved version one click away.

Canvas works with the files you already have, on your own computer. Nothing is uploaded.`,
  work_pricing: `| | Team plan | Per seat | Annual discount |
|---|---|---|---|
| Northwind | $24 | Yes | 15% |
| Halden | $30 | Yes | 20% |
| Brightline | $199 flat | No | 10% |

Northwind cut its European prices 8% last month. Halden is the only one that still charges for SSO.`,
}

/** The demo keeps one Canvas document, reported as the first session's tab. */
/** The demo's Canvas tabs all belong to its first session. */
type DemoState = Omit<DesktopStatus, "artifacts" | "needsWorkspace"> & {
  tabs: { artifact: ArtifactMetadata; activated: number }[]
  entries: TranscriptEntry[]
}

const NO_HOSTED_KEYS: DesktopStatus["hostedConfigured"] = {
  fireworks: false,
  together: false,
  baseten: false,
  primeintellect: false,
  river: false,
  openrouter: false,
}

const SAMPLE_DIFF = `--- a/src/desktop/renderer/shell/AppShell.tsx
+++ b/src/desktop/renderer/shell/AppShell.tsx
@@ -18,7 +18,10 @@ export function AppShell() {
   useEffect(() => {
-    window.addEventListener("keydown", onKeyDown)
-    return () => window.removeEventListener("keydown", onKeyDown)
+    const target = window
+    target.addEventListener("keydown", onKeyDown)
+    return () => target.removeEventListener("keydown", onKeyDown)
   }, [api])
+
+  const platformClass = state?.platform === "darwin" ? "platform-darwin" : "platform-linux"
 }`

const FINAL_ANSWER = `The shortcut is wired up. Summary of the change:

| Piece | File | What it does |
| --- | --- | --- |
| Key handling | \`AppShell.tsx\` | ⌘B toggles the sidebar, ⌘N starts a new session |
| Cleanup | \`AppShell.tsx\` | The listener is removed when the shell unmounts |
| State | \`Sidebar.tsx\` | Collapse is local UI state; sessions come from the app |

The test suite passes: **214 tests, 0 failures**.`

const DEMO_DOCUMENT = `# Canvas documents

Otis now keeps editable documents beside the conversation while it works.

## Native workflow

- **Markdown and text** render as readable, responsive documents.
- **HTML webpages** run in an isolated, network-blocked preview.
- **PDF and Word** open from their original local bytes without sending source files to a provider.

When Otis writes or edits this file, Canvas refreshes from the workspace automatically—no copy-and-paste loop and no horizontally scrolling document.

## Math

Documents render TeX math, inline like $E = mc^2$ or on its own lines:

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

## Code and diagrams

Fenced code is colored by language, and Mermaid blocks draw inline:

\`\`\`ts
export function fit(width: number, zoom = 1) {
  return Math.round(width * zoom) // whole pixels only
}
\`\`\`

\`\`\`mermaid
flowchart LR
  File[Working file] --> Store[Artifact store] --> Canvas
\`\`\`

> The workspace file remains the source of truth, so the same tool behavior works in the CLI and headless modes.`

type DemoArtifactFixture = { metadata: ArtifactMetadata; payload: ArtifactPayload }
type DemoSavedArtifactFixture = DemoArtifactFixture & {
  metadata: ArtifactMetadata & { publication: NonNullable<ArtifactMetadata["publication"]> }
}

function demoArtifact(
  metadata: Omit<ArtifactMetadata, "revision" | "source">,
  encoding: ArtifactPayload["encoding"],
  content: ArtifactPayload["content"],
): DemoArtifactFixture {
  const complete: ArtifactMetadata = { ...metadata, revision: 1, source: "workspace" }
  return { metadata: complete, payload: { ...complete, encoding, content } as ArtifactPayload }
}

const DEMO_MARKDOWN = demoArtifact(
  {
    id: "workspace:canvas-demo.md",
    kind: "markdown",
    title: "canvas-demo.md",
    mimeType: "text/markdown",
    editable: true,
    path: "canvas-demo.md",
  },
  "utf8",
  DEMO_DOCUMENT,
)

const DEMO_PDF = demoArtifact(
  {
    id: "workspace:product-brief.pdf",
    kind: "pdf",
    title: "product-brief.pdf",
    mimeType: "application/pdf",
    editable: false,
    path: "product-brief.pdf",
  },
  "bytes",
  demoPdf(),
)

const DEMO_DOCX = demoArtifact(
  {
    id: "workspace:launch-plan.docx",
    kind: "docx",
    title: "launch-plan.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    editable: false,
    path: "launch-plan.docx",
  },
  "bytes",
  await demoDocx(
    wordTitle("Otis Canvas launch plan") +
      wordParagraph(
        wordText("Owner: ", "<w:b/>") +
          wordText("Product & Engineering    ") +
          wordText("Status: ", "<w:b/>") +
          wordText("Ready for review"),
      ) +
      wordParagraph(
        wordText(
          "Canvas keeps the working document beside the conversation, so changes remain visible while Otis reads and edits the source file.",
        ),
      ) +
      wordHeading("What ships") +
      [
        "Responsive previews for documents and webpages",
        "Live refresh for Markdown, text, and HTML",
        "Private, local rendering for PDF and Word files",
      ]
        .map((item) => wordParagraph(wordText(`•  ${item}`)))
        .join("") +
      wordHeading("Release checklist") +
      wordTable([
        ["Area", "Acceptance criterion", "State"],
        ["Documents", "Long content wraps without horizontal scrolling", "Complete"],
        ["Security", "Web previews cannot access the network", "Complete"],
        ["Sessions", "The active artifact restores with its conversation", "Complete"],
      ]) +
      wordHeading("Next step") +
      wordParagraph(
        wordText(
          "Review the format-aware editing path before enabling Word or PDF mutation. The original file remains the source of truth.",
        ),
      ),
  ),
)

const DEMO_WEBPAGE = demoArtifact(
  {
    id: "workspace:canvas-overview.html",
    kind: "html",
    title: "canvas-overview.html",
    mimeType: "text/html",
    editable: true,
    path: "canvas-overview.html",
  },
  "utf8",
  `<!doctype html><html><head><meta charset="utf-8"><title>Canvas overview</title><style>
  :root { color-scheme: dark; font: 15px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; color: #edf1f7; background: #0d1119; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: radial-gradient(circle at 82% 5%, #7157ff33, transparent 32rem), #0d1119; }
  main { width: min(920px, 100%); margin: auto; padding: clamp(28px, 6vw, 72px); }
  .eyebrow { color: #9d8cff; font: 700 12px/1 ui-monospace, monospace; letter-spacing: .14em; text-transform: uppercase; }
  h1 { max-width: 680px; margin: 18px 0; font-size: clamp(38px, 7vw, 72px); line-height: .98; letter-spacing: -.055em; }
  .lede { max-width: 610px; color: #aeb8c8; font-size: 18px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-top: 48px; }
  article { min-height: 180px; padding: 22px; border: 1px solid #ffffff17; border-radius: 16px; background: #ffffff09; box-shadow: 0 16px 50px #0004; }
  article span { color: #8e7cff; font: 600 12px/1 ui-monospace, monospace; }
  article h2 { margin: 42px 0 8px; font-size: 18px; }
  article p { margin: 0; color: #919cad; font-size: 13px; }
  </style></head><body><main><div class="eyebrow">Otis / Canvas</div><h1>Your work stays in view.</h1><p class="lede">Read, edit, and review workspace documents without breaking the conversation flow.</p><section class="grid"><article><span>01</span><h2>Work locally</h2><p>Source files stay in the workspace and previews render on-device.</p></article><article><span>02</span><h2>See every change</h2><p>Editable documents refresh as soon as Otis writes them.</p></article><article><span>03</span><h2>Keep context</h2><p>The active artifact follows its session and restores on return.</p></article></section></main></body></html>`,
)

const DEMO_SHEET = demoArtifact(
  {
    id: "workspace:trip-budget.xlsx",
    kind: "xlsx",
    title: "trip-budget.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    editable: false,
    path: "trip-budget.xlsx",
  },
  "sheets",
  {
    truncated: false,
    sheets: [
      {
        name: "Budget",
        rows: [
          ["Item", "Nights", "Per night", "Total", "Paid", "Notes"],
          ["Flights", "", "", "1,284.00", "TRUE", "Saturday out, Sunday back"],
          ["Hotel Lisboa", "5", "162.00", "810.00", "FALSE", "Breakfast included"],
          ["Car", "4", "48.50", "194.00", "FALSE", ""],
          ["Food", "6", "70.00", "420.00", "", "Estimate"],
          ["Museums & tours", "", "", "160.00", "", "Day passes"],
          [],
          ["Total", "", "", "2,868.00"],
          ["Per person", "", "", "1,434.00"],
        ],
      },
      {
        name: "Flights",
        rows: [
          ["Date", "From", "To", "Departs", "Arrives", "Price"],
          ["2026-10-17", "AMS", "LIS", "07:10", "09:05", "642.00"],
          ["2026-10-25", "LIS", "AMS", "18:40", "22:35", "642.00"],
        ],
      },
      {
        name: "Packing",
        rows: [
          ["Item", "Done"],
          ["Passports", "TRUE"],
          ["Adapters", "FALSE"],
          ["Sunscreen", "FALSE"],
        ],
      },
    ],
  },
)

/** Converted deck markup as the preview frame lays it out: shapes placed by percentage. */
const DEMO_SLIDES = demoArtifact(
  {
    id: "workspace:trip-plan.pptx",
    kind: "pptx",
    title: "trip-plan.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    editable: false,
    path: "trip-plan.pptx",
  },
  "html",
  [
    ["Lisbon, October", "Eight days, two of us, one small car.", "#1f3864", "#ffffff"],
    [
      "Where we stay",
      "Hotel Lisboa, five nights, breakfast included. Then two nights in Sintra.",
      "#ffffff",
      "#1d1d1f",
    ],
    [
      "What it costs",
      "Flights 1,284 · Hotel 810 · Car 194 · Food 420 · Tours 160",
      "#ffffff",
      "#1d1d1f",
    ],
  ]
    .map(
      ([title, body, background, color], index) =>
        `<section class="slide"><div class="frame" style="aspect-ratio:16/9;background:${background}">` +
        `<div class="shape" style="left:6%;top:12%;width:88%;height:24%"><div class="text" style="padding:0.75cqw;justify-content:center"><p style="text-align:left"><span style="font-size:5.2cqw;color:${color};font-weight:700">${title}</span></p></div></div>` +
        `<div class="shape" style="left:6%;top:42%;width:60%;height:40%"><div class="text" style="padding:0.75cqw"><p style="text-align:left;padding-left:2cqw;text-indent:-2cqw"><span class="bullet" style="font-size:2.6cqw;width:2cqw;color:${color}">•</span><span style="font-size:2.6cqw;color:${color}">${body}</span></p></div></div>` +
        `<div class="shape" style="left:72%;top:46%;width:20%;height:34%;background:${index === 0 ? "#4472c4" : "#e9e7e2"};border-radius:8%"><div class="text" style="padding:0.75cqw;justify-content:center"><p style="text-align:center"><span style="font-size:2cqw;color:${index === 0 ? "#ffffff" : "#1d1d1f"}">Day ${index + 1}</span></p></div></div>` +
        `</div><span class="n">${index + 1}</span></section>`,
    )
    .join(""),
)

// These references and hashes are fixture identities only; the demo never writes published files.
const DEMO_SAVED_WORD = await Promise.all(
  [
    {
      status: "Initial draft",
      date: "October 5",
      audience: "Internal team",
      next: "Gather feedback from the team.",
    },
    {
      status: "Review",
      date: "October 12",
      audience: "Invited testers",
      next: "Review accessibility and document previews.",
    },
    {
      status: "Approved",
      date: "October 19",
      audience: "All users",
      next: "Publish the release notes and launch.",
    },
  ].map(async (draft, index): Promise<DemoSavedArtifactFixture> => {
    const version = index + 1
    const lines = [
      `Version ${version} · ${draft.status}`,
      "A sample Word document with three saved revisions. Use the version selector above to compare the launch date, audience, and next step.",
      `This is the saved content for version ${version}. Selecting an older version leaves the latest version unchanged.`,
    ]
    const content = await demoDocx(
      wordTitle("Otis Canvas launch plan") +
        wordParagraph(wordText(lines[0], "<w:b/>")) +
        wordParagraph(wordText(lines[1])) +
        wordHeading("Launch details") +
        wordTable([
          ["Milestone", "Plan"],
          ["Launch date", draft.date],
          ["Audience", draft.audience],
          ["Status", draft.status],
        ]) +
        wordHeading("Next step") +
        wordParagraph(wordText(draft.next)) +
        wordHeading("Revision history") +
        wordParagraph(wordText(lines[2])),
    )
    const reference: PublishedArtifactReference = {
      source: "published",
      artifactId: "e786fe9e-e8bc-46c8-9d28-5f148538ab15",
      version,
      sha256: String(version).repeat(64),
      name: "launch-plan.docx",
      kind: "docx",
      sourcePath: "/Users/dev/Projects/otis/launch-plan.docx",
      excerpt: documentExcerpt("text", ["Otis Canvas launch plan", ...lines].join("\n")),
    }
    const metadata: DemoSavedArtifactFixture["metadata"] = {
      id: `published:${reference.artifactId}`,
      revision: 1,
      source: "published",
      kind: "docx" as const,
      title: reference.name,
      mimeType: DEMO_DOCX.metadata.mimeType,
      editable: false,
      publication: { reference, versions: [1, 2, 3], followingLatest: true },
    }
    return {
      metadata,
      payload: { ...metadata, encoding: "bytes", content } as ArtifactPayload,
    }
  }),
)
const DEMO_LATEST_WORD = DEMO_SAVED_WORD[2]

/** Published copies of the working-file fixtures, so home-screen document rows open in Canvas. */
const DEMO_PUBLISHED = new Map<string, DemoArtifactFixture>()
function demoPublished(
  fixture: DemoArtifactFixture,
  artifactId: string,
  version: number,
  sessionId: string,
  workspace: string,
  updatedAt: string,
): RecentArtifact {
  const reference: PublishedArtifactReference = {
    source: "published",
    artifactId,
    version,
    sha256: artifactId.replaceAll("-", "").slice(0, 8).repeat(8),
    name: fixture.metadata.title,
    kind: fixture.metadata.kind,
    sourcePath: `/Users/dev/Projects/${workspace}/${fixture.metadata.title}`,
    excerpt:
      typeof fixture.payload.content === "string"
        ? documentExcerpt(
            fixture.metadata.kind === "html" ? "html" : "text",
            fixture.payload.content,
          )
        : "OTIS / CANVAS\nDocuments stay in view.\nA native PDF preview rendered locally from the original bytes.",
  }
  DEMO_PUBLISHED.set(artifactId, fixture)
  return {
    reference,
    name: reference.name,
    kind: reference.kind,
    sessionId,
    dirName: `${workspace}-demo`,
    workspaceLabel: workspace,
    updatedAt,
  }
}
const DEMO_RECENT_ARTIFACTS: RecentArtifact[] = [
  {
    reference: DEMO_LATEST_WORD.metadata.publication.reference,
    name: DEMO_LATEST_WORD.metadata.title,
    kind: "docx",
    sessionId: "session_versions",
    dirName: "otis-demo",
    workspaceLabel: "otis",
    updatedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
  },
  demoPublished(
    DEMO_WEBPAGE,
    "3b1f2c40-5d6e-4f70-8a91-b2c3d4e5f601",
    2,
    "session_webpage",
    "otis",
    new Date(Date.now() - 3 * 3_600_000).toISOString(),
  ),
  demoPublished(
    DEMO_MARKDOWN,
    "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c62",
    1,
    "session_notes",
    "notes",
    new Date(Date.now() - 2 * 86_400_000).toISOString(),
  ),
]

const DEMO_ARTIFACTS_BY_SESSION = new Map<string, DemoArtifactFixture>([
  ["session_versions", DEMO_LATEST_WORD],
  ["session_pdf", DEMO_PDF],
  ["session_docx", DEMO_DOCX],
  ["session_webpage", DEMO_WEBPAGE],
  ["session_sheet", DEMO_SHEET],
  ["session_slides", DEMO_SLIDES],
  ["session_demo1", DEMO_MARKDOWN],
])

/** A Word package around WordprocessingML body markup, on a US Letter page with 1-inch margins. */
async function demoDocx(body: string) {
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  )
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  )
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  )
  return zip.generateAsync({ type: "uint8array" })
}

/** A run in Aptos with Word's direct formatting, such as `<w:b/>` or a half-point size. */
function wordText(text: string, format = "") {
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  return `<w:r><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="22"/>${format}</w:rPr><w:t xml:space="preserve">${escaped}</w:t></w:r>`
}

function wordParagraph(runs: string, after = 160) {
  return `<w:p><w:pPr><w:spacing w:after="${after}" w:line="276" w:lineRule="auto"/></w:pPr>${runs}</w:p>`
}

function wordTitle(text: string) {
  return wordParagraph(wordText(text, '<w:sz w:val="52"/><w:color w:val="17365D"/>'), 240)
}

function wordHeading(text: string) {
  return `<w:p><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/></w:pPr>${wordText(text, '<w:b/><w:sz w:val="30"/><w:color w:val="2F5496"/>')}</w:p>`
}

/** A full-width table with light rules and a shaded header row. */
function wordTable(rows: string[][]) {
  const rule = (edge: string) => `<w:${edge} w:val="single" w:sz="4" w:color="BFBFBF"/>`
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(rule).join("")
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>${rows
    .map(
      (row, index) =>
        `<w:tr>${row
          .map(
            (cell) =>
              `<w:tc>${index === 0 ? '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/></w:tcPr>' : ""}${wordParagraph(wordText(cell, index === 0 ? "<w:b/>" : ""), 60)}</w:tc>`,
          )
          .join("")}</w:tr>`,
    )
    .join("")}</w:tbl>`
}

function demoPdf() {
  const firstPage = `q
0.12 0.14 0.22 rg
0 650 612 142 re f
Q
BT
/F2 12 Tf
1 1 1 rg
72 738 Td
(OTIS / CANVAS) Tj
/F2 30 Tf
0 -47 Td
(Documents stay in view.) Tj
/F1 14 Tf
0 -30 Td
(A native PDF preview rendered locally from the original bytes.) Tj
0 0 0 rg
/F2 18 Tf
0 -105 Td
(Product brief) Tj
/F1 12 Tf
0 -28 Td
(Canvas gives every session a focused workspace for documents and webpages.) Tj
0 -20 Td
(Pages fit the available width and remain crisp on high-density displays.) Tj
/F2 14 Tf
0 -48 Td
(What matters) Tj
/F1 12 Tf
0 -25 Td
(1. Source files remain local and private.) Tj
0 -20 Td
(2. Long content wraps instead of forcing horizontal scrolling.) Tj
0 -20 Td
(3. The active document restores with its conversation.) Tj
ET`
  const secondPage = `BT
/F2 12 Tf
0.45 0.35 0.95 rg
72 730 Td
(IMPLEMENTATION NOTES) Tj
0 0 0 rg
/F2 28 Tf
0 -48 Td
(Designed for careful iteration) Tj
/F1 13 Tf
0 -38 Td
(PDF files are previewed without lossy conversion or external uploads.) Tj
0 -23 Td
(Editing remains disabled until a format-aware writer can preserve the file.) Tj
/F2 15 Tf
0 -58 Td
(Review checklist) Tj
/F1 12 Tf
0 -27 Td
(Responsive page sizing) Tj
0 -22 Td
(Multi-page vertical scrolling) Tj
0 -22 Td
(Session-scoped artifact restoration) Tj
0 -22 Td
(Original bytes remain the source of truth) Tj
ET`
  const stream = (content: string) =>
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> /Contents 5 0 R >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> /Contents 6 0 R >>`,
    stream(firstPage),
    stream(secondPage),
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>`,
  ]
  let document = "%PDF-1.4\n"
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(document.length)
    document += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = document.length
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  document += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return new TextEncoder().encode(document)
}

/** A repository the demo finds, sized for its 36 GB Mac. */
function demoRepo(
  id: string,
  billions: number,
  contextLength: number,
  downloads: number,
  fit: HubRepoView["fit"],
  vision = true,
): HubRepoView {
  return {
    id,
    downloads,
    likes: Math.round(downloads / 900),
    trending: Math.round(downloads / 70_000),
    parameters: billions * 1e9,
    contextLength,
    supportsImageInput: vision,
    templateTakesTools: true,
    use: "general",
    fit,
  }
}

/**
 * What Compare shows of the demo's hosted models, by score key: the intelligence index, GPQA
 * accuracy and cost per question, then input and output dollars per million tokens.
 */
const DEMO_BENCHMARKS: Record<string, [number, number, number, number, number]> = {
  gpt62sol: [80, 0.92, 0.38, 2.5, 15],
  claudeopus55: [78, 0.91, 0.42, 5, 25],
  gemini4carbon: [77, 0.9, 0.21, 2, 12],
  claudesonnet55: [72, 0.86, 0.19, 3, 15],
  kimik3: [70, 0.85, 0.05, 0.6, 2.5],
  deepseekv4pro0813: [69, 0.84, 0.03, 0.5, 1.6],
  gpt61terra: [68, 0.83, 0.06, 0.4, 2.4],
  glm53: [67, 0.82, 0.04, 0.6, 2.2],
  deepseekv41flash: [60, 0.76, 0.01, 0.12, 0.5],
  claudehaiku55: [58, 0.74, 0.05, 1, 5],
  glm53flash: [56, 0.72, 0.008, 0.1, 0.4],
  inkling2mini: [52, 0.68, 0.006, 0.08, 0.3],
}

/** What the demo finds on Hugging Face, trending first. */
const DEMO_HUB_REPOS: HubRepoView[] = [
  demoRepo("unsloth/Qwen4-35B-A3B-GGUF", 35, 1_048_576, 37_639_329, "fits"),
  demoRepo("unsloth/DeepSeek-V4.1-Flash-1214-GGUF", 748, 1_048_576, 12_480_112, "large"),
  demoRepo("unsloth/Muse-Glimmer-1.5-30B-GGUF", 30, 1_048_576, 8_302_455, "fits"),
  demoRepo("unsloth/NemoChonk-Nano-95B-A7B-GGUF", 95, 1_048_576, 4_118_904, "large", false),
  demoRepo("unsloth/Saluki-2-40B-GGUF", 40, 262_144, 2_904_331, "offload", false),
  demoRepo("ggml-org/Nanbeige4.3-3B-GGUF", 3, 524_288, 1_877_020, "fits", false),
  demoRepo("ggml-org/Ternary-Bonsai-2.5-27B-GGUF", 27, 262_144, 1_240_516, "fits", false),
  demoRepo("unsloth/Inkling-2-Mini-GGUF", 26, 1_048_576, 1_102_877, "fits"),
  demoRepo("ggml-org/Ornith-1.5-4B-GGUF", 4, 262_144, 402_118, "fits", false),
]

/**
 * A demo repository's quantizations against a 36 GB Mac: weights plus about 3 GB of cache and
 * buffers, the largest that fits short of BF16 recommended. A repository the lists show has
 * their size and window; a linked one is sized by its name and is a text model.
 */
function demoHubModel(repo: string): HubModelView {
  const listed = DEMO_HUB_REPOS.find((entry) => entry.id === repo)
  const billions = listed?.parameters
    ? listed.parameters / 1e9
    : Number(/(\d+(?:\.\d+)?)B/.exec(repo)?.[1] ?? 9)
  const gib = 1024 ** 3
  const budget = 27 * gib
  const quants = (
    [
      ["UD-IQ2_XXS", 2.6],
      ["Q3_K_M", 3.9],
      ["Q4_K_M", 4.85],
      ["UD-Q5_K_XL", 5.9],
      ["Q6_K", 6.6],
      ["Q8_0", 8.5],
      ["BF16", 16],
    ] as const
  ).map(([quant, bits]) => {
    const sizeBytes = Math.round((billions * 1e9 * bits) / 8)
    const memoryBytes = sizeBytes + 3 * gib
    const fits = memoryBytes <= budget
    const id = `hf.co/${repo}:${quant}`
    return {
      id,
      quant,
      sizeBytes,
      fits,
      cpuOffload: false,
      contextLength: fits ? 65_536 : 8_192,
      memoryBytes,
      downloaded: false,
      update: false,
      recommended: false,
    }
  })
  const best = quants.filter((quant) => quant.fits && quant.quant !== "BF16").at(-1)
  if (best) best.recommended = true
  return {
    repo,
    displayName: repo.slice(repo.indexOf("/") + 1).replace(/-GGUF$/, ""),
    contextLength: listed?.contextLength ?? 131_072,
    supportsImageInput: listed?.supportsImageInput ?? false,
    templateTakesTools: true,
    quants,
  }
}

/** A downloaded model from Hugging Face whose repository has changed it since, to update. */
const DEMO_OUTDATED = "hf.co/ggml-org/Ornith-1.5-4B-GGUF:Q8_0"

/** A quantization from the demo's Hugging Face as the local list shows it once added. */
function demoAddedChoice(id: string): LocalPickerChoice {
  const model = demoHubModel(id.slice("hf.co/".length, id.lastIndexOf(":")))
  const quant = model.quants.find((entry) => entry.id === id)
  if (!quant) throw new Error(`The demo's Hugging Face has no ${id}.`)
  const gigabytes = Math.round(quant.memoryBytes / 1024 ** 3)
  return {
    kind: "model",
    provider: "local",
    id,
    displayName: model.displayName,
    contextLength: quant.contextLength,
    supportsImageInput: model.supportsImageInput,
    available: quant.fits,
    recommended: false,
    availabilityLabel: quant.fits
      ? `Est. ${quant.contextLength / 1024}K · ${quant.quant} · ${gigabytes} GB`
      : `Needs ${gigabytes} GB`,
    quant: quant.quant,
    memoryBytes: quant.memoryBytes,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: true,
    active: false,
  }
}

const DEMO_MODELS: ModelPickerChoice[] = [
  {
    kind: "model",
    provider: "local",
    id: "Qwen/Qwen3.8-27B",
    displayName: "Qwen3.8 27B",
    contextLength: 65_536,
    supportsImageInput: true,
    available: true,
    recommended: true,
    availabilityLabel: "Est. 64K · Q4_K_M · 19 GB",
    quant: "Q4_K_M",
    memoryBytes: 20401094656,
    hasDownloadedPacking: true,
    cpuOffload: false,
    downloaded: true,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "google/gemma-4-31B-it",
    displayName: "Gemma 4 31B",
    contextLength: 65_536,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 64K · Q4_K_M · 19 GB",
    quant: "Q4_K_M",
    memoryBytes: 20401094656,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "LiquidAI/LFM2.5-24B-A2B",
    displayName: "LFM2.5 24B A2B",
    contextLength: 131_072,
    supportsImageInput: false,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 128K · Q4_0 · 16 GB",
    quant: "Q4_0",
    memoryBytes: 15_900_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "ConwayResearch/Underdog-Saluki-27B-1.0",
    displayName: "Underdog Saluki 27B",
    contextLength: 262_144,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 256K · IQ2-mix · 25 GB",
    quant: "IQ2-mix",
    memoryBytes: 25_200_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "ornith-ai/Ornith-1.5-9B",
    displayName: "Ornith 1.5 9B",
    contextLength: 262_144,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 256K · Q4_K_M · 16 GB",
    quant: "Q4_K_M",
    memoryBytes: 16_300_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "google/gemma-4-12B-it",
    displayName: "Gemma 4 12B",
    contextLength: 262_144,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 256K · Q4_0 · 13 GB",
    quant: "Q4_0",
    memoryBytes: 13_400_000_000,
    hasDownloadedPacking: true,
    cpuOffload: false,
    downloaded: true,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "LiquidAI/LFM2.5-2.6B",
    displayName: "LFM2.5 2.6B",
    contextLength: 131_072,
    supportsImageInput: false,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 128K · Q4_K_M · 4.6 GB",
    quant: "Q4_K_M",
    memoryBytes: 4_600_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "google/gemma-4-26B-A4B-it",
    displayName: "Gemma 4 26B A4B",
    contextLength: 262_144,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 256K · Q4_0 · 21 GB",
    quant: "Q4_0",
    memoryBytes: 21_400_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "thinkingmachines/Inkling-2-Mini",
    displayName: "Inkling 2 Mini",
    contextLength: 262_144,
    supportsImageInput: true,
    available: true,
    recommended: false,
    availabilityLabel: "Est. 256K · IQ4_NL · 26 GB",
    quant: "IQ4_NL",
    memoryBytes: 28_300_000_000,
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "Qwen/Qwen3.8-Flash-Next",
    displayName: "Qwen3.8 Flash Next",
    contextLength: 65_536,
    supportsImageInput: true,
    available: false,
    recommended: false,
    availabilityLabel: "Needs 96 GB",
    hasDownloadedPacking: true,
    cpuOffload: false,
    downloaded: true,
    added: false,
    active: false,
  },
  {
    // Cached on a bigger machine: too large to run here, but the weights can still be deleted.
    kind: "model",
    provider: "local",
    id: "zai-org/GLM-5.3",
    displayName: "GLM-5.3",
    contextLength: 65_536,
    supportsImageInput: false,
    available: false,
    recommended: false,
    availabilityLabel: "Needs 390 GB",
    hasDownloadedPacking: true,
    cpuOffload: false,
    downloaded: true,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "local",
    id: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
    displayName: "NemoChonk Nano 95B A7B Preview",
    contextLength: 1_048_576,
    supportsImageInput: true,
    available: false,
    recommended: false,
    availabilityLabel: "Needs 64 GB",
    hasDownloadedPacking: false,
    cpuOffload: false,
    downloaded: false,
    added: false,
    active: false,
  },
  {
    kind: "model",
    provider: "omlx",
    id: "mlx-community/Qwen3.8-27B-8bit",
    displayName: "Qwen3.8 27B 8-bit",
    baseURL: "http://127.0.0.1:8000",
    contextLength: 131_072,
    supportsImageInput: false,
    available: true,
    active: false,
    selectionKey: "omlx:mlx-community/Qwen3.8-27B-8bit",
  },
  {
    kind: "model",
    provider: "fireworks",
    id: "accounts/fireworks/models/glm-5p3",
    displayName: "GLM-5.3",
    contextLength: 1_048_576,
    supportsImageInput: false,
    available: true,
    active: true,
  },
  {
    kind: "model",
    provider: "fireworks",
    id: "accounts/fireworks/models/kimi-k3",
    displayName: "Kimi K3",
    contextLength: 262_144,
    supportsImageInput: false,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "together",
    id: "moonshotai/Kimi-K3",
    displayName: "Kimi K3",
    contextLength: 1_048_576,
    supportsImageInput: true,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "together",
    id: "deepseek-ai/DeepSeek-V4.1-Flash",
    displayName: "DeepSeek V4.1 Flash",
    contextLength: 1_048_576,
    supportsImageInput: true,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "baseten",
    id: "zai-org/GLM-5.3-Flash",
    displayName: "GLM 5.3 Flash",
    contextLength: 1_048_576,
    supportsImageInput: true,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "baseten",
    id: "deepseek-ai/DeepSeek-V4-Pro-0813",
    displayName: "DeepSeek V4 Pro 0813",
    contextLength: 1_048_576,
    supportsImageInput: false,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "anthropic/claude-opus-5.5",
    displayName: "Claude Opus 5.5",
    contextLength: 1_000_000,
    supportsImageInput: true,
    releasedAt: 1_792_000_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "anthropic/claude-sonnet-5.5",
    displayName: "Claude Sonnet 5.5",
    contextLength: 1_000_000,
    supportsImageInput: true,
    releasedAt: 1_791_900_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "anthropic/claude-haiku-5.5",
    displayName: "Claude Haiku 5.5",
    contextLength: 400_000,
    supportsImageInput: true,
    releasedAt: 1_791_800_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "google/gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    contextLength: 1_048_576,
    supportsImageInput: true,
    releasedAt: 1_793_000_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "moonshotai/kimi-k3",
    displayName: "Kimi K3",
    contextLength: 262_144,
    supportsImageInput: false,
    releasedAt: 1_788_000_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "openai/gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    contextLength: 1_048_576,
    supportsImageInput: true,
    releasedAt: 1_794_000_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "openai/gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    contextLength: 1_048_576,
    supportsImageInput: true,
    releasedAt: 1_789_000_000,
    available: true,
    active: false,
  },
  {
    kind: "model",
    provider: "openrouter",
    id: "thinkingmachines/inkling-2-mini",
    displayName: "Inkling 2 Mini",
    contextLength: 1_048_576,
    supportsImageInput: true,
    releasedAt: 1_795_000_000,
    available: true,
    active: false,
  },
]

const DEMO_ACTIVITY_TOKENS = [
  18_200, 0, 0, 32_400, 0, 58_900, 76_300, 0, 91_200, 44_800, 0, 0, 112_600, 84_100, 63_500, 0,
  128_900, 147_200, 0, 98_400, 176_800, 132_500, 0, 154_300, 201_600, 188_400, 0, 224_900, 196_700,
  251_300,
]

/** A day's total spread by share over names, leaving out any that round to nothing. */
function demoSpread(total: number, shares: Record<string, number>) {
  return Object.fromEntries(
    Object.entries(shares)
      .map(([name, part]) => [name, Math.round(total * part)] as const)
      .filter(([, count]) => count > 0),
  )
}

/** Each demo day's messages, tool calls and skills, following its tokens. */
function demoDay(tokens: number, index: number): Omit<LocalUsageDay, "date" | "tokens"> {
  return {
    messages: demoSpread(tokens / 9_000, {
      "GLM-5.3": 0.5,
      "Qwen3.8 27B": 0.25,
      "Kimi K3": 0.15,
      "Gemma 4 31B": 0.06,
      "Underdog Saluki 27B": 0.04,
    }),
    tools: demoSpread(tokens / 1_600, {
      file_read: 0.3,
      file_search: 0.18,
      file_inspect: 0.04,
      file_edit: 0.14,
      file_write: 0.05,
      shell: 0.14,
      git: 0.04,
      web_search: 0.05,
      web_read: 0.03,
      agent: 0.02,
      memory: 0.01,
    }),
    skills: demoSpread(tokens ? 1 : 0, {
      docx: index % 4 === 1 ? 1 : 0,
      pdf: index % 5 === 0 ? 2 : 0,
    }),
  }
}

const DEMO_SUBAGENT = {
  toolCallId: "demo_agent_1",
  title: "Survey sidebar focus handling",
  status: "complete" as const,
  tools: 2,
  durationMs: 1_900,
}

const DEMO_VIEW = {
  members: [
    { id: "session_demo2", dirName: "otis-demo" },
    { id: "session_demo3", dirName: "otis-demo" },
  ],
  axis: "row" as const,
}

/** The first sentence of each demo collection skill's own description. */
const DEMO_SKILL_DESCRIPTIONS: Record<string, string> = {
  architect:
    "Sketch types, signatures, and module structure before code, then stay in the loop while implementation fills in. Use for /architect, 'architect this', 'design this', or non-trivial work where jumping to code would lock in the wrong shape.",
  arena:
    "Spawn N parallel candidates at the same task, pick a base, graft the strongest parts of the losers into it. Use for /arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape.",
  "automate-me":
    'Use for "automate me", "create/update/refresh my -mode skill", "turn/capture my preferences or working style into a skill", or wanting agents to follow how the user works. Drafts or revises a personal -mode skill via create-skill + unslop, optionally pulling fresh evidence from recent transcripts.',
  "blast-radius":
    "Find what a change could break somewhere else before it ships, beyond the diff, and prove the one fact it's safe because of by running real code instead of writing it up. Use for 'blast radius of X', 'what could this break', or reviewing a small diff you don't trust.",
  bro: "Restate the last message in plain human language, with no jargon.",
  "figure-it-out":
    "Design an auditable playbook when no narrower one fits: a large migration, an ambitious multi-part change, or work a human reviews after stepping away. Scales rigor to the task, runs a hypothesis loop, and logs decisions. Use for /figure-it-out or 'figure it out'.",
  how: 'Use for "how does X work", code walkthroughs before changing something, and placement / ownership / layering questions ("where should this live", "which package owns this", "is this the right layer"). Explains subsystem architecture, runtime flow, onboarding mental models. Use why for motivation.',
  interrogate:
    'Use for "interrogate", "adversarial review", "multi-model review", "challenge this", "stress test this code", "find blind spots", or "tear this apart". Multiple LLM reviewers challenge changes from independent angles.',
  "make-bot-ui":
    "Use when building a custom UI (page, dashboard, buttons) that should wake a Grok Bot over a webhook, when the user must provide a webhook sender key, or when exposing that UI on Tailscale.",
  "no-comments":
    "Spawn Comment Sicko, fix accepted findings, and offer encodings for claimed constraints.",
  "poteto-mode":
    "poteto's agent style for concise, detailed responses, deliberate subagents, unslopped prose, simple code, and verified work. Use for poteto, /poteto-mode, or requests to work in this style.",
  recall:
    "Reconstruct your recent working context from your own chat history, live state, and the shared record (user reports, prior fixes, incidents), then hand back a tight current-state brief. Use for 'recall my work on X', 'catch me up', 'what have I been working on', 'where did I leave off', before starting or resuming work.",
  reflect:
    "Spawn three parallel review subagents over the active transcript, surface learnings, and route each to a concrete edit on an existing skill. Use when the user says reflect.",
  "setup-pstack":
    'Configure which models pstack uses per role and at what reasoning budget. Detects your available models and writes an always-applied rule that overrides the skill defaults. Use for /setup-pstack, "configure pstack models", "pstack budget", or changing pstack\'s model choices.',
  "show-me-your-work":
    "Keep a reviewable decision trail for long-running or unattended work: a TSV log with one row per decision (what, why, evidence, result). Local by default; commit it when a reviewer needs the trail to trust the result. Use for /show-me-your-work, autonomous or multi-phase runs, or work a human reviews after stepping away.",
  swarm:
    "Fan out N parallel workers, drain them, and return one report. Use for /swarm, 'swarm this', or parallel coverage, races, gauntlets, and exploration.",
  tdd: "Use only when the user explicitly asks for TDD, a failing test, or a regression test, OR when the bug has an obvious cheap local test target. Skip when the test path is unclear, expensive, integration-heavy, or not requested.",
  teach:
    "Explain a body of work plainly so a person actually understands it. Runs the `how` and `why` skills and weaves what they find into one clear explanation. Use for 'teach me this', 'help me really understand X', 'explain this change or subsystem to me'.",
  "technical-writing":
    "Layered technical-writing standard: Diátaxis structure, Google developer style sentences, STE instruction rules, Global English syntax. Use for /technical-writing or when writing or reviewing docs, RFCs, readmes, PR descriptions, or commit messages.",
  unslop: "Cut AI tells from any writing.",
  why: "Use for 'why does X work this way', 'why we picked Y', design rationale, regressions, postmortems, or data-backed thresholds. Discovers available MCPs and queries each evidence category (source control, issue tracker, long-form docs, real-time chat, infrastructure observability, error tracking, product analytics warehouse) in parallel, then returns a cited read on decisions and tradeoffs. Use how for runtime behavior.",
  autoplan:
    "Auto-review pipeline — reads the full CEO, design, eng, and DX review skills from disk…",
  benchmark: "Performance regression detection using the browse daemon.",
  "benchmark-models": "Cross-model benchmark for gstack skills.",
  brainstorming: "Explore requirements and alternatives with the user before any code is written.",
  browse: "Fast headless browser for QA testing and site dogfooding.",
  canary: "Post-deploy canary monitoring.",
  careful: "Safety guardrails for destructive commands.",
  codex: "OpenAI Codex CLI wrapper — three modes.",
  "context-restore": "Restore working context saved earlier by /context-save.",
  "context-save": "Save working context.",
  cso: "Chief Security Officer mode.",
  "design-consultation":
    "Design consultation: understands your product, researches the landscape, proposes a…",
  "design-html": "Design finalization: generates production-quality Pretext-native HTML/CSS.",
  "design-review":
    "Designer's eye QA: finds visual inconsistency, spacing issues, hierarchy problems, AI…",
  "design-shotgun":
    "Design shotgun: generate multiple AI design variants, open a comparison board, collect…",
  "devex-review": "Live developer experience audit.",
  diagram:
    "Turn an English description (or mermaid source) into a diagram triplet: the source, an…",
  "document-generate":
    "Generate missing documentation from scratch for a feature, module, or entire project.",
  "document-release": "Post-ship documentation update.",
  "executing-plans": "Work a plan step by step, checking each result before the next.",
  freeze: "Restrict file edits to a specific directory for the session.",
  "gstack-upgrade": "Upgrade gstack to the latest version.",
  guard: "Full safety mode: destructive command warnings + directory-scoped edits.",
  health: "Code quality dashboard.",
  investigate: "Systematic debugging with root cause investigation.",
  "ios-clean": "Remove the DebugBridge SPM package and all #if DEBUG wiring from an iOS app.",
  "ios-design-review": "Visual design audit for iOS apps on real hardware.",
  "ios-fix": "Autonomous iOS bug fixer.",
  "ios-qa": "Live-device iOS QA for SwiftUI apps.",
  "ios-sync": "Regenerate the iOS debug bridge against the latest upstream gstack templates.",
  "land-and-deploy": "Land and deploy workflow.",
  "landing-report": "Read-only queue dashboard for workspace-aware ship.",
  learn: "Manage project learnings.",
  "make-pdf": "Turn any markdown file into a publication-quality PDF.",
  "office-hours": "YC Office Hours — two modes.",
  "open-gstack-browser":
    "Launch GStack Browser — AI-controlled Chromium with the sidebar extension baked in.",
  "pair-agent": "Pair a remote AI agent with your browser.",
  "plan-ceo-review": "CEO/founder-mode plan review.",
  "plan-design-review": "Designer's eye plan review — interactive, like CEO and Eng review.",
  "plan-devex-review": "Interactive developer experience plan review.",
  "plan-eng-review": "Eng manager-mode plan review.",
  "plan-tune":
    "Self-tuning question sensitivity + developer psychographic for gstack (v1: observational).",
  qa: "Systematically QA test a web application and fix bugs found.",
  "qa-only": "Report-only QA testing.",
  "receiving-code-review": "Take review feedback as evidence, not as instruction to obey.",
  "requesting-code-review": "Ask for review with the context a reviewer needs.",
  retro: "Weekly engineering retrospective.",
  review: "Pre-landing PR review.",
  scrape: "Pull data from a web page.",
  "setup-browser-cookies":
    "Import cookies from your real Chromium browser into the headless browse session.",
  "setup-deploy": "Configure deployment settings for /land-and-deploy.",
  "setup-gbrain":
    "Set up gbrain for this coding agent: install the CLI, initialize a local PGLite or…",
  ship: "Ship workflow: detect + merge base branch, run tests, review diff, bump VERSION…",
  skillify:
    "Codify the most recent successful /scrape flow into a permanent browser-skill on disk.",
  spec: "Turn vague intent into a precise, executable spec in five phases.",
  "subagent-driven-development": "Delegate bounded tasks to subagents and review what comes back.",
  "sync-gbrain":
    "Keep gbrain current with this repo's code and refresh agent search guidance in CLAUDE.md.",
  "systematic-debugging": "Find the root cause with evidence before changing anything.",
  "test-driven-development":
    "Write the failing test first, then the smallest change that makes it pass.",
  unfreeze: "Clear the freeze boundary set by /freeze, allowing edits to all directories again.",
  "using-git-worktrees": "Isolate a task in its own worktree so parallel work never collides.",
  "writing-plans": "Turn an agreed design into a plan with verifiable steps.",
}

function demoSession(id: string, title: string, detail: string, workspace = "otis") {
  return {
    id,
    title,
    detail,
    dirName: `${workspace}-demo`,
    workspaceLabel: workspace,
    workspacePath: `/Users/dev/Projects/${workspace}`,
  }
}

class DemoRuntime implements DesktopApi {
  constructor(
    private readonly hostApi?: DemoHostApi,
    start = "",
  ) {
    if (start === "onboarding") {
      // A first launch: nothing configured and no weights on disk yet.
      this.#state.model = null
      this.#state.modelState = "unconfigured"
      this.#state.hostedConfigured = NO_HOSTED_KEYS
      this.#downloadedLocalIds.clear()
    } else if (start === "failed") {
      // The selected model could not be prepared: the banner above the composer says why.
      this.#state.modelState = "failed"
      this.#state.modelError = "Fireworks answered 401: the API key was rejected."
    } else if (start === "local") {
      // A managed model after a turn: the tok/s readout and the thinking control join the composer.
      this.#state.model = {
        id: "Qwen/Qwen3.8-27B",
        provider: "local",
        displayName: "Qwen3.8 27B",
        supportsImageInput: true,
      }
      this.#state.speed = { tokensPerSecond: 38.4, prefillMs: 1420, exact: true }
    } else if (start === "offline") {
      // The network went mid-session: the session moved on-device, as the chip says. The
      // transcript walks through every network notice: offline with nothing to take over, back,
      // then a model downloaded, a move to it and back, and the move now in effect.
      const returnsTo = this.#state.model?.displayName ?? "Kimi K3"
      this.#state.model = {
        id: "Qwen/Qwen3.8-27B",
        provider: "local",
        displayName: "Qwen3.8 27B",
        supportsImageInput: true,
      }
      this.#state.offline = { returnsTo }
      const entry = (entry: Omit<TranscriptEntry, "id">): TranscriptEntry => ({
        id: this.#nextId++,
        ...entry,
      })
      const notice = (network: "offline" | "online", text: string) =>
        entry({ kind: "notice", speaker: "Otis", network, text })
      const message = (speaker: "You" | "Otis", text: string) =>
        entry({ kind: "message", speaker, text })
      this.#state.entries = [
        message("You", "Summarize the release notes in three bullets."),
        notice(
          "offline",
          "No model on this machine can take over. Download one from the model picker to keep working offline",
        ),
        notice("online", "Hosted models are reachable again"),
        message(
          "Otis",
          "- Canvas renders Word files with their own styles\n- Offline fallback\n- llama.cpp 1.0",
        ),
        notice("offline", "Switched to Qwen3.8 27B on this machine"),
        message("You", "Draft a short announcement from those."),
        message(
          "Otis",
          "Otis now keeps working when your network drops, switching to a model on your machine.",
        ),
        notice("online", `Switched back to ${returnsTo}`),
        notice("offline", "Switched to Qwen3.8 27B on this machine"),
      ]
    } else if (start === "dropout") {
      // The network drops while a hosted model thinks, played live; catalogs list slowly, as on
      // a poor network, so the model lists show their loader.
      this.#catalogDelay = 1600
      setTimeout(() => this.#playDropout(), 1200)
    } else if (start === "work") {
      this.#state = {
        ...this.#state,
        session: null,
        entries: [],
        tabs: [],
        workspace: WORK_FOLDER,
        diffs: { added: 0, removed: 0 },
        freshAchievements: [],
        agentsPanelVisible: false,
        subagents: [],
        routines: WORK_ROUTINES,
        sessions: [
          workSession("work_announce", "Draft the launch announcement", "now"),
          workSession("work_pricing", "Compare competitor pricing", "now"),
          workSession("work_interviews", "Customer interview themes", "1h ago"),
          workSession("work_brief", "Morning brief", "7:30 AM"),
          workSession("work_board", "Q3 board memo", "Yesterday"),
          workSession("work_hiring", "Hiring plan for design", "2d ago"),
        ],
        runtimes: [
          { ...workRuntime(1, "", ""), session: null, focused: true, contextTokens: 0 },
          workRuntime(2, "work_announce", "Draft the launch announcement", { busy: true }),
          workRuntime(3, "work_pricing", "Compare competitor pricing", { busy: true }),
          workRuntime(4, "work_interviews", "Customer interview themes", { unseen: true }),
        ],
        panes: [1],
      }
    } else if (start === "update") {
      // The home screen, as an update starts downloading in the background.
      void this.startNewSession()
      setTimeout(() => void this.checkForUpdates(), 1200)
    } else if (start) {
      // A session running in another pane is focused; anything else is opened from the list.
      const running = this.#state.runtimes.find((entry) => entry.session?.id === start)
      void (running ? this.focusSession(running.runtime) : this.selectSession(start))
    }
  }

  #listeners = new Set<(event: DesktopEvent) => void>()
  #revision = 0
  /** The transcripts of the other sessions on screen, by runtime id. */
  readonly #transcripts = new Map<number, TranscriptEntry[]>()
  #artifactRevision = 1
  /** Activation stamps order tabs; ties never happen, as in the real store. */
  #lastActivated = 0
  #nextId = 100
  #timer: ReturnType<typeof setTimeout> | undefined
  #generation = 0
  #queued: string[] = []
  #permissionResolve: ((allow: boolean) => void) | undefined
  #modelTimer: ReturnType<typeof setTimeout> | undefined
  #modelSeq = 0
  /** How long catalogs take to list, as on a slow network; none unless a scenario says. */
  #catalogDelay = 0
  #memory: MemoryEntry[] = [
    {
      scope: "workspace",
      topic: "testing",
      date: "2026-09-12",
      text: "Session locks live in src/storage/session-lock.ts; the flaky test was timing.",
    },
    {
      scope: "workspace",
      topic: "releases",
      date: "2026-09-20",
      text: "Release notes go in CHANGELOG.md under the version heading before tagging.",
    },
    {
      scope: "global",
      topic: "general",
      date: "2026-08-03",
      text: "Prefer bun over npm for scripts and installs.",
    },
  ]
  /** Quantizations added from the demo's Hugging Face, after the curated rows. */
  #added: LocalPickerChoice[] = [demoAddedChoice(DEMO_OUTDATED)]
  /** Their downloads in progress, by id. */
  readonly #downloadTimers = new Map<string, ReturnType<typeof setInterval>>()
  /** Downloaded ones whose repository has changed their files since. */
  readonly #outdated = new Set([DEMO_OUTDATED])
  #llamaCpp: LlamaCppStatus = {
    build: "b13489",
    tested: "b13489",
    latest: "b13518",
    autoUpdate: false,
  }
  #downloadedLocalIds = new Set([
    ...DEMO_MODELS.filter((item) => item.provider === "local" && item.downloaded).map(
      (item) => item.id,
    ),
    DEMO_OUTDATED,
  ])

  async getWindowState() {
    return this.hostApi?.getWindowState() ?? { fullscreen: false }
  }

  #terminalListeners = new Set<(data: string) => void>()
  #terminalHistory = ""
  #typed = ""

  async openTerminal(): Promise<string> {
    if (!this.#state.terminal) {
      this.#terminalHistory = ""
      this.#typed = ""
      this.#state = { ...this.#state, terminal: true }
      this.#emitStatus()
      this.#print(`Last login: Mon Sep 28 09:14:02 on ttys004\r\n${DEMO_PROMPT}`)
    }
    return this.#terminalHistory
  }

  /** Demo: a line editor that answers a few commands, so the terminal can be tried. */
  async writeTerminal(data: string): Promise<void> {
    for (const char of data) {
      if (char === "\r") {
        const command = this.#typed.trim()
        this.#typed = ""
        if (command === "exit") return this.closeTerminal()
        const reply =
          DEMO_SHELL[command] ?? (command ? `zsh: command not found: ${command}\r\n` : "")
        this.#print(`\r\n${reply}${DEMO_PROMPT}`)
      } else if (char === "\u007f") {
        if (this.#typed) {
          this.#typed = this.#typed.slice(0, -1)
          this.#print("\b \b")
        }
      } else if (char === "\u0003") {
        this.#typed = ""
        this.#print(`^C\r\n${DEMO_PROMPT}`)
      } else {
        this.#typed += char
        this.#print(char)
      }
    }
  }

  /** Demo: like a shell on SIGWINCH, the prompt line is drawn again for the new width. */
  async resizeTerminal(): Promise<void> {
    if (this.#state.terminal) this.#print(`\r\x1b[K${DEMO_PROMPT}${this.#typed}`)
  }

  async closeTerminal(): Promise<void> {
    this.#state = { ...this.#state, terminal: false }
    this.#emitStatus()
  }

  subscribeTerminal(listener: (data: string) => void) {
    this.#terminalListeners.add(listener)
    return () => {
      this.#terminalListeners.delete(listener)
    }
  }

  #print(text: string) {
    this.#terminalHistory += text
    for (const listener of this.#terminalListeners) listener(text)
  }

  subscribeWindowState(listener: Parameters<DesktopApi["subscribeWindowState"]>[0]) {
    return this.hostApi?.subscribeWindowState(listener) ?? (() => {})
  }

  #state: DemoState = {
    busy: false,
    phase: "idle",
    speed: null,
    usage: {
      last: {
        promptTokens: 18_420,
        completionTokens: 612,
        totalTokens: 19_032,
        cachedPromptTokens: 17_210,
      },
      total: {
        promptTokens: 214_880,
        completionTokens: 9_340,
        totalTokens: 224_220,
        cachedPromptTokens: 171_300,
        cacheReportedPromptTokens: 214_880,
      },
    },
    model: {
      id: "accounts/fireworks/models/glm-5p3",
      provider: "fireworks",
      displayName: "GLM-5.3",
      supportsImageInput: false,
    },
    modelState: "ready",
    modelError: undefined,
    session: { id: "session_versions", title: "Canvas preview · Saved versions" },
    tabs: [{ artifact: DEMO_LATEST_WORD.metadata, activated: Date.now() }],
    workspace: { label: "~/Projects/otis", path: "/Users/dev/Projects/otis" },
    sessions: [
      demoSession("session_versions", "Canvas preview · Saved versions", "now"),
      // Held by a busy runtime off screen, so the home and palette show it working.
      demoSession("session_store", "Migrate the session store to per-runtime files", "now"),
      // These two were last on screen together; opening either brings back the pair.
      {
        ...demoSession("session_demo2", "Fix flaky session lock test", "3h ago"),
        resumable: true,
        view: DEMO_VIEW,
      },
      {
        ...demoSession("session_demo3", "Refactor GGUF cache cleanup", "Yesterday"),
        view: DEMO_VIEW,
      },
      demoSession("session_pdf", "Canvas preview · PDF", "Demo"),
      demoSession("session_docx", "Canvas preview · Word", "Demo"),
      demoSession("session_webpage", "Canvas preview · Webpage", "Demo"),
      demoSession("session_sheet", "Canvas preview · Spreadsheet", "Demo"),
      demoSession("session_slides", "Canvas preview · Slides", "Demo"),
      demoSession("session_demo1", "Canvas preview · Markdown", "Demo"),
      demoSession("session_tools", "Tool activity · every label", "Demo"),
      demoSession("session_notes", "Reading list cleanup", "2d ago", "notes"),
      // An unregistered folder: no workspace path, so opening it goes through the locate flow.
      {
        id: "session_old",
        title: "Legacy import dry run",
        detail: "2w ago",
        dirName: "oldstuff-demo",
        workspaceLabel: "oldstuff",
      },
    ],
    contextTokens: 18_420,
    contextLimit: 128_000,
    diffs: { added: 12, removed: 3 },
    permission: null,
    permissionQueue: 0,
    modelLoad: null,
    modelDownloads: {},
    runtimes: [
      {
        runtime: 1,
        session: {
          id: "session_versions",
          title: "Canvas preview · Saved versions",
          dirName: "otis-demo",
        },
        focused: true,
        busy: false,
        unseen: false,
        failed: false,
        diffs: { added: 12, removed: 3 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 18_420,
      },
      // More open sessions, one finished out of view: the strip lists them and each can be
      // dragged onto a side of the conversation, up to a grid of four.
      {
        runtime: 2,
        session: {
          id: "session_demo2",
          title: "Fix flaky session lock test",
          dirName: "otis-demo",
        },
        focused: false,
        busy: false,
        unseen: true,
        failed: false,
        diffs: { added: 0, removed: 0 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 4_200,
      },
      {
        runtime: 3,
        session: {
          id: "session_demo3",
          title: "Refactor GGUF cache cleanup",
          dirName: "otis-demo",
        },
        focused: false,
        busy: false,
        unseen: false,
        failed: false,
        diffs: { added: 31, removed: 8 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 22_900,
      },
      {
        runtime: 4,
        session: { id: "session_notes", title: "Reading list cleanup", dirName: "otis-demo" },
        focused: false,
        busy: false,
        unseen: false,
        failed: false,
        diffs: { added: 0, removed: 0 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 6_100,
      },
      {
        runtime: 5,
        session: {
          id: "session_store",
          title: "Migrate the session store to per-runtime files",
          dirName: "otis-demo",
        },
        focused: false,
        busy: true,
        unseen: false,
        failed: false,
        diffs: { added: 140, removed: 62 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 61_300,
      },
      {
        runtime: 6,
        session: { id: "session_notes_022", title: "Release notes for 0.2.2", dirName: "notes" },
        focused: false,
        busy: false,
        unseen: false,
        failed: false,
        diffs: { added: 9, removed: 0 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 3_400,
      },
    ],
    working: 0,
    panes: [1],
    paneAxis: "row",
    recentArtifacts: DEMO_RECENT_ARTIFACTS,
    projects: DEMO_PROJECTS,
    stats: {
      streak: 3,
      totalTokens: 24_909_600,
      sessionCount: 214,
      avgTokensPerSession: 116_400,
      avgSessionSeconds: 252,
      activeDays: 124,
      workspaces: 7,
      promptTokens: 19_909_600,
      completionTokens: 5_000_000,
      cachedPromptTokens: 12_740_000,
      // Kimi K3 and the 8-bit Qwen ran on servers that report no cache count.
      cacheReportedPromptTokens: 18_909_600,
      todayTokens: 412_300,
      achievements: {
        "first-session": { at: "2026-07-02T14:10:00.000Z", count: 1 },
        "local-model": { at: "2026-07-02T14:12:00.000Z", count: 1 },
        "hosted-model": { at: "2026-07-09T09:30:00.000Z", count: 1 },
        subagent: { at: "2026-07-14T16:02:00.000Z", count: 1 },
        document: { at: "2026-07-21T11:45:00.000Z", count: 1 },
        skill: { at: "2026-08-03T08:20:00.000Z", count: 1 },
        "deep-work": { at: "2026-08-18T15:00:00.000Z", count: 12 },
        "thirty-days": { at: "2026-08-24T10:00:00.000Z", count: 1 },
        "week-streak": { at: "2026-09-12T12:00:00.000Z", count: 3 },
      },
      modelUsage: {
        "GLM-5.3": {
          hosted: true,
          promptTokens: 10_240_000,
          completionTokens: 2_410_000,
          totalTokens: 12_650_000,
          cachedPromptTokens: 6_900_000,
          cacheReportedPromptTokens: 10_240_000,
        },
        "Qwen3.8 27B": {
          hosted: false,
          promptTokens: 5_380_000,
          completionTokens: 1_420_000,
          totalTokens: 6_800_000,
          cachedPromptTokens: 3_650_000,
          cacheReportedPromptTokens: 5_380_000,
        },
        "Underdog Saluki 27B": {
          hosted: false,
          promptTokens: 2_210_000,
          completionTokens: 690_000,
          totalTokens: 2_900_000,
          cachedPromptTokens: 1_480_000,
          cacheReportedPromptTokens: 2_210_000,
        },
        "Gemma 4 31B": {
          hosted: false,
          promptTokens: 1_079_600,
          completionTokens: 280_000,
          totalTokens: 1_359_600,
          cachedPromptTokens: 710_000,
          cacheReportedPromptTokens: 1_079_600,
        },
        "Kimi K3": {
          hosted: true,
          promptTokens: 640_000,
          completionTokens: 140_000,
          totalTokens: 780_000,
          cachedPromptTokens: 0,
          cacheReportedPromptTokens: 0,
        },
        "Qwen3.8 27B 8-bit": {
          hosted: false,
          promptTokens: 360_000,
          completionTokens: 60_000,
          totalTokens: 420_000,
          cachedPromptTokens: 0,
          cacheReportedPromptTokens: 0,
        },
      },
      recentActivity: DEMO_ACTIVITY_TOKENS.map((tokens, index) => {
        const day = new Date()
        day.setHours(12, 0, 0, 0)
        day.setDate(day.getDate() - (DEMO_ACTIVITY_TOKENS.length - 1 - index))
        const month = String(day.getMonth() + 1).padStart(2, "0")
        return {
          date: `${day.getFullYear()}-${month}-${String(day.getDate()).padStart(2, "0")}`,
          tokens,
          ...demoDay(tokens, index),
        }
      }),
    },
    entries: sessionTranscript("session_versions"),
    freshAchievements: ["deep-work", "week-streak"],
    agentsPanelVisible: true,
    terminal: false,
    workspacePanelWidths: {},
    theme: "default",
    textSize: "default",
    appIcon: "obsidian",
    language: "system",
    thinkingVisible: true,
    notifyOnCompletion: true,
    keepAwake: false,
    offlineFallback: true,
    offline: null,
    alertSound: false,
    otherAgentsEnabled: true,
    cli: { status: "current", path: "~/.local/bin/otis", version: "0.1.35" },
    localThinking: null,
    permissionMode: "auto",
    hostedConfigured: {
      ...NO_HOSTED_KEYS,
      openrouter: true,
      fireworks: true,
      together: true,
      baseten: true,
    },
    hiddenModels: [],
    favoriteModels: [],
    primeTeamId: null,
    pairConfigured: false,
    pairEndpoints: {},
    servers: {},
    routines: DEMO_ROUTINES,
    debug: false,
    update: { status: "current" },
    remote: null,
    // A daemon paired earlier, remembered for one-click reconnects.
    remoteSaved: "ws://linux-box:7331",
    serve: {
      enabled: false,
      host: "100.101.2.3",
      networks: [
        { address: "100.101.2.3", via: "Tailscale" },
        { address: "192.168.1.24", via: "en0" },
      ],
      listening: null,
    },
    runtimePlatform: "darwin",
    subagents: [DEMO_SUBAGENT],
  }

  async setAgentsPanelVisible(visible: boolean): Promise<void> {
    this.#state = { ...this.#state, agentsPanelVisible: visible }
    this.#emitStatus()
  }

  async setServe(enabled: boolean, host: string): Promise<SessionOpResult> {
    const serve = this.#state.serve
    if (!serve) return { ok: false, reason: "This window works on a daemon." }
    this.#state.serve = {
      ...serve,
      enabled,
      host,
      listening: enabled
        ? {
            port: 7331,
            urls: (host === "0.0.0.0"
              ? serve.networks
              : serve.networks.filter((network) => network.address === host)
            ).map(({ address, via }) => ({ url: `ws://${address}:7331`, via })),
            token: "2f7c1e9a4b8d3c6f0a1e5d9b7c3f8e2a6d4b1c9e7f3a5d8b2c6e0f4a9d1b7c3e",
          }
        : null,
    }
    this.#emitStatus()
    return { ok: true }
  }

  async setWorkspacePanelWidth(tab: WorkspacePanelTab, width: number | undefined): Promise<void> {
    // An undefined width reads as "no width" in the renderer, so nothing needs removing here.
    this.#state = {
      ...this.#state,
      workspacePanelWidths: { ...this.#state.workspacePanelWidths, [tab]: width },
    }
    this.#emitStatus()
  }

  async markAchievementsSeen(): Promise<void> {
    this.#state = { ...this.#state, freshAchievements: [] }
    this.#emitStatus()
  }

  /** Demo: each finished reply earns the next locked achievement, so the banner can be seen. */
  #earnNext() {
    const stats = this.#state.stats
    if (!stats) return
    const next = (["night-owl", "early-bird", "ten-workspaces"] as const).find(
      (id) => !stats.achievements[id],
    )
    if (!next) return
    this.#state = {
      ...this.#state,
      stats: {
        ...stats,
        achievements: { ...stats.achievements, [next]: { at: new Date().toISOString(), count: 1 } },
      },
      freshAchievements: [...this.#state.freshAchievements, next],
    }
  }

  async pinSession(id: string, dirName: string, pinned: boolean): Promise<void> {
    this.#state = {
      ...this.#state,
      sessions: this.#state.sessions.map((session) => {
        if (session.id !== id || session.dirName !== dirName) return session
        const { pinned: _, ...rest } = session
        return pinned ? { ...rest, pinned: true as const } : rest
      }),
    }
    this.#emitStatus()
  }

  async setProject(dirName: string, project: { name?: string; pinned?: boolean }): Promise<void> {
    this.#state = {
      ...this.#state,
      projects: this.#state.projects.map((entry) =>
        entry.dirName === dirName
          ? {
              ...entry,
              ...(project.name === undefined
                ? {}
                : { label: project.name.trim() || (entry.path.split("/").pop() ?? entry.path) }),
              ...(project.pinned === undefined ? {} : { pinned: project.pinned }),
            }
          : entry,
      ),
    }
    this.#emitStatus()
  }

  async readProjectInstructions(dirName: string): Promise<string> {
    return DEMO_INSTRUCTIONS.get(dirName) ?? ""
  }

  async writeProjectInstructions(dirName: string, text: string): Promise<void> {
    if (text.trim()) DEMO_INSTRUCTIONS.set(dirName, text)
    else DEMO_INSTRUCTIONS.delete(dirName)
  }

  async setThinkingVisible(visible: boolean): Promise<void> {
    this.#state = { ...this.#state, thinkingVisible: visible }
    this.#emitStatus()
  }

  async setNotifyOnCompletion(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, notifyOnCompletion: enabled }
    this.#emitStatus()
  }

  async setOfflineFallback(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, offlineFallback: enabled }
    this.#emitStatus()
  }

  async setKeepAwake(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, keepAwake: enabled }
    this.#emitStatus()
  }

  async setAlertSound(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, alertSound: enabled }
    this.#emitStatus()
  }

  #localThinking: LocalThinkingPreferences = {}
  #skillSources: ManagedSkillSource[] = [
    {
      id: "superpowers",
      url: "https://github.com/obra/superpowers",
      skills: [
        { name: "brainstorming", relativePath: "skills/brainstorming" },
        { name: "test-driven-development", relativePath: "skills/test-driven-development" },
        { name: "systematic-debugging", relativePath: "skills/systematic-debugging" },
        {
          name: "verification-before-completion",
          relativePath: "skills/verification-before-completion",
        },
        { name: "writing-plans", relativePath: "skills/writing-plans" },
        { name: "executing-plans", relativePath: "skills/executing-plans" },
        { name: "subagent-driven-development", relativePath: "skills/subagent-driven-development" },
        { name: "using-git-worktrees", relativePath: "skills/using-git-worktrees" },
        { name: "requesting-code-review", relativePath: "skills/requesting-code-review" },
        { name: "receiving-code-review", relativePath: "skills/receiving-code-review" },
      ],
    },
    {
      id: "gstack",
      url: "https://github.com/garrytan/gstack",
      skills: [
        { name: "autoplan", relativePath: "autoplan" },
        { name: "benchmark", relativePath: "benchmark" },
        { name: "benchmark-models", relativePath: "benchmark-models" },
        { name: "browse", relativePath: "browse" },
        { name: "canary", relativePath: "canary" },
        { name: "careful", relativePath: "careful" },
        { name: "codex", relativePath: "codex" },
        { name: "context-restore", relativePath: "context-restore" },
        { name: "context-save", relativePath: "context-save" },
        { name: "cso", relativePath: "cso" },
        { name: "design-consultation", relativePath: "design-consultation" },
        { name: "design-html", relativePath: "design-html" },
        { name: "design-review", relativePath: "design-review" },
        { name: "design-shotgun", relativePath: "design-shotgun" },
        { name: "devex-review", relativePath: "devex-review" },
        { name: "diagram", relativePath: "diagram" },
        { name: "document-generate", relativePath: "document-generate" },
        { name: "document-release", relativePath: "document-release" },
        { name: "freeze", relativePath: "freeze" },
        { name: "gstack-upgrade", relativePath: "gstack-upgrade" },
        { name: "guard", relativePath: "guard" },
        { name: "health", relativePath: "health" },
        { name: "investigate", relativePath: "investigate" },
        { name: "ios-clean", relativePath: "ios-clean" },
        { name: "ios-design-review", relativePath: "ios-design-review" },
        { name: "ios-fix", relativePath: "ios-fix" },
        { name: "ios-qa", relativePath: "ios-qa" },
        { name: "ios-sync", relativePath: "ios-sync" },
        { name: "land-and-deploy", relativePath: "land-and-deploy" },
        { name: "landing-report", relativePath: "landing-report" },
        { name: "learn", relativePath: "learn" },
        { name: "make-pdf", relativePath: "make-pdf" },
        { name: "office-hours", relativePath: "office-hours" },
        { name: "open-gstack-browser", relativePath: "open-gstack-browser" },
        { name: "pair-agent", relativePath: "pair-agent" },
        { name: "plan-ceo-review", relativePath: "plan-ceo-review" },
        { name: "plan-design-review", relativePath: "plan-design-review" },
        { name: "plan-devex-review", relativePath: "plan-devex-review" },
        { name: "plan-eng-review", relativePath: "plan-eng-review" },
        { name: "plan-tune", relativePath: "plan-tune" },
        { name: "qa", relativePath: "qa" },
        { name: "qa-only", relativePath: "qa-only" },
        { name: "retro", relativePath: "retro" },
        { name: "review", relativePath: "review" },
        { name: "scrape", relativePath: "scrape" },
        { name: "setup-browser-cookies", relativePath: "setup-browser-cookies" },
        { name: "setup-deploy", relativePath: "setup-deploy" },
        { name: "setup-gbrain", relativePath: "setup-gbrain" },
        { name: "ship", relativePath: "ship" },
        { name: "skillify", relativePath: "skillify" },
        { name: "spec", relativePath: "spec" },
        { name: "sync-gbrain", relativePath: "sync-gbrain" },
        { name: "unfreeze", relativePath: "unfreeze" },
      ],
    },
    {
      id: "pstack",
      url: "https://github.com/cursor/plugins/tree/main/pstack",
      path: "pstack",
      skills: [
        { name: "architect", relativePath: "pstack/skills/architect" },
        { name: "arena", relativePath: "pstack/skills/arena" },
        { name: "automate-me", relativePath: "pstack/skills/automate-me" },
        { name: "blast-radius", relativePath: "pstack/skills/blast-radius" },
        { name: "bro", relativePath: "pstack/skills/bro" },
        {
          name: "create-verification-skill",
          relativePath: "pstack/skills/create-verification-skill",
        },
        { name: "figure-it-out", relativePath: "pstack/skills/figure-it-out" },
        { name: "how", relativePath: "pstack/skills/how" },
        { name: "interrogate", relativePath: "pstack/skills/interrogate" },
        {
          name: "maintain-verification-skill",
          relativePath: "pstack/skills/maintain-verification-skill",
        },
        { name: "make-bot-ui", relativePath: "pstack/skills/make-bot-ui" },
        { name: "no-comments", relativePath: "pstack/skills/no-comments" },
        { name: "poteto-mode", relativePath: "pstack/skills/poteto-mode" },
        {
          name: "principle-attack-the-premise",
          relativePath: "pstack/skills/principle-attack-the-premise",
        },
        {
          name: "principle-boundary-discipline",
          relativePath: "pstack/skills/principle-boundary-discipline",
        },
        {
          name: "principle-build-the-lever",
          relativePath: "pstack/skills/principle-build-the-lever",
        },
        {
          name: "principle-encode-lessons-in-structure",
          relativePath: "pstack/skills/principle-encode-lessons-in-structure",
        },
        {
          name: "principle-exhaust-the-design-space",
          relativePath: "pstack/skills/principle-exhaust-the-design-space",
        },
        {
          name: "principle-experience-first",
          relativePath: "pstack/skills/principle-experience-first",
        },
        {
          name: "principle-fix-root-causes",
          relativePath: "pstack/skills/principle-fix-root-causes",
        },
        {
          name: "principle-foundational-thinking",
          relativePath: "pstack/skills/principle-foundational-thinking",
        },
        {
          name: "principle-guard-the-context-window",
          relativePath: "pstack/skills/principle-guard-the-context-window",
        },
        {
          name: "principle-laziness-protocol",
          relativePath: "pstack/skills/principle-laziness-protocol",
        },
        {
          name: "principle-make-operations-idempotent",
          relativePath: "pstack/skills/principle-make-operations-idempotent",
        },
        {
          name: "principle-migrate-callers-then-delete-legacy-apis",
          relativePath: "pstack/skills/principle-migrate-callers-then-delete-legacy-apis",
        },
        {
          name: "principle-minimize-reader-load",
          relativePath: "pstack/skills/principle-minimize-reader-load",
        },
        {
          name: "principle-model-the-domain",
          relativePath: "pstack/skills/principle-model-the-domain",
        },
        {
          name: "principle-never-block-on-the-human",
          relativePath: "pstack/skills/principle-never-block-on-the-human",
        },
        {
          name: "principle-outcome-oriented-execution",
          relativePath: "pstack/skills/principle-outcome-oriented-execution",
        },
        {
          name: "principle-prove-it-works",
          relativePath: "pstack/skills/principle-prove-it-works",
        },
        {
          name: "principle-redesign-from-first-principles",
          relativePath: "pstack/skills/principle-redesign-from-first-principles",
        },
        {
          name: "principle-separate-before-serializing-shared-state",
          relativePath: "pstack/skills/principle-separate-before-serializing-shared-state",
        },
        {
          name: "principle-sequence-verifiable-units",
          relativePath: "pstack/skills/principle-sequence-verifiable-units",
        },
        {
          name: "principle-subtract-before-you-add",
          relativePath: "pstack/skills/principle-subtract-before-you-add",
        },
        {
          name: "principle-test-behavior-not-implementation",
          relativePath: "pstack/skills/principle-test-behavior-not-implementation",
        },
        {
          name: "principle-type-system-discipline",
          relativePath: "pstack/skills/principle-type-system-discipline",
        },
        { name: "recall", relativePath: "pstack/skills/recall" },
        { name: "reflect", relativePath: "pstack/skills/reflect" },
        { name: "setup-pstack", relativePath: "pstack/skills/setup-pstack" },
        { name: "show-me-your-work", relativePath: "pstack/skills/show-me-your-work" },
        { name: "swarm", relativePath: "pstack/skills/swarm" },
        { name: "tdd", relativePath: "pstack/skills/tdd" },
        { name: "teach", relativePath: "pstack/skills/teach" },
        { name: "technical-writing", relativePath: "pstack/skills/technical-writing" },
        {
          name: "typescript-best-practices",
          relativePath: "pstack/skills/typescript-best-practices",
        },
        { name: "unslop", relativePath: "pstack/skills/unslop" },
        { name: "why", relativePath: "pstack/skills/why" },
      ],
    },
  ]

  async setLocalThinking(model: string, level: LocalThinkingSelection): Promise<void> {
    validateLocalThinkingSelection(model, level)
    if (level === "default") delete this.#localThinking[model]
    else this.#localThinking[model] = level
    this.#emitStatus()
  }

  async setPermissionMode(mode: "ask" | "auto"): Promise<void> {
    this.#state = { ...this.#state, permissionMode: mode }
    this.#emitStatus()
  }

  async setTheme(theme: ThemeName): Promise<void> {
    this.#state = { ...this.#state, theme }
    this.#emitStatus()
  }

  async setAppIcon(appIcon: AppIcon): Promise<void> {
    this.#state = { ...this.#state, appIcon }
    this.#emitStatus()
  }

  async setTextSize(textSize: TextSize): Promise<void> {
    this.#state = { ...this.#state, textSize }
    this.#emitStatus()
  }

  async setLanguage(language: DesktopStatus["language"]): Promise<void> {
    this.#state = { ...this.#state, language }
    this.#emitStatus()
  }

  async openHostedKeyPage(_provider: HostedProvider): Promise<void> {}

  async sendFeedback() {
    return { opened: true, address: "feedback@example.com" }
  }

  async setHostedApiKey(provider: HostedProvider, apiKey: string): Promise<ModelSelectResult> {
    if (!apiKey.trim())
      return { ok: false, reason: `${HOSTED_PROVIDER_INFO[provider].name} API key is required.` }
    this.#state = { ...this.#state, modelState: "starting" }
    this.#emitStatus()
    await new Promise((resolve) => setTimeout(resolve, 700))
    this.#state = {
      ...this.#state,
      modelState: "ready",
      hostedConfigured: { ...this.#state.hostedConfigured, [provider]: true },
    }
    this.#emitStatus()
    return { ok: true }
  }

  async connectLocalServers(endpoints: {
    ollama?: string
    lmStudio?: string
  }): Promise<ModelSelectResult> {
    if (!endpoints.ollama?.trim() && !endpoints.lmStudio?.trim()) {
      return { ok: false, reason: "Enter at least one Ollama, LM Studio, or NVIDIA PAIR endpoint." }
    }
    await new Promise((resolve) => setTimeout(resolve, 900))
    const saved: { ollama?: string; lmStudio?: string } = {}
    if (endpoints.ollama?.trim()) saved.ollama = endpoints.ollama.trim()
    if (endpoints.lmStudio?.trim()) saved.lmStudio = endpoints.lmStudio.trim()
    this.#state = { ...this.#state, pairConfigured: true, pairEndpoints: saved }
    this.#emitStatus()
    return { ok: true }
  }

  /** Nothing to install: after a moment the demo comes back as the restarted app would. */
  async installUpdate(): Promise<void> {
    setTimeout(() => location.replace(`${location.pathname}?demo`), 1500)
  }

  async connectRemote(): Promise<SessionOpResult> {
    return { ok: false, reason: "The demo has no daemon to connect to." }
  }

  async disconnectRemote(): Promise<void> {}

  /** Finds a newer version and downloads it over about eight seconds, so its progress can be seen. */
  async checkForUpdates(): Promise<void> {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    this.#state = { ...this.#state, update: { status: "checking" } }
    this.#emitStatus()
    await pause(900)
    for (let percent = 0; percent < 100; percent += 4) {
      this.#state = { ...this.#state, update: { status: "downloading", version: "0.3.0", percent } }
      this.#emitStatus()
      await pause(320)
    }
    this.#state = { ...this.#state, update: { status: "ready", version: "0.3.0" } }
    this.#emitStatus()
  }

  async setDebugMode(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, debug: enabled }
    this.#emitStatus()
  }

  async getSubagentTrace(toolCallId: string, seen?: number): Promise<SubagentTraceView> {
    if (!this.#state.subagents.some((run) => run.toolCallId === toolCallId))
      return { revision: 0, entries: [] }
    if (seen === 1) return { revision: 1 }
    let id = 9_000
    const entries: TranscriptEntry[] = [
      {
        id: id++,
        kind: "tool",
        speaker: "Tool",
        text: "Searching files: session lock",
        activityKind: "file_search",
        activityAction: "grep",
        activitySubject: "session lock",
        toolCallId: `${toolCallId}_t1`,
      },
      {
        id: id++,
        kind: "tool",
        speaker: "Tool",
        text: "Reading files: src/app/sessions.ts",
        activityKind: "file_read",
        activityAction: "read",
        activitySubject: "src/app/sessions.ts",
        toolCallId: `${toolCallId}_t2`,
      },
      {
        id: id++,
        kind: "message",
        speaker: "Otis",
        text: "The session lock is per-workspace and held for the duration of a turn; switching sessions waits for the lock to drain.",
      },
    ]
    return { revision: 1, entries }
  }

  async getSnapshot(): Promise<DesktopSnapshot> {
    return {
      // Native previews use the actual host; standalone fixtures retain their deterministic
      // platform.
      platform: this.hostApi ? (await this.hostApi.getSnapshot()).platform : "darwin",
      appIconSupported: true,
      version: "0.1.35",
      revision: this.#revision,
      entries: [...this.#state.entries],
      transcripts: Object.fromEntries(this.#transcripts),
      ...this.#status(),
    }
  }

  #noteSeq = 0

  #answer(address: AnswerAddress) {
    return this.#state.entries.find(
      (entry) => entry.answer?.turnSeq === address.turnSeq && entry.answer.index === address.index,
    )
  }

  /** Changes the on-screen entry with id `id` from its latest state. */
  #revise(id: number, change: (entry: TranscriptEntry) => Partial<TranscriptEntry>) {
    const entry = this.#state.entries.find((candidate) => candidate.id === id)
    if (entry) this.#patch(id, change(entry))
  }

  async addNote(runtime: number, answer: AnswerAddress, quote: string): Promise<void> {
    const entry = this.#answer(answer)
    if (!entry) return
    const id = `note_${++this.#noteSeq}`
    this.#revise(entry.id, (current) => ({
      notes: [...(current.notes ?? []), { id, answer, quote }],
    }))
    await this.writeNote(runtime, id)
  }

  /** A canned note after a model-like pause, so notes can be tried without a key. */
  async writeNote(_runtime: number, noteId: string): Promise<void> {
    const entry = this.#state.entries.find((row) => row.notes?.some(({ id }) => id === noteId))
    const note = entry?.notes?.find(({ id }) => id === noteId)
    if (!entry || !note || note.text !== undefined) return
    await new Promise((resolve) => setTimeout(resolve, 700))
    const text = `The answer asserts "${note.quote}" without showing what backs it. Worth confirming with a **test or a source** before relying on it.`
    this.#revise(entry.id, (current) => ({
      notes: current.notes?.map((each) => (each.id === noteId ? { ...each, text } : each)),
    }))
  }

  async removeNote(_runtime: number, noteId: string): Promise<void> {
    const entry = this.#state.entries.find((row) => row.notes?.some(({ id }) => id === noteId))
    if (entry)
      this.#revise(entry.id, (current) => ({
        notes: current.notes?.filter(({ id }) => id !== noteId),
      }))
  }

  /** Canned lengths after a model-like pause: the first sentence or two, or stock detail added. */
  async setAnswerLength(
    _runtime: number,
    answer: AnswerAddress,
    level: AnswerLevel,
  ): Promise<void> {
    const entry = this.#answer(answer)
    if (!entry) return
    const zoom = (current: TranscriptEntry) => current.zoom ?? { level: 0 as const, texts: {} }
    if (level !== 0 && zoom(entry).texts[level] === undefined) {
      this.#revise(entry.id, (current) => ({ zoom: { ...zoom(current), writing: level } }))
      await new Promise((resolve) => setTimeout(resolve, 700))
      const sentences = entry.text.split(/(?<=[.!?])\s/)
      const more =
        "It works this way so the version you see is always the one you can act on, while the earlier ones stay available for comparison. Nothing is lost when a newer version is saved."
      const text = {
        [-2]: sentences[0] ?? entry.text,
        [-1]: sentences.slice(0, Math.max(1, sentences.length - 1)).join(" "),
        1: `${entry.text}\n\n${more}`,
        2: `${entry.text}\n\n${more}\n\nTo go back, open the version you want from the selector and save it again as the newest; the history keeps every step.`,
      }[level]
      this.#revise(entry.id, (current) => ({
        zoom: { ...zoom(current), texts: { ...zoom(current).texts, [level]: text } },
      }))
    }
    this.#revise(entry.id, (current) => {
      const { writing: _, ...rest } = zoom(current)
      return { zoom: { ...rest, level } }
    })
  }

  async getArtifact(_runtime: number, id: string, revision: number): Promise<ArtifactResult> {
    const artifact = this.#state.tabs.find((tab) => tab.artifact.id === id)?.artifact
    if (!artifact || artifact.revision !== revision)
      return { ok: false, stale: true, reason: "This preview changed." }
    const fixture = artifact.publication
      ? DEMO_SAVED_WORD.find(
          (candidate) =>
            candidate.metadata.publication.reference.version ===
            artifact.publication?.reference.version,
        )
      : [...DEMO_ARTIFACTS_BY_SESSION.values()].find(
          (candidate) => candidate.metadata.id === artifact.id,
        )
    if (!fixture) return { ok: false, reason: "That demo artifact is unavailable." }
    return { ok: true, payload: { ...fixture.payload, ...artifact } as ArtifactPayload }
  }

  async getArtifactAsset(): Promise<ArtifactAssetResult> {
    return { ok: false, reason: "Demo documents have no workspace images." }
  }

  async saveArtifact(_runtime: number, _id: string, _revision: number): Promise<SessionOpResult> {
    return { ok: false, reason: "Demo previews do not contain original files to save." }
  }

  async openPublishedArtifact(artifactId: string, _runtime?: number): Promise<SessionOpResult> {
    const published = DEMO_PUBLISHED.get(artifactId)
    if (!published) return { ok: false, reason: "That demo artifact is unavailable." }
    this.#take(published.metadata)
    this.#emitStatus()
    return { ok: true }
  }

  async closeArtifact(_runtime: number, id: string): Promise<void> {
    const tabs = this.#state.tabs.filter((tab) => tab.artifact.id !== id)
    if (tabs.length === this.#state.tabs.length) return
    this.#state = { ...this.#state, tabs }
    this.#emitStatus()
  }

  #stamp() {
    this.#lastActivated = Math.max(Date.now(), this.#lastActivated + 1)
    return this.#lastActivated
  }

  /** A document takes the view: its tab (new, or the one with its id) gets a fresh revision. */
  #take(metadata: ArtifactMetadata) {
    const artifact = { ...metadata, revision: ++this.#artifactRevision }
    const tab = { artifact, activated: this.#stamp() }
    const tabs = this.#state.tabs.some((entry) => entry.artifact.id === artifact.id)
      ? this.#state.tabs.map((entry) => (entry.artifact.id === artifact.id ? tab : entry))
      : [...this.#state.tabs, tab]
    this.#state = { ...this.#state, tabs, agentsPanelVisible: true }
  }

  async openArtifact(
    reference: ArtifactReference,
    version?: number,
    _runtime?: number,
  ): Promise<SessionOpResult> {
    if (reference.source === "published") {
      const known = DEMO_SAVED_WORD.some((candidate) => {
        const saved = candidate.metadata.publication.reference
        return (
          saved.artifactId === reference.artifactId &&
          saved.version === reference.version &&
          saved.sha256 === reference.sha256
        )
      })
      const fixture = DEMO_SAVED_WORD.find(
        (candidate) =>
          candidate.metadata.publication.reference.version === (version ?? DEMO_SAVED_WORD.length),
      )
      if (DEMO_PUBLISHED.has(reference.artifactId))
        return this.openPublishedArtifact(reference.artifactId)
      if (!known || !fixture)
        return { ok: false, reason: "That saved demo version is unavailable." }
      this.#take({
        ...fixture.metadata,
        publication: { ...fixture.metadata.publication, followingLatest: version === undefined },
      })
      this.#emitStatus()
      return { ok: true }
    }
    if (reference.source !== "workspace")
      return { ok: false, reason: "That demo attachment is unavailable." }
    const fixture = [...DEMO_ARTIFACTS_BY_SESSION.values()].find(
      (candidate) =>
        candidate.metadata.path === reference.path && candidate.metadata.kind === reference.kind,
    )
    if (!fixture) return { ok: false, reason: "That demo artifact is unavailable." }
    this.#take(fixture.metadata)
    this.#emitStatus()
    return { ok: true }
  }

  subscribe(listener: (event: DesktopEvent) => void) {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  async sendPrompt(
    text: string,
    attachments: readonly DesktopAttachmentInput[] = [],
  ): Promise<SendPromptResult> {
    if (!text.trim() && attachments.length === 0)
      return { accepted: false, reason: "The prompt is empty." }
    const display = [
      text,
      ...attachments.map(
        (attachment) =>
          `${attachment.mimeType.startsWith("image/") ? "📎" : "📄"} ${attachment.name}`,
      ),
    ]
      .filter(Boolean)
      .join("\n")
    const images = attachments.filter((a) => a.mimeType.startsWith("image/")).map((a) => a.name)
    const documents = attachments.filter((a) => !a.mimeType.startsWith("image/"))
    const entry = {
      ...this.#entry("You", display),
      ...(attachments.length > 0 ? { messageText: text } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(documents.length > 0
        ? {
            artifacts: documents.map(
              (document, index): ArtifactReference => ({
                source: "attachment",
                sha256: index.toString(16).padStart(64, "0"),
                name: document.name,
                kind:
                  document.mimeType === "application/pdf"
                    ? "pdf"
                    : document.mimeType === DOCX_MIME_TYPE
                      ? "docx"
                      : "text",
                mimeType: document.mimeType,
              }),
            ),
          }
        : {}),
    }
    if (this.#state.busy) {
      this.#queued.push(display)
      this.#push({ ...entry, delivery: "queued" })
      return { accepted: true, delivery: "queued" }
    }
    this.#push(entry)
    this.#runTurn(display, ++this.#generation)
    return { accepted: true, delivery: "started" }
  }

  async stop() {
    this.#interrupt()
  }

  async respondToPermission(id: number, allow: boolean) {
    if (this.#state.permission?.id !== id) return
    this.#state = { ...this.#state, permission: null }
    this.#emitStatus()
    this.#permissionResolve?.(allow)
    this.#permissionResolve = undefined
  }

  async searchSessions(query: string) {
    const needle = query.trim().toLowerCase()
    return this.#sessions().filter((session) => session.title.toLowerCase().includes(needle))
  }

  /** History as the app marks it: open when a runtime holds the session, active when on screen. */
  #sessions(): GlobalSessionPickerItem[] {
    return this.#state.sessions.map((session) => {
      const runtime = this.#state.runtimes.find((entry) => entry.session?.id === session.id)
      return {
        ...session,
        active: runtime !== undefined && this.#state.panes.includes(runtime.runtime),
        ...(runtime ? { open: true } : {}),
        ...(runtime?.busy ? { working: true } : {}),
        ...(runtime?.unseen ? { unseen: true } : {}),
      }
    })
  }

  async openSessionAt(workspacePath: string, sessionId: string): Promise<SessionOpResult> {
    if (workspacePath === this.#state.workspace.path) return this.selectSession(sessionId)
    // Demo: pretend the other workspace exists and reuse the local fixtures.
    const result = await this.selectSession(sessionId)
    if (result.ok) {
      this.#state = {
        ...this.#state,
        workspace: { label: `~/Projects/${workspacePath.split("/").pop()}`, path: workspacePath },
      }
      this.#emitStatus()
    }
    return result
  }

  /** Demo: the located folder registers the active session's store, and the banner goes. */
  async locateWorkspace(path: string): Promise<SessionOpResult> {
    const focused = this.#state.runtimes.find((entry) => entry.focused)?.session
    this.#state = {
      ...this.#state,
      sessions: this.#state.sessions.map((session) =>
        session.id === focused?.id
          ? { ...session, workspacePath: path, workspaceLabel: path.split("/").pop() ?? path }
          : session,
      ),
    }
    this.#emitStatus()
    return { ok: true }
  }

  /** A fresh session in the folder, as the application opens one. */
  async openWorkspace(path: string): Promise<SessionOpResult> {
    const result = await this.startNewSession()
    if (!result.ok) return result
    const workspace = { label: `~/Projects/${path.split("/").pop()}`, path }
    this.#state = {
      ...this.#state,
      workspace,
      runtimes: this.#state.runtimes.map((entry) =>
        entry.focused ? { ...entry, workspace } : entry,
      ),
    }
    this.#emitStatus()
    return result
  }

  async pickWorkspaceFolder(): Promise<string | undefined> {
    return this.hostApi?.pickWorkspaceFolder()
  }

  async refreshSessions(): Promise<void> {}

  /** A session off screen takes the focused card's slot, as the application does on focus. */
  async focusSession(runtime: number): Promise<void> {
    const focused = this.#state.runtimes.find((entry) => entry.focused)
    if (focused && !this.#state.panes.includes(runtime))
      return this.replacePane(focused.runtime, runtime)
    if (this.#focus(runtime)) this.#emitStatus()
  }

  /** Moves focus to a session on screen, trading its transcript with the focused one's. */
  #focus(runtime: number) {
    const focused = this.#state.runtimes.find((entry) => entry.focused)
    const next = this.#state.runtimes.find((entry) => entry.runtime === runtime)
    if (!focused || !next || focused === next || !this.#state.panes.includes(runtime)) return false
    this.#transcripts.set(focused.runtime, this.#state.entries)
    const entries = this.#transcripts.get(runtime) ?? []
    this.#transcripts.delete(runtime)
    this.#state = {
      ...this.#state,
      entries,
      session: next.session && { id: next.session.id, title: next.session.title },
      runtimes: this.#state.runtimes.map((entry) => ({
        ...entry,
        focused: entry === next,
        unseen: entry === next ? false : entry.unseen,
      })),
    }
    return true
  }

  async openPane(runtime: number, side: PaneSide): Promise<void> {
    if (!this.#state.runtimes.some((entry) => entry.runtime === runtime)) return
    const fresh = !this.#state.panes.includes(runtime)
    if (fresh && this.#state.panes.length >= MAX_PANES) return
    const others = this.#state.panes.filter((entry) => entry !== runtime)
    const panes = side === "left" || side === "top" ? [runtime, ...others] : [...others, runtime]
    const paneAxis =
      panes.length === 2
        ? side === "left" || side === "right"
          ? "row"
          : "column"
        : this.#state.paneAxis
    this.#state = { ...this.#state, panes, paneAxis }
    this.#recordView()
    if (fresh) this.#transcripts.set(runtime, this.#transcriptOf(runtime))
    this.#emitStatus(
      undefined,
      fresh
        ? [{ runtime, ops: [{ op: "reset", entries: this.#transcripts.get(runtime) ?? [] }] }]
        : [],
    )
    // A working conversation opened beside the focused one streams its answer there.
    const summary = this.#state.runtimes.find((entry) => entry.runtime === runtime)
    const text = WORK_ANSWERS[summary?.session?.id ?? ""]
    if (!fresh || !summary?.busy || !text) return
    const answer: TranscriptEntry = {
      id: this.#nextId++,
      kind: "message",
      speaker: "Otis",
      text: "",
      streaming: true,
    }
    let index = 0
    const step = () => {
      const entries = this.#transcripts.get(runtime)
      if (!entries) return
      index = Math.min(text.length, index + 9)
      const entry = { ...answer, text: text.slice(0, index), streaming: index < text.length }
      this.#transcripts.set(runtime, [...entries.filter((other) => other.id !== answer.id), entry])
      this.#emit({
        type: "transcript",
        revision: ++this.#revision,
        panes: [{ runtime, ops: [{ op: "upsert", entry }] }],
      })
      if (index < text.length) return void setTimeout(step, 40)
      this.#state.runtimes = this.#state.runtimes.map((other) =>
        other.runtime === runtime ? { ...other, busy: false } : other,
      )
      this.#emitStatus()
    }
    setTimeout(step, 700)
  }

  /** Whether the active card holds neither a session nor a word: a fresh session already. */
  get #emptyCard() {
    const focused = this.#state.runtimes.find((entry) => entry.focused)
    return !focused?.session && this.#state.entries.length === 0
  }

  #transcriptOf(runtime: number) {
    return sessionTranscript(
      this.#state.runtimes.find((entry) => entry.runtime === runtime)?.session?.id,
    )
  }

  async replacePane(target: number, runtime: number): Promise<void> {
    const slot = this.#state.panes.indexOf(target)
    if (slot < 0 || target === runtime) return
    if (!this.#state.runtimes.some((entry) => entry.runtime === runtime)) return
    const panes = [...this.#state.panes]
    const shown = panes.indexOf(runtime)
    if (shown >= 0) {
      panes[shown] = target
      panes[slot] = runtime
      this.#state = { ...this.#state, panes }
      this.#recordView()
      this.#emitStatus()
      return
    }
    panes[slot] = runtime
    const fresh = this.#transcriptOf(runtime)
    const focused = this.#state.runtimes.find((entry) => entry.focused)?.runtime === target
    this.#transcripts.delete(target)
    this.#transcripts.set(runtime, fresh)
    this.#state = { ...this.#state, panes }
    this.#recordView([target])
    if (focused) {
      this.#focus(runtime)
      this.#transcripts.delete(target)
      this.#emitStatus([{ op: "reset", entries: fresh }])
      return
    }
    this.#transcripts.set(runtime, fresh)
    this.#state = { ...this.#state, panes }
    this.#emitStatus(undefined, [{ runtime, ops: [{ op: "reset", entries: fresh }] }])
  }

  async soloPane(runtime: number): Promise<void> {
    if (!this.#state.panes.includes(runtime) || this.#state.panes.length === 1) return
    this.#focus(runtime)
    const others = this.#state.panes.filter((other) => other !== runtime)
    for (const other of others) this.#transcripts.delete(other)
    this.#state = { ...this.#state, panes: [runtime] }
    this.#recordView(others)
    this.#emitStatus()
  }

  async closePane(runtime: number): Promise<void> {
    const index = this.#state.panes.indexOf(runtime)
    if (index < 0 || this.#state.panes.length === 1) return
    const panes = this.#state.panes.filter((entry) => entry !== runtime)
    this.#state = { ...this.#state, panes }
    this.#focus(panes[Math.min(index, panes.length - 1)] ?? panes[0] ?? runtime)
    this.#transcripts.delete(runtime)
    this.#recordView([runtime])
    this.#emitStatus()
  }

  /**
   * Mirrors the desktop runtime: sessions on screen share the arrangement, and one the user just
   * took off screen is alone again.
   */
  #recordView(left: number[] = []) {
    const { panes, runtimes, paneAxis } = this.#state
    const sessionOf = (pane: number) => runtimes.find((entry) => entry.runtime === pane)?.session
    const members = panes.flatMap((pane) => {
      const session = sessionOf(pane)
      return session ? [{ id: session.id, dirName: session.dirName }] : []
    })
    const alone = new Set(left.map((pane) => sessionOf(pane)?.id))
    const shown = new Set(members.map((member) => member.id))
    this.#state = {
      ...this.#state,
      sessions: this.#state.sessions.map((entry) =>
        alone.has(entry.id)
          ? { ...entry, view: undefined }
          : shown.has(entry.id)
            ? { ...entry, view: members.length > 1 ? { members, axis: paneAxis } : undefined }
            : entry,
      ),
    }
  }

  async registerWorkspace(_dirName: string, _path: string): Promise<SessionOpResult> {
    return { ok: true }
  }

  async selectSession(id: string, _dirName?: string, at?: PaneDrop): Promise<SessionOpResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before switching sessions." }
    const target = this.#state.sessions.find((session) => session.id === id)
    if (!target) return { ok: false, reason: "Unknown session." }
    const session = { id: target.id, title: target.title, dirName: target.dirName }
    // Opening a routine's run is seeing it.
    this.#state = {
      ...this.#state,
      routines: this.#state.routines.map((routine) =>
        routine.lastRun?.sessionId === id
          ? { ...routine, lastRun: { ...routine.lastRun, seen: true } }
          : routine,
      ),
    }
    const { panes, runtimes } = this.#state
    const holder = runtimes.find((entry) => entry.session?.id === id)
    // Dropped on a side, the session joins the ones on screen; an empty card alone is no company.
    if (at && "side" in at && !(panes.length === 1 && this.#emptyCard)) {
      const runtime = holder ?? {
        runtime: Math.max(...runtimes.map((entry) => entry.runtime)) + 1,
        session,
        focused: false,
        busy: false,
        unseen: false,
        failed: false,
        diffs: { added: 0, removed: 0 },
        workspace: DEMO_WORKSPACE,
        contextTokens: 0,
      }
      if (!holder) this.#state = { ...this.#state, runtimes: [...runtimes, runtime] }
      await this.openPane(runtime.runtime, at.side)
      return { ok: true }
    }
    // Dropped on a card, it takes that card's place; one already on screen trades places.
    if (at && "replace" in at) {
      if (holder) {
        await this.replacePane(at.replace, holder.runtime)
        return { ok: true }
      }
      await this.focusSession(at.replace)
    }
    if (holder) await this.focusSession(holder.runtime)
    else {
      // The session in the active card leaves the screen when another takes the card.
      const shown = this.#state.runtimes.find((entry) => entry.focused)
      this.#recordView(shown ? [shown.runtime] : [])
      this.#interrupt()
      const entries = sessionTranscript(id)
      const fixture = DEMO_ARTIFACTS_BY_SESSION.get(id)
      // A reload shows what that session last had in view.
      const tabs = fixture
        ? [
            {
              artifact: { ...fixture.metadata, revision: ++this.#artifactRevision },
              activated: this.#stamp(),
            },
          ]
        : []
      this.#state = {
        ...this.#state,
        entries,
        session,
        tabs,
        subagents: DEMO_ARTIFACTS_BY_SESSION.has(id) ? [DEMO_SUBAGENT] : [],
        runtimes: this.#state.runtimes.map((entry) =>
          entry.focused ? { ...entry, session } : entry,
        ),
      }
      this.#emitStatus([{ op: "reset", entries }])
    }
    // A drop places the session itself. Opened from history, a session takes the screen unless
    // the sessions it was last on screen with come back beside it, as they were placed.
    if (at) return { ok: true }
    const { view } = target
    const members = (view?.members ?? []).flatMap((member) => {
      const runtime = this.#state.runtimes.find((entry) => entry.session?.id === member.id)
      return runtime ? [runtime.runtime] : []
    })
    if (!view || members.length < 2) {
      await this.soloPane(this.#state.runtimes.find((entry) => entry.focused)?.runtime ?? 0)
      return { ok: true }
    }
    const fresh = members.filter((runtime) => !this.#state.panes.includes(runtime))
    for (const runtime of fresh) this.#transcripts.set(runtime, this.#transcriptOf(runtime))
    this.#state = { ...this.#state, panes: members, paneAxis: view.axis }
    this.#recordView()
    this.#emitStatus(
      undefined,
      fresh.map((runtime) => ({
        runtime,
        ops: [{ op: "reset", entries: this.#transcripts.get(runtime) ?? [] }],
      })),
    )
    return { ok: true }
  }

  async startNewSession(): Promise<SessionOpResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before starting over." }
    this.#interrupt()
    const { panes, runtimes } = this.#state
    const agentsPanelVisible = this.#state.agentsPanelVisible && !this.#state.terminal
    const focused = runtimes.find((entry) => entry.focused)
    if (panes.length > 1 && focused) {
      // The fresh session takes the screen; the others drop to the strip, still working. An
      // empty active card is already a fresh session and simply stays.
      const empty = this.#emptyCard
      const fresh = empty
        ? focused
        : {
            ...focused,
            runtime: Math.max(...runtimes.map((entry) => entry.runtime)) + 1,
            session: null,
            diffs: { added: 0, removed: 0 },
            workspace: focused.workspace,
            contextTokens: 0,
          }
      if (!empty) this.#transcripts.set(focused.runtime, this.#state.entries)
      this.#state = {
        ...this.#state,
        entries: [],
        session: null,
        tabs: [],
        diffs: { added: 0, removed: 0 },
        workspace: focused.workspace,
        contextTokens: 0,
        subagents: [],
        agentsPanelVisible,
        panes: [fresh.runtime],
        runtimes: empty
          ? runtimes
          : [...runtimes.map((entry) => ({ ...entry, focused: false })), fresh],
      }
      this.#emitStatus()
      return { ok: true }
    }
    this.#state = {
      ...this.#state,
      entries: [],
      session: null,
      tabs: [],
      diffs: { added: 0, removed: 0 },
      subagents: [],
      agentsPanelVisible,
      runtimes: runtimes.map((entry) =>
        entry.focused ? { ...entry, session: null, diffs: { added: 0, removed: 0 } } : entry,
      ),
    }
    this.#emitStatus([{ op: "reset", entries: [] }])
    return { ok: true }
  }

  /**
   * Branches a session: its transcript through the turn at `throughSeq` (all of it by default)
   * becomes a new session, opened in place, as the real runtime does with the session file.
   */
  async forkSession(id: string, _dirName?: string, throughSeq?: number): Promise<SessionOpResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before branching sessions." }
    const source = this.#state.sessions.find((session) => session.id === id)
    if (!source) return { ok: false, reason: "Unknown session." }
    const entries = this.#state.session?.id === id ? this.#state.entries : sessionTranscript(id)
    const end = throughSeq === undefined ? -1 : entries.findIndex((e) => e.turnSeq === throughSeq)
    const next = entries.findIndex(
      (entry, index) => index > end && entry.kind === "message" && entry.speaker === "You",
    )
    const kept = end < 0 ? entries : entries.slice(0, next < 0 ? undefined : next)
    const forkId = `${id}_branch_${this.#nextId++}`
    forkedTranscripts.set(forkId, kept)
    this.#state = {
      ...this.#state,
      sessions: [
        demoSession(forkId, source.title, "now", source.workspaceLabel),
        ...this.#state.sessions,
      ],
    }
    return this.selectSession(forkId)
  }

  async deleteSession(id: string): Promise<SessionOpResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before deleting sessions." }
    const sessions = this.#state.sessions.filter((session) => session.id !== id)
    const deletingActive = this.#state.session?.id === id
    this.#state = {
      ...this.#state,
      sessions,
      ...(deletingActive ? { session: null, tabs: [], entries: [] } : {}),
    }
    this.#emitStatus(deletingActive ? [{ op: "reset", entries: [] }] : undefined)
    return { ok: true }
  }

  async listSkills(): Promise<SkillsSummary> {
    const managed = this.#skillSources.flatMap((source) =>
      source.skills.map((skill) => ({
        name: skill.name,
        description: DEMO_SKILL_DESCRIPTIONS[skill.name] ?? `From ${source.id}.`,
        origin: { collection: source.id },
        modelInvocable: true,
        userInvocable: true,
      })),
    )
    const skills: Omit<SkillSummary, "hidden">[] = [
      {
        name: "documents",
        description: "Read, edit, and generate PDF and Word documents.",
        origin: "bundled",
        modelInvocable: true,
        userInvocable: true,
      },
      {
        name: "release-notes",
        description: "Prepare release notes from shipped changes.",
        origin: "project",
        modelInvocable: false,
        userInvocable: true,
      },
      ...managed,
    ]
    return {
      skills: skills
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((skill) => ({ ...skill, hidden: this.#hiddenSkills.has(skill.name) })),
      sources: this.#skillSources,
      problems: [],
    }
  }

  #hiddenSkills = new Set<string>()

  async setSkillHidden(name: string, hidden: boolean): Promise<void> {
    if (hidden) this.#hiddenSkills.add(name)
    else this.#hiddenSkills.delete(name)
  }

  async installSkills(url: string): Promise<SessionOpResult> {
    const id =
      url
        .split("/")
        .filter(Boolean)
        .at(-1)
        ?.replace(/\.git$/u, "") ?? url
    if (this.#skillSources.some((source) => source.id === id))
      return { ok: false, reason: `A source named ${id} is already installed.` }
    this.#skillSources = [
      ...this.#skillSources,
      { id, url, skills: [{ name: `${id}-guide`, relativePath: "SKILL.md" }] },
    ]
    return { ok: true }
  }

  async updateSkills(): Promise<SessionOpResult> {
    return { ok: true }
  }

  async removeSkills(id: string): Promise<SessionOpResult> {
    this.#skillSources = this.#skillSources.filter((source) => source.id !== id)
    return { ok: true }
  }

  async saveRoutine(routine: RoutineInput): Promise<SessionOpResult> {
    if (!routine.name.trim()) return { ok: false, reason: "Invalid routine: name." }
    const existing = this.#state.routines.find((entry) => entry.id === routine.id)
    const saved: RoutineStatus = {
      ...(existing ?? { createdAt: new Date().toISOString() }),
      ...routine,
      id: existing?.id ?? `routine_${Date.now().toString(36)}`,
      folder: routine.cwd.split("/").filter(Boolean).at(-1) ?? routine.cwd,
      nextRunAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    }
    this.#state = {
      ...this.#state,
      routines: existing
        ? this.#state.routines.map((entry) => (entry.id === saved.id ? saved : entry))
        : [...this.#state.routines, saved],
    }
    this.#emitStatus()
    return { ok: true }
  }

  async deleteRoutine(id: string): Promise<void> {
    this.#state = { ...this.#state, routines: this.#state.routines.filter((r) => r.id !== id) }
    this.#emitStatus()
  }

  /** Demo: a run takes a moment, then lands as the last run. */
  async runRoutine(id: string): Promise<SessionOpResult> {
    const update = (patch: Partial<RoutineStatus>) => {
      this.#state = {
        ...this.#state,
        routines: this.#state.routines.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      }
      this.#emitStatus()
    }
    const startedAt = new Date().toISOString()
    update({ runtime: 1 })
    setTimeout(() => {
      update({
        runtime: undefined,
        lastRun: {
          startedAt,
          finishedAt: new Date().toISOString(),
          status: "complete",
          sessionId: "session_demo1",
          dirName: "otis-6b9c2f1d5a3e",
        },
      })
    }, 1800)
    return { ok: true }
  }

  async cancelRoutine(id: string): Promise<void> {
    this.#state = {
      ...this.#state,
      routines: this.#state.routines.map((r) => (r.id === id ? { ...r, runtime: undefined } : r)),
    }
    this.#emitStatus()
  }

  async listMemory(): Promise<MemoryEntry[]> {
    return this.#memory
  }

  async rememberFact(scope: MemoryScope, fact: string): Promise<SessionOpResult> {
    const text = fact.trim()
    if (!text) return { ok: false, reason: "There is nothing to remember." }
    const date = new Date().toISOString().slice(0, 10)
    this.#memory = [...this.#memory, { scope, topic: "general", date, text }]
    return { ok: true }
  }

  async forgetFact(scope: MemoryScope, fact: string): Promise<SessionOpResult> {
    this.#memory = this.#memory.filter((entry) => entry.scope !== scope || entry.text !== fact)
    return { ok: true }
  }

  // Demo: the three agents found, with a fact already remembered so both states can be reviewed.
  #otherAgents: OtherAgentImport[] = [
    {
      id: "claude-code",
      name: "Claude Code",
      instructions: { path: "~/.claude/CLAUDE.md", text: "Prefer small commits.", imported: false },
      facts: [
        {
          scope: "workspace",
          topic: "claude-code/feedback",
          text: "Run the tests before declaring work complete.",
          imported: false,
        },
        {
          scope: "workspace",
          topic: "claude-code/project",
          text: "Releases go through GitHub Actions.",
          imported: true,
        },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      facts: [
        {
          scope: "global",
          topic: "codex/preferences",
          text: "Answer plainly when delivery is blocked; never imply an email was sent.",
          imported: false,
        },
        {
          scope: "global",
          topic: "codex/tips",
          text: "Go straight to company careers pages when broad search is sparse.",
          imported: false,
        },
      ],
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      instructions: {
        path: "~/.gemini/GEMINI.md",
        text: "Be terse. Prefer const over let.",
        imported: true,
      },
      facts: [
        { scope: "global", topic: "gemini/memories", text: "Nikita prefers bun.", imported: false },
      ],
    },
  ]

  async listOtherAgents(): Promise<OtherAgentImport[]> {
    return this.#otherAgents
  }

  async importOtherAgent(id: OtherAgentId, picks: OtherAgentPicks): Promise<SessionOpResult> {
    this.#otherAgents = this.#otherAgents.map((agent) => {
      if (agent.id !== id) return agent
      const { instructions } = agent
      return {
        ...agent,
        ...(instructions && picks.instructions
          ? { instructions: { ...instructions, imported: true } }
          : {}),
        facts: agent.facts.map((fact) =>
          picks.facts.includes(fact.text) ? { ...fact, imported: true } : fact,
        ),
      }
    })
    return { ok: true }
  }

  async setOtherAgentsEnabled(enabled: boolean): Promise<void> {
    this.#state = { ...this.#state, otherAgentsEnabled: enabled }
    this.#emitStatus()
  }

  async listModels(): Promise<ModelPickerItem[]> {
    if (this.#catalogDelay) await new Promise((resolve) => setTimeout(resolve, this.#catalogDelay))
    return this.#catalog()
  }

  #catalog(): ModelPickerItem[] {
    const current = this.#state.model
    const load = this.#state.modelLoad
    const rows = [...DEMO_MODELS, ...this.#added].map((item): ModelPickerChoice => {
      const key = "selectionKey" in item ? item.selectionKey : item.id
      const active = current?.provider === item.provider && current.id === item.id
      const status = load?.modelId === key ? load.status : undefined
      // Deleted weights are gone from disk: the row returns to its downloadable state.
      const downloaded = this.#downloadedLocalIds.has(item.id)
      return {
        ...item,
        active,
        ...(status ? { status } : {}),
        ...(item.provider === "local" ? { downloaded, hasDownloadedPacking: downloaded } : {}),
        // Offline, hosted rows grey out as the real catalog's do.
        ...(this.#state.offline && isHostedProvider(item.provider)
          ? { available: false, availabilityLabel: "Not available offline" }
          : {}),
      } as ModelPickerChoice
    })
    return [
      { kind: "header", id: "header-local", displayName: "Local" },
      // Like the real catalog: an over-budget model stays listed while its weights are cached, then
      // disappears once they are deleted.
      ...rows.filter(
        (item) =>
          item.provider === "local" &&
          (item.available || !("downloaded" in item) || item.downloaded) &&
          (item.active || !this.#state.hiddenModels.includes(modelKey("local", item.id))),
      ),
      { kind: "header", id: "header-omlx", displayName: "oMLX" },
      ...rows.filter((item) => item.provider === "omlx"),
      // One section per keyed provider; hidden rows leave the picker, except the active one, like
      // the real catalog.
      ...HOSTED_PROVIDERS.flatMap((provider): ModelPickerItem[] => {
        if (!this.#state.hostedConfigured[provider]) return []
        const hosted = rows.filter(
          (item) =>
            item.provider === provider &&
            (item.active || !this.#state.hiddenModels.includes(modelKey(provider, item.id))),
        )
        if (!hosted.length) return []
        return [
          {
            kind: "header",
            id: `header-${provider}`,
            displayName: HOSTED_PROVIDER_INFO[provider].name,
          },
          ...hosted,
        ]
      }),
    ]
  }

  /** Each area's leader rotates through the models, so Best for names several. */
  async listModelScores(): Promise<ModelScores> {
    const areas = Object.keys(SCORE_AREAS) as ScoreArea[]
    return Object.fromEntries(
      Object.entries(DEMO_BENCHMARKS).map(([key, [intelligence, accuracy, costPerTask]], index) => [
        key,
        {
          intelligence,
          gpqa: { accuracy, costPerTask },
          areas: Object.fromEntries(
            areas.map((area, at) => [area, intelligence + ((at + index * 5) % 12)]),
          ),
        },
      ]),
    )
  }

  async listModelCatalogs(): Promise<ModelCatalogs> {
    if (this.#catalogDelay) await new Promise((resolve) => setTimeout(resolve, this.#catalogDelay))
    return {
      local: [
        ...DEMO_MODELS.filter(
          (item): item is LocalPickerChoice => item.provider === "local" && item.available,
        ),
        ...this.#added.map((item) => ({
          ...item,
          downloaded: this.#downloadedLocalIds.has(item.id),
        })),
      ],
      ...Object.fromEntries(
        HOSTED_PROVIDERS.filter((provider) => this.#state.hostedConfigured[provider]).map(
          (provider) => [
            provider,
            DEMO_MODELS.flatMap((item) => {
              if (item.provider !== provider) return []
              const bench = DEMO_BENCHMARKS[scoreKey(item.id)]
              return [bench ? { ...item, price: { input: bench[3], output: bench[4] } } : item]
            }),
          ],
        ),
      ),
    }
  }

  async setPrimeTeamId(teamId: string): Promise<void> {
    this.#state = { ...this.#state, primeTeamId: teamId.trim() || null }
    this.#emitStatus()
  }

  async setModelsHidden(provider: CatalogProvider, ids: string[], hidden: boolean): Promise<void> {
    const keys = new Set(ids.map((id) => modelKey(provider, id)))
    const hiddenModels = this.#state.hiddenModels.filter((entry) => !keys.has(entry))
    if (hidden) hiddenModels.push(...keys)
    this.#state = { ...this.#state, hiddenModels }
    this.#emitStatus()
  }

  async setModelFavorite(key: string, favorite: boolean): Promise<void> {
    const favoriteModels = this.#state.favoriteModels.filter((entry) => entry !== key)
    if (favorite) favoriteModels.push(key)
    this.#state = { ...this.#state, favoriteModels }
    this.#emitStatus()
  }

  async selectModel(id: string): Promise<ModelSelectResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before switching models." }
    const item = this.#catalog().find(
      (entry): entry is ModelPickerChoice => entry.kind === "model" && pickerItemKey(entry) === id,
    )
    if (!item) return { ok: false, reason: "That model is no longer in the catalog." }
    if (item.active) return { ok: true }
    if (!item.available) {
      return { ok: false, reason: item.availabilityLabel ?? "Not available." }
    }
    const seq = ++this.#modelSeq
    // Only a managed local model that still needs its weights shows a visible load, like the real
    // runtime.
    if (item.provider === "local" && "downloaded" in item && !item.downloaded) {
      const steps: ModelPickerStatus[] = [
        { label: "Downloading 12%", kind: "progress", percent: 12 },
        { label: "Downloading 45%", kind: "progress", percent: 45 },
        { label: "Downloading 78%", kind: "progress", percent: 78 },
        { label: "Downloading 100%", kind: "progress", percent: 100 },
        { label: "Loading", kind: "progress" },
      ]
      return new Promise((resolve) => {
        let index = 0
        const step = () => {
          if (seq !== this.#modelSeq)
            return resolve({ ok: false, reason: "The selection was cancelled." })
          if (index === steps.length) {
            // The simulated download put the weights back on disk: the row is deletable again.
            this.#downloadedLocalIds.add(item.id)
            this.#activateModel(item)
            return resolve({ ok: true })
          }
          this.#state = {
            ...this.#state,
            modelLoad: { modelId: pickerItemKey(item), status: steps[index] },
          }
          this.#emitStatus()
          index += 1
          this.#modelTimer = setTimeout(step, 650)
        }
        step()
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 350))
    if (seq !== this.#modelSeq) return { ok: false, reason: "The selection was superseded." }
    this.#activateModel(item)
    return { ok: true }
  }

  async discoverHuggingFace(): Promise<HubDiscovery> {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const publishers = ["unsloth", "ggml-org"]
    // Qwen4, Muse Glimmer, and Inkling are in the curated catalog already, so none is recommended.
    const recommended = DEMO_HUB_REPOS.filter(
      (repo) =>
        repo.fit === "fits" &&
        publishers.includes(repo.id.split("/")[0]) &&
        !/Qwen4|Muse-Glimmer|Inkling/.test(repo.id),
    )
    return { publishers, recommended: recommended.slice(0, 3), trending: DEMO_HUB_REPOS }
  }

  async searchHuggingFace(filter: { query?: string; author?: string }): Promise<HubRepoView[]> {
    await new Promise((resolve) => setTimeout(resolve, 400))
    // A link searches for the repository it names, as Hugging Face's search does for real; one
    // the demo does not list comes back as a mid-sized text model.
    const query = (filter.query ?? "")
      .trim()
      .replace(/^(?:https?:\/\/)?(?:huggingface\.co|hf\.co)\//, "")
      .replace(/^([\w.-]+\/[\w.-]+)[/?#:].*$/, "$1")
    const words = query.toLowerCase().split(/[\s/]+/)
    const found = DEMO_HUB_REPOS.filter(
      (repo) =>
        (!filter.author || repo.id.startsWith(`${filter.author}/`)) &&
        words.every((word) => repo.id.toLowerCase().includes(word)),
    )
    const named = /^[\w.-]+\/[\w.-]+$/.exec(query)?.[0]
    if (found.length || !named) return found
    const billions = Number(/(\d+(?:\.\d+)?)B/i.exec(named)?.[1] ?? 9)
    const fit = billions > 120 ? "large" : billions > 30 ? "offload" : "fits"
    return [demoRepo(named, billions, 131_072, 48_210, fit, false)]
  }

  async getHuggingFaceModel(repo: string): Promise<HubModelView> {
    // Reading a header by range takes a moment for real.
    await new Promise((resolve) => setTimeout(resolve, 700))
    const model = demoHubModel(repo)
    const quants = model.quants.map((quant) => ({
      ...quant,
      downloaded: this.#downloadedLocalIds.has(quant.id),
      update: this.#downloadedLocalIds.has(quant.id) && this.#outdated.has(quant.id),
    }))
    return { ...model, quants }
  }

  async addLocalModel(id: string): Promise<SessionOpResult> {
    // One already downloading goes on, as the real one does.
    if (this.#downloadTimers.has(id)) return { ok: true }
    if (!this.#downloadedLocalIds.has(id))
      this.#added = [...this.#added.filter((item) => item.id !== id), demoAddedChoice(id)]
    // Downloads at a pace that shows the ring filling, as the real one does.
    let percent = 0
    const step = (status?: ModelPickerStatus) => {
      const { [id]: _, ...rest } = this.#state.modelDownloads
      this.#state = { ...this.#state, modelDownloads: status ? { ...rest, [id]: status } : rest }
      this.#emitStatus()
    }
    clearInterval(this.#downloadTimers.get(id))
    this.#downloadTimers.set(
      id,
      setInterval(() => {
        percent += 3
        if (percent <= 100)
          return step({ kind: "progress", label: `Downloading ${percent}%`, percent })
        clearInterval(this.#downloadTimers.get(id))
        this.#downloadTimers.delete(id)
        this.#downloadedLocalIds.add(id)
        this.#outdated.delete(id)
        step()
      }, 200),
    )
    step({ kind: "progress", label: "Downloading 0%", percent: 0 })
    return { ok: true }
  }

  async cancelModelDownload(id: string) {
    this.#stopDownload(id)
    // A new model goes; an updating one stays as it was.
    if (!this.#downloadedLocalIds.has(id))
      this.#added = this.#added.filter((item) => item.id !== id)
    this.#emitStatus()
  }

  async checkLocalModelUpdates() {
    return [...this.#outdated].filter((id) => this.#downloadedLocalIds.has(id))
  }

  #stopDownload(id: string) {
    clearInterval(this.#downloadTimers.get(id))
    this.#downloadTimers.delete(id)
    const { [id]: _, ...rest } = this.#state.modelDownloads
    this.#state = { ...this.#state, modelDownloads: rest }
  }

  async getLlamaCpp(): Promise<LlamaCppStatus> {
    return { ...this.#llamaCpp }
  }

  async setLlamaCppBuild(build: "latest" | "tested"): Promise<SessionOpResult> {
    // Downloading and verifying a build takes a few seconds for real.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const { tested, latest } = this.#llamaCpp
    this.#llamaCpp = { ...this.#llamaCpp, build: build === "latest" ? (latest ?? tested) : tested }
    return { ok: true }
  }

  async setLlamaCppAutoUpdate(enabled: boolean): Promise<SessionOpResult> {
    this.#llamaCpp = { ...this.#llamaCpp, autoUpdate: enabled }
    return { ok: true }
  }

  async cancelModelSelection() {
    this.#modelSeq += 1
    if (this.#modelTimer) clearTimeout(this.#modelTimer)
    this.#modelTimer = undefined
    if (this.#state.modelLoad?.status.kind === "progress") {
      this.#state = { ...this.#state, modelLoad: null }
      this.#emitStatus()
    }
  }

  async deleteLocalModel(id: string): Promise<ModelSelectResult> {
    if (this.#state.busy)
      return { ok: false, reason: "Finish the current work before deleting a model." }
    const known = [...DEMO_MODELS, ...this.#added].some(
      (item) => item.provider === "local" && item.id === id,
    )
    if (!known) return { ok: false, reason: "That model is not in the local catalog." }
    // Slow enough to review the pending state, like deleting hundreds of GBs for real.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    this.#stopDownload(id)
    this.#downloadedLocalIds.delete(id)
    this.#outdated.delete(id)
    this.#added = this.#added.filter((item) => item.id !== id)
    // Deleting the active managed model clears the selection, like the real runtime.
    const deletingActive = this.#state.model?.provider === "local" && this.#state.model.id === id
    if (deletingActive) {
      this.#state = {
        ...this.#state,
        model: null,
        modelState: "unconfigured",
        modelError: undefined,
        modelLoad: null,
      }
    }
    this.#emitStatus()
    return { ok: true }
  }

  #activateModel(item: ModelPickerChoice) {
    this.#state = {
      ...this.#state,
      model: { id: item.id, provider: item.provider, supportsImageInput: item.supportsImageInput },
      modelState: "ready",
      modelError: undefined,
      modelLoad: null,
    }
    this.#emitStatus()
  }

  /** The turn's state on the status and on the focused session alike, as the runtime reports it. */
  #setBusy(busy: boolean, phase: TurnPhase) {
    this.#state = {
      ...this.#state,
      busy,
      phase,
      runtimes: this.#state.runtimes.map((entry) => (entry.focused ? { ...entry, busy } : entry)),
    }
  }

  #runTurn(prompt: string, generation: number) {
    if (/^update the launch plan/i.test(prompt)) {
      // The website's hero, played when a prompt asks to update the launch plan: Otis reads the
      // meeting notes and the plan, edits the document, and saves it as its third version, which
      // Canvas opens. The saved versions are the demo's own Word fixtures, so the page is real.
      if (!this.#state.session) {
        const session = { id: "work_launch", title: "Update the launch plan" }
        this.#state = {
          ...this.#state,
          session,
          runtimes: this.#state.runtimes.map((entry) =>
            entry.focused ? { ...entry, session: { ...session, dirName: "launch-demo" } } : entry,
          ),
        }
      }
      this.#setBusy(true, "thinking")
      this.#emitStatus()
      const steps: [number, ToolAction, string][] = [
        [350, "read", "meeting-notes.md"],
        [450, "read", "launch-plan.docx"],
        [700, "edit_document", "launch-plan.docx"],
        [700, "publish_artifact", "launch-plan.docx"],
      ]
      const step = (index: number) => {
        const [delay, action, subject] = steps[index]
        this.#after(generation, delay, () => {
          const { kind, label } = describeToolAction(action, subject)
          const publish = action === "publish_artifact"
          this.#push({
            id: this.#nextId++,
            kind: "tool",
            speaker: "Tool",
            text: label,
            activityKind: kind,
            activityAction: action,
            activitySubject: subject,
            toolCallId: `call_${generation}_${index + 1}`,
            ...(publish
              ? {
                  artifact: DEMO_LATEST_WORD.metadata.publication.reference,
                  artifactDisplay: "ready",
                }
              : {}),
          })
          if (!publish) return step(index + 1)
          this.#take({
            ...DEMO_LATEST_WORD.metadata,
            publication: { ...DEMO_LATEST_WORD.metadata.publication, followingLatest: true },
          })
          this.#emitStatus()
          this.#after(generation, 900, () =>
            this.#finishTurn(
              generation,
              "Done. The launch is now October 19, it’s open to all users, and the plan is approved. I saved it as version 3, so the earlier drafts are still there in Canvas.",
            ),
          )
        })
      }
      this.#after(generation, 500, () => {
        const thoughtAt = Date.now()
        const reasoning = this.#push({
          id: this.#nextId++,
          kind: "reasoning",
          speaker: "Thinking",
          text: "",
          streaming: true,
          reasoningId: `demo-${generation}`,
          startedAt: new Date().toISOString(),
        })
        this.#streamText(
          reasoning.id,
          "The notes change three things: the date, the audience, and the status. I'll read the notes and the current plan, update those rows, and save a new version so the old drafts stay available.",
          generation,
          () => {
            this.#patch(reasoning.id, {
              streaming: false,
              endedAt: new Date().toISOString(),
              durationMs: Date.now() - thoughtAt,
            })
            this.#after(generation, 250, () => {
              this.#streamText(
                this.#pushAssistant("", true).id,
                "I’ll read the notes and the current plan first.",
                generation,
                () => {
                  this.#state = { ...this.#state, phase: "working" }
                  this.#emitStatus()
                  step(0)
                },
              )
            })
          },
        )
      })
      return
    }
    this.#setBusy(true, "thinking")
    // A new request: the speed readout starts over, as the real runtime clears it.
    this.#state = { ...this.#state, speed: null }
    this.#emitStatus()

    const reply: CannedReply = {
      reasoning: `The user wants: “${prompt.slice(0, 80)}”. The keyboard handling lives in the shell, where the shortcuts register on mount and unregister on unmount. If I move the listener to the window, the sidebar toggle still works while an input has focus, and the existing cleanup path stays the same. I should make that change, run the desktop tests, and report back with the diff.`,
      intro: "I'll find the keyboard handling first, then make the change.",
      denied: "Understood — I won't run the tests.",
      final: FINAL_ANSWER,
    }
    this.#after(generation, 450, () => {
      const thoughtAt = Date.now()
      const reasoning = this.#push({
        id: this.#nextId++,
        kind: "reasoning",
        speaker: "Thinking",
        text: "",
        streaming: true,
        reasoningId: `demo-${generation}`,
        startedAt: new Date().toISOString(),
      })
      this.#streamText(reasoning.id, reply.reasoning, generation, () => {
        this.#patch(reasoning.id, {
          streaming: false,
          endedAt: new Date().toISOString(),
          durationMs: Date.now() - thoughtAt,
        })
        this.#after(generation, 250, () => {
          this.#streamText(this.#pushAssistant("", true).id, reply.intro, generation, () => {
            this.#runTools(generation, reply)
          })
        })
      })
    })
  }

  /**
   * `OTIS_DEMO=dropout`, as the runtime plays it: a hosted model starts thinking and stalls on a
   * connection the Wi-Fi took with it. Once the network watcher notices, the stalled thinking goes,
   * a notice says the on-device model is starting while it loads, then that it took over, and the
   * turn runs again there.
   */
  #playDropout() {
    const generation = ++this.#generation
    const returnsTo = this.#state.model?.displayName ?? "GLM-5.3"
    this.#push(this.#entry("You", "Summarize the release notes in three bullets."))
    this.#setBusy(true, "thinking")
    this.#emitStatus()
    const reasoning = this.#push({
      id: this.#nextId++,
      kind: "reasoning",
      speaker: "Thinking",
      text: "",
      streaming: true,
      reasoningId: `demo-${generation}`,
      startedAt: new Date().toISOString(),
    })
    const stalled =
      "Three bullets, then. The notes cover Canvas rendering Word files with their own styles, and"
    this.#streamText(reasoning.id, stalled, generation, () => {
      this.#patch(reasoning.id, { streaming: true })
      this.#after(generation, 2600, () => {
        this.#state = {
          ...this.#state,
          entries: this.#state.entries.filter((entry) => entry.id !== reasoning.id),
        }
        this.#emitOps([{ op: "remove", id: reasoning.id }])
        const notice = this.#push({
          id: this.#nextId++,
          kind: "notice",
          speaker: "Otis",
          network: "offline",
          text: "Starting Qwen3.8 27B on this machine…",
        })
        this.#state = {
          ...this.#state,
          phase: "working",
          model: {
            id: "Qwen/Qwen3.8-27B",
            provider: "local",
            displayName: "Qwen3.8 27B",
            supportsImageInput: true,
          },
          modelState: "starting",
          offline: { returnsTo },
          speed: null,
        }
        this.#emitStatus()
        this.#after(generation, 3200, () => {
          this.#patch(notice.id, { text: "Switched to Qwen3.8 27B on this machine" })
          this.#state = { ...this.#state, modelState: "ready" }
          this.#emitStatus()
          const answer = [
            "- Canvas renders Word files with their own styles and real pages",
            "- Otis keeps working offline on a model on your machine",
            "- llama.cpp moves to 1.0",
          ].join("\n")
          this.#streamText(this.#pushAssistant("", true).id, answer, generation, () => {
            this.#setBusy(false, "idle")
            this.#emitStatus()
          })
        })
      })
    })
  }

  #runTools(generation: number, reply: CannedReply) {
    this.#state = { ...this.#state, phase: "working" }
    this.#emitStatus()
    const agentId = `demo_agent_turn_${generation}`
    this.#after(generation, 250, () => {
      this.#state = {
        ...this.#state,
        subagents: [
          ...this.#state.subagents,
          {
            toolCallId: agentId,
            title: "Check session lock behavior",
            status: "running",
            tools: 0,
          },
        ],
      }
      this.#emitStatus()
      this.#after(generation, 900, () => {
        this.#state = {
          ...this.#state,
          subagents: this.#state.subagents.map((run) =>
            run.toolCallId === agentId ? { ...run, tools: 1 } : run,
          ),
        }
        this.#emitStatus()
      })
      this.#after(generation, 2400, () => {
        this.#state = {
          ...this.#state,
          subagents: this.#state.subagents.map((run) =>
            run.toolCallId === agentId
              ? { ...run, status: "complete" as const, durationMs: 2_600 }
              : run,
          ),
        }
        this.#emitStatus()
      })
    })
    const tools: [number, ToolAction, string][] = [
      [400, "grep", "keydown"],
      [450, "read", "src/desktop/renderer/shell/AppShell.tsx"],
      [450, "command", "bun run typecheck"],
      [500, "edit", "src/desktop/renderer/shell/AppShell.tsx"],
    ]
    const runTool = (index: number) => {
      const [delay, action, subject] = tools[index]
      const last = index === tools.length - 1
      this.#after(generation, delay, () => {
        const { kind, label } = describeToolAction(action, subject)
        this.#push({
          id: this.#nextId++,
          kind: "tool",
          speaker: "Tool",
          text: label,
          activityKind: kind,
          activityAction: action,
          activitySubject: subject,
          toolCallId: `call_${generation}_${index + 1}`,
          ...(last ? { diff: SAMPLE_DIFF } : {}),
        })
        if (!last) return runTool(index + 1)
        this.#state = {
          ...this.#state,
          diffs: { added: this.#state.diffs.added + 5, removed: this.#state.diffs.removed + 2 },
        }
        this.#emitStatus()
        this.#after(generation, 600, () => {
          this.#state = {
            ...this.#state,
            permission: {
              id: generation,
              label: "Running command: bun test",
              kind: "shell",
              resources: ["bun test"],
              runtime: 1,
              sessionTitle: this.#state.session?.title ?? "Current session",
            },
          }
          this.#emitStatus()
          new Promise<boolean>((resolve) => {
            this.#permissionResolve = resolve
          }).then((allow) => {
            if (generation !== this.#generation) return
            if (!allow) return this.#finishTurn(generation, `${reply.denied}\n\n${reply.final}`)
            const { kind, label } = describeToolAction("command", "bun test")
            this.#push({
              id: this.#nextId++,
              kind: "tool",
              speaker: "Tool",
              text: label,
              activityKind: kind,
              activityAction: "command",
              activitySubject: "bun test",
              toolCallId: `call_${generation}_5`,
            })
            this.#after(generation, 700, () => this.#finishTurn(generation, reply.final))
          })
        })
      })
    }
    runTool(0)
  }

  #finishTurn(generation: number, text: string) {
    this.#streamText(this.#pushAssistant("", true).id, text, generation, () => {
      this.#setBusy(false, "idle")
      // The turn's user message learns the turn has ended, so it can be branched from.
      const opened = this.#state.entries.findLast(
        (entry) => entry.kind === "message" && entry.speaker === "You" && !entry.turnSeq,
      )
      if (opened) this.#patch(opened.id, { turnSeq: opened.id })
      this.#state.runtimes = this.#state.runtimes.map((entry) =>
        entry.focused ? { ...entry, contextTokens: (entry.contextTokens ?? 0) + 3_800 } : entry,
      )
      // Usage settles the estimate into the exact figure, with the time to the first token.
      this.#state.speed = { tokensPerSecond: 38.4, prefillMs: 1420, exact: true }
      this.#earnNext()
      this.#emitStatus()
      const queued = this.#queued.shift()
      if (queued) this.#activateQueued(queued)
    })
  }

  /**
   * Moves the queued message into the active position (like transcript.activatePendingUserMessage)
   * and runs it.
   */
  #activateQueued(text: string) {
    const queuedEntry = this.#state.entries.find((entry) => entry.delivery === "queued")
    if (queuedEntry) {
      const active: TranscriptEntry = { ...queuedEntry }
      delete active.delivery
      this.#state = {
        ...this.#state,
        entries: [...this.#state.entries.filter((entry) => entry.id !== queuedEntry.id), active],
      }
      this.#emitOps([
        { op: "remove", id: queuedEntry.id },
        { op: "upsert", entry: active },
      ])
    }
    this.#runTurn(text, ++this.#generation)
  }

  #interrupt() {
    this.#generation += 1
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = undefined
    if (this.#state.permission) {
      this.#state = { ...this.#state, permission: null }
      this.#permissionResolve?.(false)
      this.#permissionResolve = undefined
    }
    if (!this.#state.busy) return
    const streaming = this.#state.entries.find((entry) => entry.streaming)
    if (streaming) this.#patch(streaming.id, { streaming: false })
    this.#push(this.#entry("Otis", "_Interrupted._"))
    this.#setBusy(false, "idle")
    this.#emitStatus()
    // Like the real runtime, stopping one turn hands the next queued follow-up to the conversation.
    const queued = this.#queued.shift()
    if (queued) this.#activateQueued(queued)
  }

  #streamText(entryId: number, text: string, generation: number, done: () => void) {
    let index = 0
    let ticks = 0
    const step = () => {
      if (generation !== this.#generation) return
      index = Math.min(text.length, index + 14)
      this.#patch(entryId, { text: text.slice(0, index), streaming: index < text.length })
      // An estimate every quarter second of streaming, wandering around the local model's rate.
      if (++ticks % 7 === 0) {
        const tokensPerSecond = 38.4 + 6 * Math.sin(ticks / 5) + (index % 5) - 2
        this.#state = { ...this.#state, speed: { tokensPerSecond, exact: false } }
        this.#emitStatus()
      }
      if (index < text.length) this.#after(generation, 36, step)
      else done()
    }
    step()
  }

  #entry(speaker: "You" | "Otis", text: string): TranscriptEntry {
    return { id: this.#nextId++, kind: "message", speaker, text }
  }

  #pushAssistant(text: string, streaming: boolean): TranscriptEntry {
    return this.#push({ id: this.#nextId++, kind: "message", speaker: "Otis", text, streaming })
  }

  #push(entry: TranscriptEntry): TranscriptEntry {
    this.#state = { ...this.#state, entries: [...this.#state.entries, entry] }
    this.#emitOps([{ op: "upsert", entry }])
    return entry
  }

  #patch(id: number, patch: Partial<TranscriptEntry>) {
    const entry = this.#state.entries.find((candidate) => candidate.id === id)
    if (!entry) return
    const updated = { ...entry, ...patch }
    this.#state = {
      ...this.#state,
      entries: this.#state.entries.map((candidate) => (candidate.id === id ? updated : candidate)),
    }
    this.#emitOps([{ op: "upsert", entry: updated }])
  }

  #after(generation: number, delay: number, fn: () => void) {
    this.#timer = setTimeout(() => {
      if (generation !== this.#generation) return
      fn()
    }, delay)
  }

  #status(): DesktopStatus {
    const { entries: _entries, tabs, ...status } = this.#state
    const model = status.model
    const capability = model?.provider === "local" ? localThinkingCapability(model.id) : undefined
    const focusedRuntime = status.runtimes.find((entry) => entry.focused)
    const focused = focusedRuntime?.session
    return {
      ...status,
      // The composer's ring reads the focused session's context, as the real status does.
      contextTokens: focusedRuntime?.contextTokens ?? status.contextTokens,
      sessions: this.#sessions(),
      // A session from a folder no workspace registered is read until its folder is located.
      needsWorkspace:
        focused !== null &&
        status.sessions.some((session) => session.id === focused?.id && !session.workspacePath),
      artifacts: tabs.map((tab) => ({ runtime: 1, ...tab })),
      localThinking:
        model && capability
          ? {
              ...capability,
              modelId: model.id,
              selected: this.#localThinking[model.id] ?? "default",
            }
          : null,
    }
  }

  #emitOps(ops: TranscriptPatchOp[]) {
    this.#emit({ type: "transcript", revision: ++this.#revision, ops })
  }

  #emitStatus(ops?: TranscriptPatchOp[], panes: PaneOps[] = []) {
    // A session off screen with no session and no transcript has nothing to keep.
    const empty = (entry: RuntimeSummary) =>
      !this.#state.panes.includes(entry.runtime) &&
      entry.session === null &&
      (this.#transcripts.get(entry.runtime)?.length ?? 0) === 0
    for (const entry of this.#state.runtimes.filter(empty)) this.#transcripts.delete(entry.runtime)
    this.#state = {
      ...this.#state,
      runtimes: this.#state.runtimes.filter((entry) => !empty(entry)),
    }
    this.#emit({
      type: "status",
      revision: ++this.#revision,
      status: this.#status(),
      ...(ops ? { ops } : {}),
      ...(panes.length > 0 ? { panes } : {}),
    })
  }

  #emit(event: DesktopEvent) {
    for (const listener of this.#listeners) listener(event)
  }
}

type CannedReply = { reasoning: string; intro: string; denied: string; final: string }

let fixtureId = 1
// Every fixture user turn has ended, so each carries a turn seq a branch can be cut at, and each
// settled answer its place in the session, so it takes notes and other lengths.
const fixture = (entry: Omit<TranscriptEntry, "id">): TranscriptEntry => {
  const id = fixtureId++
  const message = entry.kind === "message"
  const ended = message && entry.speaker === "You" && !entry.delivery
  const answer = message && entry.speaker === "Otis" && !entry.streaming
  return {
    id,
    ...entry,
    ...(ended ? { turnSeq: id } : {}),
    ...(answer ? { answer: { turnSeq: 1, index: id } } : {}),
  }
}
/** Transcripts of sessions branched during the demo, by the branch's id. */
const forkedTranscripts = new Map<string, TranscriptEntry[]>()
const tool = (action: ToolAction, subject: string, toolCallId: string, diff?: string) => {
  const { kind, label } = describeToolAction(action, subject)
  return fixture({
    kind: "tool",
    speaker: "Tool",
    text: label,
    activityKind: kind,
    activityAction: action,
    activitySubject: subject,
    toolCallId,
    ...(diff ? { diff } : {}),
  })
}

function savedVersionsTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Show me the three saved versions of the launch plan.",
    }),
    {
      ...tool("publish_artifact", "launch-plan.docx", "call_publish_plan"),
      artifact: DEMO_LATEST_WORD.metadata.publication.reference,
      artifactDisplay: "ready",
    },
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "The launch plan has three saved versions: initial draft, review, and approved. Canvas opens on the latest. Use the selector in its header to compare them; this card always reopens the latest version.",
    }),
    tool("edit", "src/desktop/renderer/shell/AppShell.tsx", "call_edit_shell", SAMPLE_DIFF),
    {
      ...tool("write", "launch-plan.docx", "call_write_plan"),
      artifact: { source: "workspace", path: "launch-plan.docx", kind: "docx" },
      artifactDisplay: "ready",
    },
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "For comparison, that is the working file, separate from the saved copies.",
    }),
  ]
}

function sessionTranscript(id: string | undefined): TranscriptEntry[] {
  fixtureId = 1
  switch (id) {
    case "session_versions":
      return savedVersionsTranscript()
    case "session_demo2":
      return flakyLockTranscript()
    case "session_tools":
      return toolActivityTranscript()
    case "session_demo3":
      return ggufCleanupTranscript()
    case "session_notes":
      return readingListTranscript()
    case "session_store":
      return sessionStoreTranscript()
    case "session_notes_022":
      return releaseNotesTranscript()
    case "session_old":
      return legacyImportTranscript()
    case "work_announce":
      return [
        fixture({
          kind: "message",
          speaker: "You",
          text: "Draft the launch announcement for the blog. Keep it short, and use the new date from the plan.",
        }),
        tool("read", "launch-plan.docx", "w1"),
      ]
    case "work_pricing":
      return [
        fixture({
          kind: "message",
          speaker: "You",
          text: "Compare how our three competitors price their team plans, in a table.",
        }),
        tool("web_search", "Northwind Halden Brightline team plan pricing", "w2"),
        tool("web_read", "northwind.com/pricing", "w3"),
        tool("web_read", "halden.io/pricing", "w4"),
      ]
    case "work_interviews":
      return [
        fixture({
          kind: "message",
          speaker: "You",
          text: "Pull the main themes from last week's customer interviews.",
        }),
        tool("read", "interviews/", "w5"),
        fixture({
          kind: "message",
          speaker: "Otis",
          text: `Across the 12 interviews, three themes came up again and again:

- **Setup takes too long.** Seven people mentioned the first-week onboarding.
- **Sharing is the main reason to upgrade.** Teams want to hand a document to someone outside.
- **Pricing feels fair**, but annual billing is hard to approve without a quote.`,
        }),
      ]
    default:
      if (id !== undefined && forkedTranscripts.has(id)) return forkedTranscripts.get(id) ?? []
      return id !== undefined && DEMO_ARTIFACTS_BY_SESSION.has(id) ? demoTranscript() : []
  }
}

/**
 * Every label describeToolCall can produce, once each, so the transcript shows how each card
 * reads. Consecutive actions collapse into a run; a card between messages stands alone.
 */
function toolActivityTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Show me one of every tool activity you report, then a long run of them.",
    }),
    fixture({ kind: "message", speaker: "Otis", text: "Web and skills, as a run:" }),
    tool("web_search", "llama.cpp b11057 release notes", "t1"),
    tool("web_read", "https://github.com/ggml-org/llama.cpp/releases/tag/b11057", "t2"),
    tool("skill", "documents", "t3"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Finding, searching, and inspecting files:",
    }),
    tool("glob", "src/**/*.ts", "t4"),
    tool("grep", "describeToolCall", "t5"),
    tool("read", "src/tools/activity.ts", "t6"),
    tool("inspect_command", "ls -la src/tools", "t7"),
    tool("git_command", "git status --short", "t8"),
    fixture({ kind: "message", speaker: "Otis", text: "A single card between messages:" }),
    tool("command", "bun test tests/tools", "t9"),
    fixture({ kind: "message", speaker: "Otis", text: "An edit shows its diff inline:" }),
    tool("edit", "src/desktop/renderer/shell/AppShell.tsx", "t10", SAMPLE_DIFF),
    fixture({ kind: "message", speaker: "Otis", text: "Writes and documents:" }),
    tool("write", "docs/tool-activity.md", "t11"),
    tool("save_attachment", "attachments/brief.pdf", "t12"),
    tool("edit_document", "launch-plan.docx", "t13"),
    tool("document_check", "launch-plan.docx", "d1"),
    tool("document_inspect_pdf", "product-brief.pdf", "d2"),
    tool("document_create", "launch-plan.docx", "d3"),
    tool("document_edit_pdf", "product-brief.pdf", "d4"),
    tool("document_convert", "launch-plan.docx", "d5"),
    tool("document_render", "product-brief.pdf", "d6"),
    tool("publish_artifact", "docs/tool-activity.md", "t16"),
    fixture({ kind: "message", speaker: "Otis", text: "Delegating to a subagent:" }),
    tool("agent", "Audit every tool label for consistency", "t17"),
    tool("wait_subagents", "subagent reports", "t18"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "And a long run, collapsed until expanded:",
    }),
    tool("search_command", "rg TOOL_ACTIVITY_KINDS src", "t18"),
    tool("read", "src/tools/activity.ts", "t19"),
    tool("read", "src/desktop/renderer/features/conversation/ToolCard.tsx", "t20"),
    tool("glob", "tests/desktop/renderer/*.tsx", "t21"),
    tool("read", "tests/desktop/renderer/rendering.test.tsx", "t22"),
    tool("git_command", "git log --oneline -5", "t23"),
    tool("command", "bun run typecheck", "t24"),
    tool("command", "bun test tests/desktop/renderer", "t25"),
    fixture({ kind: "message", speaker: "Otis", text: "Memory across sessions:" }),
    tool("recall", "session lock flakiness", "t26"),
    { ...tool("recall", "the deploy runbook", "t26b"), outcome: "empty" },
    tool("remember", "Session locks live in src/storage/session-lock.ts.", "t27"),
    tool("forget", "The lock test is flaky.", "t28"),
    fixture({ kind: "message", speaker: "Otis", text: "Routines, from chat:" }),
    tool("routines_list", "routines", "t29"),
    tool("routines_save", "Nightly tests", "t30"),
    tool("routines_remove", "Nightly tests", "t31"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "That is every label the runtime produces. Click a run to expand its actions.",
    }),
  ]
}

function ggufCleanupTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Refactor the GGUF cache cleanup so unpinned runtime bundles go in one pass",
    }),
    fixture({
      kind: "reasoning",
      speaker: "Thinking",
      text: "removeUnpinnedRuntimeBundles lists the bin directory, filters, then loops. One loop with the pinned release tag as the guard does the same with less code.",
      reasoningId: "r100",
      startedAt: "2026-09-07T10:00:00Z",
      endedAt: "2026-09-07T10:00:01Z",
      durationMs: 900,
    }),
    fixture({ kind: "message", speaker: "Otis", text: "Reading the cache code first." }),
    tool("read", "src/inference/gguf-cache.ts", "g1"),
    tool("read", "src/inference/llama-runtime.ts", "g2"),
    tool(
      "edit",
      "src/inference/gguf-cache.ts",
      "g3",
      `--- a/src/inference/gguf-cache.ts
+++ b/src/inference/gguf-cache.ts
@@ -211,9 +211,8 @@ export async function removeUnpinnedRuntimeBundles(root: string) {
-  const entries = await readdir(root, { withFileTypes: true })
-  const stale = entries.filter((entry) => entry.isDirectory() && entry.name !== LLAMA_CPP_RELEASE_TAG)
-  for (const entry of stale) await rm(join(root, entry.name), { recursive: true, force: true })
+  for (const entry of await readdir(root, { withFileTypes: true }))
+    if (entry.isDirectory() && entry.name !== LLAMA_CPP_RELEASE_TAG)
+      await rm(join(root, entry.name), { recursive: true, force: true })
 }`,
    ),
    tool("command", "bun test tests/inference/gguf-cache.test.ts", "g4"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Cleanup is one pass now: every directory under \`bin\` except the pinned release tag is removed as it is found, so a partial failure leaves no half-filtered list behind.

| Before | After |
| --- | --- |
| Read the directory, build a list, loop the list | One loop with the release tag as the guard |
| 3 statements, 2 allocations | 1 statement |

The cache tests pass: **18 tests, 0 failures**.`,
    }),
  ]
}

const FLAKY_LOCK_PROMPT = "The session lock test is flaky on CI. Find out why and fix it."
function flakyLockTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: `${FLAKY_LOCK_PROMPT}\n📎 ci-run.png\n📄 lock-failures.log`,
      messageText: FLAKY_LOCK_PROMPT,
      images: ["ci-run.png"],
      artifacts: [
        {
          source: "attachment",
          sha256: "f".repeat(64),
          name: "lock-failures.log",
          kind: "text",
          mimeType: "text/plain",
        },
      ],
    }),
    fixture({
      kind: "reasoning",
      speaker: "Thinking",
      text: "Every test in the file shares one home directory. A lock left by the previous test is younger than the 30 second stale window, so the next test sees the session as held.",
      reasoningId: "r200",
      startedAt: "2026-09-07T11:00:00Z",
      endedAt: "2026-09-07T11:00:02Z",
      durationMs: 1700,
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Let me look at the lock and the test setup.",
    }),
    tool("grep", "acquireSessionLock", "l1"),
    tool("read", "tests/app/sessions.test.ts", "l2"),
    tool(
      "edit",
      "tests/app/sessions.test.ts",
      "l3",
      `--- a/tests/app/sessions.test.ts
+++ b/tests/app/sessions.test.ts
@@ -11,8 +11,8 @@ import { useOtisHome } from "./support/otis-home.js"
 const isolate = useOtisHome()
-const home = await isolate("otis-sessions-")

 async function coordinator() {
+  const home = await isolate("otis-sessions-")
   const transcript = new TranscriptStore()`,
    ),
    tool("command", "bun test tests/app/sessions.test.ts --repeat 20", "l4"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Each test now gets its own home directory, so a lock one test leaves behind can never look live to the next. Twenty runs in a row pass; before the change three of twenty failed.",
    }),
  ]
}

function readingListTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Group my reading list by theme and drop what I have already finished. It is in notes/reading.md.",
    }),
    tool("read", "notes/reading.md", "n1"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Twelve entries, four already marked done. The rest group into three themes:

### Systems
- *A Philosophy of Software Design*, Ousterhout
- *Designing Data-Intensive Applications*, Kleppmann

### Writing
- *Several Short Sentences About Writing*, Klinkenborg
- *On Writing Well*, Zinsser

### Local inference
- The llama.cpp server README
- "Fitting a model to a machine", notes from the PAIR docs

Say the word and I will rewrite \`notes/reading.md\` in this order.`,
    }),
  ]
}

function legacyImportTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Dry-run the legacy import against the 2019 export and tell me what would break.",
    }),
    tool("read", "import/legacy.ts, exports/2019.csv", "l1"),
    tool("command", "bun run import -- --dry-run exports/2019.csv", "l2"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `The dry run reads all 4,812 rows and would reject 37:

- 29 rows have dates in \`DD/MM/YYYY\` while the importer expects ISO.
- 8 rows reference customer ids that no longer exist.

Nothing is written in dry-run mode. Say the word and I will add a date normalizer and skip
the orphaned rows with a report.`,
    }),
  ]
}

function sessionStoreTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Migrate the session store to one file per runtime, keeping old sessions readable",
    }),
    fixture({
      kind: "reasoning",
      speaker: "Thinking",
      text: "The file layout is decided in session-files. If new sessions get a runtime segment and readers accept both layouts, nothing needs a migration step.",
      reasoningId: "r400",
      startedAt: "2026-09-07T12:00:00Z",
      endedAt: "2026-09-07T12:00:02Z",
      durationMs: 2100,
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "This touches storage and both adapters. I'll start with the file layout, then the readers.",
    }),
    tool("read", "src/storage/session-files.ts", "s1"),
    tool("read", "src/storage/session.ts", "s2"),
    tool(
      "edit",
      "src/storage/session-files.ts",
      "s3",
      `--- a/src/storage/session-files.ts
+++ b/src/storage/session-files.ts
@@ -28,6 +28,9 @@ export function sessionDirectory(options: SessionOptions) {
 export function sessionFile(options: SessionOptions, sessionId: string) {
-  return join(sessionDirectory(options), \`\${sessionId}.jsonl\`)
+  return join(sessionDirectory(options), runtimeSegment(options), \`\${sessionId}.jsonl\`)
 }
+
+/** Older sessions sit in the directory itself; new ones under their runtime. */
+const runtimeSegment = (options: SessionOptions) => options.runtime ?? ""`,
    ),
    tool(
      "edit",
      "src/storage/session.ts",
      "s4",
      `--- a/src/storage/session.ts
+++ b/src/storage/session.ts
@@ -341,12 +341,14 @@ async function digestSessions(options: Omit<SessionOptions, "sessionId">) {
   const directory = sessionDirectory(options)
-  let fileNames: string[]
+  let files: { name: string; runtime?: string }[]
   try {
-    fileNames = await readdir(directory)
+    files = await listSessionFiles(directory)
   } catch (error) {
     if (isNotFoundError(error)) return []
     throw error
   }
-  for (const fileName of fileNames) {
-    if (!fileName.endsWith(".jsonl")) continue
+  for (const { name, runtime } of files) {
+    if (!name.endsWith(".jsonl")) continue
+    const path = runtime ? join(directory, runtime, name) : join(directory, name)`,
    ),
    tool(
      "edit",
      "src/storage/session.ts",
      "s5",
      `--- a/src/storage/session.ts
+++ b/src/storage/session.ts
@@ -367,8 +369,10 @@ export async function digestAllSessions(seeds: string[] | undefined) {
   const dirs = await listWorkspaceSessionDirs(seeds)
   const grouped = await Promise.all(
-    dirs.map(async ({ dir, dirName, workspacePath }) => {
+    dirs.map(async ({ dir, dirName, workspacePath, runtimes }) => {
       try {
-        const sessions = await digestSessions({ cwd: "", directory: dir })
+        const sessions = (
+          await Promise.all(runtimes.map((runtime) => digestSessions({ cwd: "", directory: dir, runtime })))
+        ).flat()`,
    ),
    tool(
      "write",
      "src/storage/session-layout.ts",
      "s6",
      `--- a/src/storage/session-layout.ts
+++ b/src/storage/session-layout.ts
@@ -0,0 +1,24 @@
+import { readdir } from "node:fs/promises"
+import { join } from "node:path"
+
+/**
+ * Session files live either directly in a workspace's session directory (sessions written before
+ * runtimes had their own files) or one level down, under the runtime that wrote them. Readers see
+ * both; writers only ever use the runtime segment.
+ */
+export async function listSessionFiles(directory: string) {
+  const entries = await readdir(directory, { withFileTypes: true })
+  const files: { name: string; runtime?: string }[] = []
+  for (const entry of entries) {
+    if (entry.isFile()) {
+      files.push({ name: entry.name })
+      continue
+    }
+    if (!entry.isDirectory()) continue
+    for (const name of await readdir(join(directory, entry.name)))
+      files.push({ name, runtime: entry.name })
+  }
+  return files
+}
+
+export const LEGACY_RUNTIME = ""`,
    ),
    tool("command", "bun run typecheck", "s7"),
    tool(
      "edit",
      "src/app/sessions.ts",
      "s8",
      `--- a/src/app/sessions.ts
+++ b/src/app/sessions.ts
@@ -96,7 +96,8 @@ export class SessionCoordinator {
   constructor(
     private readonly transcript: TranscriptStore,
-    private readonly options: SessionOptions,
+    options: SessionOptions,
+    readonly runtime: string,
   ) {
-    this.#options = options
+    this.#options = { ...options, runtime }
   }`,
    ),
    tool(
      "edit",
      "src/desktop/main/runtime.ts",
      "s9",
      `--- a/src/desktop/main/runtime.ts
+++ b/src/desktop/main/runtime.ts
@@ -1384,7 +1384,7 @@ export class DesktopRuntime {
     if (this.#historyCache === undefined) {
       const pending = listGlobalHistory(RECENT_ARTIFACTS, {
         open: app.openSessions(this.#panes),
-        seeds: [...new Set(app.runtimes.map((runtime) => runtime.workspace.cwd))],
+        seeds: [...new Set(app.runtimes.map((runtime) => runtime.workspace.cwd))].sort(),
       })`,
    ),
    tool(
      "edit",
      "src/cli/interactive-app.ts",
      "s10",
      `--- a/src/cli/interactive-app.ts
+++ b/src/cli/interactive-app.ts
@@ -212,9 +212,9 @@ export class InteractiveApp {
   #openSession(id: string) {
-    const session = openSession({ cwd: this.cwd, sessionId: id })
+    const session = openSession({ cwd: this.cwd, sessionId: id, runtime: this.runtimeId })
     this.transcript.replaceMessages(session.messages())
-    this.status(\`Opened \${id}\`)
+    this.status(\`Opened \${id} (\${session.runtime ?? "legacy"})\`)
   }`,
    ),
    tool(
      "edit",
      "src/storage/session-files.ts",
      "s11",
      `--- a/src/storage/session-files.ts
+++ b/src/storage/session-files.ts
@@ -40,4 +43,9 @@ const runtimeSegment = (options: SessionOptions) => options.runtime ?? ""
+
+/** A session's file under whichever layout holds it; the runtime segment wins when both exist. */
+export async function locateSessionFile(options: SessionOptions, sessionId: string) {
+  const nested = sessionFile(options, sessionId)
+  return (await pathExists(nested)) ? nested : join(sessionDirectory(options), \`\${sessionId}.jsonl\`)
+}`,
    ),
    tool("command", "bun test tests/storage tests/app", "s12"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Typecheck is clean and the storage and app tests pass. Six files changed; old sessions still read from the directory itself.",
    }),
    // Mid-thought: the busy session shows the live thinking status.
    fixture({
      kind: "reasoning",
      speaker: "Thinking",
      text: "The desktop reader indexes by runtime too, so its cache key has to include the segment.",
      streaming: true,
      reasoningId: "store-live",
    }),
  ]
}

function releaseNotesTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Draft release notes for 0.2.2 from what merged since 0.2.1",
    }),
    tool("command", "git log v0.2.1..HEAD --merges --format=%s", "v1"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `## 0.2.2

### Added
- Sessions run side by side: drag a session chip onto an edge to open up to four at once.
- Canvas keeps every open document as a tab.
- A system notification when a session finishes out of view.

### Changed
- Session listings, search and the home screen read each session file once per version.
- Network, disk and provider failures are reported in plain language.

### Fixed
- A session that could not be locked was reported as open in another window.
- The trace overlay no longer refetches on every status update.

Want this in \`CHANGELOG.md\` under the existing format?`,
    }),
  ]
}

function demoTranscript(): TranscriptEntry[] {
  return [
    fixture({
      kind: "message",
      speaker: "You",
      text: "Wire ⌘B to toggle the sidebar and make sure the listener is cleaned up",
    }),
    fixture({
      kind: "reasoning",
      speaker: "Thinking",
      text: "The shell already owns keyboard shortcuts. I'll look at AppShell, add the toggle there, and check the effect cleanup.",
      reasoningId: "r1",
      startedAt: "2026-09-07T10:00:00Z",
      endedAt: "2026-09-07T10:00:01Z",
      durationMs: 1150,
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Let me look at the shell's keyboard handling first.",
    }),
    tool("grep", "keydown", "c1"),
    tool("read", "src/desktop/renderer/shell/AppShell.tsx", "c2"),
    tool("edit", "src/desktop/renderer/shell/AppShell.tsx", "c3", SAMPLE_DIFF),
    tool("command", "bun test tests/desktop", "c4"),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Done. The shortcut lives in \`AppShell\` and the effect now returns a cleanup that removes exactly the listener it added.

\`\`\`tsx
useEffect(() => {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey && event.key === "b") setSidebarCollapsed((value) => !value)
  }
  window.addEventListener("keydown", onKeyDown)
  return () => window.removeEventListener("keydown", onKeyDown)
}, [])
\`\`\`

All 214 tests pass.`,
    }),
    fixture({
      kind: "message",
      speaker: "You",
      text: "Also collapse it automatically below 900px window width",
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Good call for narrow windows. I'll add a \`matchMedia\` listener in \`AppShell\` that collapses the sidebar under 900px, but only collapses automatically — it never re-expands on its own, so the user's explicit choice stays sticky.

\`\`\`mermaid
sequenceDiagram
  User->>AppShell: Resize below 900px
  AppShell->>Sidebar: Collapse
  Sidebar-->>User: Preserve the compact layout
\`\`\``,
    }),
    fixture({
      kind: "message",
      speaker: "You",
      text: "Can you show the agent loop and its runtime states too?",
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Here are two more views. Each Mermaid block can be opened in Canvas independently.

\`\`\`mermaid
flowchart TD
  Prompt[User prompt] --> Agent{Needs tools?}
  Agent -->|No| Answer[Reply directly]
  Agent -->|Yes| Tool[Run local tool]
  Tool --> Agent
  Agent --> Answer
\`\`\`

\`\`\`mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Working: Send
  Working --> Waiting: Permission needed
  Waiting --> Working: Approved
Working --> Idle: Complete
  Idle --> [*]
\`\`\``,
    }),
    fixture({
      kind: "message",
      speaker: "You",
      text: "And the release plan, the history, and how the work breaks down?",
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: `Here they are, one card each:
\`\`\`mermaid
flowchart LR
  Prompt[User prompt] --> Model[Model reply] --> Blocks[Mermaid blocks] --> Cards[Cards in chat] --> Canvas[Canvas tab] --> Export[Saved SVG]
\`\`\`
\`\`\`mermaid
gantt
  title Canvas release
  dateFormat YYYY-MM-DD
  section Build
  Pane layout      :done, a1, 2026-10-01, 6d
  Saved versions   :active, a2, after a1, 5d
  section Ship
  Beta             :a3, after a2, 4d
  Release          :milestone, after a3, 0d
\`\`\`
\`\`\`mermaid
timeline
  title Otis Canvas
  2026-09 : Markdown previews : Mermaid diagrams
  2026-10 : Word and PDF : Saved versions
  2026-11 : Spreadsheets : Slides
\`\`\`
\`\`\`mermaid
gitGraph
  commit id: "v0.2.41"
  branch feat/canvas
  commit id: "panes"
  commit id: "versions"
  checkout main
  merge feat/canvas id: "v0.2.42"
\`\`\`
\`\`\`mermaid
mindmap
  root((Canvas))
    Documents
      Markdown
      Word
      PDF
    Diagrams
      Inline
      Tabs
    Versions
\`\`\``,
    }),
    fixture({
      kind: "message",
      speaker: "Otis",
      text: "Document and webpage outputs stay compact in the conversation. Open any artifact in Canvas:",
      artifacts: [
        { source: "workspace", path: "product-brief.pdf", kind: "pdf" },
        { source: "workspace", path: "launch-plan.docx", kind: "docx" },
        { source: "workspace", path: "canvas-overview.html", kind: "html" },
        { source: "workspace", path: "trip-budget.xlsx", kind: "xlsx" },
        { source: "workspace", path: "trip-plan.pptx", kind: "pptx" },
        { source: "workspace", path: "canvas-demo.md", kind: "markdown" },
      ],
    }),
  ]
}
