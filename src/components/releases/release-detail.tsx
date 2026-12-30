"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, Circle, Eye, Globe, Loader2, Pencil, Plus, RotateCcw, Rocket, Search, Sparkles, Trash2, X } from "lucide-react";
import type { OrgRole } from "@/db/schema";
import type { getRelease } from "@/server/services/releases";
import {
  deleteReleaseAction, generateReleaseNotesAction, getReleaseAction, releaseCandidatesAction, setPublishedAction, setReleaseTaskAction, setReleasedAction, updateReleaseAction,
} from "@/actions/releases.actions";
import { can, isAdminRole } from "@/lib/rbac-shared";
import { cn } from "@/lib/utils";
import { formatShort } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { ProgressBar, ReleaseNotes } from "./release-notes";
import { ChangelogCard, StatusChip } from "./releases-board";

type Release = Awaited<ReturnType<typeof getRelease>>;
type Candidate = { id: string; ref: string; title: string; type: string; status: string; done: boolean };

const TYPE_STYLE: Record<string, string> = {
  epic: "bg-violet-50 text-violet-700 border-violet-200",
  story: "bg-emerald-50 text-emerald-700 border-emerald-200",
  task: "bg-sky-50 text-sky-700 border-sky-200",
  bug: "bg-rose-50 text-rose-700 border-rose-200",
};

export function ReleaseDetail({
  org,
  role,
  initial,
  changelogEnabled,
}: {
  org: { id: string; slug: string };
  role: OrgRole;
  initial: Release;
  changelogEnabled: boolean;
}) {
  const router = useRouter();
  const [r, setR] = useState(initial);
  const [pending, start] = useTransition();
  const canEdit = can(role, "CREATE_OR_MOVE_TASK");
  const released = r.status === "released";

  const reload = useCallback(() => {
    getReleaseAction(org.id, r.id).then((x) => x.ok && setR(x.release));
  }, [org.id, r.id]);

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, ok?: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.message ?? "Something went wrong");
      if (ok) toast.success(ok);
      reload();
    });

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_26rem]">
      <div className="space-y-6">
        <Card className="p-6">
          <Header org={org} r={r} canEdit={canEdit} onSaved={reload} />
          <div className="mt-5">
            <div className="mb-1.5 flex items-baseline justify-between text-[15px]">
              <span className="text-muted">{r.done} of {r.total} tasks done</span>
              <b className="tabular-nums">{Math.round(r.progress * 100)}%</b>
            </div>
            <ProgressBar value={r.progress} className="h-2.5" />
          </div>
          {canEdit && (
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {!released ? (
                <Button
                  disabled={pending}
                  onClick={() => {
                    if (r.unfinished > 0 && !confirm(`${r.unfinished} task${r.unfinished === 1 ? " isn't" : "s aren't"} done yet. Release anyway?`)) return;
                    run(() => setReleasedAction(org.id, r.id, true), "Released! Notes are ready to publish.");
                  }}
                >
                  <Rocket className="h-4 w-4" /> Mark as released
                </Button>
              ) : (
                <>
                  <Button
                    variant={r.published ? "subtle" : "default"}
                    disabled={pending}
                    onClick={() => run(() => setPublishedAction(org.id, r.id, !r.published), r.published ? "Removed from the changelog" : "Published to the changelog")}
                  >
                    <Globe className="h-4 w-4" /> {r.published ? "Unpublish" : "Publish to changelog"}
                  </Button>
                  <Button variant="outline" disabled={pending} onClick={() => run(() => setReleasedAction(org.id, r.id, false), "Back to planned")}>
                    <RotateCcw className="h-4 w-4" /> Reopen
                  </Button>
                </>
              )}
              {r.unfinished > 0 && !released && (
                <span className="text-[14px] text-amber-700">{r.unfinished} unfinished</span>
              )}
              {r.published && !changelogEnabled && (
                <span className="text-[14px] text-amber-700">Published, but the workspace changelog is off{isAdminRole(role) ? "" : " — ask an admin to turn it on"}.</span>
              )}
              <Button
                variant="ghost"
                className="ml-auto text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                disabled={pending}
                onClick={() => {
                  if (!confirm(`Delete ${r.name}? Its tasks stay where they are.`)) return;
                  start(async () => {
                    const res = await deleteReleaseAction(org.id, r.id);
                    if (!res.ok) return void toast.error(res.message);
                    toast.success("Release deleted");
                    router.push(`/w/${org.slug}/releases`);
                  });
                }}
              >
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            </div>
          )}
        </Card>

        <NotesEditor org={org} r={r} canEdit={canEdit} onSaved={reload} />
      </div>

      <div className="space-y-6">
        {isAdminRole(role) && <ChangelogCard org={org} initial={changelogEnabled} />}
        <Card className="p-5">
          <h2 className="mb-3 text-[16px] font-semibold">Tasks in this release</h2>
          {r.tasks.length === 0 && <p className="mb-3 text-[14.5px] text-subtle">No tasks yet. Add the work that ships in {r.name}.</p>}
          <ul className="divide-y divide-border">
            {r.tasks.map((t) => (
              <li key={t.id} className="group flex items-center gap-2.5 py-2">
                {t.done ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" /> : <Circle className="h-4 w-4 shrink-0 text-subtle" />}
                <span className="font-mono text-[12.5px] text-muted">{t.ref}</span>
                <span className={cn("min-w-0 flex-1 truncate text-[14.5px]", t.done && "text-muted")} title={t.title}>{t.title}</span>
                <span className={cn("rounded border px-1.5 text-[11.5px] font-medium capitalize", TYPE_STYLE[t.type])}>{t.type}</span>
                {canEdit && (
                  <button
                    className="rounded p-1 text-subtle opacity-0 transition hover:bg-hover hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                    aria-label={`Remove ${t.ref}`}
                    onClick={() => run(() => setReleaseTaskAction(org.id, r.id, t.id, false))}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && <CandidatePicker org={org} releaseId={r.id} onAdded={reload} />}
        </Card>
      </div>
    </div>
  );
}

function Header({ org, r, canEdit, onSaved }: { org: { id: string; slug: string }; r: Release; canEdit: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(r.name);
  const [targetDate, setTargetDate] = useState(r.targetDate ?? "");
  const [pending, start] = useTransition();
  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const res = await updateReleaseAction(org.id, r.id, { name, targetDate: targetDate || null });
            if (!res.ok) return void toast.error(res.message);
            setEditing(false);
            onSaved();
          });
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="max-w-xs" aria-label="Release name" autoFocus />
        <Input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className="w-44" aria-label="Target date" />
        <Button disabled={pending || !name.trim()}>Save</Button>
        <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
      </form>
    );
  }
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-3">
          <h2 className="text-2xl font-bold tracking-tight">{r.name}</h2>
          <StatusChip released={r.status === "released"} />
          {r.published && <span className="inline-flex items-center gap-1 text-[13px] font-medium text-sky-700"><Globe className="h-3.5 w-3.5" /> On the changelog</span>}
        </div>
        <p className="mt-1 text-[15px] text-muted">
          <Link href={`/w/${org.slug}/projects/${r.project.key}`} className="hover:underline">{r.project.name}</Link>
          {" · "}
          {r.status === "released" && r.releasedAt ? `Released ${new Date(r.releasedAt).toLocaleDateString()}` : r.targetDate ? `Target ${formatShort(r.targetDate)}` : "No target date"}
        </p>
      </div>
      {canEdit && (
        <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
          <Pencil className="h-4 w-4" /> Edit
        </Button>
      )}
    </div>
  );
}

function NotesEditor({ org, r, canEdit, onSaved }: { org: { id: string }; r: Release; canEdit: boolean; onSaved: () => void }) {
  const [text, setText] = useState(r.notes ?? "");
  const [preview, setPreview] = useState(!canEdit);
  const [pending, start] = useTransition();
  useEffect(() => setText(r.notes ?? ""), [r.notes]);
  const dirty = text !== (r.notes ?? "");
  return (
    <Card className="p-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[16px] font-semibold">Release notes</h2>
        {canEdit && (
          <>
            <Button variant="ghost" size="sm" onClick={() => setPreview(!preview)}>
              {preview ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />} {preview ? "Edit" : "Preview"}
            </Button>
            <Button
              variant="ai"
              size="sm"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  if (text.trim() && !confirm("Replace the current notes with generated ones?")) return;
                  const res = await generateReleaseNotesAction(org.id, r.id);
                  if (!res.ok) return void toast.error(res.message);
                  setText(res.notes);
                  setPreview(false);
                  toast.success("Generated from the done tasks — edit, then save");
                })
              }
            >
              <Sparkles className="h-4 w-4" /> Generate from tasks
            </Button>
          </>
        )}
      </div>
      {preview || !canEdit ? (
        text.trim() ? <ReleaseNotes notes={text} /> : <p className="text-[15px] text-subtle">No notes yet.</p>
      ) : (
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="min-h-72 font-mono text-[14px]"
          placeholder={"## New\n- ENG-12 Dark mode\n\n## Fixes\n- ENG-15 Crash when saving"}
          aria-label="Release notes"
        />
      )}
      {canEdit && (
        <div className="mt-3 flex items-center gap-3">
          <Button
            disabled={pending || !dirty}
            onClick={() =>
              start(async () => {
                const res = await updateReleaseAction(org.id, r.id, { notes: text });
                if (!res.ok) return void toast.error(res.message);
                toast.success("Notes saved");
                onSaved();
              })
            }
          >
            Save notes
          </Button>
          {dirty && <span className="text-[14px] text-amber-700">Unsaved changes</span>}
          <span className="ml-auto text-[13px] text-subtle">Use “## Heading” and “- item”.</span>
        </div>
      )}
    </Card>
  );
}

function CandidatePicker({ org, releaseId, onAdded }: { org: { id: string }; releaseId: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [onlyDone, setOnlyDone] = useState(false);
  const [list, setList] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const id = setTimeout(() => {
      releaseCandidatesAction(org.id, releaseId, q, onlyDone).then((r) => {
        setLoading(false);
        if (r.ok) setList(r.tasks);
      });
    }, 180);
    return () => clearTimeout(id);
  }, [open, q, onlyDone, org.id, releaseId]);

  if (!open) {
    return (
      <Button variant="subtle" size="sm" className="mt-3 w-full" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" /> Add tasks
      </Button>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-border bg-surface-2/60 p-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search this project's tasks or ENG-12" className="h-10 pl-9" aria-label="Search tasks" />
      </div>
      <div className="mt-2 flex items-center justify-between text-[13.5px] text-muted">
        <label className="inline-flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={onlyDone} onChange={(e) => setOnlyDone(e.target.checked)} className="accent-[var(--color-primary)]" /> Done only
        </label>
        <button className="hover:text-foreground" onClick={() => setOpen(false)}>Close</button>
      </div>
      <ul className="mt-2 max-h-72 overflow-y-auto">
        {loading && <li className="flex items-center gap-2 py-2 text-[14px] text-subtle"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</li>}
        {!loading && list.length === 0 && <li className="py-2 text-[14px] text-subtle">No matching tasks.</li>}
        {!loading &&
          list.map((t) => (
            <li key={t.id}>
              <button
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white"
                onClick={() =>
                  start(async () => {
                    const r = await setReleaseTaskAction(org.id, releaseId, t.id, true);
                    if (!r.ok) return void toast.error(r.message);
                    setList((l) => l.filter((x) => x.id !== t.id));
                    onAdded();
                  })
                }
              >
                {t.done ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" /> : <Circle className="h-4 w-4 shrink-0 text-subtle" />}
                <span className="font-mono text-[12.5px] text-muted">{t.ref}</span>
                <span className="min-w-0 flex-1 truncate text-[14.5px]">{t.title}</span>
                <span className="text-[12.5px] text-subtle">{t.status}</span>
                <Plus className="h-3.5 w-3.5 text-primary" />
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}
