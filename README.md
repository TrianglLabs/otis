<h1 align="center">
  <picture>
    <source srcset="resources/app-icons/obsidian-dark.png" media="(prefers-color-scheme: dark)">
    <img src="resources/app-icons/obsidian.png" alt="Otis" width="112">
  </picture><br>
  Otis
</h1>

<p align="center">
  <b>A personal AI agent for knowledge work.</b><br>
  Powered by open and frontier models, on your computer or in the cloud.
</p>

<p align="center">
  <a href="https://triangllabs.ai/otis"><b>Download for macOS, Windows and Linux</b></a> ·
  <a href="#install">Terminal install</a> ·
  <a href="#a-session-start-to-finish">Tour</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <a href="https://github.com/TrianglLabs/otis/releases/latest"><img src="https://img.shields.io/github/v/release/TrianglLabs/otis?label=release&color=6b5cff" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-6b5cff" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-6b5cff" alt="macOS, Windows and Linux">
</p>

<p align="center">
  <img src="docs/screens/hero.png" alt="Two Otis sessions side by side, one still working through its edits, with a Word document open in Canvas and more sessions waiting as chips" width="960">
</p>

Otis is an AI agent for research, writing, documents, and code. It sets up a local model for your hardware, or
connects to the models you already run.

- **Local models, without the setup work.** Otis recommends a model for your hardware, downloads it, and runs it
  for you. Add any GGUF from Hugging Face, sized for your computer before it downloads. No account, no telemetry,
  and it works offline.
- **Local or hosted, your call.** Run local models without per-token fees, or use hosted models with your own
  Fireworks AI, Together AI, Baseten, Prime Intellect, River AI, or OpenRouter key. Pick the model. Keep the work.
- **Keeps going when the network drops.** A session on a hosted model switches to your local model or local server,
  even mid-message, and switches back once you're online. Web search steps aside until the web is reachable again.
  Turn it off in Settings.
- **Shows its work.** Thinking, every command, every edit as a diff, and an approval before anything risky. Up to
  four sessions side by side, with documents open beside the conversation.
- **Your history stays yours.** Conversations and saved artifacts live on your disk. Hosted inference and web
  search connect directly to their providers.

## Install

**Desktop app.** [triangllabs.ai/otis](https://triangllabs.ai/otis) or
[GitHub Releases](https://github.com/TrianglLabs/otis/releases/latest). macOS and Linux on arm64 and x64, Windows
on x64. On Linux, mark the AppImage executable and keep it apart from the terminal command, for example at
`~/.local/bin/otis-desktop`; its launcher entry should point there.

**Terminal.** On macOS and Linux:

```sh
curl -fsSL https://github.com/triangllabs/otis/releases/latest/download/install.sh | bash
otis
```

On Windows, in PowerShell:

```powershell
irm https://github.com/triangllabs/otis/releases/latest/download/install.ps1 | iex
otis
```

The command goes to `~/.local/bin` (`%LOCALAPPDATA%\Programs\otis` on Windows). When that folder is not on your
PATH, the installer adds it for new terminals: a marked block in your shell's startup file (`~/.zshrc`, `~/.bashrc`
or on macOS `~/.bash_profile`, or fish's `conf.d/otis.fish`), or your user Path on Windows. Pass `--no-modify-path`
(`-NoModifyPath` in PowerShell) or set `OTIS_NO_MODIFY_PATH=1` to have it print the line instead.

Update an existing CLI installation with `otis update`. On Windows the agent runs its shell commands through
[Git for Windows](https://git-scm.com/download/win), so install that as well; the desktop app's Terminal tab opens
PowerShell.

## A session, start to finish

<table>
  <tr>
    <td width="38%" valign="middle">
      <b>1. Choose where Otis thinks</b><br><br>
      First launch asks one question. <b>Local</b> recommends the best model for your machine, downloads it, and runs
      it through an Otis-managed llama.cpp server, so Otis works offline. Or connect Ollama, LM Studio, oMLX, any
      OpenAI-compatible server you run, or an NVIDIA PAIR cluster you already run. <b>Hosted</b> uses your own
      Fireworks AI, Together AI, Baseten, Prime Intellect, River AI, or OpenRouter key.
    </td>
    <td width="62%"><img src="docs/screens/onboarding.png" alt="First launch: choose Hosted or Local" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>2. Pick up where you left off</b><br><br>
      Home greets you with the composer and what to do next: sessions still working, ones that finished out of
      view, pinned and recent work, and the documents they produced, across every folder. Open one, or just start
      typing. <code>⌘K</code> searches every session by title and content. The switcher at the top flips to your
      projects and routines.
    </td>
    <td><img src="docs/screens/home.png" alt="Home: the Otis mark, the composer, and next steps below it" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>3. Ask, then watch it work</b><br><br>
      Every step is visible: the model's thinking, and its reads, commands, and edits summed up in one line that opens
      to each action and its diff. Otis asks before running a command or touching a file outside the workspace. Steer
      the turn or queue a follow-up while it works, and get the summary, the diff stats, and how full the context is
      when it ends. Select any phrase of an answer and Otis explains it in the margin.
    </td>
    <td><img src="docs/screens/done.png" alt="A finished turn: its reads, edit, and command in one line, the diff, a summary table, and a margin note on a highlighted phrase" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>4. Review your work in Canvas</b><br><br>
      Preview documents beside your conversation, follow edits, and revisit saved versions. PDFs, Word files,
      spreadsheets, slide decks, Markdown, webpages, and Mermaid diagrams each open as a tab, and nothing leaves
      your machine to render.
      A Terminal tab (<code>⌃`</code>) opens your shell in the working folder beside them.
    </td>
    <td><img src="docs/screens/canvas.png" alt="Canvas previewing a PDF beside a conversation that produced several kinds of documents" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>5. Run several sessions at once</b><br><br>
      Sessions keep working when you switch away. Chips above the composer show the ones off screen, with a dot for
      the ones still working. Drag a chip, or a session from <code>⌘K</code>, onto an edge for up to four side by
      side, or onto a card to swap. Open a session from history later and the ones it shared the screen with come
      back beside it, as you placed them. Sessions in one window can work in different folders. Otis notifies you
      when a background session finishes, and can play a sound when a session finishes or waits for approval
      while Otis is not in focus. With Keep awake on (Settings → General) the computer stays out of sleep
      while a session or routine works; displays still sleep.
    </td>
    <td><img src="docs/screens/split.png" alt="Two sessions side by side with the others as chips" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>6. Let it run while you are away</b><br><br>
      A routine is a prompt that runs in a folder on a schedule, daily at a time or every so many minutes, on the
      model you choose. Each run is an ordinary session: watch it live, or open it later; a dot marks one you have
      not looked at. Routines only read unless you let them run tools without asking. Ask for one in chat and Otis
      saves it, after asking you first. They run while the app is open, or around the clock under
      <code>otis serve</code>.
    </td>
    <td><img src="docs/screens/routines.png" alt="Routines: a list of scheduled prompts with their folder and schedule, New routine first and a pager" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>7. Pick the model. Keep the work.</b><br><br>
      One picker holds every model Otis can reach: managed local models with their memory needs, models on your own
      servers, and hosted ones. The star marks the local model that fits this computer best.
    </td>
    <td><img src="docs/screens/picker.png" alt="The model picker on its Local section: downloaded and recommended models with their context, quantization, and memory, the best fit starred" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>8. Bring any GGUF from Hugging Face</b><br><br>
      Discover, in Settings → Models or <code>/hub</code> in the terminal, recommends models that would run on
      this computer and use tools, shows what is trending, and searches Hugging Face, flagging what would not fit.
      Open one and Otis reads each quantization's header before anything downloads, shows the memory it needs
      at a usable context, marks the best fit, and holds back the ones this computer cannot run. When a model needs
      a newer llama.cpp, update it under Settings → Inference, or go back to the tested version.
    </td>
    <td><img src="docs/screens/models.png" alt="Settings → Models → Discover: three models recommended for this computer as tiles, and the models trending on Hugging Face, those too large for it dimmed" width="100%"></td>
  </tr>
  <tr>
    <td valign="middle">
      <b>9. Pick up in the terminal, or run it from scripts</b><br><br>
      Work in the desktop app, pick up in the terminal, or run tasks from scripts with the same agent and local
      sessions. <code>otis exec</code> runs a turn headlessly for scripts and CI, with plain, JSON, or streaming
      JSONL output.
    </td>
    <td><img src="docs/otis-cli.png" alt="The Otis terminal interface: the braille mark and activity chart, a finished turn with an inline diff and summary table, and the composer" width="100%"></td>
  </tr>
</table>

```sh
otis exec "Explain this repository"
otis exec --continue --auto "Run the tests and fix the failure"
otis exec --file requirements.pdf --file notes.docx "Compare these documents"
```

## How it works

```txt
Desktop app / terminal UI / headless CLI
  └─ Otis shared application runtime
      ├─ Conversation lifecycle, tools, permissions, and subagents
      ├─ Private local configuration, sessions, diffs, and stats
      ├─ llama.cpp ── Otis-managed local GGUF inference
      ├─ NVIDIA PAIR ── routing across your local AI cluster
      ├─ oMLX · any OpenAI-compatible server ── user-managed inference on loopback
      ├─ Fireworks AI · Together AI · Baseten · Prime Intellect · River AI · OpenRouter ── hosted inference and model discovery
      └─ Exa MCP · Parallel Search MCP ── keyless web search and page reading
```

## Routines

The home screen's Routines tab holds prompts that run on a schedule in a folder of your choice, daily at a time or
every so many minutes, without you at the keyboard. Each run is an ordinary session, on the current model or one you
pick for the routine: it shows up in the session strip while it works, where you can watch it or step in, and stays
in history afterwards. A routine only reads
unless you let it run tools without asking. Routines run while the desktop app is open, or around the clock on a
machine that runs `otis serve`; the terminal can save and list them through the `routines` tool but does not run
them. You can also ask in chat: "run the test suite here every night at two" and Otis saves the routine, after asking
you first. The model cannot grant a routine tools without asking; that switch is yours, in the editor.

## Projects

Every folder you open is a project. The home screen's Projects tab lists them, pinned ones first, with their
sessions and last activity, four to a page under New project; hover a row for its pin. A project page lets you name
it, start a session in it, and write instructions that Otis reads at the start of every session in that folder, after
the folder's own AGENTS.md. The instructions live in Otis' data folder beside the project's sessions, so a folder that
is not a repository, or one you do not want to add files to, still gets them. The name shows wherever the folder is
named: the palette, Home, and the header. A session can be pinned too, from its ⌘K menu; Home lists pinned sessions
right after the ones that need you.

A conversation can branch. In the desktop app, hover a message you sent and choose "New session from here", or
right-click a session in the ⌘K palette and choose "Duplicate session"; in the terminal, `/fork` branches the current
session at its end. The branch is a new session in the same folder that holds the conversation through that turn and
continues from there, while the original keeps its later turns. A branch rewinds the conversation, not the folder: files
the original went on to change are as it left them.

## Work on another machine

A machine that stays on can serve its Otis runtime to the desktop app on your other devices. In the app on that
machine, Settings → General → Server → Let your other devices connect turns serving on, picks the network it listens
on (the Tailscale one is preferred when there is one) and shows the addresses and the pairing token to use elsewhere;
the app serves again at every launch until it is turned off. A machine without the app runs the daemon instead:

```sh
otis serve --host <private address>
```

Both host the same runtime the desktop app runs in-process — sessions, models, API keys, skills, memory and
Canvas documents are that machine's. `otis serve` prints the addresses it is reachable at (the Tailscale one among
them) and the pairing token, created once and shared with the app's switch. On the other device, Settings → General →
Server takes the address and the token; the app restarts onto the host and shows which one it is working on.
Switching back to this machine keeps the pairing, so reconnecting later needs no token, just Connect.
Appearance settings stay with the window. The daemon listens on loopback unless `--host` names an interface; reach it
over a private network such as Tailscale rather than exposing it to the internet. A client that disconnects leaves
the daemon's work running. The terminal panel is not available over a connection yet. Both ends must run the same
Otis version: a daemon on another one is refused with the version it runs and the command that updates it. The
connect form shows how to install Otis on the other machine, and the app keeps the `otis` command installed on
its own machine on its version after each update.

## Other agents on the same machine

Otis reads what other agents already keep, in place: a folder without `AGENTS.md` is read through its `CLAUDE.md`,
`GEMINI.md`, `.github/copilot-instructions.md` or Cursor rules, and skills in `.claude/skills`, `.cursor/skills`,
`.gemini/skills` and `.github/skills` load beside `.agents/skills`, with the same at home for Claude Code, Cursor,
Gemini CLI and GitHub Copilot. Settings → Extensions → Import turns that off. The same page imports what the fallback
cannot read live: Claude Code's, Codex's and Gemini CLI's global
instruction files into `~/AGENTS.md` under a heading per agent, and their memory into Otis' memory as facts, Claude
Code's for the current folder and the others' everywhere, with credentials and personal details stripped. You pick
each item and nothing changes on the other agent's side.

## Models

**Managed local.** Setup opens a hardware-aware catalog, downloads a curated, checksum-verified GGUF, and runs it
through an Otis-managed `llama-server` on `127.0.0.1`. For a good experience use Apple silicon with at least 24 GB
of unified memory, or Linux or Windows with at least 24 GB of RAM; compatible NVIDIA GPUs use CUDA and other GPUs use
Vulkan. See [managed local inference](docs/local-inference.md).

**From Hugging Face.** Settings → Models → Discover, or `/hub` in the terminal, recommends GGUF models that would
run on this computer and use tools, lists what is trending, and searches Hugging Face. A repository that likely would
not fit says so, and opening one sizes every quantization exactly before anything downloads: the context it
would run at and the memory it takes, whether it spills onto the CPU, or that it does not fit. Downloads are
pinned to the repository's commit and checksums and appear in the picker beside the curated ones; when the
repository later changes a downloaded model's files, Library offers the update. Otis runs the
llama.cpp build it was tested with; when a new model needs a newer one, Settings → Inference moves to the newest
upstream build, verified against GitHub's checksum, or back, and can keep llama.cpp up to date on its own.

**Local servers.** Connect Ollama or LM Studio through [NVIDIA PAIR](docs/nvidia-pair.md), which routes each request
to an eligible computer in your cluster, an [oMLX](docs/local-servers.md) server on Apple silicon, or
[any OpenAI-compatible server](docs/local-servers.md) you run — vLLM, llama.cpp, NInfer, your own.

**Hosted.** [Fireworks](https://app.fireworks.ai/api-keys), [Together AI](https://api.together.ai/settings/projects/~current/api-keys),
[Baseten](https://app.baseten.co/settings/api_keys), [Prime Intellect](https://app.primeintellect.ai/dashboard/tokens),
[River AI](https://console.river.ai/keys), or [OpenRouter](https://openrouter.ai/settings/keys) with your own API key,
entered during setup, from `/settings`, or from the environment. OpenRouter adds frontier models such as Claude, GPT,
and Gemini; Otis lists and routes to only its zero-data-retention endpoints:

```sh
export FIREWORKS_API_KEY=fw_your_key   # or TOGETHER_API_KEY, BASETEN_API_KEY, PRIME_API_KEY, RIVER_API_KEY, OPENROUTER_API_KEY
export PRIME_TEAM_ID=team_id           # optional: bill Prime Intellect to a team wallet
otis
```

Each provider you add gets its own section in `/model`; type to search the list. Favorite a model with
Ctrl+F in the terminal or its heart on desktop to list it under Favorites on top.

`/model` in the terminal, or the model chip in the desktop composer, switches between all of them.

## Terminal commands

| Command | Action |
| --- | --- |
| `/new` | Start a new session |
| `/history` | Browse, open, or delete local sessions |
| `/fork` | Branch this session into a new one that continues from here |
| `/model` | Choose a managed-local, local-server, or hosted model; Ctrl+X twice deletes a local one |
| `/connect` | Add a hosted provider's API key or connect a local model server |
| `/hub [search or link]` | GGUF models recommended for this computer and trending on Hugging Face, or a search; see each quantization's fit and add one |
| `/queue <prompt>` | Run a follow-up after the current turn instead of steering it |
| `/copy` | Copy the last answer to the clipboard |
| `/effort` | Set the local model's thinking effort |
| `/agents` | Read a delegated run's whole trace |
| `/locate <path>` | Point this session at its moved folder |
| `/compact [instructions]` | Summarize older conversation and free context |
| `/thinking` | Toggle model-provided thinking traces |
| `/settings` | Theme, models shown in the picker, llama.cpp updates, permissions, notifications, keep awake, offline fallback |
| `/skills` | List loaded Agent Skills; install, update, or remove Git collections |
| `/memory` | See what Otis remembers for this workspace; add or forget a fact |
| `/feedback` | Open an email to the developer in your email app, with your Otis version and system filled in |
| `/exit` | Exit Otis |

The desktop app has the same under Settings → Inference (providers and llama.cpp) and Settings → Models (a switch
per model, Hugging Face, and a comparison of hosted models by benchmark score and price). Settings → Usage shows token usage by day
and model, and messages, tool calls, and skills over the last 7 or 30 days. Settings → General has Send feedback.

| Control | Action |
| --- | --- |
| `Tab` | Toggle automatic execution and permission prompts |
| `Esc` | Interrupt the active model turn |
| `Ctrl+C` | Exit |

Drag text files, PDFs, DOCX documents, or images into the terminal or the desktop composer to attach them to the
next message; in the terminal, Ctrl+V attaches an image on the clipboard. Only image attachments need a vision model.

## Documents and artifacts

Otis reads PDF and Word files from their original bytes, edits DOCX text in place without flattening the document,
fills PDF forms, and generates new PDF and Word files through the bundled `documents` skill. Finished deliverables
are published as immutable, versioned copies that survive later edits and restore with the session. Publishing a
file outside the workspace always asks for permission for that exact file. See
[document workflows](docs/document-workflows.md) for capabilities and limits.

## Local data and privacy

Otis writes private configuration and append-only sessions to standard platform user directories; set `OTIS_HOME`
to keep everything under one location. A desktop app paired with `otis serve` works on that machine's data; what
crosses the wire is the conversation, Canvas content and settings the window shows, never a provider key. Provider keys are never written to sessions, transcripts, tool results, or
usage records. Managed inference stays on loopback, hosted prompts go directly to the provider you selected (Fireworks
documents Zero Data Retention for open-model inference by default; check the others' data policies), web requests go
directly to Exa, or to Parallel when Exa fails, model downloads and searches go to Hugging Face, llama.cpp builds
come from GitHub, and PAIR owns traffic within your cluster.

Otis keeps a small memory: facts the agent or you save with `remember` land in Otis' data folder, in a `memory/`
folder beside the working folder's sessions or in one for everything that holds everywhere; nothing is written into
your project. Each folder follows the Agent Memory Repo layout: `MEMORY.md` is the entry point, linking the topic
files and holding whatever every session should know, and each fact is one Markdown bullet with the session it came
from and the date. Only `MEMORY.md` goes into the prompt, so the model knows the topics and the cost stays a few
lines; it reads a topic, or searches the facts and your past sessions in every workspace by the words of its query,
only when it calls `recall`. Memory is for the project and your
tooling, not for people: the agent is told not to save personal details, and credentials, email addresses, phone,
card and national-id numbers are stripped from anything saved or recalled. The files are plain Markdown you can edit;
the Extensions settings tab lists and edits them too. Make a memory folder itself a git repository, or clone one your
other agents share into its place, and Otis commits every change there; pushing stays yours. A repository further up,
such as a home directory under version control, is left alone. What `recall` returns goes to whichever model is
answering, so with a hosted model it leaves your machine like the rest of the conversation.

Read [local data and privacy](docs/data-and-privacy.md) for paths and retention, the
[architecture guide](docs/architecture.md) for runtime boundaries, and [SECURITY.md](SECURITY.md) for private
vulnerability reporting.

## Documentation

- [Desktop app and downloads](https://triangllabs.ai/otis) — native macOS, Windows and Linux builds
- [Managed local inference](docs/local-inference.md) — hardware fit, downloads, Hugging Face models, llama.cpp
  updates, context, and model deletion
- [User-managed servers](docs/local-servers.md) — oMLX, NInfer, Strata, and any OpenAI-compatible server: connection,
  keys, model metadata
- [NVIDIA PAIR](docs/nvidia-pair.md) — endpoint setup, routing, inventory, and metadata
- [Headless execution](docs/headless.md) — output formats, limits, sessions, and attachments
- [Document workflows](docs/document-workflows.md) — reading, editing, generating, and publishing documents
- [Agent Skills](docs/agent-skills.md) — authoring, precedence, Git-backed collections, and trust
- [Tool permissions](docs/tool-permissions.md) — modes, rule syntax, and policy precedence
- [Local data and privacy](docs/data-and-privacy.md) — storage, secrets, sessions, and network boundaries
- [Architecture](docs/architecture.md) — implementation ownership and runtime boundaries

## Development

[Bun](https://bun.sh/) is the runtime and package manager; the terminal UI is Rust, built with
[rustup](https://rustup.rs)'s stable toolchain.

```sh
git clone https://github.com/TrianglLabs/otis.git
cd otis
bun install --frozen-lockfile
bun run dev                  # terminal UI, running the runtime from source
bun run dev:desktop          # Otis Dev, alongside the installed app
bun run dev:desktop:refresh  # the same, first bringing over newer history from the installed app
bun run dev:demo             # the desktop app with simulated sessions, for UI work
```

Desktop development uses a separate `otis-dev` profile that imports your installed configuration and history
(sessions, published documents, and memory) on first launch and reuses complete model downloads; later changes are
independent. The import only reads the installed profile. A refresh copies history the dev profile lacks and extends
copies that are still untouched earlier versions of the installed ones, so sessions continued in development are
kept; it never deletes anything. `OTIS_DEV_USER_DATA` overrides the profile location and `OTIS_HOME` overrides Otis's
data location; either starts the profile empty, without importing. The demo's runtime keeps an empty `otis-demo`
profile, so it never loads a model, runs routines, or serves beside the installed app. Read [CONTRIBUTING.md](CONTRIBUTING.md) for source
boundaries, testing guidance, and the verification checklist.

## License

Otis is released under the [MIT License](LICENSE). Copyright © 2026 Triangl Labs, Inc.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled third-party license notices.

### Trademarks and forks

The MIT License covers the code only. It grants no rights to the Otis name, logo, cube mark, or application icons,
which belong to Triangl Labs, Inc. You are welcome to fork Otis, but a fork you publish must use its own name and
icons, and must say plainly that it is unofficial and not affiliated with or endorsed by Triangl Labs, Inc.
Presenting a project as official Otis is not allowed. See [TRADEMARK.md](TRADEMARK.md) for the full policy.
