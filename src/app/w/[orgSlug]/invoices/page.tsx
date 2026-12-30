import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { invoiceSummary, listInvoices, type InvoiceStatus } from "@/server/services/invoicing";
import { listClients } from "@/server/services/clients";
import { isAdminRole } from "@/lib/rbac-shared";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { InvoicesTabs, InvoicesView } from "@/components/invoicing/invoices-view";
import { AdminsOnly } from "@/components/invoicing/admins-only";

export const metadata = { title: "Invoices" };

const STATUSES = ["draft", "sent", "paid", "void", "outstanding"] as const;

export default async function InvoicesPage({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ status?: string; new?: string }> }) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const header = (
    <PageHeader
      eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Invoices" }]} />}
      title="Invoices"
      description="Turn billable hours into invoices, send them with a link your client can open and print, and keep track of what's paid."
    />
  );
  if (!isAdminRole(role)) {
    return (
      <main className="w-full px-10 py-10 2xl:px-14">
        {header}
        <AdminsOnly what="invoices" />
      </main>
    );
  }
  const status = (STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as InvoiceStatus | "outstanding") : null;
  const [invoices, summary, clients] = await Promise.all([
    listInvoices(db, user.id, org.id, { status }),
    invoiceSummary(db, user.id, org.id),
    listClients(db, user.id, org.id),
  ]);
  const openFor = sp.new !== undefined ? (clients.some((c) => c.id === sp.new) ? sp.new : "") : null;
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      {header}
      <InvoicesTabs slug={org.slug} active="invoices" />
      <InvoicesView
        org={{ id: org.id, slug: org.slug }}
        invoices={invoices}
        summary={summary}
        status={status ?? ""}
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        openFor={openFor}
      />
    </main>
  );
}
