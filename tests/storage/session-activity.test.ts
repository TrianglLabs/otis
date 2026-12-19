import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { TranscriptStore } from "../../src/app/transcript.js"
import { compactionSummaryMessage } from "../../src/core/compaction.js"
import type { ChatMessage } from "../../src/inference/types.js"
import { openSession } from "../../src/storage/session.js"
import { readSessionEvents } from "../../src/storage/session-events.js"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe("session tool activity", () => {
  it("replays artifact revisions by admitted turn across steering, compaction, and later turns", async () => {
    const cwd = await trackedTempDir()
    const options = { cwd, directory: join(cwd, "sessions") }
    const session = await openSession(options)
    const artifact = { source: "workspace" as const, path: "brief.md", kind: "markdown" as const }
    const activity = (toolCallId: string) => ({
      ...toolActivity(toolCallId, "brief.md", "diff"),
      artifact,
    })
    const first = await session.admitPrompt("Draft the brief")
    const steering = { role: "user" as const, content: "Make it shorter" }
    await session.steerPrompt(first, steering)
    await session.compactTurn(first, "Drafted", [], {}, 1, {
      messages: [first.message, ...toolMessages("edit_1", "brief.md"), steering],
      toolActivities: [activity("edit_1")],
    })
    await session.completeTurn(first, toolMessages("edit_2", "brief.md"), {
      toolActivities: [activity("edit_2")],
    })
    const next = await session.admitPrompt("Revise it again")
    await session.completeTurn(next, toolMessages("edit_3", "brief.md"), {
      toolActivities: [activity("edit_3")],
    })

    const reopened = await openSession(options)
    const replay = reopened.replayTranscript()
    const transcript = new TranscriptStore("/work")
    transcript.replaceMessages(reopened.replay().messages, replay.turns)
    expect(
      transcript.entries
        .filter((entry) => entry.artifactDisplay === "ready")
        .map((entry) => entry.toolCallId),
    ).toEqual(["edit_2", "edit_3"])
    expect(
      transcript.toolActivitiesFor(replay.messages).filter((entry) => entry.artifact),
    ).toHaveLength(3)
  })
  it("keeps a call that found nothing out of the replayed transcript and rejects other outcomes", async () => {
    const cwd = await trackedTempDir()
    const options = { cwd, directory: join(cwd, "sessions") }
    const session = await openSession(options)
    const admission = await session.admitPrompt("what do we know about the limiter?")
    await session.completeTurn(admission, toolMessages("recall_1", "limiter"), {
      toolActivities: [{ ...toolActivity("recall_1", "limiter", "diff"), outcome: "empty" }],
    })
    const reopened = await openSession(options)
    const transcript = new TranscriptStore("/work")
    transcript.replaceMessages(reopened.replay().messages, reopened.replayTranscript().turns)
    expect(transcript.entries.filter((entry) => entry.kind === "tool")).toMatchObject([
      { toolCallId: "recall_1", outcome: "empty" },
    ])
    expect(transcript.toolActivitiesFor(reopened.replay().messages)).toMatchObject([
      { toolCallId: "recall_1", outcome: "empty" },
    ])
    // Only "empty" is an outcome worth keeping; anything else is a corrupt line.
    const file = join(options.directory, "default.jsonl")
    const lines = (await readSessionEvents(file)).map((event) => JSON.stringify(event))
    const last = JSON.parse(lines.at(-1) as string)
    last.toolActivities[0].outcome = "later"
    await writeFile(file, [...lines.slice(0, -1), JSON.stringify(last)].join("\n").concat("\n"))
    await expect(readSessionEvents(file)).rejects.toThrow("tool activity outcome was invalid")
  })
  it("archives active-turn tool cards and subagent traces independently of retained model context", async () => {
    const cwd = await trackedTempDir()
    const options = { cwd, directory: join(cwd, "sessions") }
    const session = await openSession(options)
    const admission = await session.admitPrompt("map the repo")
    const messages = delegationMessages("call_agent")
    const toolActivities = [
      { toolCallId: "call_agent", activityKind: "agent" as const, label: "Delegating: Map" },
    ]
    const subagents = [
      {
        toolCallId: "call_agent",
        title: "Map",
        status: "complete" as const,
        messages: toolMessages("child_edit", "a.ts"),
        toolActivities: [toolActivity("child_edit", "a.ts", "saved diff")],
      },
    ]
    await session.compactTurn(admission, "Progress.", [], {}, 0, {
      messages,
      toolActivities,
      subagents,
    })
    await session.completeTurn(admission, [])
    await session.compact("Final summary.", [])
    const reopened = await openSession(options)
    expect(reopened.replay()).toEqual({
      messages: [compactionSummaryMessage("Final summary.")],
      toolActivities: [],
      subagents: [],
    })
    expect(reopened.replayTranscript()).toMatchObject({
      messages: [
        ...messages,
        compactionSummaryMessage("Progress."),
        compactionSummaryMessage("Final summary."),
      ],
      toolActivities,
      subagents,
    })
  })

  it("persists tool activities and diffs across a close and reopen", async () => {
    const cwd = await trackedTempDir()
    const directory = join(cwd, "sessions")
    const session = await openSession({ cwd, directory })
    const admission = await session.admitPrompt("update the file")
    const messages: ChatMessage[] = [
      { role: "user", content: "update the file" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "I'll edit it." },
          {
            type: "tool_call",
            toolCall: {
              id: "call_edit",
              name: "edit",
              arguments: '{"path":"app.ts","old":"a","new":"b"}',
            },
          },
        ],
      },
      { role: "tool", toolCallId: "call_edit", content: "edit: app.ts\n\nupdated" },
      { role: "assistant", content: [{ type: "text", text: "Done." }] },
    ]
    const toolActivities = [
      {
        toolCallId: "call_edit",
        activityKind: "file_edit" as const,
        label: "Editing file: app.ts",
        diff: "--- app.ts\n+++ app.ts\n-a\n+b",
        artifact: { source: "workspace" as const, path: "app.md", kind: "markdown" as const },
      },
    ]

    await session.completeTurn(admission, messages, { toolActivities })
    const reopened = await openSession({ cwd, directory })

    expect(reopened.replay()).toEqual({ messages, toolActivities, subagents: [] })
    expect(reopened.events.at(-1)).toMatchObject({ type: "turn_completed", toolActivities })
    expect(reopened.events.at(-1)).not.toHaveProperty("subagents")
  })

  it("persists subagent traces with their delegating call and rejects runs without one", async () => {
    const cwd = await trackedTempDir()
    const directory = join(cwd, "sessions")
    const session = await openSession({ cwd, directory })
    const admission = await session.admitPrompt("map the repo")
    const messages = delegationMessages("call_agent")
    const toolActivities = [
      { toolCallId: "call_agent", activityKind: "agent" as const, label: "Delegating: Map" },
    ]
    const subagents = [
      {
        toolCallId: "call_agent",
        title: "Map",
        status: "complete" as const,
        messages: [
          { role: "user" as const, content: "Map the repo." },
          {
            role: "assistant" as const,
            content: [
              {
                type: "tool_call" as const,
                toolCall: { id: "read_1", name: "read", arguments: '{"path":"a.ts"}' },
              },
            ],
          },
          { role: "tool" as const, toolCallId: "read_1", content: "a" },
          { role: "assistant" as const, content: [{ type: "text" as const, text: "Report." }] },
        ],
        toolActivities: [
          {
            toolCallId: "read_1",
            activityKind: "file_read" as const,
            label: "Reading files: a.ts",
          },
        ],
        durationMs: 1200,
      },
    ]

    await session.completeTurn(admission, messages, { toolActivities, subagents })
    const reopened = await openSession({ cwd, directory })
    expect(reopened.replay()).toEqual({ messages, toolActivities, subagents })

    const orphan = join(cwd, "orphan.jsonl")
    await writeFile(
      orphan,
      turnFile(messages, { subagents: [{ ...subagents[0], toolCallId: "call_missing" }] }),
    )
    await expect(readSessionEvents(orphan)).rejects.toThrow(
      "subagent run did not match an agent tool call",
    )

    const notAgent = join(cwd, "not-agent.jsonl")
    await writeFile(
      notAgent,
      turnFile(toolMessages("call_edit", "a.ts"), {
        subagents: [{ ...subagents[0], toolCallId: "call_edit" }],
      }),
    )
    await expect(readSessionEvents(notAgent)).rejects.toThrow(
      "subagent run did not match an agent tool call",
    )
  })

  it("rejects malformed subagent runs", async () => {
    const cwd = await trackedTempDir()
    const messages = delegationMessages("call_agent")
    const run = { toolCallId: "call_agent", title: "Map", status: "complete", messages: [] }
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...run, title: " " }, "subagent run title must be a non-empty string"],
      [{ ...run, status: "running" }, "subagent run status was invalid"],
      [{ ...run, durationMs: -1 }, "subagent run durationMs must be a non-negative integer"],
      [{ ...run, messages: [{ role: "system" }] }, "messages must be chat messages"],
      [
        {
          ...run,
          toolActivities: [{ toolCallId: "read_x", activityKind: "file_read", label: "Reading" }],
        },
        "tool activity did not match a tool call",
      ],
    ]

    for (const [index, [subagent, error]] of cases.entries()) {
      const path = join(cwd, `bad-${index}.jsonl`)
      await writeFile(path, turnFile(messages, { subagents: [subagent] }))
      await expect(readSessionEvents(path)).rejects.toThrow(error)
    }
  })

  it("rejects malformed persisted tool activity metadata", async () => {
    const cwd = await trackedTempDir()
    const path = join(cwd, "bad-activity.jsonl")
    const events = [
      { seq: 1, sessionId: "default", at: "now", type: "session_started", version: 1 },
      {
        seq: 2,
        sessionId: "default",
        at: "later",
        type: "turn_completed",
        promptId: "prompt_1",
        messages: [],
        toolActivities: [
          { toolCallId: "call_1", activityKind: "unknown", label: "Doing something" },
        ],
      },
    ]
    await writeFile(path, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`)

    await expect(readSessionEvents(path)).rejects.toThrow("tool activity activityKind was invalid")
  })

  it("reads a session saved when subagents were coworkers", async () => {
    const cwd = await trackedTempDir()
    const path = join(cwd, "coworkers.jsonl")
    const messages: ChatMessage[] = [
      { role: "user", content: "map the repo" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_call",
            toolCall: { id: "call_wait", name: "wait_coworkers", arguments: "{}" },
          },
        ],
      },
      { role: "tool", toolCallId: "call_wait", content: "1 coworker report(s)" },
      { role: "user", content: "[Coworker report: Map]\n\nThree packages." },
      { role: "user", content: "[Coworker failed: Docs]\n\nInterrupted." },
      { role: "assistant", content: [{ type: "text", text: "Mapped." }] },
    ]
    const activity = {
      toolCallId: "call_wait",
      activityKind: "agent",
      action: "wait_coworkers",
      subject: "coworker reports",
      label: "Waiting for coworkers: coworker reports",
    }
    const events = [
      { seq: 1, sessionId: "default", at: "now", type: "session_started", version: 1 },
      {
        seq: 2,
        sessionId: "default",
        at: "later",
        type: "turn_completed",
        promptId: "prompt_1",
        messages,
        toolActivities: [activity],
      },
    ]
    await writeFile(path, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`)

    const [, turn] = await readSessionEvents(path)
    expect(turn).toMatchObject({ toolActivities: [{ ...activity, action: "wait_subagents" }] })
    // Delivered reports are model context, then as now, not prompts the user typed.
    const transcript = new TranscriptStore("/work")
    transcript.replaceMessages(messages)
    expect(
      transcript.entries.filter((entry) => entry.speaker === "You").map((entry) => entry.text),
    ).toEqual(["map the repo"])
  })

  it("replaces prior tool activities with the activities retained by compaction", async () => {
    const cwd = await trackedTempDir()
    const session = await openSession({ cwd, directory: join(cwd, "sessions") })
    const admission = await session.admitPrompt("edit old.ts")
    await session.completeTurn(admission, toolMessages("call_old", "old.ts", "edit old.ts"), {
      toolActivities: [toolActivity("call_old", "old.ts", "old diff")],
    })

    const keptMessages = toolMessages("call_kept", "kept.ts").slice(1)
    const keptActivities = [toolActivity("call_kept", "kept.ts", "kept diff")]

    await session.compact("Summary", keptMessages, { toolActivities: keptActivities })

    expect(session.replay().toolActivities).toEqual(keptActivities)
    expect(session.replay().messages).toEqual([
      { role: "user", content: "[Compacted conversation summary]\n\nSummary" },
      ...keptMessages,
    ])
  })
})

function toolMessages(toolCallId: string, path: string, prompt = "prompt"): ChatMessage[] {
  return [
    { role: "user", content: prompt },
    {
      role: "assistant",
      content: [
        {
          type: "tool_call",
          toolCall: {
            id: toolCallId,
            name: "edit",
            arguments: `{"path":"${path}","old":"a","new":"b"}`,
          },
        },
      ],
    },
    { role: "tool", toolCallId, content: "updated" },
  ]
}

function toolActivity(toolCallId: string, path: string, diff: string) {
  return { toolCallId, activityKind: "file_edit" as const, label: `Editing file: ${path}`, diff }
}

function delegationMessages(toolCallId: string): ChatMessage[] {
  return [
    { role: "user", content: "map the repo" },
    {
      role: "assistant",
      content: [
        {
          type: "tool_call",
          toolCall: {
            id: toolCallId,
            name: "agent",
            arguments: '{"description":"Map","prompt":"List."}',
          },
        },
      ],
    },
    { role: "tool", toolCallId, content: "agent: Map\n\nReport." },
    { role: "assistant", content: [{ type: "text", text: "Done." }] },
  ]
}

function turnFile(messages: ChatMessage[], details: Record<string, unknown>) {
  const events = [
    { seq: 1, sessionId: "default", at: "now", type: "session_started", version: 1 },
    {
      seq: 2,
      sessionId: "default",
      at: "later",
      type: "turn_completed",
      promptId: "prompt_1",
      messages,
      ...details,
    },
  ]
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
}

async function trackedTempDir() {
  const path = await mkdtemp(join(tmpdir(), "otis-session-activity-"))
  tempDirs.push(path)
  return path
}
