/**
 * llm.ts — provider-agnostic streaming chat completion.
 *
 * Priority order (override with LLM_PROVIDER):
 *   1. LLM_PROVIDER=openai    -> any OpenAI-compatible endpoint
 *      (OpenAI, GLM, DeepSeek, OpenRouter, Groq, Together, vLLM, LM Studio,
 *       Ollama's /v1 compat layer). Set OPENAI_API_KEY, optional
 *       OPENAI_BASE_URL + LLM_MODEL.
 *   2. LLM_PROVIDER=anthropic -> ANTHROPIC_API_KEY (+ optional LLM_MODEL).
 *   3. LLM_PROVIDER=zai       -> the z-ai-web-dev-sdk (optional dependency;
 *      if the package isn't installed this quietly falls through).
 *   4. LLM_PROVIDER=none / nothing configured -> retrieval-only mode, handled
 *      by the caller via resolveProvider() (the chat route then streams the
 *      extract answer with citations instead of dying).
 *
 * All providers are plain fetch() calls against documented HTTP APIs — no SDK
 * lock-in, no build-time secrets. Env is read per request, so a Docker image
 * can be configured at runtime. Output is capped via LLM_MAX_TOKENS
 * (default 700). Pointing OPENAI_BASE_URL at OpenRouter with no LLM_MODEL
 * selects a free model (OPENROUTER_DEFAULT_FREE_MODEL) with free fallbacks;
 * pointing it at FreeAI (https://www.freeai.com/api/v1) selects the
 * auto/chat:free route (FREEAI_DEFAULT_MODEL) — this deployment's trial.
 */

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmStream {
  provider: string;
  model: string;
  deltas: AsyncIterable<string>;
}

export class ProviderUnavailableError extends Error {
  constructor(message = "no LLM provider configured") {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}

/**
 * Default free model used when the OpenAI-compatible base URL points at
 * OpenRouter and no LLM_MODEL is set. Verified free ($0 prompt/completion)
 * on the OpenRouter models API; if it ever leaves the free tier, set
 * LLM_MODEL explicitly (e.g. "openrouter/free" for the auto-router, or any
 * current `:free` model from https://openrouter.ai/models?max_price=0).
 */
export const OPENROUTER_DEFAULT_FREE_MODEL = "google/gemma-4-26b-a4b-it:free";

/**
 * Free fallbacks ending with OpenRouter's auto-router over whatever free
 * models remain. Verified free on the OpenRouter models API; stale entries
 * only cost one failed attempt.
 */
export const OPENROUTER_DEFAULT_FREE_FALLBACKS = [
  "google/gemma-4-31b-it:free",
  "openrouter/free",
];

/**
 * FreeAI (https://www.freeai.com/api/v1) defaults, used when the base URL
 * points there and no LLM_MODEL is set. auto/chat:free is FreeAI's fast
 * general-chat Auto route (server-side fallback across free providers,
 * 100 req/min per account, no daily cap claimed); auto/coding:free is the
 * second attempt if the chat route errors/empties before producing text.
 */
export const FREEAI_DEFAULT_MODEL = "auto/chat:free";
export const FREEAI_DEFAULT_FALLBACKS = ["auto/coding:free"];

function openAiBase(): string {
  return (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
}

function isOpenRouterBase(base = openAiBase()): boolean {
  return base.includes("openrouter.ai");
}

function isFreeAiBase(base = openAiBase()): boolean {
  return base.includes("freeai.com");
}

/** Provider-specific key aliases: OPENROUTER_API_KEY / FREEAI_API_KEY. */
function openAiKey(): string | undefined {
  return (
    process.env.OPENAI_API_KEY ||
    (isOpenRouterBase() ? process.env.OPENROUTER_API_KEY : undefined) ||
    (isFreeAiBase() ? process.env.FREEAI_API_KEY : undefined)
  );
}

/** Model read at request time (env changes apply after redeploy/restart). */
export function resolveOpenAiModel(): string {
  const explicit = (process.env.LLM_MODEL || "").trim();
  if (explicit) return explicit;
  if (isOpenRouterBase()) return OPENROUTER_DEFAULT_FREE_MODEL;
  if (isFreeAiBase()) return FREEAI_DEFAULT_MODEL;
  return "gpt-4o-mini";
}

function anthropicModel(): string {
  return (process.env.LLM_MODEL || "").trim() || "claude-sonnet-4-5";
}

/**
 * Output-token cap: protects free quotas / spend. Default 700 (~500 words),
 * but 4000 on FreeAI — its Auto routes may front-load reasoning tokens, and
 * smaller caps were observed being consumed before any visible content was
 * emitted (empty streams from auto/chat:free). Explicit LLM_MAX_TOKENS
 * always wins (clamped 128–8000).
 */
export function maxOutputTokens(): number {
  const n = parseInt(process.env.LLM_MAX_TOKENS || "", 10);
  if (Number.isFinite(n)) return Math.min(8000, Math.max(128, n));
  return isFreeAiBase() ? 4000 : 700;
}

/**
 * Per-token deadline (ms) for LLM streams: if a candidate produces no token
 * within this window — first token or between tokens — it is aborted and
 * the next candidate (or the caller's retrieval-only fallback) takes over.
 * Without this, a hung/slow reasoning route can hold the request until the
 * platform function timeout kills it mid-stream with no answer at all.
 * Default 30000, clamped 1000–120000. Env: LLM_TOKEN_TIMEOUT_MS.
 */
export function tokenTimeoutMs(): number {
  const n = parseInt(process.env.LLM_TOKEN_TIMEOUT_MS || "", 10);
  if (!Number.isFinite(n)) return 30000;
  return Math.min(120000, Math.max(1000, n));
}

type Provider = "openai" | "anthropic" | "zai" | "none";

export function resolveProvider(): { provider: Provider; model: string; configured: boolean } {
  const explicit = (process.env.LLM_PROVIDER || "").toLowerCase();
  if (explicit === "none") return { provider: "none", model: "", configured: false };
  // Explicit provider without its key degrades to retrieval-only instead of
  // failing every request against an unauthorized endpoint.
  if (explicit === "openai")
    return {
      provider: "openai",
      model: resolveOpenAiModel(),
      configured: Boolean(openAiKey()),
    };
  if (explicit === "anthropic")
    return {
      provider: "anthropic",
      model: anthropicModel(),
      configured: Boolean(process.env.ANTHROPIC_API_KEY),
    };
  if (explicit === "zai") return { provider: "zai", model: "GLM (sandbox SDK)", configured: true };

  // auto-detect
  if (openAiKey()) return { provider: "openai", model: resolveOpenAiModel(), configured: true };
  if (process.env.ANTHROPIC_API_KEY)
    return { provider: "anthropic", model: anthropicModel(), configured: true };
  // last resort: the optional SDK. If it isn't installed (normal for a public
  // clone), createLlmStream throws ProviderUnavailableError and the chat route
  // degrades gracefully to retrieval-only.
  return { provider: "zai", model: "GLM", configured: true };
}

/** Cheap runtime check: is the optional z-ai SDK actually importable? */
export async function probeZai(): Promise<boolean> {
  const mod = (await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */
    // @ts-ignore — optional runtime dependency, no bundled type declarations
    "z-ai-web-dev-sdk"
  ).catch(() => null)) as { default?: unknown } | null;
  return Boolean(mod?.default);
}

/* ------------------------------------------------------------------ */
/* OpenAI-compatible                                                   */
/* ------------------------------------------------------------------ */

/**
 * Candidate models for the OpenAI-compatible path, in order. Fallbacks are
 * tried only when a model errors (e.g. upstream 429 on a free model) or
 * returns an empty stream *before* producing any text — once tokens flow,
 * that model owns the response.
 *   LLM_FALLBACK_MODELS=none                       -> primary only
 *   LLM_FALLBACK_MODELS=model-a,model-b            -> exactly those, in order
 *   unset + OpenRouter base URL                    -> OPENROUTER_DEFAULT_FREE_FALLBACKS
 *   unset + FreeAI base URL                        -> FREEAI_DEFAULT_FALLBACKS
 *   unset + other endpoints                        -> primary only
 */
export function openAiModelCandidates(): string[] {
  const primary = resolveOpenAiModel();
  const raw = process.env.LLM_FALLBACK_MODELS;
  let fallbacks: string[];
  if (raw !== undefined) {
    fallbacks =
      raw.trim().toLowerCase() === "none"
        ? []
        : raw.split(",").map((s) => s.trim()).filter(Boolean);
  } else {
    fallbacks = isOpenRouterBase()
      ? [...OPENROUTER_DEFAULT_FREE_FALLBACKS]
      : isFreeAiBase()
        ? [...FREEAI_DEFAULT_FALLBACKS]
        : [];
  }
  return [...new Set([primary, ...fallbacks])].filter(Boolean);
}

const TOKEN_TIMEOUT = Symbol("token-timeout");

async function nextWithTimeout(
  it: AsyncIterator<string>,
  ms: number,
  controller: AbortController,
): Promise<IteratorResult<string>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TOKEN_TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TOKEN_TIMEOUT), ms);
  });
  try {
    const step = await Promise.race([it.next(), timeout]);
    if (step === TOKEN_TIMEOUT) {
      controller.abort();
      throw new Error(`no token within ${ms}ms`);
    }
    return step;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Yield from the first model that produces output. A model that throws,
 * finishes empty, or produces no token within tokenTimeoutMs() before
 * yielding anything is aborted and skipped in favour of the next
 * candidate; a timeout/error mid-stream (after tokens) propagates.
 */
export async function* withModelFallback(
  models: string[],
  make: (model: string, signal: AbortSignal) => AsyncIterable<string>
): AsyncIterable<string> {
  let lastError: unknown;
  for (const model of models) {
    const controller = new AbortController();
    const it = make(model, controller.signal)[Symbol.asyncIterator]();
    let produced = false;
    try {
      for (;;) {
        const step = await nextWithTimeout(it, tokenTimeoutMs(), controller);
        if (step.done) break;
        if (step.value) {
          produced = true;
          yield step.value;
        }
      }
      if (produced) return;
      // Empty stream: fall through to the next candidate.
    } catch (err) {
      if (produced) {
        controller.abort();
        throw err;
      }
      lastError = err;
    } finally {
      if (!produced) {
        controller.abort();
        // Best-effort upstream cleanup; don't block fallback on it.
        void it.return?.().catch(() => {});
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`all models returned empty responses (${models.join(", ")})`);
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) =>
        typeof p === "string" ? p : typeof (p as { text?: unknown })?.text === "string"
          ? String((p as { text: string }).text)
          : "",
      )
      .join("");
  }
  return "";
}

/**
 * Tolerant OpenAI-compatible stream reader. Handles standard SSE `data:`
 * lines, bare NDJSON lines, array-shaped delta content, and providers that
 * only send a cumulative final `message` (or a single non-streamed JSON
 * body whose line is that message). Reasoning-only deltas
 * (`reasoning_content`/`reasoning`) are ignored — never yielded as answer.
 */
export async function* iterateOpenAiStream(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let yieldedText = "";
  let finalMessage = "";

  const textsFromLine = (line: string): string[] => {
    const trimmed = line.trim();
    if (!trimmed) return [];
    const payload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
    if (!payload || payload === "[DONE]") return [];
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      return [];
    }
    const ch = (json as { choices?: unknown[] })?.choices?.[0] as
      | { delta?: { content?: unknown }; message?: { content?: unknown } }
      | undefined;
    if (!ch) return [];
    if (ch.message && ch.message.content != null) {
      finalMessage = contentToText(ch.message.content);
    }
    if (ch.delta && ch.delta.content != null) return [contentToText(ch.delta.content)];
    return [];
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        for (const text of textsFromLine(line)) {
          if (text) {
            yieldedText += text;
            yield text;
          }
        }
      }
    }
    buf += decoder.decode();
    for (const text of textsFromLine(buf)) {
      if (text) {
        yieldedText += text;
        yield text;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
  // Providers that only send a cumulative final message (or a single
  // non-streamed JSON body): emit whatever wasn't already streamed.
  if (finalMessage && finalMessage !== yieldedText) {
    if (!yieldedText) yield finalMessage;
    else if (finalMessage.startsWith(yieldedText)) yield finalMessage.slice(yieldedText.length);
  }
}

async function* openaiDeltas(
  messages: LlmMessage[],
  model: string = resolveOpenAiModel(),
  signal?: AbortSignal
): AsyncIterable<string> {
  const base = openAiBase();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${openAiKey() || ""}`,
  };
  // OpenRouter asks callers to identify their app (optional, helps rankings).
  if (isOpenRouterBase(base)) {
    headers["HTTP-Referer"] =
      process.env.OPENROUTER_HTTP_REFERER ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      "https://pib-notes.example";
    headers["X-Title"] = process.env.OPENROUTER_APP_TITLE || "PIB Notes";
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      temperature: 0.7,
      max_tokens: maxOutputTokens(),
    }),
  });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(`LLM endpoint ${res.status}: ${detail.slice(0, 200)}`);
  }
  yield* iterateOpenAiStream(res.body);
}

/* ------------------------------------------------------------------ */
/* Anthropic                                                           */
/* ------------------------------------------------------------------ */

async function* anthropicDeltas(messages: LlmMessage[]): AsyncIterable<string> {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const rest = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY || "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: anthropicModel(),
      max_tokens: maxOutputTokens(),
      stream: true,
      ...(system ? { system } : {}),
      messages: rest,
    }),
  });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(`LLM endpoint ${res.status}: ${detail.slice(0, 200)}`);
  }
  yield* sseDeltas(res.body, (json) =>
    json?.type === "content_block_delta" ? (json?.delta?.text ?? "") : ""
  );
}

/* ------------------------------------------------------------------ */
/* z-ai-web-dev-sdk (optional; used in the sandbox)                    */
/* ------------------------------------------------------------------ */

async function* zaiDeltas(messages: LlmMessage[]): AsyncIterable<string> {
  // Optional dependency: the ignore comments keep bundlers from trying to
  // resolve it at build time, and the ts-ignore keeps TypeScript happy when
  // the package (which ships without type declarations) isn't installed.
  // If it's not present, the import rejects, we catch, and the caller falls
  // back to the next provider.
  const mod = (await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */
    // @ts-ignore — optional runtime dependency, no bundled type declarations
    "z-ai-web-dev-sdk"
  ).catch(() => null)) as { default?: { create: () => Promise<any> } } | null;
  if (!mod?.default) throw new ProviderUnavailableError("z-ai-web-dev-sdk not installed");
  const zai = await mod.default.create();
  const stream = await zai.chat.completions.create({
    messages,
    thinking: { type: "disabled" },
    stream: true,
  });

  // The SDK yields chunks either as plain strings or as objects whose values
  // are raw BYTES (numbers). Bytes must be decoded as UTF-8 — never
  // String.fromCharCode, which would read each byte as a Latin-1 codepoint
  // and mangle ₹ / Devanagari / curly quotes. A single stateful TextDecoder
  // (stream: true) also survives multi-byte sequences split across chunks.
  const utf8 = new TextDecoder("utf-8");
  const toText = (part: unknown): string => {
    const vals = Object.values(part as Record<string, unknown>);
    if (vals.length && vals.every((v) => typeof v === "number")) {
      return utf8.decode(new Uint8Array(vals as number[]), { stream: true });
    }
    return String(part);
  };

  let buffer = "";
  for await (const part of stream as AsyncIterable<unknown>) {
    buffer += toText(part);
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (delta) yield delta as string;
      } catch {
        /* partial line — wait for more */
      }
    }
  }
  const tail = utf8.decode(); // flush any pending multi-byte remainder
  if (tail) buffer += tail;
  if (buffer.trim().startsWith("data:")) {
    const payload = buffer.trim().slice(5).trim();
    if (payload && payload !== "[DONE]") {
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (delta) yield delta as string;
      } catch {
        /* ignore */
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Shared SSE parsing                                                  */
/* ------------------------------------------------------------------ */

async function* sseDeltas(
  body: ReadableStream<Uint8Array>,
  pick: (json: any) => string
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const text = pick(JSON.parse(payload));
        if (text) yield text;
      } catch {
        /* partial line — wait for more */
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export async function createLlmStream(messages: LlmMessage[]): Promise<LlmStream> {
  const { provider, model, configured } = resolveProvider();
  if (!configured) throw new ProviderUnavailableError();

  if (provider === "openai") {
    return {
      provider,
      model,
      deltas: withModelFallback(openAiModelCandidates(), (m, signal) =>
        openaiDeltas(messages, m, signal),
      ),
    };
  }
  if (provider === "anthropic") {
    return { provider, model, deltas: anthropicDeltas(messages) };
  }
  // provider === "zai" — probe eagerly so the caller's fallback path can
  // catch ProviderUnavailableError before any SSE has been written.
  if (!(await probeZai())) throw new ProviderUnavailableError("z-ai-web-dev-sdk not installed");
  return { provider, model: model || "GLM", deltas: zaiDeltas(messages) };
}
