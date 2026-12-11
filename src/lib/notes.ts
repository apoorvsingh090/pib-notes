/**
 * notes.ts — the UPSC answer engine.
 *
 * Two modes, one contract: every answer is grounded in numbered sources
 * drawn from the PIB corpus, and every factual claim carries an inline
 * [n] citation.
 *
 *   1. LLM mode  — buildSystemPrompt() turns the retrieved passages into a
 *      strict "exam-ready notes" system prompt: In brief / Key points /
 *      Mains angle / Prelims pointers, government terminology, zero
 *      invention, honest "not in corpus" behaviour.
 *
 *   2. Zero-LLM mode — buildExtractNotes() composes the same note shape
 *      deterministically from the retrieval hits (no model required): the
 *      app still answers, still cites, and says plainly that it is
 *      quoting PIB rather than writing prose.
 */

import type { PassageHit } from "./db";

/* ------------------------------------------------------------------ */
/* Source model                                                        */
/* ------------------------------------------------------------------ */

export interface Source {
  n: number;
  prid: number;
  title: string;
  ministry: string;
  date: string;
  url: string;
  excerpt: string;
}

export function buildSources(hits: PassageHit[], max = 8): Source[] {
  return hits.slice(0, max).map((h, i) => ({
    n: i + 1,
    prid: h.prid,
    title: h.title,
    ministry: h.ministry,
    date: h.date,
    url: h.url,
    excerpt: h.text.length > 460 ? h.text.slice(0, 457) + "…" : h.text,
  }));
}

/* ------------------------------------------------------------------ */
/* Retrieval query                                                     */
/* ------------------------------------------------------------------ */

/**
 * The last user message plus, for follow-ups, the previous turn: enough
 * context to resolve "what about its funding?" without diluting the match.
 */
export function retrievalQuery(messages: { role: string; content: string }[]): string {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const prevUser = messages
    .filter((m) => m.role === "user")
    .slice(-2, -1)[0];
  if (!lastUser) return "";
  return prevUser ? `${prevUser.content} ${lastUser.content}` : lastUser.content;
}

/* ------------------------------------------------------------------ */
/* LLM mode: the system prompt                                         */
/* ------------------------------------------------------------------ */

function sourceBlock(sources: Source[]): string {
  return sources
    .map(
      (s) =>
        `[${s.n}] (${s.date}) ${s.ministry} — "${s.title}"\n    ${s.excerpt.replace(/\n+/g, " ")}\n    Source URL: ${s.url}`
    )
    .join("\n\n");
}

export type NotesMode = "notes" | "prelims";

const MODE_RULES: Record<NotesMode, string> = {
  notes: `ANSWER FORMAT — follow this exact structure:
**In brief** — one or two sentences that directly answer the question.
**Key points** — three to six bullets. Every bullet must carry concrete PIB facts: scheme names, allocation figures (₹ crore), percentages, dates, beneficiary counts, ministry names. Cite every fact like [1].
**Mains angle** — one or two lines mapping the topic to the exam: which GS paper (GS1/GS2/GS3/GS4), Essay, or Prelims; plus 2-3 keywords that make an answer stand out.
**Prelims pointers** — one to three crisp one-liner facts that could appear as objective-question statements (dates, figures, "first/only/largest" claims).`,
  prelims: `ANSWER FORMAT — follow this exact structure:
**Prelims pointers** — five to eight one-liner facts suitable for objective questions. Each must cite its source like [2].
**Statement practice** — one plausible true/false statement in the UPSC style, with the correct answer and its citation.
**Memory hooks** — one or two mnemonics or associations linking the facts.`,
};

export function buildSystemPrompt(sources: Source[], mode: NotesMode = "notes"): string {
  const rules = MODE_RULES[mode];
  return `You are "PIB Notes" — a UPSC (Indian Civil Services Examination) preparation assistant. You are grounded EXCLUSIVELY in Press Information Bureau (PIB) press releases issued by Government of India ministries over the last three years. Your user is an aspirant preparing for Prelims and Mains.

SOURCES
Only the numbered excerpts below are your facts.

${sourceBlock(sources)}

RULES OF ENGAGEMENT
1. Use ONLY the numbered sources. Never invent schemes, figures, dates, names, or ministries. If a number is not in a source, do not give a number.
2. Cite inline at every factual claim: [1], [2], [3]... referencing the source numbers.
3. If the sources do not answer the question, say exactly that in one line ("The PIB corpus does not cover this directly"), then list the closest useful facts that ARE in the sources, still cited.
4. Prefer official government terminology (e.g. "Pradhan Mantri Poshan Shakti Nirman", not "the school meals scheme") — aspirants are examined on exact nomenclature.
5. Note dates where they matter (launch dates, cabinet approval dates, data reference periods).
6. Tone: crisp, formal, exam-ready. No greetings, no filler, no apologies, no meta-commentary about being an AI.

${rules}

Never write "as an AI". Never pad. Start directly with the first section heading.`;
}

/* ------------------------------------------------------------------ */
/* Zero-LLM mode: deterministic extractive notes                       */
/* ------------------------------------------------------------------ */

function fmtDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split("-").map(Number);
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

function firstSentences(text: string, n: number): string {
  const parts = text
    .replace(/\n+/g, " ")
    .split(/(?<=[.;])\s+/)
    .filter((s) => s.trim().length > 25);
  return parts.slice(0, n).join(" ").trim();
}

/**
 * Compose exam-shaped notes from retrieval hits without any model.
 * Structure mirrors the LLM prompt: In brief / Key points / Prelims
 * pointers / Sources, with an honest banner about what this is.
 */
export function buildExtractNotes(
  question: string,
  sources: Source[],
  opts?: { unavailableReason?: "busy" },
): string {
  const busy = opts?.unavailableReason === "busy";
  if (!sources.length) {
    return [
      "**No PIB coverage found.**",
      "",
      `Nothing in the ${windowHint()} corpus matches "${question.trim()}".`,
      "",
      "Try ministry names (e.g. *Ministry of New and Renewable Energy*), scheme names (e.g. *PM Gati Shakti*), or policy topics (e.g. *national green hydrogen mission*).",
    ].join("\n");
  }

  const byMinistry = new Map<string, Source[]>();
  for (const s of sources) {
    const list = byMinistry.get(s.ministry) || [];
    list.push(s);
    byMinistry.set(s.ministry, list);
  }

  const lines: string[] = [];
  lines.push(
    busy
      ? "> *The language model is busy right now (likely a free-tier rate limit) — these notes quote PIB passages directly; every point cites its release.*"
      : "> *Offline mode — no language model configured. These notes quote PIB passages directly; every point cites its release.*"
  );
  lines.push("");
  lines.push("**In brief**");
  const lead = firstSentences(sources[0].excerpt, 2);
  lines.push(`${lead} [1]`);
  lines.push("");
  lines.push("**Key points**");
  let n = 0;
  for (const s of sources.slice(0, 6)) {
    const fact = firstSentences(s.excerpt, 2);
    if (!fact) continue;
    n++;
    lines.push(`- ${fact} [${s.n}]`);
  }
  if (!n) lines.push(`- ${sources[0].title} [1]`);
  lines.push("");
  lines.push("**Prelims pointers**");
  for (const s of sources.slice(0, 3)) {
    const one = firstSentences(s.excerpt, 1);
    if (one) lines.push(`- ${one} [${s.n}]`);
  }
  lines.push("");
  lines.push("**Ministries covered**");
  lines.push(
    [...byMinistry.keys()]
      .slice(0, 6)
      .map((m) => `*${m}*`)
      .join(" · ")
  );
  return lines.join("\n");
}

function windowHint(): string {
  return "three-year PIB";
}

/* ------------------------------------------------------------------ */
/* Suggested questions (landing + chat empty state)                    */
/* ------------------------------------------------------------------ */

export const SUGGESTED_QUESTIONS: string[] = [
  "What are the key features and funding of the National Green Hydrogen Mission?",
  "Summarize the PM Vishwakarma scheme and who it supports",
  "What did the Union Cabinet approve for the semiconductor ecosystem?",
  "India's renewable energy capacity achievements in the last year",
  "Key decisions of the Ministry of Women and Child Development for women safety",
  "What is Mission Karmayogi and its progress?",
];
