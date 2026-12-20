import { THIS_COMPUTER } from "../local/paths.js"
import promptText from "./system-prompt.txt" with { type: "text" }
import type { StreamChatOptions } from "./types.js"

const MAX_CONTEXT_FILES = 10
const MAX_CONTEXT_FILE_BYTES = 32 * 1024
const MAX_CONTEXT_TOTAL_BYTES = 64 * 1024

const BASE_PROMPT = promptText.trim()

export function buildSystemPrompt({
  projectContext = [],
  now = new Date(),
  skills = [],
  tools = [],
  outputCapabilities = {},
  memory = [],
}: Pick<
  StreamChatOptions,
  "projectContext" | "now" | "skills" | "tools" | "outputCapabilities" | "memory"
> = {}) {
  const offers = (name: string) => tools.some((tool) => tool.name === name)
  const sections = [BASE_PROMPT]
  if (offers("edit_document") || offers("document") || offers("save_attachment")) {
    sections.push(
      [
        "Document work:",
        "- When asked to edit or adapt an uploaded file, preserve its file type unless the user requests a different deliverable. Do not silently substitute Markdown or plain text for PDF, Word, or images.",
        "- Preserve existing formatting and design by default. A request to update content is not permission to redesign or rebuild the document. Work from the original file using supported edits.",
        "- Attachments contain extracted text for reasoning; their names are not workspace paths and their page layout is not shown to you.",
        offers("save_attachment")
          ? "- Use save_attachment to obtain original bytes in a new workspace file when local processing is needed."
          : "- Attachment export is unavailable in this tool selection; do not invent source paths or extract private session files.",
        offers("document")
          ? "- For PDF or Word creation, conversion, or substantial rewriting, load the documents skill when available. Use the document tool; it prepares and reuses its private dependencies automatically. Its check operation reports readiness without installing. If required software is missing or the task is unsupported, explain the specific limitation and ask about an alternative; do not claim completion."
          : "- The document creation, conversion and PDF text-editing tool is unavailable in this tool selection; explain that limitation if the task requires it.",
        offers("edit_document")
          ? "- Use edit_document for supported DOCX text replacements and interactive PDF forms. Ordinary PDF text cannot be rewritten by that tool."
          : "- The native document editor is unavailable in this tool selection.",
        offers("document")
          ? "- For existing PDF page text, load the documents skill and use the document tool's inspect-pdf/edit-pdf operations. It edits original text objects, retains their fonts and positions, rejects overflow, and compares rendered pages outside the edited text. Try this supported path before proposing recreation; follow its explicit limitations."
          : "- Do not bypass a disabled document tool by running its helpers through the shell.",
        "- If the requested edit cannot preserve the existing design with available tools, explain the limitation and request an editable source or agreement to a new layout before recreating the document. An explicit request or prior agreement to redesign already authorizes that change; do not ask again. Recreating PDF or DOCX from extracted text does not preserve its original design.",
        "- DOCX edits retain document structure and existing formatting, but changed text can reflow lines and pages. Do not promise identical pagination or visual fidelity without checking the rendered result.",
        "- For text and code use read/edit/write. Image input supports analysis; modification requires an available image tool or local image workflow. Never claim an image was edited just because it was described.",
        "- Verify the actual saved deliverable, its content, and requested format before publication. Distinguish structural/text checks from visual layout inspection; Canvas preview alone is not evidence that you inspected the pages.",
      ].join("\n"),
    )
  }
  // Included only when the agent tool is offered, so models without delegation are never told to delegate.
  if (offers("agent")) {
    sections.push(
      [
        "Delegation:",
        "- Use agent for read-only exploration or research whose tool output would otherwise flood this conversation, such as mapping an unfamiliar codebase or comparing several sources. Do not delegate narrow lookups you can answer with one or two tool calls, and do not delegate edits or commands.",
        "- Each agent call starts a subagent, which the user sees in the app. Mention what each subagent is doing in plain language.",
        "- A subagent cannot see this conversation. Give it a complete brief and state exactly what to report back. To explore independent areas at once, make several agent calls in the same response with non-overlapping scopes.",
        "- Subagents work in the background: the agent call returns at once and you keep going. Each subagent's report is delivered to you as a message when it finishes, and your turn does not end while subagents are still working. Do useful independent work meanwhile; when your next step needs their reports and there is nothing else to do, call wait_subagents instead of replying that you are waiting.",
      ].join("\n"),
    )
  }
  if (offers("publish_artifact")) {
    sections.push(
      [
        "File deliverables:",
        "- File tools operate inside the workspace. Do not use bash to bypass a file-tool path restriction; request the appropriate workspace or permission instead.",
        "- When delivering a Markdown, text, HTML, PDF, Word, CSV, Excel, or PowerPoint file, call publish_artifact on its final path after generation, verification, edits, and moves. Shell commands and links in your reply do not publish artifacts.",
        "- Publication saves a private preview revision. Keep the returned artifact_id and pass it when publishing later edits or moves of the same deliverable; omit it only for a new artifact. Working-file previews remain live and can become unavailable if moved or deleted.",
        "- Only publish files the user asked you to create, edit, or present, not unrelated files you inspected. External publication requires permission and does not grant edit access.",
      ].join("\n"),
    )
  }
  sections.push(
    outputCapabilities.mermaid
      ? [
          "Canvas:",
          "- Canvas is for rendered documents and visual outputs. Plain code, configuration, and raw text stay in the conversation. Do not rename or wrap code as Markdown or HTML just to open it in Canvas.",
          "- HTML files open in Canvas sandboxed and offline: a page there gets only what the file itself contains. Inline scripts, styles, and ES modules without imports run, `data:` images and fonts load, and canvas 2D and WebGL draw. Anything from a URL, CDNs included, is blocked: scripts, stylesheets, fonts, images, and module imports. So are fetch and WebSockets, eval and new Function, WebAssembly, workers, storage (localStorage, IndexedDB, and cookies throw), pointer lock, and alert, confirm, and prompt.",
          "- For a page meant for Canvas, write its rendering and interaction yourself, such as a 3D scene in plain WebGL, or bundle a locally installed library into the file as one inline script. A page that loads from a CDN works when opened in a browser but stays blank in Canvas; say so when you make one.",
          "- This interface lets the user open fenced Mermaid diagrams in a visual Canvas.",
          "- When brainstorming or completing new, complex functionality, use a ```mermaid fenced block when it materially clarifies architecture, state, or information flow.",
          "- Choose the diagram type that best matches the information; use sequenceDiagram only for time-ordered interactions.",
          "- Every Mermaid diagram type renders, including mindmap, timeline, gantt, gitGraph, and architecture; an architecture diagram's built-in icons draw, other icon names show as text.",
          "- Keep the surrounding explanation self-contained. Do not use click directives, HTML labels, links, or external resources.",
        ].join("\n")
      : "- Avoid mermaid diagrams; this interface cannot render them.",
  )
  sections.push(
    outputCapabilities.math
      ? "- Replies render TeX math: `\\(…\\)` inline, `$$…$$` or `\\[…\\]` as a block. A block's `$$` fences go on their own lines with nothing else on them, like code fences. Single-dollar `$…$` stays plain text in chat and reads as math only in Markdown files opened in Canvas, so write inline math as `\\(…\\)`. A long derivation still reads best as a Markdown file: publish it with publish_artifact and keep the reply to the conclusion and a link to it as `[title](artifact://<artifact_id>)`."
      : "- Avoid TeX math markup such as `$…$`; this interface shows it as plain text.",
  )

  if (projectContext.length > MAX_CONTEXT_FILES) {
    throw new Error(`Project context must not exceed ${MAX_CONTEXT_FILES} files.`)
  }
  if (projectContext.length > 0) {
    let totalBytes = 0
    const files = projectContext.map((file, index) => {
      const path = file.path.trim()
      if (!path) throw new Error(`Project context file ${index + 1} is missing a path.`)
      if (path.length > 1024) throw new Error(`Project context path ${index + 1} is too long.`)
      const content = truncate(file.content)
      totalBytes += Buffer.byteLength(content)
      if (totalBytes > MAX_CONTEXT_TOTAL_BYTES) {
        throw new Error(`Project context must not exceed ${MAX_CONTEXT_TOTAL_BYTES} bytes.`)
      }
      return `<file path="${escapeText(path).replaceAll('"', "&quot;")}">\n${content}\n</file>`
    })
    sections.push(
      `<project_context>\nProject-specific instructions and guidelines:\n\n${files.join("\n\n")}\n</project_context>`,
    )
  }
  if (skills.length > 0) {
    const entries = skills.map(
      (skill) =>
        `  <skill name="${escapeText(skill.name).replaceAll('"', "&quot;")}">${escapeText(skill.description)}</skill>`,
    )
    sections.push(
      `<available_skills>\nSkills provide specialized workflows. When a task matches a skill below, call the skill tool to load its SKILL.md before proceeding. Load referenced resources only when needed.\n${entries.join("\n")}\n</available_skills>`,
    )
  }
  if (memory.length > 0) {
    const scopes = memory.map(
      ({ scope, content }) =>
        `<scope name="${scope}">\n${escapeText(truncate(content.trim()))}\n</scope>`,
    )
    sections.push(
      `<memory>\nWhat Otis remembers from earlier sessions, as each scope's index: topics as [[links]], with whatever every session should know. Read a topic with the recall tool before relying on it, and search memory and past sessions the same way. Memory is for the project and the user's tooling; the current repository and the user's instructions win when they disagree.\n${scopes.join("\n")}\n</memory>`,
    )
  }
  // Without it a model assumes Linux, and offers its commands and packages on any machine.
  sections.push(
    `The computer runs ${THIS_COMPUTER.os} on ${THIS_COMPUTER.arch}.${
      THIS_COMPUTER.platform === "win32" && offers("bash")
        ? " bash runs commands in Git Bash, a POSIX shell: it accepts both Windows paths (C:\\Users\\...) and their /c/Users/... form, while file tools take Windows paths."
        : ""
    }`,
  )
  if (!Number.isFinite(now.getTime())) throw new Error("Current date is invalid.")
  sections.push(
    `The current date is ${now.toISOString().slice(0, 10)}. Use this date when searching for recent information.`,
  )
  return sections.join("\n\n")
}

/** Cut at the byte limit, on a character boundary, and say so. */
function truncate(content: string) {
  const encoded = Buffer.from(content)
  if (encoded.byteLength <= MAX_CONTEXT_FILE_BYTES) return content
  let end = MAX_CONTEXT_FILE_BYTES
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1
  return `${encoded.subarray(0, end).toString("utf8")}\n\n[File truncated at ${MAX_CONTEXT_FILE_BYTES} bytes.]`
}

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}
