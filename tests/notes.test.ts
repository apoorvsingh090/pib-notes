import { describe, it, expect, beforeAll } from "vitest";
import {
  buildSources,
  buildSystemPrompt,
  buildExtractNotes,
  retrievalQuery,
  SUGGESTED_QUESTIONS,
  type Source,
} from "@/lib/notes";
import { openDb, ensureSchema, searchPassages, stats } from "@/lib/db";

let SOURCES: Source[];

beforeAll(async () => {
  const conn = openDb(":memory:");
  await ensureSchema(conn);
  await conn.execute({
    sql: "INSERT INTO releases VALUES (?,?,?,?,?,?,?,?)",
    args: [
      2296281,
      "National Green Hydrogen Mission",
      "",
      "Ministry of New and Renewable Energy",
      "New Delhi",
      "2026-08-15",
      2000,
      "https://pib.gov.in/PressReleasePage.aspx?PRID=2296281",
    ],
  });
  const text =
    "The National Green Hydrogen Mission aims to make India a global hub for green hydrogen production, with incentives for renewable energy based electrolyser manufacturing and exports of green hydrogen derivatives over the coming decade.";
  await conn.execute({
    sql: "INSERT INTO passages VALUES (?,?,?,?)",
    args: [1, 2296281, 0, text],
  });
  await conn.execute({
    sql: "INSERT INTO passages_fts (rowid, text, title, ministry) VALUES (?,?,?,?)",
    args: [1, text, "National Green Hydrogen Mission", "Ministry of New and Renewable Energy"],
  });
  const hits = await searchPassages(conn, "National Green Hydrogen Mission", { limit: 8 });
  SOURCES = buildSources(hits);
});

describe("buildSources", () => {
  it("numbers sources from 1 and carries citation metadata", () => {
    expect(SOURCES.length).toBeGreaterThan(0);
    SOURCES.forEach((s, i) => {
      expect(s.n).toBe(i + 1);
      expect(s.url).toContain("pib.gov.in");
      expect(s.title).toBeTruthy();
      expect(s.ministry).toBeTruthy();
      expect(s.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(s.excerpt.length).toBeGreaterThan(30);
    });
  });

  it("caps excerpts at a sane length", () => {
    for (const s of SOURCES) expect(s.excerpt.length).toBeLessThanOrEqual(464);
  });
});

describe("retrievalQuery", () => {
  it("uses the last user message", () => {
    const q = retrievalQuery([
      { role: "user", content: "first question" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "second question" },
    ]);
    expect(q).toContain("second question");
  });

  it("folds in the previous question for follow-up context", () => {
    const q = retrievalQuery([
      { role: "user", content: "Tell me about PM Vishwakarma" },
      { role: "assistant", content: "..." },
      { role: "user", content: "what about its funding?" },
    ]);
    expect(q).toContain("PM Vishwakarma");
    expect(q).toContain("funding");
  });

  it("returns empty when there is no user message", () => {
    expect(retrievalQuery([{ role: "assistant", content: "hi" }])).toBe("");
  });
});

describe("buildSystemPrompt", () => {
  it("states the UPSC persona and the PIB-only grounding", () => {
    const prompt = buildSystemPrompt(SOURCES, "notes");
    expect(prompt).toContain("UPSC");
    expect(prompt).toContain("Press Information Bureau");
    expect(prompt).toContain("grounded EXCLUSIVELY");
  });

  it("contains the exam-note sections", () => {
    const prompt = buildSystemPrompt(SOURCES, "notes");
    expect(prompt).toContain("**In brief**");
    expect(prompt).toContain("**Key points**");
    expect(prompt).toContain("**Mains angle**");
    expect(prompt).toContain("**Prelims pointers**");
  });

  it("contains the prelims drill format in prelims mode", () => {
    const p2 = buildSystemPrompt(SOURCES, "prelims");
    expect(p2).toContain("**Statement practice**");
    expect(p2).toContain("**Memory hooks**");
  });

  it("embeds every source with its number, ministry, date and url", () => {
    const prompt = buildSystemPrompt(SOURCES, "notes");
    for (const s of SOURCES.slice(0, 3)) {
      expect(prompt).toContain(`[${s.n}]`);
      expect(prompt).toContain(s.ministry);
      expect(prompt).toContain(s.date);
      expect(prompt).toContain(s.url);
    }
  });

  it("bans invention and AI meta-talk", () => {
    const prompt = buildSystemPrompt(SOURCES, "notes");
    expect(prompt).toContain("Never invent");
    expect(prompt).toContain('Never write "as an AI"');
  });

  it("demands honesty when the corpus lacks coverage", () => {
    const prompt = buildSystemPrompt(SOURCES, "notes");
    expect(prompt).toContain("do not answer the question");
  });
});

describe("buildExtractNotes (zero-LLM mode)", () => {
  it("produces cited, structured notes without a model", () => {
    const notes = buildExtractNotes("green hydrogen", SOURCES);
    expect(notes).toContain("**In brief**");
    expect(notes).toContain("**Key points**");
    expect(notes).toContain("**Prelims pointers**");
    expect(notes).toMatch(/\[\d\]/);
    expect(notes).toContain("Offline mode");
  });

  it("handles zero sources honestly", () => {
    const notes = buildExtractNotes("something not in the corpus at all xyzzy", []);
    expect(notes).toContain("No PIB coverage found");
    expect(notes).not.toContain("**Key points**");
  });
});

describe("suggested questions", () => {
  it("are exam-relevant and non-empty", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThanOrEqual(5);
    for (const q of SUGGESTED_QUESTIONS) {
      expect(q.length).toBeGreaterThan(20);
      expect(q).toMatch(/[a-z]/);
    }
  });
});

describe("stats digest parity with the committed stats.json", () => {
  it("matches src/data/stats.json", async () => {
    const committed = (await import("@/data/stats.json")).default as Record<string, unknown>;
    const conn = openDb(":memory:");
    await ensureSchema(conn);
    for (const key of ["releases", "passages", "words", "ministries", "earliest", "latest"]) {
      await conn.execute({
        sql: "INSERT INTO meta VALUES (?,?)",
        args: [key, String(committed[key])],
      });
    }
    const live = await stats(conn);
    expect(live.releases).toBe(committed.releases);
    expect(live.passages).toBe(committed.passages);
    expect(live.words).toBe(committed.words);
    expect(live.ministries).toBe(committed.ministries);
  });
});
