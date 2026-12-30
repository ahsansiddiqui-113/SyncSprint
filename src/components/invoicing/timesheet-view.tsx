"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, ChevronLeft, ChevronRight, CircleDollarSign, Clock, Lock, Plus, RotateCcw, Send, Trash2, Undo2, X } from "lucide-react";
import type { getMyWeek, listTimesheetsForApproval } from "@/server/services/invoicing";
import {
  addWeekEntryAction, approvalsAction, decideTimesheetAction, deleteWeekEntryAction, myWeekAction, submitTimesheetAction, updateWeekEntryAction, withdrawTimesheetAction,
} from "@/actions/invoicing.actions";
import { addDays, formatShort, formatWeekday, startOfWeek, todayISO } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { TaskPicker } from "@/components/docs/task-picker";
import { fmtMinutes, parseDuration } from "@/components/invoicing/money";

type Week = Awaited<ReturnType<typeof getMyWeek>>;
type Sheet = Awaited<ReturnType<typeof listTimesheetsForApproval>>[number];

const STATUS: Record<Week["status"], { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "border-zinc-200 bg-zinc-50 text-zinc-600" },
  submitted: { label: "Submitted", cls: "border-sky-200 bg-sky-50 text-sky-700" },
  approved: { label: "Approved", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  rejected: { label: "Changes requested", cls: "border-amber-200 bg-amber-50 text-amber-700" },
};

export function TimesheetView({
  org,
  initialWeek,
  canLog,
  isAdmin,
  initialTab,
  pendingApprovals,
}: {
  org: { id: string; slug: string };
  initialWeek: Week;
  canLog: boolean;
  isAdmin: boolean;
  initialTab: "week" | "approvals";
  pendingApprovals: number;
}) {
  const [tab, setTab] = useState(initialTab);
  const [pendingCount, setPendingCount] = useState(pendingApprovals);
  return (
    <>
      {isAdmin && (
        <div className="mb-6 flex gap-1 border-b border-border">
          {(["week", "approvals"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn("-mb-px border-b-2 px-4 py-2.5 text-[15px] font-medium", tab === t ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground")}
            >
              {t === "week" ? "My week" : "Approvals"}
              {t === "approvals" && pendingCount > 0 && <span className="ml-2 rounded-full bg-primary px-2 py-0.5 text-[12px] font-semibold text-white">{pendingCount}</span>}
            </button>
          ))}
        </div>
      )}
      {tab === "week" ? <MyWeek org={org} initial={initialWeek} canLog={canLog} /> : <Approvals org={org} onCount={setPendingCount} />}
    </>
  );
}

/* --------------------------------- my week --------------------------------- */

function MyWeek({ org, initial, canLog }: { org: { id: string; slug: string }; initial: Week; canLog: boolean }) {
  const [week, setWeek] = useState(initial);
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<{ task: { id: string; ref: string; title: string } | null; day: string; duration: string; note: string; billable: boolean } | null>(null);
  const thisWeek = startOfWeek(todayISO());

  const load = useCallback(
    async (day: string) => {
      const r = await myWeekAction(org.id, day);
      if (!r.ok) return void toast.error(r.message);
      setWeek(r.week);
      const url = new URL(window.location.href);
      url.searchParams.set("week", r.week.weekStart);
      url.searchParams.delete("tab");
      window.history.replaceState(null, "", url.toString());
    },
    [org.id]
  );
  const reload = () => load(week.weekStart);

  const editable = canLog && !week.locked;
  const openAdd = (task: { id: string; ref: string; title: string } | null, day?: string) => {
    if (!editable) return;
    const today = todayISO();
    const fallback = week.days.includes(today) ? today : week.days[0]!;
    setDraft({ task, day: day ?? fallback, duration: "", note: "", billable: true });
  };

  function addEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!draft?.task) return toast.error("Pick a task");
    const minutes = parseDuration(draft.duration);
    if (!minutes) return toast.error("Enter a duration like 1:30, 1.5 or 45m");
    start(async () => {
      const r = await addWeekEntryAction(org.id, { taskId: draft.task!.id, day: draft.day, minutes, note: draft.note || null, billable: draft.billable });
      if (!r.ok) return void toast.error(r.message);
      setDraft(null);
      await reload();
    });
  }

  const act = (fn: () => Promise<{ ok: boolean; message?: string }>, done?: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error((r as { message: string }).message);
      if (done) toast.success(done);
      await reload();
    });

  const status = STATUS[week.status];
  const entriesByDay = week.days.map((d) => ({ day: d, items: week.entries.filter((e) => e.day === d) })).filter((g) => g.items.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center rounded-lg border border-border-strong bg-white">
          <button className="rounded-l-lg p-2 hover:bg-hover" aria-label="Previous week" onClick={() => load(addDays(week.weekStart, -7))}><ChevronLeft className="h-4 w-4" /></button>
          <span className="min-w-48 px-3 text-center text-[15px] font-medium">
            {formatShort(week.weekStart)} – {formatShort(addDays(week.weekStart, 6))}
          </span>
          <button className="rounded-r-lg p-2 hover:bg-hover" aria-label="Next week" onClick={() => load(addDays(week.weekStart, 7))}><ChevronRight className="h-4 w-4" /></button>
        </div>
        {week.weekStart !== thisWeek && <Button size="sm" variant="ghost" onClick={() => load(thisWeek)}>This week</Button>}
        <Badge className={status.cls}>{week.locked && <Lock className="h-3 w-3" />}{status.label}</Badge>
        <div className="ml-auto flex items-center gap-2">
          {editable && <Button size="sm" variant="outline" onClick={() => openAdd(null)}><Plus className="h-4 w-4" /> Add time</Button>}
          {canLog && (week.status === "draft" || week.status === "rejected") && (
            <Button
              size="sm"
              disabled={pending || week.total === 0}
              onClick={() => act(() => submitTimesheetAction(org.id, week.weekStart), "Week submitted for approval")}
            >
              <Send className="h-4 w-4" /> Submit week
            </Button>
          )}
          {canLog && week.status === "submitted" && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => act(() => withdrawTimesheetAction(org.id, week.weekStart), "Submission withdrawn")}>
              <Undo2 className="h-4 w-4" /> Withdraw
            </Button>
          )}
        </div>
      </div>

      {week.status === "rejected" && week.decisionNote && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[15px] text-amber-800"><b>Changes requested:</b> {week.decisionNote}</div>
      )}
      {week.status === "approved" && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-[15px] text-emerald-800">This week is approved and locked{week.decisionNote ? ` — ${week.decisionNote}` : ""}.</div>
      )}

      {draft && (
        <Card className="p-5">
          <form onSubmit={addEntry} className="flex flex-wrap items-end gap-3">
            <div className="min-w-64 flex-1">
              <Label>Task</Label>
              <div className="mt-1.5 flex items-center gap-2">
                {draft.task ? (
                  <span className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-[15px]">
                    <span className="font-mono text-[13px] text-muted">{draft.task.ref}</span>
                    <span className="truncate">{draft.task.title}</span>
                    <button type="button" onClick={() => setDraft({ ...draft, task: null })} aria-label="Change task" className="text-subtle hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                  </span>
                ) : (
                  <TaskPicker organizationId={org.id} label="Pick a task" onPick={(t) => setDraft({ ...draft, task: t })} />
                )}
              </div>
            </div>
            <div>
              <Label htmlFor="ts-day">Day</Label>
              <Select id="ts-day" value={draft.day} onChange={(e) => setDraft({ ...draft, day: e.target.value })} className="mt-1.5 w-40">
                {week.days.map((d) => <option key={d} value={d}>{formatWeekday(d)} {formatShort(d)}</option>)}
              </Select>
            </div>
            <div>
              <Label htmlFor="ts-dur">Duration</Label>
              <Input id="ts-dur" autoFocus value={draft.duration} onChange={(e) => setDraft({ ...draft, duration: e.target.value })} placeholder="1:30" className="mt-1.5 w-28" />
            </div>
            <div className="min-w-48 flex-1">
              <Label htmlFor="ts-note">Note</Label>
              <Input id="ts-note" maxLength={200} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="What did you work on?" className="mt-1.5" />
            </div>
            <label className="flex h-11 items-center gap-2 text-[15px] text-muted">
              <input type="checkbox" checked={draft.billable} onChange={(e) => setDraft({ ...draft, billable: e.target.checked })} className="h-4 w-4 accent-[var(--color-primary)]" />
              Billable
            </label>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
              <Button type="submit" disabled={pending}>Add</Button>
            </div>
          </form>
        </Card>
      )}

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-[15px]">
          <thead className="border-b border-border bg-surface-2/60 text-[13px] text-subtle">
            <tr>
              <th className="px-5 py-3 text-left font-semibold uppercase tracking-wide">Task</th>
              {week.days.map((d) => (
                <th key={d} className={cn("w-20 px-2 py-3 text-center font-semibold", d === todayISO() && "text-primary")}>
                  <div className="uppercase tracking-wide">{formatWeekday(d)}</div>
                  <div className="font-normal">{formatShort(d)}</div>
                </th>
              ))}
              <th className="w-24 px-4 py-3 text-right font-semibold uppercase tracking-wide">Total</th>
            </tr>
          </thead>
          <tbody>
            {week.rows.length === 0 && (
              <tr>
                <td colSpan={9} className="px-5 py-10 text-center text-subtle">
                  <Clock className="mx-auto mb-2 h-7 w-7" />
                  No time logged this week.{editable ? " Use “Add time”, or start a timer on any task." : ""}
                </td>
              </tr>
            )}
            {week.rows.map((r) => (
              <tr key={r.taskId} className="border-b border-border last:border-0">
                <td className="max-w-80 px-5 py-2.5">
                  <div className="truncate"><span className="mr-2 font-mono text-[13px] text-muted">{r.ref}</span>{r.title}</div>
                  <div className="truncate text-[13px] text-subtle">{r.projectName}</div>
                </td>
                {r.days.map((m, i) => (
                  <td key={i} className="px-1 py-1.5 text-center">
                    <button
                      disabled={!editable}
                      onClick={() => openAdd({ id: r.taskId, ref: r.ref, title: r.title }, week.days[i])}
                      className={cn("h-9 w-full rounded-md tabular-nums", m ? "bg-primary-soft font-medium text-primary" : "text-subtle", editable && "hover:ring-2 hover:ring-primary/30")}
                      title={editable ? "Add time here" : undefined}
                    >
                      {fmtMinutes(m)}
                    </button>
                  </td>
                ))}
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{fmtMinutes(r.total)}</td>
              </tr>
            ))}
          </tbody>
          {week.rows.length > 0 && (
            <tfoot className="border-t border-border bg-surface-2/40 font-semibold">
              <tr>
                <td className="px-5 py-3">Total <span className="ml-2 text-[13px] font-normal text-subtle">{fmtMinutes(week.billableMinutes)} billable</span></td>
                {week.dayTotals.map((m, i) => <td key={i} className="px-2 py-3 text-center tabular-nums">{fmtMinutes(m)}</td>)}
                <td className="px-4 py-3 text-right tabular-nums">{fmtMinutes(week.total)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </Card>

      {entriesByDay.length > 0 && (
        <Card className="p-6">
          <h2 className="mb-4 text-[17px] font-semibold">Entries</h2>
          <div className="space-y-5">
            {entriesByDay.map((g) => (
              <div key={g.day}>
                <div className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-subtle">{formatWeekday(g.day)} {formatShort(g.day)}</div>
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {g.items.map((e) => (
                    <EntryRow key={e.id} org={org} entry={e} editable={editable && !e.invoiced && !e.running} pending={pending} act={act} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function EntryRow({
  org, entry: e, editable, pending, act,
}: {
  org: { id: string };
  entry: Week["entries"][number];
  editable: boolean;
  pending: boolean;
  act: (fn: () => Promise<{ ok: boolean; message?: string }>, done?: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [dur, setDur] = useState(fmtMinutes(e.minutes));
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-[15px]">
      <span className="font-mono text-[13px] text-muted">{e.ref}</span>
      <span className="min-w-0 flex-1 truncate">{e.title}{e.note && <span className="text-subtle"> — {e.note}</span>}</span>
      {e.running && <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700">Running</Badge>}
      {e.invoiced && <Badge className="border-violet-200 bg-violet-50 text-violet-700">Invoiced</Badge>}
      <button
        disabled={!editable || pending}
        onClick={() => act(() => updateWeekEntryAction(org.id, e.id, { billable: !e.billable }))}
        className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px]", e.billable ? "text-emerald-700" : "text-subtle", editable && "hover:bg-hover")}
        title={e.billable ? "Billable — click to make non-billable" : "Non-billable — click to make billable"}
      >
        <CircleDollarSign className="h-3.5 w-3.5" />{e.billable ? "Billable" : "Non-billable"}
      </button>
      {editing ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(ev) => {
            ev.preventDefault();
            const m = parseDuration(dur);
            if (!m) return toast.error("Enter a duration like 1:30");
            act(() => updateWeekEntryAction(org.id, e.id, { minutes: m }));
            setEditing(false);
          }}
        >
          <Input autoFocus value={dur} onChange={(ev) => setDur(ev.target.value)} className="h-8 w-20 text-right" aria-label="Duration" />
          <Button size="sm" type="submit" className="h-8 px-2"><Check className="h-4 w-4" /></Button>
        </form>
      ) : (
        <button disabled={!editable} onClick={() => setEditing(true)} className={cn("w-16 rounded-md py-1 text-right font-semibold tabular-nums", editable && "hover:bg-hover")}>
          {fmtMinutes(e.minutes)}
        </button>
      )}
      {editable && (
        <button
          className="rounded-md p-1.5 text-subtle hover:bg-hover hover:text-rose-600"
          aria-label="Delete entry"
          disabled={pending}
          onClick={() => confirm("Delete this time entry?") && act(() => deleteWeekEntryAction(org.id, e.id), "Entry deleted")}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </li>
  );
}

/* -------------------------------- approvals -------------------------------- */

function Approvals({ org, onCount }: { org: { id: string }; onCount: (n: number) => void }) {
  const [status, setStatus] = useState<"submitted" | "approved" | "rejected">("submitted");
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const r = await approvalsAction(org.id, status);
    if (!r.ok) return void toast.error(r.message);
    setSheets(r.sheets);
    if (status === "submitted") onCount(r.sheets.length);
  }, [org.id, status, onCount]);
  useEffect(() => {
    load();
  }, [load]);

  const decide = (s: Sheet, decision: "approve" | "reject" | "reopen") => {
    let note: string | null = null;
    if (decision !== "approve") {
      const answer = prompt(decision === "reject" ? `What should ${s.userName} change?` : `Why reopen this week? (sent to ${s.userName})`);
      if (answer === null) return;
      note = answer;
    }
    start(async () => {
      const r = await decideTimesheetAction(org.id, s.id, decision, note);
      if (!r.ok) return void toast.error(r.message);
      toast.success(decision === "approve" ? "Approved" : decision === "reject" ? "Sent back" : "Reopened");
      await load();
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(["submitted", "approved", "rejected"] as const).map((s) => (
          <button
            key={s}
            onClick={() => setStatus(s)}
            className={cn("rounded-full border px-3.5 py-1.5 text-[14px] font-medium capitalize", status === s ? "border-primary bg-primary-soft text-primary" : "border-border text-muted hover:bg-hover")}
          >
            {s === "submitted" ? "Waiting" : s === "rejected" ? "Sent back" : s}
          </button>
        ))}
      </div>
      {sheets === null ? (
        <Card className="p-10 text-center text-subtle">Loading…</Card>
      ) : sheets.length === 0 ? (
        <Card className="flex flex-col items-center gap-2 p-12 text-center">
          <Check className="h-8 w-8 text-emerald-500" />
          <p className="text-[16px] font-medium">{status === "submitted" ? "Nothing waiting for approval" : "Nothing here"}</p>
        </Card>
      ) : (
        <Card className="divide-y divide-border">
          {sheets.map((s) => (
            <div key={s.id} className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setOpen(open === s.id ? null : s.id)} className="min-w-0 flex-1 text-left">
                  <div className="font-medium">{s.userName}</div>
                  <div className="text-[14px] text-subtle">
                    Week of {formatShort(s.weekStart)} · {fmtMinutes(s.total)} total · {fmtMinutes(s.billableMinutes)} billable
                    {s.note && <> · “{s.note}”</>}
                    {s.decisionNote && <> · Note: {s.decisionNote}</>}
                  </div>
                </button>
                <div className="hidden gap-1 md:flex">
                  {s.dayTotals.map((m, i) => (
                    <span key={i} className={cn("w-12 rounded py-1 text-center text-[12px] tabular-nums", m ? "bg-primary-soft text-primary" : "bg-surface-2 text-subtle")} title={formatWeekday(addDays(s.weekStart, i))}>
                      {fmtMinutes(m)}
                    </span>
                  ))}
                </div>
                {status === "submitted" && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => decide(s, "reject")}><X className="h-4 w-4" /> Send back</Button>
                    <Button size="sm" disabled={pending} onClick={() => decide(s, "approve")}><Check className="h-4 w-4" /> Approve</Button>
                  </div>
                )}
                {status === "approved" && (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => decide(s, "reopen")}><RotateCcw className="h-4 w-4" /> Reopen</Button>
                )}
              </div>
              {open === s.id && (
                <table className="mt-3 w-full text-[14px]">
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={r.taskId} className="border-t border-border">
                        <td className="py-1.5 pr-3"><span className="mr-2 font-mono text-[12px] text-muted">{r.ref}</span>{r.title}</td>
                        {r.days.map((m, i) => <td key={i} className="w-12 text-center tabular-nums text-muted">{fmtMinutes(m)}</td>)}
                        <td className="w-16 text-right font-semibold tabular-nums">{fmtMinutes(r.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
