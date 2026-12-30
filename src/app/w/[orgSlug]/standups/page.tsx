import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { listStandups, todayFor } from "@/server/services/standups";
import { listTeams } from "@/server/services/teams";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { StandupsBoard } from "@/components/standups/standups-board";

export const metadata = { title: "Stand-ups" };

export default async function StandupsPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const [standups, today, teams] = await Promise.all([listStandups(db, user.id, org.id), todayFor(db, user.id, org.id), listTeams(db, user.id, org.id)]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Stand-ups" }]} />}
        title="Stand-ups"
        description="Async daily check-ins. Answer a few questions when it suits you, flag blockers, and see who's stuck at a glance."
      />
      <StandupsBoard
        org={{ id: org.id }}
        role={role}
        userId={user.id}
        teams={teams.map((t) => ({ id: t.id, name: t.name, leadId: t.leadId }))}
        initialStandups={standups}
        initialToday={today}
      />
    </main>
  );
}
