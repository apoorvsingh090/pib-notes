import { NextRequest } from "next/server";
import { db, getRelease } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ prid: string }> }
) {
  const { prid } = await ctx.params;
  const id = Number(prid);
  if (!Number.isInteger(id) || id <= 0) {
    return Response.json({ error: "bad prid" }, { status: 400 });
  }
  const rec = await getRelease(db(), id);
  if (!rec) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(rec);
}
