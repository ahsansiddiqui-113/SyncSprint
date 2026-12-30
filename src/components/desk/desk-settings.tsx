"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Check, Copy, ExternalLink, Loader2, Pencil, Plus, RefreshCw, Trash2, Zap } from "lucide-react";
import {
  createDeskAction, createMacroAction, deleteDeskAction, deleteMacroAction, rotatePortalTokenAction, updateDeskAction, updateMacroAction,
} from "@/actions/desk.actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Desk = {
  id: string; name: string; key: string; intro: string | null; portalToken: string; portalEnabled: boolean;
  projectId: string | null; projectName: string | null; firstResponseMins: number | null; resolveMins: number | null; openCount: number;
};
type Macro = { id: string; title: string; body: string; deskId: string | null };
type Project = { id: string; name: string; key: string };

const UNITS = [{ id: "m", mins: 1, label: "minutes" }, { id: "h", mins: 60, label: "hours" }, { id: "d", mins: 1440, label: "days" }] as const;
function splitMins(mins: number | null) {
  if (!mins) return { n: "", unit: "h" as const };
  const u = [...UNITS].reverse().find((x) => mins % x.mins === 0) ?? UNITS[0];
  return { n: String(mins / u.mins), unit: u.id };
}
function readMins(fd: FormData, name: string) {
  const n = Number(fd.get(`${name}N`) || 0);
  const unit = UNITS.find((u) => u.id === fd.get(`${name}U`)) ?? UNITS[1];
  return n > 0 ? Math.round(n * unit.mins) : null;
}

function SlaField({ name, label, value, help }: { name: string; label: string; value: number | null; help: string }) {
  const v = splitMins(value);
  return (
    <div className="space-y-1">
      <Label htmlFor={`${name}N`}>{label}</Label>
      <div className="flex gap-2">
        <Input id={`${name}N`} name={`${name}N`} type="number" min={0} step="any" defaultValue={v.n} placeholder="None" className="h-10 w-28" />
        <Select name={`${name}U`} defaultValue={v.unit} className="h-10 w-32" aria-label={`${label} unit`}>
          {UNITS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </Select>
      </div>
      <p className="text-[12.5px] text-subtle">{help}</p>
    </div>
  );
}

function DeskForm({ desk, projects, pending, onSubmit, onCancel, submitLabel }: {
  desk?: Desk; projects: Project[]; pending: boolean; submitLabel: string;
  onSubmit: (input: { name: string; key: string; intro: string | null; projectId: string | null; firstResponseMins: number | null; resolveMins: number | null; portalEnabled: boolean }) => void;
  onCancel?: () => void;
}) {
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        onSubmit({
          name: String(fd.get("name") ?? ""), key: String(fd.get("key") ?? ""), intro: String(fd.get("intro") ?? "") || null,
          projectId: String(fd.get("projectId") ?? "") || null, firstResponseMins: readMins(fd, "fr"), resolveMins: readMins(fd, "rs"),
          portalEnabled: fd.get("portalEnabled") === "on",
        });
      }}
    >
      <div className="grid gap-4 md:grid-cols-[1fr_160px]">
        <div className="space-y-1"><Label htmlFor={`name-${desk?.id ?? "new"}`}>Name</Label><Input id={`name-${desk?.id ?? "new"}`} name="name" required maxLength={120} defaultValue={desk?.name} placeholder="IT help" className="h-10" /></div>
        <div className="space-y-1">
          <Label htmlFor={`key-${desk?.id ?? "new"}`}>Ticket key</Label>
          <Input id={`key-${desk?.id ?? "new"}`} name="key" required minLength={2} maxLength={10} pattern="[A-Za-z]{2,10}" defaultValue={desk?.key} placeholder="HELP" className="h-10 uppercase" />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`intro-${desk?.id ?? "new"}`}>Intro on the request page</Label>
        <Textarea id={`intro-${desk?.id ?? "new"}`} name="intro" rows={2} maxLength={1000} defaultValue={desk?.intro ?? ""} placeholder="Tell us what's wrong and we'll get back to you within a working day." />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <SlaField name="fr" label="First response target" value={desk?.firstResponseMins ?? null} help="Time to the first public reply." />
        <SlaField name="rs" label="Resolution target" value={desk?.resolveMins ?? null} help="Time to resolve the request." />
        <div className="space-y-1">
          <Label htmlFor={`proj-${desk?.id ?? "new"}`}>Project for escalations</Label>
          <Select id={`proj-${desk?.id ?? "new"}`} name="projectId" defaultValue={desk?.projectId ?? ""} className="h-10">
            <option value="">None</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}
          </Select>
          <p className="text-[12.5px] text-subtle">&quot;Create task&quot; puts tickets in its first column.</p>
        </div>
      </div>
      <label className="flex items-center gap-2 text-[14px] text-muted">
        <input type="checkbox" name="portalEnabled" defaultChecked={desk?.portalEnabled ?? true} /> Public request portal is on
      </label>
      <div className="flex gap-2">
        <Button disabled={pending}>{pending && <Loader2 className="h-4 w-4 animate-spin" />} {submitLabel}</Button>
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-canvas px-3 py-2 text-[13px]">{url}</code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            toast.success("Link copied");
            window.setTimeout(() => setCopied(false), 1500);
          } catch {
            toast.error("Couldn't copy. Select the link and copy it.");
          }
        }}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} Copy
      </Button>
      <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-[14px] text-muted hover:bg-hover" aria-label="Open portal">
        <ExternalLink className="h-4 w-4" />
      </a>
    </div>
  );
}

export function DeskSettings({ org, baseUrl, initialDesks, initialMacros, projects, startNew }: {
  org: { id: string; slug: string };
  baseUrl: string;
  initialDesks: Desk[];
  initialMacros: Macro[];
  projects: Project[];
  startNew: boolean;
}) {
  const router = useRouter();
  const desks = initialDesks;
  const macros = initialMacros;
  const [creating, setCreating] = useState(startNew);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [macroEdit, setMacroEdit] = useState<string | null>(null);

  async function run<T extends { ok: boolean; message?: string }>(id: string, fn: () => Promise<T>, success: string) {
    setPending(id);
    const r = await fn();
    setPending(null);
    if (!r.ok) {
      toast.error((r as { message?: string }).message ?? "Something went wrong");
      return false;
    }
    toast.success(success);
    router.refresh();
    return true;
  }

  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_420px]">
      <section className="space-y-4">
        <div className="flex items-center">
          <h2 className="text-[18px] font-semibold">Desks</h2>
          <Link href={`/w/${org.slug}/desk`} className="ml-4 text-[14px] font-medium text-primary hover:underline">Open the inbox</Link>
          {!creating && <Button className="ml-auto" size="sm" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New desk</Button>}
        </div>

        {creating && (
          <Card className="p-6">
            <h3 className="mb-4 text-[16px] font-semibold">New desk</h3>
            <DeskForm
              projects={projects}
              pending={pending === "new"}
              submitLabel="Create desk"
              onCancel={desks.length ? () => setCreating(false) : undefined}
              onSubmit={async (input) => {
                if (await run("new", () => createDeskAction(org.id, input), "Desk created")) setCreating(false);
              }}
            />
          </Card>
        )}

        {desks.map((d) => {
          const url = `${baseUrl}/help/${d.portalToken}`;
          return (
            <Card key={`${d.id}-${d.portalToken}`} className="p-6">
              {editing === d.id ? (
                <DeskForm
                  desk={d}
                  projects={projects}
                  pending={pending === d.id}
                  submitLabel="Save changes"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (input) => {
                    if (await run(d.id, () => updateDeskAction(org.id, d.id, input), "Desk saved")) setEditing(null);
                  }}
                />
              ) : (
                <>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="text-[16px] font-semibold">{d.name}</h3>
                        <span className="rounded-md bg-surface-2 px-1.5 text-[12.5px] font-semibold text-muted">{d.key}</span>
                        <span className="text-[13px] text-subtle">{d.openCount} open</span>
                      </div>
                      {d.intro && <p className="mt-1 line-clamp-2 text-[14px] text-muted">{d.intro}</p>}
                      <p className="mt-1 text-[13px] text-subtle">
                        First response: {d.firstResponseMins ? fmtMins(d.firstResponseMins) : "no target"} · Resolution: {d.resolveMins ? fmtMins(d.resolveMins) : "no target"} · Escalates to: {d.projectName ?? "no project"}
                      </p>
                    </div>
                    <div className="ml-auto flex shrink-0 gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(d.id)}><Pencil className="h-4 w-4" /> Edit</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-rose-600 hover:text-rose-700"
                        aria-label={`Delete ${d.name}`}
                        onClick={() => {
                          if (!window.confirm(`Delete "${d.name}" and all ${d.key} tickets? This can't be undone.`)) return;
                          void run(d.id, () => deleteDeskAction(org.id, d.id), "Desk deleted");
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-4 space-y-2 rounded-lg border border-border p-3">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-medium">Request portal</span>
                      <label className="ml-auto flex cursor-pointer items-center gap-2 text-[13.5px] text-muted">
                        <input
                          type="checkbox"
                          checked={d.portalEnabled}
                          disabled={pending === d.id}
                          onChange={(e) => void run(d.id, () => updateDeskAction(org.id, d.id, { portalEnabled: e.target.checked }), e.target.checked ? "Portal turned on" : "Portal turned off")}
                        />
                        {d.portalEnabled ? "On" : "Off"}
                      </label>
                    </div>
                    {d.portalEnabled ? <CopyLink url={url} /> : <p className="text-[13px] text-subtle">The portal link shows &quot;not found&quot; while it&apos;s off. Existing requesters can still follow their tickets.</p>}
                    <button
                      className="flex cursor-pointer items-center gap-1 text-[13px] text-muted hover:text-foreground"
                      onClick={() => {
                        if (!window.confirm("Make a new portal link? The current link will stop working.")) return;
                        void run(d.id, () => rotatePortalTokenAction(org.id, d.id), "New portal link ready");
                      }}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Get a new link
                    </button>
                  </div>
                </>
              )}
            </Card>
          );
        })}
      </section>

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-primary" />
          <h2 className="text-[18px] font-semibold">Macros</h2>
        </div>
        <p className="text-[14px] text-muted">
          Canned replies agents insert from the composer. Placeholders: <code className="text-[12.5px]">{"{{first_name}} {{name}} {{ref}} {{subject}} {{agent}} {{desk}}"}</code>
        </p>
        <Card className="p-5">
          <MacroForm key={`new-${macros.length}`} desks={desks} pending={pending === "macro-new"} submitLabel="Add macro" onSubmit={(input) => run("macro-new", () => createMacroAction(org.id, input), "Macro added")} />
        </Card>
        {macros.length === 0 && <p className="text-[14px] text-subtle">No macros yet.</p>}
        <ul className="space-y-2">
          {macros.map((m) => (
            <li key={m.id}>
              <Card className="p-4">
                {macroEdit === m.id ? (
                  <MacroForm
                    macro={m}
                    desks={desks}
                    pending={pending === m.id}
                    submitLabel="Save"
                    onCancel={() => setMacroEdit(null)}
                    onSubmit={async (input) => {
                      const ok = await run(m.id, () => updateMacroAction(org.id, m.id, input), "Macro saved");
                      if (ok) setMacroEdit(null);
                      return ok;
                    }}
                  />
                ) : (
                  <div className="flex items-start gap-2">
                    <div className="min-w-0">
                      <div className="text-[14.5px] font-semibold">{m.title}</div>
                      <div className="text-[12.5px] text-subtle">{m.deskId ? desks.find((d) => d.id === m.deskId)?.name ?? "Desk" : "All desks"}</div>
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[13.5px] text-muted">{m.body}</p>
                    </div>
                    <div className="ml-auto flex shrink-0">
                      <Button size="icon" variant="ghost" aria-label={`Edit ${m.title}`} onClick={() => setMacroEdit(m.id)}><Pencil className="h-4 w-4" /></Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${m.title}`}
                        className="text-rose-600"
                        onClick={() => {
                          if (window.confirm(`Delete the macro "${m.title}"?`)) void run(m.id, () => deleteMacroAction(org.id, m.id), "Macro deleted");
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function MacroForm({ macro, desks, pending, submitLabel, onSubmit, onCancel }: {
  macro?: Macro; desks: Desk[]; pending: boolean; submitLabel: string;
  onSubmit: (input: { title: string; body: string; deskId: string | null }) => Promise<boolean>;
  onCancel?: () => void;
}) {
  return (
    <form
      className={cn("space-y-3")}
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        const ok = await onSubmit({ title: String(fd.get("title") ?? ""), body: String(fd.get("body") ?? ""), deskId: String(fd.get("deskId") ?? "") || null });
        if (ok && !macro) form.reset();
      }}
    >
      <div className="grid grid-cols-[1fr_150px] gap-2">
        <Input name="title" required maxLength={80} defaultValue={macro?.title} placeholder="Title, e.g. Password reset" className="h-10" aria-label="Macro title" />
        <Select name="deskId" defaultValue={macro?.deskId ?? ""} className="h-10" aria-label="Desk">
          <option value="">All desks</option>
          {desks.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </Select>
      </div>
      <Textarea name="body" required rows={4} maxLength={10_000} defaultValue={macro?.body} placeholder={"Hi {{first_name}},\n\nThanks for reaching out about {{ref}}…"} aria-label="Macro text" />
      <div className="flex gap-2">
        <Button size="sm" disabled={pending}>{pending && <Loader2 className="h-4 w-4 animate-spin" />} {submitLabel}</Button>
        {onCancel && <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

function fmtMins(m: number) {
  if (m % 1440 === 0) return `${m / 1440}d`;
  if (m % 60 === 0) return `${m / 60}h`;
  if (m > 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${m}m`;
}
