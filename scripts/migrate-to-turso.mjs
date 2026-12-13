#!/usr/bin/env node
/**
 * migrate-to-turso.mjs — copy the locally built PIB index into Turso.
 *
 *   1. Build the local index:   npm run build:db   (data/corpus.db)
 *   2. Set env:                 TURSO_DATABASE_URL=libsql://…  TURSO_AUTH_TOKEN=…
 *   3. Run:                     node scripts/migrate-to-turso.mjs [--local path] [--resume]
 *
 * Default mode is destructive: existing rows on the remote are deleted
 * first, then re-inserted in batches (rowids preserved). With --resume
 * nothing is deleted up front: rows already present are replaced
 * idempotently, copying continues after the highest id already on the
 * remote, and rows beyond the local maxima are pruned at the end.
 * WARNING: --resume is only safe when the local corpus is unchanged since
 * the last successful copy. The rolling 3-year window shifts passage ids
 * whenever it slides (daily), which breaks resume alignment — the CI
 * workflows therefore always run a full copy. Use --resume only to recover
 * a copy that died mid-run against the same local build. Transient Turso
 * 5xx errors are retried with exponential backoff per batch.
 *
 * In CI this runs via .github/workflows/migrate-turso.yml (manual trigger),
 * which builds corpus.db on the runner and calls this script.
 */
import { createClient } from "@libsql/client";
import fs from "node:fs";

// Keep in sync with SCHEMA in src/lib/db.ts / pipeline/build_corpus.py.
const SCHEMA = `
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

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const localPath = arg("--local", "data/corpus.db");
const resume = process.argv.includes("--resume");
const url = (process.env.TURSO_DATABASE_URL || "").trim();
const authToken = (process.env.TURSO_AUTH_TOKEN || "").trim() || undefined;

if (!url) {
  console.error("ERROR: TURSO_DATABASE_URL is not set (e.g. libsql://<db>-<org>.turso.io)");
  process.exit(1);
}
if (!fs.existsSync(localPath)) {
  console.error(`ERROR: local index not found at ${localPath} — run: npm run build:db`);
  process.exit(1);
}

const local = createClient({ url: `file:${localPath}` });
const remote = createClient({ url, authToken });

const BATCH = 500;
const TEXT_BATCH = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isRetryable(e) {
  const msg = `${e?.code || ""} ${e?.message || e}`;
  return /SERVER_ERROR|502|503|504|429|timed\s?out|ECONNRESET|fetch failed/i.test(msg);
}

/** Batch write with exponential-backoff retries on transient Turso 5xx. */
async function batchWrite(statements) {
  for (let attempt = 1; ; attempt++) {
    try {
      await remote.batch(statements, "write");
      return;
    } catch (e) {
      if (!isRetryable(e) || attempt >= 6) throw e;
      const wait = Math.min(16000, 1000 * 2 ** (attempt - 1));
      console.log(`batch failed (attempt ${attempt}): ${String(e?.message || e).slice(0, 120)} — retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

async function copyBatches(statements, size = BATCH) {
  for (let i = 0; i < statements.length; i += size) {
    await batchWrite(statements.slice(i, i + size));
  }
}

console.log(`migrating ${localPath} -> ${url}${resume ? " (resume)" : ""}`);
await remote.executeMultiple(SCHEMA);
if (!resume) {
  await remote.execute("DELETE FROM passages_fts");
  await remote.execute("DELETE FROM passages");
  await remote.execute("DELETE FROM releases");
  await remote.execute("DELETE FROM ministries");
  await remote.execute("DELETE FROM meta");
  console.log("remote cleared + schema ready");
} else {
  console.log("resume mode: existing remote rows will be replaced/pruned");
}

/** Keyset-copy one table by ascending key; returns rows copied this run. */
async function copyByKey({ table, keyCol, cols, insertSql, startAfter }) {
  let last = startAfter;
  let copied = 0;
  for (;;) {
    const page = await local.execute({
      sql: `SELECT ${cols} FROM ${table} WHERE ${keyCol} > ? ORDER BY ${keyCol} LIMIT ?`,
      args: [last, TEXT_BATCH],
    });
    if (!page.rows.length) break;
    await batchWrite(
      page.rows.map((r) => ({
        sql: insertSql,
        args: cols.split(",").map((c) => r[c.trim()]),
      })),
    );
    last = Number(page.rows[page.rows.length - 1][keyCol]);
    copied += page.rows.length;
    if (copied % 20000 < TEXT_BATCH) {
      console.log(`${table}: ${copied} copied this run (last ${keyCol} ${last})…`);
    }
  }
  return copied;
}

async function remoteMax(sql) {
  const res = await remote.execute(sql);
  return Number(res.rows[0].m);
}

// small tables first (full replace)
try {
  const meta = await local.execute("SELECT key, value FROM meta");
  if (meta.rows.length) {
    await copyBatches(
      meta.rows.map((r) => ({
        sql: "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
        args: [r.key, r.value],
      })),
    );
    console.log(`meta: ${meta.rows.length} rows`);
  }
} catch {
  console.log("meta: none in local db");
}
try {
  const mins = await local.execute("SELECT name, n FROM ministries");
  if (mins.rows.length) {
    await copyBatches(
      mins.rows.map((r) => ({
        sql: "INSERT OR REPLACE INTO ministries (name, n) VALUES (?, ?)",
        args: [r.name, r.n],
      })),
    );
    console.log(`ministries: ${mins.rows.length} rows`);
  }
} catch {
  console.log("ministries: none in local db");
}

// releases (key = prid)
const relCols = "prid, title, subtitle, ministry, city, date, words, url";
const relStart = resume ? await remoteMax("SELECT COALESCE(MAX(prid),0) AS m FROM releases") : 0;
if (resume) console.log(`resume: remote releases up to prid ${relStart}`);
const relCopied = await copyByKey({
  table: "releases",
  keyCol: "prid",
  cols: relCols,
  insertSql: `INSERT OR REPLACE INTO releases (${relCols}) VALUES (${relCols.split(",").map(() => "?").join(",")})`,
  startAfter: relStart,
});
console.log(`releases copied this run: ${relCopied}`);

// passages (key = pid)
const pasCols = "pid, prid, ord, text";
const pasStart = resume ? await remoteMax("SELECT COALESCE(MAX(pid),0) AS m FROM passages") : 0;
if (resume) console.log(`resume: remote passages up to pid ${pasStart}`);
const pasCopied = await copyByKey({
  table: "passages",
  keyCol: "pid",
  cols: pasCols,
  insertSql: `INSERT OR REPLACE INTO passages (${pasCols}) VALUES (?, ?, ?, ?)`,
  startAfter: pasStart,
});
console.log(`passages copied this run: ${pasCopied}`);

// passages_fts (key = rowid)
const ftsCols = "rowid AS cid, text, title, ministry";
let ftsLast = resume ? await remoteMax("SELECT COALESCE(MAX(rowid),0) AS m FROM passages_fts") : 0;
if (resume) console.log(`resume: remote passages_fts up to rowid ${ftsLast}`);
let ftsCopied = 0;
for (;;) {
  const page = await local.execute({
    sql: `SELECT ${ftsCols} FROM passages_fts WHERE rowid > ? ORDER BY rowid LIMIT ?`,
    args: [ftsLast, TEXT_BATCH],
  });
  if (!page.rows.length) break;
  await batchWrite(
    page.rows.map((r) => ({
      sql: "INSERT OR REPLACE INTO passages_fts (rowid, text, title, ministry) VALUES (?, ?, ?, ?)",
      args: [r.cid, r.text, r.title, r.ministry],
    })),
  );
  ftsLast = Number(page.rows[page.rows.length - 1].cid);
  ftsCopied += page.rows.length;
  if (ftsCopied % 20000 < TEXT_BATCH) {
    console.log(`passages_fts: ${ftsCopied} copied this run (last rowid ${ftsLast})…`);
  }
}
console.log(`passages_fts copied this run: ${ftsCopied}`);

// resume mode: prune rows that no longer exist locally (corpus shrank)
if (resume) {
  const maxPrid = Number((await local.execute("SELECT COALESCE(MAX(prid),0) AS m FROM releases")).rows[0].m);
  const maxPid = Number((await local.execute("SELECT COALESCE(MAX(pid),0) AS m FROM passages")).rows[0].m);
  const maxFts = Number((await local.execute("SELECT COALESCE(MAX(rowid),0) AS m FROM passages_fts")).rows[0].m);
  await remote.execute({ sql: "DELETE FROM passages_fts WHERE rowid > ?", args: [maxFts] });
  await remote.execute({ sql: "DELETE FROM passages WHERE pid > ?", args: [maxPid] });
  await remote.execute({ sql: "DELETE FROM releases WHERE prid > ?", args: [maxPrid] });
  console.log(`pruned stale rows beyond local maxima (prid ${maxPrid}, pid ${maxPid}, fts rowid ${maxFts})`);
}

// verify counts
const countOf = async (db, sql) => Number((await db.execute(sql)).rows[0].n);
const checks = [
  ["releases", `SELECT COUNT(*) AS n FROM releases`],
  ["passages", `SELECT COUNT(*) AS n FROM passages`],
  ["passages_fts", `SELECT COUNT(*) AS n FROM passages_fts`],
  ["ministries", `SELECT COUNT(*) AS n FROM ministries`],
];
let ok = true;
for (const [name, sql] of checks) {
  const l = await countOf(local, sql);
  const r = await countOf(remote, sql);
  console.log(`verify ${name}: local=${l} remote=${r} ${l === r ? "OK" : "MISMATCH"}`);
  if (l !== r) ok = false;
}
local.close();
remote.close();
if (!ok) process.exit(1);
console.log("migration complete");
