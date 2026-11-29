import type { Element, ElementContent, Root, Text } from "hast"
import { Check, Copy } from "lucide-react"
import { factorySpace } from "micromark-factory-space"
import { markdownLineEnding } from "micromark-util-character"
import type {
  Code,
  Construct,
  Effects,
  Extension,
  State,
  TokenizeContext,
} from "micromark-util-types"
import { createContext, isValidElement, memo, useContext, useEffect, useRef, useState } from "react"
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown"
import rehypeHighlight from "rehype-highlight"
import rehypeKatex from "rehype-katex"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math-extended"
import type { PluggableList, Processor } from "unified"
import { PaneRuntimeContext, useOpenCanvas } from "../features/canvas/canvas-context.js"
import { MermaidFrame } from "../features/canvas/MermaidFrame.js"
import { useI18n } from "../i18n/index.js"
import { useDesktop } from "../runtime.js"
import { ArtifactCard } from "./ArtifactCard.js"
import { IconButton } from "./Button.js"

/**
 * A Markdown file shown as a Canvas document. It renders TeX math and Mermaid inline and resolves
 * images relative to itself; chat Markdown offers diagrams as cards.
 */
export type DocumentSource = { runtime: number; id: string; revision: number }

/**
 * Assistant-facing Markdown: GFM, external links in the system browser, copyable code blocks, and
 * TeX math in `$$…$$`, `\(…\)` and `\[…\]` form. Chat leaves single dollars literal so prices
 * are not equations; a document, written for it, reads `$…$` too.
 */
const remarkPlugins: PluggableList = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
  pandocMath,
]
const documentRemarkPlugins: PluggableList = [remarkGfm, remarkMath, pandocMath]
const rehypePlugins = [trimCodeNewline, rehypeHighlight, rehypeKatex]
const DocumentContext = createContext<DocumentSource | undefined>(undefined)
const CardsContext = createContext(true)
// Component types must survive text updates, otherwise React remounts code/table subtrees and loses
// selection, horizontal scrolling, and copy-button state.
const components: Components = {
  a: ({ href, children }) =>
    href?.startsWith(ARTIFACT_LINK) ? (
      <ArtifactLink artifactId={href.slice(ARTIFACT_LINK.length)}>{children}</ArtifactLink>
    ) : (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ),
  img: ({ src, alt, title }) => <Image src={src} alt={alt} title={title} />,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => (
    <div className="md-tableWrap">
      <table>{children}</table>
    </div>
  ),
}

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  document,
}: {
  text: string
  streaming?: boolean
  document?: DocumentSource
}) {
  // A streaming message would parse whole on every token. Its finished top-level blocks are final,
  // so each keeps its tree under the offset it starts at, in one list so the tail keeps its own
  // as it settles, and only the tail parses again. A block starts after a blank line outside code
  // and display math, at a line the block above cannot continue: an indented line may continue a
  // list item or code, and a list item a list; the line still being written waits while it may yet
  // become one. A footnote or link definition joins its block to all before it, so their
  // references resolve; that block then renders without the word fade it already played. When
  // the message ends it renders whole.
  const starts = [0]
  const lines = streaming ? text.split("\n") : []
  const item = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/
  let fence = ""
  let math = false
  let blank = false
  let list = false
  let joined = false
  let at = 0
  for (const [index, line] of lines.entries()) {
    const unindented = /^\S/.test(line)
    const open = !!fence || math
    const continues = list && (index === lines.length - 1 ? /^[-*+\d]/ : item).test(line)
    if (!open && blank && unindented && !continues) starts.push(at)
    if (!open && (unindented || item.test(line))) list = item.test(line) || (list && !blank)
    if (!open && /^\[[^\]]+\]:/.test(line)) {
      starts.length = 1
      joined = true
    }
    // A fence closes on its own character, at least as long, with nothing after it; a backtick
    // fence's info has no backtick, so a line opening on inline code opens none.
    const marker = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)/.exec(line)
    if (marker && !open) fence = marker[1]
    else if (marker && fence && marker[1].startsWith(fence) && !marker[2].trim()) fence = ""
    else if (!fence && (math || /^ {0,3}(\$\$|\\\[)/.test(line))) {
      // TeX's line break `\\` is no `\[`, as in `\\[4pt]`.
      const toggles = line.match(/\\\\|\$\$|\\[[\]]/g)?.filter((match) => match !== "\\\\")
      math = math !== ((toggles?.length ?? 0) % 2 === 1)
    }
    blank = !line.trim()
    at += line.length + 1
  }
  return (
    <DocumentContext.Provider value={document}>
      <CardsContext.Provider value={!streaming}>
        <div className="md">
          {starts.map((start, index) => (
            <Blocks
              key={start}
              text={text.slice(start, starts[index + 1])}
              streaming={streaming && index === starts.length - 1 && (index > 0 || !joined)}
              document={!!document}
            />
          ))}
        </div>
      </CardsContext.Provider>
    </DocumentContext.Provider>
  )
})

const Blocks = memo(function Blocks({
  text,
  streaming,
  document,
}: {
  text: string
  streaming?: boolean
  document: boolean
}) {
  return (
    <ReactMarkdown
      remarkPlugins={document ? documentRemarkPlugins : remarkPlugins}
      rehypePlugins={streaming ? streamingRehypePlugins : rehypePlugins}
      components={components}
      urlTransform={urlTransform}
    >
      {text}
    </ReactMarkdown>
  )
})

/**
 * Wraps each word of a streaming tail so it fades in as it arrives. Positions stay stable while
 * words append, so React keeps the earlier spans and only the new ones animate. Code and typeset
 * math stay whole.
 */
const streamingRehypePlugins = [...rehypePlugins, () => (tree: Root) => splitWords(tree)]

function splitWords(node: Root | Element) {
  node.children = (node.children as ElementContent[]).flatMap((child): ElementContent[] => {
    if (child.type === "element") {
      const classes = child.properties?.className
      const typeset = Array.isArray(classes) && classes.some((name) => String(name) === "katex")
      if (child.tagName !== "code" && !typeset) splitWords(child)
      return [child]
    }
    if (child.type !== "text") return [child]
    return child.value
      .split(/(\s+)/)
      .filter(Boolean)
      .map((part): Element | Text =>
        /^\s+$/.test(part)
          ? { type: "text", value: part }
          : {
              type: "element",
              tagName: "span",
              properties: { className: ["streamWord"] },
              children: [{ type: "text", value: part }],
            },
      )
  })
}

/**
 * Display math fences the way Pandoc and GitHub read them: `$$` may share its line with the
 * formula, opening or closing, and a closer ends the block at the end of any line. The parser's
 * own `$$` construct wants both fences alone on their lines and reads anything after an opener as
 * a label, so a document written the other way became one block running to its end. This
 * construct is registered ahead of it and emits the same tokens, so the math node and its hast
 * hints come from the parser's own builder; what it declines (a bare `$$` at the end of the file,
 * a `$$` line interrupting a paragraph) falls through to the library's.
 */
function pandocMath(this: Processor) {
  const data = this.data() as { micromarkExtensions?: Extension[] }
  data.micromarkExtensions ??= []
  data.micromarkExtensions.push({ flow: { 36: pandocMathFlow } })
}

const pandocMathFlow: Construct = { name: "mathFlow", concrete: true, tokenize: tokenizeMathFlow }

function tokenizeMathFlow(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this
  const tail = self.events[self.events.length - 1]
  const prefix =
    tail && tail[1].type === "linePrefix" ? tail[2].sliceSerialize(tail[1], true).length : 0
  const continuation: Construct = { tokenize: tokenizeContinuation, partial: true }
  const closing: Construct = { tokenize: tokenizeClosing, partial: true }
  let opening = true
  return start

  function start(code: Code): State | undefined {
    effects.enter("mathFlow")
    effects.enter("mathFlowFence")
    effects.enter("mathFlowFenceSequence")
    effects.consume(code)
    return open
  }
  function open(code: Code): State | undefined {
    if (code !== 36) return nok(code)
    effects.consume(code)
    effects.exit("mathFlowFenceSequence")
    effects.exit("mathFlowFence")
    return beforeContent
  }
  function beforeContent(code: Code): State | undefined {
    if (code === null) return nok(code)
    if (markdownLineEnding(code)) {
      if (self.interrupt) return ok(code)
      opening = false
      return effects.attempt(continuation, contentStart, nok)(code)
    }
    if (self.interrupt) return nok(code)
    if (code === 36) return effects.attempt(closing, after, valueStart)(code)
    effects.enter("mathFlowValue")
    return value(code)
  }
  function contentStart(code: Code): State | undefined {
    return (
      prefix ? factorySpace(effects, beforeContent, "linePrefix", prefix + 1) : beforeContent
    )(code)
  }
  function valueStart(code: Code): State | undefined {
    // A `$$` on the opening line that closes nothing is inline math in a paragraph, not a block.
    if (opening) return nok(code)
    effects.enter("mathFlowValue")
    effects.consume(code)
    return value
  }
  function value(code: Code): State | undefined {
    if (code === null || code === 36 || markdownLineEnding(code)) {
      effects.exit("mathFlowValue")
      return beforeContent(code)
    }
    effects.consume(code)
    return value
  }
  function after(code: Code): State | undefined {
    effects.exit("mathFlow")
    return ok(code)
  }
  function tokenizeContinuation(effects: Effects, ok: State, nok: State): State {
    return (code: Code) => {
      if (code === null) return ok(code)
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return (next: Code) => (self.parser.lazy[self.now().line] ? nok(next) : ok(next))
    }
  }
  function tokenizeClosing(effects: Effects, ok: State, nok: State): State {
    return (code: Code) => {
      effects.enter("mathFlowFence")
      effects.enter("mathFlowFenceSequence")
      effects.consume(code)
      return (second: Code) => {
        if (second !== 36) return nok(second)
        effects.consume(second)
        effects.exit("mathFlowFenceSequence")
        return factorySpace(effects, afterClose, "whitespace")
      }
    }
    function afterClose(code: Code): State | undefined {
      if (code !== null && !markdownLineEnding(code)) return nok(code)
      effects.exit("mathFlowFence")
      return ok(code)
    }
  }
}

/** Markdown gives fenced code a trailing newline, which would render as a blank last line. */
function trimCodeNewline() {
  const visit = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== "element") continue
      if (child.tagName !== "pre") {
        visit(child)
        continue
      }
      const code = child.children[0]
      const last = code?.type === "element" ? code.children.at(-1) : undefined
      if (last?.type === "text") last.value = last.value.replace(/\n+$/, "")
    }
  }
  return visit
}

function CodeBlock({ children }: { children?: React.ReactNode }) {
  const { t } = useI18n()
  // react-markdown renders fenced code as <pre><code className="language-x">…</code></pre>, with
  // highlight tokens nested inside once the language is known.
  const codeProps = isValidElement<{ className?: string; children?: React.ReactNode }>(children)
    ? children.props
    : undefined
  const language = /language-(\w+)/.exec(codeProps?.className ?? "")?.[1]
  const text = extractText(codeProps?.children)
  const openCanvas = useOpenCanvas()
  const document = useContext(DocumentContext)
  const cards = useContext(CardsContext)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard can be unavailable (e.g. permissions); leave the button in its idle state.
    }
  }

  if (language?.toLowerCase() === "mermaid") {
    if (document)
      return (
        <figure className="md-diagram">
          <MermaidFrame source={text} inline />
        </figure>
      )
    if (openCanvas && cards)
      return (
        <ArtifactCard
          kind="mermaid"
          title={t("canvas.diagram")}
          actionLabel={t("markdown.openCanvas")}
          onOpen={() => openCanvas(text)}
        />
      )
  }

  return (
    <figure className="codeBlock">
      <figcaption>
        <span className="codeBlock-lang">{language ?? t("markdown.code")}</span>
        <span className="codeBlock-actions">
          <IconButton
            icon={copied ? Check : Copy}
            label={copied ? t("markdown.copied") : t("markdown.copyCode")}
            onClick={copy}
            size={22}
          />
        </span>
      </figcaption>
      <pre>
        <code className={codeProps?.className}>{codeProps?.children}</code>
      </pre>
    </figure>
  )
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string") return node
  if (typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractText).join("")
  if (isValidElement<{ children?: React.ReactNode }>(node)) return extractText(node.props.children)
  return ""
}

/** The link form a publish result hands the model; it opens that publication's latest version. */
const ARTIFACT_LINK = "artifact://"
// react-markdown drops hrefs outside the web schemes; the artifact scheme is ours.
const urlTransform = (url: string) =>
  url.startsWith(ARTIFACT_LINK) ? url : defaultUrlTransform(url)

/**
 * `[title](artifact://<id>)` opens the publication's latest version as a Canvas tab of the pane's
 * session, or of the focused one from inside a document.
 */
function ArtifactLink({
  artifactId,
  children,
}: {
  artifactId: string
  children?: React.ReactNode
}) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const runtime = useContext(PaneRuntimeContext)
  const [error, setError] = useState<string>()
  return (
    <>
      <a
        href={`${ARTIFACT_LINK}${artifactId}`}
        title={t("markdown.openCanvas")}
        onClick={(event) => {
          event.preventDefault()
          void api
            .openPublishedArtifact(artifactId, runtime)
            .then((result) => setError(result.ok ? undefined : result.reason))
        }}
      >
        {children}
      </a>
      {error ? <span className="artifactCard-error"> {error}</span> : null}
    </>
  )
}

/**
 * Absolute and inline sources load as written; a document's relative paths come from its folder.
 */
function Image({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const document = useContext(DocumentContext)
  if (!src || !document || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(src))
    return <img src={src} alt={alt} title={title} />
  return <WorkspaceImage document={document} src={src} alt={alt ?? ""} title={title} />
}

function WorkspaceImage({
  document,
  src,
  alt,
  title,
}: {
  document: DocumentSource
  src: string
  alt: string
  title?: string
}) {
  const { api } = useDesktop()
  const [state, setState] = useState<{ url?: string; error?: string }>({})
  useEffect(() => {
    let url: string | undefined
    let current = true
    setState({})
    void api.getArtifactAsset(document.runtime, document.id, document.revision, src).then(
      (result) => {
        if (!current) return
        if (!result.ok) {
          if (!result.stale) setState({ error: result.reason })
          return
        }
        const { bytes, mimeType } = result.asset
        url = URL.createObjectURL(new Blob([bytes.slice()], { type: mimeType }))
        setState({ url })
      },
      (reason: unknown) => {
        if (current) setState({ error: reason instanceof Error ? reason.message : String(reason) })
      },
    )
    return () => {
      current = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [api, document.runtime, document.id, document.revision, src])
  if (state.error)
    return (
      <span className="md-imageMissing" role="img" aria-label={alt || src} title={state.error}>
        {alt || src}
      </span>
    )
  return <img src={state.url} alt={alt} title={title} />
}
