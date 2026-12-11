import { db, stats, listMinistries } from "@/lib/db";
import { resolveProvider, probeZai } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { provider, model, configured } = resolveProvider();
    let resolved = provider as string;
    if (!configured) resolved = "retrieval-only";
    if (provider === "zai" && !(await probeZai())) resolved = "retrieval-only";
    return Response.json({
      ...(await stats(db())),
      topMinistries: (await listMinistries(db())).slice(0, 8),
      llm: {
        provider: resolved,
        model: resolved === "retrieval-only" ? null : model || null,
      },
    });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "corpus not built" },
      { status: 503 }
    );
  }
}
