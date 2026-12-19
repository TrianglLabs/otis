# Otis Agent Instructions

## Product direction

Otis is a general interactive terminal agent, with coding as an important capability. Keep the product centered on the
terminal UI.

Desktop Canvas is for rendered documents, webpages, diagrams, and visual outputs. Plain code, configuration, and
raw text files stay in the main conversation; reading or editing them must not open Canvas. Canvas exports preserve
the original file bytes and selected revision, independently of the preview renderer.

Otis is locally controlled. It has no user accounts, invite codes, hosted control plane, remote profile, cloud usage
database, or cloud synchronization dependency. Hosted inference goes directly to the chosen provider (Fireworks,
Together AI, Baseten, Prime Intellect, River AI, or OpenRouter) with a user-owned API key for that provider.
Local inference runs Otis-managed `llama-server` or connects to a user-managed oMLX server or NVIDIA PAIR proxy on loopback;
PAIR owns its cluster and routes requests across the user's local network. Web search and extraction go directly to
Exa's MCP, and to Parallel's Search MCP when Exa fails, both on their keyless free tiers. `otis serve` runs the
desktop runtime as a daemon on the user's own machine; a desktop app pairs with it over a private network using a
local token. There is no relay, account, or Otis-operated endpoint in between.

## Current technical decisions

- Frontend: the terminal UI in `tui/`, Rust with ratatui and crossterm, drawn inline in the terminal's scrollback and
  matching the desktop's design. It drives the runtime as a client of the desktop API over `otis rpc`
  (newline-delimited wire frames on stdio); the desktop app and `otis serve` reach the same API in process and over a
  WebSocket. Shared application behavior lives in `src/app` for the desktop runtime, headless, and future adapters.
  `src/app` owns conversation lifecycle and model-selection transactions; adapters own screens and rendering.
- Runtime and package manager: TypeScript on Bun. A release `otis` is the Rust UI with the compiled runtime embedded,
  unpacked into the data folder on first run, so every platform still ships one binary.
- Inference: the hosted providers' OpenAI-compatible chat completions (Fireworks, Together AI, Baseten, Prime
  Intellect, River AI, OpenRouter), called directly from the local runtime; local models via either Otis-managed llama.cpp
  `llama-server`, user-managed oMLX, or an NVIDIA PAIR endpoint on loopback.
- Web access: Exa's MCP, then Parallel Search MCP when Exa fails, called directly from the local runtime with no key.
- Models: curated official Hugging Face checkpoints for managed local GGUF, GGUF models the user adds from Hugging
  Face, live user-managed oMLX and PAIR endpoint inventory, plus user-selectable hosted models that are known to
  support tool calling (see the model policy).
- Configuration: private local file, with `FIREWORKS_API_KEY`, `TOGETHER_API_KEY`, `BASETEN_API_KEY`,
  `PRIME_API_KEY`, `RIVER_API_KEY`, and `OPENROUTER_API_KEY` as environment overrides.
- Sessions and usage: append-only local JSONL events.
- Tools: local structured tools plus direct Exa- and Parallel-backed `web_search` and `web_read`.
- Distribution: GitHub Actions and GitHub Releases.
- Remote use: `otis serve` over one WebSocket per client with a pairing token; the client keeps window preferences,
  the daemon owns everything else. Not TLS; private networks only.
- Platforms: macOS and Linux on arm64 and x64, Windows on x64. On Windows the agent's shell tool runs Git for
  Windows' bash (the tool's contract is a POSIX shell), the desktop Terminal tab runs PowerShell, configuration lives
  in `%APPDATA%` and data in `%LOCALAPPDATA%`, and llama.cpp comes from the official Windows zip builds.

Do not introduce a service account, product login, invite flow, telemetry backend, provider-key proxy, Otis-hosted tool
proxy, or other Otis-owned runtime service without an explicit product decision.

## Model policy

Never offer a hosted model whose tool support is not established: Fireworks' public serverless catalog, Prime
Intellect's `/v1/models`, OpenRouter's `/api/v1/models`, and Baseten's `/v1/models` (`supported_features`) mark it per model; Together's and River AI's catalogs
carry no such flag, so Otis offers only the models their function-calling documentation names, and only while their
live `/v1/models` still list them (`CURATED_TOOL_MODELS` in `src/inference/catalog.ts`). Managed-local
catalog entries must use official Hugging Face checkpoints; GGUF files come from the model author when they publish
GGUF, otherwise from ggml-org or a conversion of those official weights. Keep requests portable across supported models.
Users may add GGUF models from any Hugging Face repository (`hf.co/<owner>/<name>:<quant>` ids); they stay out of
the curated catalog and its rules, are the user's to vouch for, tool calling included, and are offered only with a
memory fit computed from their GGUF header before anything downloads. Each is pinned to the repository commit and
the SHA-256 Hugging Face lists per file. Otis runs the llama.cpp build it pins and tests; the user may move to a
newer upstream build, only one whose archive GitHub publishes a SHA-256 digest for, and back.
PAIR models are not part of Otis' curated GGUF catalog; discover them only from PAIR's cluster-aggregated `/api/tags`
and `/v1/models` routes and do not send a preflight inference request before selection. Otis must not install or control
PAIR, its engines, or its cluster. Treat PAIR inventory context as a model-architecture maximum for display only. Never
persist it or use metadata from a route forwarded to one node as cluster-wide model or compaction state.
Otis defaults to the highest reasoning tier Fireworks documents for each known model family; keep that compatibility
policy centralized, and use the provider default when Fireworks has not documented a safe effort value. The other
hosted providers get no `reasoning_effort` or `service_tier` (their defaults apply). OpenRouter offers open and frontier
models alike, but only those with a zero-data-retention endpoint, and every OpenRouter request asks for one
(`provider: { zdr: true }`); send no OpenRouter attribution headers. Avoid other
model-specific reasoning, sampling, or token settings without an explicit capability model. Do not enable llama.cpp
built-in `--tools`; Otis tools stay in the local runtime.

oMLX and custom OpenAI-compatible servers are external, not part of the curated GGUF catalog, and share one
implementation keyed by provider. Discover visible models from `/v1/models`, with oMLX's optional `/v1/models/status`
metadata for model type and vision. Use the reported request context limit, not native architecture metadata, for
compaction; a custom server that reports none uses the limit the user entered, and one that lists no models serves
the model id the user entered. Tool support on a custom server is the user's responsibility, documented, not
Otis' claim. Servers stay on loopback. Otis must not install, start, stop, or manage their models.

Preserve provider-native reasoning and tool-call history when sending later turns, including OpenRouter's
`reasoning_details` blocks, unmodified and in order.

## Privacy and secrets

- Never log, persist in sessions, or place hosted-provider or oMLX API keys in model content. Hugging Face tokens, if present in the
  process environment for Hub downloads, are not written to sessions.
- Keep saved configuration and session files private on supported platforms.
- Do not add telemetry or remote usage reporting.
- Provider tests use fakes and must not access the network or real credentials.

## Editing guidance

- Do not add compatibility layers unless persisted user data or a released interface requires one.
- Keep network transport, persistence, tool execution, and UI rendering in their existing source boundaries.
- Keep reusable conversation, session, and model coordination in `src/app`. `src/app` must not import Electron,
  React, or anything from `src/cli`. The terminal UI reaches the runtime only through the desktop API.
- Add tests that assert real behavior and failure modes. Remove obsolete tests instead of preserving dead product flows.
- Run the relevant tests, typecheck, formatter/linter checks, and release build before declaring work complete.

## Refactoring rules

Adapted from Joseph Suarez's PufferLib refactoring guide. The C and CUDA sections do not apply; everything else does.

Objective: reduce source code length without golfing while preserving behavior, performance, and determinism.
Discard biases against long files or functions.

The refactoring algorithm, in order:

1. Inline every function that is only used once and tighten the former call site.
2. Eliminate defensive checks. Replace complex error handling with plain asserts (a single `throw` on an invariant
   in TypeScript, `assert` or a single raise in Python). Keep error handling that a user, test, or tool result
   observes; remove checks for conditions the type system or callers already guarantee.
3. Reduce deeply nested code by merging and inverting conditionals.
4. Co-optimize multi-consumer functions with their callers.
5. Apply the syntax and style guide as a final pass.

Syntax and style:

- Do not split code into more files. Merge a module into its only consumer when both stay in the same boundary.
- Soft 80-column, hard 100-column limit. Biome, ruff, and rustfmt enforce 100.
- 2-space indents in TypeScript, CSS, and JSON, following the ecosystem norm. Python and Rust stay at 4.
- Single-line guard clauses such as `if (!x) return` are fine. Do not one-line loops or multi-statement branches.
- Do not align continuation lines to an opening paren; the formatter handles this.
- Apply semantic vertical spacing between blocks of code sparingly.
- Tests are important, but their length and code quality are not counted. Rewrite tests freely to exercise
  behavior through the remaining public surface.
- Do not add source complexity or shims for ease of testing.
- Do not block off comments with `---`, `###`, or similar rules.
