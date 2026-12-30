import { db } from "@/db";
import { loadWorkspace } from "@/server/page-guards";
import { listRates } from "@/server/services/invoicing";
import { listProjectsWithClients } from "@/server/services/clients";
import { listMembers } from "@/server/services/workspace";
import { isAdminRole } from "@/lib/rbac-shared";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { InvoicesTabs } from "@/components/invoicing/invoices-view";
import { RatesEditor } from "@/components/invoicing/rates-editor";
import { AdminsOnly } from "@/components/invoicing/admins-only";

export const metadata = { title: "Rates" };

export default async function RatesPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { user, org, role } = await loadWorkspace(orgSlug);
  const admin = isAdminRole(role);
  const data = admin
    ? await Promise.all([listRates(db, user.id, org.id), listMembers(db, user.id, org.id), listProjectsWithClients(db, user.id, org.id)])
    : null;
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Invoices", href: `/w/${org.slug}/invoices` }, { label: "Rates" }]} />}
        title="Invoices"
        description="Hourly rates decide what tracked time is worth on an invoice."
      />
      {data ? (
        <>
          <InvoicesTabs slug={org.slug} active="rates" />
          <RatesEditor
            org={{ id: org.id }}
            rates={data[0]}
            currency={org.currency}
            members={data[1].filter((m) => m.role !== "guest").map((m) => ({ id: m.userId, name: m.name }))}
            projects={data[2].map((p) => ({ id: p.id, name: p.name, key: p.key }))}
          />
        </>
      ) : (
        <AdminsOnly what="rates" />
      )}
    </main>
  );
}
