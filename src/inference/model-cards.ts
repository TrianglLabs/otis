/**
 * Curated model cards for the managed-local catalog, shown beside the desktop picker. Every claim
 * traces to the author's Hugging Face model card or the author's own published measurements; Otis
 * ranks nothing itself. This module stays free of Node imports so the renderer can read it.
 */
export type LocalModelCard = {
  author: string
  /** One sentence: lineage, size, modality, context. */
  summary: string
  bestAt: readonly string[]
  worstAt: readonly string[]
  /** The author's model card. */
  source: string
}

const HF = "https://huggingface.co/"

export const LOCAL_MODEL_CARDS: Readonly<Record<string, LocalModelCard>> = {
  "ornith-ai/Ornith-1.5-9B": {
    author: "Ornith AI",
    summary:
      "The lightest Ornith 1.5 model: 9B dense weights built for a single GPU, with image input " +
      "and a 256K context.",
    bestAt: [
      "Agentic coding, which Ornith evaluates in the OpenHands and Claude Code harnesses",
      "Tool use inside agent harnesses, measured on Toolathlon and MCP-Atlas",
      "Image input in a 9B footprint",
    ],
    worstAt: [
      "Heavier work, which Ornith's larger 1.5 models exist for; this is the lightest of the family",
      "Thinking is on or off only, with no effort levels",
    ],
    source: `${HF}ornith-ai/Ornith-1.5-9B`,
  },
  "google/gemma-4-12B-it": {
    author: "Google DeepMind",
    summary:
      "12B dense Gemma 4 with text and image input, a 256K context, and Google's own " +
      "quantization-aware 4-bit weights.",
    bestAt: [
      "Coding and agent tasks with native function calling, which Google highlights for Gemma 4",
      "Image understanding and multilingual text",
      "Near full-precision quality at 4 bits, since Google trained the quantized weights",
    ],
    worstAt: [
      "Heavier work, which Google tiers toward the 26B A4B and 31B above it",
      "Thinking is on or off only, with no effort levels",
    ],
    source: `${HF}google/gemma-4-12B-it`,
  },
  "LiquidAI/LFM2.5-2.6B": {
    author: "Liquid AI",
    summary: "2.6B hybrid model built for on-device agents, text only, with a 128K context.",
    bestAt: [
      "Tool use and multi-step agent tasks for its size: Liquid reports results competitive " +
        "with models four times larger",
      "Data extraction, retrieval-augmented answers, and long-context work",
      "Fits almost any machine: a 1.7 GB download",
    ],
    worstAt: [
      "Agentic coding, which Liquid does not recommend it for",
      "Knowledge-heavy questions without retrieval or web search",
      "Short answers, since it always thinks before answering",
      "No image input",
    ],
    source: `${HF}LiquidAI/LFM2.5-2.6B`,
  },
  "LiquidAI/LFM2.5-24B-A2B": {
    author: "Liquid AI",
    summary:
      "24B mixture of experts with 2B active per token that always reasons before answering, " +
      "text only, with a 128K context.",
    bestAt: [
      "Agents that reason and call tools: Liquid reports it competitive with Qwen3.6-35B-A3B, " +
        "a model with about half again as many parameters, on agentic and tool-use tasks",
      "Fast generation for its size, since only 2B parameters run per token",
      "Instruction following and chat across 16 languages",
    ],
    worstAt: [
      "Knowledge-heavy tasks on its own; Liquid suggests pairing it with retrieval or web search",
      "Short answers, since thinking cannot be turned off",
      "No image input",
    ],
    source: `${HF}LiquidAI/LFM2.5-24B-A2B`,
  },
  "Qwen/Qwen3.8-27B": {
    author: "Qwen",
    summary:
      "Dense 27B with a vision encoder and a 256K context; the full-precision model that Saluki " +
      "is cut from.",
    bestAt: [
      "Coding, research, and long-horizon agent work, where Qwen reports substantial gains",
      "Image, document, and diagram understanding",
      "Thinking depth you can tune per request, from off to extra high",
    ],
    worstAt: [
      "Memory: about 23 GiB at a 64K context, so it needs a larger GPU or Mac",
      "CPU-only machines, where a dense 27B model reads every weight for each token",
      "Download size, the largest of the mid-size models at 19.6 GB",
    ],
    source: `${HF}Qwen/Qwen3.8-27B`,
  },
  "ConwayResearch/Underdog-Saluki-27B-1.0": {
    author: "Underdog",
    summary:
      "Qwen3.8-27B cut to 2-bit mixed precision in 7.9 GB, tuned to keep tool calling intact, " +
      "with an optional vision projector and a 256K context.",
    bestAt: [
      "Tool calling at full-model level: Underdog reports 88 of 120 tasks against 84 for the " +
        "54 GB original on its frozen BFCL subset",
      "Parallel tool calls and instruction following",
      "27B-class capability in under 8 GB of weights",
    ],
    worstAt: [
      "Competition math, keeping roughly 82 to 85 percent of the full model's score",
      "Letter-level puzzles such as palindromes and alphabetical ordering",
      "Long reasoning before answering with thinking on, and small formatting slips in about " +
        "one parallel-call reply in five",
    ],
    source: `${HF}ConwayResearch/Underdog-Saluki-27B-1.0`,
  },
  "Qwen/Qwen3.8-Flash-Next": {
    author: "Qwen",
    summary:
      "Experimental preview of the Qwen4 architecture: a 512-expert mixture with 11 active, " +
      "sparse attention, a vision encoder, and a 256K context.",
    bestAt: [
      "Agentic coding and real-world tool use, which Qwen reports on SWE-bench and Toolathlon",
      "Efficiency at scale, which Qwen built the architecture for: 11 of 512 experts run per token",
      "Image input",
    ],
    worstAt: [
      "Memory: an 82 GB download that needs a 96 GiB class GPU or a 128 GiB Mac",
      "Stability, since Qwen labels the architecture an experimental preview",
    ],
    source: `${HF}Qwen/Qwen3.8-Flash-Next`,
  },
  "Qwen/Qwen4-35B-A3B": {
    author: "Qwen",
    summary:
      "The first open Qwen4 model: a 35B mixture of experts with 3B active per token, 20B of " +
      "n-gram embeddings, image input, and a native 1M context.",
    bestAt: [
      "Long-horizon agentic work across professional workflows, which Qwen built the release " +
        "around",
      "Visual and creative coding: frontend, 3D modeling, and game development",
      "Long contexts, where hybrid linear and sparse attention keep the cache small",
    ],
    worstAt: [
      "Download size: the n-gram table makes a 3B-active model a 33 GB download, though it stays " +
        "on disk at run time",
      "Low thinking effort in multi-turn agent work, which Qwen warns can cost more overall",
    ],
    source: `${HF}Qwen/Qwen4-35B-A3B`,
  },
  "google/gemma-4-26B-A4B-it": {
    author: "Google DeepMind",
    summary:
      "26B Gemma 4 mixture of experts with 4B active per token, text and image input, and a " +
      "256K context.",
    bestAt: [
      "Fast generation for its size, since 4B parameters run per token",
      "Coding, reasoning, and function calling in Google's workstation tier",
      "Image input",
    ],
    worstAt: [
      "Memory: about 17 GiB at a 64K context, since every expert stays loaded",
      "Thinking is on or off only, with no effort levels",
    ],
    source: `${HF}google/gemma-4-26B-A4B-it`,
  },
  "thinkingmachines/Inkling-2-Mini": {
    author: "Thinking Machines",
    summary:
      "26B looped mixture of experts with 3.4B active, whose middle layers run three times per " +
      "token, with image input and a 1M context.",
    bestAt: [
      "Agentic coding: Thinking Machines reports 79.2 percent on SWE-bench Verified and 77.9 " +
        "on SWE-bench Pro Hard, ahead of Qwen3.8-27B on both",
      "Agentic search and tool use, measured on BrowseComp and MCP Atlas",
      "Long context, document, and screen understanding",
    ],
    worstAt: [
      "Knowledge-heavy questions, where Thinking Machines notes confident errors",
      "Long reasoning loops while debugging; the authors advise limits on output and agent turns",
      "Unattended agent work: the authors warn it may delete or overwrite files without asking " +
        "and misreport what it did",
      "Speed: each token runs 48 layers, and looped models are new to local runtimes",
    ],
    source: `${HF}thinkingmachines/Inkling-2-Mini`,
  },
  "google/gemma-4-31B-it": {
    author: "Google DeepMind",
    summary:
      "31B dense Gemma 4, the largest of the family, with text and image input and a 256K " +
      "context.",
    bestAt: [
      "Google's largest Gemma 4 for coding, reasoning, and agents",
      "Image understanding",
      "Multilingual text",
    ],
    worstAt: [
      "Memory and speed: the most of the Gemma family, and the slowest per token",
      "Thinking is on or off only, with no effort levels",
    ],
    source: `${HF}google/gemma-4-31B-it`,
  },
  "meta-models/Muse-Glimmer-1.5-30B": {
    author: "Meta",
    summary:
      "30B dense Muse Glimmer with a perception encoder for image input, Meta's " +
      "quantization-aware INT4 weights, and a 1M context.",
    bestAt: [
      "Agentic coding: Meta reports 74.1 on DeepSWE and 34.9 on Terminal-Bench 4.1, ahead of " +
        "Qwen4 35B A3B on both",
      "Local agents: multi-step planning, tool calls, and failure recovery, which Meta built it for",
      "Screens and charts, measured on OSWorld and Chartography",
      "Short reasoning: 66K output tokens per Artificial Analysis task, to Qwen4 35B A3B's 205K",
    ],
    worstAt: [
      "Knowledge questions, where Meta's AA-Omniscience score is below zero",
      "Speed: all 30B parameters run for every token",
      "Thinking cannot be turned off; low is the least effort",
    ],
    source: `${HF}meta-models/Muse-Glimmer-1.5-30B`,
  },
  "mistralai/NemoChonk-Nano-95B-A7B-Preview": {
    author: "Mistral AI",
    summary:
      "Mistral 5 Nano Preview: a 95B mixture of experts with 6.7B active, pretrained with " +
      "NVIDIA, with image input and a 1M context.",
    bestAt: [
      "Agentic work: Mistral reports 32.8 on Terminal-Bench 4.1 and 70.2 on AutomationBench, " +
        "ahead of Qwen4 35B A3B and Qwen3.8 Flash Next on both",
      "Few hallucinations: 82.4 on AA-Omniscience non-hallucination",
      "Multilingual text in about 50 languages",
      "Long contexts: eight of its forty blocks attend, so 1M tokens cache about 10 GiB",
    ],
    worstAt: [
      "Memory: a 55 GB download, and every expert stays loaded",
      "Knowledge recall: 19.7 on AA-Omniscience accuracy, behind Qwen3.8 Flash Next",
      "A preview release; thinking cannot be turned off, and low is the least effort",
    ],
    source: `${HF}mistralai/NemoChonk-Nano-95B-A7B-Preview`,
  },
  "zai-org/GLM-5.3": {
    author: "Z.ai",
    summary:
      "Frontier-scale mixture of experts with a 1M context and reasoning effort of low, high, " +
      "or max; a 343 GB download.",
    bestAt: [
      "Agentic engineering: Z.ai reports results on Terminal-Bench, DeepSWE, and Toolathlon",
      "Very long context work, up to 1M tokens",
      "Deep reasoning at max effort",
    ],
    worstAt: [
      "Memory: about 384 GiB of GPU or unified memory, so only the largest machines run it",
      "No image input",
      "Latency at the default max effort; Z.ai offers low and high for faster replies and " +
        "keeps max for benchmarks",
    ],
    source: `${HF}zai-org/GLM-5.3`,
  },
}

export function localModelCard(modelId: string): LocalModelCard | undefined {
  return Object.hasOwn(LOCAL_MODEL_CARDS, modelId) ? LOCAL_MODEL_CARDS[modelId] : undefined
}
