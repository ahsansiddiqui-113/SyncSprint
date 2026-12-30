"use client";

import Link from "next/link";
import { useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, CheckSquare, EyeOff, Heart, ListPlus, Pencil, Plus, Trash2, X } from "lucide-react";
import type { RetroBoard as Board } from "@/server/services/retros";
import {
  addRetroItemAction, deleteRetroAction, deleteRetroItemAction, editRetroItemAction, getRetroBoardAction, retroItemToTaskAction, setRetroPhaseAction, voteRetroItemAction,
} from "@/actions/retros.actions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, Textarea } from "@/components/ui/input";
import { useVisiblePoll } from "@/components/workspace/signals";
import { PHASE_LABEL, PhaseStepper } from "./phase";

type Item = Board["items"][number];
type Project = { id: string; name: string; key: string };

const COLUMN_TINT = ["border-t-emerald-400", "border-t-amber-400", "border-t-sky-400", "border-t-violet-400", "border-t-rose-400", "border-t-teal-400"];
const NEXT: Record<string, string | null> = { collecting: "voting", voting: "done", done: null };
const PREV: Record<string, string | null> = { collecting: null, voting: "collecting", done: "voting" };

export function RetroBoard({ org, initial, projects }: { org: { id: string; slug: string }; initial: Board; projects: Project[] }) {
  const router = useRouter();
  const [board, setBoard] = useState(initial);
  const [pending, start] = useTransition();

  const reload = useCallback(() => {
    getRetroBoardAction(org.id, initial.id).then((r) => r.ok && setBoard(r.board));
  }, [org.id, initial.id]);
  // Everyone sees each other's cards and votes within a few seconds.
  useVisiblePoll(reload, 4_000);

  const phase = board.status;
  const actionColumn = board.columns[board.columns.length - 1];
  const sorted = (items: Item[]) => (phase === "collecting" ? items : [...items].sort((a, b) => b.votes - a.votes || a.createdAt.localeCompare(b.createdAt)));

  const move = (to: string) =>
    start(async () => {
      const r = await setRetroPhaseAction(org.id, board.id, to as Board["status"]);
      if (!r.ok) return void toast.error(r.message);
      toast.success(`Now ${PHASE_LABEL[to]?.toLowerCase()}`);
      reload();
    });

  return (
    <>
      <Card className="mb-6 flex flex-wrap items-center gap-4 px-5 py-4">
        <PhaseStepper phase={phase} />
        <div className="flex flex-wrap items-center gap-3 text-[14.5px] text-muted">
          {board.anonymous && <span className="inline-flex items-center gap-1"><EyeOff className="h-4 w-4" /> Anonymous</span>}
          {board.project && <span>{board.project.name}</span>}
        </div>
        {phase === "voting" && board.canContribute && (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[14px] font-semibold",
              board.votesLeft ? "bg-primary-soft text-primary" : "bg-surface-2 text-muted"
            )}
            aria-live="polite"
          >
            <Heart className="h-4 w-4" /> {board.votesLeft} of {board.votesPerPerson} votes left
          </span>
        )}
        {board.canManage && (
          <div className="ml-auto flex items-center gap-2">
            {PREV[phase] && (
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => move(PREV[phase]!)}>
                <ArrowLeft className="h-4 w-4" /> Back to {PHASE_LABEL[PREV[phase]!]?.toLowerCase()}
              </Button>
            )}
            {NEXT[phase] && (
              <Button size="sm" disabled={pending} onClick={() => move(NEXT[phase]!)}>
                {phase === "collecting" ? "Start voting" : "Finish retro"} <ArrowRight className="h-4 w-4" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="text-rose-600 hover:bg-rose-50"
              disabled={pending}
              aria-label="Delete retro"
              onClick={() => {
                if (!confirm(`Delete "${board.title}" and all its cards?`)) return;
                start(async () => {
                  const r = await deleteRetroAction(org.id, board.id);
                  if (!r.ok) return void toast.error(r.message);
                  router.push(`/w/${org.slug}/retros`);
                });
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
      </Card>

      <p className="mb-4 text-[14.5px] text-muted">
        {phase === "collecting" && "Add your thoughts to each column. Cards appear for everyone as they're written."}
        {phase === "voting" && "Vote for the cards that matter most. Cards are sorted by votes."}
        {phase === "done" && "This retro is wrapped up. Turn action items into tasks so they get done."}
      </p>

      <div className="flex gap-4 overflow-x-auto pb-4">
        {board.columns.map((col, ci) => {
          const items = sorted(board.items.filter((i) => i.column === col));
          return (
            <div key={col} className="flex w-80 shrink-0 flex-col">
              <div className={cn("rounded-xl border border-border border-t-4 bg-surface-2/70 p-3", COLUMN_TINT[ci % COLUMN_TINT.length])}>
                <div className="mb-3 flex items-center justify-between px-1">
                  <h3 className="text-[15.5px] font-semibold">{col}</h3>
                  <span className="text-[13.5px] font-medium text-subtle">{items.length}</span>
                </div>
                <div className="space-y-2.5">
                  {items.map((i) => (
                    <RetroCard
                      key={i.id}
                      org={org}
                      item={i}
                      board={board}
                      isAction={col === actionColumn}
                      projects={projects}
                      onChanged={reload}
                      setBoard={setBoard}
                    />
                  ))}
                  {phase === "collecting" && board.canContribute && <AddCard org={org} retroId={board.id} column={col} onAdded={reload} />}
                  {items.length === 0 && phase !== "collecting" && <p className="px-1 py-2 text-[14px] text-subtle">No cards.</p>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function AddCard({ org, retroId, column, onAdded }: { org: { id: string }; retroId: string; column: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await addRetroItemAction(org.id, retroId, { column, body });
      if (!r.ok) return void toast.error(r.message);
      setBody("");
      onAdded();
    });
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-2 text-[14.5px] font-medium text-muted transition hover:bg-white hover:text-foreground">
        <Plus className="h-4 w-4" /> Add a card
      </button>
    );
  }
  return (
    <div className="rounded-lg border border-primary/40 bg-white p-2 shadow-card">
      <Textarea
        autoFocus
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (body.trim()) submit();
          }
          if (e.key === "Escape") setOpen(false);
        }}
        maxLength={500}
        placeholder="Type and press Enter"
        className="min-h-20 border-0 px-1.5 focus-visible:ring-0"
        aria-label={`New card in ${column}`}
      />
      <div className="mt-1 flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
        <Button size="sm" disabled={pending || !body.trim()} onClick={submit}>Add</Button>
      </div>
    </div>
  );
}

function RetroCard({
  org, item, board, isAction, projects, onChanged, setBoard,
}: {
  org: { id: string; slug: string };
  item: Item;
  board: Board;
  isAction: boolean;
  projects: Project[];
  onChanged: () => void;
  setBoard: React.Dispatch<React.SetStateAction<Board>>;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(item.body);
  const [making, setMaking] = useState(false);
  const [projectId, setProjectId] = useState(board.projectId ?? projects[0]?.id ?? "");
  const [pending, start] = useTransition();
  const phase = board.status;
  const canEditCard = phase === "collecting" && item.mine;
  const canDelete = phase === "collecting" && (item.mine || board.canManage);

  const vote = () => {
    const on = !item.votedByMe;
    if (on && board.votesLeft <= 0) return void toast.error(`You've used all ${board.votesPerPerson} votes`);
    // Optimistic: flip it now, the poll confirms.
    setBoard((b) => ({
      ...b,
      votesLeft: b.votesLeft + (on ? -1 : 1),
      items: b.items.map((x) => (x.id === item.id ? { ...x, votedByMe: on, votes: x.votes + (on ? 1 : -1) } : x)),
    }));
    start(async () => {
      const r = await voteRetroItemAction(org.id, item.id, on);
      if (!r.ok) toast.error(r.message);
      onChanged();
    });
  };

  return (
    <div className={cn("group rounded-lg border bg-white p-3 shadow-card", item.mine ? "border-primary/25" : "border-border")}>
      {editing ? (
        <div>
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} className="min-h-20" autoFocus aria-label="Edit card" />
          <div className="mt-1.5 flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => (setEditing(false), setBody(item.body))}>Cancel</Button>
            <Button
              size="sm"
              disabled={pending || !body.trim()}
              onClick={() =>
                start(async () => {
                  const r = await editRetroItemAction(org.id, item.id, { body });
                  if (!r.ok) return void toast.error(r.message);
                  setEditing(false);
                  onChanged();
                })
              }
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{item.body}</p>
      )}

      <div className="mt-2.5 flex items-center gap-1.5">
        <span className="min-w-0 truncate text-[13px] text-subtle">{item.mine ? "You" : item.authorName ?? (board.anonymous ? "Anonymous" : "")}</span>
        <div className="ml-auto flex items-center gap-0.5">
          {canEditCard && !editing && (
            <button className="rounded p-1 text-subtle opacity-0 transition hover:bg-hover hover:text-foreground group-hover:opacity-100 focus:opacity-100" onClick={() => setEditing(true)} aria-label="Edit card">
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {canDelete && !editing && (
            <button
              className="rounded p-1 text-subtle opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
              aria-label="Delete card"
              onClick={() =>
                start(async () => {
                  const r = await deleteRetroItemAction(org.id, item.id);
                  if (!r.ok) return void toast.error(r.message);
                  onChanged();
                })
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {phase === "voting" && board.canContribute ? (
            <button
              onClick={vote}
              disabled={pending}
              aria-pressed={item.votedByMe}
              aria-label={item.votedByMe ? "Remove vote" : "Vote"}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[13px] font-semibold transition",
                item.votedByMe ? "border-rose-200 bg-rose-50 text-rose-600" : "border-border text-muted hover:border-rose-200 hover:text-rose-600"
              )}
            >
              <Heart className={cn("h-3.5 w-3.5", item.votedByMe && "fill-current")} /> {item.votes}
            </button>
          ) : (
            phase !== "collecting" && item.votes > 0 && (
              <span className="inline-flex items-center gap-1 px-1.5 text-[13px] font-semibold text-rose-600">
                <Heart className="h-3.5 w-3.5 fill-current" /> {item.votes}
              </span>
            )
          )}
        </div>
      </div>

      {isAction && (item.taskRef || (board.canContribute && phase !== "collecting")) && (
        <div className="mt-2.5 border-t border-border pt-2.5">
          {item.taskRef ? (
            <Link href={`/w/${org.slug}/projects/${item.taskRef.split("-")[0]}?task=${item.taskId}`} className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-emerald-700 hover:underline">
              <CheckSquare className="h-4 w-4" /> Task {item.taskRef}
            </Link>
          ) : making ? (
            <div className="flex items-center gap-1.5">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-9 flex-1 text-[14px]" aria-label="Project">
                {projects.map((p) => <option key={p.id} value={p.id}>{p.key} · {p.name}</option>)}
              </Select>
              <Button
                size="sm"
                disabled={pending || !projectId}
                onClick={() =>
                  start(async () => {
                    const r = await retroItemToTaskAction(org.id, item.id, projectId);
                    if (!r.ok) return void toast.error(r.message);
                    toast.success(`Created ${r.ref}`);
                    setMaking(false);
                    onChanged();
                  })
                }
              >
                Create
              </Button>
              <button className="rounded p-1 text-subtle hover:bg-hover" onClick={() => setMaking(false)} aria-label="Cancel"><X className="h-4 w-4" /></button>
            </div>
          ) : projects.length > 0 ? (
            <button onClick={() => setMaking(true)} className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-primary hover:underline">
              <ListPlus className="h-4 w-4" /> Make task
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
