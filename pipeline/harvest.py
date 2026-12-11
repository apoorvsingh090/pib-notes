#!/usr/bin/env python3
"""
PIB (Press Information Bureau, Government of India) harvester.

Enumerates every English press release published on pib.gov.in inside a date
window and archives each release as a small gzipped-JSON file:

    data/pib/index.json                     -> {prid: {title, ministry, date}}
    data/pib/releases/YYYY-MM/PRID.json.gz  -> full release record

Record schema (v1):
    {
      "prid":     "2344081",                  # PIB release id
      "url":      "https://pib.gov.in/PressReleasePage.aspx?PRID=...",
      "title":    "...",
      "subtitle": "...",                      # may be ""
      "ministry": "Prime Minister's Office",
      "city":     "Delhi",                    # PIB release bureau city
      "posted":   "Posted On: 01 DEC 2026 9:13AM by PIB Delhi",
      "date":     "2026-12-01",
      "body":     "para 1\n\npara 2\n\n...",
      "words":    98
    }

Usage:
    python3 pipeline/harvest.py --index                  # enumerate month listings
    python3 pipeline/harvest.py --releases               # fetch missing details
    python3 pipeline/harvest.py --all                    # both
    python3 pipeline/harvest.py --status                 # coverage report

Both phases are resumable: re-running skips work already on disk.
Politeness: bounded concurrency, jittered delays, exponential backoff,
adaptive worker throttle on sustained failures. A release that has no
English version (or is deleted) is recorded as PRID.json.none so it is
not retried forever.
"""

import argparse
import concurrent.futures as cf
import datetime as dt
import gzip
import json
import os
import random
import re
import sys
import threading
import time

import requests

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
LIST_URL = "https://www.pib.gov.in/allrelease.aspx?reg=48&lang=1"
DETAIL_URL = "https://www.pib.gov.in/PressReleasePage.aspx?PRID={prid}&reg=3&lang=1"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", "pib")
RELEASES_DIR = os.path.join(DATA, "releases")
INDEX_PATH = os.path.join(DATA, "index.json")

MONTHS = {"JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
          "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12}

DEVANAGARI = re.compile(r"[\u0900-\u097F]")

# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #


def log(msg):
    print("[%s] %s" % (dt.datetime.now().strftime("%H:%M:%S"), msg),
          file=sys.stderr, flush=True)


def month_iter(start, end):
    """Yield (year, month) tuples inclusive."""
    y, m = start
    while (y, m) <= end:
        yield y, m
        m += 1
        if m == 13:
            y, m = y + 1, 1


def rel_dir(datestr):
    return os.path.join(RELEASES_DIR, datestr[:7])


def rel_path(prid, datestr, ext="json.gz"):
    return os.path.join(rel_dir(datestr), "%s.%s" % (prid, ext))


def parse_posted(posted):
    """'Posted On: 01 DEC 2026 9:13AM by PIB Delhi' -> ('2026-12-01', 'Delhi')."""
    datestr, city = "", ""
    m = re.search(r"(\d{1,2})\s+([A-Z]{3})\s+(\d{4})", posted or "")
    if m:
        d, mon, y = m.groups()
        if mon in MONTHS:
            datestr = "%s-%02d-%02d" % (y, MONTHS[mon], int(d))
    m = re.search(r"by\s+PIB\s+([A-Za-z .]+?)(?:\s*$|\.)", posted or "")
    if m:
        city = m.group(1).strip()
    return datestr, city


def strip_tags(fragment):
    txt = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", fragment, flags=re.S | re.I)
    txt = re.sub(r"<br\s*/?>", "\n", txt, flags=re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = (txt.replace("&nbsp;", " ").replace("&amp;", "&")
              .replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
              .replace("&#39;", "'").replace("&rsquo;", "\u2019")
              .replace("&lsquo;", "\u2018").replace("&ldquo;", "\u201c")
              .replace("&rdquo;", "\u201d").replace("&mdash;", "\u2014")
              .replace("&ndash;", "\u2013"))
    txt = re.sub(r"[ \t\xa0]+", " ", txt)
    txt = re.sub(r"\s*\n\s*", "\n", txt)
    return txt.strip()


# --------------------------------------------------------------------------- #
# Phase 1: month-listing index
# --------------------------------------------------------------------------- #


class PostbackSession:
    """Drives the ASP.NET WebForms dropdown postbacks on allrelease.aspx."""

    def __init__(self):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA, "Referer": LIST_URL})

    def _hidden(self, html):
        out = {}
        for name in ("__VIEWSTATE", "__VIEWSTATEGENERATOR", "__EVENTVALIDATION"):
            m = re.search(r'name="%s"[^>]*value="([^"]*)"' % name, html)
            if m:
                out[name] = m.group(1)
        return out

    def get(self):
        for attempt in range(4):
            try:
                r = self.s.get(LIST_URL, timeout=45)
                r.raise_for_status()
                return r.text
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(2 * (attempt + 1) + random.random())
        return ""

    def postback(self, html, target, fields):
        data = self._hidden(html)
        data["__EVENTTARGET"] = target
        data["__EVENTARGUMENT"] = ""
        data.update(fields)
        for attempt in range(4):
            try:
                r = self.s.post(LIST_URL, data=data, timeout=60)
                r.raise_for_status()
                return r.text
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(3 * (attempt + 1) + random.random())
        return ""


def parse_month_page(html):
    """Parse a month listing into [(prid, title, ministry, date)]."""
    records = []
    ministry = ""
    h3_re = re.compile(r"<h3[^>]*>(?P<min>.*?)</h3>", re.S)
    li_re = re.compile(r"<li>(?P<li>.*?)</li>", re.S)
    events = [(m.start(), m.group("min").strip()) for m in h3_re.finditer(html)]
    events.append((len(html), None))
    for (start, min_name), (end, _) in zip(events, events[1:]):
        if min_name is not None:
            ministry = strip_tags(min_name)
        for m in li_re.finditer(html, start, end):
            li = m.group("li")
            a = re.search(r"href='[^']*PRID=(\d+)'", li)
            if not a:
                continue
            prid = a.group(1)
            t = re.search(r"title='([^']*)'", li)
            title = strip_tags(t.group(1)) if t else ""
            d = re.search(r"Posted on:\s*(\d{1,2}\s+\w{3,9}\s+\d{4})", li)
            datestr = ""
            if d:
                ds = d.group(1).replace("Sept", "Sep")
                mm = re.match(r"(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})", ds)
                if mm and mm.group(2).upper()[:3] in MONTHS:
                    mon = MONTHS[mm.group(2).upper()[:3]]
                    datestr = "%s-%02d-%02d" % (mm.group(3), mon, int(mm.group(1)))
            if title:
                records.append((prid, title, ministry, datestr))
    return records


def build_index(from_date, to_date, force=False):
    """Enumerate every month between from/to and record all releases."""
    months = list(month_iter((from_date.year, from_date.month),
                             (to_date.year, to_date.month)))
    index = {}
    if os.path.exists(INDEX_PATH):
        with open(INDEX_PATH) as f:
            index = json.load(f)
        log("loaded existing index: %d releases" % len(index))

    pb = PostbackSession()
    html = pb.get()
    log("fetched listing shell (%d bytes)" % len(html))

    # Months already covered (fully in the past) are skipped on resume; the
    # last month of the window is always refreshed because it is still open.
    done_marker = os.path.join(DATA, ".index_done.json")
    done_months = set()
    if os.path.exists(done_marker) and not force:
        with open(done_marker) as f:
            done_months = set(json.load(f))

    for y, m in months:
        mkey = "%04d-%02d" % (y, m)
        if mkey in done_months and (y, m) != months[-1]:
            continue
        h2 = pb.postback(html, "ctl00$ContentPlaceHolder1$ddlYear",
                         {"ctl00$Bar1$ddlLang": "1",
                          "ctl00$ContentPlaceHolder1$ddlYear": str(y)})
        h3 = pb.postback(h2, "ctl00$ContentPlaceHolder1$ddlMonth",
                         {"ctl00$Bar1$ddlLang": "1",
                          "ctl00$ContentPlaceHolder1$ddlYear": str(y),
                          "ctl00$ContentPlaceHolder1$ddlMonth": str(m)})
        recs = parse_month_page(h3)
        for prid, title, ministry, datestr in recs:
            if not datestr:
                datestr = "%04d-%02d-01" % (y, m)
            index[prid] = {"title": title, "ministry": ministry,
                           "date": datestr}
        done_months.add(mkey)
        with open(INDEX_PATH, "w") as f:
            json.dump(index, f, sort_keys=True)
        with open(done_marker, "w") as f:
            json.dump(sorted(done_months), f)
        log("%s: %d releases (index total %d)" % (mkey, len(recs), len(index)))
    log("index complete: %d releases -> %s" % (len(index), INDEX_PATH))


# --------------------------------------------------------------------------- #
# Phase 2: release detail fetch
# --------------------------------------------------------------------------- #


def parse_detail(prid, html):
    """Parse a PressReleasePage.aspx body into a record dict (or None)."""
    m = re.search(r'id="Titleh2"[^>]*>(.*?)</h1>', html, re.S)
    title = strip_tags(m.group(1)) if m else ""
    m = re.search(r'id="Subtitleh3"[^>]*>(.*?)</h3>', html, re.S)
    subtitle = strip_tags(m.group(1)) if m else ""
    m = re.search(r'id="MinistryName"[^>]*>(.*?)</div>', html, re.S)
    ministry = strip_tags(m.group(1)) if m else ""
    m = re.search(r'(Posted On:[^<]{0,160})', html)
    posted = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    datestr, city = parse_posted(posted)

    m = re.search(r'id="pibReleaseBody"[^>]*>(.*)', html, re.S)
    if not m:
        return None
    seg = m.group(1)
    # The page repeats the release inside a hidden "BackgroundRelease"
    # block and a reading-time widget after the real body; cut at the first
    # structural marker that follows pibReleaseBody.
    cut = re.search(
        r'(?:<div[^>]*id="reel_pic"|<span[^>]*id="ReleaseId"|'
        r'<div[^>]*class="BackgroundRelease"|<footer|'
        r'</div>\s*<div[^>]*id="divContent")', seg)
    if cut:
        seg = seg[:cut.start()]
    paras = [strip_tags(p) for p in re.findall(r"<p[^>]*>(.*?)</p>", seg, re.S)]
    paras = [p for p in paras if p and p not in ("*", "**", "***", "****", "*****")]
    body = "\n\n".join(paras)
    # last-resort guard: a reading-time widget repeats the whole release
    body = re.split(r"-\s*words\s*\|?\s*-\s*min read", body)[0].strip()
    # drop duplicated trailing boilerplate (ministry+title echo)
    if len(title) > 24 and body.count(title) > 1:
        first = body.find(title)
        body = body[:first].strip()
    if not title or not body:
        return None
    # Hindi-only release served on the English URL is not useful for
    # English-medium UPSC preparation.
    sample = title + " " + body[:1500]
    dev = len(DEVANAGARI.findall(sample))
    if dev > max(30, 0.25 * len(sample)):
        return None
    words = len(re.findall(r"\S+", body))
    return {
        "prid": prid,
        "url": "https://pib.gov.in/PressReleasePage.aspx?PRID=%s" % prid,
        "title": title,
        "subtitle": subtitle,
        "ministry": ministry,
        "city": city,
        "posted": posted,
        "date": datestr,
        "body": body,
        "words": words,
    }


class Throttle:
    """Adaptive concurrency+delay guard shared by worker threads."""

    def __init__(self, workers):
        self.lock = threading.Lock()
        self.workers = workers
        self.fails = 0
        self.pause_until = 0.0

    def ok(self):
        with self.lock:
            return time.time() >= self.pause_until

    def record(self, success):
        with self.lock:
            self.fails = 0 if success else self.fails + 1
            if self.fails >= 12:
                self.fails = 0
                if self.workers > 2:
                    self.workers = max(2, self.workers // 2)
                    log("throttle: workers -> %d" % self.workers)
                self.pause_until = time.time() + 30.0


def fetch_release(job, throttle, session_tls):
    prid, datestr = job
    path = rel_path(prid, datestr)
    none_path = rel_path(prid, datestr, "json.none")
    os.makedirs(os.path.dirname(path), exist_ok=True)

    try:
        s = session_tls.session
    except AttributeError:
        s = requests.Session()
        s.headers.update({"User-Agent": UA, "Referer": LIST_URL})
        session_tls.session = s

    last_err = None
    for attempt in range(3):
        try:
            while not throttle.ok():
                time.sleep(5)
            r = s.get(DETAIL_URL.format(prid=prid), timeout=45)
            throttle.record(True)
            if r.status_code == 404:
                open(none_path, "w").close()
                return "none"
            r.raise_for_status()
            rec = parse_detail(prid, r.text)
            if rec is None:
                # not parseable: deleted or Hindi-only -> confirm once, then
                # record as none so it is never retried
                if attempt == 0:
                    time.sleep(1.0 + random.random())
                    continue
                open(none_path, "w").close()
                return "none"
            payload = json.dumps(rec, sort_keys=True, ensure_ascii=False)
            tmp = path + ".tmp"
            with gzip.open(tmp, "wt", encoding="utf-8") as f:
                f.write(payload)
            os.replace(tmp, path)
            return "ok"
        except Exception as e:
            last_err = e
            throttle.record(False)
            time.sleep((2 ** attempt) * 2 + random.random())
    return "fail:%s" % last_err


def fetch_releases(from_date, to_date, workers, limit):
    with open(INDEX_PATH) as f:
        index = json.load(f)
    jobs = []
    for prid, meta in index.items():
        d = meta.get("date") or ""
        if not (from_date.isoformat() <= d <= to_date.isoformat()):
            continue
        if os.path.exists(rel_path(prid, d)) or os.path.exists(rel_path(prid, d, "json.none")):
            continue
        jobs.append((prid, d))
    jobs.sort(key=lambda j: j[1])  # oldest first
    if limit:
        jobs = jobs[:limit]
    log("to fetch: %d releases (%d workers)" % (len(jobs), workers))
    if not jobs:
        return

    throttle = Throttle(workers)
    stats = {"ok": 0, "none": 0, "fail": 0}
    t0 = time.time()

    done = 0
    with cf.ThreadPoolExecutor(max_workers=workers) as ex:
        futures = {ex.submit(fetch_release, j, throttle, threading.local()): j
                   for j in jobs}
        for fut in cf.as_completed(futures):
            try:
                res = fut.result()
            except Exception as e:
                res = "fail:%s" % e
            if res == "ok":
                stats["ok"] += 1
            elif res == "none":
                stats["none"] += 1
            else:
                stats["fail"] += 1
            done += 1
            if done % 250 == 0 or done == len(jobs):
                rate = done / max(1e-9, time.time() - t0)
                eta = (len(jobs) - done) / max(0.1, rate)
                log("%d/%d ok=%d none=%d fail=%d (%.1f/s, eta %.0fm)"
                    % (done, len(jobs), stats["ok"], stats["none"],
                       stats["fail"], rate, eta / 60))
    log("fetch complete: %s" % stats)


# --------------------------------------------------------------------------- #
# Phase 3: status
# --------------------------------------------------------------------------- #


def status():
    with open(INDEX_PATH) as f:
        index = json.load(f)
    have = none = 0
    months = {}
    for prid, meta in index.items():
        d = meta.get("date") or "????-??"
        mk = d[:7]
        months.setdefault(mk, [0, 0, 0])
        if os.path.exists(rel_path(prid, d)):
            have += 1
            months[mk][0] += 1
        elif os.path.exists(rel_path(prid, d, "json.none")):
            none += 1
            months[mk][1] += 1
        else:
            months[mk][2] += 1
    print("index: %d releases | fetched: %d | no-english/deleted: %d | missing: %d"
          % (len(index), have, none, len(index) - have - none))
    for mk in sorted(months):
        f_, n, m = months[mk]
        print("  %s  fetched=%-5d none=%-4d missing=%-5d" % (mk, f_, n, m))


# --------------------------------------------------------------------------- #

def main():
    ap = argparse.ArgumentParser(description="PIB release harvester")
    ap.add_argument("--index", action="store_true", help="enumerate month listings")
    ap.add_argument("--releases", action="store_true", help="fetch release details")
    ap.add_argument("--all", action="store_true", help="index + releases")
    ap.add_argument("--status", action="store_true", help="coverage report")
    ap.add_argument("--from", dest="from_date", default="2023-12-11",
                    help="window start YYYY-MM-DD (default 3 years back)")
    ap.add_argument("--to", dest="to_date", default=None,
                    help="window end YYYY-MM-DD (default today)")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0, help="cap fetches (debug)")
    args = ap.parse_args()

    to_date = dt.date.fromisoformat(args.to_date) if args.to_date else dt.date.today()
    from_date = dt.date.fromisoformat(args.from_date)
    os.makedirs(RELEASES_DIR, exist_ok=True)

    if args.status:
        status()
        return
    if args.all or args.index:
        build_index(from_date, to_date)
    if args.all or args.releases:
        fetch_releases(from_date, to_date, args.workers, args.limit)
    if not (args.all or args.index or args.releases or args.status):
        ap.print_help()


if __name__ == "__main__":
    main()
