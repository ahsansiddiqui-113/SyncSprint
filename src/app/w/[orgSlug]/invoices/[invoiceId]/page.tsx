import { notFound } from "next/navigation";
import { db } from "@/db";
import { loadWorkspace, orNotFound } from "@/server/page-guards";
import { getInvoice, invoicePublicUrl } from "@/server/services/invoicing";
import { listClients } from "@/server/services/clients";
import { isAdminRole } from "@/lib/rbac-shared";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { InvoiceEditor } from "@/components/invoicing/invoice-editor";

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ orgSlug: string; invoiceId: string }> }) {
  const { orgSlug, invoiceId } = await params;
  const { user, org, role } = await loadWorkspace(orgSlug);
  if (!isAdminRole(role) || !/^[0-9a-f-]{36}$/i.test(invoiceId)) notFound();
  const [inv, clients] = await Promise.all([orNotFound(() => getInvoice(db, user.id, org.id, invoiceId)), listClients(db, user.id, org.id, { includeArchived: true })]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Invoices", href: `/w/${org.slug}/invoices` }, { label: inv.label }]} />}
        title={inv.label}
        description={inv.client ? `For ${inv.client.name}` : "No client yet"}
      />
      <InvoiceEditor
        key={inv.id}
        org={{ id: org.id, slug: org.slug }}
        initial={inv}
        clients={clients.filter((c) => !c.archived || c.id === inv.client?.id).map((c) => ({ id: c.id, name: c.name }))}
        publicUrl={invoicePublicUrl(inv.publicToken)}
      />
    </main>
  );
}
