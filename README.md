# PIB Notes — a UPSC note maker grounded in every PIB release of the last three years

**Ask a current-affairs question. Get exam-ready notes — *In brief*, *Key points* with
figures, *Mains angle*, *Prelims pointers* — every claim cited `[n]` to the exact
Press Information Bureau release on pib.gov.in.**

- **Corpus**: 46,998 English press releases from 81 ministries, 2023-12-11 → 2026-12-11
  (25.5M words), rebuilt deterministically from the committed release archive
- **Retrieval**: SQLite FTS5 (porter + diacritics folding), bm25 with title/ministry
  weighting, UPSC synonym layer (MSP → “minimum support price”, GST → “goods and
  services tax”), release-level dedupe, ministry and date filters
- **Answering**: optional LLM composer under a strict citation contract — or a
  zero-LLM mode that quotes PIB passages directly and still cites; **the app works
  with no API key at all**
- **High-yield notes**: deterministic extraction of cabinet approvals, launches,
  appointments, awards, reports/indices, MoUs, inaugurations and ₹-figures —
  byte-verified by CI

```
npm install
npm run build:db     # corpus.db + stats.json + notes.json (deterministic)
npm run dev          # http://localhost:3000
```

No `.env` required — retrieval-only mode answers with citations out of the box.
To add an LLM composer: `cp .env.example .env.local` and set one provider
(OpenAI-compatible / Anthropic / z-ai SDK).

---

## What it is

UPSC current-affairs preparation is a war of attrition against the primary
sources: PIB publishes dozens of releases a day across every ministry, and the
examination rewards exactly the facts buried in them — scheme names, allocation
figures, launch dates, cabinet approvals, “first/only/largest” claims. Most
tools paraphrase; aspirants still end up hunting the release itself to verify.

PIB Notes inverts that: **the release archive is the whole system.** Every
English release of the last three years is harvested, normalized, split into
note-sized passages, and indexed. Questions are answered directly from those
passages, and every sentence of the answer maps back to a numbered source with
ministry, date and URL. If the corpus doesn’t cover a question, the tool says
so — it never fills gaps with invention.

| | |
|---|---|
| Corpus window | 2023-12-11 → 2026-12-11 (rolling 3 years) |
| Press releases | **46,998** (from **81** ministries/departments) |
| Indexed passages | **94,414** (~380 words, paragraph-aligned) |
| Total words | **25,501,530** |
| High-yield facts | **4,510** across 8 exam categories |
| Retrieval engine | SQLite FTS5, bm25(1.0, 4.0, 0.35) over (text, title, ministry) |
| App | Next.js 16 (App Router, RSC), streaming NDJSON chat, zero-dependency UI |
| Works offline | Yes — corpus ships in the repo; LLM optional |

## The pages

| Route | What it does |
|---|---|
| `/` | Landing: corpus stats, ministry cloud, latest releases, sample questions |
| `/chat` | The note maker. Streaming answers in the exam-note format, inline `[n]` citations, per-answer reference panel, **Mains notes / Prelims drill** modes, ministry filter, conversation memory, copy-with-references |
| `/notes` | High-yield facts by category — cabinet approvals, launches, appointments, awards, reports & indices, MoUs, infrastructure, big figures — each a verbatim PIB sentence with ministry, date and link |
| `/search` | Full-text passage search with ministry and date filters, bm25-ranked, snippet highlighting |
| `/ministries` | The government by department, with per-ministry release browsing |
| `/release/[prid]` | Any release in full, with passages, metadata and the official PIB link |
| `/method` | Provenance, the retrieval pipeline, and the honest-answers FAQ |

APIs (all JSON, no auth): `POST /api/chat` (NDJSON stream:
`{sources}` → `{delta}`× → `{done}`), `GET /api/search?q=&ministry=&from=&to=`,
`GET /api/stats`, `GET /api/release/[prid]`.

## Pipeline

```bash
pip install -r pipeline/requirements.txt

python3 pipeline/harvest.py --all      # ~48k releases, resumable, polite
python3 pipeline/build_corpus.py       # data/corpus.db + src/data/stats.json
python3 pipeline/extract_notes.py      # src/data/notes.json
```

`harvest.py` drives PIB’s own month archive (2 ASP.NET postbacks per month),
then fetches each release page with bounded concurrency, jittered retries and
an adaptive throttle. Hindi-only and deleted releases are marked `.json.none`
rather than guessed at. See `pipeline/README.md` for the record schema.

**Determinism**: `build_corpus.py` and `extract_notes.py` sort by PRID, use no
wall-clock timestamps, and emit a SHA-256 digest of the catalog. CI rebuilds
both outputs and fails on any byte difference:

```yaml
- run: npm run build:db
- run: git diff --exit-code -- src/data/stats.json src/data/notes.json
```

## Tests

```bash
npm test    # vitest
```

- **Search**: FTS match building (filler stripping, abbreviation expansion,
  FTS5-safety), corpus floors, ministry/date filter correctness, per-release
  dedupe, full-record retrieval
- **Notes engine**: source numbering and metadata, system-prompt structure
  (all four exam sections, invention ban, honesty rule), zero-LLM extractive
  mode, citation format, stats parity with the committed digest

## Deploy it free (Vercel + Turso + FreeAI free tier)

The searchable index lives in **Turso** (remote SQLite/libSQL, FTS5) and is
queried over HTTP via `@libsql/client` — **no database file in the repo or
the deployment**, so this app deploys on serverless/Vercel. Total running
cost: **$0/month** (Vercel Hobby + Turso free tier + FreeAI free tier).
Locally/Docker, with no Turso vars set, the app falls back to the file
index from `npm run build:db` (`data/corpus.db`).

1. **Create the Turso database** (free): sign up at [turso.tech](https://turso.tech), then:
   ```bash
   turso db create pib-notes
   turso db show --url pib-notes      # libsql://… connection URL
   turso db tokens create pib-notes   # auth token
   ```
2. **Populate it via GitHub Actions**: repo Settings → Secrets and variables
   → Actions → add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Then
   Actions → **Migrate corpus to Turso** → Run workflow. It builds the full
   FTS index from the committed release archive on the runner and copies it
   to Turso (`scripts/migrate-to-turso.mjs`), verifying row counts.
   Re-run whenever the corpus is re-harvested.
3. **Get a free FreeAI token** at [freeai.com/settings/api](https://www.freeai.com/settings/api) (sign in free, no card).
4. **Import in Vercel**: [vercel.com/new](https://vercel.com/new) → Import
   GitHub repo (`vercel.json` caps the chat function at 60s). Environment
   variables (Production):

   | Variable | Value |
   | --- | --- |
   | `LLM_PROVIDER` | `openai` |
   | `OPENAI_BASE_URL` | `https://www.freeai.com/api/v1` |
   | `OPENAI_API_KEY` | your FreeAI API token (or set `FREEAI_API_KEY` instead) |
   | `LLM_MODEL` | *(leave empty)* — defaults to FreeAI's `auto/chat:free` route (see `FREEAI_DEFAULT_MODEL` in `src/lib/llm.ts`) |
   | `TURSO_DATABASE_URL` | `libsql://…` from step 1 |
   | `TURSO_AUTH_TOKEN` | token from step 1 |

   Optional: `LLM_MAX_TOKENS=700`.
5. **Deploy**, then verify `GET /api/stats` shows ~47,019 releases /
   ~94,456 passages and `llm: openai / auto/chat:free`.

Free-model notes: FreeAI routes across free providers and falls back
server-side when one is busy (100 req/min per account, no daily cap
claimed; every request $0/token). Its Auto routes are coding-tuned, so
compare answer quality against the alternative below. The app also tries
its own fallback (`LLM_FALLBACK_MODELS`, default on FreeAI:
`auto/coding:free`) and then degrades to the deterministic extractive
notes instead of erroring. **Alternative:** OpenRouter works unchanged —
set `OPENAI_BASE_URL=https://openrouter.ai/api/v1` with an
`sk-or-…` key (empty `LLM_MODEL` defaults to
`google/gemma-4-26b-a4b-it:free` there).

**Public-deployment guards are built in** (`src/lib/rateLimit.ts`):
`/api/chat` is rate-limited per IP (`RATE_LIMIT_MAX` per
`RATE_LIMIT_WINDOW_MS`, default 20/min), messages are capped at 2,000 chars
(8,000 total), and output is capped by `LLM_MAX_TOKENS` (default 700).
On serverless the limiter is per-instance — good against naive abuse; add
Upstash Redis if you need strict global limits. Also consider usage limits
on your FreeAI token settings, and keep the independent-study-aid
disclaimer (already in the footer) intact.

### Alternative: Docker/VPS with the local DB

```bash
docker compose up --build    # builds corpus.db from the committed archive if missing
```

Or any Node 22 host: `npm ci && npm run build:db && npm run build && npm start`
(with `TURSO_*` unset, the corpus is read from `data/corpus.db`).

## Self-updating (latest PIB releases, daily)

The corpus keeps itself current via the **Self-update PIB corpus** GitHub
Action (`.github/workflows/self-update.yml`, daily 02:30 UTC + manual
trigger):

1. `pipeline/update.py` re-enumerates the last 3 PIB month listings and
   fetches only the releases that are missing on disk (≈dozens of requests
   on a normal day — the harvester is resumable and polite).
2. The index and notes are rebuilt deterministically. The corpus window
   is a **rolling 3 years anchored to the latest indexed release date**
   (not the wall clock), so rebuilds from the same archive stay
   byte-identical and CI's determinism check keeps passing; releases older
   than the window leave the index as the window slides.
3. The index is migrated to Turso with a full recopy (~15 min; resume-by-id
   is unsafe here because the sliding window shifts passage ids) and
   the harvested data (`data/pib/`, `stats.json`, `notes.json`) is
   committed back to `main` by the bot. If nothing changed, nothing is
   committed or migrated.

Prerequisites: the `TURSO_*` repo secrets (step 2 of Deploy) and
`contents: write` for the workflow token (default). Run it manually any
time: **Actions → Self-update PIB corpus → Run workflow** (optionally with
`force_migrate` to re-copy to Turso even when nothing changed). Locally:
`python3 pipeline/update.py [--dry-run]`.

Note: the harvester talks to pib.gov.in from the runner. If PIB ever
blocks GitHub-hosted IPs, run the same `pipeline/update.py` +
`scripts/migrate-to-turso.mjs` sequence on a VPS cron instead —
nothing else changes.

## Repo layout

```
data/pib/releases/YYYY-MM/PRID.json.gz   # the archive (committed)
data/pib/index.json                      # prid -> {title, ministry, date}
data/corpus.db                           # derived (gitignored; in prod lives in Turso — see Deploy)
pipeline/harvest.py                      # PIB month archive -> release files
pipeline/build_corpus.py                 # releases -> corpus.db + digest
pipeline/extract_notes.py                # releases -> high-yield notes.json
src/lib/db.ts                            # FTS5 retrieval + facets
src/lib/notes.ts                         # UPSC answer engine (prompt + fallback)
src/lib/llm.ts                           # provider-agnostic streaming LLM
src/app/…                                # pages + API routes
tests/                                   # vitest (corpus-pinned)
```

## Scope & honesty

- English releases only (the tool is for English-medium aspirants; Hindi-only
  releases are excluded and marked, not silently dropped).
- The corpus is a snapshot: Dec 2023 → Dec 2026 at harvest time. Re-run the
  harvester to extend the window — it is resumable by design.
- PIB Notes is an independent study aid, not an official Government of India
  product. Always verify against the official release (one click from any
  citation) before you write it in the exam.

## License

- **Code**: MIT (see `LICENSE`)
- **Data**: Press Information Bureau releases — Government of India, used here
  as archived primary sources for study; `data/` is redistributed for
  reproducibility under CC BY 4.0 attribution to pib.gov.in
