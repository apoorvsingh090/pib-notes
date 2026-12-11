import Link from "next/link";
import { db, listMinistries, listReleases } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function MinistriesPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const sp = await searchParams;
  const selected = sp.m || "";

  let ministries: { name: string; n: number }[] = [];
  let releases: { prid: number; title: string; ministry: string; date: string; words: number }[] = [];
  let total = 0;
  try {
    ministries = await listMinistries(db());
    if (selected) {
      const res = await listReleases(db(), { ministry: selected, limit: 40 });
      releases = res.items;
      total = res.total;
    }
  } catch {
    // corpus missing
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-16">
      <div className="stamp mb-3">THE GOVERNMENT, BY DEPARTMENT</div>
      <h1 className="display text-[clamp(2rem,6vw,3.4rem)] text-[#17202e]">
        Browse by ministry
      </h1>
      <p className="mt-3 text-[14px] text-[#55606f] max-w-2xl leading-relaxed">
        {ministries.length} ministries and departments, exactly as PIB attributes them.
        Pick one to see its releases, or ask questions with the ministry filter set in{" "}
        <Link href="/chat" className="link-ink">
          Ask
        </Link>
        .
      </p>

      <div className="mt-8 grid md:grid-cols-[22rem_1fr] gap-6 items-start">
        {/* ministry list */}
        <div className="rounded-lg border border-[#e3dccc] bg-[#fffefb] max-h-[70vh] overflow-y-auto">
          {ministries.map((m) => (
            <Link
              key={m.name}
              href={`/ministries?m=${encodeURIComponent(m.name)}`}
              className={`flex items-center justify-between px-4 py-2.5 border-b border-[#efe9db] last:border-0 transition-colors ${
                selected === m.name
                  ? "bg-[#f4f0e6] text-[#b45410]"
                  : "text-[#3a4454] hover:bg-[#f8f5ec]"
              }`}
            >
              <span className="text-[13px] leading-snug">{m.name}</span>
              <span className="mono text-[10px] text-[#8a94a0] ml-3 shrink-0">{m.n}</span>
            </Link>
          ))}
        </div>

        {/* releases of selected ministry */}
        <div>
          {!selected && (
            <div className="rounded-lg border border-dashed border-[#d3cab4] bg-[#fffefb] px-6 py-12 text-center text-[13.5px] text-[#55606f]">
              ← Pick a ministry to browse its releases.
            </div>
          )}
          {selected && (
            <>
              <div className="flex items-baseline gap-3 mb-4 flex-wrap">
                <h2 className="display text-[20px] text-[#17202e]">{selected}</h2>
                <span className="mono text-[10px] tracking-[0.14em] text-[#8a94a0]">
                  {total.toLocaleString("en-IN")} RELEASES IN CORPUS
                </span>
              </div>
              <div className="space-y-2.5">
                {releases.map((r) => (
                  <Link
                    key={r.prid}
                    href={`/release/${r.prid}`}
                    className="block rounded-lg border border-[#e3dccc] bg-[#fffefb] px-4 py-3 card-hover"
                  >
                    <div className="flex items-center gap-2">
                      <span className="mono text-[9.5px] text-[#8a94a0]">{r.date}</span>
                      <span className="mono text-[9px] text-[#b3a98f]">
                        {r.words.toLocaleString("en-IN")} words
                      </span>
                    </div>
                    <div className="text-[13.5px] text-[#12325f] leading-snug mt-1">
                      {r.title.length > 130 ? r.title.slice(0, 128) + "…" : r.title}
                    </div>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
