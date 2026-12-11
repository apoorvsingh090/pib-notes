"use client";

import React from "react";

/**
 * Minimal inline renderer for assistant answers:
 *   **bold**, *italic*, `- ` bullets, [n] citation chips (also [1,2] / [1, 2]).
 */
export function renderNoteText(
  text: string,
  onCite?: (n: number) => void
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[\d{1,2}(?:\s*,\s*\d{1,2})+\]|\[\d{1,2}\])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = regex.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) {
      out.push(
        <strong key={key++} className="text-[#0c2444] font-semibold">
          {tok.slice(2, -2)}
        </strong>
      );
    } else if (tok.startsWith("*")) {
      out.push(
        <em key={key++} className="text-[#55606f]">
          {tok.slice(1, -1)}
        </em>
      );
    } else {
      const nums = tok
        .slice(1, -1)
        .split(",")
        .map((x) => parseInt(x.trim(), 10))
        .filter((n) => !isNaN(n));
      for (const n of nums) {
        out.push(
          <button
            key={key++}
            className="cite"
            onClick={() => onCite?.(n)}
            title={`Source ${n}`}
          >
            {n}
          </button>
        );
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function NoteProse({
  text,
  onCite,
  caret = false,
}: {
  text: string;
  onCite?: (n: number) => void;
  caret?: boolean;
}) {
  const paras = text.split(/\n{1,}/).filter((p) => p.trim().length);
  return (
    <div className={`text-[14.5px] leading-[1.75] text-[#2a3444] ${caret ? "caret" : ""}`}>
      {paras.map((p, i) => {
        const bullet = /^\s*[-•]\s+/.test(p);
        return (
          <p key={i} className={`${i > 0 ? "mt-3.5" : ""} ${bullet ? "pl-1" : ""}`}>
            {renderNoteText(p, onCite)}
          </p>
        );
      })}
    </div>
  );
}
