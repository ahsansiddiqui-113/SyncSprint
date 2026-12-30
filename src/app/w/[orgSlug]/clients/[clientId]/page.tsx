import { notFound } from "next/navigation";
import { db } from "@/db";
import { loadWorkspace, orNotFound } from "@/server/page-guards";
import { getClientOverview, listProjectsWithClients } from "@/server/services/clients";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ClientDetail } from "@/components/clients/client-detail";

export const metadata = { title: "Client" };

export default async function ClientPage({ params }: { params: Promise<{ orgSlug: string; clientId: string }> }) {
  const { orgSlug, clientId } = await params;
  const { user, org } = await loadWorkspace(orgSlug);
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) notFound();
  const data = await orNotFound(() => getClientOverview(db, user.id, org.id, clientId));
  const allProjects = data.canManage ? await listProjectsWithClients(db, user.id, org.id) : [];
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Clients", href: `/w/${org.slug}/clients` }, { label: data.client.name }]} />}
        title={data.client.name}
        description={data.client.website ?? data.client.email ?? undefined}
      />
      <ClientDetail org={{ id: org.id, slug: org.slug }} data={data} allProjects={allProjects} />
    </main>
  );
}
