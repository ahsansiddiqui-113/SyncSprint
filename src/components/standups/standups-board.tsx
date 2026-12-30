"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarDays, CheckCircle2, Coffee, Pause, Pencil, Play, Plus, Settings2, Trash2, Users, X } from "lucide-react";
import type { OrgRole } from "@/db/schema";
import type { listStandups, standupHistory, standupSummary, todayFor } from "@/server/services/standups";
import {
  createStandupAction, deleteStandupAction, listStandupsAction, standupSummaryAction, submitStandupEntryAction, todayStandupsAction, updateStandupAction,
} from "@/actions/standups.actions";
import { isAdminRole } from "@/lib/rbac-shared";
import { cn } from "@/lib/utils";
import { formatShort, formatWeekday, todayISO } from "@/lib/dates";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { useVisiblePoll } from "@/components/workspace/signals";

type Standup = Awaited<ReturnType<typeof listStandups>>[number];
type Today = Awaited<ReturnType<typeof todayFor>>;
type Summary = Awaited<ReturnType<typeof standupSummary>>;
type History = Awaited<ReturnType<typeof standupHistory>>;
type Team = { id: string; name: string; leadId: string | null };

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MOODS = [
  { v: 1, e: "😣", l: "Rough" },
  { v: 2, e: "😕", l: "Meh" },
  { v: 3, e: "😐", l: "Okay" },
  { v: 4, e: "🙂", l: "Good" },
  { v: 5, e: "🤩", l: "Great" },
];
const moodEmoji = (m: number | null) => (m ? MOODS[Math.min(4, Math.max(0, Math.round(m) - 1))]!.e : "—");

export function StandupsBoard({
  org,
  role,
  userId,
  teams,
  initialStandups,
  initialToday,
}: {
  org: { id: string };
  role: OrgRole;
  userId: string;
  teams: Team[];
  initialStandups: Standup[];
  initialToday: Today;
}) {
  const [standups, setStandups] = useState(initialStandups);
  const [today, setToday] = useState(initialToday);
  const [selected, setSelected] = useState(initialStandups.find((s) => s.isMember)?.id ?? initialStandups[0]?.id ?? "");
  const [date, setDate] = useState(initialToday.date);
  const [manage, setManage] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const isAdmin = isAdminRole(role);
  const ledTeams = teams.filter((t) => isAdmin || t.leadId === userId);
  const canCreate = isAdmin || ledTeams.length > 0;

  const reload = useCallback(() => {
    const local = todayISO();
    todayStandupsAction(org.id, local).then((r) => r.ok && setToday(r.today));
    listStandupsAction(org.id).then((r) => r.ok && setStandups(r.standups));
    setRefresh((n) => n + 1);
  }, [org.id]);

  // The server guessed "today" in UTC; switch to the viewer's own date.
  useEffect(() => {
    const local = todayISO();
    if (local !== initialToday.date) {
      setDate(local);
      todayStandupsAction(org.id, local).then((r) => r.ok && setToday(r.today));
    }
  }, [org.id, initialToday.date]);
  useVisiblePoll(reload, 60_000);

  return (
    <div className="space-y-8">
      <section>
        <div className="mb-3 flex items-center gap-2">
          <Coffee className="h-5 w-5 text-primary" />
          <h2 className="text-[18px] font-semibold">Today&apos;s check-in</h2>
          <span className="text-[15px] text-subtle">{formatWeekday(today.date)}, {formatShort(today.date)}</span>
          {canCreate && (
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => setManage(!manage)}>
              <Settings2 className="h-4 w-4" /> {manage ? "Done managing" : "Manage stand-ups"}
            </Button>
          )}
        </div>
        {today.standups.length === 0 ? (
          <Card className="flex flex-col items-center gap-2 p-10 text-center">
            <CheckCircle2 className="h-9 w-9 text-subtle" />
            <p className="text-[16px] font-medium">Nothing to check in today</p>
            <p className="max-w-md text-[15px] text-subtle">
              {standups.length === 0
                ? canCreate ? "Create a stand-up for your team: pick the questions and the days it runs." : "Admins and team leads can set up async stand-ups."
                : "None of your stand-ups run today. Enjoy the quiet."}
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {today.standups.map((s) => (
              <CheckInForm key={`${s.id}:${today.date}:${s.entry?.answeredAt ?? ""}`} org={org} standup={s} date={today.date} onSaved={reload} />
            ))}
          </div>
        )}
      </section>

      {manage && canCreate && <ManagePanel org={org} standups={standups} teams={ledTeams} allTeams={teams} isAdmin={isAdmin} onChanged={reload} />}

      {standups.length > 0 && (
        <section>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Users className="h-5 w-5 text-primary" />
            <h2 className="text-[18px] font-semibold">Team summary</h2>
            <Select value={selected} onChange={(e) => setSelected(e.target.value)} className="h-10 w-64" aria-label="Stand-up">
              {standups.map((s) => <option key={s.id} value={s.id}>{s.name}{s.teamName ? ` · ${s.teamName}` : ""}{s.active ? "" : " (paused)"}</option>)}
            </Select>
            <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="h-10 w-44" aria-label="Date" />
          </div>
          {selected && <SummaryView org={org} standupId={selected} date={date} refresh={refresh} onPickDate={setDate} />}
        </section>
      )}
    </div>
  );
}

function CheckInForm({ org, standup, date, onSaved }: { org: { id: string }; standup: Today["standups"][number]; date: string; onSaved: () => void }) {
  const [answers, setAnswers] = useState<string[]>(standup.questions.map((_, i) => standup.entry?.answers[i] ?? ""));
  const [blocked, setBlocked] = useState(standup.entry?.blocked ?? false);
  const [mood, setMood] = useState<number | null>(standup.entry?.mood ?? null);
  const [pending, start] = useTransition();
  const done = !!standup.entry;
  return (
    <Card className={cn("p-5", done && "border-emerald-200")}>
      <div className="mb-4 flex items-center gap-2">
        <h3 className="text-[16.5px] font-semibold">{standup.name}</h3>
        {done && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[12.5px] font-semibold text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> Answered</span>}
      </div>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await submitStandupEntryAction(org.id, standup.id, { date, answers, blocked, mood });
            if (!r.ok) return void toast.error(r.message);
            toast.success(done ? "Check-in updated" : "Checked in — thanks!");
            onSaved();
          });
        }}
      >
        {standup.questions.map((q, i) => (
          <div key={i}>
            <Label htmlFor={`${standup.id}-q${i}`} className="mb-1.5 text-foreground">{q}</Label>
            <Textarea
              id={`${standup.id}-q${i}`}
              value={answers[i] ?? ""}
              onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
              className="min-h-20"
              maxLength={2000}
            />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => setBlocked(!blocked)}
            className={cn(
              "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-[14.5px] font-medium transition",
              blocked ? "border-rose-300 bg-rose-50 text-rose-700" : "border-border-strong text-muted hover:bg-hover"
            )}
            aria-pressed={blocked}
          >
            <AlertTriangle className="h-4 w-4" /> {blocked ? "I'm blocked" : "Not blocked"}
          </button>
          <div className="flex items-center gap-1" role="radiogroup" aria-label="Mood">
            <span className="mr-1 text-[14px] text-muted">Mood</span>
            {MOODS.map((m) => (
              <button
                key={m.v}
                type="button"
                role="radio"
                aria-checked={mood === m.v}
                title={m.l}
                onClick={() => setMood(mood === m.v ? null : m.v)}
                className={cn("flex h-9 w-9 items-center justify-center rounded-lg text-[19px] transition", mood === m.v ? "bg-primary-soft ring-2 ring-primary/40" : "opacity-60 hover:bg-hover hover:opacity-100")}
              >
                {m.e}
              </button>
            ))}
          </div>
          <Button className="ml-auto" disabled={pending || !answers.some((a) => a.trim())}>{done ? "Update" : "Check in"}</Button>
        </div>
      </form>
    </Card>
  );
}

function SummaryView({ org, standupId, date, refresh, onPickDate }: { org: { id: string }; standupId: string; date: string; refresh: number; onPickDate: (d: string) => void }) {
  const [data, setData] = useState<{ summary: Summary; history: History } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    standupSummaryAction(org.id, standupId, date, todayISO()).then((r) => {
      if (!live) return;
      if (r.ok) {
        setData({ summary: r.summary, history: r.history });
        setError(null);
      } else setError(r.message);
    });
    return () => {
      live = false;
    };
  }, [org.id, standupId, date, refresh]);

  if (error) return <Card className="p-6 text-[15px] text-rose-600">{error}</Card>;
  if (!data) return <Card className="h-40 animate-pulse bg-surface-2" />;
  const { summary: s, history } = data;
  const historyAsc = [...history].reverse();

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_22rem]">
      <div className="space-y-4">
        {!s.runs && <p className="text-[14.5px] text-subtle">This stand-up doesn&apos;t run on {formatWeekday(date)}s.</p>}
        {s.entries.length === 0 && (
          <Card className="p-8 text-center text-[15px] text-subtle">No answers for {formatShort(date)} yet.</Card>
        )}
        {s.entries.map((e) => (
          <Card key={e.userId} className={cn("p-5", e.blocked && "border-rose-200 bg-rose-50/40")}>
            <div className="mb-3 flex items-center gap-3">
              <Avatar id={e.userId} name={e.name} src={e.avatarUrl} size={32} />
              <b className="text-[15.5px]">{e.name}</b>
              {e.blocked && <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[12.5px] font-semibold text-rose-700"><AlertTriangle className="h-3.5 w-3.5" /> Blocked</span>}
              <span className="ml-auto text-[20px]" title={e.mood ? `Mood ${e.mood}/5` : "No mood"}>{moodEmoji(e.mood)}</span>
            </div>
            <dl className="space-y-2.5">
              {s.standup.questions.map((q, i) =>
                e.answers[i]?.trim() ? (
                  <div key={i}>
                    <dt className="text-[13px] font-semibold uppercase tracking-wide text-subtle">{q}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap text-[15px] leading-relaxed">{e.answers[i]}</dd>
                  </div>
                ) : null
              )}
            </dl>
          </Card>
        ))}
      </div>

      <div className="space-y-4">
        <Card className="grid grid-cols-3 divide-x divide-border p-0">
          <Stat label="Answered" value={`${s.entries.length}/${s.memberCount}`} />
          <Stat label="Blocked" value={String(s.blockers.length)} tone={s.blockers.length ? "bad" : undefined} />
          <Stat label="Mood" value={s.moodAverage ? `${moodEmoji(s.moodAverage)} ${s.moodAverage}` : "—"} />
        </Card>
        <Card className="p-5">
          <h3 className="mb-2 text-[14px] font-semibold uppercase tracking-wide text-subtle">Missing ({s.missing.length})</h3>
          {s.missing.length === 0 ? (
            <p className="text-[14.5px] text-emerald-700">Everyone has checked in.</p>
          ) : (
            <ul className="space-y-2">
              {s.missing.map((m) => (
                <li key={m.id} className="flex items-center gap-2 text-[14.5px]">
                  <Avatar id={m.id} name={m.name} src={m.avatarUrl} size={24} /> {m.name}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {historyAsc.length > 0 && (
          <Card className="p-5">
            <h3 className="mb-3 flex items-center gap-1.5 text-[14px] font-semibold uppercase tracking-wide text-subtle"><CalendarDays className="h-4 w-4" /> Last two weeks</h3>
            <div className="flex h-24 items-end gap-1.5">
              {historyAsc.map((h) => {
                const pct = h.members ? h.answered / h.members : 0;
                return (
                  <button
                    key={h.date}
                    onClick={() => onPickDate(h.date)}
                    title={`${formatShort(h.date)}: ${h.answered}/${h.members} answered${h.blocked ? `, ${h.blocked} blocked` : ""}`}
                    className={cn("group flex h-full flex-1 flex-col justify-end rounded-sm", h.date === date && "ring-2 ring-primary/40 ring-offset-1")}
                  >
                    <span
                      className={cn("w-full rounded-sm transition-all", h.blocked ? "bg-rose-400" : "bg-primary/70 group-hover:bg-primary")}
                      style={{ height: `${Math.max(6, pct * 100)}%` }}
                    />
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 flex justify-between text-[12px] text-subtle">
              <span>{formatShort(historyAsc[0]!.date)}</span>
              <span>{formatShort(historyAsc[historyAsc.length - 1]!.date)}</span>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "bad" }) {
  return (
    <div className="px-4 py-3 text-center">
      <div className={cn("text-[20px] font-bold tabular-nums", tone === "bad" && "text-rose-600")}>{value}</div>
      <div className="text-[12.5px] uppercase tracking-wide text-subtle">{label}</div>
    </div>
  );
}

function ManagePanel({
  org, standups, teams, allTeams, isAdmin, onChanged,
}: { org: { id: string }; standups: Standup[]; teams: Team[]; allTeams: Team[]; isAdmin: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<Standup | "new" | null>(null);
  const [pending, start] = useTransition();
  const manageable = standups.filter((s) => s.canManage);
  const teamName = useMemo(() => new Map(allTeams.map((t) => [t.id, t.name])), [allTeams]);
  return (
    <section>
      <Card className="p-5">
        <div className="mb-4 flex items-center gap-2">
          <h2 className="text-[17px] font-semibold">Manage stand-ups</h2>
          {!editing && <Button size="sm" className="ml-auto" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> New stand-up</Button>}
        </div>
        {editing && (
          <StandupForm
            org={org}
            initial={editing === "new" ? null : editing}
            teams={teams}
            isAdmin={isAdmin}
            onDone={(changed) => {
              setEditing(null);
              if (changed) onChanged();
            }}
          />
        )}
        {manageable.length === 0 && !editing && <p className="text-[15px] text-subtle">No stand-ups you can manage yet.</p>}
        <ul className="divide-y divide-border">
          {manageable.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className={cn("text-[15.5px] font-medium", !s.active && "text-muted")}>{s.name} {!s.active && <span className="text-[13px] text-subtle">(paused)</span>}</p>
                <p className="text-[13.5px] text-subtle">
                  {s.teamId ? teamName.get(s.teamId) ?? s.teamName : "Everyone"} · {s.memberCount} people · {s.days.map((d) => DAYS[d - 1]).join(", ")} · {s.questions.length} questions
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setEditing(s)}><Pencil className="h-4 w-4" /> Edit</Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => start(async () => {
                  const r = await updateStandupAction(org.id, s.id, { active: !s.active });
                  if (!r.ok) return void toast.error(r.message);
                  onChanged();
                })}
              >
                {s.active ? <><Pause className="h-4 w-4" /> Pause</> : <><Play className="h-4 w-4" /> Resume</>}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-rose-600 hover:bg-rose-50"
                disabled={pending}
                onClick={() => {
                  if (!confirm(`Delete ${s.name} and all its answers?`)) return;
                  start(async () => {
                    const r = await deleteStandupAction(org.id, s.id);
                    if (!r.ok) return void toast.error(r.message);
                    toast.success("Stand-up deleted");
                    onChanged();
                  });
                }}
                aria-label={`Delete ${s.name}`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

const DEFAULT_QUESTIONS = ["What did you do yesterday?", "What will you do today?", "Anything in your way?"];

function StandupForm({ org, initial, teams, isAdmin, onDone }: { org: { id: string }; initial: Standup | null; teams: Team[]; isAdmin: boolean; onDone: (changed: boolean) => void }) {
  const [name, setName] = useState(initial?.name ?? "Daily stand-up");
  const [teamId, setTeamId] = useState(initial?.teamId ?? (isAdmin ? "" : teams[0]?.id ?? ""));
  const [questions, setQuestions] = useState<string[]>(initial?.questions ?? DEFAULT_QUESTIONS);
  const [days, setDays] = useState<number[]>(initial?.days ?? [1, 2, 3, 4, 5]);
  const [pending, start] = useTransition();
  const valid = name.trim() && questions.some((q) => q.trim()) && days.length > 0 && (isAdmin || teamId);
  return (
    <form
      className="mb-5 space-y-4 rounded-lg border border-border bg-surface-2/50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const input = { name, teamId: teamId || null, questions: questions.map((q) => q.trim()).filter(Boolean), days };
        start(async () => {
          const r = initial ? await updateStandupAction(org.id, initial.id, input) : await createStandupAction(org.id, input);
          if (!r.ok) return void toast.error(r.message);
          toast.success(initial ? "Stand-up saved" : "Stand-up created");
          onDone(true);
        });
      }}
    >
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label className="mb-1.5">Name</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>
        <div>
          <Label className="mb-1.5">Who takes part</Label>
          <Select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            {isAdmin && <option value="">Everyone in the workspace</option>}
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </div>
      </div>
      <div>
        <Label className="mb-1.5">Questions</Label>
        <div className="space-y-2">
          {questions.map((q, i) => (
            <div key={i} className="flex gap-2">
              <Input value={q} onChange={(e) => setQuestions((qs) => qs.map((x, j) => (j === i ? e.target.value : x)))} maxLength={200} className="h-10" aria-label={`Question ${i + 1}`} />
              <Button type="button" variant="ghost" size="icon" disabled={questions.length <= 1} onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))} aria-label="Remove question"><X className="h-4 w-4" /></Button>
            </div>
          ))}
          {questions.length < 8 && (
            <Button type="button" variant="subtle" size="sm" onClick={() => setQuestions((qs) => [...qs, ""])}><Plus className="h-4 w-4" /> Add question</Button>
          )}
        </div>
      </div>
      <div>
        <Label className="mb-1.5">Runs on</Label>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((d, i) => {
            const v = i + 1;
            const on = days.includes(v);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => setDays((ds) => (on ? ds.filter((x) => x !== v) : [...ds, v].sort()))}
                className={cn("h-9 w-12 rounded-lg border text-[14px] font-medium transition", on ? "border-primary bg-primary text-white" : "border-border-strong bg-white text-muted hover:bg-hover")}
              >
                {d}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex gap-2">
        <Button disabled={pending || !valid}>{initial ? "Save" : "Create stand-up"}</Button>
        <Button type="button" variant="ghost" onClick={() => onDone(false)}>Cancel</Button>
      </div>
    </form>
  );
}
