import { NextRequest } from "next/server";
import { db, searchPassages } from "@/lib/db";
import {
  buildSources,
  buildSystemPrompt,
  buildExtractNotes,
  retrievalQuery,
  type NotesMode,
} from "@/lib/notes";
import { createLlmStream, resolveProvider, ProviderUnavailableError } from "@/lib/llm";
import { checkChatRateLimit, clientIpFromHeaders } from "@/lib/rateLimit";

/** Abuse guards for the public endpoint: bounds cost on free/paid quotas. */
const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 2000;
const MAX_TOTAL_CHARS = 8000;

export const runtime = "nodejs";
export const maxDuration = 120;

interface Msg {
  role: string;
  content: string;
}

function ndjsonResponse(stream: ReadableStream): Response {
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    // ---- rate limit first: cheap rejection before any retrieval/LLM spend
    const rl = checkChatRateLimit(clientIpFromHeaders(req.headers));
    if (!rl.ok) {
      return new Response(
        JSON.stringify({
          error: `Rate limited — too many questions. Try again in ${rl.retryAfterSec}s.`,
        }),
        {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": String(rl.retryAfterSec),
            "x-ratelimit-limit": String(rl.limit),
            "x-ratelimit-remaining": "0",
          },
        }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || !Array.isArray(body.messages)) {
      return new Response(JSON.stringify({ error: "messages array required" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    const raw: unknown[] = body.messages.slice(-MAX_MESSAGES);
    const messages: Msg[] = [];
    let totalChars = 0;
    for (const m of raw) {
      if (!m || typeof m !== "object") {
        return new Response(JSON.stringify({ error: "invalid message" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const content = (m as { content?: unknown }).content;
      if (typeof content !== "string") {
        return new Response(JSON.stringify({ error: "message content must be text" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      if (content.length > MAX_MESSAGE_CHARS) {
        return new Response(
          JSON.stringify({
            error: `Message too long (max ${MAX_MESSAGE_CHARS} characters).`,
          }),
          { status: 413, headers: { "content-type": "application/json" } }
        );
      }
      totalChars += content.length;
      messages.push({
        role: typeof (m as { role?: unknown }).role === "string" ? (m as Msg).role : "user",
        content,
      });
    }
    if (totalChars > MAX_TOTAL_CHARS) {
      return new Response(
        JSON.stringify({ error: `Conversation too long (max ${MAX_TOTAL_CHARS} characters).` }),
        { status: 413, headers: { "content-type": "application/json" } }
      );
    }
    const mode: NotesMode = body?.mode === "prelims" ? "prelims" : "notes";
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser || !lastUser.content.trim()) {
      return new Response(JSON.stringify({ error: "empty message" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }

    // ---- retrieval (with optional filters from the client)
    const query = retrievalQuery(messages);
    const hits = await searchPassages(db(), query, {
      ministry: typeof body?.ministry === "string" && body.ministry ? body.ministry : undefined,
      from: typeof body?.from === "string" && body.from ? body.from : undefined,
      to: typeof body?.to === "string" && body.to ? body.to : undefined,
      limit: 48,
    });
    const sources = buildSources(hits);

    const encoder = new TextEncoder();
    const { provider, model, configured } = resolveProvider();
    const llmMessages = [
      { role: "system" as const, content: buildSystemPrompt(sources, mode) },
      ...messages.map((m) => ({
        role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
        content: m.content,
      })),
    ];

    // ---- no LLM configured: stream the extractive notes (still cited)
    if (!configured) {
      const answer = buildExtractNotes(lastUser.content, sources);
      const stream = new ReadableStream({
        async start(controller) {
          const send = (obj: unknown) =>
            controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
          send({ type: "sources", sources });
          for (let i = 0; i < answer.length; i += 64) {
            send({ type: "delta", text: answer.slice(i, i + 64) });
            await new Promise((r) => setTimeout(r, 12));
          }
          send({ type: "done", provider: "retrieval-only" });
          controller.close();
        },
      });
      return ndjsonResponse(stream);
    }

    // ---- LLM stream
    let deltas: AsyncIterable<string>;
    try {
      const llm = await createLlmStream(llmMessages);
      deltas = llm.deltas;
    } catch (err) {
      if (err instanceof ProviderUnavailableError) {
        const answer = buildExtractNotes(lastUser.content, sources);
        const stream = new ReadableStream({
          async start(controller) {
            const send = (obj: unknown) =>
              controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
            send({ type: "sources", sources });
            for (let i = 0; i < answer.length; i += 64) {
              send({ type: "delta", text: answer.slice(i, i + 64) });
              await new Promise((r) => setTimeout(r, 12));
            }
            send({ type: "done", provider: "retrieval-only" });
            controller.close();
          },
        });
        return ndjsonResponse(stream);
      }
      throw err;
    }

    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj: unknown) =>
          controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        send({ type: "sources", sources });
        let produced = false;
        try {
          for await (const text of deltas) {
            if (text) {
              produced = true;
              send({ type: "delta", text });
            }
          }
          if (!produced) throw new Error("model returned an empty response");
          send({ type: "done", provider, model });
        } catch (e) {
          if (!produced) {
            // Model failed before producing anything (e.g. free-tier 429):
            // degrade to the cited extractive notes instead of an error.
            // Sources were already sent above, so only deltas follow.
            const detail = (e instanceof Error ? e.message : "stream error").slice(0, 180);
            console.error("LLM stream failed before output; serving retrieval-only:", detail);
            const answer = buildExtractNotes(lastUser.content, sources, {
              unavailableReason: "busy",
            });
            for (let i = 0; i < answer.length; i += 512) {
              send({ type: "delta", text: answer.slice(i, i + 512) });
            }
            send({
              type: "done",
              provider: "retrieval-only",
              note: `llm-unavailable: ${detail}`,
            });
          } else {
            send({ type: "done", provider, model, note: "stream ended early" });
          }
        }
        controller.close();
      },
    });
    return ndjsonResponse(stream);
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "internal error" }),
      { status: 500, headers: { "content-type": "application/json" } }
    );
  }
}
