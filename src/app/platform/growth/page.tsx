import { notFound } from "next/navigation";
import { db } from "@/db";
import { AppError } from "@/lib/errors";
import { requireUserOrRedirect } from "@/lib/session";
import { growthOverview, listAnnouncements } from "@/server/services/growth";
import { GrowthDashboard } from "@/components/platform/growth-dashboard";

export const metadata = { title: "Growth · SyncSprint console", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** The owner's growth dashboard and announcements. Everyone who isn't a platform owner gets a 404. */
export default async function GrowthPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const user = await requireUserOrRedirect("/platform/growth");
  const { days } = await searchParams;
  let overview, announcements;
  try {
    [overview, announcements] = await Promise.all([growthOverview(db, user.id, Number(days) || 30), listAnnouncements(db, user.id)]);
  } catch (err) {
    if (err instanceof AppError) notFound();
    throw err;
  }
  return <GrowthDashboard me={{ name: user.name }} initial={overview} announcements={announcements} />;
}
