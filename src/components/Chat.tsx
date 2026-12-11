"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { NoteProse } from "./Markdownish";
import { SourcesPanel, scrollToSource, useStats, StatsStrip, type Source } from "./Sources";
import { SUGGESTED_QUESTIONS } from "@/lib/notes";

interface Msg {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
}

type Mode = "notes" | "prelims";

const SUGGESTION_TAGS: Record<string, string> = {
  0: "GS3 · ENERGY",
  1: "GS2 · SCHEMES",
  2: "GS3 · INDUSTRY",
  3: "GS3 · ENVIRONMENT",
  4: "GS2 · GOVERNANCE",
  5: "GS2 · CAPACITY BUILDING",
};

const STATUS_LINES = [
  "retrieving PIB passages…",
  "scanning three years of releases…",
  "ranking passages against your question…",
  "assembling exam-ready notes…",
  "checking ministry and dates…",
];

const STORAGE_KEY = "pib-notes-chat-v1";

export default function Chat({ ministries }: { ministries: string[] }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<Mode>("notes");
  const [ministry, setMinistry] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusIdx, setStatusIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bootstrapped = useRef(false);
  const searchParams = useSearchParams();
  const started = messages.length > 0;
  const stats = useStats();

  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const msgs = JSON.parse(saved);
        if (Array.isArray(msgs) && msgs.length) setMessages(msgs);
      }
    } catch {}
    const q = searchParams.get("q");
    if (q) {
      setInput(q);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [searchParams]);

  useEffect(() => {
    if (!messages.length) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    } catch {}
  }, [messages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setStatusIdx((i) => (i + 1) % STATUS_LINES.length), 1400);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(140, el.scrollHeight) + "px";
  }, [input]);

  // "/" focuses input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement !== inputRef.current) {
        const tag = (document.activeElement?.tagName || "").toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
          inputRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function send(question?: string) {
    const q = (question ?? input).trim();
    if (!q || busy) return;
    setInput("");
    setError(null);
    const history = [...messages, { role: "user" as const, content: q }];
    setMessages(history);
    setBusy(true);

    let answer = "";
    let sources: Source[] = [];
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: history,
          mode,
          ministry: ministry || undefined,
        }),
      });
      if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => null);
        if (typeof detail?.error === "string") throw new Error(detail.error);
        const retryAfter = res.headers.get("retry-after");
        throw new Error(
          res.status === 429
            ? `Rate limited${retryAfter ? ` — retry in ${retryAfter}s` : ""}`
            : `server error ${res.status}`
        );
      }

      // NDJSON: one JSON object per line
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let streamDone = false;
      while (!streamDone) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let evt: any;
          try {
            evt = JSON.parse(trimmed);
          } catch {
            continue;
          }
          if (evt.type === "sources") {
            sources = evt.sources || [];
            setMessages((prev) => {
              const next = [...prev];
              next[next.length - 1] = { ...next[next.length - 1], sources };
              return next;
            });
          } else if (evt.type === "delta") {
            answer += evt.text;
            setMessages((prev) => {
              const next = [...prev];
              if (next[next.length - 1]?.role === "assistant") {
                next[next.length - 1] = { ...next[next.length - 1], content: answer };
              } else {
                next.push({ role: "assistant", content: answer, sources });
              }
              return next;
            });
          } else if (evt.type === "done") {
            streamDone = true;
          } else if (evt.type === "error") {
            throw new Error(evt.message || "stream error");
          }
        }
      }
      if (!answer.trim()) throw new Error("empty response — try again");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "something broke";
      setError(msg);
      setMessages((prev) => prev.filter((m) => m.role !== "assistant" || m.content.trim()));
    } finally {
      setBusy(false);
    }
  }

  function copyAnswer(i: number, text: string, srcs?: Source[]) {
    const srcLines = (srcs || [])
      .map((s) => `[${s.n}] ${s.ministry} (${s.date}) — ${s.title} — ${s.url}`)
      .join("\n");
    navigator.clipboard
      .writeText(srcLines ? `${text}\n\nReferences:\n${srcLines}` : text)
      .then(() => {
        setCopied(i);
        setTimeout(() => setCopied(null), 1500);
      })
      .catch(() => {});
  }

  const landing = !started;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6">
      {landing ? (
        <div className="pt-12 sm:pt-16 pb-10 rise">
          <div className="stamp mb-4">FOR UPSC CIVIL SERVICES ASPIRANTS</div>
          <h1 className="display text-[clamp(2.6rem,8.5vw,5.2rem)] text-[#17202e]">
            Every PIB release.
            <br />
            Three years.
            <br />
            <span className="text-[#d96d17]">Zero noise.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-[15px] leading-relaxed text-[#55606f]">
            The complete English{" "}
            <span className="text-[#17202e] font-medium">Press Information Bureau</span>{" "}
            archive — every ministry, every scheme, every cabinet decision — indexed
            passage by passage. Ask anything from your current-affairs syllabus and get{" "}
            <span className="text-[#17202e] font-medium">exam-ready notes</span>: a brief
            answer, key points with figures, a mains angle, and prelims pointers — every
            claim cited to the exact government release.
          </p>

          <div className="mt-8">
            <StatsStrip stats={stats} />
          </div>

          <div className="mt-9">
            <div className="mono text-[10px] tracking-[0.18em] text-[#8a94a0] mb-3">
              START WITH A QUESTION
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {SUGGESTED_QUESTIONS.map((q, idx) => (
                <button
                  key={q}
                  onClick={() => send(q)}
                  className="text-left rounded-lg border border-[#e3dccc] bg-[#fffefb] px-4 py-3 card-hover group"
                >
                  <span className="mono text-[9px] tracking-[0.12em] text-[#b45410]">
                    {SUGGESTION_TAGS[String(idx)] ?? "CURRENT AFFAIRS"}
                  </span>
                  <span className="block text-[13.5px] text-[#3a4454] group-hover:text-[#17202e] mt-1 leading-snug">
                    {q}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {started ? (
        <div className="pt-8 pb-40 space-y-8">
          {messages.map((m, i) =>
            m.role === "user" ? (
              <div key={i} className="flex justify-end rise">
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#12325f] px-4 py-2.5 text-[14.5px] text-[#f4f6fa] leading-relaxed">
                  {m.content}
                </div>
              </div>
            ) : (
              <div key={i} className="rise">
                <div className="flex items-center gap-2.5 mb-3">
                  <span className="w-7 h-7 grid place-items-center bg-[#d96d17] text-white display text-[14px] rounded-sm shrink-0">
                    N
                  </span>
                  <span className="display text-[15px] text-[#17202e] tracking-wide">
                    PIB Notes
                  </span>
                  <span className="mono text-[9px] text-[#8a94a0] border border-[#e3dccc] rounded px-1.5 py-0.5">
                    {mode === "notes" ? "MAINS NOTES" : "PRELIMS DRILL"}
                  </span>
                  {m.sources && m.sources.length > 0 && (
                    <span className="mono text-[9px] text-[#8a94a0]">
                      · {m.sources.length} references
                    </span>
                  )}
                  {!busy && i === messages.length - 1 && (
                    <button
                      onClick={() => copyAnswer(i, m.content, m.sources)}
                      className="mono text-[9px] text-[#8a94a0] hover:text-[#b45410] border border-[#e3dccc] rounded px-1.5 py-0.5 transition-colors ml-auto"
                    >
                      {copied === i ? "COPIED ✓" : "COPY + REFS"}
                    </button>
                  )}
                </div>
                <div className="pl-0 sm:pl-[38px]">
                  <div className="border-l-2 border-[#d96d17] pl-4 sm:pl-5">
                    <NoteProse
                      text={m.content}
                      caret={busy && i === messages.length - 1}
                      onCite={(n) => scrollToSource(n, `ans-${i}`)}
                    />
                    {!busy && i === messages.length - 1 && m.sources && (
                      <SourcesPanel sources={m.sources} prefixId={`ans-${i}`} />
                    )}
                  </div>
                </div>
              </div>
            )
          )}
          {busy && !messages[messages.length - 1]?.content && (
            <div className="rise">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 grid place-items-center bg-[#d96d17] text-white display text-[14px] rounded-sm shrink-0">
                  N
                </span>
                <span className="display text-[15px] text-[#17202e] tracking-wide">
                  PIB Notes
                </span>
              </div>
              <div className="pl-0 sm:pl-[38px]">
                <div className="border-l-2 border-[#e3dccc] pl-4 sm:pl-5">
                  <div className="mono text-[11.5px] text-[#55606f] caret">
                    {STATUS_LINES[statusIdx]}
                  </div>
                </div>
              </div>
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-[#b3261e] bg-[#fdf3f2] px-4 py-3 text-[13px] text-[#b3261e]">
              The archive tripped over itself ({error}).{" "}
              <button className="underline" onClick={() => send()}>
                Try again
              </button>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      ) : null}

      {/* input dock */}
      <div className={landing ? "mt-10" : "fixed bottom-0 left-0 right-0 z-40"}>
        {started && (
          <div className="h-14 bg-gradient-to-t from-[#faf7f0] via-[#faf7f0dd] to-transparent pointer-events-none" />
        )}
        <div className={started ? "bg-[#faf7f0f2] backdrop-blur-md hairline" : ""}>
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3">
            <div className="flex items-end gap-2 rounded-xl border border-[#d3cab4] bg-[#fffefb] focus-within:border-[#d96d17] transition-colors p-2">
              <textarea
                ref={inputRef}
                maxLength={2000}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder={
                  started
                    ? "Follow up — every answer still cites its releases…"
                    : "Ask about schemes, cabinet decisions, missions, indices, appointments… (press / to focus)"
                }
                className="flex-1 bg-transparent resize-none outline-none text-[14.5px] leading-relaxed text-[#17202e] placeholder:text-[#8a94a0] px-2 py-1.5 max-h-[140px]"
              />
              <div className="flex items-center gap-2 pb-0.5">
                {started && (
                  <button
                    onClick={() => {
                      setMessages([]);
                      setError(null);
                      localStorage.removeItem(STORAGE_KEY);
                    }}
                    title="Clear conversation"
                    className="mono text-[9.5px] tracking-[0.1em] px-2 py-1.5 rounded-md border border-[#e3dccc] text-[#55606f] hover:text-[#b3261e] hover:border-[#b3261e] transition-colors whitespace-nowrap"
                  >
                    ✕ RESET
                  </button>
                )}
                <select
                  value={ministry}
                  onChange={(e) => setMinistry(e.target.value)}
                  title="Restrict retrieval to one ministry"
                  className="mono text-[9.5px] tracking-[0.05em] px-2 py-1.5 rounded-md border border-[#e3dccc] bg-[#fffefb] text-[#55606f] outline-none hover:border-[#d3cab4] transition-colors max-w-[9.5rem] cursor-pointer"
                >
                  <option value="">ALL MINISTRIES</option>
                  {ministries.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => setMode(mode === "notes" ? "prelims" : "notes")}
                  title="Toggle answer style"
                  className="mono text-[9.5px] tracking-[0.1em] px-2 py-1.5 rounded-md border border-[#e3dccc] text-[#55606f] hover:text-[#17202e] hover:border-[#d3cab4] transition-colors whitespace-nowrap"
                >
                  {mode === "notes" ? "📝 MAINS NOTES" : "🎯 PRELIMS DRILL"}
                </button>
                <button
                  onClick={() => send()}
                  disabled={busy || !input.trim()}
                  className="display text-[15px] px-4 py-1.5 rounded-md bg-[#12325f] text-white hover:bg-[#d96d17] disabled:opacity-30 disabled:cursor-not-allowed transition-colors tracking-wider"
                >
                  ASK
                </button>
              </div>
            </div>
            {landing && (
              <div className="mono text-[9.5px] text-[#8a94a0] mt-2 text-center">
                GROUNDED IN{" "}
                {stats ? stats.releases.toLocaleString("en-IN") : "…"} PIB RELEASES ·
                EVERY CLAIM CITED TO THE OFFICIAL RELEASE · WORKS WITHOUT AN LLM KEY
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
