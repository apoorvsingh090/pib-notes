"use client";

import { useMemo, useState } from "react";
import notesData from "@/data/notes.json";

interface Fact {
  fact: string;
  title: string;
  ministry: string;
  date: string;
  prid: string;
  url: string;
}

const CATEGORY_META: Record<string, { label: string; blurb: string }> = {
  cabinet_approvals: {
    label: "Cabinet approvals",
    blurb: "Union Cabinet / CCEA decisions — allocations, scheme approvals, policy greenlights.",
  },
  scheme_launches: {
    label: "Launches",
    blurb: "New schemes, missions, portals and campaigns launched across ministries.",
  },
  appointments: {
    label: "Appointments",
    blurb: "Appointments, charge assumptions, elections and swearings-in worth knowing.",
  },
  awards_honours: {
    label: "Awards & honours",
    blurb: "Padma and other national awards, prizes and felicitations announced by PIB.",
  },
  reports_indices: {
    label: "Reports & indices",
    blurb: "Report releases, index rankings and survey findings — frequent prelims fodder.",
  },
  agreements_mous: {
    label: "Agreements & MoUs",
    blurb: "Signed MoUs, pacts and partnerships — domestic and international.",
  },
  infrastructure: {
    label: "Infrastructure",
    blurb: "Inaugurations, foundation stones, flag-offs and commissions.",
  },
  big_figures: {
    label: "Big figures",
    blurb: "₹ crore allocations, percentages and growth numbers straight from releases.",
  },
};

const PAGE_SIZE = 24;

export default function NotesPage() {
  const categories = (notesData as { categories: Record<string, Fact[]> }).categories;
  const catKeys = useMemo(
    () =>
      Object.keys(categories).sort((a, b) => {
        const ma = CATEGORY_META[a]?.label ?? a;
        const mb = CATEGORY_META[b]?.label ?? b;
        return ma.localeCompare(mb);
      }),
    [categories]
  );
  const [cat, setCat] = useState(catKeys[0] ?? "scheme_launches");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [q, setQ] = useState("");

  const facts = useMemo(() => {
    let list = categories[cat] ?? [];
    if (q.trim()) {
      const needle = q.toLowerCase();
      list = list.filter(
        (f) =>
          f.fact.toLowerCase().includes(needle) ||
          f.title.toLowerCase().includes(needle) ||
          f.ministry.toLowerCase().includes(needle)
      );
    }
    return list;
  }, [categories, cat, q]);

  const total = Object.values(categories).reduce((a, l) => a + l.length, 0);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-12 pb-16">
      <div className="stamp mb-3">DETERMINISTIC EXTRACTION · NO MODEL IN THE LOOP</div>
      <h1 className="display text-[clamp(2rem,6vw,3.4rem)] text-[#17202e]">
        High-yield notes
      </h1>
      <p className="mt-3 text-[14px] text-[#55606f] max-w-2xl leading-relaxed">
        {total.toLocaleString("en-IN")} exam-relevant facts extracted from the corpus by
        deterministic rules — every fact is a verbatim sentence from a PIB release,
        linked to its source. This page works with zero LLM configuration; it is the
        same data the CI pipeline verifies byte-for-byte.
      </p>

      {/* category tabs */}
      <div className="mt-8 flex flex-wrap gap-2">
        {catKeys.map((k) => {
          const meta = CATEGORY_META[k];
          const active = k === cat;
          return (
            <button
              key={k}
              onClick={() => {
                setCat(k);
                setVisible(PAGE_SIZE);
              }}
              className={`rounded-full px-3.5 py-1.5 text-[12.5px] border transition-colors ${
                active
                  ? "bg-[#12325f] text-white border-[#12325f]"
                  : "bg-[#fffefb] text-[#3a4454] border-[#e3dccc] hover:border-[#d3cab4]"
              }`}
            >
              {meta?.label ?? k}
              <span
                className={`mono text-[10px] ml-1.5 ${active ? "text-[#c9d5e8]" : "text-[#8a94a0]"}`}
              >
                {categories[k]?.length ?? 0}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <p className="text-[12.5px] text-[#55606f] flex-1">
          {CATEGORY_META[cat]?.blurb}
        </p>
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setVisible(PAGE_SIZE);
          }}
          placeholder="filter these notes…"
          className="rounded-lg border border-[#d3cab4] bg-[#fffefb] px-3.5 py-2 text-[13px] text-[#17202e] outline-none focus:border-[#d96d17] transition-colors w-full sm:w-64"
        />
      </div>

      {/* facts */}
      <div className="mt-6 space-y-2.5">
        {facts.slice(0, visible).map((f, i) => (
          <div
            key={`${f.prid}-${i}`}
            className="register rounded-r-lg bg-[#fffefb] border border-[#e3dccc] border-l-0 py-3 pr-4"
          >
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="mono text-[9.5px] text-[#b45410] font-semibold">
                {f.ministry}
              </span>
              <span className="mono text-[9.5px] text-[#8a94a0]">{f.date}</span>
              <a
                href={f.url}
                target="_blank"
                rel="noreferrer"
                className="mono text-[9px] text-[#12325f] link-ink ml-auto"
              >
                PIB ↗
              </a>
            </div>
            <p className="text-[13px] text-[#2a3444] leading-relaxed">{f.fact}</p>
            <a
              href={`/release/${f.prid}`}
              className="block text-[11.5px] text-[#12325f] hover:text-[#d96d17] mt-1.5 leading-snug transition-colors"
            >
              {f.title.length > 100 ? f.title.slice(0, 98) + "…" : f.title}
            </a>
          </div>
        ))}
        {facts.length === 0 && (
          <div className="rounded-lg border border-[#e3dccc] bg-[#fffefb] px-5 py-8 text-center text-[13.5px] text-[#55606f]">
            No facts match “{q}” in this category.
          </div>
        )}
      </div>

      {visible < facts.length && (
        <div className="mt-6 text-center">
          <button
            onClick={() => setVisible((v) => v + PAGE_SIZE)}
            className="mono text-[11px] tracking-[0.12em] px-5 py-2.5 rounded-md border border-[#d3cab4] bg-[#fffefb] text-[#12325f] hover:border-[#d96d17] hover:text-[#b45410] transition-colors"
          >
            LOAD {Math.min(PAGE_SIZE, facts.length - visible)} MORE ({facts.length - visible} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
