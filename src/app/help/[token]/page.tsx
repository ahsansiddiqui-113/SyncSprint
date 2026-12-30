import { notFound } from "next/navigation";
import { db } from "@/db";
import { getPortal } from "@/server/services/desk";
import { Logo } from "@/components/ui/card";
import { PortalForm } from "@/components/desk/portal-form";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const p = await getPortal(db, token);
  return { title: p ? `${p.name} · ${p.workspace}` : "Help", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
}

export default async function HelpPortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const portal = await getPortal(db, token);
  if (!portal) notFound();
  return (
    <main className="min-h-screen bg-canvas px-4 py-10">
      <div className="mx-auto max-w-xl">
        <PortalForm token={token} portal={portal} />
        <p className="mt-8 flex items-center justify-center gap-2 text-[13px] text-subtle">
          Powered by <Logo className="text-[13px] [&_svg]:h-5 [&_svg]:w-5" />
        </p>
      </div>
    </main>
  );
}
