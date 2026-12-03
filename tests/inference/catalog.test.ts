import { afterEach, describe, expect, it, vi } from "vitest"
import {
  hostedProviderReachable,
  listHostedModels,
  listModelScores,
} from "../../src/inference/catalog.js"
import { HOSTED_PROVIDER_INFO, HOSTED_PROVIDERS } from "../../src/inference/types.js"

afterEach(() => vi.restoreAllMocks())

describe("listHostedModels for Fireworks", () => {
  it("paginates the public catalog and returns only serverless models with tool support", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/inference/v1/models")) return Response.json({ data: [] })
      if (url.searchParams.get("pageToken") === "page-two") {
        return Response.json({
          models: [model("accounts/fireworks/models/alpha", "Alpha", true, true)],
        })
      }
      return Response.json({
        models: [
          model("accounts/fireworks/models/zeta", "Zeta", true, true, 128_000, true),
          model("accounts/fireworks/models/chat-only", "Chat only", true, false),
          model("accounts/fireworks/models/deployed", "Deployed", false, true),
        ],
        nextPageToken: "page-two",
      })
    })

    const models = await listHostedModels("fireworks", "fw_test_key", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/v1/accounts/fireworks/models",
      inferenceModelsURL: "http://localhost/inference/v1/models",
    })

    expect(models).toEqual([
      {
        provider: "fireworks",
        id: "accounts/fireworks/models/alpha",
        displayName: "Alpha",
        supportsImageInput: false,
      },
      {
        provider: "fireworks",
        id: "accounts/fireworks/models/zeta",
        displayName: "Zeta",
        contextLength: 128_000,
        supportsImageInput: true,
      },
    ])
    const catalogURLs = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.pathname.endsWith("/v1/accounts/fireworks/models"))
    expect(catalogURLs).toHaveLength(2)
    expect(catalogURLs[0].searchParams.get("filter")).toBe(
      "supports_serverless=true AND supports_tools=true",
    )
    expect(catalogURLs[0].searchParams.get("pageSize")).toBe("200")
    expect(catalogURLs[1].searchParams.get("pageToken")).toBe("page-two")
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      "http://localhost/inference/v1/models",
    )
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer fw_test_key" })
  })

  it("lists tool-capable Fast routers as models of their own", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/inference/v1/models")) {
        return Response.json({
          data: [
            { id: "accounts/fireworks/routers/kimi-k3-fast", supports_tools: true },
            { id: "accounts/fireworks/routers/kimi-k2p6-turbo", supports_tools: true },
            { id: "accounts/fireworks/routers/orphan-fast", supports_tools: true },
            { id: "accounts/fireworks/routers/glm-5p2-fast", supports_tools: false },
          ],
        })
      }
      return Response.json({
        models: [
          model("accounts/fireworks/models/kimi-k3", "Kimi K3", true, true, 1_048_576, true),
        ],
      })
    })

    const models = await listHostedModels("fireworks", "fw_test_key", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/v1/accounts/fireworks/models",
      inferenceModelsURL: "http://localhost/inference/v1/models",
    })

    expect(models).toEqual([
      {
        provider: "fireworks",
        id: "accounts/fireworks/models/kimi-k3",
        displayName: "Kimi K3",
        contextLength: 1_048_576,
        supportsImageInput: true,
      },
      {
        provider: "fireworks",
        id: "accounts/fireworks/routers/kimi-k3-fast",
        displayName: "Kimi K3 Fast",
        contextLength: 1_048_576,
        supportsImageInput: true,
      },
    ])
  })

  it("keeps the serverless catalog when Fast serving paths cannot be listed", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/inference/v1/models"))
        return new Response("unavailable", { status: 503 })
      return Response.json({
        models: [model("accounts/fireworks/models/kimi-k3", "Kimi K3", true, true)],
      })
    })

    await expect(
      listHostedModels("fireworks", "fw_test_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/v1/accounts/fireworks/models",
        inferenceModelsURL: "http://localhost/inference/v1/models",
      }),
    ).resolves.toEqual([
      {
        provider: "fireworks",
        id: "accounts/fireworks/models/kimi-k3",
        displayName: "Kimi K3",
        supportsImageInput: false,
      },
    ])
  })

  it("rejects malformed catalog responses instead of accepting unverified model IDs", async () => {
    const fetchMock = vi.fn(async () => Response.json({ items: [] }))

    await expect(
      listHostedModels("fireworks", "fw_test_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/models",
      }),
    ).rejects.toThrow("Fireworks models response was invalid.")
  })
})

describe("listHostedModels for River AI", () => {
  it("keeps the documented function-calling models the live list confirms", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        data: [
          { id: "zai-org/GLM-5.3-Flash", object: "model", context_length: 262_144 },
          { id: "deepseek-ai/DeepSeek-V4.1-Flash", object: "model" },
          { id: "zai-org/GLM-5.3-Flash", object: "model" },
          { id: "river/undocumented-model", object: "model" },
        ],
      }),
    )

    const models = await listHostedModels("river", " rv_test_key ", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/v1/models",
    })

    expect(models).toEqual([
      // The list names only ids, so the documented context window fills in; a listed one wins.
      {
        provider: "river",
        id: "deepseek-ai/DeepSeek-V4.1-Flash",
        displayName: "DeepSeek-V4.1-Flash",
        contextLength: 1_048_576,
        supportsImageInput: true,
      },
      {
        provider: "river",
        id: "zai-org/GLM-5.3-Flash",
        displayName: "GLM-5.3-Flash",
        contextLength: 262_144,
        supportsImageInput: true,
      },
    ])
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer rv_test_key" })
  })

  it("calls the documented models endpoint by default", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({ data: [] }))
    await listHostedModels("river", "rv_key", { fetch: fetchMock as typeof fetch })
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.river.ai/v1/models")
  })
})

describe("listHostedModels for Together AI", () => {
  it("keeps only documented function-calling chat models from the bare array", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json([
        together("moonshotai/Kimi-K3", "chat", "Kimi K3", 262_144),
        together("Qwen/Qwen2.5-7B-Instruct-Turbo", "chat", "Qwen 2.5 7B Turbo", 32_768),
        together("zai-org/GLM-5.3", "language", "GLM 5.3 base", 131_072),
        together("zai-org/GLM-5.3-Flash", "chat", "GLM 5.3 Flash", 131_072),
        together("deepseek-ai/DeepSeek-V4.1-Flash", "chat", "DeepSeek V4.1 Flash", 128_000),
        together("deepseek-ai/DeepSeek-V4.1-Flash", "chat", "DeepSeek V4.1 Flash", 128_000),
        together("openai/gpt-oss-120b", "chat", null, 131_072),
        { type: "chat", display_name: "No id" },
        "not a row",
      ]),
    )

    const models = await listHostedModels("together", " tg_test_key ", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/v1/models",
    })

    expect(models).toEqual([
      {
        provider: "together",
        id: "deepseek-ai/DeepSeek-V4.1-Flash",
        displayName: "DeepSeek V4.1 Flash",
        contextLength: 128_000,
        supportsImageInput: true,
      },
      {
        provider: "together",
        id: "zai-org/GLM-5.3-Flash",
        displayName: "GLM 5.3 Flash",
        contextLength: 131_072,
        supportsImageInput: true,
      },
      {
        provider: "together",
        id: "openai/gpt-oss-120b",
        displayName: "gpt-oss-120b",
        contextLength: 131_072,
        supportsImageInput: false,
      },
      {
        provider: "together",
        id: "moonshotai/Kimi-K3",
        displayName: "Kimi K3",
        contextLength: 262_144,
        supportsImageInput: true,
      },
    ])
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://localhost/v1/models")
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer tg_test_key" })
  })

  it("calls the documented models endpoint by default", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json([]))
    await expect(
      listHostedModels("together", "tg_test_key", { fetch: fetchMock as typeof fetch }),
    ).resolves.toEqual([])
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.together.xyz/v1/models")
  })

  it("rejects an envelope that is not a list", async () => {
    const fetchMock = vi.fn(async () => Response.json({ models: [] }))
    await expect(
      listHostedModels("together", "tg_test_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/v1/models",
      }),
    ).rejects.toThrow("Together AI models response was invalid.")
  })
})

describe("listHostedModels for Baseten", () => {
  it("keeps the tool-capable Model API rows and reads vision from modalities or features", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        data: [
          {
            id: "moonshotai/Kimi-K2.5",
            name: "Kimi K2.5",
            context_length: 262_144,
            max_completion_tokens: 32_768,
            supported_features: ["tools", "vision", "reasoning", "reasoning_effort"],
            // Baseten prices per token, as decimal strings.
            pricing: { prompt: "0.0000006", completion: "0.0000025" },
            description: "Moonshot's multimodal agent model.",
          },
          // Baseten's rows carry modality at the top level, beside features that never say vision.
          {
            id: "moonshotai/Kimi-K3",
            name: "Kimi K3",
            context_length: 262_144,
            input_modalities: ["text", "image"],
            output_modalities: ["text"],
            supported_features: ["tools", "json_mode", "structured_outputs", "reasoning"],
            specs: null,
          },
          {
            id: "deepseek-ai/DeepSeek-V3.2",
            name: "DeepSeek V3.2",
            context_length: 163_840,
            max_completion_tokens: 32_768,
            supported_features: ["tools", "reasoning"],
            pricing: { prompt: "0.0000003", completion: "0.0000005" },
            description: "",
          },
          {
            id: "zai-org/GLM-5",
            name: "GLM 5",
            context_length: 0,
            supported_features: ["tools"],
          },
          { id: "zai-org/GLM-5", name: "GLM 5 duplicate", context_length: 10 },
          // Baseten's decision models list no features: they are not chat models.
          {
            id: "decision-models/baseten-joey-2b-latest",
            name: "joey-1",
            context_length: 16_384,
            input_modalities: ["text", "image"],
            supported_features: [],
          },
          { id: "org/unflagged", name: "Unflagged", context_length: 8_192 },
        ],
      }),
    )

    const models = await listHostedModels("baseten", "bt_test_key", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/v1/models",
    })

    // Card facts: an empty description is none, prices come out per million tokens, and reasoning
    // reads from the features either way.
    expect(models).toEqual([
      {
        provider: "baseten",
        id: "deepseek-ai/DeepSeek-V3.2",
        displayName: "DeepSeek V3.2",
        contextLength: 163_840,
        supportsImageInput: false,
        maxOutputTokens: 32_768,
        reasoning: true,
        price: { input: expect.closeTo(0.3), output: expect.closeTo(0.5) },
      },
      {
        provider: "baseten",
        id: "zai-org/GLM-5",
        displayName: "GLM 5",
        supportsImageInput: false,
        reasoning: false,
      },
      {
        provider: "baseten",
        id: "moonshotai/Kimi-K2.5",
        displayName: "Kimi K2.5",
        contextLength: 262_144,
        supportsImageInput: true,
        description: "Moonshot's multimodal agent model.",
        maxOutputTokens: 32_768,
        reasoning: true,
        price: { input: expect.closeTo(0.6), output: expect.closeTo(2.5) },
      },
      {
        provider: "baseten",
        id: "moonshotai/Kimi-K3",
        displayName: "Kimi K3",
        contextLength: 262_144,
        supportsImageInput: true,
        reasoning: true,
      },
    ])
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer bt_test_key" })
  })

  it("calls the documented models endpoint by default", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({ data: [] }))
    await expect(
      listHostedModels("baseten", "bt_test_key", { fetch: fetchMock as typeof fetch }),
    ).resolves.toEqual([])
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://inference.baseten.co/v1/models")
  })

  it("rejects a body without a data list", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: { id: "x" } }))
    await expect(
      listHostedModels("baseten", "bt_test_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/v1/models",
      }),
    ).rejects.toThrow("Baseten models response was invalid.")
  })
})

describe("listHostedModels for Prime Intellect", () => {
  it("keeps rows that support tools, reads vision from input modalities, and names unnamed ids", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        data: [
          {
            id: "moonshotai/kimi-k2.5",
            display_name: "Kimi K2.5",
            context_window: 262_144,
            specs: { modalities: { input: ["text", "image"] } },
            supported_parameters: ["tools", "reasoning"],
          },
          {
            id: "deepseek-ai/deepseek-v3.2",
            display_name: null,
            context_window: 163_840,
            specs: { modalities: { input: ["text"] } },
            supported_parameters: ["tools"],
          },
          {
            id: "meta-llama/llama-3-8b",
            display_name: "Llama 3 8B",
            context_window: 8_192,
            specs: { modalities: { input: ["text"] } },
            supported_parameters: ["temperature"],
          },
          {
            id: "openai/gpt-oss-120b",
            display_name: "gpt-oss 120B",
            context_window: 131_072,
            specs: {},
          },
        ],
      }),
    )

    const models = await listHostedModels("primeintellect", "pi_test_key", {
      fetch: fetchMock as typeof fetch,
      modelsURL: "http://localhost/api/v1/models",
    })

    expect(models).toEqual([
      {
        provider: "primeintellect",
        id: "deepseek-ai/deepseek-v3.2",
        displayName: "deepseek-v3.2",
        contextLength: 163_840,
        supportsImageInput: false,
      },
      {
        provider: "primeintellect",
        id: "moonshotai/kimi-k2.5",
        displayName: "Kimi K2.5",
        contextLength: 262_144,
        supportsImageInput: true,
      },
    ])
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer pi_test_key" })
  })

  it("calls the documented models endpoint by default", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({ data: [] }))
    await expect(
      listHostedModels("primeintellect", "pi_test_key", { fetch: fetchMock as typeof fetch }),
    ).resolves.toEqual([])
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.pinference.ai/api/v1/models")
  })

  it("rejects a body without a data list", async () => {
    const fetchMock = vi.fn(async () => Response.json([]))
    // A bare array is Together's shape; Prime Intellect's envelope must carry `data`.
    await expect(
      listHostedModels("primeintellect", "pi_test_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/api/v1/models",
      }),
    ).resolves.toEqual([])
    const invalid = vi.fn(async () => Response.json({ models: [] }))
    await expect(
      listHostedModels("primeintellect", "pi_test_key", {
        fetch: invalid as typeof fetch,
        modelsURL: "http://localhost/api/v1/models",
      }),
    ).rejects.toThrow("Prime Intellect models response was invalid.")
  })
})

describe("listHostedModels for OpenRouter", () => {
  it("asks for tool-capable zero-retention models, keeps chat rows with tools, and drops the maker from names", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        data: [
          {
            id: "anthropic/claude-opus-5.5",
            name: "Anthropic: Claude Opus 5.5",
            created: 1_790_000_000,
            context_length: 1_000_000,
            architecture: { input_modalities: ["text", "image", "file"] },
            supported_parameters: ["reasoning", "tool_choice", "tools"],
            endpoints: ["/api/v1/chat/completions", "/api/v1/responses"],
            // OpenRouter cuts its descriptions short; only the whole sentences stay.
            description: "Anthropic's most capable model. It plans long agent runs. The weights...",
            canonical_slug: "anthropic/claude-opus-5.5-20261007",
            top_provider: { context_length: 1_000_000, max_completion_tokens: 128_000 },
            pricing: { prompt: "0.000005", completion: "0.000025" },
          },
          {
            id: "moonshotai/kimi-k3",
            name: "MoonshotAI: Kimi K3",
            context_length: 262_144,
            architecture: { input_modalities: ["text"] },
            supported_parameters: ["tools"],
            // OpenRouter's mark for a price that varies, which a card does not show.
            pricing: { prompt: "-1", completion: "-1" },
            // A whole sentence with the ellipsis after it; the point in "2.5" ends no sentence.
            description: "Kimi K3 extends K2.5 to agents.... ",
          },
          {
            // Batch-only variants are not chat models.
            id: "google/gemini-4-neon:batch",
            name: "Google: Gemini 4 Neon (batch)",
            context_length: 1_048_576,
            architecture: { input_modalities: ["text", "image"] },
            supported_parameters: ["tools"],
            endpoints: ["/api/v1/batches"],
          },
          {
            id: "some/model-without-tools",
            name: "No Tools",
            context_length: 32_768,
            architecture: { input_modalities: ["text"] },
            supported_parameters: ["temperature"],
          },
        ],
      }),
    )

    const models = await listHostedModels("openrouter", "or_test_key", {
      fetch: fetchMock as typeof fetch,
    })

    expect(models).toEqual([
      {
        provider: "openrouter",
        id: "anthropic/claude-opus-5.5",
        displayName: "Claude Opus 5.5",
        contextLength: 1_000_000,
        releasedAt: 1_790_000_000,
        supportsImageInput: true,
        description: "Anthropic's most capable model. It plans long agent runs.",
        maxOutputTokens: 128_000,
        reasoning: true,
        price: { input: expect.closeTo(5), output: expect.closeTo(25) },
        canonicalSlug: "anthropic/claude-opus-5.5-20261007",
      },
      {
        provider: "openrouter",
        id: "moonshotai/kimi-k3",
        displayName: "Kimi K3",
        contextLength: 262_144,
        supportsImageInput: false,
        description: "Kimi K3 extends K2.5 to agents.",
        reasoning: false,
      },
    ])
    const url = new URL(String(fetchMock.mock.calls[0][0]))
    expect(`${url.origin}${url.pathname}`).toBe("https://openrouter.ai/api/v1/models")
    expect(url.searchParams.get("supported_parameters")).toBe("tools")
    expect(url.searchParams.get("zdr")).toBe("true")
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer or_test_key" })
  })
})

describe("listHostedModels for every provider", () => {
  it.each(HOSTED_PROVIDERS)("requires a %s key before any request", async (provider) => {
    const fetchMock = vi.fn()
    await expect(
      listHostedModels(provider, "  ", { fetch: fetchMock as typeof fetch }),
    ).rejects.toThrow(`${HOSTED_PROVIDER_INFO[provider].name} API key is required.`)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(HOSTED_PROVIDERS)("names %s in a rejected key error", async (provider) => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: { message: "Invalid API key" } }, { status: 401 }),
    )
    await expect(
      listHostedModels(provider, "bad_key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/models",
        inferenceModelsURL: "http://localhost/inference/models",
      }),
    ).rejects.toThrow(
      `${HOSTED_PROVIDER_INFO[provider].name} rejected the API key: Invalid API key.`,
    )
  })

  it.each(HOSTED_PROVIDERS)("reports a %s outage instead of an empty catalog", async (provider) => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }))
    await expect(
      listHostedModels(provider, "key", {
        fetch: fetchMock as typeof fetch,
        modelsURL: "http://localhost/models",
        inferenceModelsURL: "http://localhost/inference/models",
      }),
    ).rejects.toThrow(`${HOSTED_PROVIDER_INFO[provider].name} is unavailable right now (HTTP 503)`)
  })

  it("rejects a non-HTTPS models URL outside local tests", async () => {
    await expect(
      listHostedModels("together", "key", { modelsURL: "http://example.com/models" }),
    ).rejects.toThrow("must use HTTPS")
  })

  it("reads each provider's own fields for a model's card", async () => {
    const list = (provider: "together" | "primeintellect" | "fireworks", body: unknown) =>
      listHostedModels(provider, "key", {
        fetch: (async (input: RequestInfo | URL) =>
          String(input).includes("/inference/")
            ? Response.json({ data: [] })
            : Response.json(body)) as typeof fetch,
        modelsURL: "http://localhost/models",
        inferenceModelsURL: "http://localhost/inference/models",
      })

    // Together prices per million tokens and says nothing of descriptions or reasoning.
    await expect(
      list("together", [
        {
          ...together("zai-org/GLM-5.3", "chat", "GLM 5.3", 1_048_576),
          pricing: { input: 1, output: 3.2 },
        },
      ]),
    ).resolves.toEqual([
      {
        provider: "together",
        id: "zai-org/GLM-5.3",
        displayName: "GLM 5.3",
        contextLength: 1_048_576,
        supportsImageInput: false,
        price: { input: 1, output: 3.2 },
      },
    ])
    // Prime Intellect names its per-million prices, and keeps reasoning and output in its specs.
    await expect(
      list("primeintellect", {
        data: [
          {
            id: "qwen/qwen3.5-9b",
            display_name: "Qwen3.5 9B",
            description: "A dense multimodal model with reasoning.",
            context_length: 262_144,
            specs: { max_output_tokens: 40_960, supports_reasoning: true },
            supported_parameters: ["tools"],
            pricing: { input_usd_per_mtok: 0.05, output_usd_per_mtok: 0.15 },
          },
        ],
      }),
    ).resolves.toEqual([
      {
        provider: "primeintellect",
        id: "qwen/qwen3.5-9b",
        displayName: "Qwen3.5 9B",
        contextLength: 262_144,
        supportsImageInput: false,
        description: "A dense multimodal model with reasoning.",
        maxOutputTokens: 40_960,
        reasoning: true,
        price: { input: 0.05, output: 0.15 },
      },
    ])
    // Fireworks describes its models, and lists no prices.
    await expect(
      list("fireworks", {
        models: [
          {
            ...model("accounts/fireworks/models/glm-5p3", "GLM-5.3", true, true),
            description: "GLM.",
          },
        ],
      }),
    ).resolves.toEqual([
      {
        provider: "fireworks",
        id: "accounts/fireworks/models/glm-5p3",
        displayName: "GLM-5.3",
        supportsImageInput: false,
        description: "GLM.",
      },
    ])
  })
})

function model(
  name: string,
  displayName: string,
  supportsServerless: boolean,
  supportsTools: boolean,
  contextLength?: number,
  supportsImageInput = false,
) {
  return { name, displayName, supportsServerless, supportsTools, contextLength, supportsImageInput }
}

function together(id: string, type: string, display_name: string | null, context_length: number) {
  return { id, object: "model", type, display_name, context_length, organization: id.split("/")[0] }
}

describe("listModelScores", () => {
  it("asks OpenRouter for each source apart and joins them by canonical slug", async () => {
    const bodies: Record<string, unknown[]> = {
      "artificial-analysis": [
        {
          source: "artificial-analysis",
          model_permaslug: "z-ai/glm-5.3-20261001",
          intelligence_index: 51,
          legal_index: 40,
          coding_index: null,
        },
        {
          source: "artificial-analysis",
          model_permaslug: "openai/gpt-x",
          intelligence_index: null,
        },
        { source: "artificial-analysis", intelligence_index: 30 },
      ],
      openrouter: [
        {
          source: "openrouter",
          model_permaslug: "z-ai/glm-5.3-20261001",
          benchmark_type: "gpqa_diamond",
          accuracy: 0.91,
          avg_cost_per_task: 0.0115,
        },
        // A run without a cost cannot sit on the cost axis.
        { source: "openrouter", model_permaslug: "openai/gpt-x", accuracy: 0.8 },
      ],
      // Each Design Arena row rates one category; the ones Otis names become areas.
      "design-arena": [
        { source: "design-arena", model_permaslug: "openai/gpt-x", category: "website", elo: 1530 },
        {
          source: "design-arena",
          model_permaslug: "openai/gpt-x",
          category: "asciiart",
          elo: 1400,
        },
      ],
    }
    // OpenRouter's model list ties each canonical slug to the id every provider's copy is keyed by.
    const listed = (id: string, canonical_slug: string) => ({
      id,
      name: id,
      canonical_slug,
      supported_parameters: ["tools"],
      architecture: { input_modalities: ["text"] },
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === "/api/v1/models")
        return Response.json({
          data: [
            listed("z-ai/glm-5.3", "z-ai/glm-5.3-20261001"),
            listed("z-ai/glm-5.3:free", "z-ai/glm-5.3-20261001"),
            listed("openai/gpt-x", "openai/gpt-x"),
            listed("unscored/model", "unscored/model-1"),
          ],
        })
      return Response.json({ data: bodies[url.searchParams.get("source") ?? ""] })
    })

    await expect(
      listModelScores(" or_key ", { fetch: fetchMock as typeof fetch }),
    ).resolves.toEqual({
      glm53: {
        intelligence: 51,
        gpqa: { accuracy: 0.91, costPerTask: 0.0115 },
        areas: { legal: 40 },
      },
      gptx: { areas: { websites: 1530 } },
    })
    expect(fetchMock.mock.calls.map(([input]) => String(input)).slice(0, 3)).toEqual([
      "https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis",
      "https://openrouter.ai/api/v1/benchmarks?source=openrouter&benchmark_type=gpqa_diamond",
      "https://openrouter.ai/api/v1/benchmarks?source=design-arena",
    ])
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer or_key" })
  })

  it("names OpenRouter when it refuses, and rejects a body without data", async () => {
    await expect(
      listModelScores("key", {
        fetch: (async () => new Response("slow down", { status: 429 })) as typeof fetch,
      }),
    ).rejects.toThrow("OpenRouter")
    await expect(
      listModelScores("key", { fetch: (async () => Response.json({})) as typeof fetch }),
    ).rejects.toThrow("OpenRouter benchmarks response was invalid.")
  })
})

describe("hostedProviderReachable", () => {
  it("counts any answer as reachable, sending no key, and a failed connection as not", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 401 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    try {
      await expect(hostedProviderReachable("primeintellect")).resolves.toBe(true)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe(HOSTED_PROVIDER_INFO.primeintellect.modelsURL)
      expect(init).toMatchObject({ method: "HEAD" })
      expect(init?.headers).toBeUndefined()
      fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))
      await expect(hostedProviderReachable("fireworks")).resolves.toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
