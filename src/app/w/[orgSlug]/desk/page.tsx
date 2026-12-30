import Link from "next/link";
import { LifeBuoy } from "lucide-react";
import { db } from "@/db";
import { hasRole, isAdminRole } from "@/lib/rbac-shared";
import { loadWorkspace } from "@/server/page-guards";
import { listDesks, listMacros } from "@/server/services/desk";
import { listMembers } from "@/server/services/workspace";
import { Card, PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { DeskInbox } from "@/components/desk/desk-inbox";

export const metadata = { title: "Service desk" };

export default async function DeskPage({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ t?: string }> }) {
  const { orgSlug } = await params;
  const { t } = await searchParams;
  const { user, org, role, billing } = await loadWorkspace(orgSlug);
  const [desks, members, macros] = await Promise.all([listDesks(db, user.id, org.id), listMembers(db, user.id, org.id), listMacros(db, user.id, org.id)]);
  const isAdmin = isAdminRole(role);

  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Service desk" }]} />}
        title="Service desk"
        description="Requests from your help portal, with SLA targets, internal notes, canned replies and one-click escalation to a task."
      />
      {desks.length === 0 ? (
        <Card className="mx-auto max-w-xl p-10 text-center">
          <LifeBuoy className="mx-auto h-12 w-12 text-primary" />
          <h2 className="mt-4 text-xl font-semibold">Set up your first help desk</h2>
          <p className="mt-2 text-[15px] text-muted">
            A desk gives you a public request page to share with customers or colleagues. Everything they send lands here as a ticket, with response-time targets so nothing slips.
          </p>
          {isAdmin ? (
            <Link href={`/w/${org.slug}/desk/settings?new=1`} className="mt-6 inline-flex h-11 items-center rounded-lg bg-primary px-5 text-[15px] font-medium text-white hover:bg-primary-dark">
              Create a desk
            </Link>
          ) : (
            <p className="mt-6 text-[14px] text-subtle">Ask a workspace admin to create one.</p>
          )}
        </Card>
      ) : (
        <DeskInbox
          org={{ id: org.id, slug: org.slug }}
          me={{ id: user.id, name: user.name }}
          canWork={hasRole(role, "member") && billing.access === "full"}
          isAdmin={isAdmin}
          desks={desks.map((d) => ({ id: d.id, name: d.name, key: d.key, openCount: d.openCount, hasProject: !!d.projectId }))}
          members={members.map((m) => ({ id: m.userId, name: m.name, canWork: hasRole(m.role, "member") }))}
          macros={macros.map((m) => ({ id: m.id, title: m.title, deskId: m.deskId }))}
          initialId={t && /^[0-9a-f-]{36}$/i.test(t) ? t : null}
        />
      )}
    </main>
  );
}
