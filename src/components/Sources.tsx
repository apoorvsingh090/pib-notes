"use client";

import { useEffect, useState } from "react";

export interface Source {
  n: number;
  prid: number;
  title: string;
  ministry: string;
  date: string;
  url: string;
  excerpt: string;
}

/** Scroll a source card into view + flash it. */
export function scrollToSource(n: number, prefixId: string) {
  const el = document.getElementById(`${prefixId}-src-${n}`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1200);
}

export function useStats() {
  const [stats, setStats] = useState<null | {
    releases: number;
    passages: number;
    words: number;
    ministries: number;
    earliest: string;
    latest: string;
  }>(null);
  useEffect(() => {
    fetch("/api/stats")
      .then((r) => (r.ok ? r.json() : null))
      .then(setStats)
      .catch(() => {});
  }, []);
  return stats;
}

export function StatsStrip({
  stats,
}: {
  stats: ReturnType<typeof useStats>;
}) {
  if (!stats) return null;
  const cells: [string, string][] = [
    ["PRESS RELEASES", stats.releases.toLocaleString("en-IN")],
    ["MINISTRIES", String(stats.ministries)],
    ["INDEXED PASSAGES", stats.passages.toLocaleString("en-IN")],
    ["TOTAL WORDS", stats.words.toLocaleString("en-IN")],
    ["WINDOW", `${stats.earliest} → ${stats.latest}`],
  ];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border border-[#e3dccc] rounded-lg overflow-hidden bg-[#fffefb]">
      {cells.map(([label, value], i) => (
        <div
          key={label}
          className={`px-4 py-3 ${i > 0 ? "border-l border-[#e3dccc]" : ""} ${
            i >= 2 ? "border-t sm:border-t-0" : ""
          } ${i >= 3 ? "lg:border-t-0" : ""}`}
        >
          <div className="mono text-[8.5px] tracking-[0.16em] text-[#8a94a0]">{label}</div>
          <div className="display text-[19px] text-[#17202e] mt-1">{value}</div>
        </div>
      ))}
    </div>
  );
}

export function SourcesPanel({ sources, prefixId }: { sources: Source[]; prefixId: string }) {
  if (!sources.length) return null;
  return (
    <div className="mt-5">
      <div className="flex items-center gap-3 mb-2.5">
        <span className="mono text-[9px] tracking-[0.18em] text-[#8a94a0]">
          REFERENCES — PIB RELEASES
        </span>
        <span className="h-px flex-1 bg-[#e3dccc]" />
      </div>
      <div className="space-y-2">
        {sources.map((s) => (
          <div
            key={s.n}
            id={`${prefixId}-src-${s.n}`}
            className="rounded-lg border border-[#e3dccc] bg-[#fffefb] px-3.5 py-3 transition-all"
          >
            <div className="flex items-start gap-2.5">
              <span className="cite shrink-0 mt-0.5">{s.n}</span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="mono text-[9.5px] text-[#b45410] font-semibold tracking-[0.04em]">
                    {s.ministry}
                  </span>
                  <span className="mono text-[9.5px] text-[#8a94a0]">{s.date}</span>
                </div>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block text-[13px] font-medium text-[#12325f] hover:text-[#d96d17] leading-snug mt-0.5 transition-colors"
                >
                  {s.title}
                </a>
                <details className="group mt-1">
                  <summary className="mono text-[9.5px] text-[#55606f] cursor-pointer hover:text-[#17202e] tracking-[0.06em] select-none">
                    EXCERPT ▾
                  </summary>
                  <p className="text-[12.5px] text-[#55606f] leading-relaxed mt-1.5 whitespace-pre-line">
                    {s.excerpt}
                  </p>
                </details>
                <div className="mono text-[8.5px] text-[#8a94a0] mt-1.5">
                  RELEASE ID {s.prid} · PIB.GOV.IN
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
