import Link from "next/link";
import { db, stats, listMinistries, listReleases } from "@/lib/db";
import { SUGGESTED_QUESTIONS } from "@/lib/notes";

export const dynamic = "force-dynamic";

function fmt(n: number): string {
  return n.toLocaleString("en-IN");
}

export default async function Home() {
  let s = null;
  let ministries: { name: string; n: number }[] = [];
  let latest: { prid: number; title: string; ministry: string; date: string }[] = [];
  try {
    s = await stats(db());
    ministries = (await listMinistries(db())).slice(0, 18);
    latest = (await listReleases(db(), { limit: 8 })).items;
  } catch {
    // corpus not built yet — page still renders with a hint
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6">
      {/* Hero */}
      <section className="pt-14 sm:pt-20 pb-12">
        <div className="stamp mb-5">UPSC CURRENT AFFAIRS · PIB-ONLY · CITATION-FIRST</div>
        <h1 className="display text-[clamp(2.8rem,9vw,6.4rem)] text-[#17202e]">
          The government
          <br />
          archive, distilled
          <br />
          into <span className="text-[#d96d17]">exam notes.</span>
        </h1>
        <p className="mt-7 max-w-2xl text-[15.5px] leading-relaxed text-[#55606f]">
          PIB Notes indexes{" "}
          <span className="text-[#17202e] font-medium">
            {s ? `${fmt(s.releases)} English press releases` : "every English press release"}
          </span>{" "}
          published by the Press Information Bureau over the last three years —{" "}
          {s ? `${s.ministries} ministries, ${fmt(s.words)} words,` : " all ministries,"}{" "}
          from {s ? s.earliest : "Dec 2023"} to {s ? s.latest : "today"}. Ask a question,
          get structured notes — in brief, key points, mains angle, prelims pointers —
          with every claim cited to the exact release on pib.gov.in.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/chat"
            className="display text-[17px] px-6 py-3 rounded-md bg-[#12325f] text-white hover:bg-[#d96d17] transition-colors tracking-wider"
          >
            Ask the archive →
          </Link>
          <Link
            href="/notes"
            className="display text-[17px] px-6 py-3 rounded-md border border-[#d3cab4] bg-[#fffefb] text-[#17202e] hover:border-[#d96d17] hover:text-[#b45410] transition-colors tracking-wider"
          >
            Browse high-yield notes
          </Link>
        </div>
      </section>

      {/* Stats band */}
      {s && (
        <section className="grid grid-cols-2 sm:grid-cols-4 border border-[#e3dccc] rounded-lg overflow-hidden bg-[#fffefb] mb-14">
          {(
            [
              ["PRESS RELEASES", fmt(s.releases)],
              ["MINISTRIES / DEPARTMENTS", String(s.ministries)],
              ["INDEXED PASSAGES", fmt(s.passages)],
              ["TOTAL WORDS", fmt(s.words)],
            ] as [string, string][]
          ).map(([label, value], i) => (
            <div
              key={label}
              className={`px-5 py-4 ${i > 0 ? "border-l border-[#e3dccc]" : ""} ${
                i >= 2 ? "border-t sm:border-t-0" : ""
              }`}
            >
              <div className="mono text-[8.5px] tracking-[0.16em] text-[#8a94a0]">{label}</div>
              <div className="display text-[24px] text-[#17202e] mt-1.5">{value}</div>
            </div>
          ))}
        </section>
      )}

      {/* What it does */}
      <section className="grid md:grid-cols-3 gap-4 mb-14">
        {[
          {
            k: "01",
            t: "Ask in plain English",
            d: "“Key features of the National Green Hydrogen Mission”, “What did the Cabinet approve for semiconductors?” — the retrieval engine finds the exact passages across 48,000+ releases.",
          },
          {
            k: "02",
            t: "Get exam-shaped notes",
            d: "Every answer follows the UPSC register: In brief → Key points with figures and dates → Mains angle (which GS paper) → Prelims pointers. Copy it straight into your notes.",
          },
          {
            k: "03",
            t: "Verify at the source",
            d: "Inline [n] citations map to the ministry, date and title of each PIB release, with a link to the official page. No hallucinated schemes — if it isn't in PIB, the tool says so.",
          },
        ].map((c) => (
          <div key={c.k} className="rounded-lg border border-[#e3dccc] bg-[#fffefb] p-5 card-hover">
            <div className="mono text-[10px] text-[#b45410] tracking-[0.18em]">{c.k}</div>
            <h3 className="display text-[19px] text-[#17202e] mt-2.5">{c.t}</h3>
            <p className="text-[13.5px] leading-relaxed text-[#55606f] mt-2">{c.d}</p>
          </div>
        ))}
      </section>

      {/* Ministries */}
      {ministries.length > 0 && (
        <section className="mb-14">
          <div className="flex items-center gap-3 mb-4">
            <h2 className="display text-[22px] text-[#17202e]">By ministry</h2>
            <span className="h-px flex-1 bg-[#e3dccc]" />
            <Link href="/ministries" className="mono text-[10px] text-[#12325f] link-ink">
              ALL {s?.ministries ?? ""} →
            </Link>
          </div>
          <div className="flex flex-wrap gap-2">
            {ministries.map((m) => (
              <Link
                key={m.name}
                href={`/ministries?m=${encodeURIComponent(m.name)}`}
                className="rounded-full border border-[#e3dccc] bg-[#fffefb] px-3.5 py-1.5 text-[12.5px] text-[#3a4454] card-hover"
              >
                {m.name}
                <span className="mono text-[10px] text-[#8a94a0] ml-1.5">{m.n}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Latest + suggested */}
      <section className="grid md:grid-cols-2 gap-4 mb-14">
        {latest.length > 0 && (
          <div className="rounded-lg border border-[#e3dccc] bg-[#fffefb] p-5">
            <div className="mono text-[9.5px] tracking-[0.18em] text-[#8a94a0] mb-3.5">
              LATEST IN THE ARCHIVE
            </div>
            <div className="space-y-3">
              {latest.map((r) => (
                <Link
                  key={r.prid}
                  href={`/release/${r.prid}`}
                  className="block group"
                >
                  <div className="flex items-center gap-2">
                    <span className="mono text-[9px] text-[#b45410] font-semibold">
                      {r.ministry}
                    </span>
                    <span className="mono text-[9px] text-[#8a94a0]">{r.date}</span>
                  </div>
                  <div className="text-[13px] text-[#12325f] group-hover:text-[#d96d17] leading-snug mt-0.5 transition-colors">
                    {r.title.length > 110 ? r.title.slice(0, 108) + "…" : r.title}
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}
        <div className="rounded-lg border border-[#e3dccc] bg-[#fffefb] p-5">
          <div className="mono text-[9.5px] tracking-[0.18em] text-[#8a94a0] mb-3.5">
            QUESTIONS THE ARCHIVE ANSWERS WELL
          </div>
          <div className="space-y-2.5">
            {SUGGESTED_QUESTIONS.slice(0, 6).map((q) => (
              <Link
                key={q}
                href={`/chat?q=${encodeURIComponent(q)}`}
                className="block text-[13px] text-[#3a4454] hover:text-[#b45410] leading-snug transition-colors"
              >
                → {q}
              </Link>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
