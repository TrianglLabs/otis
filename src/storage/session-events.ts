import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { type FileArtifactReference, isFileArtifactReference } from "../artifacts/types.js"
import { compactionSummaryMessage } from "../core/compaction.js"
import {
  DOCX_MIME_TYPE,
  isSupportedDocumentMimeType,
  MAX_DOCUMENTS_PER_MESSAGE,
  MAX_EXTRACTED_DOCUMENT_CHARS,
  MAX_RAW_DOCUMENT_BYTES,
  MAX_TOTAL_DOCUMENT_BYTES,
  MAX_TOTAL_EXTRACTED_DOCUMENT_CHARS,
  PDF_MIME_TYPE,
} from "../inference/document-constraints.js"
import {
  type ChatMessage,
  type DocumentContentPart,
  type ImageContentPart,
  isModelProvider,
  MAX_BASE64_IMAGE_BYTES,
  MAX_IMAGES_PER_REQUEST,
  type ModelProvider,
  type TokenUsage,
  type UserChatMessage,
  type UserContentPart,
} from "../inference/types.js"
import { MAX_SKILL_FILE_BYTES, SKILL_NAME } from "../skills/catalog.js"
import {
  isToolAction,
  isToolActivityKind,
  type ToolAction,
  type ToolActivityKind,
} from "../tools/activity.js"

export type BaseSessionEvent = {
  seq: number
  sessionId: string
  at: string
}

export type SessionToolActivity = {
  toolCallId: string
  activityKind: ToolActivityKind
  /** Sessions recorded before actions were noted carry only the label. */
  action?: ToolAction
  subject?: string
  label: string
  diff?: string
  artifact?: FileArtifactReference
  /** The call found nothing, a recall with no match; the transcript shows no row for it. */
  outcome?: "empty"
}

export type SessionSubagentStatus = "complete" | "failed" | "interrupted"

/** The full trace of one delegated run, keyed by the parent's `agent` call in the same turn. */
export type SessionSubagentRun = {
  toolCallId: string
  title: string
  status: SessionSubagentStatus
  messages: ChatMessage[]
  toolActivities?: SessionToolActivity[]
  durationMs?: number
}

/** Tool cards and delegated traces that accompany a turn's messages. */
export type SessionTurnDetails = {
  toolActivities?: SessionToolActivity[]
  subagents?: SessionSubagentRun[]
}

/** The part of an active turn archived before its model context is compacted. */
export type SessionTurnSegment = SessionTurnDetails & { messages: ChatMessage[] }

export type SessionReplay = {
  messages: ChatMessage[]
  toolActivities: SessionToolActivity[]
  subagents: SessionSubagentRun[]
}

/** A replayed turn: its segment, and the seq of the event that ended it once it has one. */
export type ReplayTurnSegment = SessionTurnSegment & { throughSeq?: number }

/** Human scrollback retains admitted turn boundaries even through steering and compaction. */
export type SessionTranscriptReplay = SessionReplay & { turns: ReplayTurnSegment[] }

/** What a request was for; a zoom rewrites an answer's length or notes a phrase of it. */
export type UsagePurpose = "agent" | "compaction" | "title" | "zoom"

/**
 * Where an answer sits in a session: the seq of the event that ended its turn, and its place
 * among that turn's answer texts, in order.
 */
export type AnswerAddress = { turnSeq: number; index: number }
/** An answer's length, from one sentence (-2) through its own (0) to a thorough account (2). */
export type AnswerLevel = -2 | -1 | 0 | 1 | 2

/** A margin note: the phrase it is on and what the model wrote about it. */
export type SavedNote = { id: string; answer: AnswerAddress; quote: string; text: string }

/** An answer's length as last chosen, and every other length written for it. */
export type SavedZoom = {
  answer: AnswerAddress
  level: AnswerLevel
  texts: Partial<Record<Exclude<AnswerLevel, 0>, string>>
}

export type NewSessionEvent =
  | { type: "session_started"; version: 1; cwd?: string }
  | { type: "prompt_admitted"; promptId: string; message: UserChatMessage }
  | { type: "turn_started"; promptId: string }
  | { type: "prompt_steered"; promptId: string; message: UserChatMessage }
  | ({ type: "turn_completed"; promptId: string; messages: ChatMessage[] } & SessionTurnDetails)
  | ({ type: "turn_interrupted"; promptId: string; messages: ChatMessage[] } & SessionTurnDetails)
  | ({
      type: "compacted"
      summary: string
      messages: ChatMessage[]
      throughSeq?: number
      promptId?: string
      steeringCount?: number
      turn?: SessionTurnSegment
    } & SessionTurnDetails)
  | {
      type: "usage_recorded"
      purpose: UsagePurpose
      promptId?: string
      /** The serving model, when the caller knew it: provider, id, and picker name. */
      provider?: ModelProvider
      model?: string
      modelName?: string
      usage: TokenUsage
    }
  | { type: "title_renamed"; title: string }
  | ({ type: "view_arranged" } & SessionView)
  | ({ type: "note_saved"; noteId: string } & Omit<SavedNote, "id">)
  | { type: "note_removed"; noteId: string }
  /**
   * An answer's length changed, with any version written for the change; the latest length
   * stands and the versions add up.
   */
  | ({ type: "answer_zoomed" } & SavedZoom)
  /** This session began as a copy of another's events through `throughSeq` of that session. */
  | { type: "session_forked"; from: { id: string; dirName: string }; throughSeq: number }

export type SessionEvent = BaseSessionEvent & NewSessionEvent

/**
 * The sessions this one was last on screen with, in their order, and how two of them split. A
 * session alone lists only itself. Identity is (dirName, id), as everywhere sessions are named.
 */
export type SessionView = {
  members: { id: string; dirName: string }[]
  axis: "row" | "column"
}

const IMAGE_MIME_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/tiff",
  "image/x-portable-pixmap",
]

export async function readSessionEvents(filePath: string): Promise<SessionEvent[]> {
  let content: string
  try {
    content = await readFile(filePath, "utf8")
  } catch (error) {
    if (isNotFoundError(error)) return []
    throw error
  }

  const events: SessionEvent[] = []
  for (const [index, rawLine] of content.split("\n").entries()) {
    const line = rawLine.trim()
    if (!line) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (error) {
      throw new Error(`Invalid session JSON at line ${index + 1}: ${(error as Error).message}`)
    }
    const event = parseSessionEvent(value, index + 1)
    const previous = events.at(-1)
    const expectedSeq = (previous?.seq ?? 0) + 1
    if (event.seq !== expectedSeq) {
      throw new Error(`Invalid session sequence at line ${index + 1}: expected ${expectedSeq}`)
    }
    if (previous && event.sessionId !== previous.sessionId) {
      throw new Error(`Invalid session event at line ${index + 1}: sessionId changed`)
    }
    events.push(event)
  }
  return events
}

type ReplayTurn = {
  promptId?: string
  admittedSeq?: number
  throughSeq?: number
  continuation?: boolean
  /** All steering admitted for this turn, so a checkpoint can preserve the unconsumed suffix. */
  steered?: UserChatMessage[]
  messages: ChatMessage[]
  toolActivities: SessionToolActivity[]
  subagents: SessionSubagentRun[]
}

export function replaySession(events: readonly SessionEvent[]): SessionReplay {
  let base: ReplayTurn = { messages: [], toolActivities: [], subagents: [] }
  const turns: ReplayTurn[] = []

  for (const event of events) {
    if (event.type === "compacted") {
      const active = event.promptId ? findReplayTurn(turns, event.promptId) : undefined
      base = replayTurn([compactionSummaryMessage(event.summary), ...event.messages], event)
      const throughSeq = event.throughSeq
      const preserved =
        throughSeq === undefined
          ? []
          : turns.filter((turn) => turn.admittedSeq !== undefined && turn.admittedSeq > throughSeq)
      turns.length = 0
      if (event.promptId) {
        const steered = active?.steered ?? []
        turns.push({
          ...replayTurn(steered.slice(event.steeringCount)),
          promptId: event.promptId,
          admittedSeq: throughSeq,
          continuation: true,
          steered,
        })
      }
      turns.push(...preserved)
    } else if (event.type === "prompt_admitted") {
      turns.push({
        ...replayTurn([event.message]),
        promptId: event.promptId,
        admittedSeq: event.seq,
      })
    } else if (event.type === "prompt_steered") {
      const turn = findReplayTurn(turns, event.promptId)
      if (turn) {
        turn.messages.push(event.message)
        turn.steered ??= []
        turn.steered.push(event.message)
      } else turns.push(replayTurn([event.message]))
    } else if (event.type === "turn_completed" || event.type === "turn_interrupted") {
      const turn = findReplayTurn(turns, event.promptId)
      if (turn) {
        Object.assign(
          turn,
          replayTurn(
            turn.continuation ? event.messages : [turn.messages[0], ...event.messages],
            event,
          ),
        )
      } else {
        turns.push(replayTurn([...event.messages], event))
      }
    }
  }

  // A prompt that never received a response is scrollback, not model history: it would be an
  // unanswered message every later request and compaction has to carry. This also covers older
  // files whose admitted prompt has no ending event.
  const all = [base, ...turns.filter((turn) => turn.messages.some((m) => m.role !== "user"))]
  return {
    messages: all.flatMap((turn) => turn.messages),
    toolActivities: all.flatMap((turn) => turn.toolActivities),
    subagents: all.flatMap((turn) => turn.subagents),
  }
}

function replayTurn(messages: ChatMessage[], details: SessionTurnDetails = {}): ReplayTurn {
  return {
    messages,
    toolActivities: [...(details.toolActivities ?? [])],
    subagents: [...(details.subagents ?? [])],
  }
}

/** Replays human scrollback. Compaction changes model context, never earlier transcript entries. */
export function replaySessionTranscript(events: readonly SessionEvent[]): SessionTranscriptReplay {
  const turns: (ReplayTurn & { archived?: SessionReplay })[] = []
  for (const event of events) {
    if (event.type === "prompt_admitted") {
      turns.push({
        ...replayTurn([event.message]),
        promptId: event.promptId,
        admittedSeq: event.seq,
      })
    } else if (event.type === "prompt_steered") {
      const turn = findReplayTurn(turns, event.promptId)
      if (turn) {
        turn.messages.push(event.message)
        turn.steered ??= []
        turn.steered.push(event.message)
      } else turns.push(replayTurn([event.message]))
    } else if (event.type === "compacted") {
      const marker = compactionSummaryMessage(event.summary)
      const turn = event.promptId ? findReplayTurn(turns, event.promptId) : undefined
      if (turn) {
        const pending = (turn.steered ?? []).slice(event.steeringCount)
        const archived = event.turn
          ? {
              messages: [...(turn.archived?.messages ?? []), ...event.turn.messages, marker],
              toolActivities: [
                ...(turn.archived?.toolActivities ?? []),
                ...(event.turn.toolActivities ?? []),
              ],
              subagents: [...(turn.archived?.subagents ?? []), ...(event.turn.subagents ?? [])],
            }
          : {
              // Released checkpoints lack archived turns; preserve the prompt events already
              // replayed.
              messages: [...turn.messages.slice(0, turn.messages.length - pending.length), marker],
              toolActivities: turn.toolActivities,
              subagents: turn.subagents,
            }
        Object.assign(turn, archived, { archived, messages: [...archived.messages, ...pending] })
      } else {
        const queued = turns.findIndex(
          (entry) =>
            event.throughSeq !== undefined &&
            entry.admittedSeq !== undefined &&
            entry.admittedSeq > event.throughSeq,
        )
        turns.splice(queued < 0 ? turns.length : queued, 0, replayTurn([marker]))
      }
    } else if (event.type === "turn_completed" || event.type === "turn_interrupted") {
      const turn = findReplayTurn(turns, event.promptId)
      if (turn) {
        turn.messages = [
          ...(turn.archived?.messages ?? turn.messages.slice(0, 1)),
          ...event.messages,
        ]
        turn.toolActivities = [
          ...(turn.archived?.toolActivities ?? []),
          ...(event.toolActivities ?? []),
        ]
        turn.subagents = [...(turn.archived?.subagents ?? []), ...(event.subagents ?? [])]
        turn.throughSeq = event.seq
      } else turns.push({ ...replayTurn([...event.messages], event), throughSeq: event.seq })
    }
  }
  return {
    turns: turns.map(({ messages, toolActivities, subagents, throughSeq }) => ({
      messages,
      toolActivities,
      subagents,
      ...(throughSeq === undefined ? {} : { throughSeq }),
    })),
    messages: turns.flatMap((turn) => turn.messages),
    toolActivities: turns.flatMap((turn) => turn.toolActivities),
    subagents: turns.flatMap((turn) => turn.subagents),
  }
}

/**
 * Keeps the records whose delegating tool call still appears in `messages`, e.g. after
 * compaction.
 */
export function forToolCalls<T extends { toolCallId: string }>(
  records: readonly T[],
  messages: readonly ChatMessage[],
) {
  const keptCallIds = new Set(toolCallCounts(messages).keys())
  return records.filter((record) => keptCallIds.has(record.toolCallId))
}

function findReplayTurn<T extends { promptId?: string }>(turns: T[], promptId: string) {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index]?.promptId === promptId) return turns[index]
  }
  return undefined
}

/**
 * The usage records of a session, one per request. Releases up to 0.2.19 wrote one record per
 * streamed chunk when a server reported a running count, so consecutive records that look like
 * one request's chunks collapse to the last: same prompt, purpose, provider and model, the prompt
 * tokens and cached count unchanged, the completion count never falling. Two sibling requests
 * that match all of that are told apart from a running count by nothing on disk, so this is a
 * heuristic for those files; sessions written since record each request once.
 */
export function recordedUsage(events: readonly SessionEvent[]) {
  const records: Extract<SessionEvent, { type: "usage_recorded" }>[] = []
  for (const event of events) {
    if (event.type !== "usage_recorded") continue
    const previous = records.at(-1)
    const repeat =
      previous !== undefined &&
      previous.promptId === event.promptId &&
      previous.purpose === event.purpose &&
      previous.provider === event.provider &&
      previous.model === event.model &&
      previous.usage.promptTokens === event.usage.promptTokens &&
      previous.usage.cachedPromptTokens === event.usage.cachedPromptTokens &&
      previous.usage.completionTokens <= event.usage.completionTokens
    if (repeat) records[records.length - 1] = event
    else records.push(event)
  }
  return records
}

export function replaySessionMessages(events: readonly SessionEvent[]) {
  return replaySession(events).messages
}

/** A listing skips files that vanished or cannot be parsed; every other failure surfaces. */
export function isUnreadableSessionFile(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return (
    isNotFoundError(error) ||
    message.startsWith("Invalid session ID:") ||
    message.startsWith("Invalid session JSON at line ") ||
    message.startsWith("Invalid session event at line ") ||
    message.startsWith("Invalid session sequence at line ")
  )
}

export function isNotFoundError(error: unknown) {
  return isRecord(error) && error.code === "ENOENT"
}

function parseSessionEvent(value: unknown, line: number): SessionEvent {
  if (!isRecord(value)) throw invalidEvent(line, "expected object")

  const { seq, sessionId, at, type, promptId } = value
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) {
    throw invalidEvent(line, "seq must be a positive integer")
  }
  if (typeof sessionId !== "string" || !sessionId)
    throw invalidEvent(line, "sessionId must be a string")
  if (typeof at !== "string" || !at) throw invalidEvent(line, "at must be a string")
  const base = { seq, sessionId, at }

  if (type === "session_started") {
    if (value.version !== 1) throw invalidEvent(line, "session_started version must be 1")
    if (value.cwd !== undefined && typeof value.cwd !== "string")
      throw invalidEvent(line, "cwd must be a string")
    return { ...base, type, version: 1, ...(value.cwd === undefined ? {} : { cwd: value.cwd }) }
  }
  if (
    type === "prompt_admitted" ||
    type === "prompt_steered" ||
    type === "turn_started" ||
    type === "turn_completed" ||
    type === "turn_interrupted"
  ) {
    if (typeof promptId !== "string" || !promptId)
      throw invalidEvent(line, "promptId must be a string")
    if (type === "turn_started") return { ...base, type, promptId }
    if (type === "prompt_admitted" || type === "prompt_steered") {
      const { message } = value
      if (!isChatMessage(message) || message.role !== "user") {
        throw invalidEvent(line, "message must be a user chat message")
      }
      return { ...base, type, promptId, message }
    }
    const messages = parseChatMessages(value.messages, line)
    return { ...base, type, promptId, messages, ...parseTurnDetails(value, messages, line) }
  }
  if (type === "compacted") {
    if (typeof value.summary !== "string" || !value.summary)
      throw invalidEvent(line, "summary must be a string")
    const messages = parseChatMessages(value.messages, line)
    const { throughSeq, steeringCount } = value
    if (
      promptId !== undefined &&
      (typeof promptId !== "string" ||
        !promptId ||
        throughSeq === undefined ||
        nonNegativeInteger(steeringCount) === undefined)
    ) {
      throw invalidEvent(
        line,
        "compacted promptId requires a prompt ID, throughSeq, and steeringCount",
      )
    }
    if (
      throughSeq !== undefined &&
      (typeof throughSeq !== "number" ||
        !Number.isInteger(throughSeq) ||
        throughSeq < 1 ||
        throughSeq >= seq)
    ) {
      throw invalidEvent(line, "compacted throughSeq must reference an earlier event")
    }
    let turn: SessionTurnSegment | undefined
    if (value.turn !== undefined) {
      if (!isRecord(value.turn)) throw invalidEvent(line, "compacted turn must be an object")
      const turnMessages = parseChatMessages(value.turn.messages, line)
      turn = { messages: turnMessages, ...parseTurnDetails(value.turn, turnMessages, line) }
    }
    return {
      ...base,
      type,
      summary: value.summary,
      messages,
      ...(turn ? { turn } : {}),
      ...parseTurnDetails(value, messages, line),
      ...(throughSeq === undefined ? {} : { throughSeq }),
      ...(promptId === undefined
        ? {}
        : { promptId: promptId as string, steeringCount: steeringCount as number }),
    }
  }
  if (type === "usage_recorded") {
    const { purpose, usage } = value
    if (
      purpose !== "agent" &&
      purpose !== "compaction" &&
      purpose !== "title" &&
      purpose !== "zoom"
    ) {
      throw invalidEvent(line, "usage purpose was invalid")
    }
    if (promptId !== undefined && (typeof promptId !== "string" || !promptId)) {
      throw invalidEvent(line, "usage promptId must be a non-empty string")
    }
    const { provider, model, modelName } = value
    if (provider !== undefined && !isModelProvider(provider)) {
      throw invalidEvent(line, "usage provider was invalid")
    }
    if (model !== undefined && (typeof model !== "string" || !model)) {
      throw invalidEvent(line, "usage model must be a non-empty string")
    }
    if (modelName !== undefined && (typeof modelName !== "string" || !modelName)) {
      throw invalidEvent(line, "usage modelName must be a non-empty string")
    }
    if (!isRecord(usage)) throw invalidEvent(line, "usage must be an object")
    const promptTokens = nonNegativeInteger(usage.promptTokens)
    const completionTokens = nonNegativeInteger(usage.completionTokens)
    const totalTokens = nonNegativeInteger(usage.totalTokens)
    if (promptTokens === undefined || completionTokens === undefined || totalTokens === undefined) {
      throw invalidEvent(line, "usage token counts must be non-negative integers")
    }
    if (totalTokens < promptTokens + completionTokens) {
      throw invalidEvent(line, "usage totalTokens must include prompt and completion tokens")
    }
    const cachedPromptTokens = nonNegativeInteger(usage.cachedPromptTokens)
    if (
      usage.cachedPromptTokens !== undefined &&
      (cachedPromptTokens === undefined || cachedPromptTokens > promptTokens)
    ) {
      throw invalidEvent(line, "usage cachedPromptTokens must be an integer within promptTokens")
    }
    return {
      ...base,
      type,
      purpose,
      ...(promptId === undefined ? {} : { promptId }),
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      ...(modelName === undefined ? {} : { modelName }),
      usage: {
        promptTokens,
        completionTokens,
        totalTokens,
        ...(cachedPromptTokens === undefined ? {} : { cachedPromptTokens }),
      },
    }
  }
  if (type === "title_renamed") {
    if (typeof value.title !== "string" || !value.title.trim()) {
      throw invalidEvent(line, "title must be a non-empty string")
    }
    return { ...base, type, title: value.title.trim() }
  }
  if (type === "view_arranged") {
    const { members, axis } = value
    if (
      !Array.isArray(members) ||
      members.length === 0 ||
      !members.every(
        (member) =>
          isRecord(member) &&
          typeof member.id === "string" &&
          member.id &&
          typeof member.dirName === "string" &&
          member.dirName,
      )
    )
      throw invalidEvent(line, "members must name at least one session")
    if (axis !== "row" && axis !== "column") throw invalidEvent(line, "axis must be row or column")
    return {
      ...base,
      type,
      members: members.map((member) => ({ id: member.id, dirName: member.dirName })),
      axis,
    }
  }
  if (type === "note_saved") {
    const { noteId, quote, text } = value
    const answer = answerAddress(value.answer)
    if (typeof noteId !== "string" || !noteId) throw invalidEvent(line, "noteId must be a string")
    if (!answer) throw invalidEvent(line, "answer must name a turn and an index")
    if (typeof quote !== "string" || !quote) throw invalidEvent(line, "quote must be a string")
    if (typeof text !== "string" || !text) throw invalidEvent(line, "text must be a string")
    return { ...base, type, noteId, answer, quote, text }
  }
  if (type === "note_removed") {
    if (typeof value.noteId !== "string" || !value.noteId)
      throw invalidEvent(line, "noteId must be a string")
    return { ...base, type, noteId: value.noteId }
  }
  if (type === "answer_zoomed") {
    const { level } = value
    const answer = answerAddress(value.answer)
    if (!answer) throw invalidEvent(line, "answer must name a turn and an index")
    if (level !== -2 && level !== -1 && level !== 0 && level !== 1 && level !== 2)
      throw invalidEvent(line, "level must be -2 to 2")
    if (!isRecord(value.texts)) throw invalidEvent(line, "texts must be an object")
    const texts: SavedZoom["texts"] = {}
    for (const [key, text] of Object.entries(value.texts)) {
      const step = ([-2, -1, 1, 2] as const).find((candidate) => String(candidate) === key)
      if (step === undefined || typeof text !== "string" || !text)
        throw invalidEvent(line, "texts must hold text by length")
      texts[step] = text
    }
    return { ...base, type, answer, level, texts }
  }
  if (type === "session_forked") {
    const { from, throughSeq } = value
    if (!isRecord(from) || typeof from.id !== "string" || !from.id)
      throw invalidEvent(line, "from.id must be a string")
    if (typeof from.dirName !== "string" || !from.dirName)
      throw invalidEvent(line, "from.dirName must be a string")
    if (typeof throughSeq !== "number" || !Number.isInteger(throughSeq) || throughSeq < 1)
      throw invalidEvent(line, "throughSeq must be a positive integer")
    return { ...base, type, from: { id: from.id, dirName: from.dirName }, throughSeq }
  }
  throw invalidEvent(line, "unknown event type")
}

function nonNegativeInteger(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined
}

function parseChatMessages(value: unknown, line: number): ChatMessage[] {
  if (!Array.isArray(value) || !value.every(isChatMessage))
    throw invalidEvent(line, "messages must be chat messages")
  return value
}

function parseTurnDetails(
  value: Record<string, unknown>,
  messages: ChatMessage[],
  line: number,
): SessionTurnDetails {
  const toolActivities = parseToolActivities(value.toolActivities, messages, line)
  const details: SessionTurnDetails = toolActivities ? { toolActivities } : {}
  if (value.subagents === undefined) return details
  if (!Array.isArray(value.subagents)) throw invalidEvent(line, "subagents must be an array")
  const remainingCalls = toolCallCounts(messages, "agent")
  details.subagents = value.subagents.map((run): SessionSubagentRun => {
    if (!isRecord(run)) throw invalidEvent(line, "subagents entries must be objects")
    const { toolCallId, title, status } = run
    const remaining = typeof toolCallId === "string" ? (remainingCalls.get(toolCallId) ?? 0) : 0
    if (typeof toolCallId !== "string" || remaining === 0) {
      throw invalidEvent(line, "subagent run did not match an agent tool call")
    }
    remainingCalls.set(toolCallId, remaining - 1)
    if (typeof title !== "string" || !title.trim()) {
      throw invalidEvent(line, "subagent run title must be a non-empty string")
    }
    if (status !== "complete" && status !== "failed" && status !== "interrupted") {
      throw invalidEvent(line, "subagent run status was invalid")
    }
    const durationMs = run.durationMs === undefined ? undefined : nonNegativeInteger(run.durationMs)
    if (run.durationMs !== undefined && durationMs === undefined) {
      throw invalidEvent(line, "subagent run durationMs must be a non-negative integer")
    }
    const runMessages = parseChatMessages(run.messages, line)
    const runActivities = parseToolActivities(run.toolActivities, runMessages, line)
    return {
      toolCallId,
      title,
      status,
      messages: runMessages,
      ...(runActivities ? { toolActivities: runActivities } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
    }
  })
  return details
}

function parseToolActivities(
  value: unknown,
  messages: ChatMessage[],
  line: number,
): SessionToolActivity[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw invalidEvent(line, "toolActivities must be an array")
  const remainingCalls = toolCallCounts(messages)
  return value.map((activity): SessionToolActivity => {
    if (!isRecord(activity)) throw invalidEvent(line, "toolActivities entries must be objects")
    const { toolCallId, activityKind, subject, label, diff, artifact, outcome } = activity
    // Sessions before subagents had their name saved them as coworkers.
    const action = activity.action === "wait_coworkers" ? "wait_subagents" : activity.action
    if (typeof toolCallId !== "string" || !toolCallId) {
      throw invalidEvent(line, "tool activity toolCallId must be a non-empty string")
    }
    if (!isToolActivityKind(activityKind))
      throw invalidEvent(line, "tool activity activityKind was invalid")
    if (action !== undefined && !isToolAction(action))
      throw invalidEvent(line, "tool activity action was invalid")
    if (subject !== undefined && typeof subject !== "string")
      throw invalidEvent(line, "tool activity subject must be a string")
    if (typeof label !== "string" || !label.trim()) {
      throw invalidEvent(line, "tool activity label must be a non-empty string")
    }
    if (diff !== undefined && typeof diff !== "string")
      throw invalidEvent(line, "tool activity diff must be a string")
    if (artifact !== undefined && !isFileArtifactReference(artifact)) {
      throw invalidEvent(line, "tool activity artifact was invalid")
    }
    if (outcome !== undefined && outcome !== "empty")
      throw invalidEvent(line, "tool activity outcome was invalid")
    const remaining = remainingCalls.get(toolCallId) ?? 0
    if (remaining === 0) throw invalidEvent(line, "tool activity did not match a tool call")
    remainingCalls.set(toolCallId, remaining - 1)
    return {
      toolCallId,
      activityKind,
      ...(action === undefined ? {} : { action }),
      ...(subject === undefined ? {} : { subject }),
      label,
      ...(diff === undefined ? {} : { diff }),
      ...(artifact === undefined ? {} : { artifact }),
      ...(outcome === undefined ? {} : { outcome }),
    }
  })
}

function toolCallCounts(messages: readonly ChatMessage[], name?: string) {
  const counts = new Map<string, number>()
  for (const message of messages) {
    if (message.role !== "assistant") continue
    for (const part of message.content) {
      if (part.type !== "tool_call" || (name !== undefined && part.toolCall.name !== name)) continue
      counts.set(part.toolCall.id, (counts.get(part.toolCall.id) ?? 0) + 1)
    }
  }
  return counts
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!isRecord(value)) return false
  if (value.role === "user") return isUserContent(value.content)
  if (value.role === "tool")
    return typeof value.toolCallId === "string" && typeof value.content === "string"
  return (
    value.role === "assistant" &&
    Array.isArray(value.content) &&
    value.content.every(isAssistantContentPart)
  )
}

function isUserContent(value: unknown): value is UserChatMessage["content"] {
  if (typeof value === "string") return true
  if (!Array.isArray(value) || value.length === 0 || !value.every(isUserContentPart)) return false
  const images = value.filter((part): part is ImageContentPart => part.type === "image")
  const documents = value.filter((part): part is DocumentContentPart => part.type === "document")
  return (
    images.length <= MAX_IMAGES_PER_REQUEST &&
    images.reduce((total, image) => total + image.data.length, 0) < MAX_BASE64_IMAGE_BYTES &&
    documents.length <= MAX_DOCUMENTS_PER_MESSAGE &&
    documents.reduce((total, document) => total + document.sizeBytes, 0) <=
      MAX_TOTAL_DOCUMENT_BYTES &&
    documents.reduce((total, document) => total + document.extractedText.length, 0) <=
      MAX_TOTAL_EXTRACTED_DOCUMENT_CHARS
  )
}

function isUserContentPart(value: unknown): value is UserContentPart {
  if (!isRecord(value)) return false
  if (value.type === "text") return typeof value.text === "string"
  if (value.type === "skill") {
    return (
      typeof value.name === "string" &&
      SKILL_NAME.test(value.name) &&
      typeof value.arguments === "string" &&
      typeof value.instructions === "string" &&
      value.instructions.length <= MAX_SKILL_FILE_BYTES
    )
  }
  if (value.type !== "image" && value.type !== "document") return false
  if (
    typeof value.data !== "string" ||
    typeof value.name !== "string" ||
    !value.name ||
    [...value.name].some(isControlCharacter) ||
    typeof value.sizeBytes !== "number" ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes <= 0 ||
    !isCanonicalBase64(value.data)
  ) {
    return false
  }
  const bytes = Buffer.from(value.data, "base64")
  if (bytes.byteLength !== value.sizeBytes) return false
  if (value.type === "image")
    return typeof value.mimeType === "string" && IMAGE_MIME_TYPES.includes(value.mimeType)
  if (value.kind === "pdf" && (value.mimeType !== PDF_MIME_TYPE || value.pageCount === undefined))
    return false
  if (value.kind === "docx" && value.mimeType !== DOCX_MIME_TYPE) return false
  if (
    value.kind === "text" &&
    (value.mimeType === PDF_MIME_TYPE || value.mimeType === DOCX_MIME_TYPE)
  )
    return false
  return (
    (value.kind === "text" || value.kind === "pdf" || value.kind === "docx") &&
    typeof value.extractedText === "string" &&
    value.extractedText.length > 0 &&
    value.extractedText.length <= MAX_EXTRACTED_DOCUMENT_CHARS &&
    isSupportedDocumentMimeType(value.mimeType) &&
    value.sizeBytes <= MAX_RAW_DOCUMENT_BYTES &&
    typeof value.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(value.sha256) &&
    typeof value.truncated === "boolean" &&
    (value.pageCount === undefined ||
      (typeof value.pageCount === "number" &&
        Number.isSafeInteger(value.pageCount) &&
        value.pageCount > 0)) &&
    createHash("sha256").update(bytes).digest("hex") === value.sha256
  )
}

function isControlCharacter(character: string) {
  const codePoint = character.codePointAt(0) ?? 0
  return codePoint <= 0x1f || codePoint === 0x7f
}

function isCanonicalBase64(value: string) {
  if (!value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false
  return Buffer.from(value, "base64").toString("base64") === value
}

function isAssistantContentPart(value: unknown) {
  if (!isRecord(value)) return false
  if (value.type === "text") return typeof value.text === "string"
  if (value.type === "reasoning_details")
    return Array.isArray(value.details) && value.details.every(isRecord)
  if (value.type === "tool_call") {
    const call = value.toolCall
    return (
      isRecord(call) &&
      typeof call.id === "string" &&
      typeof call.name === "string" &&
      typeof call.arguments === "string"
    )
  }
  const timestamp = (field: unknown) =>
    field === undefined ||
    (typeof field === "string" && field.length > 0 && Number.isFinite(Date.parse(field)))
  return (
    value.type === "reasoning" &&
    typeof value.text === "string" &&
    (value.field === "reasoning_content" ||
      value.field === "reasoning" ||
      value.field === "reasoning_text") &&
    (value.id === undefined || (typeof value.id === "string" && value.id.length > 0)) &&
    timestamp(value.startedAt) &&
    timestamp(value.endedAt)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * `value` as an answer's address, copied so nothing else it carries is kept, or undefined when
 * it is not one: a positive turn seq and an index from 0. Saved events and the desktop's calls
 * are checked alike.
 */
export function answerAddress(value: unknown): AnswerAddress | undefined {
  if (!isRecord(value)) return undefined
  const { turnSeq, index } = value
  if (typeof turnSeq !== "number" || !Number.isInteger(turnSeq) || turnSeq < 1) return undefined
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return undefined
  return { turnSeq, index }
}

/** The session's margin notes and answer lengths as they stand after every change to them. */
export function sessionAnnotations(events: readonly SessionEvent[]) {
  const notes = new Map<string, SavedNote>()
  const zooms = new Map<string, SavedZoom>()
  for (const event of events) {
    if (event.type === "note_saved") {
      const { noteId: id, answer, quote, text } = event
      notes.set(id, { id, answer, quote, text })
    } else if (event.type === "note_removed") notes.delete(event.noteId)
    else if (event.type === "answer_zoomed") {
      const { answer, level, texts } = event
      const key = `${answer.turnSeq}:${answer.index}`
      zooms.set(key, { answer, level, texts: { ...zooms.get(key)?.texts, ...texts } })
    }
  }
  return { notes: [...notes.values()], zooms: [...zooms.values()] }
}

function invalidEvent(line: number, reason: string) {
  return new Error(`Invalid session event at line ${line}: ${reason}`)
}
