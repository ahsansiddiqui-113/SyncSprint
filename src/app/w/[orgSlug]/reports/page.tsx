import { db } from "@/db";
import { AppError } from "@/lib/errors";
import { loadWorkspace } from "@/server/page-guards";
import { REPORT_KEYS, mySubscriptions, reportProjects, runReport, type ReportKey } from "@/server/services/reports";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ReportsCenter } from "@/components/reports/reports-center";

export const metadata = { title: "Reports" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ReportsPage({
  params, searchParams,
}: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ report?: string; from?: string; to?: string; project?: string }> }) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const { user, org } = await loadWorkspace(orgSlug);
  const key: ReportKey = (REPORT_KEYS as readonly string[]).includes(sp.report ?? "") ? (sp.report as ReportKey) : "throughput";
  const [projects, subs] = await Promise.all([reportProjects(db, user.id, org.id), mySubscriptions(db, user.id, org.id)]);
  const projectId = projects.some((p) => p.id === sp.project) ? sp.project! : null;
  let initial;
  try {
    initial = await runReport(db, user.id, org.id, { report: key, from: DATE.test(sp.from ?? "") ? sp.from : null, to: DATE.test(sp.to ?? "") ? sp.to : null, projectId });
  } catch (err) {
    // A bad range in the URL falls back to the default (last 30 days).
    if (!(err instanceof AppError)) throw err;
    initial = await runReport(db, user.id, org.id, { report: key, projectId });
  }
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Reports" }]} />}
        title="Reports"
        description="Ready-made reports on delivery, workload and time. Filter by dates and project, download a CSV, or get one by email."
      />
      <ReportsCenter
        org={{ id: org.id, slug: org.slug }}
        projects={projects}
        initial={initial}
        subscriptions={Object.fromEntries(subs.map((s) => [s.report, s.frequency]))}
      />
    </main>
  );
}
