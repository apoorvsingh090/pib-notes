# Pipeline — harvest, build, extract

Three deterministic stages turn pib.gov.in into a citable corpus:

```bash
pip install -r requirements.txt

# 1. Harvest (resumable, polite; ~48k English releases for 3 years)
python3 harvest.py --all                 # default window: last 3 years
python3 harvest.py --status              # coverage report per month

# 2. Build corpus.db (SQLite + FTS5) + src/data/stats.json digest
python3 build_corpus.py

# 3. Extract high-yield UPSC notes -> src/data/notes.json
python3 extract_notes.py

# 4. Incremental self-update (daily GitHub Action does exactly this)
python3 update.py            # re-enumerate last 3 month listings, fetch
                             # only missing releases, then rebuild 2+3
python3 update.py --dry-run  # offline: window + missing-file counts
```

## Data layout

```
data/pib/index.json                     {prid: {title, ministry, date}}
data/pib/releases/YYYY-MM/PRID.json.gz  one release per file (schema below)
data/corpus.db                          retrieval engine used by the app
src/data/stats.json                     deterministic digest (CI-checked)
src/data/notes.json                     deterministic high-yield facts
```

Release record:

```json
{
  "prid": "2344081",
  "url": "https://pib.gov.in/PressReleasePage.aspx?PRID=2344081",
  "title": "...",
  "subtitle": "...",
  "ministry": "Prime Minister's Office",
  "city": "Delhi",
  "posted": "Posted On: 01 DEC 2026 9:13AM by PIB Delhi",
  "date": "2026-12-01",
  "body": "para 1\n\npara 2\n\n...",
  "words": 98
}
```

## Determinism

`build_corpus.py` and `extract_notes.py` write their outputs in a fixed order
(ascending PRID; facts sorted by date then PRID) with no wall-clock
timestamps. Rebuilding from an unchanged `data/pib/releases/` tree always
produces byte-identical `stats.json` / `notes.json` — CI verifies this with
`git diff --exit-code` after a rebuild.

## Politeness

The harvester drives PIB's ASP.NET month listings (2 postbacks per month),
then fetches release pages with bounded concurrency (default 10 threads),
jittered retries, exponential backoff and an adaptive throttle that halves
workers after sustained failures. Hindi-only and deleted releases are marked
`PRID.json.none` so they are never re-requested.
