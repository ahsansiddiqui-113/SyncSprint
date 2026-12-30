import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { changelogStatus, listReleases } from "@/server/services/releases";
import { listProjects } from "@/server/services/workspace";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ReleasesBoard } from "@/components/releases/releases-board";

export const metadata = { title: "Releases" };

export default async function ReleasesPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const [{ projects }, releases, changelog] = await Promise.all([
    listProjects(db, user.id, org.slug),
    listReleases(db, user.id, org.id),
    changelogStatus(db, user.id, org.id),
  ]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Releases" }]} />}
        title="Releases"
        description="Plan versions of each project, track what's done, generate release notes and publish them to your public changelog."
      />
      <ReleasesBoard
        org={{ id: org.id, slug: org.slug }}
        role={role}
        projects={projects.map((p) => ({ id: p.id, name: p.name, key: p.key }))}
        initial={releases}
        changelog={{ enabled: changelog.enabled }}
      />
    </main>
  );
}
