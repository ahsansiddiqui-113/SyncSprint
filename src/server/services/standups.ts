import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import type { DB, DbOrTx } from "@/db";
import { auditLogs, orgMembers, organizations, standupEntries, standups, teamMembers, teams, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { isAdminRole } from "@/lib/rbac-shared";
import { addDays } from "@/lib/dates";
import { resolveToday } from "./capacity";

/**
 * Async stand-ups. A stand-up has questions and runs on some ISO weekdays (1 = Monday) for a
 * team, or for everyone in the workspace when it has no team. Each member answers once per day
 * (editable). Only people who can contribute (member role or higher) take part; viewers can read.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONTRIBUTOR_ROLES = ["owner", "admin", "member"] as const;

export const DEFAULT_QUESTIONS = ["What did you do yesterday?", "What will you do today?", "Anything in your way?"];

/** ISO weekday (1 = Monday .. 7 = Sunday) of a "YYYY-MM-DD" date. */
export function isoWeekday(date: string) {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export const runsOn = (s: { days: number[]; active: boolean }, date: string) => s.active && s.days.includes(isoWeekday(date));

type Member = { id: string; name: string; email: string; avatarUrl: string | null };

/** People taking part in each stand-up (team members, or every contributor when teamId is null). */
async function participants(conn: DbOrTx, organizationId: string, list: { id: string; teamId: string | null }[]) {
  const out = new Map<string, Member[]>();
  if (!list.length) return out;
  const everyone = await conn
    .select({ id: users.id, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(and(eq(orgMembers.organizationId, organizationId), inArray(orgMembers.role, [...CONTRIBUTOR_ROLES])))
    .orderBy(asc(users.name));
  const teamIds = [...new Set(list.map((s) => s.teamId).filter((t): t is string => !!t))];
  const links = teamIds.length
    ? await conn.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).where(and(eq(teamMembers.organizationId, organizationId), inArray(teamMembers.teamId, teamIds)))
    : [];
  for (const s of list) {
    if (!s.teamId) out.set(s.id, everyone);
    else {
      const ids = new Set(links.filter((l) => l.teamId === s.teamId).map((l) => l.userId));
      out.set(s.id, everyone.filter((m) => ids.has(m.id)));
    }
  }
  return out;
}

async function findStandup(conn: DbOrTx, organizationId: string, standupId: string) {
  const [s] = await conn.select().from(standups).where(and(eq(standups.id, standupId), eq(standups.organizationId, organizationId))).limit(1);
  if (!s) throw new AppError("NOT_FOUND", "Stand-up not found");
  return s;
}

/** Admins manage every stand-up; a team lead manages their team's. */
async function assertCanManage(conn: DbOrTx, actorId: string, organizationId: string, teamId: string | null) {
  const role = await requireOrgPermission(actorId, organizationId, "member", conn);
  if (isAdminRole(role)) return;
  if (teamId) {
    const [t] = await conn.select({ leadId: teams.leadId }).from(teams).where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId))).limit(1);
    if (t?.leadId === actorId) return;
  }
  throw new AppError("FORBIDDEN_REQUIRES_ADMIN", "Only admins or the team's lead can manage this stand-up");
}

async function assertTeam(conn: DbOrTx, organizationId: string, teamId: string | null | undefined) {
  if (!teamId) return;
  const [t] = await conn.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId))).limit(1);
  if (!t) throw new AppError("NOT_FOUND", "Group not found");
}

const standupInput = z.object({
  name: z.string().trim().min(1, "Name the stand-up").max(80),
  teamId: z.string().uuid().nullish(),
  questions: z.array(z.string().trim().min(1).max(200)).min(1, "Add at least one question").max(8).optional(),
  days: z.array(z.number().int().min(1).max(7)).min(1, "Pick at least one day").max(7).optional(),
  active: z.boolean().optional(),
});

export async function listStandups(conn: DB, actorId: string, organizationId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const rows = await conn
    .select({ s: standups, teamName: teams.name, teamLeadId: teams.leadId })
    .from(standups)
    .leftJoin(teams, eq(teams.id, standups.teamId))
    .where(eq(standups.organizationId, organizationId))
    .orderBy(asc(standups.name));
  const people = await participants(conn, organizationId, rows.map((r) => r.s));
  return rows.map(({ s, teamName, teamLeadId }) => {
    const members = people.get(s.id) ?? [];
    return {
      id: s.id, name: s.name, teamId: s.teamId, teamName, questions: s.questions, days: s.days, active: s.active,
      memberCount: members.length, isMember: members.some((m) => m.id === actorId),
      canManage: isAdminRole(role) || (!!s.teamId && teamLeadId === actorId),
    };
  });
}

export async function createStandup(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof standupInput>) {
  const input = standupInput.parse(raw);
  await assertTeam(conn, organizationId, input.teamId);
  await assertCanManage(conn, actorId, organizationId, input.teamId ?? null);
  const [s] = await conn
    .insert(standups)
    .values({
      organizationId, name: input.name, teamId: input.teamId ?? null, questions: input.questions ?? DEFAULT_QUESTIONS,
      days: [...new Set(input.days ?? [1, 2, 3, 4, 5])].sort(), active: input.active ?? true, createdById: actorId,
    })
    .returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "STANDUP_CREATED", entityType: "standup", entityId: s!.id, metadata: { name: input.name } });
  return s!;
}

export async function updateStandup(conn: DB, actorId: string, organizationId: string, standupId: string, raw: Partial<z.input<typeof standupInput>>) {
  const input = standupInput.partial().parse(raw);
  const current = await findStandup(conn, organizationId, standupId);
  await assertCanManage(conn, actorId, organizationId, current.teamId);
  if (input.teamId !== undefined && input.teamId !== current.teamId) {
    await assertTeam(conn, organizationId, input.teamId);
    await assertCanManage(conn, actorId, organizationId, input.teamId ?? null);
  }
  const [s] = await conn
    .update(standups)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.teamId !== undefined ? { teamId: input.teamId ?? null } : {}),
      ...(input.questions !== undefined ? { questions: input.questions } : {}),
      ...(input.days !== undefined ? { days: [...new Set(input.days)].sort() } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    })
    .where(and(eq(standups.id, standupId), eq(standups.organizationId, organizationId)))
    .returning();
  return s!;
}

export async function deleteStandup(conn: DB, actorId: string, organizationId: string, standupId: string) {
  const current = await findStandup(conn, organizationId, standupId);
  await assertCanManage(conn, actorId, organizationId, current.teamId);
  await conn.delete(standups).where(eq(standups.id, standupId));
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "STANDUP_DELETED", entityType: "standup", entityId: standupId, metadata: { name: current.name } });
}

/** Stand-ups the user takes part in that run today, with their entry (if any). */
export async function todayFor(conn: DB, actorId: string, organizationId: string, clientToday?: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const today = resolveToday(clientToday);
  const all = await conn.select().from(standups).where(and(eq(standups.organizationId, organizationId), eq(standups.active, true))).orderBy(asc(standups.name));
  const running = all.filter((s) => runsOn(s, today));
  const people = await participants(conn, organizationId, running);
  const mine = running.filter((s) => (people.get(s.id) ?? []).some((m) => m.id === actorId));
  const entries = mine.length
    ? await conn.select().from(standupEntries).where(and(eq(standupEntries.organizationId, organizationId), eq(standupEntries.userId, actorId), eq(standupEntries.date, today), inArray(standupEntries.standupId, mine.map((s) => s.id))))
    : [];
  return {
    date: today,
    standups: mine.map((s) => {
      const e = entries.find((x) => x.standupId === s.id);
      return {
        id: s.id, name: s.name, questions: s.questions,
        entry: e ? { answers: e.answers, blocked: e.blocked, mood: e.mood, answeredAt: e.createdAt.toISOString() } : null,
      };
    }),
  };
}

const entryInput = z.object({
  date: z.string().regex(DATE),
  answers: z.array(z.string().trim().max(2000)).max(8),
  blocked: z.boolean().default(false),
  mood: z.number().int().min(1).max(5).nullish(),
});

/** Submit or edit my entry for a date. Only participants; not more than a day ahead, not older than two weeks. */
export async function submitEntry(conn: DB, actorId: string, organizationId: string, standupId: string, raw: z.input<typeof entryInput>) {
  const input = entryInput.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const s = await findStandup(conn, organizationId, standupId);
  const people = await participants(conn, organizationId, [s]);
  if (!(people.get(s.id) ?? []).some((m) => m.id === actorId)) throw new AppError("FORBIDDEN", "You're not part of this stand-up");
  const today = resolveToday();
  if (input.date > addDays(today, 1) || input.date < addDays(today, -14)) throw new AppError("VALIDATION", "You can only answer for recent days");
  const answers = s.questions.map((_, i) => input.answers[i] ?? "");
  if (!answers.some((a) => a.trim())) throw new AppError("VALIDATION", "Answer at least one question");
  const [e] = await conn
    .insert(standupEntries)
    .values({ organizationId, standupId, userId: actorId, date: input.date, answers, blocked: input.blocked, mood: input.mood ?? null })
    .onConflictDoUpdate({
      target: [standupEntries.standupId, standupEntries.userId, standupEntries.date],
      set: { answers, blocked: input.blocked, mood: input.mood ?? null },
    })
    .returning();
  return e!;
}

/** Who answered, who's missing, blockers first, and the mood average for one day. */
export async function standupSummary(conn: DB, actorId: string, organizationId: string, standupId: string, date: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  if (!DATE.test(date)) throw new AppError("VALIDATION", "Pick a date");
  const s = await findStandup(conn, organizationId, standupId);
  const members = (await participants(conn, organizationId, [s])).get(s.id) ?? [];
  const rows = await conn
    .select({ e: standupEntries, name: users.name, avatarUrl: users.avatarUrl })
    .from(standupEntries)
    .innerJoin(users, eq(users.id, standupEntries.userId))
    .where(and(eq(standupEntries.organizationId, organizationId), eq(standupEntries.standupId, standupId), eq(standupEntries.date, date)))
    .orderBy(desc(standupEntries.blocked), asc(users.name));
  const answered = new Set(rows.map((r) => r.e.userId));
  const moods = rows.map((r) => r.e.mood).filter((m): m is number => typeof m === "number");
  const entries = rows.map((r) => ({
    userId: r.e.userId, name: r.name, avatarUrl: r.avatarUrl, answers: r.e.answers, blocked: r.e.blocked, mood: r.e.mood, answeredAt: r.e.createdAt.toISOString(),
  }));
  return {
    standup: { id: s.id, name: s.name, questions: s.questions, days: s.days },
    date,
    runs: runsOn(s, date),
    entries,
    blockers: entries.filter((e) => e.blocked),
    missing: members.filter((m) => !answered.has(m.id)).map((m) => ({ id: m.id, name: m.name, avatarUrl: m.avatarUrl })),
    memberCount: members.length,
    moodAverage: moods.length ? Math.round((moods.reduce((a, b) => a + b, 0) / moods.length) * 10) / 10 : null,
  };
}

/** Recent days the stand-up ran: answered / members, blockers, mood. */
export async function standupHistory(conn: DB, actorId: string, organizationId: string, standupId: string, days = 14, clientToday?: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const s = await findStandup(conn, organizationId, standupId);
  const members = (await participants(conn, organizationId, [s])).get(s.id) ?? [];
  const today = resolveToday(clientToday);
  const from = addDays(today, -(Math.min(Math.max(days, 1), 60) - 1));
  const rows = await conn
    .select({ date: standupEntries.date, blocked: standupEntries.blocked, mood: standupEntries.mood })
    .from(standupEntries)
    .where(and(eq(standupEntries.standupId, standupId), eq(standupEntries.organizationId, organizationId), gte(standupEntries.date, from), lte(standupEntries.date, today)));
  const out: { date: string; answered: number; members: number; blocked: number; moodAverage: number | null }[] = [];
  for (let d = today; d >= from; d = addDays(d, -1)) {
    const day = rows.filter((r) => r.date === d);
    if (!runsOn({ ...s, active: true }, d) && !day.length) continue;
    const moods = day.map((r) => r.mood).filter((m): m is number => typeof m === "number");
    out.push({
      date: d, answered: day.length, members: members.length, blocked: day.filter((r) => r.blocked).length,
      moodAverage: moods.length ? Math.round((moods.reduce((a, b) => a + b, 0) / moods.length) * 10) / 10 : null,
    });
  }
  return out;
}

/**
 * For the scheduler: everyone who hasn't answered an active stand-up that runs on `now`'s
 * (UTC) date. No permission check (system job); demo and suspended workspaces are skipped.
 */
export async function standupReminders(conn: DbOrTx, now: Date) {
  const date = now.toISOString().slice(0, 10);
  const rows = await conn
    .select({ s: standups })
    .from(standups)
    .innerJoin(organizations, eq(organizations.id, standups.organizationId))
    .where(and(eq(standups.active, true), eq(organizations.isDemo, false)));
  const running = rows.map((r) => r.s).filter((s) => runsOn(s, date));
  const out: { userId: string; email: string; name: string; standupId: string; standupName: string; organizationId: string }[] = [];
  const byOrg = new Map<string, typeof running>();
  for (const s of running) byOrg.set(s.organizationId, [...(byOrg.get(s.organizationId) ?? []), s]);
  for (const [orgId, list] of byOrg) {
    const people = await participants(conn, orgId, list);
    const done = await conn
      .select({ standupId: standupEntries.standupId, userId: standupEntries.userId })
      .from(standupEntries)
      .where(and(eq(standupEntries.organizationId, orgId), eq(standupEntries.date, date), inArray(standupEntries.standupId, list.map((s) => s.id))));
    const answered = new Set(done.map((d) => `${d.standupId}:${d.userId}`));
    for (const s of list) {
      for (const m of people.get(s.id) ?? []) {
        if (!answered.has(`${s.id}:${m.id}`)) out.push({ userId: m.id, email: m.email, name: m.name, standupId: s.id, standupName: s.name, organizationId: orgId });
      }
    }
  }
  return out;
}
