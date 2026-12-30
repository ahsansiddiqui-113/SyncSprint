import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import {
  auditLogs, boardColumns, clients, deskMacros, deskMessages, deskTickets, desks, orgMembers, organizations, projects, tasks, users,
  type OrgRole,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { billingState } from "@/lib/billing-rules";
import { appBaseUrl } from "@/lib/base-url";
import { sendEmail } from "./outbound";
import { createTask } from "./tasks";

/**
 * Service desk: help desks with a public request portal (/help/<portalToken>), a shared agent
 * queue with SLA targets, internal notes, canned replies (macros) and escalation to a task.
 *  - Admins manage desks and macros.
 *  - Members (and up) work tickets; viewers can read the queue.
 *  - Requesters never sign in: their confirmation email carries a private follow-up link
 *    (/help/t/<accessToken>) that shows the public conversation only (never internal notes).
 * Every agent function checks the org permission first and then that the desk/ticket belongs to that org.
 */

export const TICKET_STATUSES = ["new", "open", "pending", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TicketPriority = (typeof PRIORITIES)[number];

const token = () => randomBytes(24).toString("base64url");
const MIN = 60_000;
const PORTAL_LIMIT = 5;
const PORTAL_WINDOW_MINS = 10;
const REPLY_LIMIT = 20;

/* ---------------------------------- SLA ---------------------------------- */

export type SlaState = "none" | "ok" | "due_soon" | "breached";

type SlaFields = {
  status: TicketStatus;
  createdAt: Date;
  firstResponseDueAt: Date | null;
  firstResponseAt: Date | null;
  resolveDueAt: Date | null;
  resolvedAt: Date | null;
};

/**
 * Where a ticket stands against its SLA targets.
 *  - Until the first agent reply, the first-response target counts; afterwards the resolution target.
 *  - "due_soon" = under 25% of the window left; "breached" = past due (or met late, once done).
 *  - Resolved/closed tickets report whether the targets were met.
 */
export function slaState(t: SlaFields, now: Date = new Date()): SlaState {
  const late = (due: Date | null, at: Date | null) => !!due && !!at && at.getTime() > due.getTime();
  if (t.status === "resolved" || t.status === "closed") {
    if (!t.firstResponseDueAt && !t.resolveDueAt) return "none";
    const resolvedAt = t.resolvedAt ?? now;
    if (late(t.resolveDueAt, resolvedAt) || late(t.firstResponseDueAt, t.firstResponseAt ?? (t.firstResponseDueAt ? resolvedAt : null))) return "breached";
    return "ok";
  }
  // A first response that came late stays a breach until the ticket is done.
  if (late(t.firstResponseDueAt, t.firstResponseAt)) return "breached";
  const due = !t.firstResponseAt && t.firstResponseDueAt ? t.firstResponseDueAt : t.resolveDueAt;
  if (!due) return "none";
  const left = due.getTime() - now.getTime();
  if (left <= 0) return "breached";
  const window = due.getTime() - t.createdAt.getTime();
  return window > 0 && left < window * 0.25 ? "due_soon" : "ok";
}

/** The deadline that currently matters (for display), or null. */
export function slaDueAt(t: SlaFields): Date | null {
  if (t.status === "resolved" || t.status === "closed") return null;
  return !t.firstResponseAt && t.firstResponseDueAt ? t.firstResponseDueAt : t.resolveDueAt;
}

/* --------------------------------- helpers -------------------------------- */

async function audit(conn: DB, organizationId: string, actorId: string | null, action: string, entityId: string, metadata: Record<string, unknown>) {
  await conn.insert(auditLogs).values({ organizationId, actorId, action, entityType: "desk_ticket", entityId, metadata });
}

async function deskInOrg(conn: DB, organizationId: string, deskId: string) {
  const [d] = await conn.select().from(desks).where(and(eq(desks.id, deskId), eq(desks.organizationId, organizationId))).limit(1);
  if (!d) throw new AppError("NOT_FOUND", "Desk not found");
  return d;
}

async function ticketInOrg(conn: DB, organizationId: string, ticketId: string) {
  const [row] = await conn
    .select({ ticket: deskTickets, desk: desks })
    .from(deskTickets)
    .innerJoin(desks, eq(desks.id, deskTickets.deskId))
    .where(and(eq(deskTickets.id, ticketId), eq(deskTickets.organizationId, organizationId)))
    .limit(1);
  // Another tenant's id looks exactly like a missing one.
  if (!row) throw new AppError("NOT_FOUND", "Ticket not found");
  return row;
}

async function assertProjectInOrg(conn: DB, organizationId: string, projectId: string | null | undefined) {
  if (!projectId) return;
  const [p] = await conn.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).limit(1);
  if (!p) throw new AppError("VALIDATION", "Pick a project from this workspace");
}

async function assertAgent(conn: DB, organizationId: string, userId: string | null | undefined) {
  if (!userId) return;
  const [m] = await conn
    .select({ role: orgMembers.role })
    .from(orgMembers)
    .where(and(eq(orgMembers.organizationId, organizationId), eq(orgMembers.userId, userId)))
    .limit(1);
  const ok: OrgRole[] = ["owner", "admin", "member"];
  if (!m || !ok.includes(m.role)) throw new AppError("VALIDATION", "Tickets can only be assigned to workspace members");
}

async function assertClientInOrg(conn: DB, organizationId: string, clientId: string | null | undefined) {
  if (!clientId) return;
  const [c] = await conn.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
  if (!c) throw new AppError("VALIDATION", "Pick a client from this workspace");
}

const ref = (key: string, n: number) => `${key}-${n}`;
const followUrl = (accessToken: string) => `${appBaseUrl()}/help/t/${accessToken}`;
const addMins = (d: Date, mins: number | null) => (mins ? new Date(d.getTime() + mins * MIN) : null);

/* ---------------------------------- desks ---------------------------------- */

const keySchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2,10}$/, "The key is 2–10 letters, like HELP"));
const slaMins = z.number().int().min(1, "SLA targets are at least a minute").max(60 * 24 * 90).nullish();

const deskSchema = z.object({
  name: z.string().trim().min(1, "Give the desk a name").max(120),
  key: keySchema,
  intro: z.string().trim().max(1000).nullish(),
  projectId: z.string().uuid().nullish(),
  firstResponseMins: slaMins,
  resolveMins: slaMins,
  portalEnabled: z.boolean().optional(),
});

export async function listDesks(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const rows = await conn
    .select({
      desk: desks,
      projectName: projects.name,
      openCount: sql<number>`(select count(*)::int from desk_tickets t where t.desk_id = "desks"."id" and t.status in ('new','open','pending'))`,
    })
    .from(desks)
    .leftJoin(projects, eq(projects.id, desks.projectId))
    .where(eq(desks.organizationId, organizationId))
    .orderBy(asc(desks.createdAt));
  return rows.map(({ desk, projectName, openCount }) => ({
    id: desk.id, name: desk.name, key: desk.key, intro: desk.intro, portalToken: desk.portalToken, portalEnabled: desk.portalEnabled,
    projectId: desk.projectId, projectName, firstResponseMins: desk.firstResponseMins, resolveMins: desk.resolveMins, openCount,
  }));
}

export async function createDesk(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof deskSchema>) {
  const input = deskSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await assertProjectInOrg(conn, organizationId, input.projectId);
  const [dupe] = await conn.select({ id: desks.id }).from(desks).where(and(eq(desks.organizationId, organizationId), eq(desks.key, input.key))).limit(1);
  if (dupe) throw new AppError("CONFLICT", `Another desk already uses the key ${input.key}`);
  const [d] = await conn
    .insert(desks)
    .values({
      organizationId, name: input.name, key: input.key, intro: input.intro ?? null, projectId: input.projectId ?? null,
      firstResponseMins: input.firstResponseMins ?? null, resolveMins: input.resolveMins ?? null, portalEnabled: input.portalEnabled ?? true,
      portalToken: token(), createdById: actorId,
    })
    .returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "DESK_CREATED", entityType: "desk", entityId: d!.id, metadata: { name: d!.name, key: d!.key } });
  return d!;
}

export async function updateDesk(conn: DB, actorId: string, organizationId: string, deskId: string, raw: Partial<z.input<typeof deskSchema>>) {
  const input = deskSchema.partial().parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await deskInOrg(conn, organizationId, deskId);
  await assertProjectInOrg(conn, organizationId, input.projectId);
  if (input.key) {
    const [dupe] = await conn.select({ id: desks.id }).from(desks).where(and(eq(desks.organizationId, organizationId), eq(desks.key, input.key))).limit(1);
    if (dupe && dupe.id !== deskId) throw new AppError("CONFLICT", `Another desk already uses the key ${input.key}`);
  }
  const set: Partial<typeof desks.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.key !== undefined) set.key = input.key;
  if (input.intro !== undefined) set.intro = input.intro ?? null;
  if (input.projectId !== undefined) set.projectId = input.projectId ?? null;
  if (input.firstResponseMins !== undefined) set.firstResponseMins = input.firstResponseMins ?? null;
  if (input.resolveMins !== undefined) set.resolveMins = input.resolveMins ?? null;
  if (input.portalEnabled !== undefined) set.portalEnabled = input.portalEnabled;
  if (!Object.keys(set).length) return deskInOrg(conn, organizationId, deskId);
  const [d] = await conn.update(desks).set(set).where(and(eq(desks.id, deskId), eq(desks.organizationId, organizationId))).returning();
  return d!;
}

/** New portal link (the old one stops working), e.g. after it leaked. */
export async function rotatePortalToken(conn: DB, actorId: string, organizationId: string, deskId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await deskInOrg(conn, organizationId, deskId);
  const [d] = await conn.update(desks).set({ portalToken: token() }).where(and(eq(desks.id, deskId), eq(desks.organizationId, organizationId))).returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "DESK_PORTAL_ROTATED", entityType: "desk", entityId: deskId, metadata: {} });
  return d!;
}

export async function deleteDesk(conn: DB, actorId: string, organizationId: string, deskId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const [d] = await conn.delete(desks).where(and(eq(desks.id, deskId), eq(desks.organizationId, organizationId))).returning({ name: desks.name, key: desks.key });
  if (!d) throw new AppError("NOT_FOUND", "Desk not found");
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "DESK_DELETED", entityType: "desk", entityId: deskId, metadata: d });
}

/* ------------------------------ public portal ------------------------------ */

async function portalDesk(conn: DB, portalToken: string) {
  if (!portalToken || portalToken.length > 40) return null;
  const [row] = await conn
    .select({ desk: desks, org: organizations })
    .from(desks)
    .innerJoin(organizations, eq(organizations.id, desks.organizationId))
    .where(eq(desks.portalToken, portalToken))
    .limit(1);
  if (!row || !row.desk.portalEnabled) return null;
  return row;
}

/** What the public request page shows; null for unknown or disabled portals (the page 404s). */
export async function getPortal(conn: DB, portalToken: string) {
  const row = await portalDesk(conn, portalToken);
  if (!row) return null;
  return { name: row.desk.name, intro: row.desk.intro, workspace: row.org.name, key: row.desk.key };
}

const requestSchema = z.object({
  name: z.string().trim().min(1, "Tell us your name").max(120),
  email: z.string().trim().toLowerCase().email("That email doesn't look right").max(255),
  subject: z.string().trim().min(1, "Add a short summary").max(200),
  body: z.string().trim().min(1, "Describe what you need").max(10_000),
  priority: z.enum(PRIORITIES).optional(),
});

async function mintTicket(
  conn: DB,
  desk: typeof desks.$inferSelect,
  input: { name: string; email: string; subject: string; body: string; priority: TicketPriority; channel: "portal" | "agent"; assigneeId?: string | null; clientId?: string | null },
  now: Date,
) {
  return conn.transaction(async (tx) => {
    // Atomic counter → HELP-1, HELP-2… without a MAX()+1 race.
    const [counter] = await tx
      .update(desks)
      .set({ ticketCounter: sql`${desks.ticketCounter} + 1` })
      .where(eq(desks.id, desk.id))
      .returning({ n: desks.ticketCounter });
    const [ticket] = await tx
      .insert(deskTickets)
      .values({
        organizationId: desk.organizationId, deskId: desk.id, number: counter!.n, subject: input.subject, priority: input.priority, channel: input.channel,
        requesterName: input.name, requesterEmail: input.email, accessToken: token(), assigneeId: input.assigneeId ?? null, clientId: input.clientId ?? null,
        firstResponseDueAt: addMins(now, desk.firstResponseMins), resolveDueAt: addMins(now, desk.resolveMins), lastActivityAt: now, createdAt: now,
      })
      .returning();
    await tx.insert(deskMessages).values({ organizationId: desk.organizationId, ticketId: ticket!.id, fromRequester: true, body: input.body, createdAt: now });
    return ticket!;
  });
}

async function sendConfirmation(conn: DB, desk: { key: string; name: string }, ticket: typeof deskTickets.$inferSelect, workspace: string) {
  const r = ref(desk.key, ticket.number);
  await sendEmail(conn, {
    to: ticket.requesterEmail,
    subject: `[${r}] We got your request: ${ticket.subject}`,
    text: [
      `Hi ${ticket.requesterName},`,
      "",
      `Thanks for contacting ${workspace} (${desk.name}). Your request is ${r}.`,
      "",
      "Follow it and reply here (no account needed):",
      followUrl(ticket.accessToken),
      "",
      "Keep this link private: anyone with it can see and reply to your request.",
    ].join("\n"),
  });
}

/** Public, no sign-in. Rate-limited per email per desk. */
export async function submitPortalRequest(conn: DB, portalToken: string, raw: z.input<typeof requestSchema>, now: Date = new Date()) {
  const row = await portalDesk(conn, portalToken);
  if (!row) throw new AppError("NOT_FOUND", "This help desk isn't available");
  if (billingState(row.org, now).access !== "full") throw new AppError("NOT_FOUND", "This help desk isn't accepting requests right now");
  const input = requestSchema.parse(raw);
  const [recent] = await conn
    .select({ n: sql<number>`count(*)::int` })
    .from(deskTickets)
    .where(and(eq(deskTickets.deskId, row.desk.id), eq(deskTickets.requesterEmail, input.email), gt(deskTickets.createdAt, new Date(now.getTime() - PORTAL_WINDOW_MINS * MIN))));
  if ((recent?.n ?? 0) >= PORTAL_LIMIT) throw new AppError("QUOTA_EXCEEDED", "You've sent several requests just now. Please wait a few minutes and try again.");

  const ticket = await mintTicket(conn, row.desk, { ...input, priority: input.priority ?? "medium", channel: "portal" }, now);
  await audit(conn, row.desk.organizationId, null, "DESK_TICKET_CREATED", ticket.id, { ref: ref(row.desk.key, ticket.number), channel: "portal" });
  await sendConfirmation(conn, row.desk, ticket, row.org.name);
  return { ref: ref(row.desk.key, ticket.number), ticketId: ticket.id, accessToken: ticket.accessToken };
}

/* ------------------------------ requester side ------------------------------ */

async function ticketByToken(conn: DB, accessToken: string) {
  if (!accessToken || accessToken.length > 40) return null;
  const [row] = await conn
    .select({ ticket: deskTickets, deskName: desks.name, deskKey: desks.key, orgName: organizations.name })
    .from(deskTickets)
    .innerJoin(desks, eq(desks.id, deskTickets.deskId))
    .innerJoin(organizations, eq(organizations.id, deskTickets.organizationId))
    .where(eq(deskTickets.accessToken, accessToken))
    .limit(1);
  return row ?? null;
}

/** The requester's view: public messages only, agents by name (never their email). Null = unknown link. */
export async function getRequesterTicket(conn: DB, accessToken: string) {
  const row = await ticketByToken(conn, accessToken);
  if (!row) return null;
  const msgs = await conn
    .select({ id: deskMessages.id, body: deskMessages.body, fromRequester: deskMessages.fromRequester, authorName: users.name, createdAt: deskMessages.createdAt })
    .from(deskMessages)
    .leftJoin(users, eq(users.id, deskMessages.authorId))
    .where(and(eq(deskMessages.ticketId, row.ticket.id), eq(deskMessages.internal, false)))
    .orderBy(asc(deskMessages.createdAt));
  const t = row.ticket;
  return {
    ref: ref(row.deskKey, t.number), subject: t.subject, status: t.status as TicketStatus, deskName: row.deskName, workspace: row.orgName,
    requesterName: t.requesterName, createdAt: t.createdAt,
    messages: msgs.map((m) => ({ id: m.id, body: m.body, fromRequester: m.fromRequester, authorName: m.fromRequester ? t.requesterName : m.authorName ?? row.orgName, createdAt: m.createdAt })),
  };
}

const bodySchema = z.string().trim().min(1, "Write a message first").max(10_000);

/** A requester reply reopens pending/resolved tickets; closed tickets refuse. */
export async function requesterReply(conn: DB, accessToken: string, rawBody: string, now: Date = new Date()) {
  const row = await ticketByToken(conn, accessToken);
  if (!row) throw new AppError("NOT_FOUND", "This request wasn't found");
  const body = bodySchema.parse(rawBody);
  const t = row.ticket;
  if (t.status === "closed") throw new AppError("CONFLICT", "This request is closed. Please open a new one.");
  const [recent] = await conn
    .select({ n: sql<number>`count(*)::int` })
    .from(deskMessages)
    .where(and(eq(deskMessages.ticketId, t.id), eq(deskMessages.fromRequester, true), gt(deskMessages.createdAt, new Date(now.getTime() - PORTAL_WINDOW_MINS * MIN))));
  if ((recent?.n ?? 0) >= REPLY_LIMIT) throw new AppError("QUOTA_EXCEEDED", "That's a lot of messages at once. Please wait a few minutes.");
  const status: TicketStatus = t.status === "pending" || t.status === "resolved" ? "open" : t.status;
  const [msg] = await conn.insert(deskMessages).values({ organizationId: t.organizationId, ticketId: t.id, fromRequester: true, body, createdAt: now }).returning();
  await conn
    .update(deskTickets)
    .set({ status, lastActivityAt: now, ...(status !== t.status ? { resolvedAt: null } : {}) })
    .where(eq(deskTickets.id, t.id));
  return { message: { id: msg!.id, body: msg!.body, fromRequester: true, authorName: t.requesterName, createdAt: msg!.createdAt }, status };
}

/* -------------------------------- agent queue -------------------------------- */

export type QueueFilter = {
  deskId?: string | null;
  status?: TicketStatus | "active" | "all";
  assignee?: "me" | "unassigned" | "all";
  q?: string | null;
};

export async function listQueue(conn: DB, actorId: string, organizationId: string, filter: QueueFilter = {}, now: Date = new Date()) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const base: SQL[] = [eq(deskTickets.organizationId, organizationId)];
  if (filter.deskId) base.push(eq(deskTickets.deskId, filter.deskId));
  if (filter.assignee === "me") base.push(eq(deskTickets.assigneeId, actorId));
  if (filter.assignee === "unassigned") base.push(isNull(deskTickets.assigneeId));
  const q = filter.q?.trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const num = /^(?:[a-z]{2,10}-)?(\d{1,9})$/i.exec(q)?.[1];
    const opts: SQL[] = [ilike(deskTickets.subject, like), ilike(deskTickets.requesterEmail, like), ilike(deskTickets.requesterName, like)];
    if (num) opts.push(eq(deskTickets.number, Number(num)));
    base.push(or(...opts)!);
  }

  const countRows = await conn
    .select({ status: deskTickets.status, n: sql<number>`count(*)::int` })
    .from(deskTickets)
    .where(and(...base))
    .groupBy(deskTickets.status);
  const counts = Object.fromEntries(TICKET_STATUSES.map((s) => [s, 0])) as Record<TicketStatus, number>;
  for (const r of countRows) counts[r.status as TicketStatus] = r.n;

  const where = [...base];
  const status = filter.status ?? "active";
  if (status === "active") where.push(inArray(deskTickets.status, ["new", "open", "pending"]));
  else if (status !== "all") where.push(eq(deskTickets.status, status));

  const rows = await conn
    .select({ t: deskTickets, deskKey: desks.key, deskName: desks.name, assigneeName: users.name })
    .from(deskTickets)
    .innerJoin(desks, eq(desks.id, deskTickets.deskId))
    .leftJoin(users, eq(users.id, deskTickets.assigneeId))
    .where(and(...where))
    .orderBy(desc(deskTickets.lastActivityAt))
    .limit(200);

  return {
    counts,
    tickets: rows.map(({ t, deskKey, deskName, assigneeName }) => ({
      id: t.id, ref: ref(deskKey, t.number), deskId: t.deskId, deskName, subject: t.subject, status: t.status as TicketStatus, priority: t.priority,
      requesterName: t.requesterName, requesterEmail: t.requesterEmail, assigneeId: t.assigneeId, assigneeName, lastActivityAt: t.lastActivityAt,
      createdAt: t.createdAt, sla: slaState({ ...t, status: t.status as TicketStatus }, now), slaDueAt: slaDueAt({ ...t, status: t.status as TicketStatus }),
    })),
  };
}

export async function getTicket(conn: DB, actorId: string, organizationId: string, ticketId: string, now: Date = new Date()) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const { ticket: t, desk } = await ticketInOrg(conn, organizationId, ticketId);
  const [msgs, assignee, client, task] = await Promise.all([
    conn
      .select({ id: deskMessages.id, body: deskMessages.body, fromRequester: deskMessages.fromRequester, internal: deskMessages.internal, authorId: deskMessages.authorId, authorName: users.name, createdAt: deskMessages.createdAt })
      .from(deskMessages)
      .leftJoin(users, eq(users.id, deskMessages.authorId))
      .where(eq(deskMessages.ticketId, t.id))
      .orderBy(asc(deskMessages.createdAt)),
    t.assigneeId ? conn.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, t.assigneeId)).limit(1).then((r) => r[0] ?? null) : null,
    t.clientId ? conn.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.id, t.clientId), eq(clients.organizationId, organizationId))).limit(1).then((r) => r[0] ?? null) : null,
    t.taskId
      ? conn
          .select({ id: tasks.id, number: tasks.taskNumber, key: projects.key })
          .from(tasks)
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(and(eq(tasks.id, t.taskId), eq(tasks.organizationId, organizationId)))
          .limit(1)
          .then((r) => (r[0] ? { id: r[0].id, ref: `${r[0].key}-${r[0].number}`, projectKey: r[0].key } : null))
      : null,
  ]);
  const st = t.status as TicketStatus;
  return {
    ticket: {
      id: t.id, ref: ref(desk.key, t.number), deskId: desk.id, deskName: desk.name, deskHasProject: !!desk.projectId, subject: t.subject, status: st, priority: t.priority,
      channel: t.channel, requesterName: t.requesterName, requesterEmail: t.requesterEmail, assignee, client, task,
      createdAt: t.createdAt, firstResponseAt: t.firstResponseAt, firstResponseDueAt: t.firstResponseDueAt, resolveDueAt: t.resolveDueAt, resolvedAt: t.resolvedAt,
      sla: slaState({ ...t, status: st }, now), slaDueAt: slaDueAt({ ...t, status: st }),
    },
    messages: msgs.map((m) => ({ ...m, authorName: m.fromRequester ? t.requesterName : m.authorName ?? "Former member" })),
  };
}

const replySchema = z.object({
  body: bodySchema,
  internal: z.boolean().default(false),
  status: z.enum(TICKET_STATUSES).optional(),
});

function statusPatch(prev: TicketStatus, next: TicketStatus, current: { resolvedAt: Date | null }, now: Date) {
  if (next === prev) return { status: next };
  if (next === "resolved" || next === "closed") return { status: next, resolvedAt: current.resolvedAt ?? now };
  return { status: next, resolvedAt: null };
}

/** Public reply (emailed to the requester) or internal note (never emailed, never shown to them). */
export async function replyToTicket(conn: DB, actorId: string, organizationId: string, ticketId: string, raw: z.input<typeof replySchema>, now: Date = new Date()) {
  const input = replySchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { ticket: t, desk } = await ticketInOrg(conn, organizationId, ticketId);
  const prev = t.status as TicketStatus;
  const next: TicketStatus = input.status ?? (!input.internal && prev === "new" ? "open" : prev);

  const [msg] = await conn
    .insert(deskMessages)
    .values({ organizationId, ticketId: t.id, authorId: actorId, internal: input.internal, body: input.body, createdAt: now })
    .returning();
  const firstResponse = !input.internal && !t.firstResponseAt;
  await conn
    .update(deskTickets)
    .set({ ...statusPatch(prev, next, t, now), lastActivityAt: now, ...(firstResponse ? { firstResponseAt: now } : {}) })
    .where(and(eq(deskTickets.id, t.id), eq(deskTickets.organizationId, organizationId)));

  if (!input.internal) {
    const [me] = await conn.select({ name: users.name }).from(users).where(eq(users.id, actorId)).limit(1);
    const r = ref(desk.key, t.number);
    await sendEmail(conn, {
      to: t.requesterEmail,
      subject: `[${r}] Re: ${t.subject}`,
      text: [
        input.body,
        "",
        `— ${me?.name ?? desk.name}, ${desk.name}`,
        "",
        next === "resolved" ? "We've marked this as resolved. Reply from the link below if you still need help." : "Reply or follow your request here:",
        followUrl(t.accessToken),
      ].join("\n"),
    });
  }
  if (next !== prev) await audit(conn, organizationId, actorId, "DESK_TICKET_STATUS", t.id, { from: prev, to: next });
  const [author] = await conn.select({ name: users.name }).from(users).where(eq(users.id, actorId)).limit(1);
  return {
    message: { id: msg!.id, body: msg!.body, fromRequester: false, internal: msg!.internal, authorId: actorId, authorName: author?.name ?? "", createdAt: msg!.createdAt },
    status: next,
  };
}

const updateSchema = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigneeId: z.string().uuid().nullish(),
  clientId: z.string().uuid().nullish(),
  subject: z.string().trim().min(1).max(200).optional(),
});

/** Assign, change status/priority/client. Resolving stamps resolvedAt; reopening clears it. */
export async function updateTicket(conn: DB, actorId: string, organizationId: string, ticketId: string, raw: z.input<typeof updateSchema>, now: Date = new Date()) {
  const input = updateSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { ticket: t } = await ticketInOrg(conn, organizationId, ticketId);
  if (input.assigneeId !== undefined) await assertAgent(conn, organizationId, input.assigneeId);
  if (input.clientId !== undefined) await assertClientInOrg(conn, organizationId, input.clientId);
  const prev = t.status as TicketStatus;
  const set: Partial<typeof deskTickets.$inferInsert> = {};
  if (input.status !== undefined) Object.assign(set, statusPatch(prev, input.status, t, now));
  if (input.priority !== undefined) set.priority = input.priority;
  if (input.assigneeId !== undefined) set.assigneeId = input.assigneeId ?? null;
  if (input.clientId !== undefined) set.clientId = input.clientId ?? null;
  if (input.subject !== undefined) set.subject = input.subject;
  if (!Object.keys(set).length) return t;
  const [u] = await conn.update(deskTickets).set(set).where(and(eq(deskTickets.id, t.id), eq(deskTickets.organizationId, organizationId))).returning();
  if (input.status !== undefined && input.status !== prev) await audit(conn, organizationId, actorId, "DESK_TICKET_STATUS", t.id, { from: prev, to: input.status });
  if (input.assigneeId !== undefined && (input.assigneeId ?? null) !== t.assigneeId) await audit(conn, organizationId, actorId, "DESK_TICKET_ASSIGNED", t.id, { assigneeId: input.assigneeId ?? null });
  return u!;
}

export const assignTicket = (conn: DB, actorId: string, organizationId: string, ticketId: string, assigneeId: string | null) =>
  updateTicket(conn, actorId, organizationId, ticketId, { assigneeId });

export const setTicketStatus = (conn: DB, actorId: string, organizationId: string, ticketId: string, status: TicketStatus, now: Date = new Date()) =>
  updateTicket(conn, actorId, organizationId, ticketId, { status }, now);

const agentTicketSchema = requestSchema.extend({
  deskId: z.string().uuid(),
  assigneeId: z.string().uuid().nullish(),
  clientId: z.string().uuid().nullish(),
  notify: z.boolean().default(true),
});

/** Log a request on someone's behalf (phone call, hallway, email). */
export async function createAgentTicket(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof agentTicketSchema>, now: Date = new Date()) {
  const input = agentTicketSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const desk = await deskInOrg(conn, organizationId, input.deskId);
  await assertAgent(conn, organizationId, input.assigneeId);
  await assertClientInOrg(conn, organizationId, input.clientId);
  const ticket = await mintTicket(conn, desk, { ...input, priority: input.priority ?? "medium", channel: "agent" }, now);
  await audit(conn, organizationId, actorId, "DESK_TICKET_CREATED", ticket.id, { ref: ref(desk.key, ticket.number), channel: "agent" });
  if (input.notify) {
    const [org] = await conn.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    await sendConfirmation(conn, desk, ticket, org?.name ?? desk.name);
  }
  return { id: ticket.id, ref: ref(desk.key, ticket.number) };
}

/** Escalate to the desk's project (first column) and link the task to the ticket. */
export async function createTaskFromTicket(conn: DB, actorId: string, organizationId: string, ticketId: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { ticket: t, desk } = await ticketInOrg(conn, organizationId, ticketId);
  if (t.taskId) {
    const [existing] = await conn.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, t.taskId)).limit(1);
    if (existing) throw new AppError("CONFLICT", "This ticket already has a task");
  }
  if (!desk.projectId) throw new AppError("VALIDATION", "Pick a project for this desk in Desk settings first");
  const [col] = await conn
    .select({ id: boardColumns.id })
    .from(boardColumns)
    .where(and(eq(boardColumns.projectId, desk.projectId), eq(boardColumns.organizationId, organizationId)))
    .orderBy(asc(boardColumns.position))
    .limit(1);
  if (!col) throw new AppError("VALIDATION", "The desk's project has no columns");
  const [first] = await conn
    .select({ body: deskMessages.body })
    .from(deskMessages)
    .where(and(eq(deskMessages.ticketId, t.id), eq(deskMessages.internal, false)))
    .orderBy(asc(deskMessages.createdAt))
    .limit(1);
  const [org] = await conn.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  const r = ref(desk.key, t.number);
  const description = [first?.body ?? "", `— From service desk ticket ${r} (${t.requesterName} <${t.requesterEmail}>)`, `${appBaseUrl()}/w/${org!.slug}/desk?t=${t.id}`]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 10_000);
  const task = await createTask(conn, actorId, {
    organizationId, columnId: col.id, title: `[${r}] ${t.subject}`.slice(0, 200), description, priority: t.priority, assigneeId: t.assigneeId,
  });
  await conn.update(deskTickets).set({ taskId: task.id }).where(eq(deskTickets.id, t.id));
  const [p] = await conn.select({ key: projects.key }).from(projects).where(eq(projects.id, task.projectId)).limit(1);
  const taskRef = `${p?.key ?? ""}-${task.taskNumber}`;
  await conn.insert(deskMessages).values({ organizationId, ticketId: t.id, authorId: actorId, internal: true, body: `Created task ${taskRef}.` });
  await audit(conn, organizationId, actorId, "DESK_TICKET_ESCALATED", t.id, { taskId: task.id, taskRef });
  return { task: { id: task.id, ref: taskRef, projectKey: p?.key ?? "" } };
}

/* ---------------------------------- macros ---------------------------------- */

const macroSchema = z.object({
  title: z.string().trim().min(1, "Give the macro a title").max(80),
  body: z.string().trim().min(1, "Write the reply text").max(10_000),
  deskId: z.string().uuid().nullish(),
});

/** Workspace-wide macros plus the desk's own (when deskId is given; all when omitted). */
export async function listMacros(conn: DB, actorId: string, organizationId: string, deskId?: string | null) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const where = [eq(deskMacros.organizationId, organizationId)];
  if (deskId) where.push(or(isNull(deskMacros.deskId), eq(deskMacros.deskId, deskId))!);
  return conn
    .select({ id: deskMacros.id, title: deskMacros.title, body: deskMacros.body, deskId: deskMacros.deskId })
    .from(deskMacros)
    .where(and(...where))
    .orderBy(asc(deskMacros.title));
}

export async function createMacro(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof macroSchema>) {
  const input = macroSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  if (input.deskId) await deskInOrg(conn, organizationId, input.deskId);
  const [m] = await conn.insert(deskMacros).values({ organizationId, title: input.title, body: input.body, deskId: input.deskId ?? null }).returning();
  return m!;
}

export async function updateMacro(conn: DB, actorId: string, organizationId: string, macroId: string, raw: Partial<z.input<typeof macroSchema>>) {
  const input = macroSchema.partial().parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  if (input.deskId) await deskInOrg(conn, organizationId, input.deskId);
  const set: Partial<typeof deskMacros.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.body !== undefined) set.body = input.body;
  if (input.deskId !== undefined) set.deskId = input.deskId ?? null;
  const [m] = await conn
    .update(deskMacros)
    .set(Object.keys(set).length ? set : { title: sql`${deskMacros.title}` })
    .where(and(eq(deskMacros.id, macroId), eq(deskMacros.organizationId, organizationId)))
    .returning();
  if (!m) throw new AppError("NOT_FOUND", "Macro not found");
  return m;
}

export async function deleteMacro(conn: DB, actorId: string, organizationId: string, macroId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const [m] = await conn.delete(deskMacros).where(and(eq(deskMacros.id, macroId), eq(deskMacros.organizationId, organizationId))).returning({ id: deskMacros.id });
  if (!m) throw new AppError("NOT_FOUND", "Macro not found");
}

/** Fill a macro's placeholders for a ticket: {{name}}, {{first_name}}, {{ref}}, {{subject}}, {{agent}}, {{desk}}. Returns text for the composer. */
export async function applyMacro(conn: DB, actorId: string, organizationId: string, ticketId: string, macroId: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { ticket: t, desk } = await ticketInOrg(conn, organizationId, ticketId);
  const [m] = await conn
    .select()
    .from(deskMacros)
    .where(and(eq(deskMacros.id, macroId), eq(deskMacros.organizationId, organizationId), or(isNull(deskMacros.deskId), eq(deskMacros.deskId, desk.id))))
    .limit(1);
  if (!m) throw new AppError("NOT_FOUND", "Macro not found");
  const [me] = await conn.select({ name: users.name }).from(users).where(eq(users.id, actorId)).limit(1);
  const vars: Record<string, string> = {
    name: t.requesterName, first_name: t.requesterName.split(/\s+/)[0] ?? t.requesterName, ref: ref(desk.key, t.number), subject: t.subject, agent: me?.name ?? "", desk: desk.name,
  };
  return { body: fillMacro(m.body, vars) };
}

export function fillMacro(body: string, vars: Record<string, string>) {
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, k: string) => vars[k.toLowerCase()] ?? whole);
}
