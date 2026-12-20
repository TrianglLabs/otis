# Managed local inference

Otis can download and run a curated GGUF model on the same computer as the terminal interface. This path is managed
entirely by Otis and does not require a Fireworks API key, Ollama, LM Studio, or NVIDIA PAIR.

## Requirements

Managed local inference supports macOS and Linux on arm64 and x64, and Windows on x64 and arm64. For a good
experience, use:

- Apple silicon with at least 24 GB of unified memory; or
- Linux or Windows with at least 24 GB of RAM. A CUDA- or Vulkan-capable GPU improves speed, and 16 GB or more of VRAM
  is recommended.

CPU-only inference remains available on supported systems, but it is slower. On Linux and Windows, llama.cpp can split
a model between GPU memory and system RAM, so the complete model does not need to fit in VRAM. Integrated graphics (AMD
APUs such as Strix Halo, Intel iGPUs) share system RAM and are budgeted from it, like Apple unified memory; Intel iGPUs
use the CPU recommendation order. Windows reads each display adapter's dedicated memory from its driver record and
takes an AMD or Intel adapter with at most 4 GiB as integrated; other vendors' adapters, such as a Windows on Arm
machine's Qualcomm graphics, stay on the CPU. `CUDA_VISIBLE_DEVICES` (indexes or UUIDs) limits which NVIDIA GPUs are budgeted. MIG
partitions are budgeted individually when their memory is readable, otherwise the whole GPU is budgeted with a note.
Inside a container, the cgroup memory limit caps the host memory Otis budgets.

On unsupported platforms, managed models appear unavailable before any download begins.

## Select and download a model

Choose **Local inference → This machine** during setup, or open `/model` later. Otis shows only curated models that can
fit the detected system with at least a 64K context window. An `*` marks a recommended model for the detected hardware.
The terminal and desktop use the same recommendation policy.

Selecting a model downloads:

- an Otis-pinned `llama-server` build for the current platform; and
- a revision-pinned GGUF, or its required split GGUF files, from Hugging Face; and
- for a vision model, its pinned multimodal projector (`mmproj`), from the weights' repository or the model author's,
  which llama-server loads beside the weights so image attachments work.

Ornith 1.5 9B, Gemma 4 12B, 26B A4B and 31B, Qwen3.8 27B, Qwen3.8 Flash Next, Qwen4 35B A3B, Underdog Saluki 27B,
Inkling 2 Mini, Muse Glimmer 1.5 30B, and NemoChonk Nano 95B A7B Preview accept images. The projector counts toward a
model's memory footprint; LFM2.5 2.6B and 24B A2B and GLM-5.3 are text only.

Every model runs on Otis' pinned upstream llama.cpp build. Upstream stopped publishing Intel macOS builds after
`b13171`, so Intel Macs keep that build and are not offered Muse Glimmer 1.5 or NemoChonk, which need newer ones.
CUDA 13.4 machines keep `b11438` (see below) and are not offered those two, Qwen4 35B A3B, or Inkling 2 Mini.

On Linux and Windows, compatible NVIDIA GPUs use the official upstream CUDA builds and their matching CUDA
runtime/cuBLAS libraries. Otis downloads both; installing the CUDA toolkit is not required. The system still needs an
NVIDIA driver and, on Linux, the normal runtime libraries, including OpenMP (`libgomp1` on Ubuntu). Windows builds are
the official zip archives, which Otis unpacks itself: Windows' `tar` cannot open a path whose user name lies outside
the system code page.

CUDA selection requires glibc 2.39 or newer. CUDA 12.8 is available on x64 with NVIDIA driver 570.211.01 or newer and
GPU compute capability 5.0–12.0. CUDA 13.5 is preferred on x64 and arm64 with an R620 (620 or newer) driver and compute
capability 7.5–12.1; an R615 driver (615 to 619) runs CUDA 13.4 from llama.cpp `b11438`, the last release that built
it, instead of v1.0.0. Drivers below 615 do not qualify for a 13.x build: x64 falls back to CUDA 12.8 where its compute
range allows, arm64 to Vulkan. All detected NVIDIA GPUs must be compatible with the selected build. Unknown or incompatible
configurations keep Vulkan, as do AMD and Intel GPUs. Otis also checks that the downloaded CUDA server can see a CUDA
device before loading a model; if it cannot, it uses Vulkan.

Windows has no glibc gate. CUDA 13.5 and 13.4 apply as on Linux, on x64 and arm64 with an R620 or R615 driver and compute
capability 7.5–12.1; RTX Spark's Windows driver, 616.41, runs 13.4. Below that, x64 uses CUDA 12.4 with driver 551.61 or newer and compute capability 5.0–9.0, the kernels that
build ships; an RTX 50 series card on an older driver therefore runs Vulkan until the driver is updated.

Otis also retries with Vulkan if the CUDA server exits during model loading with a recognizable CUDA backend
error. Fallback runs strictly CUDA, then Vulkan, then the CPU build: when Vulkan reports no device or exits with a
recognizable Vulkan error, Otis loads the model on the pinned CPU runtime and reports why, including the CUDA and
Vulkan causes. The notice appears in the transcript, in both the terminal and the desktop. Download or checksum
failures, cancellation, and unrelated model errors do not trigger a backend switch. CPU-only machines still use the
CPU runtime directly.

Existing CUDA toolkit and driver installations are left untouched. Libraries stay in Otis's own data directory. For
managed Linux servers and their device checks, Otis puts the bundle first in the child process's library search path,
preserving the remaining paths for system, container, and WSL drivers. It removes inherited library preloads, loader
auditing, and external ggml backend overrides from that child only. The server and its device probe receive only an
allowlist of the parent environment: `PATH`, `HOME`, temporary directories, locale, loader paths (`LD_*`, and `DYLD_*`
on macOS), GPU visibility (`CUDA_*`, `NVIDIA_*`, `GGML_*`, `VK_*`, `MTL_*`), display settings, and on Windows the system
and profile locations its runtime resolves (`SystemRoot`, `USERPROFILE`, `APPDATA`, and the like). Hugging Face tokens
and provider keys never reach the server. On Windows the DLLs beside `llama-server.exe` take precedence by the loader's
own search order, so no path variable is changed. A custom `OTIS_LLAMA_SERVER` retains its loader settings and bypasses
automatic backend selection.

The managed server's output from its last start is kept in `<data>/llama/server.log`; a start that fails on a
machine without a terminal is read there.

After updating Otis, the next managed model load downloads the new runtime when needed. Runtime archives download
to `<data>/llama/downloads` and resume by byte range after an interruption; a verified server archive survives a
failed CUDA companion download and is reused on the retry; one Otis process downloads a given bundle at a time.
Model files download the same way: a connection that drops, ends early, or goes quiet for two minutes is retried
twice more from the bytes that arrived, and only then reported.
Existing GGUF downloads and sessions are retained. CUDA, Vulkan, and CPU bundles can coexist (on Linux and Windows the CPU build installs beside the others),
and obsolete runtime releases are cleaned up after the new runtime is available. Both the terminal and desktop use
this same selection and upgrade path.

Otis records its managed server (`<data>/llama/servers/<pid>.json`, one file per Otis process) while it runs. If
Otis crashes and leaves the server behind, the next model load stops that orphan before starting a new one; a server
whose owning Otis is still running is left alone. Records from the earlier single-file layout are removed. If the server dies during a session, the next request reports its exit code or signal with the last log
lines, and reselecting the model restarts it.

Underdog Saluki 27B is Underdog's 2-bit mixed quantization of Qwen3.8-27B, a 7.9 GB GGUF with Qwen's chat template
and a Q8 vision projector that runs on the upstream runtime. LFM2.5 24B A2B uses Liquid AI's quantization-aware
distillation `Q4_0` GGUF, a 13.6 GB mixture of experts with 2B active parameters that always thinks before answering.
Inkling 2 Mini uses ggml-org's 17.6 GB `IQ4_NL` GGUF of Thinking Machines' looped mixture of experts: layers 6–17 run
three times per token, each pass with its own KV cache, so its 24 layers of weights cache like 48. It is listed but
not recommended for any hardware. Muse Glimmer 1.5 30B uses Meta's own 15.7 GB GGUF, its quantization-aware INT4
weights stored as `Q4_K`; 39 of its 52 layers attend within a 2,048-token window. NemoChonk Nano 95B A7B Preview
uses ggml-org's 53.4 GB `MXFP4` GGUF of Mistral's checkpoint: only 8 of its 40 blocks cache KV, each a 256-wide
key/value head plus the sparse-attention indexer's 128-wide key, so 1M tokens take about 10 GiB.

Managed local models with documented thinking controls show a **Thinking** slider beside the desktop model picker.
The terminal uses `/effort` to list supported values and `/effort medium` (for example) to select one.
Preferences are saved per model in the private local config; `/effort default` or **Use model default** removes the
override. Changes apply to subsequent requests without restarting the model. Controls are unavailable during a turn.
This changes model behavior independently of the thinking-trace visibility setting. The startup generation check and
conversation summaries always use the model's lowest documented thinking setting, whatever the slider says.

Qwen3.8 and Underdog Saluki offer off/low/medium/xhigh, Qwen4 off/low/high/xhigh, and GLM-5.3 and NemoChonk
low/high/max. Inkling 2 Mini and Muse Glimmer 1.5 offer low/medium/high/xhigh, and their lowest setting still reasons;
Inkling's template renders max like xhigh. Ornith and Gemma expose on/off only. LFM2.5 has no documented thinking control and does not
show the slider.
The capability policy lives in `src/inference/local-thinking.ts`; it uses native template controls, not invented token
budgets. Hosted and user-managed servers keep their existing behavior. Token counting uses the same thinking
parameters as inference, and changing effort invalidates the previous observed context count.

Recommendations star the first fitting group of a curated preference order. This is an Otis default that weighs
benchmarks against memory and speed, not a benchmark ranking. When a GPU can hold a whole model—selected weights, a 64K context cache, and runtime buffers, after
llama.cpp's 1 GiB margin per device—the order is GLM-5.3, NemoChonk Nano 95B A7B Preview, Qwen3.8 Flash Next,
Muse Glimmer 1.5 30B, Qwen4 35B A3B, Qwen3.8 27B, LFM2.5 24B A2B, Underdog Saluki 27B, Ornith 1.5 9B / Gemma 4 12B,
then LFM2.5 2.6B. NemoChonk ranks above Flash Next, and Glimmer above Qwen4, because Artificial Analysis'
Intelligence Index scores them higher (33 and 31 against Qwen4's 24 on v5.1, and Mistral's 35.7 against Flash Next's
28.2 on v5.0.2); at 64K the two need about the same memory. A GPU-resident fit does not need host RAM for its layers, so extra
system RAM alone does not promote a larger model and little system RAM does not hide one. Without such a GPU—CPU-only
hosts, GPUs whose VRAM is unreported, and GPUs too small to hold any model whole—generation is bound by host memory
bandwidth, and the order prefers mixtures of experts with few active parameters and small dense models: NemoChonk
Nano 95B A7B Preview, Qwen3.8 Flash Next, Qwen4 35B A3B, LFM2.5 24B A2B / Gemma 4 26B A4B, Ornith 1.5 9B / Gemma 4
12B, then LFM2.5 2.6B. Candidates there must fit host
memory with at least a 64K context, and the star may land on a row that spills layers to the CPU. Models whose 64K
footprint exceeds the GPU budget but fits GPU plus host memory remain selectable, show an estimated 64K context and
a CPU marker (`◐` in the terminal, a chip icon in the desktop), and are not starred while a GPU-resident candidate exists.

Examples with a dedicated GPU:

| Dedicated VRAM | Recommended model |
| --- | --- |
| 4 GiB | NemoChonk Nano 95B A7B Preview when host RAM holds it, else the CPU order |
| 6–8 GiB | LFM2.5 2.6B |
| 12–14 GiB | Ornith 1.5 9B / Gemma 4 12B |
| 15 GiB | Underdog Saluki 27B |
| 16 GiB | LFM2.5 24B A2B |
| 20–48 GiB | Muse Glimmer 1.5 30B |
| 64–256 GiB | NemoChonk Nano 95B A7B Preview |
| 384 GiB and above | GLM-5.3 |

Qwen3.8 Flash Next comes in two packings: an 82 GB IQ3 conversion of the official checkpoint, and Qwen's own Q8
conversion at 163 GB. Both keep its 28.8 GB n-gram table on disk, so the Q8 one holds about 128 GiB at 64K. Otis
downloads it when the applicable memory, dedicated VRAM, unified memory, or host RAM on a CPU-only host, exceeds
128 GiB, so a 192 GiB Mac gets it and a 128 GiB one keeps the IQ3 packing.

On Apple silicon, Metal can wire at most the GPU working set (`recommendedMaxWorkingSetSize`). macOS 15 and earlier
report about two thirds of unified memory up to 36 GiB and three quarters above; macOS 26 and later report 78% (an
M2 Max with 32 GiB and an M4 Max with 36 GiB both measure 78%, rounded up to a 16 KiB page), which Otis applies from
32 GiB up. Otis models that working set, reserves llama.cpp's 1 GiB margin inside it, and stars only models that
hold 64K there; the rest of memory stays with the system. With the default working set:

| Unified memory | Recommended model (macOS 15 and macOS 26 alike) |
| --- | --- |
| 8 GiB | LFM2.5 2.6B |
| 16–18 GiB | Ornith 1.5 9B / Gemma 4 12B |
| 24 GiB | LFM2.5 24B A2B |
| 32–64 GiB | Muse Glimmer 1.5 30B |
| 96–384 GiB | NemoChonk Nano 95B A7B Preview |
| 512 GiB | GLM-5.3 |

The working set can be raised with `sudo sysctl iogpu.wired_limit_mb=<MiB>` (it resets at reboot); Otis reads that
value at startup and budgets against it. Leave the system a few GiB: for example `57344` lets a 64 GiB Mac star
NemoChonk Nano 95B A7B Preview, and `344064` lets a 384 GiB Mac star GLM-5.3.
These are examples, not hard tier boundaries: exact artifact sizes and detected memory determine fit. Smaller systems
fall back to smaller fitting models, and larger systems have no artificial upper cutoff. CPU-only systems follow the
host-bandwidth order above; this is not a throughput guarantee.

Local rows list starred models first, then the rest of the preference order, then the remaining catalog.

Otis checks that the cache volume has room for the remaining bytes before a download starts, counting cached and
partial files, and fails early with the needed and available sizes otherwise. It verifies the pinned size and checksum
of every completed artifact, and shows `Verifying N%` while hashing a cached or resumed file. Interrupted model
downloads resume from a partial file, but the final files must still pass verification. A download lock that its holder stops refreshing expires after a minute, so a crashed download
never blocks the next one. The picker shows download progress and marks cached models as `Downloaded`.
In the desktop picker, a managed model's row carries an info button that opens its card: the author's own account of
what the model is best and worst at, with a link to the model card, and the figures for this machine.

The managed server listens only on `127.0.0.1`. Otis starts it with llama.cpp's Jinja chat-template support and keeps
tool execution in the Otis runtime instead of enabling llama.cpp's built-in tools.

## Add a model from Hugging Face

Beyond the curated list, any public GGUF repository on Hugging Face can be added: from **Settings → Models →
Discover** in the desktop app, or `/hub` in the terminal.

With nothing searched, Discover lists only what the official publishers, ggml-org (llama.cpp's own) and Unsloth,
are converting now, trending first, and only chat models: not ones that draw, transcribe, or embed, nor decision
models, which only score options. It recommends up to three of them for this computer: general models of text, or of
text and images, not ones made for one field (Hugging Face tags MedGemma medical) or that also hear or watch; each
likely to run here on the GPU, with a reported context window of at least 64K and a chat template that takes tools.
It recommends one model per family, the largest of them that fits, so Qwen3.5's 9B would stand for its 4B and 2B.
It skips the releases the curated list covers. A line's release is the first number in its name once sizes are gone:
the curated Qwen4 35B A3B covers every Qwen up to 4, Qwen3.5 included, and Muse Glimmer 1.5 covers the first Muse
Glimmer. A later release of a curated line, a Qwen 5, is recommended. A release the curated list retired counts the
same way: gpt-oss 20B's retirement covers gpt-oss 120B. A listed repository that would
run only partly on the CPU says so, and one too large for this computer is dimmed. Both are estimates from its
parameter count: the size its name states, else Hugging Face's count from a model file it read. To that it adds
about 15% for the context cache and buffers. It counts at Q4_K_M's 4.85 bits a weight to run on the GPU, which
recommendations rely on, and at 4.25 bits, the smallest common 4-bit size (IQ4_XS, MXFP4), to run partly on the CPU.
A search reaches any repository; the publishers above also filter one. `/hub` alone shows the same lists;
`/hub <search or link>` searches.

Open a repository to see each quantization it publishes, sized exactly for this computer before anything downloads:

- the download size, the vision projector included when the repository publishes one;
- the context the fit allows and the memory it takes there, or that it runs only with some layers on the CPU; or
- the memory it needs, when it is more than this computer has. Those cannot be downloaded.

**Best fit** marks the largest quantization that stays on the GPU with at least 64K of context, short of full
precision. A model whose own window is shorter cannot run in Otis, since llama-server serves no more than that
window, so Discover says so instead of listing its quantizations. The figures come from the model's GGUF header,
read by byte range from the smallest quantization, so sizing a repository downloads a few megabytes. Architectures
whose per-layer embedding table llama.cpp reads from disk on demand once it passes 4 GiB are Gemma 4, Qwen4 (with
Qwen3.8 Flash Next), DeepSeek V4.1, and Hunyuan V4 Flash. For those, Discover reads on to the tensor table, a few
tens of megabytes, and leaves the table out of every quantization's memory. A larger quantization stores the table
at least as precisely, so its own table is at least as large, and the estimate errs high. Speculative-decoding
drafts (MTP, DFlash, EAGLE-3, DSpark, LiLiCorr) and importance matrices that ride along in a repository are not
quantizations and never lend their header. The figures use the same estimate as the curated models, described below;
a sliding window whose layers the header does not name is counted as full attention.

Downloading a quantization pins it to the repository's current commit and each file's SHA-256 as Hugging Face lists
it, then downloads and verifies it in the background. Its progress shows on its row in Discover and Library, and in
the terminal's footer; stopping it removes the partial files. Once verified it appears in the model picker like a
curated model. Repository files live under `models/huggingface/<owner>/<name>`. Deleting a downloaded model removes
its files, except those another added model shares, and takes it off the list. A gated or private repository needs
`HF_TOKEN` (or `HUGGING_FACE_HUB_TOKEN`) set to a token that can read it.

### Update a model from Hugging Face

A repository can replace a quantization's files after it was downloaded, as converters do when they fix a chat
template or a tokenizer. Library asks Hugging Face each time it opens: one small request per repository for its
current commit, and when that has moved, the repository read again as opening it reads it. A model whose files
changed shows **Update** there, and its row in Discover reads **Update** instead of Downloaded; in the terminal,
`/hub` marks it "Update available", and choosing it downloads the update. A commit that changes other files offers
nothing.

The update downloads into its own folder beside the old files, which keep serving until every new file is
verified; only then does the model move to the new commit and the old files go. Stopping an update removes only
what it downloaded and keeps the model as it was. Choosing the model while its update downloads loads the version
already here; a model already loaded switches to the new files the next time it loads. On Windows, which cannot
remove a file in use, switch to another model before updating the one loaded.

Models from Hugging Face are the user's choice: Otis does not vet them, and whether one calls tools well is up to
the model. When a repository's chat template takes no tools, Otis says so before it downloads.

## Update llama.cpp

Otis pins and tests one llama.cpp build per release. A model whose architecture that build does not know fails to
load with a message naming the build; **Settings → Inference → llama.cpp** in the desktop app, or the
**llama.cpp** row in the terminal's `/settings`, moves local models to the newest upstream build for this computer
and back to the tested one. Builds come from llama.cpp's GitHub releases, newest first, and only archives GitHub
publishes a SHA-256 digest for are used; the build downloads and verifies before it replaces the running one, and a
local model being served restarts on it. Settings says whether an update is available rather than naming builds;
hover its status for the running one. **Update automatically**, off by default, checks once per run, when a
local model first loads. An Otis release that pins a build past the one chosen goes back to its own.

## Context and memory estimates

For a model that is not running, the picker labels its calculated context as `Est.`. The `memory` figure is the
estimated use: the selected GGUF files, less a per-layer embedding table llama.cpp leaves on disk (Qwen4's 11.5 GB
and Qwen3.8 Flash Next's 28.8 GB n-gram tables), the model's KV cache at that context, and the runtime buffers llama.cpp
reserves for one 512-token micro-batch: an f32 logits slice (`vocab_size` × 512 × 4 bytes), an f16 attention mask
on the host and on the device (2 × context × 512 × 2 bytes), eight widths of activations (8 × `hidden_size` × 512 ×
4 bytes), and a 512 MiB floor for the process. For the catalog that is 0.9 to 1.25 GiB at 64K and up to 2.9 GiB for
GLM-5.3 at its 1M native context; the pinned runtime reports 409 MiB of device and 136 MiB of host compute buffers
for LFM2.5 2.6B at 128K against 538 MiB modeled. A sliding-window cache holds its window plus one micro-batch, in
256-cell steps (1,536 cells for Gemma 4, 2,560 for Muse Glimmer 1.5), as llama.cpp allocates it. llama.cpp reads such a table from disk
through mmap, which it turns off on integrated graphics other than Apple's (an AMD APU or Intel graphics, whose
Vulkan device cannot map files), so there the table counts as resident. Otis separately reserves 15% of
Apple unified memory (at least 3 GiB) or 10% of other system RAM (at least 2 GiB) for the host, and 1 GiB per
GPU—llama.cpp's default `--fit-target`—inside the GPU budget. Unified memory is one pool; Otis does not add it
twice as RAM and VRAM, and a Mac's GPU budget is the Metal working set less that margin. A dedicated GPU holds a
GPU-resident model on its own; a model that spills layers must fit GPU plus host memory. These are capacity estimates
for the whole machine. When it starts a model planned to run wholly on a dedicated GPU, Otis reads what the GPU has
free from llama.cpp itself and does not start it when other programs, such as another Otis, leave too little for its
64K minimum context: llama.cpp would move the rest into system RAM, which it does not check against what is free,
until the system stopped it. A model already planned to spill, integrated graphics, and Macs start as before.

At startup, llama.cpp performs the authoritative fit and chooses the actual context and GPU offload. Otis reads the
loaded context from the server and labels it `loaded` for the active model. On Linux with a discrete GPU, layers that
do not fit in VRAM may remain in system RAM.

This distinction matters: the estimated context helps choose a model before launch, while the loaded context controls
the active session's context meter and compaction behavior.

## Delete downloaded models

When at least one GGUF is cached, delete it from the model catalog: open the catalog from the composer's model chip
in the desktop app, or press Ctrl+X twice on its row in the terminal's `/model`. An added Hugging Face model can be
removed from Settings → Models → Library, and one still downloading is stopped from its row. Otis only deletes files
from its own model cache.

- Deleting an inactive model does not interrupt the active server.
- Deleting the active model stops `llama-server` and clears the selection.
- Deleting the final downloaded model also stops the managed server.

For implementation details, see the [local llama.cpp boundary](architecture.md#local-llamacpp-boundary).
