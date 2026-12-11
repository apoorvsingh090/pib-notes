import Link from "next/link";
import { notFound } from "next/navigation";
import { db, getRelease } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ReleasePage({
  params,
}: {
  params: Promise<{ prid: string }>;
}) {
  const { prid } = await params;
  const id = Number(prid);
  if (!Number.isInteger(id) || id <= 0) notFound();

  let rec = null;
  try {
    rec = await getRelease(db(), id);
  } catch {
    // corpus missing
  }
  if (!rec) notFound();

  return (
    <article className="max-w-3xl mx-auto px-4 sm:px-6 pt-12 pb-16">
      <Link href="/search" className="mono text-[10px] text-[#12325f] link-ink">
        ← BACK TO SEARCH
      </Link>
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Link
          href={`/ministries?m=${encodeURIComponent(rec.ministry)}`}
          className="rounded-full border border-[#e3dccc] bg-[#fffefb] px-3 py-1 text-[11.5px] text-[#b45410] hover:border-[#d96d17] transition-colors"
        >
          {rec.ministry}
        </Link>
        <span className="mono text-[10px] text-[#8a94a0]">{rec.date}</span>
        {rec.city && (
          <span className="mono text-[10px] text-[#8a94a0]">PIB {rec.city}</span>
        )}
        <span className="mono text-[10px] text-[#8a94a0]">
          {rec.words.toLocaleString("en-IN")} words
        </span>
      </div>

      <h1 className="display text-[clamp(1.5rem,4.5vw,2.4rem)] text-[#17202e] mt-4 leading-[1.1]">
        {rec.title}
      </h1>
      {rec.subtitle && (
        <p className="mt-3 text-[14px] text-[#55606f] leading-relaxed border-l-3 border-[#d3cab4] pl-4">
          {rec.subtitle}
        </p>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        <a
          href={rec.url}
          target="_blank"
          rel="noreferrer"
          className="display text-[14px] px-4 py-2 rounded-md bg-[#12325f] text-white hover:bg-[#d96d17] transition-colors tracking-wider"
        >
          OFFICIAL RELEASE ↗
        </a>
        <Link
          href={`/chat?q=${encodeURIComponent(rec.title)}`}
          className="display text-[14px] px-4 py-2 rounded-md border border-[#d3cab4] bg-[#fffefb] text-[#17202e] hover:border-[#d96d17] hover:text-[#b45410] transition-colors tracking-wider"
        >
          ASK ABOUT THIS →
        </Link>
      </div>

      <div className="mt-10 register space-y-5">
        {rec.passages.map((p, i) => (
          <div key={p.ord}>
            <p className="text-[14.5px] leading-[1.8] text-[#2a3444] whitespace-pre-line">
              {p.text}
            </p>
            {rec.passages.length > 1 && (
              <div className="mono text-[8.5px] text-[#b3a98f] mt-2">
                PASSAGE {i + 1}/{rec.passages.length}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="mt-10 pt-6 border-t border-[#e3dccc] mono text-[9.5px] text-[#8a94a0] leading-relaxed">
        RELEASE ID {rec.prid} · ARCHIVED FROM {rec.url} · PART OF THE PIB NOTES CORPUS
      </div>
    </article>
  );
}
