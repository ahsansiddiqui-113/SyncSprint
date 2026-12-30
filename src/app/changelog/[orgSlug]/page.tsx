import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Rocket } from "lucide-react";
import { db } from "@/db";
import { AppError } from "@/lib/errors";
import { publicChangelog } from "@/server/services/releases";
import { Logo } from "@/components/ui/card";
import { ReleaseNotes } from "@/components/releases/release-notes";

export const dynamic = "force-dynamic";

async function load(orgSlug: string) {
  try {
    return await publicChangelog(db, orgSlug);
  } catch (err) {
    if (err instanceof AppError) return null;
    throw err;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ orgSlug: string }> }): Promise<Metadata> {
  const { orgSlug } = await params;
  const data = await load(orgSlug);
  if (!data) return { title: "Changelog", robots: { index: false } };
  return {
    title: `${data.org.name} changelog`,
    description: `What's new at ${data.org.name}: every release and what changed.`,
    robots: { index: true, follow: true },
  };
}

const fmtDate = new Intl.DateTimeFormat("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const fmtMonth = new Intl.DateTimeFormat("en", { year: "numeric", month: "long", timeZone: "UTC" });

export default async function ChangelogPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const data = await load(orgSlug);
  if (!data) notFound();
  const showProject = new Set(data.releases.map((r) => r.projectName)).size > 1;

  // Group by month for the timeline.
  const months: { label: string; items: typeof data.releases }[] = [];
  for (const r of data.releases) {
    const label = fmtMonth.format(new Date(r.releasedAt));
    const last = months[months.length - 1];
    if (last?.label === label) last.items.push(r);
    else months.push({ label, items: [r] });
  }

  return (
    <main className="min-h-screen bg-canvas">
      <header className="relative overflow-hidden border-b border-border bg-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_20rem_at_20%_-10%,rgba(123,104,238,0.18),transparent),radial-gradient(40rem_18rem_at_90%_0%,rgba(73,204,249,0.16),transparent)]" />
        <div className="relative mx-auto max-w-3xl px-6 pb-14 pt-16">
          <p className="text-[14px] font-bold uppercase tracking-wider text-primary">Changelog</p>
          <h1 className="mt-2 text-4xl font-extrabold tracking-tight sm:text-5xl">What&apos;s new at {data.org.name}</h1>
          <p className="mt-4 text-[17px] leading-relaxed text-muted">New features, improvements and fixes, release by release.</p>
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-6 py-14">
        {data.releases.length === 0 ? (
          <div className="rounded-xl border border-border bg-white p-12 text-center shadow-card">
            <Rocket className="mx-auto h-9 w-9 text-subtle" />
            <p className="mt-3 text-[16px] font-medium">No releases published yet</p>
            <p className="mt-1 text-[15px] text-subtle">Check back soon.</p>
          </div>
        ) : (
          <div className="space-y-14">
            {months.map((m) => (
              <section key={m.label}>
                <h2 className="mb-6 text-[13px] font-bold uppercase tracking-wider text-subtle">{m.label}</h2>
                <ol className="relative space-y-10 border-l-2 border-border pl-8">
                  {m.items.map((r) => (
                    <li key={r.id} id={r.id} className="relative scroll-mt-10">
                      <span className="absolute -left-[41px] top-1.5 flex h-5 w-5 items-center justify-center rounded-full border-4 border-canvas bg-primary shadow-[0_0_0_4px_rgba(123,104,238,0.15)]" aria-hidden />
                      <article className="rounded-xl border border-border bg-white p-6 shadow-card">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <h3 className="text-[21px] font-bold tracking-tight">
                            <a href={`#${r.id}`} className="hover:underline">{r.name}</a>
                          </h3>
                          {showProject && <span className="rounded-md bg-primary-soft px-2 py-0.5 text-[13px] font-medium text-primary">{r.projectName}</span>}
                          <time dateTime={r.releasedAt} className="ml-auto text-[14px] text-subtle">{fmtDate.format(new Date(r.releasedAt))}</time>
                        </div>
                        <div className="mt-4">
                          {r.notes.trim() ? <ReleaseNotes notes={r.notes} /> : <p className="text-[15px] text-subtle">Maintenance release.</p>}
                        </div>
                      </article>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
        <p className="mt-16 flex items-center justify-center gap-2 text-[13px] text-subtle">
          Powered by{" "}
          <Link href="/" className="inline-flex">
            <Logo className="text-[13px] [&_svg]:h-5 [&_svg]:w-5" />
          </Link>
        </p>
      </div>
    </main>
  );
}
