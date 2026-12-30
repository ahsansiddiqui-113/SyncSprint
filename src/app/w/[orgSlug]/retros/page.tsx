import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { listRetros } from "@/server/services/retros";
import { listSprints } from "@/server/services/sprints";
import { listProjects } from "@/server/services/workspace";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { RetrosList } from "@/components/retros/retros-list";

export const metadata = { title: "Retros" };

export default async function RetrosPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const [retros, { projects }] = await Promise.all([listRetros(db, user.id, org.id), listProjects(db, user.id, org.slug)]);
  const sprints = (await Promise.all(projects.map((p) => listSprints(db, user.id, org.id, p.id)))).flat();
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Retros" }]} />}
        title="Retros"
        description="Look back together: collect cards, vote on what matters most, and turn action items into tasks."
      />
      <RetrosList
        org={{ id: org.id, slug: org.slug }}
        role={role}
        initial={retros}
        projects={projects.map((p) => ({ id: p.id, name: p.name, key: p.key }))}
        sprints={sprints.map((s) => ({ id: s.id, projectId: s.projectId, name: s.name, status: s.status }))}
      />
    </main>
  );
}
