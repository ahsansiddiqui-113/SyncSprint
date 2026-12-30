import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { getMyWeek, listTimesheetsForApproval } from "@/server/services/invoicing";
import { resolveToday } from "@/server/services/capacity";
import { can, isAdminRole } from "@/lib/rbac-shared";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { TimesheetView } from "@/components/invoicing/timesheet-view";

export const metadata = { title: "Timesheets" };

export default async function TimesheetsPage({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ week?: string; tab?: string }> }) {
  const { orgSlug } = await params;
  const { week, tab } = await searchParams;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const isAdmin = isAdminRole(role);
  const day = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : resolveToday();
  const [initialWeek, waiting] = await Promise.all([
    getMyWeek(db, user.id, org.id, day),
    isAdmin ? listTimesheetsForApproval(db, user.id, org.id, "submitted") : Promise.resolve([]),
  ]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Timesheets" }]} />}
        title="Timesheets"
        description="Your week at a glance. Fill in the gaps, mark what's billable, and submit it for approval."
      />
      <TimesheetView
        org={{ id: org.id, slug: org.slug }}
        initialWeek={initialWeek}
        canLog={can(role, "CREATE_OR_MOVE_TASK")}
        isAdmin={isAdmin}
        initialTab={isAdmin && tab === "approvals" ? "approvals" : "week"}
        pendingApprovals={waiting.length}
      />
    </main>
  );
}
