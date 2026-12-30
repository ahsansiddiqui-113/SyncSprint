"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { EyeOff, MessagesSquare, Plus, X } from "lucide-react";
import type { OrgRole } from "@/db/schema";
import type { listRetros } from "@/server/services/retros";
import { createRetroAction } from "@/actions/retros.actions";
import { can } from "@/lib/rbac-shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { PhaseChip } from "./phase";

type Retro = Awaited<ReturnType<typeof listRetros>>[number];
type Project = { id: string; name: string; key: string };
type Sprint = { id: string; projectId: string; name: string; status: string };

const TEMPLATES: { label: string; columns: string[] }[] = [
  { label: "Went well · To improve · Action items", columns: ["Went well", "To improve", "Action items"] },
  { label: "Start · Stop · Continue · Action items", columns: ["Start", "Stop", "Continue", "Action items"] },
  { label: "Mad · Sad · Glad · Action items", columns: ["Mad", "Sad", "Glad", "Action items"] },
  { label: "Liked · Learned · Lacked · Longed for · Action items", columns: ["Liked", "Learned", "Lacked", "Longed for", "Action items"] },
];

export function RetrosList({ org, role, initial, projects, sprints }: { org: { id: string; slug: string }; role: OrgRole; initial: Retro[]; projects: Project[]; sprints: Sprint[] }) {
  const [creating, setCreating] = useState(false);
  const canCreate = can(role, "CREATE_OR_MOVE_TASK");
  return (
    <>
      <div className="mb-6 flex items-center">
        <span className="text-[15px] text-muted">{initial.length} retro{initial.length === 1 ? "" : "s"}</span>
        {canCreate && !creating && (
          <Button className="ml-auto" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New retro</Button>
        )}
      </div>
      {creating && <NewRetroForm org={org} projects={projects} sprints={sprints} onCancel={() => setCreating(false)} />}
      {initial.length === 0 && !creating && (
        <Card className="flex flex-col items-center gap-2 p-12 text-center">
          <MessagesSquare className="h-9 w-9 text-subtle" />
          <p className="text-[16px] font-medium">No retros yet</p>
          <p className="max-w-md text-[15px] text-subtle">Look back on a sprint together: collect cards, vote on what matters, and turn action items into tasks.</p>
        </Card>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {initial.map((r) => (
          <Link key={r.id} href={`/w/${org.slug}/retros/${r.id}`} className="group block">
            <Card className="h-full p-5 transition-all group-hover:-translate-y-0.5 group-hover:border-primary/40">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 truncate text-[17px] font-semibold">{r.title}</p>
                <PhaseChip phase={r.status} />
              </div>
              <p className="mt-1 text-[14px] text-subtle">
                {[r.projectName, r.sprintName].filter(Boolean).join(" · ") || "Whole workspace"}
              </p>
              <div className="mt-4 flex items-center gap-3 text-[14px] text-muted">
                <span>{r.cards} card{r.cards === 1 ? "" : "s"}</span>
                {r.anonymous && <span className="inline-flex items-center gap-1"><EyeOff className="h-3.5 w-3.5" /> Anonymous</span>}
                <span className="ml-auto text-subtle">{new Date(r.createdAt).toLocaleDateString()}{r.creatorName ? ` · ${r.creatorName}` : ""}</span>
              </div>
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}

function NewRetroForm({ org, projects, sprints, onCancel }: { org: { id: string; slug: string }; projects: Project[]; sprints: Sprint[]; onCancel: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState("");
  const [sprintId, setSprintId] = useState("");
  const [template, setTemplate] = useState(0);
  const [anonymous, setAnonymous] = useState(true);
  const [votes, setVotes] = useState(5);
  const [pending, start] = useTransition();
  const projectSprints = sprints.filter((s) => s.projectId === projectId);
  return (
    <Card className="mb-6 animate-fade-up p-5">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await createRetroAction(org.id, {
              title, projectId: projectId || null, sprintId: sprintId || null, columns: TEMPLATES[template]!.columns, anonymous, votesPerPerson: votes,
            });
            if (!r.ok) return void toast.error(r.message);
            router.push(`/w/${org.slug}/retros/${r.id}`);
          });
        }}
      >
        <div className="grid gap-3 md:grid-cols-3">
          <div className="md:col-span-1">
            <Label className="mb-1.5">Title</Label>
            <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Sprint 14 retro" maxLength={120} />
          </div>
          <div>
            <Label className="mb-1.5">Project (optional)</Label>
            <Select value={projectId} onChange={(e) => { setProjectId(e.target.value); setSprintId(""); }}>
              <option value="">No project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}
            </Select>
          </div>
          <div>
            <Label className="mb-1.5">Sprint (optional)</Label>
            <Select
              value={sprintId}
              disabled={!projectId || projectSprints.length === 0}
              onChange={(e) => {
                setSprintId(e.target.value);
                const s = sprints.find((x) => x.id === e.target.value);
                if (s && !title.trim()) setTitle(`${s.name} retro`);
              }}
            >
              <option value="">{projectId && projectSprints.length === 0 ? "No sprints" : "No sprint"}</option>
              {projectSprints.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.status})</option>)}
            </Select>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
          <div>
            <Label className="mb-1.5">Format</Label>
            <Select value={template} onChange={(e) => setTemplate(Number(e.target.value))}>
              {TEMPLATES.map((t, i) => <option key={i} value={i}>{t.label}</option>)}
            </Select>
          </div>
          <div>
            <Label className="mb-1.5">Votes each</Label>
            <Input type="number" min={1} max={20} value={votes} onChange={(e) => setVotes(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} className="w-28" />
          </div>
          <label className="inline-flex h-11 cursor-pointer items-center gap-2 text-[15px]">
            <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="h-4 w-4 accent-[var(--color-primary)]" />
            Anonymous cards
          </label>
        </div>
        <div className="flex gap-2">
          <Button disabled={pending || !title.trim()}>Create retro</Button>
          <Button type="button" variant="ghost" onClick={onCancel}><X className="h-4 w-4" /> Cancel</Button>
        </div>
      </form>
    </Card>
  );
}
