import { and, asc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB, DbOrTx } from "@/db";
import { auditLogs, clientContacts, clients, invoices, projects, tasks, timeEntries } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { isAdminRole } from "@/lib/rbac-shared";
import { startOfMonth, toUTC } from "@/lib/dates";
import { groupEntries, orgCurrency, ratesFor, today, unbilledEntries } from "@/server/services/invoicing";

/**
 * Clients (CRM-lite): the companies a workspace does work for. Admins manage clients,
 * contacts and which projects belong to whom; members can look them up. Money figures
 * (rates, unbilled amounts, invoice totals) are only returned to admins.
 */

const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

const clientSchema = z.object({
  name: z.string().trim().min(1, "Give the client a name").max(120),
  email: z.string().trim().email("Enter a valid email").max(255).nullish().or(z.literal("")).transform((v) => (v ? v : null)),
  phone: optionalText(40),
  website: optionalText(200),
  address: optionalText(500),
  notes: optionalText(5000),
  defaultRateCents: z.number().int().min(0).max(100_000_000).nullish(),
});

async function audit(conn: DbOrTx, organizationId: string, actorId: string, action: string, entityId: string, metadata: Record<string, unknown> = {}) {
  await conn.insert(auditLogs).values({ organizationId, actorId, action, entityType: "client", entityId, metadata });
}

async function clientInOrg(conn: DbOrTx, organizationId: string, clientId: string) {
  const [c] = await conn.select().from(clients).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).limit(1);
  if (!c) throw new AppError("NOT_FOUND", "Client not found");
  return c;
}

function uniqueName(err: unknown): never {
  const msg = String((err as { message?: string })?.message ?? "") + String((err as { cause?: { message?: string } })?.cause?.message ?? "");
  if (/clients_org_name_idx|unique/i.test(msg)) throw new AppError("CONFLICT", "A client with that name already exists");
  throw err;
}

export async function listClients(conn: DB, actorId: string, organizationId: string, opts: { includeArchived?: boolean } = {}) {
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const admin = isAdminRole(role);
  const rows = await conn
    .select({
      id: clients.id, name: clients.name, email: clients.email, phone: clients.phone, website: clients.website, archived: clients.archived, defaultRateCents: clients.defaultRateCents,
      projectCount: sql<number>`(select count(*)::int from projects p where p.client_id = "clients"."id")`,
      contactCount: sql<number>`(select count(*)::int from client_contacts cc where cc.client_id = "clients"."id")`,
      outstandingCents: sql<number>`(select coalesce(sum(i.total_cents), 0)::int from invoices i where i.client_id = "clients"."id" and i.status = 'sent')`,
    })
    .from(clients)
    .where(and(eq(clients.organizationId, organizationId), ...(opts.includeArchived ? [] : [eq(clients.archived, false)])))
    .orderBy(asc(clients.archived), asc(clients.name));
  return rows.map((r) => ({ ...r, defaultRateCents: admin ? r.defaultRateCents : null, outstandingCents: admin ? r.outstandingCents : null }));
}

export async function createClient(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof clientSchema>) {
  const input = clientSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  try {
    const [c] = await conn.insert(clients).values({ organizationId, ...input, defaultRateCents: input.defaultRateCents ?? null, createdById: actorId }).returning();
    await audit(conn, organizationId, actorId, "CLIENT_CREATED", c!.id, { name: c!.name });
    return c!;
  } catch (err) {
    uniqueName(err);
  }
}

export async function updateClient(conn: DB, actorId: string, organizationId: string, clientId: string, raw: Partial<z.input<typeof clientSchema>>) {
  const input = clientSchema.partial().parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await clientInOrg(conn, organizationId, clientId);
  const patch = Object.fromEntries(Object.entries(input).filter(([k]) => k in raw));
  try {
    const [c] = await conn.update(clients).set(patch).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).returning();
    await audit(conn, organizationId, actorId, "CLIENT_UPDATED", clientId, { fields: Object.keys(patch) });
    return c!;
  } catch (err) {
    uniqueName(err);
  }
}

export async function setClientArchived(conn: DB, actorId: string, organizationId: string, clientId: string, archived: boolean) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const [c] = await conn.update(clients).set({ archived }).where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId))).returning();
  if (!c) throw new AppError("NOT_FOUND", "Client not found");
  await audit(conn, organizationId, actorId, archived ? "CLIENT_ARCHIVED" : "CLIENT_RESTORED", clientId, { name: c.name });
  return c;
}

/** Deleting is only allowed while nothing was invoiced to the client (otherwise archive). */
export async function deleteClient(conn: DB, actorId: string, organizationId: string, clientId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const c = await clientInOrg(conn, organizationId, clientId);
  const [inv] = await conn.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.organizationId, organizationId), eq(invoices.clientId, clientId))).limit(1);
  if (inv) throw new AppError("CONFLICT", "This client has invoices. Archive it instead.");
  await conn.delete(clients).where(eq(clients.id, clientId));
  await audit(conn, organizationId, actorId, "CLIENT_DELETED", clientId, { name: c.name });
}

/* --------------------------------- contacts --------------------------------- */

const contactSchema = z.object({
  name: z.string().trim().min(1, "Give the contact a name").max(120),
  email: z.string().trim().email("Enter a valid email").max(255).nullish().or(z.literal("")).transform((v) => (v ? v : null)),
  phone: optionalText(40),
  title: optionalText(80),
});

export async function addContact(conn: DB, actorId: string, organizationId: string, clientId: string, raw: z.input<typeof contactSchema>) {
  const input = contactSchema.parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await clientInOrg(conn, organizationId, clientId);
  const [c] = await conn.insert(clientContacts).values({ organizationId, clientId, ...input }).returning();
  await audit(conn, organizationId, actorId, "CLIENT_CONTACT_ADDED", clientId, { contact: input.name });
  return c!;
}

export async function updateContact(conn: DB, actorId: string, organizationId: string, contactId: string, raw: Partial<z.input<typeof contactSchema>>) {
  const input = contactSchema.partial().parse(raw);
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const patch = Object.fromEntries(Object.entries(input).filter(([k]) => k in raw));
  const [c] = await conn.update(clientContacts).set(patch).where(and(eq(clientContacts.id, contactId), eq(clientContacts.organizationId, organizationId))).returning();
  if (!c) throw new AppError("NOT_FOUND", "Contact not found");
  return c;
}

export async function deleteContact(conn: DB, actorId: string, organizationId: string, contactId: string) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  const [c] = await conn.delete(clientContacts).where(and(eq(clientContacts.id, contactId), eq(clientContacts.organizationId, organizationId))).returning();
  if (!c) throw new AppError("NOT_FOUND", "Contact not found");
  await audit(conn, organizationId, actorId, "CLIENT_CONTACT_REMOVED", c.clientId, { contact: c.name });
}

/* --------------------------------- projects --------------------------------- */

/** Link a project to a client, or unlink it (clientId null). */
export async function setProjectClient(conn: DB, actorId: string, organizationId: string, projectId: string, clientId: string | null) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  if (clientId) await clientInOrg(conn, organizationId, clientId);
  const [p] = await conn.update(projects).set({ clientId }).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).returning({ id: projects.id, name: projects.name });
  if (!p) throw new AppError("NOT_FOUND", "Project not found");
  await audit(conn, organizationId, actorId, clientId ? "CLIENT_PROJECT_LINKED" : "CLIENT_PROJECT_UNLINKED", clientId ?? projectId, { projectId, project: p.name });
  return p;
}

/** Every project in the workspace with its client (for the link picker). */
export async function listProjectsWithClients(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  return conn
    .select({ id: projects.id, name: projects.name, key: projects.key, clientId: projects.clientId, clientName: clients.name })
    .from(projects)
    .leftJoin(clients, eq(clients.id, projects.clientId))
    .where(eq(projects.organizationId, organizationId))
    .orderBy(asc(projects.name));
}

/* --------------------------------- overview --------------------------------- */

export async function getClientOverview(conn: DB, actorId: string, organizationId: string, clientId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const admin = isAdminRole(role);
  const client = await clientInOrg(conn, organizationId, clientId);
  const contacts = await conn.select().from(clientContacts).where(and(eq(clientContacts.organizationId, organizationId), eq(clientContacts.clientId, clientId))).orderBy(asc(clientContacts.name));
  const projectRows = await conn.select({ id: projects.id, name: projects.name, key: projects.key }).from(projects).where(and(eq(projects.organizationId, organizationId), eq(projects.clientId, clientId))).orderBy(asc(projects.name));
  const projectIds = projectRows.map((p) => p.id);

  const monthStart = toUTC(startOfMonth(today()));
  const perProject = projectIds.length
    ? await conn
        .select({
          projectId: tasks.projectId,
          allMinutes: sql<number>`coalesce(sum(${timeEntries.minutes}), 0)::int`,
          monthMinutes: sql<number>`coalesce(sum(${timeEntries.minutes}) filter (where ${gte(timeEntries.startedAt, monthStart)}), 0)::int`,
        })
        .from(timeEntries)
        .innerJoin(tasks, eq(tasks.id, timeEntries.taskId))
        .where(and(eq(timeEntries.organizationId, organizationId), inArray(tasks.projectId, projectIds), isNotNull(timeEntries.endedAt)))
        .groupBy(tasks.projectId)
    : [];
  const minutesBy = new Map(perProject.map((r) => [r.projectId, r]));
  const hoursAll = perProject.reduce((s, r) => s + r.allMinutes, 0) / 60;
  const hoursMonth = perProject.reduce((s, r) => s + r.monthMinutes, 0) / 60;

  let money: null | {
    currency: string; unbilledCents: number; unbilledMinutes: number; invoicedCents: number; paidCents: number; outstandingCents: number;
    invoices: { id: string; number: number; status: string; issueDate: string; dueDate: string | null; totalCents: number }[];
  } = null;
  if (admin) {
    const entries = await unbilledEntries(conn, organizationId, clientId);
    const lines = groupEntries(entries, await ratesFor(conn, organizationId), client.defaultRateCents, "project");
    const invs = await conn
      .select({ id: invoices.id, number: invoices.number, status: invoices.status, issueDate: invoices.issueDate, dueDate: invoices.dueDate, totalCents: invoices.totalCents })
      .from(invoices)
      .where(and(eq(invoices.organizationId, organizationId), eq(invoices.clientId, clientId)))
      .orderBy(sql`${invoices.number} desc`);
    const live = invs.filter((i) => i.status !== "void");
    money = {
      currency: await orgCurrency(conn, organizationId),
      unbilledCents: lines.reduce((s, l) => s + l.amountCents, 0),
      unbilledMinutes: entries.reduce((s, e) => s + e.minutes, 0),
      invoicedCents: live.reduce((s, i) => s + i.totalCents, 0),
      paidCents: live.filter((i) => i.status === "paid").reduce((s, i) => s + i.totalCents, 0),
      outstandingCents: live.filter((i) => i.status === "sent").reduce((s, i) => s + i.totalCents, 0),
      invoices: invs,
    };
  }

  return {
    client: { ...client, defaultRateCents: admin ? client.defaultRateCents : null, createdAt: client.createdAt.toISOString() },
    contacts: contacts.map((c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, title: c.title })),
    projects: projectRows.map((p) => ({ ...p, hoursAll: (minutesBy.get(p.id)?.allMinutes ?? 0) / 60, hoursMonth: (minutesBy.get(p.id)?.monthMinutes ?? 0) / 60 })),
    hoursAll,
    hoursMonth,
    money,
    canManage: admin,
  };
}

export type ClientOverview = Awaited<ReturnType<typeof getClientOverview>>;
