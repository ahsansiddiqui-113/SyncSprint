import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { announcementDismissals, announcements, billingEvents, orgMembers, organizations, platformMetricsDaily, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { PLANS, billingState, isBillableRole, type PlanId } from "@/lib/billing-rules";
import { requirePlatformAdmin } from "./platform-admin";

/**
 * The owner growth dashboard (platform owner only): revenue and adoption KPIs, daily trend
 * snapshots written by the scheduler, plan mix, top customers, and in-app announcements.
 * Demo workspaces and demo users never count.
 */

const DAY = 86_400_000;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const cents = (n: number) => Math.round(n * 100);

/** Every real company with its monthly revenue and billing phase, as of `now` (mirrors listCompanies). */
async function companyRevenue(conn: DB, now: Date) {
  const orgs = await conn.select().from(organizations).where(eq(organizations.isDemo, false)).limit(10_000);
  const counts = orgs.length
    ? await conn
        .select({ organizationId: orgMembers.organizationId, role: orgMembers.role, n: sql<number>`count(*)::int` })
        .from(orgMembers)
        .groupBy(orgMembers.organizationId, orgMembers.role)
    : [];
  const billableBy = new Map<string, number>();
  for (const c of counts) if (isBillableRole(c.role)) billableBy.set(c.organizationId, (billableBy.get(c.organizationId) ?? 0) + c.n);
  return orgs.map((o) => {
    const state = billingState(o, now);
    const billable = billableBy.get(o.id) ?? 0;
    const monthly = ["payg", "team", "business"].includes(o.plan) && o.billingStatus !== "canceled" ? Math.max(PLANS[o.plan].minSeats, o.seatsPurchased ?? billable) * PLANS[o.plan].pricePerSeat : 0;
    const counted = state.access !== "locked" ? monthly : 0;
    return { id: o.id, name: o.name, slug: o.slug, plan: o.plan as PlanId, createdAt: o.createdAt, state, billable, mrrCents: cents(counted), paying: monthly > 0 && state.access === "full" };
  });
}

type Snapshot = { day: string; mrrCents: number; workspaces: number; paying: number; trialing: number; users: number; signups: number };

async function snapshot(conn: DB, now: Date): Promise<Snapshot> {
  const day = dayOf(now);
  const start = new Date(`${day}T00:00:00Z`);
  const rows = await companyRevenue(conn, now);
  const [u] = await conn
    .select({
      users: sql<number>`count(*)::int`,
      signups: sql<number>`count(*) filter (where ${users.createdAt} >= ${start.toISOString()}::timestamptz and ${users.createdAt} < ${new Date(start.getTime() + DAY).toISOString()}::timestamptz)::int`,
    })
    .from(users)
    .where(and(eq(users.isDemo, false), lt(users.createdAt, new Date(start.getTime() + DAY))));
  return {
    day,
    mrrCents: rows.reduce((s, r) => s + r.mrrCents, 0),
    workspaces: rows.filter((r) => r.createdAt < new Date(start.getTime() + DAY)).length,
    paying: rows.filter((r) => r.paying).length,
    trialing: rows.filter((r) => r.state.phase === "trial").length,
    users: u?.users ?? 0,
    signups: u?.signups ?? 0,
  };
}

/** Scheduler job: write (or refresh) today's snapshot. Safe to run many times a day. */
export async function captureDailyMetrics(conn: DB, now = new Date()) {
  const s = await snapshot(conn, now);
  const { day, ...values } = s;
  await conn.insert(platformMetricsDaily).values(s).onConflictDoUpdate({ target: platformMetricsDaily.day, set: values });
  return s;
}

const CHURN = sql`(lower(${billingEvents.summary}) like '%subscription ended%' or lower(${billingEvents.summary}) like '%canceled immediately%' or ${billingEvents.type} = 'platform.cancel_now')`;

export async function growthOverview(conn: DB, adminId: string, rawDays = 30, now = new Date()) {
  await requirePlatformAdmin(conn, adminId);
  const days = [30, 90, 365].includes(rawDays) ? rawDays : 30;
  const today = dayOf(now);
  const startDay = dayOf(new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * DAY));
  const startAt = new Date(`${startDay}T00:00:00Z`);

  const rows = await companyRevenue(conn, now);
  const mrrCents = rows.reduce((s, r) => s + r.mrrCents, 0);
  const cohort = rows.filter((r) => r.createdAt >= startAt);
  const converted = cohort.filter((r) => r.paying).length;
  const [signups] = await conn
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.isDemo, false), gte(users.createdAt, startAt)));
  const realIds = rows.map((r) => r.id);
  const churnRows = realIds.length
    ? await conn
        .selectDistinct({ organizationId: billingEvents.organizationId })
        .from(billingEvents)
        .where(and(gte(billingEvents.createdAt, startAt), inArray(billingEvents.organizationId, realIds), CHURN))
    : [];

  const stored = await conn
    .select()
    .from(platformMetricsDaily)
    .where(gte(platformMetricsDaily.day, startDay))
    .orderBy(asc(platformMetricsDaily.day));
  const series: Snapshot[] = stored.map((s) => ({ day: String(s.day), mrrCents: s.mrrCents, workspaces: s.workspaces, paying: s.paying, trialing: s.trialing, users: s.users, signups: s.signups }));
  if (!series.some((s) => s.day === today)) series.push(await snapshot(conn, now));

  const mix = new Map<PlanId, { plan: PlanId; name: string; workspaces: number; mrrCents: number }>();
  for (const r of rows) {
    const m = mix.get(r.plan) ?? { plan: r.plan, name: PLANS[r.plan].name, workspaces: 0, mrrCents: 0 };
    m.workspaces++;
    m.mrrCents += r.mrrCents;
    mix.set(r.plan, m);
  }

  return {
    days,
    range: { from: startDay, to: today },
    kpis: {
      mrrCents,
      arrCents: mrrCents * 12,
      paying: rows.filter((r) => r.paying).length,
      trialing: rows.filter((r) => r.state.phase === "trial").length,
      workspaces: rows.length,
      newWorkspaces: cohort.length,
      signups: signups?.n ?? 0,
      /** Of the workspaces created in the period, the share now paying (null when none were created). */
      trialConversion: cohort.length ? Math.round((converted / cohort.length) * 1000) / 10 : null,
      converted,
      churned: churnRows.length,
    },
    series,
    planMix: [...mix.values()].sort((a, b) => b.mrrCents - a.mrrCents || b.workspaces - a.workspaces),
    topWorkspaces: rows
      .filter((r) => r.mrrCents > 0)
      .sort((a, b) => b.mrrCents - a.mrrCents)
      .slice(0, 10)
      .map((r) => ({ id: r.id, name: r.name, slug: r.slug, plan: r.plan, planName: PLANS[r.plan].name, seats: r.billable, mrrCents: r.mrrCents, phase: r.state.phase })),
  };
}

/* ------------------------------- announcements ------------------------------- */

const LEVELS = ["info", "new", "warning"] as const;
const AUDIENCES = ["all", "admins"] as const;
const linkSchema = z
  .string()
  .trim()
  .max(300)
  .refine((v) => /^https?:\/\/[^\s]+$/i.test(v) || (/^\/[^/\\\s]/.test(v) || v === "/"), "Use a full https:// link or a path starting with /");

const announcementSchema = z.object({
  title: z.string().trim().min(1, "Give it a title").max(120),
  body: z.string().trim().min(1, "Write a message").max(1000),
  level: z.enum(LEVELS).default("info"),
  audience: z.enum(AUDIENCES).default("all"),
  linkUrl: z.union([linkSchema, z.literal("")]).nullish(),
  startsAt: z.coerce.date().nullish(),
  endsAt: z.coerce.date().nullish(),
});
export type AnnouncementInput = z.input<typeof announcementSchema>;

function checkWindow(startsAt: Date | null | undefined, endsAt: Date | null | undefined) {
  if (startsAt && endsAt && endsAt <= startsAt) throw new AppError("VALIDATION", "The end must be after the start");
}

export async function listAnnouncements(conn: DB, adminId: string) {
  await requirePlatformAdmin(conn, adminId);
  const rows = await conn
    .select({
      a: announcements,
      dismissals: sql<number>`(select count(*)::int from ${announcementDismissals} d where d.announcement_id = ${announcements.id})`,
    })
    .from(announcements)
    .orderBy(desc(announcements.startsAt))
    .limit(200);
  return rows.map(({ a, dismissals }) => ({ ...a, dismissals }));
}

export async function createAnnouncement(conn: DB, adminId: string, raw: AnnouncementInput) {
  const input = announcementSchema.parse(raw);
  await requirePlatformAdmin(conn, adminId);
  checkWindow(input.startsAt, input.endsAt);
  const [a] = await conn
    .insert(announcements)
    .values({
      title: input.title, body: input.body, level: input.level, audience: input.audience, linkUrl: input.linkUrl || null,
      startsAt: input.startsAt ?? new Date(), endsAt: input.endsAt ?? null, createdById: adminId,
    })
    .returning();
  return a!;
}

export async function updateAnnouncement(conn: DB, adminId: string, id: string, raw: Partial<AnnouncementInput>) {
  const input = announcementSchema.partial().parse(raw);
  await requirePlatformAdmin(conn, adminId);
  const [cur] = await conn.select().from(announcements).where(eq(announcements.id, z.string().uuid().parse(id))).limit(1);
  if (!cur) throw new AppError("NOT_FOUND", "Announcement not found");
  const startsAt = input.startsAt === undefined ? cur.startsAt : (input.startsAt ?? cur.startsAt);
  const endsAt = input.endsAt === undefined ? cur.endsAt : input.endsAt;
  checkWindow(startsAt, endsAt);
  const [a] = await conn
    .update(announcements)
    .set({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.body !== undefined && { body: input.body }),
      ...(input.level !== undefined && { level: input.level }),
      ...(input.audience !== undefined && { audience: input.audience }),
      ...(input.linkUrl !== undefined && { linkUrl: input.linkUrl || null }),
      startsAt,
      endsAt,
    })
    .where(eq(announcements.id, cur.id))
    .returning();
  return a!;
}

export async function endAnnouncement(conn: DB, adminId: string, id: string, now = new Date()) {
  await requirePlatformAdmin(conn, adminId);
  const [a] = await conn.update(announcements).set({ endsAt: now }).where(eq(announcements.id, z.string().uuid().parse(id))).returning();
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found");
  return a;
}

export async function deleteAnnouncement(conn: DB, adminId: string, id: string) {
  await requirePlatformAdmin(conn, adminId);
  const [a] = await conn.delete(announcements).where(eq(announcements.id, z.string().uuid().parse(id))).returning({ id: announcements.id });
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found");
}

/** What this person should see now: started, not ended, not dismissed, audience respected. */
export async function liveAnnouncementsFor(conn: DB, userId: string, isOrgAdmin: boolean, now = new Date()) {
  const dismissed = conn.select({ id: announcementDismissals.announcementId }).from(announcementDismissals).where(eq(announcementDismissals.userId, userId));
  return conn
    .select({ id: announcements.id, title: announcements.title, body: announcements.body, level: announcements.level, linkUrl: announcements.linkUrl, startsAt: announcements.startsAt })
    .from(announcements)
    .where(and(
      lte(announcements.startsAt, now),
      or(isNull(announcements.endsAt), gt(announcements.endsAt, now)),
      isOrgAdmin ? undefined : eq(announcements.audience, "all"),
      notInArray(announcements.id, dismissed),
    ))
    .orderBy(desc(announcements.startsAt))
    .limit(5);
}

/** Is this person an admin or owner of the given workspace (or, without one, of any workspace)? */
export async function isWorkspaceAdmin(conn: DB, userId: string, organizationId?: string | null) {
  const [m] = await conn
    .select({ role: orgMembers.role })
    .from(orgMembers)
    .where(and(eq(orgMembers.userId, userId), inArray(orgMembers.role, ["owner", "admin"]), organizationId ? eq(orgMembers.organizationId, organizationId) : undefined))
    .limit(1);
  return !!m;
}

export async function dismissAnnouncement(conn: DB, userId: string, id: string) {
  const announcementId = z.string().uuid().parse(id);
  const [a] = await conn.select({ id: announcements.id }).from(announcements).where(eq(announcements.id, announcementId)).limit(1);
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found");
  await conn.insert(announcementDismissals).values({ announcementId, userId }).onConflictDoNothing();
}
