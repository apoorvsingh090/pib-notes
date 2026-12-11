#!/usr/bin/env python3
"""
build_corpus.py — turn harvested PIB releases into corpus.db (SQLite + FTS5).

Reads   data/pib/releases/YYYY-MM/PRID.json.gz   (see harvest.py schema)
Writes  data/corpus.db                          (the app's retrieval engine)
        src/data/stats.json                     (deterministic digest for CI)

Design notes
------------
* Every release is split into note-sized passages (~<=380 words, paragraph
  aligned) so retrieval returns citable, self-contained chunks.
* The FTS5 index denormalises (title, ministry, text) per passage; bm25()
  column weights make title hits count ~4x and ministry hits ~0.4x, so a
  query about "agriculture" strongly favours releases about agriculture
  without excluding incidental mentions.
* Deterministic: releases are inserted in ascending PRID order, passages in
  document order, and stats.json carries a SHA-256 over the canonical
  serialization of the whole catalog. Rebuilding from the same harvest always
  produces byte-identical stats.json (CI asserts this with `git diff`).
"""

import argparse
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RELEASES = os.path.join(DATA, "pib", "releases")
DB_PATH = os.path.join(DATA, "corpus.db")
STATS_PATH = os.path.join(ROOT, "src", "data", "stats.json")

MAX_PASSAGE_WORDS = 380
HARD_SPLIT_WORDS = 520

SCHEMA = """
PRAGMA journal_mode = OFF;
PRAGMA synchronous = OFF;

CREATE TABLE releases (
    prid     INTEGER PRIMARY KEY,
    title    TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    ministry TEXT NOT NULL,
    city     TEXT NOT NULL DEFAULT '',
    date     TEXT NOT NULL,
    words    INTEGER NOT NULL DEFAULT 0,
    url      TEXT NOT NULL
);

CREATE TABLE passages (
    pid  INTEGER PRIMARY KEY,
    prid INTEGER NOT NULL REFERENCES releases(prid),
    ord  INTEGER NOT NULL,
    text TEXT NOT NULL
);

CREATE VIRTUAL TABLE passages_fts USING fts5(
    text, title, ministry,
    tokenize = "porter unicode61 remove_diacritics 2"
);

CREATE INDEX idx_passages_prid ON passages(prid);
CREATE INDEX idx_releases_ministry ON releases(ministry);
CREATE INDEX idx_releases_date ON releases(date);

CREATE TABLE ministries (
    name TEXT PRIMARY KEY,
    n    INTEGER NOT NULL
);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


def log(msg):
    print("[%s] %s" % (dt.datetime.now().strftime("%H:%M:%S"), msg),
          file=sys.stderr, flush=True)


def iter_release_files():
    """Yield (prid, path) in ascending PRID order for determinism."""
    out = []
    for root, _, files in os.walk(RELEASES):
        for fn in files:
            if fn.endswith(".json.gz"):
                out.append((int(fn[:-8]), os.path.join(root, fn)))
    out.sort()
    return out


def split_passages(body):
    """Paragraph-aligned passage splitting with sentence-level hard splits."""
    paras = [p.strip() for p in body.split("\n\n") if p.strip()]
    passages = []
    cur, cur_words = [], 0

    def flush():
        nonlocal cur, cur_words
        if cur:
            passages.append("\n\n".join(cur))
            cur, cur_words = [], 0

    for para in paras:
        w = len(para.split())
        if w > HARD_SPLIT_WORDS:
            flush()
            # hard split on sentence boundaries
            sent = re.split(r"(?<=[.;])\s+", para)
            buf, buf_w = [], 0
            for s in sent:
                sw = len(s.split())
                if buf_w + sw > MAX_PASSAGE_WORDS and buf:
                    passages.append(" ".join(buf))
                    buf, buf_w = [], 0
                buf.append(s)
                buf_w += sw
            if buf:
                passages.append(" ".join(buf))
            continue
        if cur_words + w > MAX_PASSAGE_WORDS and cur:
            flush()
        cur.append(para)
        cur_words += w
    flush()
    return passages


def build():
    if os.path.exists(DB_PATH):
        os.remove(DB_PATH)
    os.makedirs(os.path.dirname(STATS_PATH), exist_ok=True)

    con = sqlite3.connect(DB_PATH)
    con.executescript(SCHEMA)

    # Rolling 3-year window, anchored to the latest date in the harvest
    # index (deterministic given the archive — no wall-clock timestamps).
    # Releases dated before the cutoff stay on disk but leave the index,
    # so the corpus always covers (latest - 3 years .. latest).
    cutoff = ""
    try:
        with open(os.path.join(DATA, "pib", "index.json")) as f:
            idx = json.load(f)
        latest_idx = max((m.get("date") or "") for m in idx.values())
        if latest_idx:
            yy, mm, dd = (int(x) for x in latest_idx.split("-"))
            try:
                cutoff = dt.date(yy - 3, mm, dd).isoformat()
            except ValueError:  # Feb 29 -> Feb 28
                cutoff = dt.date(yy - 3, mm, 28).isoformat()
    except Exception:
        cutoff = ""
    log("window cutoff: %s" % (cutoff or "(none)"))

    n_rel = n_pas = total_words = 0
    ministries = {}
    earliest = latest = None
    digest = hashlib.sha256()
    per_month = {}

    files = iter_release_files()
    log("found %d harvested releases" % len(files))

    for prid, path in files:
        try:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                rec = json.load(f)
        except Exception as e:
            log("skip unreadable %s (%s)" % (path, e))
            continue
        body = rec.get("body") or ""
        if not body.strip():
            continue
        date = rec.get("date") or ""
        if cutoff and date and date < cutoff:
            continue
        ministry = (rec.get("ministry") or "").strip() or "Unknown"
        title = (rec.get("title") or "").strip()
        words = int(rec.get("words") or len(body.split()))
        passages = split_passages(body)
        if not passages:
            continue

        digest.update(("%s\t%s\t%s\t%s\t%d\n" % (prid, date, ministry, title, words)).encode())

        ministries[ministry] = ministries.get(ministry, 0) + 1
        mk = date[:7]
        per_month[mk] = per_month.get(mk, 0) + 1
        if date:
            if earliest is None or date < earliest:
                earliest = date
            if latest is None or date > latest:
                latest = date

        con.execute("INSERT INTO releases VALUES (?,?,?,?,?,?,?,?)",
                    (prid, title, (rec.get("subtitle") or "").strip(), ministry,
                     (rec.get("city") or "").strip(), date, words, rec.get("url", "")))
        for i, text in enumerate(passages):
            con.execute("INSERT INTO passages (prid, ord, text) VALUES (?,?,?)",
                        (prid, i, text))
            con.execute(
                "INSERT INTO passages_fts (rowid, text, title, ministry) "
                "VALUES ((SELECT last_insert_rowid()), ?, ?, ?)",
                (text, title, ministry))
            n_pas += 1
            total_words += len(text.split())
        n_rel += 1

        if n_rel % 5000 == 0:
            con.commit()
            log("... %d releases / %d passages" % (n_rel, n_pas))

    con.executemany("INSERT INTO ministries VALUES (?,?)",
                    sorted(ministries.items(), key=lambda kv: (-kv[1], kv[0])))
    meta = {
        "releases": n_rel,
        "passages": n_pas,
        "words": total_words,
        "ministries": len(ministries),
        "earliest": earliest or "",
        "latest": latest or "",
        "schema": "pib-corpus/1",
    }
    con.executemany("INSERT INTO meta VALUES (?,?)",
                    [(k, str(v)) for k, v in meta.items()])
    con.commit()
    con.execute("VACUUM")
    con.close()
    log("corpus.db: %d releases, %d passages, %d words, %d ministries"
        % (n_rel, n_pas, total_words, len(ministries)))

    stats = {
        "releases": n_rel,
        "passages": n_pas,
        "words": total_words,
        "ministries": len(ministries),
        "earliest": earliest or "",
        "latest": latest or "",
        "per_month": dict(sorted(per_month.items())),
        "top_ministries": sorted(ministries.items(), key=lambda kv: (-kv[1], kv[0]))[:12],
        "digest": digest.hexdigest(),
        "schema": "pib-corpus/1",
    }
    with open(STATS_PATH, "w", encoding="utf-8") as f:
        json.dump(stats, f, indent=2, sort_keys=True)
        f.write("\n")
    log("stats digest: %s -> %s" % (stats["digest"][:16], STATS_PATH))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset", action="store_true", help="rebuild from scratch (default)")
    args = ap.parse_args()
    del args
    build()


if __name__ == "__main__":
    main()
