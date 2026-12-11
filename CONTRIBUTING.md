# Contributing to PIB Notes

Thanks for helping make the UPSC PIB corpus better. This repo is
pipeline-first: almost every improvement lands in `pipeline/` or `src/lib/`,
and the corpus rebuilds deterministically.

## Setup

```bash
git clone <your-fork>
cd pib-notes
npm install            # next 16, react 19, better-sqlite3, tailwind 4, vitest
npm run build:db       # corpus.db + stats.json + notes.json from data/pib/releases/
npm run dev            # http://localhost:3000
```

No API keys are needed — the app runs in retrieval-only (zero-LLM) mode and
still answers with citations. To enable an LLM composer, copy `.env.example`
to `.env.local` and add one provider.

## The data contract

- `data/pib/releases/YYYY-MM/PRID.json.gz` — one release per file, schema in
  `pipeline/README.md`. **Committed.**
- `data/corpus.db` — derived, **not committed** (`.gitignore`); rebuild with
  `npm run build:db`.
- `src/data/stats.json` + `src/data/notes.json` — derived, **committed**, and
  byte-verified by CI after every rebuild.

## Ground rules

1. **Determinism is sacred.** `build_corpus.py` and `extract_notes.py` must
   produce byte-identical outputs for identical inputs. Never add wall-clock
   timestamps, dict-iteration randomness, or unsorted writes.
2. **PIB is the only source.** Don't mix in news articles, Wikipedia, or
   ministry tweets. If a release is missing, re-run the harvester — don't
   hand-edit JSON.
3. **Tests pin the corpus.** `tests/search.test.ts` asserts floor counts
   (releases, passages, ministries). If you grow the corpus deliberately,
   raise the floors in the same PR.
4. **Answer format changes are prompt changes.** `src/lib/notes.ts` is the
   single source of truth for the exam-note structure; update its tests with
   it.

## Checks before opening a PR

```bash
npm run build:db   # must not change stats.json / notes.json unless data changed
npm test           # 100% green
npm run build      # production build clean
git status         # no stray corpus.db or .env files
```

## Updating the corpus

```bash
python3 pipeline/harvest.py --all          # resumable; picks up new months
npm run build:db
git add data/pib src/data/stats.json src/data/notes.json
```

The harvest is polite by design (bounded concurrency, backoff, `.none`
markers for Hindi-only/deleted releases). Keep it that way — pib.gov.in is a
government service.
