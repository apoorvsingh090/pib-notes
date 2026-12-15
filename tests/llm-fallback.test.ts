import { describe, it, expect } from "vitest";
import {
  withModelFallback,
  openAiModelCandidates,
  iterateOpenAiStream,
  OPENROUTER_DEFAULT_FREE_MODEL,
  OPENROUTER_DEFAULT_FREE_FALLBACKS,
  FREEAI_DEFAULT_MODEL,
  FREEAI_DEFAULT_FALLBACKS,
} from "@/lib/llm";
import { buildExtractNotes, type Source } from "@/lib/notes";

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const d of stream) out.push(d);
  return out;
}

async function* yields(...parts: string[]): AsyncIterable<string> {
  for (const p of parts) yield p;
}

async function* fails(message: string): AsyncIterable<string> {
  throw new Error(message);
  // eslint-disable-next-line no-unreachable
  yield "";
}

describe("withModelFallback", () => {
  it("skips a model that errors before producing output (e.g. free-tier 429)", async () => {
    const seen: string[] = [];
    const out = await collect(
      withModelFallback(["busy-model", "free-model"], (m) => {
        seen.push(m);
        return m === "busy-model" ? fails("LLM endpoint 429") : yields("hello ", "world");
      })
    );
    expect(out).toEqual(["hello ", "world"]);
    expect(seen).toEqual(["busy-model", "free-model"]);
  });

  it("skips a model that returns an empty stream", async () => {
    const out = await collect(
      withModelFallback(["empty", "ok"], (m) => (m === "empty" ? yields() : yields("text")))
    );
    expect(out).toEqual(["text"]);
  });

  it("propagates an error that happens mid-stream, after tokens were yielded", async () => {
    async function* partial(): AsyncIterable<string> {
      yield "first";
      throw new Error("connection reset");
    }
    await expect(
      collect(withModelFallback(["a", "b"], (m) => (m === "a" ? partial() : yields("b"))))
    ).rejects.toThrow("connection reset");
  });

  it("names the candidates when every model returns an empty stream", async () => {
    await expect(
      collect(withModelFallback(["a", "b"], () => yields()))
    ).rejects.toThrow("all models returned empty responses (a, b)");
  });

  it("times out a hung candidate before first token and falls through", async () => {
    const saved = process.env.LLM_TOKEN_TIMEOUT_MS;
    process.env.LLM_TOKEN_TIMEOUT_MS = "50";
    try {
      async function* hang(): AsyncIterable<string> {
        await new Promise(() => {});
        yield "never";
      }
      const out = await collect(
        withModelFallback(["hang", "ok"], (m) => (m === "hang" ? hang() : yields("recovered"))),
      );
      expect(out).toEqual(["recovered"]);
    } finally {
      if (saved === undefined) delete process.env.LLM_TOKEN_TIMEOUT_MS;
      else process.env.LLM_TOKEN_TIMEOUT_MS = saved;
    }
  });

  it("propagates a mid-stream token timeout after tokens were yielded", async () => {
    const saved = process.env.LLM_TOKEN_TIMEOUT_MS;
    process.env.LLM_TOKEN_TIMEOUT_MS = "50";
    try {
      async function* partialHang(): AsyncIterable<string> {
        yield "first";
        await new Promise(() => {});
        yield "never";
      }
      // env value 50 is clamped to the 1000ms minimum in tokenTimeoutMs()
      await expect(collect(withModelFallback(["a"], () => partialHang()))).rejects.toThrow(
        /no token within \d+ms/,
      );
    } finally {
      if (saved === undefined) delete process.env.LLM_TOKEN_TIMEOUT_MS;
      else process.env.LLM_TOKEN_TIMEOUT_MS = saved;
    }
  });

  it("throws the last error when every candidate fails", async () => {
    await expect(
      collect(withModelFallback(["a", "b"], (m) => fails(`boom-${m}`)))
    ).rejects.toThrow("boom-b");
  });
});

describe("openAiModelCandidates", () => {
  const KEYS = ["OPENAI_BASE_URL", "LLM_MODEL", "LLM_FALLBACK_MODELS"] as const;
  function withEnv(patch: Record<string, string | undefined>, fn: () => void) {
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    for (const k of KEYS) {
      if (patch[k] === undefined) delete process.env[k];
      else process.env[k] = patch[k];
    }
    try {
      fn();
    } finally {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  it("defaults to free fallbacks on OpenRouter with no model set", () => {
    withEnv({ OPENAI_BASE_URL: "https://openrouter.ai/api/v1" }, () => {
      const c = openAiModelCandidates();
      expect(c[0]).toBe(OPENROUTER_DEFAULT_FREE_MODEL);
      expect(c.slice(1)).toEqual(OPENROUTER_DEFAULT_FREE_FALLBACKS);
    });
  });

  it("defaults to FreeAI auto routes on a FreeAI base URL", () => {
    withEnv({ OPENAI_BASE_URL: "https://www.freeai.com/api/v1" }, () => {
      const c = openAiModelCandidates();
      expect(c[0]).toBe(FREEAI_DEFAULT_MODEL);
      expect(c[0]).toBe("auto/chat:free");
      expect(c.slice(1)).toEqual(FREEAI_DEFAULT_FALLBACKS);
    });
  });

  it("honours LLM_FALLBACK_MODELS=none and explicit lists", () => {
    withEnv(
      { OPENAI_BASE_URL: "https://openrouter.ai/api/v1", LLM_FALLBACK_MODELS: "none" },
      () => {
        expect(openAiModelCandidates()).toEqual([OPENROUTER_DEFAULT_FREE_MODEL]);
      }
    );
    withEnv(
      {
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
        LLM_MODEL: "some/model:free",
        LLM_FALLBACK_MODELS: "a/free, b/free",
      },
      () => {
        expect(openAiModelCandidates()).toEqual(["some/model:free", "a/free", "b/free"]);
      }
    );
  });
});

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

describe("iterateOpenAiStream", () => {
  it("reads standard SSE delta content", async () => {
    const body = streamFrom([
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(await collect(iterateOpenAiStream(body))).toEqual(["Hello ", "world"]);
  });

  it("reads bare NDJSON lines without data: prefixes", async () => {
    const body = streamFrom([
      '{"choices":[{"delta":{"content":"abc"}}]}\n',
      '{"choices":[{"delta":{"content":"def"}}]}\n',
    ]);
    expect(await collect(iterateOpenAiStream(body))).toEqual(["abc", "def"]);
  });

  it("joins array-shaped delta content parts", async () => {
    const body = streamFrom([
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"hi "},{"type":"text","text":"there"}]}}]}\n\n',
    ]);
    expect(await collect(iterateOpenAiStream(body))).toEqual(["hi there"]);
  });

  it("emits a final cumulative message when no deltas were streamed", async () => {
    const body = streamFrom([
      '{"choices":[{"message":{"role":"assistant","content":"full answer here"}}]}\n',
    ]);
    expect(await collect(iterateOpenAiStream(body))).toEqual(["full answer here"]);
  });

  it("ignores reasoning-only deltas and yields real content", async () => {
    const body = streamFrom([
      'data: {"choices":[{"delta":{"reasoning_content":"thinking..."}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Real answer"}}]}\n\n',
    ]);
    expect(await collect(iterateOpenAiStream(body))).toEqual(["Real answer"]);
  });
});

describe("buildExtractNotes busy variant", () => {
  const sources: Source[] = [
    {
      n: 1,
      prid: 2296281,
      title: "National Green Hydrogen Mission",
      ministry: "Ministry of New and Renewable Energy",
      date: "2026-08-15",
      url: "https://pib.gov.in/PressReleasePage.aspx?PRID=2296281",
      excerpt: "The National Green Hydrogen Mission aims to make India a global hub for production.",
    },
  ];

  it("explains the model is busy instead of claiming offline mode", () => {
    const busy = buildExtractNotes("green hydrogen?", sources, { unavailableReason: "busy" });
    expect(busy).toContain("busy right now");
    expect(busy).not.toContain("Offline mode");
    const plain = buildExtractNotes("green hydrogen?", sources);
    expect(plain).toContain("Offline mode");
  });
});
