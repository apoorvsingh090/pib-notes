"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/chat", label: "Ask" },
  { href: "/notes", label: "High-yield notes" },
  { href: "/search", label: "Search" },
  { href: "/ministries", label: "Ministries" },
  { href: "/method", label: "Method" },
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="min-h-screen flex flex-col">
      <div className="tricolor" />
      <header className="sticky top-0 z-50 bg-[#faf7f0f2] backdrop-blur-md hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center gap-4">
          <Link href="/" className="flex items-center gap-2.5 shrink-0 group">
            <span className="w-7 h-7 grid place-items-center rounded-sm bg-[#12325f] text-white display text-[14px] group-hover:bg-[#d96d17] transition-colors">
              P
            </span>
            <span className="display text-[16px] text-[#17202e] tracking-wide hidden sm:block">
              PIB Notes
            </span>
            <span className="mono text-[8.5px] tracking-[0.14em] text-[#8a94a0] hidden md:block border-l border-[#e3dccc] pl-3 ml-1">
              GOVT OF INDIA · PRESS RELEASES · UPSC EDITION
            </span>
          </Link>
          <nav className="flex items-center gap-1 ml-auto overflow-x-auto">
            {NAV.map((n) => {
              const active =
                pathname === n.href || (n.href !== "/" && pathname.startsWith(n.href));
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`mono text-[10.5px] tracking-[0.08em] px-2.5 py-1.5 rounded-md whitespace-nowrap transition-colors ${
                    active
                      ? "text-[#b45410] bg-[#f4f0e6] font-semibold"
                      : "text-[#55606f] hover:text-[#17202e] hover:bg-[#f4f0e6]"
                  }`}
                >
                  {n.label.toUpperCase()}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="hairline mt-16">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 flex flex-col sm:flex-row gap-4 sm:items-center justify-between">
          <div className="text-[12.5px] text-[#8a94a0] leading-relaxed max-w-xl">
            Grounded exclusively in{" "}
            <a
              href="https://www.pib.gov.in"
              target="_blank"
              rel="noreferrer"
              className="link-ink"
            >
              Press Information Bureau
            </a>{" "}
            English releases. PIB Notes is an independent study aid, not
            affiliated with the Government of India or PIB — always verify
            against the official release before the exam hall.
          </div>
          <div className="mono text-[9.5px] tracking-[0.12em] text-[#8a94a0]">
            PIB NOTES · OPEN CORPUS · CC BY 4.0
          </div>
        </div>
      </footer>
    </div>
  );
}
