import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB, DbOrTx } from "@/db";
import { auditLogs, boardColumns, projects, retroItems, retroVotes, retros, sprints, tasks, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";
import { isAdminRole } from "@/lib/rbac-shared";
import { createTask } from "./tasks";

/**
 * Retrospectives. Phases run collecting → voting → done:
 *  - collecting: everyone adds cards (and edits/deletes their own)
 *  - voting: each person has `votesPerPerson` votes across the retro (one per card)
 *  - done: read-only, except turning action items into tasks
 * Anonymous retros hide who wrote each card (you still see your own).
 */

export const DEFAULT_COLUMNS = ["Went well", "To improve", "Action items"];
export const PHASES = ["collecting", "voting", "done"] as const;
export type RetroPhase = (typeof PHASES)[number];

async function findRetro(conn: DbOrTx, organizationId: string, retroId: string) {
  const [r] = await conn.select().from(retros).where(and(eq(retros.id, retroId), eq(retros.organizationId, organizationId))).limit(1);
  if (!r) throw new AppError("NOT_FOUND", "Retro not found");
  return r;
}

async function findItem(conn: DbOrTx, organizationId: string, itemId: string) {
  const [row] = await conn
    .select({ item: retroItems, retro: retros })
    .from(retroItems)
    .innerJoin(retros, eq(retros.id, retroItems.retroId))
    .where(and(eq(retroItems.id, itemId), eq(retroItems.organizationId, organizationId)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND", "Card not found");
  return row;
}

const retroInput = z.object({
  title: z.string().trim().min(1, "Give the retro a title").max(120),
  projectId: z.string().uuid().nullish(),
  sprintId: z.string().uuid().nullish(),
  columns: z.array(z.string().trim().min(1).max(40)).min(1).max(6).optional(),
  anonymous: z.boolean().optional(),
  votesPerPerson: z.number().int().min(1).max(20).optional(),
});

export async function createRetro(conn: DB, actorId: string, organizationId: string, raw: z.input<typeof retroInput>) {
  const input = retroInput.parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  let projectId = input.projectId ?? null;
  if (input.sprintId) {
    const [s] = await conn.select({ projectId: sprints.projectId }).from(sprints).where(and(eq(sprints.id, input.sprintId), eq(sprints.organizationId, organizationId))).limit(1);
    if (!s) throw new AppError("NOT_FOUND", "Sprint not found");
    if (projectId && projectId !== s.projectId) throw new AppError("VALIDATION", "That sprint belongs to another project");
    projectId = s.projectId;
  }
  if (projectId) {
    const [p] = await conn.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).limit(1);
    if (!p) throw new AppError("NOT_FOUND", "Project not found");
  }
  const columns = [...new Set(input.columns ?? DEFAULT_COLUMNS)];
  const [r] = await conn
    .insert(retros)
    .values({
      organizationId, title: input.title, projectId, sprintId: input.sprintId ?? null, columns,
      anonymous: input.anonymous ?? true, votesPerPerson: input.votesPerPerson ?? 5, createdById: actorId,
    })
    .returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "RETRO_CREATED", entityType: "retro", entityId: r!.id, metadata: { title: input.title } });
  return r!;
}

export async function listRetros(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const rows = await conn
    .select({
      r: retros,
      projectName: projects.name,
      projectKey: projects.key,
      sprintName: sprints.name,
      creatorName: users.name,
      cards: sql<number>`(select count(*)::int from retro_items ri where ri.retro_id = "retros"."id")`,
    })
    .from(retros)
    .leftJoin(projects, eq(projects.id, retros.projectId))
    .leftJoin(sprints, eq(sprints.id, retros.sprintId))
    .leftJoin(users, eq(users.id, retros.createdById))
    .where(eq(retros.organizationId, organizationId))
    .orderBy(desc(retros.createdAt));
  return rows.map(({ r, ...x }) => ({
    id: r.id, title: r.title, status: r.status, anonymous: r.anonymous, createdAt: r.createdAt.toISOString(),
    projectName: x.projectName, projectKey: x.projectKey, sprintName: x.sprintName, creatorName: x.creatorName, cards: Number(x.cards),
  }));
}

export type RetroBoard = Awaited<ReturnType<typeof getRetroBoard>>;

export async function getRetroBoard(conn: DB, actorId: string, organizationId: string, retroId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const r = await findRetro(conn, organizationId, retroId);
  const items = await conn
    .select({ item: retroItems, authorName: users.name, taskNumber: tasks.taskNumber, taskKey: projects.key })
    .from(retroItems)
    .leftJoin(users, eq(users.id, retroItems.authorId))
    .leftJoin(tasks, eq(tasks.id, retroItems.taskId))
    .leftJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(retroItems.retroId, retroId), eq(retroItems.organizationId, organizationId)))
    .orderBy(asc(retroItems.createdAt));
  const votes = items.length
    ? await conn.select({ itemId: retroVotes.itemId, userId: retroVotes.userId }).from(retroVotes).where(inArray(retroVotes.itemId, items.map((i) => i.item.id)))
    : [];
  const mine = new Set(votes.filter((v) => v.userId === actorId).map((v) => v.itemId));
  const [project] = r.projectId ? await conn.select({ name: projects.name, key: projects.key }).from(projects).where(eq(projects.id, r.projectId)).limit(1) : [];
  return {
    id: r.id, title: r.title, status: r.status as RetroPhase, columns: r.columns, anonymous: r.anonymous, votesPerPerson: r.votesPerPerson,
    projectId: r.projectId, project: project ?? null,
    canManage: isAdminRole(role) || r.createdById === actorId,
    canContribute: role !== "viewer" && role !== "guest",
    votesUsed: mine.size,
    votesLeft: Math.max(0, r.votesPerPerson - mine.size),
    items: items.map(({ item: i, authorName, taskNumber, taskKey }) => {
      const own = i.authorId === actorId;
      const showAuthor = own || !r.anonymous;
      return {
        id: i.id, column: i.column, body: i.body, mine: own,
        authorId: showAuthor ? i.authorId : null,
        authorName: showAuthor ? authorName : null,
        votes: votes.filter((v) => v.itemId === i.id).length,
        votedByMe: mine.has(i.id),
        taskId: i.taskId,
        taskRef: i.taskId && taskKey ? `${taskKey}-${taskNumber}` : null,
        createdAt: i.createdAt.toISOString(),
      };
    }),
  };
}

const bodySchema = z.string().trim().min(1, "Write something on the card").max(500);

export async function addRetroItem(conn: DB, actorId: string, organizationId: string, retroId: string, raw: { column: string; body: string }) {
  const body = bodySchema.parse(raw.body);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const r = await findRetro(conn, organizationId, retroId);
  if (r.status !== "collecting") throw new AppError("VALIDATION", "Cards can only be added while the retro is collecting");
  if (!r.columns.includes(raw.column)) throw new AppError("VALIDATION", "Unknown column");
  const [i] = await conn.insert(retroItems).values({ organizationId, retroId, column: raw.column, body, authorId: actorId }).returning();
  return i!;
}

export async function editRetroItem(conn: DB, actorId: string, organizationId: string, itemId: string, raw: { body?: string; column?: string }) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { item, retro } = await findItem(conn, organizationId, itemId);
  if (item.authorId !== actorId) throw new AppError("FORBIDDEN", "You can only edit your own cards");
  if (retro.status !== "collecting") throw new AppError("VALIDATION", "Cards can only be edited while the retro is collecting");
  if (raw.column !== undefined && !retro.columns.includes(raw.column)) throw new AppError("VALIDATION", "Unknown column");
  const [i] = await conn
    .update(retroItems)
    .set({ ...(raw.body !== undefined ? { body: bodySchema.parse(raw.body) } : {}), ...(raw.column !== undefined ? { column: raw.column } : {}) })
    .where(eq(retroItems.id, itemId))
    .returning();
  return i!;
}

/** Authors delete their own cards while collecting; the facilitator (creator/admin) can tidy up any card then. */
export async function deleteRetroItem(conn: DB, actorId: string, organizationId: string, itemId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "member", conn);
  const { item, retro } = await findItem(conn, organizationId, itemId);
  const facilitator = isAdminRole(role) || retro.createdById === actorId;
  if (item.authorId !== actorId && !facilitator) throw new AppError("FORBIDDEN", "You can only delete your own cards");
  if (retro.status !== "collecting") throw new AppError("VALIDATION", "Cards can only be deleted while the retro is collecting");
  await conn.delete(retroItems).where(eq(retroItems.id, itemId));
}

/** Move one step forward or back (collecting ⇄ voting ⇄ done). Creator or admin only. */
export async function setRetroPhase(conn: DB, actorId: string, organizationId: string, retroId: string, phase: RetroPhase) {
  const next = z.enum(PHASES).parse(phase);
  const role = await requireOrgPermission(actorId, organizationId, "member", conn);
  const r = await findRetro(conn, organizationId, retroId);
  if (!isAdminRole(role) && r.createdById !== actorId) throw new AppError("FORBIDDEN", "Only the retro's creator or an admin can change its phase");
  const step = PHASES.indexOf(next) - PHASES.indexOf(r.status as RetroPhase);
  if (step === 0) return r;
  if (Math.abs(step) !== 1) throw new AppError("VALIDATION", "Move through the phases one step at a time");
  const [u] = await conn.update(retros).set({ status: next }).where(eq(retros.id, retroId)).returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "RETRO_PHASE", entityType: "retro", entityId: retroId, metadata: { from: r.status, to: next } });
  return u!;
}

/** Vote / unvote a card (voting phase only, at most votesPerPerson per person per retro). */
export async function voteRetroItem(conn: DB, actorId: string, organizationId: string, itemId: string, on: boolean) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  return conn.transaction(async (tx) => {
    const { retro } = await findItem(tx, organizationId, itemId);
    if (retro.status !== "voting") throw new AppError("VALIDATION", "Voting isn't open");
    if (!on) {
      await tx.delete(retroVotes).where(and(eq(retroVotes.itemId, itemId), eq(retroVotes.userId, actorId)));
    } else {
      // Lock the retro row so two quick clicks can't exceed the limit.
      await tx.select({ id: retros.id }).from(retros).where(eq(retros.id, retro.id)).for("update");
      const [{ n }] = (await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(retroVotes)
        .innerJoin(retroItems, eq(retroItems.id, retroVotes.itemId))
        .where(and(eq(retroItems.retroId, retro.id), eq(retroVotes.userId, actorId)))) as [{ n: number }];
      const [already] = await tx.select({ id: retroVotes.itemId }).from(retroVotes).where(and(eq(retroVotes.itemId, itemId), eq(retroVotes.userId, actorId))).limit(1);
      if (!already) {
        if (Number(n) >= retro.votesPerPerson) throw new AppError("VALIDATION", `You've used all ${retro.votesPerPerson} votes`);
        await tx.insert(retroVotes).values({ organizationId, itemId, userId: actorId });
      }
    }
    const [{ used }] = (await tx
      .select({ used: sql<number>`count(*)::int` })
      .from(retroVotes)
      .innerJoin(retroItems, eq(retroItems.id, retroVotes.itemId))
      .where(and(eq(retroItems.retroId, retro.id), eq(retroVotes.userId, actorId)))) as [{ used: number }];
    return { votesLeft: Math.max(0, retro.votesPerPerson - Number(used)) };
  });
}

/** Turn a card (typically an action item) into a task in the first column of a project, and link it. */
export async function retroItemToTask(conn: DB, actorId: string, organizationId: string, itemId: string, projectId: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const { item, retro } = await findItem(conn, organizationId, itemId);
  if (item.taskId) throw new AppError("CONFLICT", "This card is already a task");
  const [col] = await conn
    .select({ id: boardColumns.id })
    .from(boardColumns)
    .where(and(eq(boardColumns.organizationId, organizationId), eq(boardColumns.projectId, projectId)))
    .orderBy(asc(boardColumns.position))
    .limit(1);
  if (!col) throw new AppError("NOT_FOUND", "Project not found");
  const title = item.body.replace(/\s+/g, " ").trim().slice(0, 200);
  const task = await createTask(conn, actorId, { organizationId, columnId: col.id, title, description: `From the retro "${retro.title}".` });
  await conn.update(retroItems).set({ taskId: task.id }).where(eq(retroItems.id, itemId));
  const [p] = await conn.select({ key: projects.key }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return { taskId: task.id, ref: `${p?.key}-${task.taskNumber}` };
}

export async function deleteRetro(conn: DB, actorId: string, organizationId: string, retroId: string) {
  const role = await requireOrgPermission(actorId, organizationId, "member", conn);
  const r = await findRetro(conn, organizationId, retroId);
  if (!isAdminRole(role) && r.createdById !== actorId) throw new AppError("FORBIDDEN", "Only the retro's creator or an admin can delete it");
  await conn.delete(retros).where(eq(retros.id, retroId));
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "RETRO_DELETED", entityType: "retro", entityId: retroId, metadata: { title: r.title } });
}
