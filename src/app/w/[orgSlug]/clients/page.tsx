import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { listClients } from "@/server/services/clients";
import { isAdminRole } from "@/lib/rbac-shared";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ClientsList } from "@/components/clients/clients-list";

export const metadata = { title: "Clients" };

export default async function ClientsPage({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ archived?: string }> }) {
  const { orgSlug } = await params;
  const { archived } = await searchParams;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const showArchived = archived === "1";
  const clients = await listClients(db, user.id, org.id, { includeArchived: showArchived });
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Clients" }]} />}
        title="Clients"
        description="The companies you work for: their people, their projects, the hours you've spent and what they owe."
      />
      <ClientsList org={{ id: org.id, slug: org.slug }} clients={clients} canManage={isAdminRole(role)} currency={org.currency} showArchived={showArchived} />
    </main>
  );
}
