#!/usr/bin/env python3
"""
extract_notes.py — deterministic "high-yield" UPSC note extraction.

Scans every harvested release for exam-relevant factoids and writes
src/data/notes.json, a static, dependency-free dataset that powers the
/notes page:

    {
      "schema": "pib-notes/1",
      "categories": {
        "cabinet_approvals": [ {fact, title, ministry, date, prid, url}, ... ],
        "scheme_launches":   [ ... ],
        "appointments":      [ ... ],
        "awards_honours":    [ ... ],
        "reports_indices":   [ ... ],
        "agreements_mous":   [ ... ],
        "infrastructure":    [ ... ],
        "big_figures":       [ ... ]
      }
    }

Determinism: releases are visited in ascending PRID order, facts are
extracted from the first matching sentence only, lists are sorted by
(date DESC, prid ASC) and capped per category. No timestamps of the build
machine enter the output, so CI can rebuild and `git diff` for bit-exact
parity.
"""

import datetime as dt
import gzip
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RELEASES = os.path.join(ROOT, "data", "pib", "releases")
OUT_PATH = os.path.join(ROOT, "src", "data", "notes.json")

PER_CATEGORY_CAP = 600

CATEGORIES = [
    ("cabinet_approvals",
     re.compile(r"\b(?:Union Cabinet|CCEA|Cabinet Committee on Economic Affairs|"
                r"Cabinet Committee on Security|CCA)\b[^.]{0,200}?\bapprov\w+"
     r"|approv\w+[^.]{0,200}?\b(?:Union Cabinet|CCEA)\b", re.I)),
    ("scheme_launches",
     re.compile(r"\blaunched?\b[^.]{0,180}?\b(?:Yojana|Scheme|Mission|Initiative|"
                r"Programme|Program|Portal|Platform|App|Abhiyan|Drive|Campaign)\b",
                re.I)),
    ("appointments",
     re.compile(r"\b(?:appointed as|appointed to|assumes? charge|takes? over as|"
                r"sworn in as|elected as|re-?appointed)\b", re.I)),
    ("awards_honours",
     re.compile(r"\b(?:conferred (?:with )?(?:the )?|presented (?:with )?(?:the )?|"
                r"awarded (?:the )?|wins?|receives? the|honou?red with)\b"
                r"[^.]{0,120}?\b(?:Award|Awards|Prize|Medal|Ratna|Bhushan|Vibhushan|"
                r"Padma|Puraskar|Samman)\b", re.I)),
    ("reports_indices",
     re.compile(r"\b(?:released|published|launched|unveiled)\b[^.]{0,150}?\b"
                r"(?:Report|Index|Survey|Ranking|NITI Aayog's|Comptroller and Auditor)"
     r"|\b(?:ranked|tops? the|first in|third in)\b[^.]{0,120}?\b(?:index|ranking|report)\b",
                re.I)),
    ("agreements_mous",
     re.compile(r"\b(?:MoU|Memorandum of Understanding|agreement|pact|partnership)\b"
                r"[^.]{0,140}?\b(?:signed|inked|renewed|exchanged|concluded)\b"
     r"|\b(?:signed|inked|renewed|exchanged)\b[^.]{0,140}?\b"
                r"(?:MoU|Memorandum of Understanding|agreement|pact)\b", re.I)),
    ("infrastructure",
     re.compile(r"\b(?:inaugurat\w+|dedicated (?:to the nation|the .{0,30} to the nation)|"
                r"laid (?:the )?(?:foundation|first) stone|flagged off|commissioned)\b",
                re.I)),
    ("big_figures",
     re.compile(r"[^.]{0,160}?\b(?:Rs\.?|₹|INR)\s?[\d,.]+(?:\s?(?:crore|lakh|crores|lakhs|"
                r"billion|trillion|million))?\b[^.]{0,140}?\.|"
                r"\b[\d,.]+\s?(?:crore|crores|lakh|lakhs)\b[^.]{0,160}?\.|[.]{0,0}"
                r"\b(?:increased|grew|rose|surpassed|crossed|declined|fell|reduced)\b[^.]{0,60}?"
                r"\b\d+(?:\.\d+)?\s?%", re.I)),
]

SENT_SPLIT = re.compile(r"(?<=[.;])\s+")
INITIALS = re.compile(r"^[A-Z]{1,3}/?[A-Z]{0,3}$")
MAX_FACT = 320


def window_cutoff():
    """Rolling 3-year cutoff anchored to the latest indexed release date
    (mirrors build_corpus.py — deterministic given the archive)."""
    try:
        with open(os.path.join(ROOT, "data", "pib", "index.json")) as f:
            idx = json.load(f)
        latest = max((m.get("date") or "") for m in idx.values())
        if latest:
            yy, mm, dd = (int(x) for x in latest.split("-"))
            try:
                return dt.date(yy - 3, mm, dd).isoformat()
            except ValueError:  # Feb 29 -> Feb 28
                return dt.date(yy - 3, mm, 28).isoformat()
    except Exception:
        pass
    return ""


def sentences(body):
    for para in body.split("\n\n"):
        for s in SENT_SPLIT.split(para):
            s = s.strip()
            if 30 <= len(s) <= MAX_FACT and not INITIALS.match(s):
                yield s


def main():
    cutoff = window_cutoff()
    sys.stderr.write("window cutoff: %s\n" % (cutoff or "(none)"))
    out = {cat: [] for cat, _ in CATEGORIES}
    files = []
    for root_, _, names in os.walk(RELEASES):
        for fn in names:
            if fn.endswith(".json.gz"):
                files.append((int(fn[:-8]), os.path.join(root_, fn)))
    files.sort()
    sys.stderr.write("scanning %d releases\n" % len(files))

    for prid, path in files:
        try:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                rec = json.load(f)
        except Exception:
            continue
        body = rec.get("body") or ""
        if not body:
            continue
        rdate = rec.get("date") or ""
        if cutoff and rdate and rdate < cutoff:
            continue
        hit = {cat: False for cat, _ in CATEGORIES}
        for s in sentences(body):
            for cat, rx in CATEGORIES:
                if hit[cat]:
                    continue
                if rx.search(s):
                    out[cat].append({
                        "fact": s,
                        "title": rec.get("title", ""),
                        "ministry": rec.get("ministry", ""),
                        "date": rec.get("date", ""),
                        "prid": str(prid),
                        "url": rec.get("url", ""),
                    })
                    hit[cat] = True  # one fact per category per release

    for cat in out:
        out[cat].sort(key=lambda x: (x["date"], x["prid"]), reverse=True)
        out[cat] = out[cat][:PER_CATEGORY_CAP]

    payload = {"schema": "pib-notes/1", "categories": out}
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")
    for cat, _ in CATEGORIES:
        sys.stderr.write("  %-20s %d facts\n" % (cat, len(out[cat])))
    sys.stderr.write("-> %s\n" % OUT_PATH)


if __name__ == "__main__":
    main()
