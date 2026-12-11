import { NextRequest } from "next/server";
import { db, searchPassages } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const q = (sp.get("q") || "").trim();
  const ministry = sp.get("ministry") || undefined;
  const from = sp.get("from") || undefined;
  const to = sp.get("to") || undefined;
  const limit = Math.min(Number(sp.get("limit") || 12) || 12, 40);

  if (!q) {
    return Response.json({ error: "missing q" }, { status: 400 });
  }
  const hits = (await searchPassages(db(), q, { ministry, from, to, limit: limit * 3 })).slice(0, limit);
  return Response.json({
    q,
    count: hits.length,
    hits: hits.map((h) => ({
      prid: h.prid,
      title: h.title,
      ministry: h.ministry,
      date: h.date,
      url: h.url,
      text: h.text,
      score: h.score,
    })),
  });
}
