"use client";

import Link from "next/link";
import { useCallback, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarDays, Copy, ExternalLink, Globe, Package, Plus, Rocket, X } from "lucide-react";
import type { OrgRole } from "@/db/schema";
import type { ReleaseSummary } from "@/server/services/releases";
import { createReleaseAction, listReleasesAction, setChangelogEnabledAction } from "@/actions/releases.actions";
import { can, isAdminRole } from "@/lib/rbac-shared";
import { cn } from "@/lib/utils";
import { formatShort } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { useVisiblePoll } from "@/components/workspace/signals";
import { ProgressBar } from "./release-notes";

type Project = { id: string; name: string; key: string };

export function ReleasesBoard({
  org,
  role,
  projects,
  initial,
  changelog,
}: {
  org: { id: string; slug: string };
  role: OrgRole;
  projects: Project[];
  initial: ReleaseSummary[];
  changelog: { enabled: boolean };
}) {
  const [releases, setReleases] = useState(initial);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const canEdit = can(role, "CREATE_OR_MOVE_TASK");

  const reload = useCallback(() => {
    listReleasesAction(org.id).then((r) => r.ok && setReleases(r.releases));
  }, [org.id]);
  useVisiblePoll(reload, 60_000);

  const groups = useMemo(() => {
    const shown = projects.filter((p) => !filter || p.id === filter);
    return shown.map((p) => ({ project: p, releases: releases.filter((r) => r.projectId === p.id) })).filter((g) => g.releases.length || filter);
  }, [projects, releases, filter]);

  const planned = releases.filter((r) => r.status === "planned").length;
  const shipped = releases.filter((r) => r.status === "released").length;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="w-60" aria-label="Filter by project">
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}
        </Select>
        <span className="text-[15px] text-muted">
          <b className="text-foreground">{planned}</b> planned · <b className="text-foreground">{shipped}</b> released
        </span>
        {canEdit && projects.length > 0 && !creating && (
          <Button className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> New release
          </Button>
        )}
      </div>

      {isAdminRole(role) && <ChangelogCard org={org} initial={changelog.enabled} />}

      {creating && <NewReleaseForm org={org} projects={projects} defaultProject={filter || projects[0]?.id || ""} onDone={() => setCreating(false)} />}

      {releases.length === 0 && !creating && (
        <Card className="flex flex-col items-center gap-2 p-12 text-center">
          <Package className="h-9 w-9 text-subtle" />
          <p className="text-[16px] font-medium">No releases yet</p>
          <p className="max-w-md text-[15px] text-subtle">
            {projects.length === 0
              ? "Create a project first, then plan its versions here."
              : canEdit
                ? "Plan a version, add the tasks that go in it, then generate release notes when it ships."
                : "Members can plan versions of each project here."}
          </p>
        </Card>
      )}

      <div className="space-y-8">
        {groups.map(({ project, releases: list }) => (
          <section key={project.id}>
            <h2 className="mb-3 flex items-center gap-2 text-[17px] font-semibold">
              <span className="rounded-md bg-primary-soft px-2 py-0.5 font-mono text-[13px] text-primary">{project.key}</span>
              {project.name}
            </h2>
            {list.length === 0 ? (
              <p className="text-[15px] text-subtle">No releases in this project yet.</p>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {list.map((r) => <ReleaseCard key={r.id} org={org} release={r} />)}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function ReleaseCard({ org, release: r }: { org: { slug: string }; release: ReleaseSummary }) {
  const released = r.status === "released";
  return (
    <Link href={`/w/${org.slug}/releases/${r.id}`} className="group block">
      <Card className="h-full p-5 transition-all group-hover:-translate-y-0.5 group-hover:border-primary/40">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-[18px] font-semibold">{r.name}</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[14px] text-subtle">
              <CalendarDays className="h-3.5 w-3.5" />
              {released && r.releasedAt ? `Released ${new Date(r.releasedAt).toLocaleDateString()}` : r.targetDate ? `Target ${formatShort(r.targetDate)}` : "No target date"}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <StatusChip released={released} />
            {r.published && (
              <span className="inline-flex items-center gap-1 text-[12.5px] font-medium text-sky-700"><Globe className="h-3 w-3" /> Public</span>
            )}
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 flex items-baseline justify-between text-[14px]">
            <span className="text-muted">{r.done} of {r.total} done</span>
            <b className="tabular-nums">{Math.round(r.progress * 100)}%</b>
          </div>
          <ProgressBar value={r.progress} />
        </div>
      </Card>
    </Link>
  );
}

export function StatusChip({ released }: { released: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold",
        released ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-violet-200 bg-violet-50 text-violet-700"
      )}
    >
      {released ? <Rocket className="h-3 w-3" /> : null}
      {released ? "Released" : "Planned"}
    </span>
  );
}

function NewReleaseForm({ org, projects, defaultProject, onDone }: { org: { id: string; slug: string }; projects: Project[]; defaultProject: string; onDone: () => void }) {
  const router = useRouter();
  const [projectId, setProjectId] = useState(defaultProject);
  const [name, setName] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [pending, start] = useTransition();
  return (
    <Card className="mb-6 animate-fade-up p-5">
      <form
        className="grid gap-3 md:grid-cols-[16rem_1fr_11rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await createReleaseAction(org.id, { projectId, name, targetDate: targetDate || null });
            if (!r.ok) return void toast.error(r.message);
            toast.success("Release created — now add its tasks");
            router.push(`/w/${org.slug}/releases/${r.id}`);
          });
        }}
      >
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}
        </Select>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Version, e.g. v2.4 or Spring launch" maxLength={60} aria-label="Release name" />
        <Input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} aria-label="Target date" />
        <div className="flex gap-2">
          <Button disabled={pending || !name.trim() || !projectId}>Create</Button>
          <Button type="button" variant="ghost" onClick={onDone} aria-label="Cancel"><X className="h-4 w-4" /></Button>
        </div>
      </form>
    </Card>
  );
}

export function ChangelogCard({ org, initial }: { org: { id: string; slug: string }; initial: boolean }) {
  const [enabled, setEnabled] = useState(initial);
  const [pending, start] = useTransition();
  const url = typeof window === "undefined" ? `/changelog/${org.slug}` : `${window.location.origin}/changelog/${org.slug}`;
  return (
    <Card className="mb-6 flex flex-wrap items-center gap-4 px-5 py-4">
      <Globe className={cn("h-6 w-6", enabled ? "text-primary" : "text-subtle")} />
      <div className="min-w-0 flex-1">
        <p className="text-[15.5px] font-semibold">Public changelog {enabled ? "is on" : "is off"}</p>
        <p className="text-[14px] text-muted">
          {enabled ? "Released versions you publish appear on a public page anyone can read." : "Turn it on to share published release notes with your customers."}
        </p>
      </div>
      {enabled && (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copied"))}>
            <Copy className="h-4 w-4" /> Copy link
          </Button>
          <a href={`/changelog/${org.slug}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[14.5px] font-medium text-primary hover:underline">
            Open <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}
      <Button
        variant={enabled ? "subtle" : "default"}
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await setChangelogEnabledAction(org.id, !enabled);
            if (!r.ok) return void toast.error(r.message);
            setEnabled(!enabled);
            toast.success(!enabled ? "Public changelog is on" : "Public changelog is off");
          })
        }
      >
        {enabled ? "Turn off" : "Turn on"}
      </Button>
    </Card>
  );
}
