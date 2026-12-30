import { notFound } from "next/navigation";
import { db } from "@/db";
import { loadWorkspace, orNotFound } from "@/server/page-guards";
import { getRetroBoard } from "@/server/services/retros";
import { listProjects } from "@/server/services/workspace";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { RetroBoard } from "@/components/retros/retro-board";

export const metadata = { title: "Retro" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RetroPage({ params }: { params: Promise<{ orgSlug: string; retroId: string }> }) {
  const { orgSlug, retroId } = await params;
  if (!UUID.test(retroId)) notFound();
  const { user, org } = await loadWorkspace(orgSlug);
  const [board, { projects }] = await Promise.all([orNotFound(() => getRetroBoard(db, user.id, org.id, retroId)), listProjects(db, user.id, org.slug)]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Retros", href: `/w/${org.slug}/retros` }, { label: board.title }]} />}
        title={board.title}
      />
      <RetroBoard org={{ id: org.id, slug: org.slug }} initial={board} projects={projects.map((p) => ({ id: p.id, name: p.name, key: p.key }))} />
    </main>
  );
}
