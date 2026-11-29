import { notFound } from "next/navigation";
import { db } from "@/db";
import { AppError } from "@/lib/errors";
import { requireUserOrRedirect } from "@/lib/session";
import { listSupportInbox } from "@/server/services/support";
import { SupportInbox } from "@/components/platform/support-inbox";

export const metadata = { title: "Support inbox", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** The SyncSprint team's side of the live chat. Everyone else gets a 404. */
export default async function SupportInboxPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const user = await requireUserOrRedirect("/platform/support");
  const { c } = await searchParams;
  let conversations;
  try {
    conversations = await listSupportInbox(db, user.id, "open");
  } catch (err) {
    if (err instanceof AppError) notFound();
    throw err;
  }
  return <SupportInbox me={{ name: user.name }} initial={conversations} initialId={c ?? conversations[0]?.id ?? null} />;
}
