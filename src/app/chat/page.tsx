import { Suspense } from "react";
import Chat from "@/components/Chat";
import { db, listMinistries } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ChatPage() {
  let ministries: string[] = [];
  try {
    ministries = (await listMinistries(db())).slice(0, 80).map((m) => m.name);
  } catch {
    // corpus not built — the chat will still render with no filter options
  }
  return (
    <Suspense
      fallback={
        <div className="max-w-4xl mx-auto px-6 pt-16 mono text-[11px] text-[#8a94a0]">
          loading…
        </div>
      }
    >
      <Chat ministries={ministries} />
    </Suspense>
  );
}
