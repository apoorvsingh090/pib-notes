/**
 * db.ts — SQLite FTS5 retrieval over the PIB corpus, via libSQL.
 *
 * The whole 3-year PIB archive (~48k releases) is indexed in SQLite FTS5
 * (built by pipeline/build_corpus.py). In production that database lives
 * in Turso and is queried over HTTP via `@libsql/client` — no DB file in
 * the deployment, so the app runs serverless. Locally/Docker, with no
 * TURSO_* env set, it falls back to the file at data/corpus.db. The remote
 * DB is populated by scripts/migrate-to-turso.mjs (see README "Deploy").
 *
 *   - searchPassages(): bm25-ranked passage search with ministry/date
 *     filters, UPSC synonym expansion (GST -> "goods and services tax",
 *     MSP -> "minimum support price", ...) and release-level dedupe so
 *     one question surfaces many ministries instead of one release eight
 *     times.
 *   - getRelease() / listReleases(): full record access for the browse UI.
 *   - stats(): corpus numbers for the landing page (from the `meta` table).
 *
 * All accessors are async (remote libSQL is a network call) and degrade to
 * empty results instead of throwing when no database is configured/built,
 * so pages render empty-but-working rather than crashing.
 */
import { createClient, type Client } from "@libsql/client";

export type { Client };
import fs from "node:fs";
import path from "node:path";

const DB_PATH = path.join(process.cwd(), "data", "corpus.db");
const LOCAL_DB_URL = "file:data/corpus.db";

/** Keep in sync with SCHEMA in pipeline/build_corpus.py. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS releases (
    prid     INTEGER PRIMARY KEY,
    title    TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    ministry TEXT NOT NULL,
    city     TEXT NOT NULL DEFAULT '',
    date     TEXT NOT NULL,
    words    INTEGER NOT NULL DEFAULT 0,
    url      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS passages (
    pid  INTEGER PRIMARY KEY,
    prid INTEGER NOT NULL REFERENCES releases(prid),
    ord  INTEGER NOT NULL,
    text TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(
    text, title, ministry,
    tokenize = "porter unicode61 remove_diacritics 2"
);
CREATE INDEX IF NOT EXISTS idx_passages_prid ON passages(prid);
CREATE INDEX IF NOT EXISTS idx_releases_ministry ON releases(ministry);
CREATE INDEX IF NOT EXISTS idx_releases_date ON releases(date);
CREATE TABLE IF NOT EXISTS ministries (
    name TEXT PRIMARY KEY,
    n    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Create the schema on a fresh database (tests + migration; never per-request). */
export async function ensureSchema(db: Client): Promise<void> {
  await db.executeMultiple(SCHEMA);
}

/**
 * Open a libSQL client for a local file (or ":memory:"). Used by tests and
 * the Turso migration script; the app itself uses db().
 */
export function openDb(file: string = DB_PATH): Client {
  if (
    file === ":memory:" ||
    file.startsWith("file:") ||
    file.startsWith("libsql:") ||
    file.startsWith("http")
  ) {
    return createClient({ url: file });
  }
  return createClient({ url: `file:${file}` });
}

let _db: Client | null = null;

/**
 * Shared app client. With TURSO_DATABASE_URL (+ optional TURSO_AUTH_TOKEN)
 * set, talks to the remote Turso database over HTTP; otherwise falls back
 * to the local corpus.db built by `npm run build:db`.
 */
export function db(): Client {
  if (_db) return _db;
  const url = (process.env.TURSO_DATABASE_URL || "").trim();
  const authToken = (process.env.TURSO_AUTH_TOKEN || "").trim() || undefined;
  _db = url ? createClient({ url, authToken }) : createClient({ url: LOCAL_DB_URL });
  return _db;
}

export function dbExists(): boolean {
  return fs.existsSync(DB_PATH);
}

/* Value coercion: libsql may return INTEGERs as numbers or strings. */
function num(v: unknown): number {
  return v == null ? 0 : Number(v);
}
function str(v: unknown): string {
  return v == null ? "" : String(v);
}

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface PassageHit {
  pid: number;
  prid: number;
  ord: number;
  text: string;
  title: string;
  ministry: string;
  date: string;
  url: string;
  score: number;
}

export interface ReleaseRecord {
  prid: number;
  title: string;
  subtitle: string;
  ministry: string;
  city: string;
  date: string;
  words: number;
  url: string;
  passages: { ord: number; text: string }[];
}

export interface SearchOpts {
  ministry?: string;
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
  limit?: number;
}

export interface CorpusStats {
  releases: number;
  passages: number;
  words: number;
  ministries: number;
  earliest: string;
  latest: string;
}

/* ------------------------------------------------------------------ */
/* Query preparation: UPSC synonym expansion                           */
/* ------------------------------------------------------------------ */

/**
 * Abbreviations and exam-speak -> official release vocabulary. Applied to
 * queries (not the index) as OR-alternatives so "MSP" also matches
 * "minimum support price". FTS5's porter stemmer handles the rest of the
 * morphology (plurals, -ing, -ed).
 */
const SYNONYMS: Record<string, string[]> = {
  gst: ["goods services tax", "gst"],
  msp: ["minimum support price", "msp"],
  ayushman: ["ayushman", "pmjay", "jan arogya"],
  gatishakti: ["gati shakti", "gatishakti"],
  msme: ["micro small medium enterprises", "msme"],
  dbt: ["direct benefit transfer", "dbt"],
  nep: ["national education policy", "nep"],
  nmc: ["national medical commission", "nmc"],
  rbi: ["reserve bank india", "rbi"],
  greencredit: ["green credit"],
  pmla: ["prevention money laundering", "pmla"],
  csr: ["corporate social responsibility", "csr"],
  fpo: ["farmer producer organisation", "fpo"],
  pli: ["production linked incentive", "pli"],
};

const FILLER = new Set([
  "what", "whats", "are", "is", "the", "a", "an", "of", "in", "on", "for",
  "to", "and", "or", "explain", "describe", "tell", "me", "about", "list",
  "give", "some", "key", "points", "notes", "note", "make", "write", "down",
  "brief", "briefly", "detail", "details", "recent", "latest", "current",
  "affairs", "upsc", "exam", "question", "answer", "discuss", "critically",
  "how", "why", "which", "who", "when", "was", "were", "did", "do", "does",
  "please", "i", "want", "need", "know", "summarize", "summary", "overview",
  "mention", "mentioned", "regarding", "with", "respect", "between", "from",
]);

/** FTS5-safe single term. */
function ftsTerm(w: string): string {
  return w.replace(/["^*()\-]/g, "");
}

/** Build an FTS5 MATCH expression from a natural-language question. */
export function buildMatch(query: string): string {
  const raw = query
    .toLowerCase()
    .replace(/[₹]/g, " rs ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
  const terms: string[] = [];
  for (const w of raw) {
    if (FILLER.has(w)) continue;
    const syn = SYNONYMS[w];
    if (syn) {
      for (const s of syn) {
        for (const t of s.split(/\s+/)) {
          const clean = ftsTerm(t);
          if (clean.length > 1) terms.push(`${clean}*`);
        }
      }
    } else {
      const clean = ftsTerm(w);
      if (clean.length > 1 && clean.length < 25) terms.push(`${clean}*`);
    }
  }
  const uniq = [...new Set(terms)];
  if (!uniq.length) return "";
  // OR-expression keeps recall high; bm25 ranking handles precision.
  return uniq.slice(0, 40).join(" OR ");
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

const SEARCH_SQL = `
  SELECT p.pid AS pid, p.ord AS ord, p.text AS text,
         r.prid AS prid, r.title AS title, r.ministry AS ministry,
         r.date AS date, r.url AS url,
         bm25(passages_fts, 1.0, 4.0, 0.35) AS score
  FROM passages_fts
  JOIN passages p ON p.pid = passages_fts.rowid
  JOIN releases r ON r.prid = p.prid
  WHERE passages_fts MATCH ?
    AND (? = '' OR r.ministry = ?)
    AND (? = '' OR r.date >= ?)
    AND (? = '' OR r.date <= ?)
  ORDER BY score, r.date DESC
  LIMIT ?
`;

/** Dedupe policy: at most `perRelease` passages per release. */
function dedupe(hits: PassageHit[], perRelease = 2): PassageHit[] {
  const seen = new Map<number, number>();
  const out: PassageHit[] = [];
  for (const h of hits) {
    const n = seen.get(h.prid) || 0;
    if (n >= perRelease) continue;
    seen.set(h.prid, n + 1);
    out.push(h);
  }
  return out;
}

export async function searchPassages(
  conn: Client,
  query: string,
  opts: SearchOpts = {},
): Promise<PassageHit[]> {
  const match = buildMatch(query);
  if (!match) return [];
  const { ministry = "", from = "", to = "" } = opts;
  const limit = opts.limit ?? 40;
  try {
    const res = await conn.execute({
      sql: SEARCH_SQL,
      args: [match, ministry, ministry, from, from, to, to, limit],
    });
    return dedupe(
      res.rows.map((r) => ({
        pid: num(r.pid),
        prid: num(r.prid),
        ord: num(r.ord),
        text: str(r.text),
        title: str(r.title),
        ministry: str(r.ministry),
        date: str(r.date),
        url: str(r.url),
        score: num(r.score),
      })),
    );
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Releases & facets                                                   */
/* ------------------------------------------------------------------ */

export async function getRelease(conn: Client, prid: number): Promise<ReleaseRecord | null> {
  try {
    const rRes = await conn.execute({
      sql: "SELECT prid, title, subtitle, ministry, city, date, words, url FROM releases WHERE prid = ?",
      args: [prid],
    });
    const r = rRes.rows[0];
    if (!r) return null;
    const pRes = await conn.execute({
      sql: "SELECT ord, text FROM passages WHERE prid = ? ORDER BY ord",
      args: [prid],
    });
    return {
      prid: num(r.prid),
      title: str(r.title),
      subtitle: str(r.subtitle),
      ministry: str(r.ministry),
      city: str(r.city),
      date: str(r.date),
      words: num(r.words),
      url: str(r.url),
      passages: pRes.rows.map((p) => ({ ord: num(p.ord), text: str(p.text) })),
    };
  } catch {
    return null;
  }
}

export interface ReleaseListItem {
  prid: number;
  title: string;
  ministry: string;
  date: string;
  words: number;
  url: string;
}

function rowToListItem(r: Record<string, unknown>): ReleaseListItem {
  return {
    prid: num(r.prid),
    title: str(r.title),
    ministry: str(r.ministry),
    date: str(r.date),
    words: num(r.words),
    url: str(r.url),
  };
}

export async function listReleases(
  conn: Client,
  opts: {
    ministry?: string;
    from?: string;
    to?: string;
    q?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: ReleaseListItem[]; total: number }> {
  const ministry = opts.ministry ?? "";
  const from = opts.from ?? "";
  const to = opts.to ?? "";
  const q = opts.q?.trim() ?? "";
  const limit = Math.min(opts.limit ?? 30, 200);
  const offset = opts.offset ?? 0;

  try {
    if (q) {
      const match = buildMatch(q);
      if (match) {
        const totalRes = await conn.execute({
          sql: `SELECT COUNT(DISTINCT r.prid) AS n
             FROM passages_fts
             JOIN passages p ON p.pid = passages_fts.rowid
             JOIN releases r ON r.prid = p.prid
             WHERE passages_fts MATCH ?
               AND (? = '' OR r.ministry = ?)
               AND (? = '' OR r.date >= ?) AND (? = '' OR r.date <= ?)`,
          args: [match, ministry, ministry, from, from, to, to],
        });
        const total = num(totalRes.rows[0]?.n);
        const itemsRes = await conn.execute({
          sql: `SELECT DISTINCT r.prid AS prid, r.title AS title, r.ministry AS ministry,
                   r.date AS date, r.words AS words, r.url AS url
           FROM passages_fts
           JOIN passages p ON p.pid = passages_fts.rowid
           JOIN releases r ON r.prid = p.prid
           WHERE passages_fts MATCH ?
             AND (? = '' OR r.ministry = ?)
             AND (? = '' OR r.date >= ?) AND (? = '' OR r.date <= ?)
           ORDER BY r.date DESC, r.prid DESC LIMIT ? OFFSET ?`,
          args: [match, ministry, ministry, from, from, to, to, limit, offset],
        });
        return { items: itemsRes.rows.map((r) => rowToListItem(r as Record<string, unknown>)), total };
      }
    }
    const totalRes = await conn.execute({
      sql: `SELECT COUNT(*) AS n FROM releases
         WHERE (? = '' OR ministry = ?)
           AND (? = '' OR date >= ?) AND (? = '' OR date <= ?)`,
      args: [ministry, ministry, from, from, to, to],
    });
    const total = num(totalRes.rows[0]?.n);
    const itemsRes = await conn.execute({
      sql: `SELECT prid, title, ministry, date, words, url FROM releases
       WHERE (? = '' OR ministry = ?)
         AND (? = '' OR date >= ?) AND (? = '' OR date <= ?)
       ORDER BY date DESC, prid DESC LIMIT ? OFFSET ?`,
      args: [ministry, ministry, from, from, to, to, limit, offset],
    });
    return { items: itemsRes.rows.map((r) => rowToListItem(r as Record<string, unknown>)), total };
  } catch {
    return { items: [], total: 0 };
  }
}

export interface MinistryCount {
  name: string;
  n: number;
}

export async function listMinistries(conn: Client): Promise<MinistryCount[]> {
  try {
    const res = await conn.execute("SELECT name, n FROM ministries ORDER BY n DESC, name");
    return res.rows.map((r) => ({ name: str(r.name), n: num(r.n) }));
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Stats                                                               */
/* ------------------------------------------------------------------ */

export async function stats(conn: Client): Promise<CorpusStats> {
  try {
    const res = await conn.execute("SELECT key, value FROM meta");
    const meta = Object.fromEntries(res.rows.map((r) => [str(r.key), str(r.value)]));
    return {
      releases: Number(meta.releases ?? 0),
      passages: Number(meta.passages ?? 0),
      words: Number(meta.words ?? 0),
      ministries: Number(meta.ministries ?? 0),
      earliest: meta.earliest ?? "",
      latest: meta.latest ?? "",
    };
  } catch {
    return { releases: 0, passages: 0, words: 0, ministries: 0, earliest: "", latest: "" };
  }
}
