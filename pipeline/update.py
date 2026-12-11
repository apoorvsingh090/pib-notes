#!/usr/bin/env python3
"""
update.py — incremental self-update: harvest only recent months, rebuild.

Used by the daily GitHub Action (.github/workflows/self-update.yml) and
runnable manually:

    python3 pipeline/update.py              # harvest last 3 months + rebuild
    python3 pipeline/update.py --dry-run    # show window + missing counts (offline)
    python3 pipeline/update.py --months-back 1 --workers 4

What it does:
  1. Enumerates the PIB month listings for the current month and the
     previous N months (default N=2, so 3 listings) and merges them into
     data/pib/index.json — PIB occasionally backfills, so a small lookback
     window catches late additions, not just today's releases.
  2. Fetches detail pages only for indexed releases in that window whose
     .json.gz/.json.none file is missing (the harvester's resumable skip).
  3. Rebuilds corpus.db + stats.json (build_corpus.py, rolling 3-year
     window anchored to the latest indexed release) and notes.json
     (extract_notes.py, same window).

Network use is deliberately tiny and polite: ~6 listing postbacks plus one
detail fetch per genuinely new release (typically dozens per day).
"""

import argparse
import datetime as dt
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX_PATH = os.path.join(ROOT, "data", "pib", "index.json")
RELEASES_DIR = os.path.join(ROOT, "data", "pib", "releases")


def month_start(today, months_back):
    y, m = today.year, today.month
    for _ in range(months_back):
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return dt.date(y, m, 1)


def rel_file(prid, datestr, ext):
    return os.path.join(RELEASES_DIR, datestr[:7], "%s.%s" % (prid, ext))


def dry_run(from_date, to_date):
    if not os.path.exists(INDEX_PATH):
        print("no index at %s — run a full harvest first" % INDEX_PATH)
        return 1
    with open(INDEX_PATH) as f:
        index = json.load(f)
    in_window = 0
    missing = 0
    for prid, meta in index.items():
        d = meta.get("date") or ""
        if not (from_date.isoformat() <= d <= to_date.isoformat()):
            continue
        in_window += 1
        if not (
            os.path.exists(rel_file(prid, d, "json.gz"))
            or os.path.exists(rel_file(prid, d, "json.none"))
        ):
            missing += 1
    print("update window: %s .. %s" % (from_date, to_date))
    print("index releases total: %d" % len(index))
    print("in window: %d | missing detail files: %d" % (in_window, missing))
    print("dry-run: no network calls, nothing written")
    return 0


def run(cmd):
    print("+ %s" % " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True)


def main():
    ap = argparse.ArgumentParser(description="Incremental PIB corpus update")
    ap.add_argument(
        "--months-back", type=int, default=2,
        help="also re-enumerate this many previous months (default 2; "
        "the current month is always included)",
    )
    ap.add_argument("--workers", type=int, default=6,
                    help="detail-fetch concurrency (default 6)")
    ap.add_argument("--dry-run", action="store_true",
                    help="print window + missing counts, touch nothing")
    ap.add_argument("--skip-harvest", action="store_true",
                    help="only rebuild corpus.db + notes.json from disk")
    args = ap.parse_args()

    today = dt.date.today()
    from_date = month_start(today, max(0, args.months_back))
    print("update window: %s .. %s" % (from_date, today))

    if args.dry_run:
        return dry_run(from_date, today)

    py = sys.executable
    if not args.skip_harvest:
        run([py, "pipeline/harvest.py", "--index",
             "--from", from_date.isoformat(), "--to", today.isoformat()])
        run([py, "pipeline/harvest.py", "--releases",
             "--from", from_date.isoformat(), "--to", today.isoformat(),
             "--workers", str(args.workers)])
    run([py, "pipeline/build_corpus.py"])
    run([py, "pipeline/extract_notes.py"])
    print("update complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
