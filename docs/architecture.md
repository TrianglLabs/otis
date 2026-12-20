# Architecture

## Overview

Otis is a local terminal application with direct hosted inference, optional Otis-managed llama.cpp inference, and an
optional connection to NVIDIA PAIR or oMLX on loopback.

```txt
User terminal or server process
  -> terminal UI (tui/) over `otis rpc`, or a headless command
    -> shared application
      -> agent loop, tools, permissions, sessions, and inference
      -> local Agent Skills
      -> local JSONL sessions and usage
      -> Fireworks AI, Together AI, Baseten, Prime Intellect, River AI, or OpenRouter with the user's key for that provider
      -> llama-server on 127.0.0.1
      -> NVIDIA PAIR proxy on loopback -> one eligible Ollama or LM Studio engine
      -> Exa MCP, or Parallel Search MCP when Exa fails
```

There is no Otis control plane. Users do not create an Otis account, and the runtime has no dependency on an Otis
server, remote profile, cloud database, or Otis-hosted tool service. `otis serve` is the user's own process on the
user's own machine; see the desktop daemon boundary.

## Source boundaries

```txt
tui (Rust) --stdio wire frames--> src/cli rpc --> src/desktop/main runtime
src/cli
  +-> src/app ------> src/core ------> src/inference
  |                     |      +----------> src/tools
  |                     |                       +------> src/web
  |                     +-> src/skills -----> local skill packages
  |                     +-> src/local -----> src/storage
  |                     +-> src/storage ---> src/core message types
  +-> rpc, serve, and headless process adapters
```

- `tui` is the terminal UI, a Rust binary on ratatui and crossterm. It draws inline: finished output goes into the
  terminal's scrollback and only the live turn and the composer redraw. It owns no application state; it spawns
  `otis rpc` and is a client of the desktop API, so sessions, models, permissions, and settings behave as on the
  desktop. A release `otis` embeds the compiled runtime, unpacks it into the data folder's `runtime/` on first run,
  and forwards every subcommand (`exec`, `serve`, `skills`, `update`) to it with `OTIS_UPDATE_TARGET` naming itself,
  so `otis update` replaces the one installed file.
- `src/cli` owns command routing and the process adapters: `otis rpc` (the desktop runtime in terminal mode, as
  newline-delimited wire frames on stdio, with no Canvas, routines, or serving), `otis serve`, and headless commands.
  It must not be imported by `src/app` or backend modules.
- `src/app` owns shared application composition: conversation projection and turn lifecycle, session ownership, model
  selection transactions, and workspace loading. Adapters call this layer; it does not import Electron, React, or
  `src/cli`. `Application.shutdown()` cancels an active conversation and in-flight model selection, then stops the
  model runtime. A `Workspace` is one folder's project context, skills and permission rules, loaded once per folder
  and shared by every session runtime in it; one `Application` holds runtimes in any number of folders, and its
  `cwd`, `projectContext`, `skills` and `permissionRules` are those of the focused runtime's folder. Routines
  (`src/app/routines.ts`) are saved prompts run on a schedule in a folder: each run is an ordinary session runtime
  in that folder, with its own session file and title, so a running routine can be watched and steered like any
  other session. Runs use the `dontAsk` permission mode unless the routine was saved to run tools without asking;
  `DesktopRuntime` attaches as the host and starts the scheduler, in the app and under `otis serve`; a run that is
  still going after 30 minutes is stopped.
  Routine types and the `routines.json` file live in `src/local/routines.ts`; `Application` loads them once and
  hands the live scheduler to conversations, where the `routines` tool lists, saves, and removes through it, so
  chat, the home screen, and the file never disagree.
- `src/core` owns the agent loop, project instruction loading, and conversation compaction.
- `src/inference` owns hosted-provider, PAIR, and local llama.cpp request serialization, model discovery, hardware fit, the
  human-authored `system-prompt.txt`, prompt assembly and project-context bounds, and SSE parsing. Every prompt names
  the computer's operating system and processor, e.g. "macOS 26.1 on arm64" or "Linux (Ubuntu 24.04 LTS) on x64",
  read once from the system, so a model does not assume Linux commands and packages elsewhere; on Windows it adds that
  bash is Git Bash.
- `src/local` owns platform paths, shells and process control, the computer's description for prompts and feedback,
  the private provider configuration file, and home-screen statistic derivation.
- `src/skills` owns portable Agent Skill discovery, manifest validation, precedence, and confined resource reads.
- `src/storage` owns append-only session events, validation, replay, titles, tool cards, and diffs.
  A branch (`/fork` in the terminal, "Branch from here" on a finished turn or "Branch session" in the
  desktop palette) is a new session file in the same store holding the parent's events through the
  turn's end, renumbered, with the parent's artifact copies duplicated and a `session_forked` event
  naming the parent and the cut. Usage and screen-arrangement events stay with the parent.
  A workspace is a project: `settings.projects` keeps the user's name and pin for it by its session
  store's dir name, and `instructions.md` beside its sessions holds instructions `Workspace.context`
  reads into the system prompt after the folder's own instruction files.
- `src/tools` owns structured tool contracts, local execution, and the provider-neutral web-tool adapter.
- `src/web` owns Exa and Parallel request serialization, response validation, the fallback between them, and error
  handling.

Keep network transport, persistence, and tool execution outside the UI layer. Keep provider response shapes inside
`src/inference` and `src/web` so the rest of the runtime uses smaller internal models.

## Hosted provider boundary

Otis knows six hosted providers — Fireworks AI, Together AI, Baseten, Prime Intellect, River AI, and OpenRouter — described by one table
(`HOSTED_PROVIDER_INFO`: name, key environment variable, key page, chat completions and model-list URLs). The user
supplies a key per provider. Otis sends each key only to its own provider in a bearer header and never writes it to a
session or transcript. Prime Intellect bills the key owner's personal wallet unless a request names a team, so an
optional team id (`primeintellectTeamId`, env `PRIME_TEAM_ID`, settable in Settings and onboarding) is sent as
`X-Prime-Team-ID` on Prime inference requests. One `HostedClient` serves all six through OpenAI-compatible
streaming chat completions; only Fireworks gets its documented `reasoning_effort` tiers and `service_tier`, the
others keep provider defaults. Fireworks and Baseten cache prompts per replica and route requests by an
`x-session-affinity` header, and Together by a `prompt_cache_key` request field, so every request to those three
carries the session id; without it, consecutive turns land on different replicas and report zero cached tokens.
OpenRouter receives it as `session_id`, which keeps a conversation on the backend provider holding its cache. Every
OpenRouter request also carries `provider: { zdr: true }`, so OpenRouter routes it only to zero-data-retention
endpoints, and no attribution headers. OpenRouter's closed models return structured reasoning (`reasoning_details`:
text, summaries, and signed or encrypted blocks); the stream parser joins the pieces of each block, the agent stores
them as a `reasoning_details` assistant part, and later OpenRouter requests send them back unmodified and in order in
place of the plain reasoning text. Other providers never receive them.

Model selection comes from each provider's live model list, filtered to tool-capable models: Fireworks' serverless
catalog flags `supportsTools`; Prime Intellect and OpenRouter list `tools` among a model's `supported_parameters`
(OpenRouter's list is requested with `supported_parameters=tools&zdr=true`, and batch-only variants are dropped); Baseten lists
`tools` among a model's `supported_features`; Together's and River AI's lists have no flag, so Otis keeps a curated allowlist of the models each
documents for function calling and offers those its live list confirms. Unverified model IDs are not accepted
through the normal UI. Requests retain text, reasoning content, structured tool calls, tool results, and final token
usage. Verified display-name and context-window metadata are saved with the selection so the context meter and
auto-compaction threshold remain safe for smaller tool-capable models. The picker groups hosted rows under one header
per configured provider and filters every row by typed text. `/settings` → Hosted models in the terminal and Settings
→ Inference on the desktop list each keyed provider's catalog with a show/hide toggle per model; hidden models
(`hiddenModels` in the config file, keyed `<provider>:<id>`) are left out of the picker everywhere, except the selected
model, which always stays listed.

The selection is per session. Each `SessionRuntime` owns a `ModelSelection`: the catalog model, its image capability,
and its inference client once the model serves; a new session starts on the focused session's selection, and the
last selection is also saved as the default for the next launch. `ModelHost` keeps only what sessions share: the
managed `llama-server` and its admission gate, the configured local-server endpoints, thinking preferences, and the
one selection queue. The managed server serves one local model at a time and every session on it follows a switch,
so switching the local model is refused while any of those sessions is mid-turn; switching one session to a hosted
model leaves the server running for the others and stops it only when no session still needs it.

Interactive interfaces (the terminal, the desktop app, `otis serve`) follow the network; headless runs keep the model
they name. `Application.watchNetwork` compares the machine's interface addresses every five seconds, which sends
nothing, and asks the hosted providers the sessions use whether they answer (a keyless `HEAD` of each provider's
model-list URL, where any HTTP response counts) when those addresses change, when a turn fails before it changes
anything, and every 30 seconds while none answers. While none does, and `offlineFallback` is not switched off (the
terminal's `/settings`, the desktop's General settings), every idle session on a hosted model moves through the normal
selection transaction to an on-device model: a model on a running oMLX or custom server first, else a downloaded
managed-local model this machine can run whose llama.cpp runtime is already installed (none can download offline),
the last on-device model selected (`lastLocalModel`) leading within each. Of those, the first whose compaction
threshold holds the session's current context is chosen, so the conversation stays whole; when none does, the first
one takes over and compacts it, and the hosted model continues from that summary once back. While online, a background step installs
the runtime of the first of those, through the same download lock and verification a start uses, so an Otis update
that pins a new llama.cpp does not leave the move without one; only that one model's runtime is fetched. When nothing
can take over, or the chosen model fails to start, the session's transcript says why, once each time offline.
The move is not saved as the default, so a restart while offline moves again. While offline, hosted requests in
flight end at once and new ones fail before they are sent (`ModelHost.setOffline`), rather than wait minutes on a
connection that went with the network. A busy session moves once its turn ends; a turn that failed before it ran a
tool, a subagent or a compaction moves mid-turn and runs again on the on-device model, which is safe because only
streamed text and thinking happened: those are taken off the transcript, and what the user steered into the turn is
delivered to the rerun. A turn that already changed something ends with the error instead, as a rerun could repeat
its work. Once a provider answers, each moved session returns to the hosted model it
left, unless the user picked another meanwhile. Each move adds a notice entry to that session's transcript (never
model history; a session with nothing in it yet moves silently and stays empty), and the status carries `offline` with the model the focused session returns to, which the desktop
model chip and the terminal status line show. The same checks ask Exa's and Parallel's endpoints (a keyless
`HEAD` to each, and at once when a web request cannot connect): while neither answers, for hosted and local sessions alike, turns start without
`web_search` and `web_read`, which could only fail; the first turn after it answers has them again. The picker fetches no hosted catalog
offline: each keyed provider's last catalog listed by this process shows greyed out as not available offline, with
the model the focused session returns to among them.

Attachments are represented as provider-neutral ordered user-content parts. Image loading validates the actual
signature, enforces Fireworks' per-request count and base64-size limits, and places images before text for portability
across supported vision model families. The OpenAI-compatible adapter converts images to `image_url` data URLs for
hosted providers and for the local `llama-server`, which loads the catalog's pinned multimodal projector (`--mmproj`)
for a vision model.
Catalog-provided image capability is saved with model metadata; every adapter rejects images before inference when the
selected model lacks that capability.

Documents are native Otis assets rather than flattened replacement files. A document part retains the validated
original bytes, filename, MIME type, byte size, and SHA-256 identity, alongside locally derived model text. UTF-8 text
is decoded without removing significant whitespace, PDF text is extracted page by page, and DOCX text is extracted
from the OOXML package. PDF.js's worker is bundled explicitly for both CLI and desktop releases. DOCX archives are
validated with bounded streaming decompression before Mammoth reads their XML. Providers
receive only the derived text plus bounded metadata, so document input remains portable across Fireworks, managed
local, and PAIR models without requiring provider-specific PDF support. Keeping the immutable source lets Canvas
render the actual PDF or Word asset instead of trying to reconstruct it from extracted text. The shared application
also tracks visual workspace files opened by `read`, `write`, `edit`, and `edit_document`; Markdown and self-contained
HTML remain ordinary workspace files, so model edits update Canvas without a desktop-only editing path. Canvas fetches
an artifact body only when its small session-scoped reference changes, rather than copying document bytes into every
status event. The format-aware `edit_document` tool changes workspace documents without round-tripping them through
the extracted model text: DOCX replacements operate on OOXML text runs and PDF edits target interactive AcroForm
fields. Output is parsed and validated before publication, then returned as a native Canvas artifact. The default is a
new sibling file; explicitly replacing the original first writes a private revision under Otis's local data directory.
The revision contains the exact source snapshot used by the edit. An optimistic content check before publication
rejects changes made during preparation or staging; external editors do not participate in an Otis file lock.
DOCX matching respects inline boundaries such as tabs and breaks, and insertions keep existing text in its original
formatting runs. PDF signature detection inspects parsed dictionaries, including compressed objects and escaped names.
PDF page text uses the bundled PDFium editing helper described below; native `edit_document` continues to handle
DOCX text and PDF forms without requiring Python.

`save_attachment` resolves original session sources by content identity or unique filename and atomically creates a
private, non-overwriting workspace copy. Its destination is governed by the same path and permission policy as other
writes. The application retains original sources independently of compacted model context; headless replay resolves
them from the full session transcript. Source bytes are never returned as model text. This bridge makes uploaded
documents available to native document editing and local skill helpers without inventing filesystem paths.

The bundled `documents` skill describes PDF text edits and document generation. The structured `document` tool runs
fixed helpers through `src/documents`: a bounded argument-array subprocess runner and a private environment manager.
The environment is keyed by its pinned dependency manifest, shared across workspaces, and verified before reuse.
Setup is serialized across processes, interrupted installations are rebuilt, and normal tool permissions apply.
Python is discovered locally; LibreOffice remains an optional installed renderer. The helper
creates PDF/DOCX from a bounded declarative specification, checks output text by reopening the result, and publishes
only validated new files. PDF creation checks font coverage and optional page limits. PDFium renders bounded page
images; a local LibreOffice process with an isolated profile converts Word to PDF when available. Dependency discovery
does not install software, and skill loading does not execute scripts. The same skill, document permission policy, and artifact
publication path serve terminal, headless, and desktop. Structural checks are explicitly separate from visual review.
For existing PDFs, inspection exposes top-level text object IDs, source identity, and original styling. The edit plan
is tied to the source hash and exact old text. `pdf_edit.py` modifies the original objects with PDFium, retains fonts,
colors, and baselines, and wraps only within the selected paragraph's original width and line count. It does not paint
over old text or rebuild pages. Overflow, missing glyphs, overlapping text, unsupported transforms, and stale plans
fail before output publication. Reopened text is checked with PDFium and pypdf; every page is rendered at 144 DPI and
must match outside the edited glyph bounds plus a one-point antialiasing margin. This automated comparison is separate
from model or human visual inspection. The helper uses the pinned PDFium dependency and the document tool’s permission policy.
The session artifact store retains attachment references independently of model context, so compaction does not
break artifact cards. One rule decides what Canvas shows: a newly produced canvas artifact (published or written this
turn) takes the view unless the user has pinned a specific saved version; attachments and background reads open only
when nothing is active. Session replay applies the same rule in transcript order and then the pin, which is persisted
beside the session's published copies, so a reload shows what the live session showed. The artifact revision advances
only when the selected reference or the watched file's content changes; metadata such as the version list updates
without refetching the preview, and a stale fetch is ignored rather than shown.
Webpage previews run in a separate opaque-origin document with a fixed CSP; source HTML inherits its network
restrictions while inline interactions remain available. The desktop's system prompt lists what that leaves out
(anything from a URL, network, eval, WebAssembly, workers, storage, pointer lock, and dialogs), so a page made for
Canvas carries its code inline instead of loading it from a CDN. The preview frame cannot navigate or open windows: the main
process allows subframes to load only the empty frame, their srcdoc body, and the bundled canvas and webpage
documents, and the preview relays http(s) link clicks to the app, which opens them in the system browser. Markdown
previews render relative image references as-is; only data: URIs and bundled assets resolve, since the renderer has
no workspace file access, except that a Markdown working file's relative image paths are served through the
artifact store: only image types, only from inside the workspace, and only while the tab still shows that revision.
Saved copies and attachments resolve no images. Markdown previews render TeX math (`$…$`, `$$…$$`, `\(…\)`,
`\[…\]`) with KaTeX and Mermaid blocks, drawn by Pele, inline in the sandboxed canvas frame; chat Markdown
renders the same math except single-dollar `$…$`, which stays literal so prices are not parsed as equations, and
offers diagrams as cards. The system prompt advertises math and Mermaid only to adapters that report them as output capabilities. Code blocks everywhere are colored by highlight.js grammars with
the theme palette. Markdown previews stop at 512 KB while the 2 MB store cap still applies to export.
Every document kind shares one find bar and zoom control: Markdown and PDF matches are painted with the CSS Custom
Highlight API in this window, while HTML and Word previews answer through an agent injected beside the source in the
sandboxed frame, which also relays link clicks and shortcuts out. Word previews are laid out in the renderer by
docx-preview with the document's own styles, numbering, tables, page sizes, headers, and footers, images and fonts
inlined as data URLs, and the pages' markup is shown in that same frame. docx-preview has no layout engine, so pages
break only where the document says (page breaks, and section breaks other than continuous ones); Word's saved
page-break hints are dropped, since they follow Word's fonts. Column breaks, which docx-preview drops, start the next
block in a new column, or a new page in a section without columns, as in Word; sections sharing a page stack without
the gaps docx-preview spreads between them. A script in the frame then measures each page as shown and moves whatever
crosses its bottom margin to a new page with the same size, margins, header and footer, splitting tables between rows,
and lays the pages out again when the frame or zoom changes, since text wraps differently at each zoom.
PDF previews use a dedicated worker and virtualized pages with bounded bitmap sizes, disposing rendering tasks and
worker resources when closed; page bitmaps re-render once the panel width settles and scale in CSS meanwhile. Each
page carries a PDF.js text layer, so text selects and copies, and find reads page text in order to report matches
early on long documents.
Preview-time validation checks the PDF header and page count and the DOCX archive bounds; publication keeps the full
document validation. PDF and DOCX bytes cross the renderer boundary as typed arrays rather than base64 text.
Canvas eligibility is a shared, browser-safe policy in `src/artifacts/canvas.ts`. Code and raw text remain available
to tools and the transcript without selecting Canvas, including after session restoration. Export reads original
bytes from the selected source or immutable published version through the application artifact store; it never uses
converted preview HTML, and it is available whenever a reference is selected, independent of preview success. Desktop
validates the artifact identity and revision before capturing those bytes, then owns the native Save dialog and
atomic destination write. File bytes and destination paths stay outside the renderer.

Legacy `.doc` files are rejected. Scanned PDFs still render in Canvas, but the model receives only a clear no-text
notice because OCR is outside the current boundary.

Compaction and title prompts include extracted document text or image metadata, never copied base64 source data.
The terminal UI attaches a paste only when the entire payload parses as one or more shell-escaped, quoted, or
`file://` paths to existing files of a supported type; ordinary text continues through the normal editor paste path. Paths are never evaluated by a shell. The local
`read` tool extracts supported PDF and DOCX text through the same bounded document pipeline used by attachments, and
continues to reject images and unsupported binary files.

Reasoning effort is selected by one conservative compatibility policy because Fireworks does not expose a maximum
reasoning tier in its model catalog. Otis requests `max` for documented model families that support it, `high` for
families whose highest accepted tier is `high`, and the provider default for unknown or non-configurable families.
Requests otherwise avoid model-specific sampling and token settings.

Model-provided reasoning is represented as ordered assistant content rather than UI status. The shared runtime assigns
each streamed reasoning block an Otis-owned ID and start/end timing, emits start/delta/end lifecycle events, and keeps
the field the provider streamed it in so later tool-use requests receive the reasoning context required for interleaved
thinking. Each hosted provider declares that field (`reasoningField` in `HOSTED_PROVIDER_INFO`) and takes back only
reasoning in it: a session resumed on another provider sends that provider the text and tool calls but not the other
dialect's reasoning, which strict providers reject as an unknown key. Local servers declare none and replay every stored
field. Sessions persist the complete block for replay. Display policy is independent: thinking is hidden by
default, and the terminal UI (`/thinking`, Ctrl+T) and the desktop share one saved visibility preference. Shown, a
live block renders a three-line preview; the terminal prints a finished one under its duration and the desktop folds
it behind one, while headless output includes trace text only when `--include-reasoning` is explicitly requested. These traces are provider output and may contain sensitive context.

## Local llama.cpp boundary

`/model` lists a curated local catalog above the hosted providers. Identities are official Hugging Face checkpoints. GGUF files
come from the model author when they publish GGUF, otherwise from ggml-org or a conversion of those official Instruct
weights. Each row reports a fitted context and memory estimate; models that cannot fit even 64K context are hidden
unless a cached copy needs to remain visible for deletion. Context is the largest window that fits the full inference
footprint, up to the checkpoint's native length. Memory math uses
each checkpoint's real KV groups (full-attention layers vs sliding-window layers), not a uniform transformer cache.
Hard availability is GPU-resident fit or, because llama.cpp can split a model between a GPU and system RAM, fit within
GPU plus host memory. The preflight estimate reserves 15% of Apple unified memory (at least 3 GiB) or 10% of other
system memory (at least 2 GiB) for the host, 1 GiB per GPU inside the GPU budget, and llama.cpp's compute buffers for
one 512-token micro-batch (an f32 logits slice sized by the vocabulary, an f16 attention mask sized by the context on
the host and the device, and activations sized by the hidden width) plus a 512 MiB process floor. On Apple silicon
the GPU budget is the Metal working set (two thirds of RAM up to 36 GiB and three quarters above on macOS 15; 78%
from 32 GiB up on macOS 26 and later, as measured; or a raised `iogpu.wired_limit_mb`). On Linux, `nvidia-smi` detects NVIDIA devices and DRM render nodes detect
any other Vulkan-capable GPU, including AMD and Intel; integrated graphics (an i915/xe device without a VRAM report,
or amdgpu with at most 4 GiB of VRAM and a GTT at least twice that) are budgeted from host RAM as unified memory,
and the probe records the GPU vendor so Intel iGPUs take the CPU recommendation order. `CUDA_VISIBLE_DEVICES` selects
which `nvidia-smi` rows are summed, by index or UUID; a MIG-enabled GPU is replaced by its partitions when their
memory is readable, otherwise budgeted whole with a note on the probe. On Linux the host total is the smaller of
physical memory and the cgroup limit. If no render device is present, Otis uses the CPU build.

Picker and settings rows are a provider-tagged catalog: Fireworks lists each tool-capable Fast serving router as a
model of its own, named after its base model; managed-local entries carry a fitted context; PAIR entries carry
their endpoint identity. Managed-local rows not
currently serving label that context `Est.`; the active managed-local row receives the context returned by llama.cpp
and labels it `loaded`.

Selecting a runnable local model downloads its Otis-pinned llama.cpp runtime (Metal on macOS, CUDA on compatible Linux
and Windows NVIDIA systems, Vulkan on other Linux and Windows GPU systems, otherwise CPU) and the selected GGUF into the
platform local-data directory. Normal models use upstream llama.cpp `b13489`, except that CUDA 13.4
machines keep `b11438`, upstream's last 13.4 build, and Intel Macs keep `b13171`, its last Intel macOS build. A
model that needs a newer build than a machine's (`minimumLlamaBuild`: Qwen4 35B A3B, Inkling 2 Mini, Muse Glimmer
1.5, and NemoChonk) is not offered there. macOS and Linux on arm64 and x64 and Windows on x64 and arm64 are supported; other targets
are disabled before selection. Windows bundles are the official zip archives (`llama-server.exe` with its DLLs),
read in-process rather than through Windows' tar, whose arguments pass through the system code page and so cannot name a
path with a Cyrillic or CJK user name, and the CPU build installs beside the GPU builds as on Linux. Runtime asset sizes and SHA-256 digests are pinned with each release, and the archive is verified while
streaming to disk. Updating the runtime requires an explicit Otis source change. Existing compatible manifest-v1
and pre-manifest bundles remain usable for released installations; newly installed bundles record the artifact digest,
and obsolete known runtime directories, including those of Prism's retired llama.cpp fork, are removed after a
pinned runtime is available.

Linux CUDA compatibility checks use glibc, NVIDIA driver version, and every detected GPU's compute capability. The
official Ubuntu 24.04 CUDA archives require glibc 2.39; CUDA 12.8 (x64) requires driver 570.211.01 and SM 50–120, while
CUDA 13.5 (x64/arm64) requires the R620 driver branch and SM 75–121, and CUDA 13.4 serves the R615 branch on the
same GPUs. These deliberately require the toolkit's own driver branch because upstream ships PTX kernels; CUDA
minor-version compatibility alone does not guarantee PTX support. Windows has no glibc gate: CUDA 13.5 and 13.4 apply
as on Linux, and below them x64 takes the Windows 12.4 build with driver 551.61 and
SM 50–90, the kernels it ships; the hardware probe reads other vendors' adapters from the PnP registry, where the
driver records the dedicated memory, taking at most 4 GiB as an integrated carve-out.
Each CUDA server archive is paired with its official `cudart` archive. Archives download into a persistent
`downloads` directory under a per-bundle lock, resume by byte range with the same range and hash checks as GGUF
files, and a verified archive is kept for the retry when its companion fails. Both are size/checksum verified before
their libraries are installed together atomically. The cache manifest fingerprints both archives and requires the CUDA
backend and all three companion libraries. CUDA variants have separate cache directories, preserving a cached Vulkan
fallback. A bounded `--list-devices` probe checks actual GPU availability before model loading; a failed CUDA check
selects Vulkan without discarding the CUDA cache. Vulkan must pass its own device check. The managed server receives
the verified device names through `--device` so a disappearing backend cannot silently select another backend. The
probe also reports what each device has free, as llama.cpp's fitter measures it, after Otis' own server has stopped:
a model planned to run wholly on a dedicated GPU does not start when other programs leave too little for its 64K
minimum context plus the fitter's 1 GiB margin per device, since llama.cpp would spill it into host memory it does not
check against what is free. If a
CUDA server exits during model loading with a recognized CUDA diagnostic, Otis cleans up that attempt and retries
with verified Vulkan using the same GGUF; if Vulkan reports no device or exits with a recognized Vulkan diagnostic,
it retries on the CPU build. The chain is strictly CUDA, Vulkan, CPU, never backwards, and each fallback emits a
notice with the accumulated causes; `ModelHost.onNotice` delivers it to the adapters, which append it to the
transcript. Other startup/model/context errors, download or verification failures, and
cancellation are propagated. CPU-only machines continue to use the CPU runtime directly.

Both device checks and managed Linux servers receive a private child environment with the bundle directory first in
`LD_LIBRARY_PATH`. Existing entries remain behind it for system/container/WSL driver discovery. `LD_PRELOAD`, `LD_AUDIT`,
and `GGML_BACKEND_PATH` are removed for these children so inherited overrides cannot supersede the bundle. The child
environment is built from an allowlist (path, home, temporary directories, locale, loader paths, GPU visibility, and
display variables, plus `LLAMA_CACHE`, and on Windows the system and profile variables its runtime resolves, matched
case-insensitively); Hugging Face tokens and provider keys are never forwarded. Otis does not mutate the parent
environment, driver installation, or system CUDA toolkit. Windows needs no loader path: DLLs beside the executable
come first in its search order. `OTIS_LLAMA_SERVER` preserves the custom executable's loader settings and bypasses device checks and fallback.

A model with several packings (Qwen3.8 Flash Next) picks one from the same hardware probe used for fit: the first
whose memory rule matches, otherwise the last. Each packing's files are pinned independently. Runtime reuse includes the
requested packing, repository revision, and file identities. After device validation, and again after a CUDA startup
failure, the managed runtime resolves packing and fit against the actual backend before ensuring its verified weights.
The picker shows the hardware-preferred packing; a saved model identity is resolved again for the current hardware.
Cache discovery recognizes any packing, and deleting the model removes all of them. Weights of models the catalog no
longer offers (Bonsai 2 27B, gpt-oss 20B) are deleted once at startup, since nothing else would list them, and
Discover does not recommend them again.

Recommendations use curated preference orders with fit-based fallback, not fixed RAM tiers. Each candidate resolves
its backend-compatible packing and must pass the same fit used by the picker. The full footprint is the selected GGUF
weights, less any tensor llama.cpp's default `--lazy-mode auto` leaves on disk (the n-gram tables of Qwen4, 11.5 GB,
and Qwen3.8 Flash Next, 28.8 GB) except on integrated graphics other than Apple's, where llama.cpp disables mmap
and the table is resident, plus
the model-specific KV cache at the estimated context (sliding-window layers hold their window plus one
micro-batch, padded to 256 cells) and the runtime buffers above. With a known GPU
budget (VRAM, or a unified-memory working set, after 1 GiB per GPU, not once for combined memory), the GPU order
stars a model whose footprint fits that budget at 64K or more; the estimated context grows within it. If only GPU plus
host memory fits the minimum footprint, the model remains manually selectable at an estimated 64K with a `Uses system
RAM` label. When no GPU-resident candidate exists, or the GPU is absent, unreported, or too small, a CPU order biased
to mixtures of experts and small dense models applies with host fit, and its star may carry that label. GPU count is
retained even when some devices cannot report capacity; combined VRAM is unknown unless every device reports it.
Unknown VRAM still uses the fixed 1 GiB per-GPU runtime margin, never a percentage of host RAM.
These are capacity estimates; live memory use, runtime buffers, and per-device layer placement can change the actual
fit at startup. Exact byte counts are used throughout, with no memory rounding or upper-capacity cutoff.
Unavailable preference groups fall back to smaller fitting models, so a missing catalog model does not create an empty
hardware tier. Local rows are ordered starred first, then by the preference order. Both UI adapters receive the
same shared recommendation flag.

Each GGUF URL contains an immutable Hugging Face revision. Otis verifies the pinned byte count and Git LFS SHA-256,
publishes the completed file atomically, and records a private sidecar manifest so a verified cache does not need to be
hashed on every launch. Interrupted downloads retain one stable partial file and resume with a validated byte-range
request. A per-model lock serializes concurrent downloads and deletion across Otis processes.

Download percent and a loading state appear next to the model name in the `/model` picker. Local rows already on disk
show `Downloaded` next to the name. Otis then starts `llama-server` on `127.0.0.1` with `--jinja` and without llama.cpp
`--tools`. Chat then uses the same OpenAI-compatible SSE path as the hosted providers, without Fireworks-only `service_tier` or
`reasoning_effort` fields. Otis tools remain in the local runtime. `OTIS_LLAMA_SERVER` overrides the bundled binary.
llama.cpp's native fitter is authoritative at startup. Otis passes 1 GiB of fit headroom per GPU, including Apple
unified memory, or the system-memory headroom for the CPU backend, then reads `/props` and persists the context actually
loaded. Layers that do not fit in discrete GPU memory remain in system RAM. Otis also removes inherited `LLAMA_ARG_*`
variables from the child environment so a separate llama.cpp configuration cannot silently alter its managed server.
Before marking a newly started model ready, Otis sends a private, tool-free streaming generation check with an
8-token output limit at the model's lowest documented thinking setting, and a two-minute timeout (ten minutes when
layers are offloaded to the CPU or the backend is CPU). The check requires text or reasoning and a completed response;
reaching the probe's token limit is valid. Failure stops that process and leaves selection uncommitted. Cancellation
and process exit abort the check. Reusing an already-ready process does not repeat it. This checks basic generation,
not full-context memory capacity, and never runs against user-managed oMLX or PAIR endpoints.
When cached GGUFs exist, Settings exposes a second-level local-model deletion list. It only targets files in Otis'
model cache, stops Otis' server before deleting the active or final model, and clears an active selection before
offering the model picker again. Inactive model deletion does not interrupt a different active local model.
Quitting the terminal UI (`/exit`, Ctrl+D, or Ctrl+C twice) closes `otis rpc`'s stdin, and the UI waits while the
runtime shuts down, `llama-server` included. Headless `otis exec` awaits that stop in `finally`.

First-run setup offers local and hosted inference before requesting credentials. Local inference then offers the
existing Otis-managed path and the external PAIR path as separate choices; hosted inference offers the provider list.
The managed route opens the hardware-filtered catalog without a hosted inference API key; the hosted route requests the
chosen provider's key and selects a verified tool-capable default model. Headless `otis exec --model <local-id>` also
does not require a hosted inference API key; `--provider` names the hosted provider of an ad hoc `--model`.
`/settings` can validate and save that key later without replacing the selected local model, connect or reconnect
PAIR, open cached-model deletion when a GGUF is present, choose a color theme, and own the ephemeral debug-mode toggle.

## User-managed server boundary

oMLX and any other OpenAI-compatible engine the user runs are external, user-managed inference, one implementation
with the provider as a parameter (`SERVER_PROVIDERS` in `src/inference/types.ts`). `src/inference/servers.ts`
discovers visible models from `/v1/models` — oMLX adds its status metadata for model type and vision; a custom server
falls back to the model id entered with it when it lists none, and to the entered context limit when it reports
none — and reuses `OpenAICompatibleClient` for streaming, tools, and reasoning replay. Each server's provider identity
and picker keys are separate from PAIR and managed GGUF models; its settings live under its provider id in
`config.json`. Setup, private persistence, and client refresh are coordinated in `src/app`, shared by terminal and
desktop. Credentials never enter catalog or status objects. Startup refreshes the server request limit and vision
metadata; reported limits below 64K are rejected, and unknown context uses the 64K minimum as an unverified policy
budget. Otis never loads or unloads a server's models or controls its process. See
[user-managed servers](local-servers.md) for API details and setup.

## NVIDIA PAIR boundary

PAIR is external, user-managed infrastructure. Otis does not install PAIR, pair nodes together, control engines,
download PAIR models, inspect the PAIR broker, or reproduce its scheduling logic. It connects only to loopback HTTP
endpoints copied from PAIR's Endpoints window. Each proxy exposes the standard OpenAI `/v1/models` and
`/v1/chat/completions` surface for its supported PAIR engine. The Ollama-compatible proxy normally uses port `11434`;
the LM Studio-compatible proxy normally uses `1234`, although PAIR can move either. Otis accepts only `127.0.0.1`,
`localhost`, or `::1`, so it never bypasses PAIR's local ingress boundary by addressing another cluster node directly.

Model discovery uses only PAIR's cluster-aggregated Ollama `/api/tags` and LM Studio `/v1/models` routes. Each
configured field has a known engine, so Otis sends one request to its corresponding inventory route instead of probing
routes to infer the engine. Otis consumes the exact context, quantization, and capabilities currently reported in an
aggregate Ollama record. It does not query LM Studio's native `/api/v1/models` route because PAIR forwards that route to
one scheduled node rather than aggregating it; LM Studio metadata therefore remains unavailable when `/v1/models`
contains only model IDs. The picker labels reported architecture limits as `model max`; they are neither persisted nor
used for compaction. Missing metadata remains `Context unavailable` and `Quant unavailable`. Engine plus model ID is
the stable selection identity, but every PAIR model appears under one NVIDIA PAIR section in the shared model picker.
Local agent use requires at least 65,536 tokens (64K), with no token-entry fields in setup. Otis uses that minimum
as its policy budget while the serving limit is unknown; selection does not verify the routed allocation. An
input-overflow error reporting a smaller serving limit stops with a configuration error, while other explicit
overflows allow bounded compaction retries. The fallback and error limits never become persisted cluster metadata.
Duplicate model IDs on the Ollama and LM Studio routes remain independently selectable.

Selection is transactional but does not send a preflight inference request. Otis creates the engine's client,
stops an active Otis-managed local runtime, saves the endpoint and model selection to private settings, and
activates the prepared selection. A preparation or persistence failure leaves the previous selection and runtime
intact. Actual turns use Otis' local tool definitions, validation, permission policy, and execution; llama.cpp's
built-in `--tools` is still not used. A model that cannot produce compatible tool calls reports that limitation during
the conversation instead of being probed during selection.

Ollama inference uses its native `/api/chat` route with history truncation and context shifting disabled. The native
adapter preserves thinking, tool IDs and arguments, tool results, images, and usage. LM Studio inference retains the
OpenAI-compatible route. Both direct servers and PAIR proxies use the same automatic compaction policy; Otis
does not probe node-local metadata to infer routing or context allocations.

PAIR receives one complete inference request and routes it to one eligible engine. It does not split a request across
machines, and it is not a subagent or orchestration layer. The OpenAI-compatible endpoint is deliberately transparent,
so a PAIR proxy and a native compatible server cannot be distinguished through this API alone. Blank endpoint setup
is avoided: setup presents separate Ollama and LM Studio fields pre-filled with the standard ports, then probes both
independently. Copying the addresses from PAIR is the reliable way to select cluster routing when either proxy moves.
Selecting PAIR stops only an Otis-managed `llama-server`, if one is active. Selecting a managed-local model later starts
the original Otis process again. Every verified PAIR endpoint remains available in the shared picker when the active
provider changes; the persisted selected engine resolves its endpoint from the engine-keyed endpoint map.

## Web boundary

Web search and page reading call Exa's MCP directly from the local runtime, and Parallel's Search MCP when Exa
fails. Both run on their keyless free tiers: Otis sends neither service a key. Requests POST JSON-RPC
`tools/call` to `https://mcp.exa.ai/mcp`, or `https://mcp.parallel.ai/mcp`.

Otis keeps its own `web_search` and `web_read` tools. Exa gets `web_search_exa` with the search queries joined into
one `query` and the objective, or `web_fetch_exa` for up to 25,000 characters of the page; its plain-text answer is
parsed into the same results Parallel's give, each page from the Title line that begins it, its header lines read
only from before its content. Exa receives no model name or session. When Exa fails, including when it finds no
results or cannot read the page, the same request goes to Parallel's `web_search` or `web_fetch`. A refusal for Exa's rate limit (HTTP 429, or an error that
names a rate limit) rests Exa for ten minutes, so Parallel serves without each request first being refused; if
Parallel fails too, the tool error names both failures. For Parallel, `session_id` is omitted on a conversation's
first web call and reused from Parallel's response across the session, and an Exa answer leaves it as it was.
`client_model` is the selected inference model.

Hosted provider keys are not written to sessions, transcripts, tool results, or usage events. Environment values override
saved values without being copied into `config.json`. Keys entered through setup are written atomically to the
platform user-config directory; on macOS and Linux, that directory is mode `0700` and `config.json` is mode `0600`.
This location is separate from the Otis executable, and the updater replaces only that executable.

## Tool calls

The runtime validates provider-native structured tool calls, evaluates every call through a centralized permission
policy, executes approved tools in the local workspace, and appends bounded results to the conversation. The policy
normalizes each call to a tool and resource, merges private user policy with restrictive project policy and temporary
CLI rules, and resolves matching rules deny-first. An `ask` result is sent to the shared approval queue, which the terminal UI
and the desktop show, or denied in non-interactive execution. Current tools cover skill loading, web search, web reading, file reading, file search, file
creation, exact text edits, native document edits, shell commands, and subagent delegation. Web tools call
Exa and Parallel directly; local file and shell tools never pass through a remote Otis service.

The `agent` tool runs a nested, read-only agent loop inside the same process. The child shares the parent's inference
client, workspace, permission policy, approval handler, usage sink, and abort signal, but starts from a fresh history
that contains only the delegated brief. Its tool set is the read-only subset of the parent's tools: file reading and
search, web search and reading, and skill loading. It never receives `write`, `edit`, `edit_document`, `document`, `save_attachment`, `bash`, or
`agent`, so a subagent cannot mutate the workspace or delegate again. Agent runs have no fixed step cap. Only the child's final
assistant text reaches the parent; its own text, reasoning, and context accounting stay private.

Subagents run in the background. The `agent` call returns at once ("Subagent started…") and the parent keeps
streaming and using tools; child events are forwarded into the parent's event stream whenever the parent awaits a
model step, a tool, an approval, or compaction. A finished subagent's report is delivered to the parent as a user
message (`[Subagent report: <title>]`, or `[Subagent failed: <title>]`) before its next model request, exactly once;
the transcript projector skips those messages on replay since the subagent trace already shows them, along with the
`[Coworker …]` ones sessions saved before the rename. A turn whose model reply has no tool calls does not end while a
subagent is still working or unreported: the loop waits for a report, delivers it, and lets the model continue,
keeping steering open meanwhile. `wait_subagents` blocks until every subagent has settled and returns the undelivered
reports as its tool output, for the case where the next step needs them. The parent's and children's approval requests share one serialized chain; aborting the parent aborts its
children, and a parent that finishes or fails cancels any still running.

The `agent` and `wait_subagents` tools and their system-prompt guidance are offered only for hosted models, NVIDIA
PAIR clusters, and oMLX, which can serve several requests at once. Otis' managed `llama-server` runs a single slot, so
local models receive the catalog without them; headless `--tools` can narrow a provider's catalog but never widen it.

Adjacent `agent` calls in one model response run concurrently, and their results are appended in the model's order.
Every other tool call still runs one at a time so workspace mutations stay ordered. The approval surface accepts one
request at a time, so concurrent children take turns when a rule requires approval.

Every child event surfaces through the parent's event stream wrapped in a `subagent` envelope that names the
delegating call and the run's title. The parent's own conversation still receives only the final report, but the
interface can show the whole run. The desktop lists the session's runs in its delegated-runs rail, whose visibility is
saved locally, and opens a run's full trace from it; the terminal UI shows each delegation as a line of tool activity.
Headless JSONL emits the envelope as `subagent` events with the inner public event,
and plain output indents a child's tool lines beneath the delegation. Each run persists in the turn event as a
subagent record with its title, status, messages, tool cards, and duration, validated against an `agent` tool call in
the turn, so a resumed session can still open every trace; compaction keeps only the records whose delegating call
survives.

Interactive use starts in `auto` mode unless private user configuration selects another mode; Shift+Tab in the
terminal UI switches between `ask` and `auto`. Headless execution keeps its
fail-closed `dontAsk` default and requires `--auto` or an explicitly configured auto mode for unmatched mutations.

Shell resources are currently matched against the complete command string. Patterns are anchored and Otis does not
split compound commands at shell control operators for deny matching. For example, `bash(rm -rf *)` matches a command
that begins with `rm -rf`, but does not match `cd /tmp && rm -rf x`. Allow-rule wildcards cannot cross shell control
operators, but explicit deny rules in permissive modes should use a broader pattern when compound commands must be
covered. Per-command-segment policy evaluation is a future hardening boundary.

## Agent Skills

Interactive and headless execution share one Agent Skills catalog. Otis discovers global skills under
`~/.agents/skills` and project skills under `.agents/skills` at each ancestor of the working directory. Sources are
applied after embedded first-party skills, then global-first and root-first, with the nearest project definition winning on duplicate names. Every discovered
`SKILL.md` is parsed as YAML plus Markdown and validated against the portable name and description constraints before
inference begins. The prompt offers only skills without `disable-model-invocation`; a `/name` the user types becomes a
`skill` content part of the user message, which providers serialize as the skill's instructions and transcripts show
as the command.

The first-party document skill embeds its instructions and helper resources as text in both release formats. Discovery
advertises metadata only. The first resource read materializes the bundle in a private directory keyed by its content
digest, using atomic no-clobber files and checking existing resources against the embedded content. Resource access
rejects traversal, symlinked cache directories, and modified scripts. No provider key or document content is placed in
this helper cache. Dependencies are separate from Otis's Bun runtime and installed only through normal shell actions.

The provider-independent `otis skills` command manages optional Git-backed sources without the terminal UI or
inference. Each source has a private checkout under the platform local-data directory and an atomic manifest recording
the skill activations it owns. Install validates the complete source before creating activation symlinks under
`~/.agents/skills`; collisions fail without replacing existing content. Update permits fast-forward-only pulls and
rolls the checkout, links, and manifest back if validation or activation fails. Remove first verifies ownership and
never deletes an activation replaced by another process. A process lock serializes lifecycle operations, and provider
credentials are removed from the environment of Git subprocesses.

Prompt assembly advertises only validated names and descriptions. The `skill` structured tool loads the full
instructions or a requested text resource on demand, preserving progressive disclosure and allowing global skills to
work without expanding the workspace file tool's sandbox. Canonical-path checks keep resource reads inside the chosen
skill even through symlinks. Arbitrary skill script execution remains a normal `bash` call and therefore passes through the same
permission policy as any other command; skill metadata cannot pre-approve tools. If tool selection disables `skill`,
skill metadata is not advertised to the model.

## Sessions and local statistics

The agent checks context before every model request, including requests within a tool loop and after steering input.
The trigger reserves output room from the serving context: at least 20%, raised to 16K tokens when the selected or
default thinking level is high or above (8K otherwise), and capped at 250,000 tokens. Hosted and managed-local models
use their serving context, oMLX uses its reported request limit (64K policy budget if unavailable), and Ollama/LM
Studio/PAIR use the 64K local-agent minimum as their working budget. Unknown hosted context is treated as a 128K
window, and a hosted selection saved without a context length is refreshed from the catalog on connect. Summary
requests ask for the model's minimal reasoning, leave headroom for the summary itself, and instruct the summarizer to
replace credentials seen in tool output with `[redacted]`. `/compact` reports "Nothing to compact yet." when the
summarizable history is no larger than the summary cap, without sending a request.

Every inference client aborts a stream that delivers no bytes for an idle interval (5 minutes hosted, 10 minutes
local) with an error naming the interval; the interval resets on each chunk and also guards token counting. Context
window labels use one rule: exact thousands print as decimal K, exact multiples of 1024 as binary K, and anything else
is rounded to the nearest 1024 and marked with `~`.
A completed task waits until the next request before compacting.

The runtime and context meter share one estimator, including the assembled system prompt, tool definitions, native
reasoning, and tool history. It rates each UTF-16 code unit by class—letters, whitespace, punctuation, digits, CJK,
other non-ASCII—with rates fitted by least squares to the Qwen2, Llama 3, and LFM2.5 tokenizers over a corpus of
prose, TypeScript, JSON tool output, CJK text, and a diff, plus five tokens of chat-template framing per message;
each class lands within 15% of every reference tokenizer where a flat four characters per token undercounted JSON by
a fifth and CJK by two thirds. An image costs 85 tokens plus 170 per 512px tile after scaling its long side to
2048px and its short side to 768px, with dimensions read from the PNG, JPEG, GIF, or BMP header and a size-based
square when the header is unreadable. During an active run, the last request's reported prompt and completion usage
informs context checks, with estimates for newly added content. New turns, reopened sessions, and freshly compacted
history use these estimates until the next response reports usage. Token accounting adds no metadata to chat
messages.

Compaction reserves the fixed prompt, tools, and unanswered input first, then targets half of the remaining trigger
budget. It retains a bounded suffix of complete tool exchanges and preserves unanswered user messages. Summary
instructions reflect the available space, up to 2,000 tokens. Summarization uses its own system instructions with no tools; historical conversation is
input data rather than an instruction to continue working. A summary must include non-empty Goal, Progress, and Next
Steps sections, reduce context, fit the target, and finish without requesting tools or reporting an incomplete finish.
Oversized histories are summarized in bounded chunks using those same instructions. Explicit input-overflow errors
can trigger bounded compaction retries before any response output; summary chunks also shrink on overflow. Memory,
authentication, and unrelated request errors do not trigger compaction. Local serving limits reported below the 64K
minimum stop with a configuration error instead of shrinking history to fit an unsupported window. A failed summary
leaves history unchanged.

An active-turn compaction saves a `compacted` checkpoint before inference continues. Its prompt ID associates later
completion or interruption with the continuation; its admission sequence and consumed steering count preserve queued
prompts and steering received during summarization. Model context uses the checkpoint plus continuation messages;
visible transcripts preserve the original scrollback and omit internal summaries both live and on session reload.
The active task continues automatically after successful compaction. Compaction usage and child-agent checkpoints
remain separate from the parent's context.

Each session is an append-only JSONL event stream. A completed turn stores model-facing messages separately from local
tool-card metadata, which preserves diffs and activity history without placing UI state into future model requests.
Image and document source bytes are stored inline as base64 in the same private local session stream so resumed turns
preserve native attachments without a second mutable asset store. Document records also retain extracted text and a
SHA-256 source identity; session replay verifies the byte count, canonical base64, hash, MIME-kind relationship, and
bounded extraction metadata. Provider request limits bound each admitted image turn, while document count, source
bytes, extracted text, and PDF page count have independent local limits.
Headless processes take an exclusive lock while resuming a session so concurrent workers cannot append turns with the
same sequence numbers. Ephemeral headless turns bypass session persistence entirely.

## Desktop daemon boundary

The desktop window talks to a `DesktopBackend` (`src/desktop/main/api.ts`): the runtime in the Electron main process,
or an `otis serve` daemon on another machine. Both dispatch through `desktopMethods`, the desktop API by method name
with every payload validated at that boundary, so the IPC layer and the daemon trust a caller only as far as its
arguments check out.

`DesktopRuntime` hosts the routine scheduler, so routines run wherever the runtime lives: in the Electron main
process while the app is open, or on the daemon machine around the clock. A run's runtime closes when it settles
unless it is on screen. Routines are saved in `routines.json` beside `config.json`; a file that fails validation
leaves routines unavailable and the rest of the app untouched.

Quitting the desktop app stops the backend first (the turn, pending writes, and `llama-server`), then exits. On Linux
the app holds logind's shutdown delay lock, so a power-off or reboot waits for that quit. Without it, systemd stops the
app's scope with Chromium's helper processes in it, and Chromium, unable to relaunch its GPU process, aborts with
SIGTRAP. Electron takes the lock only for a `shutdown` listener added after its first `powerMonitor` listener.

`otis serve` (`src/cli/serve.ts`, `src/desktop/serve.ts`) hosts `DesktopRuntime` under Bun and serves it over one
WebSocket per client (`ws`), JSON text frames with bytes as base64 (`src/desktop/wire.ts`). The pairing token rides
the upgrade request as a bearer token; a wrong token is refused at the handshake, so a socket that is not paired
never becomes one and nothing is read from it. The token lives in `serve-token` beside `config.json`, mode `0600`,
generated once. The daemon listens on `127.0.0.1`
unless `--host` names an interface; it does no TLS and no accounts, so it belongs on a private network such as a
tailnet, never on a public address. Clients that disconnect leave sessions running; a pending approval waits for the
next client.

The Electron client (`src/desktop/main/remote.ts`) forwards every call and relays the daemon's event, terminal and
notification streams to the renderer. Window preferences — theme, text size, language, thinking traces, completion
notices, alert sounds, panel visibility and width — and this app's update state stay on the client: the overlay answers those
calls from local settings and stamps them onto every status. Re-emitted statuses take revisions above the daemon's so
the renderer's revision guard keeps accepting. Switching between the in-process runtime and a daemon restarts the
app; a pairing is proven against the daemon before it is saved. The terminal panel is not served over a connection.

## Headless execution

`otis exec` is a one-turn process interface over the same shared application and agent loop the terminal UI drives. Its plain mode
reserves stdout for the final assistant message and sends progress to stderr. JSON mode emits one result object; JSONL
mode emits versioned, Otis-owned events rather than exposing provider stream shapes. The command accepts explicit
working-directory, model, tool-allowlist, timeout, and session policies, making process invocation the
stable boundary for CI and server workers.

Headless execution never prompts. Write, edit, and shell calls are denied by default and require an allow rule, a
configured auto default, or the explicit `--auto` policy. Explicit deny rules remain effective in auto mode. This
approval policy is separate from OS sandboxing; a future sandbox can be added at the tool-executor boundary
without changing command output or session contracts.

Every completed inference request that reports usage adds one validated `usage_recorded` event, with the final count
when a server streams a running one, before the surrounding agent turn, title generation, or compaction operation
continues. Sessions written by earlier releases hold one record per streamed chunk from such servers; readers collapse
consecutive records that look like one request's running count to the last, a heuristic those files cannot improve on. The event carries prompt, completion, and total
tokens, plus the prompt tokens the server reported as reused from its prefix cache when it reports them:
`llama-server`, oMLX, Fireworks, Baseten, Prime Intellect, and vLLM-based servers do, Together only for some models,
and Ollama never. Totals also keep the prompt tokens of the requests that reported a count, so input without cache data
is shown as such rather than as a cache miss. The desktop Usage tab shows uncached input, cached input, input without
cache data, output, and the cache hit rate; the header's context meter opens the same breakdown for the last request
and the current session.

Home-screen totals are calculated across local workspace session directories. Session counts, durations, and activity
streaks are also derived from those local event timestamps. The last 30 days come from the same pass, each day with its
tokens, the messages the user sent by the model that first answered their turn (steering joins the running turn), the
turn's tool calls by activity kind, and skill loads by name, archived calls included; the Usage tab draws them over 7
or 30 days, and the terminal home screen draws the last 28 days of tokens. Nothing new is recorded for these: they are
read from the events already on disk.

The home-screen stats row is absent until at least one provider credential is available. Once visible, every card has
a stable label and displays zero until enough local session data exists to calculate a non-zero value.

The event parser remains backward-compatible with sessions written before local usage events and reasoning trace
identity/timing metadata were introduced.

## Distribution

GitHub Actions verifies and cross-compiles the five supported targets: tarballs for macOS and Linux, a zip for Windows
x64, which Bun compiles for; Windows on Arm runs it through its x64 emulation. Versioned archives, checksums, the
manifest, and both installers (`install.sh`, `install.ps1`) are published as GitHub Release assets. `otis update`
resolves the latest or requested release there, verifies the checksum, lists and extracts a tarball with the system tar
or reads the Windows zip in-process, and then replaces the installed binary. Windows locks a running executable
against overwriting but not renaming, so the current binary moves aside as `.otis-previous.exe`, which the next update
removes. The desktop app looks for the command in `~/.local/bin`, or `%LOCALAPPDATA%\Programs\otis` on Windows, then
on the PATH. The Windows desktop build is an NSIS per-user installer that electron-updater updates in place; the PR
workflow also typechecks and tests on a Windows runner.

The agent's shell tool runs `$SHELL -lc` on POSIX and Git for Windows' bash on Windows, looked up in Git's default
install locations and then on the PATH (never System32's WSL launcher); without it the tool reports what to install.
A timeout or abort ends the whole process group on POSIX and the process tree through `taskkill` on Windows. Managed
skills activate through directory symlinks, junctions on Windows, where creating a symlink needs a privilege.

The Terminal tab's shell runs in the main process behind `node-pty` and keeps the last million characters it printed,
so a renderer reload attaches to the same shell and replays them. The renderer draws it with `ghostty-web`, Ghostty's
terminal core compiled to WebAssembly, loaded on first use. node-pty is the one dependency outside the bundle: its
native binding and spawn helper are real files the kernel must load and exec, so electron-builder rebuilds the
package for the target Electron and architecture and copies it beside the app's resources rather than into the
asar; the main process requires it from there when packaged and from `node_modules` in development. node-pty ships
no prebuilt binaries for Linux, so a Linux checkout needs `python3`, `make` and a C++ compiler for that rebuild, and
Bun's install drops the execute bit on the macOS prebuilt spawn helper, which `postinstall` restores for development.
On Windows the tab opens PowerShell 7 when it is on the PATH, else Windows PowerShell, through ConPTY; the packaged
resources carry node-pty's ConPTY binding and agent beside the binding.
