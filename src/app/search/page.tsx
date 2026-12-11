import Link from "next/link";
import { db, searchPassages, listMinistries } from "@/lib/db";

export const dynamic = "force-dynamic";

function highlight(text: string, q: string): { pre: string; hit: string; post: string } | null {
  const terms = q
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
  if (!terms.length) return null;
  const lower = text.toLowerCase();
  let best = -1;
  let bestLen = 0;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (best < 0 || i < best + 60)) {
      if (best < 0 || i < best) best = i;
      bestLen = t.length;
    }
  }
  if (best < 0) return null;
  return {
    pre: text.slice(Math.max(0, best - 120), best),
    hit: text.slice(best, best + bestLen),
    post: text.slice(best + bestLen, best + 320),
  };
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; ministry?: string; from?: string; to?: string }>;
}) {
  const sp = await searchParams;
  const q = (sp.q || "").trim();
  const ministry = sp.ministry || "";
  const from = sp.from || "";
  const to = sp.to || "";

  let ministries: { name: string; n: number }[] = [];
  let hits: {
    prid: number;
    title: string;
    ministry: string;
    date: string;
    url: string;
    text: string;
  }[] = [];
  let searched = false;
  try {
    ministries = await listMinistries(db());
    if (q) {
      searched = true;
      hits = await searchPassages(db(), q, {
        ministry: ministry || undefined,
        from: from || undefined,
        to: to || undefined,
        limit: 24,
      });
    }
  } catch {
    // corpus missing
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-12 pb-16">
      <div className="stamp mb-3">FULL-TEXT ACROSS EVERY RELEASE</div>
      <h1 className="display text-[clamp(2rem,6vw,3.4rem)] text-[#17202e]">
        Search the archive
      </h1>
      <p className="mt-3 text-[14px] text-[#55606f] max-w-2xl leading-relaxed">
        SQLite FTS5 with a UPSC synonym layer — “MSP” also matches “minimum support
        price”, “GST” matches “goods and services tax”. Results are passages, ranked by
        bm25 with title and ministry weighting.
      </p>

      <form method="get" className="mt-7 flex flex-wrap gap-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="scheme, mission, figure, appointment…"
          className="flex-1 min-w-[16rem] rounded-lg border border-[#d3cab4] bg-[#fffefb] px-4 py-2.5 text-[14.5px] text-[#17202e] outline-none focus:border-[#d96d17] transition-colors"
        />
        <select
          name="ministry"
          defaultValue={ministry}
          className="rounded-lg border border-[#d3cab4] bg-[#fffefb] px-3 py-2.5 text-[12.5px] text-[#3a4454] outline-none max-w-[15rem]"
        >
          <option value="">All ministries</option>
          {ministries.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name} ({m.n})
            </option>
          ))}
        </select>
        <input
          name="from"
          defaultValue={from}
          placeholder="from YYYY-MM-DD"
          className="rounded-lg border border-[#d3cab4] bg-[#fffefb] px-3 py-2.5 text-[12.5px] text-[#3a4454] outline-none w-40"
        />
        <input
          name="to"
          defaultValue={to}
          placeholder="to YYYY-MM-DD"
          className="rounded-lg border border-[#d3cab4] bg-[#fffefb] px-3 py-2.5 text-[12.5px] text-[#3a4454] outline-none w-40"
        />
        <button
          type="submit"
          className="display text-[15px] px-5 py-2 rounded-md bg-[#12325f] text-white hover:bg-[#d96d17] transition-colors tracking-wider"
        >
          SEARCH
        </button>
      </form>

      {searched && (
        <div className="mt-8">
          <div className="mono text-[10px] tracking-[0.16em] text-[#8a94a0] mb-4">
            {hits.length} PASSAGE{hits.length === 1 ? "" : "S"}
            {ministry ? ` · ${ministry.toUpperCase()}` : ""}
            {from || to ? ` · ${from || "…"} → ${to || "…"}` : ""}
          </div>
          {hits.length === 0 && (
            <div className="rounded-lg border border-[#e3dccc] bg-[#fffefb] px-5 py-8 text-center text-[13.5px] text-[#55606f]">
              Nothing matched. Try official terminology — scheme names (PM Vishwakarma),
              mission names (National Green Hydrogen Mission), or ministry topics
              (semiconductor, silk, coast guard).
            </div>
          )}
          <div className="space-y-3">
            {hits.map((h) => {
              const hl = highlight(h.text, q);
              return (
                <div
                  key={`${h.prid}-${h.text.slice(0, 24)}`}
                  className="rounded-lg border border-[#e3dccc] bg-[#fffefb] px-4 py-3.5 card-hover"
                >
                  <div className="flex flex-wrap items-center gap-2 mb-1.5">
                    <span className="mono text-[9.5px] text-[#b45410] font-semibold">
                      {h.ministry}
                    </span>
                    <span className="mono text-[9.5px] text-[#8a94a0]">{h.date}</span>
                    <a
                      href={h.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mono text-[9px] text-[#12325f] link-ink ml-auto"
                    >
                      PIB ↗
                    </a>
                  </div>
                  <Link
                    href={`/release/${h.prid}`}
                    className="block text-[13.5px] font-medium text-[#12325f] hover:text-[#d96d17] leading-snug transition-colors"
                  >
                    {h.title}
                  </Link>
                  <p className="text-[12.5px] text-[#55606f] leading-relaxed mt-1.5">
                    {hl ? (
                      <>
                        …{hl.pre}
                        <mark className="bg-[#f5ddc2] px-0.5 rounded-sm">{hl.hit}</mark>
                        {hl.post}…
                      </>
                    ) : (
                      <>{h.text.slice(0, 300).replace(/\n+/g, " ")}…</>
                    )}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
