import { notFound } from "next/navigation";
import { db } from "@/db";
import { getRequesterTicket } from "@/server/services/desk";
import { Logo } from "@/components/ui/card";
import { RequesterThread } from "@/components/desk/requester-thread";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getRequesterTicket(db, token);
  return { title: t ? `${t.ref}: ${t.subject}` : "Request", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
}

export default async function RequesterTicketPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ticket = await getRequesterTicket(db, token);
  if (!ticket) notFound();
  return (
    <main className="min-h-screen bg-canvas px-4 py-10">
      <div className="mx-auto max-w-2xl">
        <RequesterThread token={token} initial={ticket} />
        <p className="mt-8 flex items-center justify-center gap-2 text-[13px] text-subtle">
          Powered by <Logo className="text-[13px] [&_svg]:h-5 [&_svg]:w-5" />
        </p>
      </div>
    </main>
  );
}
