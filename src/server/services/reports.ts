import { and, asc, eq, gte, inArray, isNotNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { auditLogs, boardColumns, orgMembers, organizations, projects, reportSubscriptions, tasks, timeEntries, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { appBaseUrl } from "@/lib/base-url";
import { sendEmail } from "./outbound";

/**
 * Reports center: ready-made workspace reports over a date range (default: the last 30 days),
 * optionally for one project. Every report returns the same shape (columns + rows + a chart
 * series + a one-line summary) so the page, the CSV export and the email digest share it.
 *
 * "Done" = the task sits in its project's last board column. When it got there comes from the
 * audit trail (the last TASK_MOVED into that column), like the flow analytics; tasks created
 * straight into Done count from their creation, and anything without a trail falls back to
 * the task's last update.
 */

const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const r1 = (n: number) => Math.round(n * 10) / 10;

export const REPORT_KEYS = ["throughput", "cycleTime", "overdue", "workload", "timeLogged", "projectHealth"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export const REPORTS: Record<ReportKey, { title: string; description: string }> = {
  throughput: { title: "Throughput", description: "Tasks finished per week." },
  cycleTime: { title: "Cycle time", description: "Days from created to done: median and 85th percentile, per project." },
  overdue: { title: "Overdue work", description: "Open tasks past their due date, by assignee and project." },
  workload: { title: "Workload", description: "Open tasks and estimated hours per person." },
  timeLogged: { title: "Time logged", description: "Hours per person and per project, billable vs non-billable." },
  projectHealth: { title: "Project health", description: "Open, done and overdue work and % done for every project." },
};

export type ReportCell = string | number | null;
export type ReportResult = {
  key: ReportKey;
  title: string;
  range: { from: string; to: string };
  projectId: string | null;
  columns: { key: string; label: string }[];
  rows: Record<string, ReportCell>[];
  /** Bars / line points for the chart: label + value (+ optional second series). */
  chart: { label: string; value: number; secondary?: number }[];
  chartLabel: { value: string; secondary?: string };
  summary: string;
};

const rangeSchema = z.object({
  report: z.enum(REPORT_KEYS),
  from: z.string().regex(DATE).nullish(),
  to: z.string().regex(DATE).nullish(),
  projectId: z.string().uuid().nullish(),
});
export type ReportQuery = z.input<typeof rangeSchema>;

/** Resolve the range: default last 30 days ending today; from <= to; at most 366 days. */
export function resolveRange(from: string | null | undefined, to: string | null | undefined, now = new Date()) {
  const end = to ?? dayOf(now);
  const start = from ?? dayOf(new Date(Date.parse(`${end}T00:00:00Z`) - 29 * DAY));
  if (Number.isNaN(Date.parse(`${start}T00:00:00Z`)) || Number.isNaN(Date.parse(`${end}T00:00:00Z`))) throw new AppError("VALIDATION", "Invalid date");
  if (start > end) throw new AppError("VALIDATION", "The start date must be before the end date");
  if (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`) > 366 * DAY) throw new AppError("VALIDATION", "Pick a range of a year or less");
  return { from: start, to: end, startAt: new Date(`${start}T00:00:00Z`), endAt: new Date(Date.parse(`${end}T00:00:00Z`) + DAY) };
}

export function percentile(values: number[], p: number) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))]!;
}

function weekStart(d: Date) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return dayOf(x);
}

/* ---------------------------------- CSV ---------------------------------- */

/** Spreadsheet-safe cell: formula characters get a leading quote; quotes, commas and newlines are quoted. */
export function csvCell(value: ReportCell | undefined | boolean): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows (objects) to CSV. Columns default to the keys of the first row. */
export function toCsv(rows: Record<string, ReportCell | boolean | undefined>[], columns?: { key: string; label: string }[]) {
  const cols = columns ?? Object.keys(rows[0] ?? {}).map((k) => ({ key: k, label: k }));
  const lines = [cols.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c.key])).join(","))];
  return lines.join("\r\n") + "\r\n";
}

/* --------------------------------- loading --------------------------------- */

type TaskRow = {
  id: string; ref: string; title: string; projectId: string; projectName: string; columnId: string; done: boolean;
  assigneeId: string | null; assigneeName: string | null; dueDate: string | null; estimateHours: number | null;
  createdAt: Date; doneAt: Date | null;
};

async function assertProject(conn: DB, organizationId: string, projectId: string | null | undefined) {
  if (!projectId) return;
  const [p] = await conn.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).limit(1);
  if (!p) throw new AppError("NOT_FOUND", "Project not found");
}

async function loadTasks(conn: DB, organizationId: string, projectId: string | null): Promise<TaskRow[]> {
  const cols = await conn
    .select({ id: boardColumns.id, projectId: boardColumns.projectId, position: boardColumns.position })
    .from(boardColumns)
    .where(eq(boardColumns.organizationId, organizationId))
    .orderBy(asc(boardColumns.position));
  const last = new Map<string, string>();
  for (const c of cols) last.set(c.projectId, c.id); // ordered by position: the last wins
  const rows = await conn
    .select({
      id: tasks.id, number: tasks.taskNumber, title: tasks.title, projectId: tasks.projectId, key: projects.key, projectName: projects.name,
      columnId: tasks.columnId, assigneeId: tasks.assigneeId, assigneeName: users.name, dueDate: tasks.dueDate,
      estimateHours: tasks.estimateHours, createdAt: tasks.createdAt, updatedAt: tasks.updatedAt,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(eq(tasks.organizationId, organizationId), projectId ? eq(tasks.projectId, projectId) : undefined))
    .limit(50_000);

  const doneIds = rows.filter((r) => last.get(r.projectId) === r.columnId).map((r) => r.id);
  const moves = new Map<string, Date>();
  const colOf = new Map(rows.map((r) => [r.id, r.columnId]));
  for (let i = 0; i < doneIds.length; i += 1000) {
    const chunk = doneIds.slice(i, i + 1000);
    const logs = await conn
      .select({ entityId: auditLogs.entityId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
      .from(auditLogs)
      .where(and(eq(auditLogs.organizationId, organizationId), eq(auditLogs.action, "TASK_MOVED"), inArray(auditLogs.entityId, chunk)))
      .orderBy(asc(auditLogs.createdAt));
    for (const l of logs) {
      const target = (l.metadata as { targetColumnId?: string } | null)?.targetColumnId;
      if (target && target === colOf.get(l.entityId)) moves.set(l.entityId, l.createdAt);
    }
  }
  return rows.map((r) => {
    const done = last.get(r.projectId) === r.columnId;
    return {
      id: r.id, ref: `${r.key}-${r.number}`, title: r.title, projectId: r.projectId, projectName: r.projectName, columnId: r.columnId, done,
      assigneeId: r.assigneeId, assigneeName: r.assigneeName, dueDate: r.dueDate, estimateHours: r.estimateHours, createdAt: r.createdAt,
      doneAt: done ? (moves.get(r.id) ?? (r.updatedAt < r.createdAt ? r.createdAt : r.updatedAt)) : null,
    };
  });
}

const inRange = (d: Date | null, range: { startAt: Date; endAt: Date }) => !!d && d >= range.startAt && d < range.endAt;

/* --------------------------------- reports --------------------------------- */

async function compute(conn: DB, organizationId: string, q: z.output<typeof rangeSchema>, now: Date): Promise<ReportResult> {
  const range = resolveRange(q.from, q.to, now);
  const projectId = q.projectId ?? null;
  const base = { key: q.report, title: REPORTS[q.report].title, range: { from: range.from, to: range.to }, projectId };
  const today = dayOf(now);

  if (q.report === "timeLogged") {
    const entries = await conn
      .select({ userId: timeEntries.userId, userName: users.name, projectId: tasks.projectId, projectName: projects.name, minutes: timeEntries.minutes, billable: timeEntries.billable })
      .from(timeEntries)
      .innerJoin(tasks, eq(tasks.id, timeEntries.taskId))
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .where(and(
        eq(timeEntries.organizationId, organizationId),
        isNotNull(timeEntries.minutes),
        gte(timeEntries.startedAt, range.startAt),
        lt(timeEntries.startedAt, range.endAt),
        projectId ? eq(tasks.projectId, projectId) : undefined,
      ))
      .limit(100_000);
    const group = new Map<string, { kind: string; name: string; billable: number; non: number }>();
    for (const e of entries) {
      for (const [k, kind, name] of [[`u:${e.userId}`, "Person", e.userName], [`p:${e.projectId}`, "Project", e.projectName]] as const) {
        const g = group.get(k) ?? { kind, name, billable: 0, non: 0 };
        if (e.billable) g.billable += e.minutes ?? 0;
        else g.non += e.minutes ?? 0;
        group.set(k, g);
      }
    }
    const rows = [...group.values()]
      .sort((a, b) => (a.kind === b.kind ? b.billable + b.non - (a.billable + a.non) : a.kind === "Person" ? -1 : 1))
      .map((g) => ({ group: g.kind, name: g.name, hours: r1((g.billable + g.non) / 60), billableHours: r1(g.billable / 60), nonBillableHours: r1(g.non / 60) }));
    const total = entries.reduce((s, e) => s + (e.minutes ?? 0), 0);
    const billable = entries.filter((e) => e.billable).reduce((s, e) => s + (e.minutes ?? 0), 0);
    return {
      ...base,
      columns: [{ key: "group", label: "By" }, { key: "name", label: "Name" }, { key: "hours", label: "Hours" }, { key: "billableHours", label: "Billable" }, { key: "nonBillableHours", label: "Non-billable" }],
      rows,
      chart: rows.filter((r) => r.group === "Person").map((r) => ({ label: r.name, value: r.billableHours, secondary: r.nonBillableHours })),
      chartLabel: { value: "Billable hours", secondary: "Non-billable hours" },
      summary: `${r1(total / 60)} h logged (${r1(billable / 60)} h billable) between ${range.from} and ${range.to}.`,
    };
  }

  const list = await loadTasks(conn, organizationId, projectId);
  const open = list.filter((t) => !t.done);
  const isOverdue = (t: TaskRow) => !t.done && !!t.dueDate && t.dueDate < today;

  switch (q.report) {
    case "throughput": {
      const weeks = new Map<string, number>();
      for (let t = range.startAt.getTime(); t < range.endAt.getTime(); t += DAY) weeks.set(weekStart(new Date(t)), weeks.get(weekStart(new Date(t))) ?? 0);
      const finished = list.filter((t) => inRange(t.doneAt, range));
      for (const f of finished) {
        const w = weekStart(f.doneAt!);
        weeks.set(w, (weeks.get(w) ?? 0) + 1);
      }
      const rows = [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([week, done]) => ({ week, done }));
      const avg = rows.length ? r1(finished.length / rows.length) : 0;
      return {
        ...base,
        columns: [{ key: "week", label: "Week of" }, { key: "done", label: "Tasks done" }],
        rows,
        chart: rows.map((r) => ({ label: r.week.slice(5), value: r.done })),
        chartLabel: { value: "Tasks done" },
        summary: `${finished.length} task${finished.length === 1 ? "" : "s"} finished (${avg} a week on average).`,
      };
    }
    case "cycleTime": {
      const finished = list.filter((t) => inRange(t.doneAt, range));
      const days = (t: TaskRow) => Math.max(0, (t.doneAt!.getTime() - t.createdAt.getTime()) / DAY);
      const byProject = new Map<string, { name: string; values: number[] }>();
      for (const f of finished) {
        const g = byProject.get(f.projectId) ?? { name: f.projectName, values: [] };
        g.values.push(days(f));
        byProject.set(f.projectId, g);
      }
      const rows = [...byProject.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((g) => ({ project: g.name, done: g.values.length, medianDays: r1(percentile(g.values, 50)!), p85Days: r1(percentile(g.values, 85)!) }));
      const all = finished.map(days);
      const median = percentile(all, 50);
      const p85 = percentile(all, 85);
      return {
        ...base,
        columns: [{ key: "project", label: "Project" }, { key: "done", label: "Done" }, { key: "medianDays", label: "Median days" }, { key: "p85Days", label: "85th pct days" }],
        rows,
        chart: rows.map((r) => ({ label: r.project, value: r.medianDays, secondary: r.p85Days })),
        chartLabel: { value: "Median days", secondary: "85th percentile" },
        summary: all.length ? `Median ${r1(median!)} days, 85% within ${r1(p85!)} days, across ${all.length} finished tasks.` : "No tasks finished in this range.",
      };
    }
    case "overdue": {
      const late = open.filter(isOverdue);
      const group = new Map<string, { assignee: string; project: string; count: number; oldestDue: string }>();
      for (const t of late) {
        const k = `${t.assigneeId ?? "-"}:${t.projectId}`;
        const g = group.get(k) ?? { assignee: t.assigneeName ?? "Unassigned", project: t.projectName, count: 0, oldestDue: t.dueDate! };
        g.count++;
        if (t.dueDate! < g.oldestDue) g.oldestDue = t.dueDate!;
        group.set(k, g);
      }
      const rows = [...group.values()].sort((a, b) => b.count - a.count || a.oldestDue.localeCompare(b.oldestDue)).map((g) => ({
        ...g, daysLate: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${g.oldestDue}T00:00:00Z`)) / DAY),
      }));
      const perPerson = new Map<string, number>();
      for (const t of late) perPerson.set(t.assigneeName ?? "Unassigned", (perPerson.get(t.assigneeName ?? "Unassigned") ?? 0) + 1);
      return {
        ...base,
        columns: [{ key: "assignee", label: "Assignee" }, { key: "project", label: "Project" }, { key: "count", label: "Overdue" }, { key: "oldestDue", label: "Oldest due" }, { key: "daysLate", label: "Days late" }],
        rows,
        chart: [...perPerson.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })),
        chartLabel: { value: "Overdue tasks" },
        summary: late.length ? `${late.length} open task${late.length === 1 ? " is" : "s are"} past due.` : "Nothing is overdue.",
      };
    }
    case "workload": {
      const group = new Map<string, { assignee: string; open: number; estimateHours: number; overdue: number; dueThisWeek: number }>();
      const weekAhead = dayOf(new Date(now.getTime() + 7 * DAY));
      for (const t of open) {
        const k = t.assigneeId ?? "-";
        const g = group.get(k) ?? { assignee: t.assigneeName ?? "Unassigned", open: 0, estimateHours: 0, overdue: 0, dueThisWeek: 0 };
        g.open++;
        g.estimateHours += t.estimateHours ?? 0;
        if (isOverdue(t)) g.overdue++;
        else if (t.dueDate && t.dueDate <= weekAhead) g.dueThisWeek++;
        group.set(k, g);
      }
      const rows = [...group.values()].sort((a, b) => b.open - a.open).map((g) => ({ ...g, estimateHours: r1(g.estimateHours) }));
      return {
        ...base,
        columns: [{ key: "assignee", label: "Person" }, { key: "open", label: "Open tasks" }, { key: "estimateHours", label: "Estimate (h)" }, { key: "overdue", label: "Overdue" }, { key: "dueThisWeek", label: "Due in 7 days" }],
        rows,
        chart: rows.map((r) => ({ label: r.assignee, value: r.open, secondary: r.estimateHours })),
        chartLabel: { value: "Open tasks", secondary: "Estimate hours" },
        summary: `${open.length} open task${open.length === 1 ? "" : "s"} across ${rows.filter((r) => r.assignee !== "Unassigned").length} people${group.has("-") ? `, ${group.get("-")!.open} unassigned` : ""}.`,
      };
    }
    case "projectHealth": {
      const group = new Map<string, { project: string; open: number; done: number; overdue: number; doneInRange: number }>();
      if (!projectId) {
        const all = await conn.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.organizationId, organizationId));
        for (const p of all) group.set(p.id, { project: p.name, open: 0, done: 0, overdue: 0, doneInRange: 0 });
      }
      for (const t of list) {
        const g = group.get(t.projectId) ?? { project: t.projectName, open: 0, done: 0, overdue: 0, doneInRange: 0 };
        if (t.done) g.done++;
        else g.open++;
        if (isOverdue(t)) g.overdue++;
        if (inRange(t.doneAt, range)) g.doneInRange++;
        group.set(t.projectId, g);
      }
      const rows = [...group.values()]
        .sort((a, b) => a.project.localeCompare(b.project))
        .map((g) => ({ ...g, percentDone: g.open + g.done ? Math.round((g.done / (g.open + g.done)) * 100) : 0 }));
      const late = rows.filter((r) => r.overdue > 0).length;
      return {
        ...base,
        columns: [{ key: "project", label: "Project" }, { key: "open", label: "Open" }, { key: "done", label: "Done" }, { key: "overdue", label: "Overdue" }, { key: "doneInRange", label: "Done in range" }, { key: "percentDone", label: "% done" }],
        rows,
        chart: rows.map((r) => ({ label: r.project, value: r.percentDone })),
        chartLabel: { value: "% done" },
        summary: `${rows.length} project${rows.length === 1 ? "" : "s"}; ${late} with overdue work.`,
      };
    }
  }
  throw new AppError("VALIDATION", "Unknown report");
}

/** Run one report. Any workspace member (viewers included) can read reports. */
export async function runReport(conn: DB, actorId: string, organizationId: string, raw: ReportQuery, now = new Date()) {
  const q = rangeSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  await assertProject(conn, organizationId, q.projectId);
  return compute(conn, organizationId, q, now);
}

export async function reportCsv(conn: DB, actorId: string, organizationId: string, raw: ReportQuery, now = new Date()) {
  const r = await runReport(conn, actorId, organizationId, raw, now);
  const [org] = await conn.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  return { csv: toCsv(r.rows, r.columns), filename: `${org?.slug ?? "workspace"}-${r.key}-${r.range.from}-to-${r.range.to}.csv` };
}

/** Projects for the filter dropdown. */
export async function reportProjects(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  return conn.select({ id: projects.id, name: projects.name, key: projects.key }).from(projects).where(eq(projects.organizationId, organizationId)).orderBy(asc(projects.name));
}

/* ------------------------------ subscriptions ------------------------------ */

export async function mySubscriptions(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const rows = await conn
    .select({ report: reportSubscriptions.report, frequency: reportSubscriptions.frequency, lastSentAt: reportSubscriptions.lastSentAt })
    .from(reportSubscriptions)
    .where(and(eq(reportSubscriptions.organizationId, organizationId), eq(reportSubscriptions.userId, actorId), ne(reportSubscriptions.frequency, "off")));
  return rows;
}

/** Email me this report daily / weekly (or "off" to stop). Personal: only ever the caller's own subscription. */
export async function setReportSubscription(conn: DB, actorId: string, organizationId: string, report: ReportKey, frequency: "off" | "daily" | "weekly") {
  const input = z.object({ report: z.enum(REPORT_KEYS), frequency: z.enum(["off", "daily", "weekly"]) }).parse({ report, frequency });
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  if (input.frequency === "off") {
    await conn.delete(reportSubscriptions).where(and(eq(reportSubscriptions.organizationId, organizationId), eq(reportSubscriptions.userId, actorId), eq(reportSubscriptions.report, input.report)));
    return { frequency: "off" as const };
  }
  await conn
    .insert(reportSubscriptions)
    .values({ organizationId, userId: actorId, report: input.report, frequency: input.frequency })
    .onConflictDoUpdate({ target: [reportSubscriptions.organizationId, reportSubscriptions.userId, reportSubscriptions.report], set: { frequency: input.frequency } });
  return { frequency: input.frequency };
}

export const subscribeReport = (conn: DB, actorId: string, organizationId: string, report: ReportKey, frequency: "daily" | "weekly" = "weekly") =>
  setReportSubscription(conn, actorId, organizationId, report, frequency);
export const unsubscribeReport = (conn: DB, actorId: string, organizationId: string, report: ReportKey) => setReportSubscription(conn, actorId, organizationId, report, "off");

/**
 * Scheduler job: email every due subscription a short summary + link, then stamp lastSentAt.
 * Daily = at most once per ~20 h, weekly = once per ~6.5 days. Members who left, and demo
 * users / workspaces, are skipped. Returns how many emails went out.
 */
export async function sendDueReportEmails(conn: DB, now = new Date()) {
  const subs = await conn
    .select({
      id: reportSubscriptions.id, organizationId: reportSubscriptions.organizationId, userId: reportSubscriptions.userId, report: reportSubscriptions.report,
      frequency: reportSubscriptions.frequency, lastSentAt: reportSubscriptions.lastSentAt, email: users.email, name: users.name,
      orgName: organizations.name, slug: organizations.slug,
    })
    .from(reportSubscriptions)
    .innerJoin(users, eq(users.id, reportSubscriptions.userId))
    .innerJoin(organizations, eq(organizations.id, reportSubscriptions.organizationId))
    .innerJoin(orgMembers, and(eq(orgMembers.organizationId, reportSubscriptions.organizationId), eq(orgMembers.userId, reportSubscriptions.userId)))
    .where(and(ne(reportSubscriptions.frequency, "off"), eq(users.isDemo, false), eq(organizations.isDemo, false)))
    .limit(5000);
  let sent = 0;
  for (const s of subs) {
    const gap = s.frequency === "daily" ? 20 * 3_600_000 : 6.5 * DAY;
    if (s.lastSentAt && now.getTime() - s.lastSentAt.getTime() < gap) continue;
    if (!(REPORT_KEYS as readonly string[]).includes(s.report)) continue;
    const key = s.report as ReportKey;
    const days = s.frequency === "daily" ? 1 : 7;
    // Stamp first, so a failure mid-send never spams on the next sweep.
    await conn.update(reportSubscriptions).set({ lastSentAt: now }).where(eq(reportSubscriptions.id, s.id));
    const r = await compute(conn, s.organizationId, { report: key, from: dayOf(new Date(now.getTime() - (days - 1) * DAY)), to: dayOf(now), projectId: null }, now);
    const top = r.rows.slice(0, 8).map((row) => `  • ${r.columns.map((c) => `${c.label}: ${row[c.key] ?? "—"}`).join(" · ")}`);
    const link = `${appBaseUrl()}/w/${s.slug}/reports?report=${key}`;
    const text = [
      `Hi ${s.name.split(" ")[0]}, here's your ${s.frequency} ${REPORTS[key].title.toLowerCase()} report for ${s.orgName} (${r.range.from} to ${r.range.to}).`,
      "",
      r.summary,
      top.length ? `\n${top.join("\n")}${r.rows.length > 8 ? `\n  …and ${r.rows.length - 8} more` : ""}` : "",
      `\nSee the full report: ${link}`,
      `Stop these emails: turn off "Email me" on the report page.`,
    ].filter((l) => l !== "").join("\n");
    await sendEmail(conn, { to: s.email, subject: `${REPORTS[key].title} · ${s.orgName} (${s.frequency})`, text });
    sent++;
  }
  return sent;
}
