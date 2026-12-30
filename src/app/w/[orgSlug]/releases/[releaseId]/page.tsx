import { notFound } from "next/navigation";
import { db } from "@/db";
import { loadWorkspace, orNotFound } from "@/server/page-guards";
import { changelogStatus, getRelease } from "@/server/services/releases";
import { PageHeader } from "@/components/ui/card";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ReleaseDetail } from "@/components/releases/release-detail";

export const metadata = { title: "Release" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReleasePage({ params }: { params: Promise<{ orgSlug: string; releaseId: string }> }) {
  const { orgSlug, releaseId } = await params;
  if (!UUID.test(releaseId)) notFound();
  const { user, org, role } = await loadWorkspace(orgSlug);
  const [release, changelog] = await Promise.all([orNotFound(() => getRelease(db, user.id, org.id, releaseId)), changelogStatus(db, user.id, org.id)]);
  return (
    <main className="w-full px-10 py-10 2xl:px-14">
      <PageHeader
        eyebrow={
          <Breadcrumbs items={[{ label: org.name, href: `/w/${org.slug}` }, { label: "Releases", href: `/w/${org.slug}/releases` }, { label: release.name }]} />
        }
        title={`${release.project.key} · ${release.name}`}
      />
      <ReleaseDetail org={{ id: org.id, slug: org.slug }} role={role} initial={release} changelogEnabled={changelog.enabled} />
    </main>
  );
}
