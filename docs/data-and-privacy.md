# Local data and privacy

Otis is locally controlled. It has no product account, hosted control plane, cloud usage database, telemetry backend,
or synchronization dependency. Configuration, session history, tool activity, diffs, and usage statistics live on the
computer running Otis.

## Storage locations

By default, Otis uses the platform's standard user directories:

| Data | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Configuration | `~/Library/Application Support/otis/config.json` | `~/.config/otis/config.json` | `%APPDATA%\otis\config.json` |
| Sessions and usage | `~/Library/Application Support/otis/` | `~/.local/share/otis/` | `%LOCALAPPDATA%\otis\` |
| Routines | `~/Library/Application Support/otis/routines.json` | `~/.config/otis/routines.json` | `%APPDATA%\otis\routines.json` |
| Managed skill sources | `~/Library/Application Support/otis/skills/` | `~/.local/share/otis/skills/` | `%LOCALAPPDATA%\otis\skills\` |
| Memory that holds everywhere | `~/Library/Application Support/otis/memory/` | `~/.local/share/otis/memory/` | `%LOCALAPPDATA%\otis\memory\` |
| Memory for one workspace | `~/Library/Application Support/otis/sessions/<workspace>/memory/` | `~/.local/share/otis/sessions/<workspace>/memory/` | `%LOCALAPPDATA%\otis\sessions\<workspace>\memory\` |
| Project instructions | `~/Library/Application Support/otis/sessions/<workspace>/instructions.md` | `~/.local/share/otis/sessions/<workspace>/instructions.md` | `%LOCALAPPDATA%\otis\sessions\<workspace>\instructions.md` |
| `otis serve` pairing token | `~/Library/Application Support/otis/serve-token` | `~/.config/otis/serve-token` | `%APPDATA%\otis\serve-token` |

`XDG_CONFIG_HOME` and `XDG_DATA_HOME` are respected on Linux. On Windows, configuration roams with the profile while
sessions, models and runtimes stay in the local profile. Set `OTIS_HOME` to keep all Otis state in one specific
directory.

A memory folder may itself be a git repository: make it one, or clone a repository your other agents share into its
place. Otis then commits each remembered or forgotten fact there and never pushes or pulls, so memory leaves the
machine only through a remote you configured and a push you make. A repository that merely contains the data folder is
left alone.

Configuration is written atomically. On macOS and Linux, its directory uses mode `0700` and `config.json` uses mode
`0600`; on Windows the profile folders carry the user's own access control. State lives outside the executable and
survives `otis update`.

On Omarchy, Otis also keeps one record for the desktop's agents bar panel at
`~/.local/state/omarchy/agents/usage/otis.json` (under `XDG_STATE_HOME` when set). It holds prompt and session
counts, token totals by day and by model name, and whether models ran locally, hosted, or both, derived from local
sessions after each turn. It contains no conversation content or keys and is written only when the `omarchy` state
directory exists.

## Sessions and secrets

Sessions are append-only JSONL event streams. They retain messages, tool cards, diffs, titles, provider-reported token
usage, and attached image or document source data so a resumed conversation preserves its history. Document sources
are stored locally with their extracted text and SHA-256 identity. The original PDF or DOCX bytes are not sent through
the portable model request path; Otis sends the locally extracted text and bounded metadata, including the source
SHA-256 used to distinguish attachments with the same filename, instead. That extracted
content is still part of the hosted prompt when a hosted model is selected.

Canvas previews and exports read workspace files through their resolved path and refuse symlinks that leave the
workspace. A hard link inside the workspace to a file outside it is indistinguishable from an ordinary file and is
read as workspace content; this is a known limitation of path-based checks.

Saving an attachment for editing creates a separate private workspace file under the normal write policy. Bundled
document helpers process files locally and do not call a document API. Installing their optional Python dependencies
uses the Python package index; loading the skill alone performs no installation or network request.

Provider keys are never written to sessions, transcripts, tool results, or usage records. A `FIREWORKS_API_KEY`,
`TOGETHER_API_KEY`, `BASETEN_API_KEY`, `PRIME_API_KEY`, `RIVER_API_KEY`, or `OPENROUTER_API_KEY` environment value overrides the saved key for that provider
without being copied into `config.json`; `PRIME_TEAM_ID` does the same for the Prime Intellect team id, which is sent
only to Prime Intellect as a billing header. Fireworks and Baseten requests carry the session id as an
`x-session-affinity` routing hint, Together requests as `prompt_cache_key`, and OpenRouter requests as `session_id`,
so the conversation keeps hitting the replica that holds its prompt cache; the id is the local session file's name, a creation timestamp plus a random
suffix, and no other provider receives it. The managed `llama-server`
child and its device probe receive an allowlisted environment; Hugging Face tokens and provider keys are never
forwarded to them.

Model-provided thinking is assistant history and is retained in local sessions even when hidden in the UI. Treat it as
potentially sensitive. Visible traces show a short preview while they stream, then print in full in the terminal and
expand on request in the desktop app.

## Network boundaries

- Hosted prompts go directly from Otis to the selected provider (Fireworks, Together AI, Baseten, Prime Intellect,
  River AI, or OpenRouter)
  using the user's key for that provider; a key is sent only to its own provider. Otis shows each provider's
  documented retention as a shield next to it: Fireworks and Baseten state that they keep no prompts or outputs by
  default (service metadata such as token counts may still be recorded); Together AI stores prompts and responses
  until zero data retention is switched on in the organization's privacy settings; Prime Intellect publishes no
  inference retention terms, and its gateway models route to third-party model vendors under Prime Intellect's
  terms. OpenRouter forwards each request to a backend provider; Otis lists only models with a zero-data-retention
  endpoint and asks OpenRouter to route every request to one (`provider: { zdr: true }`), and sends no attribution
  headers. Check each provider's data policy before sending sensitive content.
- While the terminal or desktop app runs, Otis checks whether the hosted providers its sessions use, and Exa's and
  Parallel's MCP endpoints, can be reached: when the machine's network addresses change, when a request cannot get
  through, and every 30 seconds while one cannot. Each check is a `HEAD` request to the provider's public model-list
  URL or to the web service's endpoint, with no key and no conversation content. While neither Exa nor Parallel can
  be reached, models are not offered the web tools. While no provider answers, sessions move to a model on this
  machine until the network returns, unless Local model when offline is switched off. With it on, Otis also downloads, while online, the pinned llama.cpp
  runtime that model needs from the llama.cpp GitHub releases, verified like every runtime download.
- Managed local models download from Hugging Face, and the `llama-server` build from llama.cpp's GitHub releases.
  Opening Settings → Models → Discover or `/hub` reads Hugging Face's public lists of the GGUF repositories two
  publishers, ggml-org and Unsloth, are converting now; a search sends its text, and sizing a repository sends its
  name, plus byte-range reads of a GGUF header (of each part of a split file, for a model whose embedding table
  llama.cpp leaves on disk). `HF_TOKEN`, when set, goes only there. Checking for a newer llama.cpp
  build reads `api.github.com`'s public list of llama.cpp releases, with no key; it happens when Settings →
  Inference or `/settings` shows llama.cpp, or once per run with **Keep llama.cpp up to date** on.
- NVIDIA PAIR traffic goes to a loopback proxy. PAIR owns communication and routing within the user's cluster.
- Web search and page reading go directly to Exa's MCP from the local runtime, on its keyless free tier: the
  objective, the search queries, or the page address, and no model name or session. When Exa fails, the same request
  goes to Parallel's Search MCP, also keyless, with the selected model's name and Parallel's own session id for the
  conversation. Check each service's data policy before searching for something sensitive.
- Managed llama.cpp inference stays on `127.0.0.1`.
- `otis serve` listens on `127.0.0.1` unless `--host` names an interface. A paired desktop app sends it the
  conversation, attachments, Canvas requests and the settings the window shows, and receives sessions, Canvas content
  and status; provider keys never cross the connection (the daemon holds its own). The connection is not encrypted by
  Otis, so use a private network such as a tailnet. The pairing token is saved in the client's `config.json` under
  `remote`, with the same `0600` protection as provider keys, and stays there while the app works on this machine so
  the next connect needs only the Connect button; it never reaches the window.
- Send feedback (Settings → General in the desktop app, `/feedback` in the terminal) opens a draft in the computer's
  own email app, to the developer, with the Otis version and the operating system below room for the message. Otis
  sends nothing itself: the draft goes only if the user sends it, from their own account.

Read the [Fireworks Zero Data Retention policy](https://docs.fireworks.ai/guides/security_compliance/data_handling)
and the data policies of [Together AI](https://www.together.ai/privacy),
[Baseten](https://www.baseten.co/privacy-policy), [Prime Intellect](https://www.primeintellect.ai/privacy-policy), and
[OpenRouter](https://openrouter.ai/docs/guides/features/zdr),
the [architecture guide](architecture.md) for complete runtime boundaries, and [SECURITY.md](../SECURITY.md) for private
vulnerability reporting.
