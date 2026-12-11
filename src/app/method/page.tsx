import Link from "next/link";
import stats from "@/data/stats.json";

export const metadata = {
  title: "Method — PIB Notes",
};

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: "Why only PIB?",
    a: (
      <>
        You asked for a UPSC note maker with PIB as the single source — and that
        constraint is a feature. Every sentence in the corpus is an official
        Government of India statement with a known ministry, date and URL. No
        journalism, no aggregation, no rewritten summaries: the raw primary
        record, indexed.
      </>
    ),
  },
  {
    q: "What exactly is in the corpus?",
    a: (
      <>
        Every English press release published on pib.gov.in from{" "}
        {stats.earliest} to {stats.latest} — {stats.releases.toLocaleString("en-IN")} releases
        from {stats.ministries} ministries, {stats.words.toLocaleString("en-IN")} words,
        indexed as {stats.passages.toLocaleString("en-IN")} note-sized passages. Hindi-only
        releases are excluded (this is an English-medium tool); deleted releases are
        marked, not guessed.
      </>
    ),
  },
  {
    q: "How are answers produced?",
    a: (
      <>
        Two layers. <strong>Retrieval</strong> (always): your question is expanded with a
        UPSC synonym layer (MSP → “minimum support price”, GST → “goods and services
        tax”) and matched against a SQLite FTS5 index with bm25 ranking, title and
        ministry weighting, and release-level dedupe. <strong>Composition</strong> (optional):
        if an LLM provider is configured, the top passages become a strict system
        prompt demanding the exam-note format with inline [n] citations; without a
        provider, a deterministic extractive mode quotes the passages with the same
        citation contract.
      </>
    ),
  },
  {
    q: "Can it hallucinate?",
    a: (
      <>
        The LLM layer is instructed to use only the numbered sources and to say
        plainly when the corpus doesn&apos;t cover something. The zero-LLM mode
        <em> cannot</em> hallucinate by construction — it quotes PIB verbatim. And
        because every claim carries [n] citations, you can always verify against the
        official release in one click. Treat the tool as a finder and first draft,
        not a substitute for reading the release before the exam.
      </>
    ),
  },
  {
    q: "Is the corpus reproducible?",
    a: (
      <>
        Yes. The harvester, corpus builder and notes extractor are all in{" "}
        <span className="mono text-[12px]">pipeline/</span>. The build is deterministic —
        CI rebuilds the digest from the archived releases and fails on any byte
        difference. The full data ships with the repo, so the app runs offline with
        no API keys.
      </>
    ),
  },
];

export default function MethodPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-12 pb-16">
      <div className="stamp mb-3">HOW THIS THING WORKS</div>
      <h1 className="display text-[clamp(2rem,6vw,3.4rem)] text-[#17202e]">
        Method &amp; provenance
      </h1>

      <div className="mt-8 space-y-3">
        {[
          ["01", "Harvest", "pipeline/harvest.py drives PIB's own month archive (2 ASP.NET postbacks per month), then fetches each release page politely — bounded concurrency, jittered retries, adaptive throttle. Hindi-only and deleted releases get .none markers instead of guesses."],
          ["02", "Normalize", "Each release becomes a small JSON record — {prid, url, title, subtitle, ministry, city, posted, date, body, words} — gzip-compressed, one file per release, organised by month."],
          ["03", "Index", "build_corpus.py splits releases into ~380-word, paragraph-aligned passages and loads them into SQLite with an FTS5 index (porter stemmer). bm25() weights title hits 4x and ministry hits 0.35x."],
          ["04", "Answer", "Retrieval always runs. With a configured LLM, passages are composed into exam-shaped notes under strict citation rules. Without one, deterministic extraction quotes the passages — still cited, still useful."],
          ["05", "Verify", "extract_notes.py mines the corpus for high-yield facts (cabinet approvals, launches, appointments, awards, indices, MoUs, inaugurations, big figures) — deterministic output that CI diffs after every rebuild."],
        ].map(([k, t, d]) => (
          <div key={k} className="flex gap-4 rounded-lg border border-[#e3dccc] bg-[#fffefb] px-4 py-4">
            <div className="mono text-[11px] text-[#b45410] pt-0.5 shrink-0">{k}</div>
            <div>
              <div className="display text-[16px] text-[#17202e]">{t}</div>
              <p className="text-[13px] leading-relaxed text-[#55606f] mt-1">{d}</p>
            </div>
          </div>
        ))}
      </div>

      <h2 className="display text-[24px] text-[#17202e] mt-12 mb-5">FAQ</h2>
      <div className="space-y-4">
        {FAQ.map((f) => (
          <div key={f.q}>
            <h3 className="text-[14.5px] font-semibold text-[#0c2444]">{f.q}</h3>
            <p className="text-[13.5px] leading-relaxed text-[#55606f] mt-1.5">{f.a}</p>
          </div>
        ))}
      </div>

      <div className="mt-12 rounded-lg border border-[#e3dccc] bg-[#fffefb] px-5 py-5">
        <div className="mono text-[9.5px] tracking-[0.18em] text-[#8a94a0] mb-3">
          CORPUS DIGEST (CI-VERIFIED)
        </div>
        <pre className="mono text-[11px] text-[#3a4454] leading-relaxed overflow-x-auto">
{`${stats.releases.toLocaleString("en-IN")} releases
${stats.ministries} ministries
${stats.passages.toLocaleString("en-IN")} passages
${stats.words.toLocaleString("en-IN")} words
${stats.earliest} → ${stats.latest}
sha256(digest) = ${stats.digest}`}
        </pre>
      </div>

      <div className="mt-10">
        <Link href="/chat" className="display text-[16px] text-[#12325f] link-ink">
          PUT IT TO WORK →
        </Link>
      </div>
    </div>
  );
}
