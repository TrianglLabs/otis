// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import type { ReactNode, UIEvent } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TranscriptEntry } from "../../../src/app/transcript.js"
import type { DesktopApi } from "../../../src/desktop/contracts.js"
import { TranscriptList } from "../../../src/desktop/renderer/features/conversation/TranscriptList.js"
import { DesktopProvider } from "../../../src/desktop/renderer/runtime.js"
import type { DesktopViewStore } from "../../../src/desktop/renderer/state.js"

// Stand-in for Virtuoso with the pieces these tests exercise: the scroller ref the scroll hook
// binds to, the class it toggles, and the flattened rows in order.
const scrollToIndex = vi.hoisted(() => vi.fn())
vi.mock("react-virtuoso", async () => {
  const { forwardRef, useImperativeHandle } = await import("react")
  return {
    Virtuoso: forwardRef(function Virtuoso(
      {
        scrollerRef,
        className,
        data = [],
        itemContent,
        onScrollCapture,
      }: {
        scrollerRef?: (element: HTMLElement | Window | null) => void
        className?: string
        data?: { id?: number; kind?: string }[]
        itemContent?: (index: number, item: unknown) => ReactNode
        onScrollCapture?: (event: UIEvent<HTMLElement>) => void
      },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ scrollToIndex }))
      return (
        <div className={className} ref={scrollerRef} onScrollCapture={onScrollCapture}>
          {data.map((item, index) => (
            <div key={`${item.kind ?? "item"}-${item.id ?? index}`}>
              {itemContent?.(index, item)}
            </div>
          ))}
        </div>
      )
    }),
  }
})

let nextId = 1
const entry = (
  partial: Partial<TranscriptEntry> & Pick<TranscriptEntry, "kind">,
): TranscriptEntry => ({
  id: nextId++,
  speaker: "Tool",
  text: `entry ${nextId}`,
  ...partial,
})
const tool = (partial: Partial<TranscriptEntry> = {}) => entry({ kind: "tool", ...partial })
const message = (partial: Partial<TranscriptEntry> = {}) =>
  entry({ kind: "message", speaker: "Otis", ...partial })
const reasoning = (partial: Partial<TranscriptEntry> = {}) =>
  entry({ kind: "reasoning", speaker: "Otis", ...partial })

// Rows never reach the API in these tests; the store is only read through the list's own props.
const runtime = { api: {} as DesktopApi, store: {} as DesktopViewStore }

function renderList(
  entries: TranscriptEntry[],
  thinkingVisible = false,
  busy = false,
  rail = false,
) {
  const view = render(
    <DesktopProvider value={runtime}>
      <TranscriptList entries={entries} thinkingVisible={thinkingVisible} busy={busy} rail={rail} />
    </DesktopProvider>,
  )
  return {
    ...view,
    rerender: (next: TranscriptEntry[], nextBusy = busy) =>
      view.rerender(
        <DesktopProvider value={runtime}>
          <TranscriptList entries={next} thinkingVisible={thinkingVisible} busy={nextBusy} />
        </DesktopProvider>,
      ),
  }
}

/** The transcript's rows in order: `run:<first id>` for a condensed run, `<id>` for an entry. */
function rows(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(".transcriptEntry"), (row) =>
    row.dataset.runId ? `run:${row.dataset.runId}` : row.dataset.entryId,
  )
}

afterEach(cleanup)

/** Selects `from` to `to` of the first text node in `root` containing `text`, as a drag would. */
function select(root: Element, text: string, from: number, to: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode() as Text | null
  while (node && !node.data.includes(text)) node = walker.nextNode() as Text | null
  if (!node) throw new Error(`no text "${text}"`)
  const at = node.data.indexOf(text)
  const range = document.createRange()
  range.setStart(node, at + from)
  range.setEnd(node, at + to)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** A list whose answers take notes and lengths, the app's calls recorded. */
function renderAnnotated(entries: TranscriptEntry[], runtimeId: number | null = 7) {
  const calls = {
    addNote: vi.fn(async () => {}),
    writeNote: vi.fn(async () => {}),
    removeNote: vi.fn(async () => {}),
    setAnswerLength: vi.fn(async () => {}),
  }
  const api = calls as unknown as DesktopApi
  const list = (next: TranscriptEntry[]) => (
    <DesktopProvider value={{ api, store: runtime.store }}>
      <TranscriptList
        entries={next}
        thinkingVisible={false}
        runtime={runtimeId === null ? undefined : runtimeId}
      />
    </DesktopProvider>
  )
  const view = render(list(entries))
  return { ...view, ...calls, show: (next: TranscriptEntry[]) => view.rerender(list(next)) }
}

/**
 * Turns the wheel over `target` with ⌘ held: negative for longer, positive for shorter. The test
 * DOM's wheel events carry no modifier keys, so the event gets its own.
 */
function zoomWheel(target: Element, deltaY: number) {
  const event = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true })
  Object.defineProperty(event, "metaKey", { value: true })
  act(() => {
    target.dispatchEvent(event)
  })
}

const ADDRESS = { turnSeq: 4, index: 0 }
const settled = (partial: Partial<TranscriptEntry> = {}) =>
  message({ text: "Canvas opens on the latest version.", answer: ADDRESS, ...partial })

describe("margin notes", () => {
  it("offers a note on a phrase selected in a settled answer, snapped to whole words", () => {
    const question = message({ speaker: "You", text: "Which version opens?" })
    const unsettled = message({ text: "Still being worked out." })
    const view = renderAnnotated([question, settled(), unsettled])
    const viewport = view.container.querySelector(".transcriptViewport") as HTMLElement
    const add = () => view.queryByRole("button", { name: "Explain" })
    // Neither the user's own words nor an answer whose turn has not ended take a note.
    select(view.container.querySelector(".userMessage") as Element, "Which version", 0, 5)
    fireEvent.mouseUp(viewport)
    expect(add()).toBeNull()
    select(view.container.querySelectorAll(".assistantMessage")[1], "being worked", 0, 5)
    fireEvent.mouseUp(viewport)
    expect(add()).toBeNull()
    // "atest versi" in the settled answer takes the whole words; the app writes and keeps it.
    select(view.container.querySelector(".assistantMessage") as Element, "latest version", 1, 12)
    fireEvent.mouseUp(viewport)
    fireEvent.click(add() as HTMLElement)
    expect(view.addNote).toHaveBeenCalledExactlyOnceWith(7, ADDRESS, "latest version")
    expect(add()).toBeNull()
  })

  it("shows an answer's notes as the app reports them, and retries and removes them through it", () => {
    const note = { id: "note_a", answer: ADDRESS, quote: "latest" }
    const view = renderAnnotated([settled({ notes: [note] })])
    const card = () => within(view.container.querySelector(".marginNote") as HTMLElement)
    expect(card().getByText("Writing a note…")).toBeTruthy()
    expect(card().queryByRole("button", { name: "Try again" })).toBeNull()
    // Written: the text as Markdown, with nothing to step through.
    view.show([settled({ notes: [{ ...note, text: "The **newest** copy." }] })])
    expect(card().getByText("newest").tagName).toBe("STRONG")
    expect(card().queryByRole("button", { name: "Rewrite longer" })).toBeNull()
    // A failed write says why and can be tried again.
    view.show([settled({ notes: [{ ...note, error: "No model." }] })])
    expect(view.container.querySelector(".marginNote-error")?.textContent).toContain("No model.")
    fireEvent.click(card().getByRole("button", { name: "Try again" }))
    expect(view.writeNote).toHaveBeenLastCalledWith(7, "note_a")
    fireEvent.click(card().getByRole("button", { name: "Remove note" }))
    expect(view.removeNote).toHaveBeenCalledWith(7, "note_a")
  })

  it("marks the note the pointer is on, and lets it go when the pointer leaves", () => {
    const notes = [
      { id: "note_a", answer: ADDRESS, quote: "latest", text: "About latest." },
      { id: "note_b", answer: ADDRESS, quote: "version", text: "About version." },
    ]
    const view = renderAnnotated([settled({ notes })])
    const card = (id: string) =>
      view.container.querySelector(`.marginNote[data-note-id="${id}"]`) as HTMLElement
    const activeIds = () =>
      [...view.container.querySelectorAll(".marginNote-active")].map(
        (element) => (element as HTMLElement).dataset.noteId,
      )
    fireEvent.pointerMove(within(card("note_b")).getByText("About version."))
    expect(activeIds()).toEqual(["note_b"])
    fireEvent.pointerMove(card("note_a"))
    expect(activeIds()).toEqual(["note_a"])
    fireEvent.pointerLeave(view.container.querySelector(".transcriptViewport") as HTMLElement)
    expect(activeIds()).toEqual([])
  })

  it("offers nothing without a session", () => {
    const view = renderAnnotated([settled()], null)
    select(view.container.querySelector(".assistantMessage") as Element, "latest", 0, 6)
    fireEvent.mouseUp(view.container.querySelector(".transcriptViewport") as HTMLElement)
    expect(view.queryByRole("button", { name: "Explain" })).toBeNull()
    expect(view.queryByRole("group", { name: "Answer length" })).toBeNull()
  })
})

describe("answer length", () => {
  it("asks for a length from the margin, shows the version the app reports, and goes back", () => {
    const view = renderAnnotated([settled()])
    const answer = () => view.container.querySelector(".assistantMessage") as HTMLElement
    const length = () => within(view.getByRole("group", { name: "Answer length" }))
    expect(view.queryByRole("button", { name: "Show original" })).toBeNull()
    fireEvent.click(length().getByRole("button", { name: "Rewrite shorter" }))
    expect(view.setAnswerLength).toHaveBeenLastCalledWith(7, ADDRESS, -1)
    // While it is written the answer blurs under a caption saying so, with no way back to an
    // original that is still showing.
    view.show([settled({ zoom: { level: 0, texts: {}, writing: -1 } })])
    expect(view.container.querySelector(".transcriptEntry-zooming")).toBeTruthy()
    expect(view.getByRole("status").textContent).toBe("Rewriting…")
    expect(view.queryByText("Short version")).toBeNull()
    expect(view.queryByRole("button", { name: "Show original" })).toBeNull()
    // Written: the version shows in place of the answer, which keeps its own words in the app.
    view.show([settled({ zoom: { level: -1, texts: { [-1]: "Short." } } })])
    expect(answer().textContent).toBe("Short.")
    expect(view.container.querySelector(".transcriptEntry-zooming")).toBeNull()
    fireEvent.click(length().getByRole("button", { name: "Rewrite shorter" }))
    expect(view.setAnswerLength).toHaveBeenLastCalledWith(7, ADDRESS, -2)
    fireEvent.click(view.getByRole("button", { name: "Show original" }))
    expect(view.setAnswerLength).toHaveBeenLastCalledWith(7, ADDRESS, 0)
    view.show([settled({ zoom: { level: -2, texts: { [-2]: "Opens latest." } } })])
    expect(
      (length().getByRole("button", { name: "Rewrite shorter" }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // A failed length says why.
    view.show([settled({ zoom: { level: 0, texts: {}, error: "Busy." } })])
    expect(view.getByText("Busy.")).toBeTruthy()
  })

  it("offers no length to an answer still streaming or whose turn has not ended", () => {
    const view = renderAnnotated([
      message({ text: "Still writing", streaming: true }),
      message({ text: "Not ended." }),
    ])
    expect(view.queryByRole("group", { name: "Answer length" })).toBeNull()
  })

  it("previews a length a stretch of ⌘-scrolling at a time and asks once the wheel rests", async () => {
    vi.useFakeTimers()
    try {
      const view = renderAnnotated([settled()])
      const answer = () => view.container.querySelector(".assistantMessage") as HTMLElement
      // Without ⌘ the wheel scrolls; a short turn with it takes no step.
      fireEvent.wheel(answer(), { deltaY: -500 })
      zoomWheel(answer(), -20)
      expect(view.queryByText("Longer version")).toBeNull()
      // Two steps longer: previewed and blurred, but only the step it rests on is asked for.
      zoomWheel(answer(), -60)
      zoomWheel(answer(), -60)
      expect(view.getByText("Thorough version")).toBeTruthy()
      expect(view.container.querySelector(".transcriptEntry-zooming")).toBeTruthy()
      expect(view.setAnswerLength).not.toHaveBeenCalled()
      await act(async () => vi.advanceTimersByTime(400))
      expect(view.setAnswerLength).toHaveBeenCalledExactlyOnceWith(7, ADDRESS, 2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("TranscriptList", () => {
  it("keeps the scrollbar thumb steadily visible while a turn is busy, not only while scrolling", () => {
    const only = message({ speaker: "You", text: "hello" })
    const view = renderList([only], false, true)
    const scroller = view.container.querySelector(".transcriptScroll") as HTMLElement
    expect(scroller.classList.contains("scrolling")).toBe(true)

    // Idle again: the thumb falls back to the hover/scroll reveal.
    view.rerender([only], false)
    expect(scroller.classList.contains("scrolling")).toBe(false)
  })
})

describe("memory rows", () => {
  it("shows a recall that found something and drops one that found nothing", () => {
    const found = tool({
      text: "Recalling: limiter",
      activityKind: "memory",
      activityAction: "recall",
      activitySubject: "limiter",
    })
    const empty = tool({
      text: "Recalling: deploy runbook",
      activityKind: "memory",
      activityAction: "recall",
      activitySubject: "deploy runbook",
      outcome: "empty",
    })
    const { container } = renderList([message({ text: "Checking." }), found, empty])
    expect(container.textContent).toContain("limiter")
    expect(container.textContent).not.toContain("deploy runbook")
  })
})

describe("turn rail", () => {
  const you = (text: string, extra: Partial<TranscriptEntry> = {}) =>
    message({ speaker: "You", text, ...extra })
  const threeTurns = () => [
    you("Fix the flaky lock test\n📎 ci-run.png", { messageText: "Fix the flaky lock test" }),
    message({ text: "Looking." }),
    tool(),
    you("", { messageText: "", images: ["screen.png"] }),
    message({ text: "Done." }),
    you("Now the docs"),
  ]
  // The list fits the window until the scroller says otherwise.
  const scrollTo = (scroller: HTMLElement, top: number) => {
    Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true })
    Object.defineProperty(scroller, "scrollHeight", { value: 2000, configurable: true })
    scroller.scrollTop = top
    fireEvent.scroll(scroller)
  }
  it("marks each user turn once the session scrolls, names it, and lights the clicked one", () => {
    scrollToIndex.mockClear()
    const { container } = renderList(threeTurns(), false, false, true)
    expect(container.querySelector(".turnRail")).toBeNull()
    const scroller = container.querySelector(".transcriptScroll") as HTMLElement
    scrollTo(scroller, 400)
    const ticks = container.querySelectorAll<HTMLButtonElement>(".turnRail-tick")
    expect([...ticks].map((tick) => tick.getAttribute("aria-label"))).toEqual([
      "Fix the flaky lock test",
      "screen.png",
      "Now the docs",
    ])
    // The turn's row is mounted 300px below the top edge: the view moves there by measurement,
    // clear of the top haze, and following pauses.
    const target = container.querySelector('.transcriptEntry[data-index="3"]') as HTMLElement
    target.getBoundingClientRect = () => ({ top: 300, bottom: 360 }) as DOMRect
    fireEvent.click(ticks[1] as HTMLButtonElement)
    expect(scroller.scrollTop).toBe(400 + 300 - 28)
    expect(scrollToIndex).not.toHaveBeenCalled()
    expect(scroller.classList.contains("transcriptScroll-below")).toBe(true)
    expect(container.querySelector(".jumpToLatest")).not.toBeNull()
    expect(ticks[1]?.getAttribute("aria-current")).toBe("step")
    // The clicked turn stays lit through the scroll it caused, whatever lands at the top.
    scrollTo(scroller, 1400)
    expect(ticks[1]?.getAttribute("aria-current")).toBe("step")
    // The reader's own wheel hands the light back to the view, here resting at the tail.
    fireEvent.wheel(scroller, { deltaY: 40 })
    scrollTo(scroller, 1400)
    expect(ticks[2]?.getAttribute("aria-current")).toBe("step")
  })
  it("lights the turn whose content crosses the top edge, and the first before any turn", () => {
    const { container } = renderList(threeTurns(), false, false, true)
    const scroller = container.querySelector(".transcriptScroll") as HTMLElement
    // Rows 0..2 sit above the top edge, row 3 (the second turn's start) crosses it.
    const rows = container.querySelectorAll<HTMLElement>(".transcriptEntry")
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => ({ bottom: index < 3 ? -10 : 40 + index }) as DOMRect
    })
    scrollTo(scroller, 400)
    const ticks = container.querySelectorAll<HTMLButtonElement>(".turnRail-tick")
    expect(ticks[1]?.getAttribute("aria-current")).toBe("step")
    // Only an assistant row before the first turn is across the edge: the first turn stands.
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => ({ bottom: index === 1 ? 40 : -10 }) as DOMRect
    })
    scrollTo(scroller, 300)
    expect(ticks[0]?.getAttribute("aria-current")).toBe("step")
    // A wheel on a tick itself does not hand the light back to the view.
    fireEvent.click(ticks[2] as HTMLButtonElement)
    fireEvent.wheel(ticks[2] as HTMLButtonElement, { deltaY: 40 })
    scrollTo(scroller, 300)
    expect(ticks[2]?.getAttribute("aria-current")).toBe("step")
  })
  it("keeps following when the clicked turn is already within one window of the tail", () => {
    const { container } = renderList(threeTurns(), false, false, true)
    const scroller = container.querySelector(".transcriptScroll") as HTMLElement
    scrollTo(scroller, 1400)
    const ticks = container.querySelectorAll<HTMLButtonElement>(".turnRail-tick")
    // The row sits 100px below the top edge but the scroller is already at its end, so the move
    // clamps: the view is still at the tail after the click, and keeps following.
    const target = container.querySelector('.transcriptEntry[data-index="5"]') as HTMLElement
    target.getBoundingClientRect = () => ({ top: 100, bottom: 160 }) as DOMRect
    fireEvent.click(ticks[2] as HTMLButtonElement)
    expect(ticks[2]?.getAttribute("aria-current")).toBe("step")
    expect(scroller.classList.contains("transcriptScroll-below")).toBe(false)
    expect(container.querySelector(".jumpToLatest")).toBeNull()
  })
  it("asks the list for a turn whose row is not mounted", () => {
    scrollToIndex.mockClear()
    const { container } = renderList(threeTurns(), false, false, true)
    const scroller = container.querySelector(".transcriptScroll") as HTMLElement
    scrollTo(scroller, 400)
    container.querySelector('.transcriptEntry[data-index="3"]')?.remove()
    fireEvent.click(container.querySelectorAll(".turnRail-tick")[1] as HTMLButtonElement)
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 3, align: "start", offset: -28 })
  })
  it("has no rail for two turns, for a session that fits its window, or in a split", () => {
    const short = renderList([you("One"), message({ text: "A" }), you("Two")], false, false, true)
    scrollTo(short.container.querySelector(".transcriptScroll") as HTMLElement, 400)
    expect(short.container.querySelector(".turnRail")).toBeNull()
    cleanup()
    const fits = renderList(threeTurns(), false, false, true)
    expect(fits.container.querySelector(".turnRail")).toBeNull()
    // Scrolling content brings the rail; content that fits again, with the view at both edges at
    // once, takes it away.
    const scroller = fits.container.querySelector(".transcriptScroll") as HTMLElement
    scrollTo(scroller, 400)
    expect(fits.container.querySelector(".turnRail")).not.toBeNull()
    Object.defineProperty(scroller, "scrollHeight", { value: 600, configurable: true })
    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    expect(fits.container.querySelector(".turnRail")).toBeNull()
    cleanup()
    const split = renderList(threeTurns())
    scrollTo(split.container.querySelector(".transcriptScroll") as HTMLElement, 400)
    expect(split.container.querySelector(".turnRail")).toBeNull()
  })
})

describe("visible entries", () => {
  it.each([
    true,
    false,
  ])("omits empty assistant rows with thinking visible=%s", (thinkingVisible) => {
    const streaming = message({ text: "", streaming: true })
    const blank = message({ text: " \n\t" })
    const answer = message({ text: "Here is the answer." })
    const view = renderList([streaming, blank, answer], thinkingVisible)
    expect(rows(view.container)).toEqual([String(answer.id)])
    // The same streaming entry becomes visible as soon as it receives content.
    view.rerender([{ ...streaming, text: "Here is the answer." }])
    expect(rows(view.container)).toEqual([String(streaming.id)])
  })

  it("preserves artifact-only messages and empty live thinking", () => {
    const withArtifact = message({
      text: "",
      artifacts: [{ source: "workspace", path: "resume.docx", kind: "docx" }],
    })
    const liveThinking = reasoning({ text: "", streaming: true })
    const view = renderList([withArtifact, liveThinking], false)
    expect(rows(view.container)).toEqual([String(withArtifact.id), String(liveThinking.id)])
  })

  it("drops finished reasoning when thinking traces are hidden, keeping order and live traces", () => {
    const [a, live, b, done] = [
      message({ text: "a" }),
      reasoning({ streaming: true }),
      message({ text: "b" }),
      reasoning({ streaming: false }),
    ]
    expect(rows(renderList([a, live, b, done], false).container)).toEqual(
      [a, live, b].map((item) => String(item.id)),
    )
  })

  it("keeps every reasoning entry when thinking traces are shown", () => {
    const entries = [message({ text: "a" }), reasoning(), message({ text: "b" }), reasoning()]
    expect(rows(renderList(entries, true).container)).toEqual(entries.map((e) => String(e.id)))
  })
})

describe("tool runs", () => {
  it("collapses consecutive tool entries into one run keyed by the first entry", () => {
    const [a, b, c] = [tool(), tool(), tool()]
    expect(rows(renderList([a, b, c]).container)).toEqual([`run:${a.id}`])
  })

  it("folds the thinking between tool calls into their run, a live thought joining once it ends", () => {
    const edit = tool({ diff: "@@ -1 +1 @@\n-old\n+new" })
    const steps = [reasoning(), edit, reasoning(), tool(), reasoning(), tool()]
    const view = renderList(steps, true)
    // Keyed by its first tool call, the run keeps its id whether or not thinking shows.
    expect(rows(view.container)).toEqual([`run:${edit.id}`])
    fireEvent.click(view.container.querySelector(".toolRun-header") as HTMLElement)
    expect(rows(view.container)).toEqual([`run:${edit.id}`, ...steps.map((s) => String(s.id))])
    // The run shares the edit's id, but opening it leaves the edit's patch and the thoughts folded.
    for (const step of [steps[0], edit]) {
      const toggle = view.container.querySelector(`[data-entry-id="${step.id}"] [aria-expanded]`)
      expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    }
    fireEvent.click(view.container.querySelector(".toolRun-header") as HTMLElement)
    expect(rows(renderList(steps).container)).toEqual([`run:${edit.id}`])

    const live = reasoning({ streaming: true })
    view.rerender([...steps, live])
    expect(rows(view.container)).toEqual([`run:${edit.id}`, String(live.id)])
    view.rerender([...steps, { ...live, streaming: false }])
    expect(rows(view.container)).toEqual([`run:${edit.id}`])
  })

  it("leaves thinking with no tool call beside it as it is", () => {
    const [first, second] = [reasoning(), reasoning()]
    expect(rows(renderList([first, second], true).container)).toEqual(
      [first, second].map((item) => String(item.id)),
    )
  })

  it("keeps a single tool entry standalone", () => {
    const only = tool()
    expect(rows(renderList([only]).container)).toEqual([String(only.id)])
  })

  it("folds edits into the run, so a session of many changes stays one line per stretch", () => {
    const [a, b] = [tool(), tool()]
    const edit = tool({ diff: "@@ -1 +1 @@\n-old\n+new" })
    const [c, d] = [tool(), tool()]
    const view = renderList([a, b, edit, c, d])
    expect(rows(view.container)).toEqual([`run:${a.id}`])
    // Opening the run lists every action, the edit among them with its patch a click away.
    fireEvent.click(view.container.querySelector(".toolRun-header") as HTMLElement)
    expect(rows(view.container)).toEqual([
      `run:${a.id}`,
      ...[a, b, edit, c, d].map((item) => String(item.id)),
    ])
  })

  it("keeps document artifacts standalone instead of hiding them in an activity run", () => {
    const [before, after] = [tool(), tool()]
    const artifact = tool({ artifact: { source: "workspace", path: "brief.pdf", kind: "pdf" } })
    expect(rows(renderList([before, artifact, after]).container)).toEqual(
      [before, artifact, after].map((item) => String(item.id)),
    )
  })

  it("folds pending and superseded artifact revisions into activity until the final card is ready", () => {
    const artifact = { source: "workspace" as const, path: "brief.pdf", kind: "pdf" as const }
    const pending = tool({ artifact, artifactDisplay: "pending" })
    const superseded = tool({ artifact, artifactDisplay: "superseded" })
    const ready = tool({ artifact, artifactDisplay: "ready" })
    expect(rows(renderList([pending, superseded]).container)).toEqual([`run:${pending.id}`])
    expect(rows(renderList([pending, ready]).container)).toEqual([
      String(pending.id),
      String(ready.id),
    ])
  })

  it("messages break runs", () => {
    const [a, b] = [tool(), tool()]
    const text = message({ text: "between" })
    expect(rows(renderList([a, text, b]).container)).toEqual(
      [a, text, b].map((item) => String(item.id)),
    )
  })

  it("keeps run identity stable as new activity appends", () => {
    const [a, b] = [tool(), tool()]
    const view = renderList([a, b])
    expect(rows(view.container)).toEqual([`run:${a.id}`])
    view.rerender([a, b, tool()])
    expect(rows(view.container)).toEqual([`run:${a.id}`])
  })

  it("expands a run into ordinary rows after its header, marked as in-run, and collapses it again", () => {
    const [a, b] = [tool(), tool()]
    const view = renderList([a, b])
    const header = () => view.container.querySelector(".toolRun-header") as HTMLButtonElement
    expect(header().getAttribute("aria-expanded")).toBe("false")
    expect(view.container.querySelector(".jumpToLatest")).toBeNull()
    fireEvent.click(header())
    expect(header().getAttribute("aria-expanded")).toBe("true")
    expect(rows(view.container)).toEqual([`run:${a.id}`, String(a.id), String(b.id)])
    // Opening a run stops the tail from pulling the view down; Latest offers the way back.
    expect(view.container.querySelector(".jumpToLatest")).not.toBeNull()
    const inRun = view.container.querySelectorAll(".transcriptEntry-inRun")
    expect(Array.from(inRun, (row) => (row as HTMLElement).dataset.entryId)).toEqual(
      [a, b].map((item) => String(item.id)),
    )
    fireEvent.click(header())
    expect(rows(view.container)).toEqual([`run:${a.id}`])
  })

  it("flattens only the expanded run when several exist", () => {
    const [a, b, c, d] = [tool(), tool(), tool(), tool()]
    const divider = message({ text: "divider" })
    const view = renderList([a, b, divider, c, d])
    const headers = view.container.querySelectorAll(".toolRun-header")
    expect(headers).toHaveLength(2)
    fireEvent.click(headers[1] as HTMLButtonElement)
    expect(rows(view.container)).toEqual([
      `run:${a.id}`,
      String(divider.id),
      `run:${c.id}`,
      String(c.id),
      String(d.id),
    ])
    expect(view.container.querySelectorAll(".transcriptEntry-inRun")).toHaveLength(2)
  })

  it("counts occurrences in the text rows show, scrolls to the current one, and marks its row", () => {
    const onFindCount = vi.fn()
    const entries = [
      message({ speaker: "You", text: "Does the Lock lock?" }),
      tool({ text: "Reading files: lock.ts", activityKind: "file_read" }),
      tool({ text: "Searching files: drain", activityKind: "file_search" }),
      reasoning({ text: "The lock is per workspace.", streaming: false }),
      message({ text: "The lock drains on switch." }),
    ]
    const list = (find: { query: string; index: number } | undefined) => (
      <DesktopProvider value={runtime}>
        <TranscriptList
          entries={entries}
          thinkingVisible={false}
          find={find}
          onFindCount={onFindCount}
        />
      </DesktopProvider>
    )
    scrollToIndex.mockClear()
    const view = render(list(undefined))
    expect(view.container.querySelector(".jumpToLatest")).toBeNull()
    view.rerender(list({ query: "lock", index: 0 }))
    // Case-insensitive, two in the first row; the folded run and thought hide their text.
    expect(onFindCount).toHaveBeenLastCalledWith(3)
    const found = () => view.container.querySelector<HTMLElement>('[aria-current="true"]')
    expect(found()?.dataset.entryId).toBe(String(entries[0].id))
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, align: "center" })
    // Following the tail stops once a match is in view.
    expect(view.container.querySelector(".jumpToLatest")).toBeTruthy()
    view.rerender(list({ query: "lock", index: 1 }))
    expect(found()?.dataset.entryId).toBe(String(entries[0].id))
    expect(scrollToIndex).toHaveBeenCalledTimes(1)
    view.rerender(list({ query: "lock", index: 2 }))
    expect(found()?.dataset.entryId).toBe(String(entries[4].id))
    // The hidden thought is not a row: the last message is the third row.
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 2, align: "center" })
    // Opening the run puts its entries on screen and into the search.
    fireEvent.click(
      view.container.querySelector(`[data-run-id="${entries[1].id}"] button`) as HTMLElement,
    )
    expect(onFindCount).toHaveBeenLastCalledWith(4)
    view.rerender(list({ query: "lock", index: 2 }))
    expect(found()?.dataset.entryId).toBe(String(entries[1].id))
    view.rerender(list(undefined))
    expect(onFindCount).toHaveBeenLastCalledWith(0)
    expect(found()).toBeNull()
  })
})

describe("branching", () => {
  it("offers a branch on finished turns only, naming the turn", async () => {
    const onBranch = vi.fn()
    const entries = [
      message({ speaker: "You", text: "done turn", turnSeq: 4 }),
      message({ text: "reply" }),
      message({ speaker: "You", text: "live turn" }),
      message({ speaker: "You", text: "queued", delivery: "queued", turnSeq: 9 }),
    ]
    const { getAllByRole } = render(
      <DesktopProvider value={runtime}>
        <TranscriptList
          entries={entries}
          thinkingVisible={false}
          busy={false}
          onBranch={onBranch}
        />
      </DesktopProvider>,
    )
    // Only the finished, delivered turn can be branched from.
    const buttons = getAllByRole("button", { name: "New session from here" })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(onBranch).toHaveBeenCalledWith(4)
  })
})
