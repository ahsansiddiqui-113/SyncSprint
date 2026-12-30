import { notFound } from "next/navigation";
import { db } from "@/db";
import { isAdminRole } from "@/lib/rbac-shared";
import { appBaseUrl } from "@/lib/base-url";
import { loadWorkspace } from "@/server/page-guards";
import { listDesks, listMacros } from "@/server/services/desk";
import { listProjects } from "@/server/services/workspace";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { DeskSettings } from "@/components/desk/desk-settings";

export const metadata = { title: "Service desk settings" };

export default async function DeskSettingsPage({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ new?: string }> }) {
  const { orgSlug } = await params;
  const { new: startNew } = await searchParams;
  const { user, org, role, viaSupport } = await loadWorkspace(orgSlug);
  if (!isAdminRole(role) || viaSupport) notFound();
  const [desks, macros, { projects }] = await Promise.all([listDesks(db, user.id, org.id), listMacros(db, user.id, org.id), listProjects(db, user.id, org.slug)]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={<Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Service desk", href: `/w/${org.slug}/desk` }, { label: "Settings" }]} />}
        title="Service desk settings"
        description="Desks, their public request portals, response-time targets, where escalations go, and canned replies."
      />
      <DeskSettings
        org={{ id: org.id, slug: org.slug }}
        baseUrl={appBaseUrl()}
        initialDesks={desks}
        initialMacros={macros}
        projects={projects.map((p) => ({ id: p.id, name: p.name, key: p.key }))}
        startNew={startNew === "1" || desks.length === 0}
      />
    </main>
  );
}
