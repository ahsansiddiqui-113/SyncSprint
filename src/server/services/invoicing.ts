import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB, DbOrTx } from "@/db";
import {
  auditLogs, clientContacts, clients, hourlyRates, invoiceLines, invoices, orgMembers, organizations, projects, tasks, timeEntries, timesheets, users,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { isAdminRole } from "@/lib/rbac-shared";
import { addDays, fromUTC, startOfMonth, startOfWeek, toUTC, addMonths } from "@/lib/dates";
import { appBaseUrl } from "@/lib/base-url";
import { sendEmail } from "@/server/services/outbound";

/**
 * Timesheets & invoicing.
 *  - Rates: most specific wins — member+project, project, member, client default, workspace default.
 *  - Timesheets: one per member per week (Monday). Members edit their own time while the week is
 *    draft/rejected; submitted and approved weeks are locked. Admins approve or reject.
 *  - Invoices: built from billable, not-yet-invoiced time on a client's projects (or free lines).
 *    Time on an invoice is marked with its id so it is never billed twice; voiding releases it.
 * Money is always integer cents.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateStr = z.string().regex(DATE, "Use a YYYY-MM-DD date");
const MAX_MINUTES = 24 * 60;

export type TimesheetStatus = "draft" | "submitted" | "approved" | "rejected";
export type InvoiceStatus = "draft" | "sent" | "paid" | "void";

export const utcDay = (d: Date) => fromUTC(d);
export const today = () => fromUTC(new Date());

export function formatCents(cents: number, currency = "USD") {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

async function audit(conn: DbOrTx, organizationId: string, actorId: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}) {
  await conn.insert(auditLogs).values({ organizationId, actorId, action, entityType, entityId, metadata });
}

async function assertMember(conn: DbOrTx, organizationId: string, userId: string) {
  const [m] = await conn.select({ id: orgMembers.userId }).from(orgMembers).where(and(eq(orgMembers.organizationId, organizationId), eq(orgMembers.userId, userId))).limit(1);
  if (!m) throw new AppError("VALIDATION", "That person isn't a member of this workspace");
}

async function assertProject(conn: DbOrTx, organizationId: string, projectId: string) {
  const [p] = await conn.select({ id: projects.id, clientId: projects.clientId }).from(projects).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).limit(1);
  if (!p) throw new AppError("NOT_FOUND", "Project not found");
  return p;
}

/* ---------------------------------- rates ---------------------------------- */

export type RateRow = { userId: string | null; projectId: string | null; rateCents: number };

/** Pure: the hourly rate (cents) that applies to one person's time on one project. 0 when nothing is set. */
export function resolveRate(rates: RateRow[], ctx: { userId: string; projectId: string | null; clientDefaultCents?: number | null }) {
  const find = (u: string | null, p: string | null) => rates.find((r) => r.userId === u && r.projectId === p);
  if (ctx.projectId) {
    const exact = find(ctx.userId, ctx.projectId);
    if (exact) return exact.rateCents;
    const project = find(null, ctx.projectId);
    if (project) return project.rateCents;
  }
  const member = find(ctx.userId, null);
  if (member) return member.rateCents;
  if (ctx.clientDefaultCents != null) return ctx.clientDefaultCents;
  return find(null, null)?.rateCents ?? 0;
}

export async function ratesFor(conn: DbOrTx, organizationId: string): Promise<RateRow[]> {
  return conn.select({ userId: hourlyRates.userId, projectId: hourlyRates.projectId, rateCents: hourlyRates.rateCents }).from(hourlyRates).where(eq(hourlyRates.organizationId, organizationId));
}

export async function listRates(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  return conn
    .select({ id: hourlyRates.id, userId: hourlyRates.userId, userName: users.name, projectId: hourlyRates.projectId, projectName: projects.name, projectKey: projects.key, rateCents: hourlyRates.rateCents })
    .from(hourlyRates)
    .leftJoin(users, eq(users.id, hourlyRates.userId))
    .leftJoin(projects, eq(projects.id, hourlyRates.projectId))
    .where(eq(hourlyRates.organizationId, organizationId))
    .orderBy(asc(projects.name), asc(users.name));
}

const rateSchema = z.object({
  userId: z.string().uuid().nullish(),
  projectId: z.string().uuid().nullish(),
  rateCents: z.number().int().min(0, "Rates can't be negative").max(100_000_000),
});

/** Create or replace the rate for a scope (person and/or project; both empty = workspace default). */
export async function setRate(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof rateSchema>) {
  const input = rateSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const userId = input.userId ?? null;
  const projectId = input.projectId ?? null;
  if (userId) await assertMember(conn, organizationId, userId);
  if (projectId) await assertProject(conn, organizationId, projectId);
  return conn.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: hourlyRates.id })
      .from(hourlyRates)
      .where(and(
        eq(hourlyRates.organizationId, organizationId),
        userId ? eq(hourlyRates.userId, userId) : isNull(hourlyRates.userId),
        projectId ? eq(hourlyRates.projectId, projectId) : isNull(hourlyRates.projectId),
      ))
      .limit(1);
    const [row] = existing
      ? await tx.update(hourlyRates).set({ rateCents: input.rateCents }).where(eq(hourlyRates.id, existing.id)).returning()
      : await tx.insert(hourlyRates).values({ organizationId, userId, projectId, rateCents: input.rateCents }).returning();
    await audit(tx, organizationId, actorId, "RATE_SET", "hourly_rate", row!.id, { userId, projectId, rateCents: input.rateCents });
    return row!;
  });
}

export async function deleteRate(conn: DB, actorId: string, organizationId: string, rateId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const [r] = await conn.delete(hourlyRates).where(and(eq(hourlyRates.id, rateId), eq(hourlyRates.organizationId, organizationId))).returning({ id: hourlyRates.id });
  if (!r) throw new AppError("NOT_FOUND", "Rate not found");
  await audit(conn, organizationId, actorId, "RATE_DELETED", "hourly_rate", rateId);
}

/** Org currency (ISO 4217). */
export async function orgCurrency(conn: DbOrTx, organizationId: string) {
  const [o] = await conn.select({ currency: organizations.currency }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  return o?.currency ?? "USD";
}

export async function setCurrency(conn: DB, actorId: string, organizationId: string, currency: string) {
  const c = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code like USD").parse(currency);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await conn.update(organizations).set({ currency: c }).where(eq(organizations.id, organizationId));
  await audit(conn, organizationId, actorId, "CURRENCY_SET", "organization", organizationId, { currency: c });
  return c;
}

/* -------------------------------- timesheets -------------------------------- */

function mondayOf(day: string) {
  if (!DATE.test(day) || Number.isNaN(toUTC(day).getTime())) throw new AppError("VALIDATION", "Invalid date");
  return startOfWeek(day);
}

async function sheetFor(conn: DbOrTx, organizationId: string, userId: string, weekStart: string) {
  const [s] = await conn.select().from(timesheets).where(and(eq(timesheets.organizationId, organizationId), eq(timesheets.userId, userId), eq(timesheets.weekStart, weekStart))).limit(1);
  return s ?? null;
}

const LOCKED_MESSAGE: Record<string, string> = {
  submitted: "This week is submitted for approval. Ask an admin to reject it if you need to make changes.",
  approved: "This week is approved and locked. Ask an admin to reopen it if something needs to change.",
};

/** Throws when the person's week containing `day` is submitted or approved. */
export async function assertWeekEditable(conn: DbOrTx, organizationId: string, userId: string, day: string) {
  const s = await sheetFor(conn, organizationId, userId, mondayOf(day));
  if (s && (s.status === "submitted" || s.status === "approved")) throw new AppError("CONFLICT", LOCKED_MESSAGE[s.status]);
}

export type WeekRow = { taskId: string; ref: string; title: string; projectId: string; projectName: string; days: number[]; total: number };
export type WeekEntry = {
  id: string; taskId: string; ref: string; title: string; day: string; minutes: number; note: string | null; manual: boolean; billable: boolean; invoiced: boolean; running: boolean;
};

/** The person's week: tasks × 7 days of minutes, plus the raw entries and the sheet status. */
export async function getMyWeek(conn: DB, actorId: string, organizationId: string, day: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  return weekFor(conn, organizationId, actorId, mondayOf(day));
}

async function weekFor(conn: DbOrTx, organizationId: string, userId: string, weekStart: string) {
  const from = toUTC(weekStart);
  const to = toUTC(addDays(weekStart, 7));
  const rows = await conn
    .select({
      id: timeEntries.id, taskId: timeEntries.taskId, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, minutes: timeEntries.minutes,
      note: timeEntries.note, manual: timeEntries.manual, billable: timeEntries.billable, invoiceId: timeEntries.invoiceId,
      title: tasks.title, taskNumber: tasks.taskNumber, projectId: projects.id, projectName: projects.name, key: projects.key,
    })
    .from(timeEntries)
    .innerJoin(tasks, eq(tasks.id, timeEntries.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(timeEntries.organizationId, organizationId), eq(timeEntries.userId, userId), gte(timeEntries.startedAt, from), lt(timeEntries.startedAt, to)))
    .orderBy(asc(timeEntries.startedAt));

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const now = Date.now();
  const entries: WeekEntry[] = rows.map((r) => {
    const running = !r.endedAt;
    const minutes = r.minutes ?? (running ? Math.min(MAX_MINUTES, Math.round((now - r.startedAt.getTime()) / 60_000)) : 0);
    return {
      id: r.id, taskId: r.taskId, ref: `${r.key}-${r.taskNumber}`, title: r.title, day: utcDay(r.startedAt), minutes, note: r.note,
      manual: r.manual, billable: r.billable, invoiced: !!r.invoiceId, running,
    };
  });
  const byTask = new Map<string, WeekRow>();
  for (const r of rows) {
    if (!byTask.has(r.taskId)) byTask.set(r.taskId, { taskId: r.taskId, ref: `${r.key}-${r.taskNumber}`, title: r.title, projectId: r.projectId, projectName: r.projectName, days: [0, 0, 0, 0, 0, 0, 0], total: 0 });
  }
  for (const e of entries) {
    const row = byTask.get(e.taskId)!;
    const i = days.indexOf(e.day);
    if (i >= 0) row.days[i]! += e.minutes;
    row.total += e.minutes;
  }
  const dayTotals = days.map((_, i) => [...byTask.values()].reduce((s, r) => s + r.days[i]!, 0));
  const sheet = await sheetFor(conn, organizationId, userId, weekStart);
  const status: TimesheetStatus = sheet?.status ?? "draft";
  return {
    weekStart,
    days,
    rows: [...byTask.values()].sort((a, b) => a.ref.localeCompare(b.ref)),
    entries,
    dayTotals,
    total: dayTotals.reduce((s, n) => s + n, 0),
    billableMinutes: entries.filter((e) => e.billable).reduce((s, e) => s + e.minutes, 0),
    status,
    locked: status === "submitted" || status === "approved",
    note: sheet?.note ?? null,
    decisionNote: sheet?.decisionNote ?? null,
    submittedAt: sheet?.submittedAt?.toISOString() ?? null,
    decidedAt: sheet?.decidedAt?.toISOString() ?? null,
  };
}

async function ownEntry(conn: DbOrTx, organizationId: string, actorId: string, entryId: string) {
  const [e] = await conn.select().from(timeEntries).where(and(eq(timeEntries.id, entryId), eq(timeEntries.organizationId, organizationId))).limit(1);
  if (!e) throw new AppError("NOT_FOUND", "Time entry not found");
  if (e.userId !== actorId) throw new AppError("FORBIDDEN", "You can only change your own time");
  if (e.invoiceId) throw new AppError("CONFLICT", "This time is already on an invoice and can't be changed");
  await assertWeekEditable(conn, organizationId, actorId, utcDay(e.startedAt));
  return e;
}

const entrySchema = z.object({
  taskId: z.string().uuid(),
  day: dateStr,
  minutes: z.number().int().min(1, "Log at least a minute").max(MAX_MINUTES, "A day has 24 hours"),
  note: z.string().trim().max(200).nullish(),
  billable: z.boolean().optional(),
});

/** Add a manual entry for a day on the actor's own timesheet. */
export async function addWeekEntry(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof entrySchema>) {
  const input = entrySchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const start = new Date(`${input.day}T09:00:00Z`);
  if (Number.isNaN(start.getTime())) throw new AppError("VALIDATION", "Invalid date");
  if (start.getTime() > Date.now() + 86_400_000) throw new AppError("VALIDATION", "Time can't be logged in the future");
  return conn.transaction(async (tx) => {
    const [task] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, input.taskId), eq(tasks.organizationId, organizationId))).limit(1);
    if (!task) throw new AppError("NOT_FOUND", "Task not found");
    await assertWeekEditable(tx, organizationId, actorId, input.day);
    const [entry] = await tx
      .insert(timeEntries)
      .values({
        organizationId, taskId: input.taskId, userId: actorId, startedAt: start, endedAt: new Date(start.getTime() + input.minutes * 60_000),
        minutes: input.minutes, note: input.note ?? null, manual: true, billable: input.billable ?? true,
      })
      .returning();
    await audit(tx, organizationId, actorId, "TIME_LOGGED", "task", input.taskId, { minutes: input.minutes, via: "timesheet" });
    return entry!;
  });
}

export async function updateWeekEntry(conn: DB, actorId: string, organizationId: string, entryId: string, raw: { minutes?: number; note?: string | null; billable?: boolean }) {
  const input = z
    .object({ minutes: z.number().int().min(1).max(MAX_MINUTES).optional(), note: z.string().trim().max(200).nullish(), billable: z.boolean().optional() })
    .parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  return conn.transaction(async (tx) => {
    const e = await ownEntry(tx, organizationId, actorId, entryId);
    if (input.minutes !== undefined && !e.endedAt) throw new AppError("CONFLICT", "Stop the timer before changing its time");
    const [row] = await tx
      .update(timeEntries)
      .set({
        ...(input.minutes !== undefined ? { minutes: input.minutes, endedAt: new Date(e.startedAt.getTime() + input.minutes * 60_000) } : {}),
        ...(input.note !== undefined ? { note: input.note ?? null } : {}),
        ...(input.billable !== undefined ? { billable: input.billable } : {}),
      })
      .where(eq(timeEntries.id, entryId))
      .returning();
    return row!;
  });
}

export async function deleteWeekEntry(conn: DB, actorId: string, organizationId: string, entryId: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  await conn.transaction(async (tx) => {
    await ownEntry(tx, organizationId, actorId, entryId);
    await tx.delete(timeEntries).where(eq(timeEntries.id, entryId));
  });
}

export async function submitTimesheet(conn: DB, actorId: string, organizationId: string, day: string, note?: string | null) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const weekStart = mondayOf(day);
  const cleanNote = z.string().trim().max(500).nullish().parse(note) || null;
  return conn.transaction(async (tx) => {
    const week = await weekFor(tx, organizationId, actorId, weekStart);
    if (week.locked) throw new AppError("CONFLICT", LOCKED_MESSAGE[week.status]);
    if (week.total <= 0) throw new AppError("VALIDATION", "Log some time before submitting the week");
    if (week.entries.some((e) => e.running)) throw new AppError("VALIDATION", "Stop your running timer before submitting the week");
    const existing = await sheetFor(tx, organizationId, actorId, weekStart);
    const values = { status: "submitted" as const, submittedAt: new Date(), note: cleanNote, decidedById: null, decidedAt: null, decisionNote: null };
    const [s] = existing
      ? await tx.update(timesheets).set(values).where(eq(timesheets.id, existing.id)).returning()
      : await tx.insert(timesheets).values({ organizationId, userId: actorId, weekStart, ...values }).returning();
    await audit(tx, organizationId, actorId, "TIMESHEET_SUBMITTED", "timesheet", s!.id, { weekStart, minutes: week.total });
    return s!;
  });
}

/** The member takes back a submitted (not yet decided) week. */
export async function withdrawTimesheet(conn: DB, actorId: string, organizationId: string, day: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const s = await sheetFor(conn, organizationId, actorId, mondayOf(day));
  if (!s || s.status !== "submitted") throw new AppError("CONFLICT", "Only a submitted week can be withdrawn");
  const [row] = await conn.update(timesheets).set({ status: "draft", submittedAt: null }).where(eq(timesheets.id, s.id)).returning();
  return row!;
}

export async function listTimesheetsForApproval(conn: DB, actorId: string, organizationId: string, status: TimesheetStatus = "submitted") {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const sheets = await conn
    .select({ id: timesheets.id, userId: timesheets.userId, userName: users.name, email: users.email, weekStart: timesheets.weekStart, status: timesheets.status, note: timesheets.note, submittedAt: timesheets.submittedAt, decisionNote: timesheets.decisionNote, decidedAt: timesheets.decidedAt })
    .from(timesheets)
    .innerJoin(users, eq(users.id, timesheets.userId))
    .where(and(eq(timesheets.organizationId, organizationId), eq(timesheets.status, status)))
    .orderBy(status === "submitted" ? asc(timesheets.weekStart) : desc(timesheets.decidedAt))
    .limit(200);
  const out = [];
  for (const s of sheets) {
    const week = await weekFor(conn, organizationId, s.userId, s.weekStart);
    out.push({
      ...s,
      submittedAt: s.submittedAt?.toISOString() ?? null,
      decidedAt: s.decidedAt?.toISOString() ?? null,
      total: week.total,
      billableMinutes: week.billableMinutes,
      dayTotals: week.dayTotals,
      rows: week.rows,
    });
  }
  return out;
}

async function decide(conn: DB, actorId: string, organizationId: string, timesheetId: string, to: "approved" | "rejected" | "draft", note?: string | null) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const decisionNote = z.string().trim().max(500).nullish().parse(note) || null;
  const [s] = await conn.select().from(timesheets).where(and(eq(timesheets.id, timesheetId), eq(timesheets.organizationId, organizationId))).limit(1);
  if (!s) throw new AppError("NOT_FOUND", "Timesheet not found");
  if (to === "draft" ? s.status !== "approved" : s.status !== "submitted") {
    throw new AppError("CONFLICT", to === "draft" ? "Only an approved week can be reopened" : "Only a submitted week can be approved or rejected");
  }
  const [row] = await conn
    .update(timesheets)
    .set({ status: to, decidedById: actorId, decidedAt: new Date(), decisionNote })
    .where(eq(timesheets.id, s.id))
    .returning();
  await audit(conn, organizationId, actorId, `TIMESHEET_${to === "draft" ? "REOPENED" : to.toUpperCase()}`, "timesheet", s.id, { userId: s.userId, weekStart: s.weekStart });

  const [person] = await conn.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, s.userId)).limit(1);
  const [org] = await conn.select({ name: organizations.name, slug: organizations.slug }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (person?.email && org) {
    const verb = to === "approved" ? "approved" : to === "rejected" ? "sent back" : "reopened";
    const link = `${appBaseUrl()}/w/${org.slug}/timesheets?week=${s.weekStart}`;
    await sendEmail(conn, {
      to: person.email,
      subject: `Your timesheet for the week of ${s.weekStart} was ${verb}`,
      text: [
        `Hi ${person.name},`,
        "",
        `Your timesheet in ${org.name} for the week of ${s.weekStart} was ${verb}.`,
        decisionNote ? `Note: ${decisionNote}` : null,
        to === "rejected" || to === "draft" ? "You can update the week and submit it again." : null,
        "",
        link,
      ].filter((l) => l !== null).join("\n"),
    });
  }
  return row!;
}

export const approveTimesheet = (conn: DB, actorId: string, organizationId: string, timesheetId: string, note?: string | null) => decide(conn, actorId, organizationId, timesheetId, "approved", note);
export const rejectTimesheet = (conn: DB, actorId: string, organizationId: string, timesheetId: string, note?: string | null) => decide(conn, actorId, organizationId, timesheetId, "rejected", note);
export const reopenTimesheet = (conn: DB, actorId: string, organizationId: string, timesheetId: string, note?: string | null) => decide(conn, actorId, organizationId, timesheetId, "draft", note);

/* --------------------------------- invoices --------------------------------- */

const newToken = () => randomBytes(24).toString("base64url");

export function invoiceTotals(lines: { amountCents: number }[], taxPercent: number) {
  const subtotalCents = lines.reduce((s, l) => s + l.amountCents, 0);
  const taxCents = Math.round((subtotalCents * taxPercent) / 100);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

export const lineAmount = (quantity: number, unitCents: number) => Math.round(quantity * unitCents);

async function clientInOrg(conn: DbOrTx, organizationId: string, clientId: string) {
  const [c] = await conn.select().from(clients).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
  if (!c) throw new AppError("NOT_FOUND", "Client not found");
  return c;
}

async function nextInvoiceNumber(conn: DbOrTx, organizationId: string) {
  const [o] = await conn
    .update(organizations)
    .set({ invoiceCounter: sql`${organizations.invoiceCounter} + 1` })
    .where(eq(organizations.id, organizationId))
    .returning({ n: organizations.invoiceCounter });
  return o!.n;
}

type BillableEntry = { id: string; userId: string; userName: string; minutes: number; day: string; taskId: string; ref: string; title: string; projectId: string; projectName: string };

/** Billable, finished, not-yet-invoiced entries on a client's projects in [from, to]. */
export async function unbilledEntries(conn: DbOrTx, organizationId: string, clientId: string, period?: { from: string; to: string }): Promise<BillableEntry[]> {
  const rows = await conn
    .select({
      id: timeEntries.id, userId: timeEntries.userId, userName: users.name, minutes: timeEntries.minutes, startedAt: timeEntries.startedAt,
      taskId: tasks.id, title: tasks.title, taskNumber: tasks.taskNumber, key: projects.key, projectId: projects.id, projectName: projects.name,
    })
    .from(timeEntries)
    .innerJoin(tasks, eq(tasks.id, timeEntries.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(users, eq(users.id, timeEntries.userId))
    .where(and(
      eq(timeEntries.organizationId, organizationId),
      eq(projects.clientId, clientId),
      eq(timeEntries.billable, true),
      isNull(timeEntries.invoiceId),
      isNotNull(timeEntries.endedAt),
      sql`${timeEntries.minutes} > 0`,
      ...(period ? [gte(timeEntries.startedAt, toUTC(period.from)), lt(timeEntries.startedAt, toUTC(addDays(period.to, 1)))] : []),
    ))
    .orderBy(asc(timeEntries.startedAt));
  return rows.map((r) => ({
    id: r.id, userId: r.userId, userName: r.userName, minutes: r.minutes ?? 0, day: utcDay(r.startedAt), taskId: r.taskId, ref: `${r.key}-${r.taskNumber}`, title: r.title, projectId: r.projectId, projectName: r.projectName,
  }));
}

/** Pure: group entries into invoice lines (one per group and rate). */
export function groupEntries(entries: BillableEntry[], rates: RateRow[], clientDefaultCents: number | null, groupBy: "project" | "task" | "person") {
  const groups = new Map<string, { description: string; projectId: string | null; minutes: number; unitCents: number }>();
  for (const e of entries) {
    const unitCents = resolveRate(rates, { userId: e.userId, projectId: e.projectId, clientDefaultCents });
    const [k, description, projectId] =
      groupBy === "task" ? [e.taskId, `${e.ref} ${e.title}`, e.projectId]
      : groupBy === "person" ? [e.userId, `${e.userName} — time`, null]
      : [e.projectId, `${e.projectName} — time`, e.projectId];
    const key = `${k}:${unitCents}`;
    const g = groups.get(key) ?? { description, projectId, minutes: 0, unitCents };
    g.minutes += e.minutes;
    groups.set(key, g);
  }
  // A group billed at several rates gets the rate in its description, so the lines can be told apart.
  const counts = new Map<string, number>();
  for (const g of groups.values()) counts.set(g.description, (counts.get(g.description) ?? 0) + 1);
  return [...groups.values()]
    .sort((a, b) => a.description.localeCompare(b.description) || b.unitCents - a.unitCents)
    .map((g) => {
      const quantity = Math.round((g.minutes / 60) * 100) / 100;
      return {
        description: (counts.get(g.description)! > 1 ? `${g.description} @ ${(g.unitCents / 100).toFixed(2)}/h` : g.description).slice(0, 300),
        quantity,
        unitCents: g.unitCents,
        // Hours shown × rate = amount, so the client can check every line (and editing a draft never changes it).
        amountCents: lineAmount(quantity, g.unitCents),
        projectId: g.projectId,
      };
    });
}

/** Unapproved weeks among the given entries (for the "not yet approved" warning). */
async function unapprovedCount(conn: DbOrTx, organizationId: string, entries: BillableEntry[]) {
  if (!entries.length) return 0;
  const userIds = [...new Set(entries.map((e) => e.userId))];
  const approved = await conn
    .select({ userId: timesheets.userId, weekStart: timesheets.weekStart })
    .from(timesheets)
    .where(and(eq(timesheets.organizationId, organizationId), inArray(timesheets.userId, userIds), eq(timesheets.status, "approved")));
  const ok = new Set(approved.map((a) => `${a.userId}:${a.weekStart}`));
  return entries.filter((e) => !ok.has(`${e.userId}:${startOfWeek(e.day)}`)).length;
}

const fromTimeSchema = z
  .object({
    clientId: z.string().uuid(),
    periodStart: dateStr,
    periodEnd: dateStr,
    groupBy: z.enum(["project", "task", "person"]).default("project"),
    taxPercent: z.number().min(0).max(100).default(0),
    dueDays: z.number().int().min(0).max(365).default(30),
    notes: z.string().trim().max(5000).nullish(),
  })
  .refine((v) => v.periodStart <= v.periodEnd, { message: "The period must end after it starts" });

/** What an invoice from time would contain, without creating it. */
export async function previewInvoiceFromTime(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof fromTimeSchema>) {
  const input = fromTimeSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const client = await clientInOrg(conn, organizationId, input.clientId);
  const entries = await unbilledEntries(conn, organizationId, client.id, { from: input.periodStart, to: input.periodEnd });
  const lines = groupEntries(entries, await ratesFor(conn, organizationId), client.defaultRateCents, input.groupBy);
  return { entries: entries.length, unapproved: await unapprovedCount(conn, organizationId, entries), lines, ...invoiceTotals(lines, input.taxPercent), currency: await orgCurrency(conn, organizationId) };
}

export async function createInvoiceFromTime(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof fromTimeSchema>) {
  const input = fromTimeSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  return conn.transaction(async (tx) => {
    const client = await clientInOrg(tx, organizationId, input.clientId);
    const entries = await unbilledEntries(tx, organizationId, client.id, { from: input.periodStart, to: input.periodEnd });
    if (!entries.length) throw new AppError("VALIDATION", "There's no billable, uninvoiced time for this client in that period");
    const lines = groupEntries(entries, await ratesFor(tx, organizationId), client.defaultRateCents, input.groupBy);
    const totals = invoiceTotals(lines, input.taxPercent);
    const issueDate = today();
    const [inv] = await tx
      .insert(invoices)
      .values({
        organizationId, clientId: client.id, number: await nextInvoiceNumber(tx, organizationId), issueDate, dueDate: addDays(issueDate, input.dueDays),
        currency: await orgCurrency(tx, organizationId), subtotalCents: totals.subtotalCents, taxPercent: input.taxPercent, totalCents: totals.totalCents,
        notes: input.notes ?? null, publicToken: newToken(),
        // The printed period is the time actually billed ("everything to date" would otherwise print 2000-01-01).
        periodStart: entries[0]!.day, periodEnd: entries[entries.length - 1]!.day, createdById: actorId,
      })
      .returning();
    await tx.insert(invoiceLines).values(lines.map((l, i) => ({ organizationId, invoiceId: inv!.id, position: i, ...l })));
    const ids = entries.map((e) => e.id);
    // Guarded by "invoice_id is null": time grabbed by a concurrent invoice makes this one fail instead of billing twice.
    const marked = await tx.update(timeEntries).set({ invoiceId: inv!.id }).where(and(inArray(timeEntries.id, ids), isNull(timeEntries.invoiceId))).returning({ id: timeEntries.id });
    if (marked.length !== ids.length) throw new AppError("CONFLICT", "Some of this time was just invoiced elsewhere. Try again.");
    await audit(tx, organizationId, actorId, "INVOICE_CREATED", "invoice", inv!.id, { number: inv!.number, clientId: client.id, entries: ids.length, totalCents: totals.totalCents });
    return { invoice: inv!, unapproved: await unapprovedCount(tx, organizationId, entries), entries: ids.length };
  });
}

const lineSchema = z.object({
  description: z.string().trim().min(1, "Each line needs a description").max(300),
  quantity: z.number().finite().min(0).max(1_000_000),
  unitCents: z.number().int().min(-100_000_000).max(100_000_000),
  projectId: z.string().uuid().nullish(),
});

const manualSchema = z.object({
  clientId: z.string().uuid().nullish(),
  lines: z.array(lineSchema).max(200).default([]),
  taxPercent: z.number().min(0).max(100).default(0),
  dueDate: dateStr.nullish(),
  notes: z.string().trim().max(5000).nullish(),
});

export async function createManualInvoice(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof manualSchema>) {
  const input = manualSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  return conn.transaction(async (tx) => {
    if (input.clientId) await clientInOrg(tx, organizationId, input.clientId);
    const lines = input.lines.map((l) => ({ ...l, projectId: l.projectId ?? null, amountCents: lineAmount(l.quantity, l.unitCents) }));
    for (const l of lines) if (l.projectId) await assertProject(tx, organizationId, l.projectId);
    const totals = invoiceTotals(lines, input.taxPercent);
    const issueDate = today();
    const [inv] = await tx
      .insert(invoices)
      .values({
        organizationId, clientId: input.clientId ?? null, number: await nextInvoiceNumber(tx, organizationId), issueDate, dueDate: input.dueDate ?? addDays(issueDate, 30),
        currency: await orgCurrency(tx, organizationId), subtotalCents: totals.subtotalCents, taxPercent: input.taxPercent, totalCents: totals.totalCents,
        notes: input.notes ?? null, publicToken: newToken(), createdById: actorId,
      })
      .returning();
    if (lines.length) await tx.insert(invoiceLines).values(lines.map((l, i) => ({ organizationId, invoiceId: inv!.id, position: i, ...l })));
    await audit(tx, organizationId, actorId, "INVOICE_CREATED", "invoice", inv!.id, { number: inv!.number, manual: true });
    return inv!;
  });
}

async function invoiceInOrg(conn: DbOrTx, organizationId: string, invoiceId: string) {
  const [inv] = await conn.select().from(invoices).where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, organizationId))).limit(1);
  if (!inv) throw new AppError("NOT_FOUND", "Invoice not found");
  return inv;
}

const editSchema = z.object({
  clientId: z.string().uuid().nullish(),
  lines: z.array(lineSchema).max(200).optional(),
  taxPercent: z.number().min(0).max(100).optional(),
  dueDate: dateStr.nullish(),
  issueDate: dateStr.optional(),
  notes: z.string().trim().max(5000).nullish(),
});

/** Edit a draft. Replacing lines keeps the time entries attached (voiding releases them). */
export async function updateDraftInvoice(conn: DB, actorId: string, organizationId: string, invoiceId: string, raw: z.input<typeof editSchema>) {
  const input = editSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  return conn.transaction(async (tx) => {
    const inv = await invoiceInOrg(tx, organizationId, invoiceId);
    if (inv.status !== "draft") throw new AppError("CONFLICT", "Only draft invoices can be edited");
    if (input.clientId) await clientInOrg(tx, organizationId, input.clientId);
    let lines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
    if (input.lines) {
      const next = input.lines.map((l, i) => ({ organizationId, invoiceId: inv.id, position: i, description: l.description, quantity: l.quantity, unitCents: l.unitCents, projectId: l.projectId ?? null, amountCents: lineAmount(l.quantity, l.unitCents) }));
      for (const l of next) if (l.projectId) await assertProject(tx, organizationId, l.projectId);
      await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
      lines = next.length ? await tx.insert(invoiceLines).values(next).returning() : [];
    }
    const taxPercent = input.taxPercent ?? inv.taxPercent;
    const totals = invoiceTotals(lines, taxPercent);
    const [row] = await tx
      .update(invoices)
      .set({
        subtotalCents: totals.subtotalCents, totalCents: totals.totalCents, taxPercent,
        ...(input.clientId !== undefined ? { clientId: input.clientId ?? null } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate ?? null } : {}),
        ...(input.issueDate !== undefined ? { issueDate: input.issueDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes ?? null } : {}),
      })
      .where(eq(invoices.id, inv.id))
      .returning();
    return row!;
  });
}

async function recipientFor(conn: DbOrTx, organizationId: string, clientId: string | null) {
  if (!clientId) return null;
  const [c] = await conn.select({ email: clients.email }).from(clients).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
  if (c?.email) return c.email;
  const [contact] = await conn
    .select({ email: clientContacts.email })
    .from(clientContacts)
    .where(and(eq(clientContacts.organizationId, organizationId), eq(clientContacts.clientId, clientId), isNotNull(clientContacts.email)))
    .orderBy(asc(clientContacts.createdAt))
    .limit(1);
  return contact?.email ?? null;
}

export const invoicePublicUrl = (token: string) => `${appBaseUrl()}/invoice/${token}`;
export const invoiceLabel = (n: number) => `INV-${String(n).padStart(4, "0")}`;

/** Mark a draft as sent (or re-send a sent one) and email the client the public link. */
export async function sendInvoice(conn: DB, actorId: string, organizationId: string, invoiceId: string, opts: { email?: boolean } = {}) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const inv = await invoiceInOrg(conn, organizationId, invoiceId);
  if (inv.status !== "draft" && inv.status !== "sent") throw new AppError("CONFLICT", `A ${inv.status} invoice can't be sent`);
  const [lineCount] = await conn.select({ n: sql<number>`count(*)::int` }).from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id));
  if (!lineCount?.n) throw new AppError("VALIDATION", "Add at least one line before sending");
  const [row] = await conn.update(invoices).set({ status: "sent", sentAt: new Date() }).where(eq(invoices.id, inv.id)).returning();
  await audit(conn, organizationId, actorId, "INVOICE_SENT", "invoice", inv.id, { number: inv.number });

  let emailedTo: string | null = null;
  if (opts.email !== false) {
    const to = await recipientFor(conn, organizationId, inv.clientId);
    const [org] = await conn.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    if (to && org) {
      const url = invoicePublicUrl(inv.publicToken);
      await sendEmail(conn, {
        to,
        subject: `Invoice ${invoiceLabel(inv.number)} from ${org.name}`,
        text: [
          "Hello,",
          "",
          `${org.name} sent you invoice ${invoiceLabel(inv.number)} for ${formatCents(inv.totalCents, inv.currency)}${inv.dueDate ? `, due ${inv.dueDate}` : ""}.`,
          "",
          `View and print it here: ${url}`,
        ].join("\n"),
      });
      emailedTo = to;
    }
  }
  return { invoice: row!, emailedTo };
}

export async function markInvoicePaid(conn: DB, actorId: string, organizationId: string, invoiceId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const inv = await invoiceInOrg(conn, organizationId, invoiceId);
  if (inv.status === "void") throw new AppError("CONFLICT", "A void invoice can't be paid");
  if (inv.status === "paid") return inv;
  const [row] = await conn.update(invoices).set({ status: "paid", paidAt: new Date(), sentAt: inv.sentAt ?? new Date() }).where(eq(invoices.id, inv.id)).returning();
  await audit(conn, organizationId, actorId, "INVOICE_PAID", "invoice", inv.id, { number: inv.number, totalCents: inv.totalCents });
  return row!;
}

/** Void an unpaid invoice; its time goes back to "unbilled" so it can be invoiced again. */
export async function voidInvoice(conn: DB, actorId: string, organizationId: string, invoiceId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  return conn.transaction(async (tx) => {
    const inv = await invoiceInOrg(tx, organizationId, invoiceId);
    if (inv.status === "void") return { invoice: inv, released: 0 };
    if (inv.status === "paid") throw new AppError("CONFLICT", "A paid invoice can't be voided");
    const released = await tx.update(timeEntries).set({ invoiceId: null }).where(and(eq(timeEntries.organizationId, organizationId), eq(timeEntries.invoiceId, inv.id))).returning({ id: timeEntries.id });
    const [row] = await tx.update(invoices).set({ status: "void" }).where(eq(invoices.id, inv.id)).returning();
    await audit(tx, organizationId, actorId, "INVOICE_VOIDED", "invoice", inv.id, { number: inv.number, released: released.length });
    return { invoice: row!, released: released.length };
  });
}

export async function listInvoices(conn: DB, actorId: string, organizationId: string, filter: { status?: InvoiceStatus | "outstanding" | null; clientId?: string | null } = {}) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const rows = await conn
    .select({
      id: invoices.id, number: invoices.number, status: invoices.status, issueDate: invoices.issueDate, dueDate: invoices.dueDate, currency: invoices.currency,
      totalCents: invoices.totalCents, clientId: invoices.clientId, clientName: clients.name, sentAt: invoices.sentAt, paidAt: invoices.paidAt, publicToken: invoices.publicToken,
    })
    .from(invoices)
    .leftJoin(clients, eq(clients.id, invoices.clientId))
    .where(and(
      eq(invoices.organizationId, organizationId),
      ...(filter.status === "outstanding" ? [eq(invoices.status, "sent")] : filter.status ? [eq(invoices.status, filter.status)] : []),
      ...(filter.clientId ? [eq(invoices.clientId, filter.clientId)] : []),
    ))
    .orderBy(desc(invoices.number))
    .limit(500);
  const now = today();
  return rows.map((r) => ({ ...r, sentAt: r.sentAt?.toISOString() ?? null, paidAt: r.paidAt?.toISOString() ?? null, overdue: r.status === "sent" && !!r.dueDate && r.dueDate < now }));
}

/** Headline numbers for the invoices page. */
export async function invoiceSummary(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const monthStart = toUTC(startOfMonth(today()));
  const nextMonth = toUTC(addMonths(today(), 1));
  const now = today();
  const [row] = await conn
    .select({
      outstanding: sql<number>`coalesce(sum(${invoices.totalCents}) filter (where ${invoices.status} = 'sent'), 0)::int`,
      overdue: sql<number>`coalesce(sum(${invoices.totalCents}) filter (where ${invoices.status} = 'sent' and ${invoices.dueDate} < ${now}), 0)::int`,
      paidThisMonth: sql<number>`coalesce(sum(${invoices.totalCents}) filter (where ${invoices.status} = 'paid' and ${invoices.paidAt} >= ${monthStart.toISOString()} and ${invoices.paidAt} < ${nextMonth.toISOString()}), 0)::int`,
      drafts: sql<number>`count(*) filter (where ${invoices.status} = 'draft')::int`,
    })
    .from(invoices)
    .where(eq(invoices.organizationId, organizationId));
  return { ...row!, currency: await orgCurrency(conn, organizationId) };
}

async function invoiceDetail(conn: DbOrTx, inv: typeof invoices.$inferSelect) {
  const lines = await conn
    .select({ id: invoiceLines.id, description: invoiceLines.description, quantity: invoiceLines.quantity, unitCents: invoiceLines.unitCents, amountCents: invoiceLines.amountCents, projectId: invoiceLines.projectId, position: invoiceLines.position })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, inv.id))
    .orderBy(asc(invoiceLines.position));
  const client = inv.clientId
    ? (await conn.select({ id: clients.id, name: clients.name, email: clients.email, address: clients.address, phone: clients.phone }).from(clients).where(eq(clients.id, inv.clientId)).limit(1))[0] ?? null
    : null;
  const [org] = await conn.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, inv.organizationId)).limit(1);
  const { taxCents } = invoiceTotals(lines, inv.taxPercent);
  return {
    id: inv.id, number: inv.number, label: invoiceLabel(inv.number), status: inv.status, issueDate: inv.issueDate, dueDate: inv.dueDate, currency: inv.currency,
    subtotalCents: inv.subtotalCents, taxPercent: inv.taxPercent, taxCents, totalCents: inv.totalCents, notes: inv.notes, periodStart: inv.periodStart, periodEnd: inv.periodEnd,
    sentAt: inv.sentAt?.toISOString() ?? null, paidAt: inv.paidAt?.toISOString() ?? null, publicToken: inv.publicToken,
    workspaceName: org?.name ?? "", client, lines,
  };
}

export type InvoiceDetail = Awaited<ReturnType<typeof invoiceDetail>>;

export async function getInvoice(conn: DB, actorId: string, organizationId: string, invoiceId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const inv = await invoiceInOrg(conn, organizationId, invoiceId);
  const [time] = await conn
    .select({ entries: sql<number>`count(*)::int`, minutes: sql<number>`coalesce(sum(${timeEntries.minutes}), 0)::int` })
    .from(timeEntries)
    .where(and(eq(timeEntries.organizationId, organizationId), eq(timeEntries.invoiceId, inv.id)));
  return { ...(await invoiceDetail(conn, inv)), timeEntries: time?.entries ?? 0, timeMinutes: time?.minutes ?? 0 };
}

/** The client-facing invoice behind a public link (null for unknown tokens). */
export async function getPublicInvoice(conn: DB, token: string) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return null;
  const [inv] = await conn.select().from(invoices).where(eq(invoices.publicToken, token)).limit(1);
  if (!inv) return null;
  const detail = await invoiceDetail(conn, inv);
  // The token is the client's view: nothing internal (project ids, token itself) leaves.
  return { ...detail, publicToken: undefined, lines: detail.lines.map(({ projectId: _p, ...l }) => l) };
}

/** Whether the actor can manage money here (UI hint; the server checks every call). */
export async function canManageMoney(conn: DB, actorId: string, organizationId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  return isAdminRole(role);
}
