import { and, asc, desc, eq, ilike, inArray, isNotNull, max, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB, DbOrTx } from "@/db";
import { auditLogs, boardColumns, organizations, projects, releaseTasks, releases, tasks } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { requireOrgPermission } from "@/lib/rbac";

/**
 * Releases & changelog. A release is a named version of one project ("v2.3") with a set of
 * linked tasks. Progress = linked tasks in their project's last (done) column / linked tasks.
 * Notes are generated from the done tasks, grouped by work item type, then edited freely.
 * Released + published versions appear on the workspace's public changelog when it is on.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type WorkType = "epic" | "story" | "task" | "bug";
export type NoteTask = { ref: string; title: string; type: WorkType; done: boolean };

const GROUPS: { title: string; types: WorkType[] }[] = [
  { title: "New", types: ["epic", "story"] },
  { title: "Improvements", types: ["task"] },
  { title: "Fixes", types: ["bug"] },
];

/** Plain-text release notes: "## New / ## Improvements / ## Fixes" with "- KEY-n Title" bullets, done tasks only. */
export function generateNotes(release: { name: string; tasks: NoteTask[] }): string {
  const done = release.tasks.filter((t) => t.done);
  const blocks = GROUPS.map((g) => {
    const items = done.filter((t) => g.types.includes(t.type));
    if (!items.length) return null;
    return [`## ${g.title}`, ...items.map((t) => `- ${t.ref} ${t.title}`)].join("\n");
  }).filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : `No finished work in ${release.name} yet.`;
}

/** Done = in the highest-position column of the task's project. */
function lastColumns(conn: DbOrTx, organizationId: string) {
  return conn
    .select({ projectId: boardColumns.projectId, pos: max(boardColumns.position).as("pos") })
    .from(boardColumns)
    .where(eq(boardColumns.organizationId, organizationId))
    .groupBy(boardColumns.projectId)
    .as("last_col");
}

async function linkedTasks(conn: DbOrTx, organizationId: string, releaseIds: string[]) {
  if (!releaseIds.length) return [];
  const lastCol = lastColumns(conn, organizationId);
  return conn
    .select({
      releaseId: releaseTasks.releaseId,
      id: tasks.id,
      title: tasks.title,
      type: tasks.type,
      taskNumber: tasks.taskNumber,
      key: projects.key,
      status: boardColumns.title,
      done: sql<boolean>`${boardColumns.position} = ${lastCol.pos}`,
    })
    .from(releaseTasks)
    .innerJoin(tasks, eq(tasks.id, releaseTasks.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
    .innerJoin(lastCol, eq(lastCol.projectId, tasks.projectId))
    .where(and(eq(releaseTasks.organizationId, organizationId), inArray(releaseTasks.releaseId, releaseIds)))
    .orderBy(asc(tasks.taskNumber));
}

async function findRelease(conn: DbOrTx, organizationId: string, releaseId: string) {
  const [r] = await conn.select().from(releases).where(and(eq(releases.id, releaseId), eq(releases.organizationId, organizationId))).limit(1);
  if (!r) throw new AppError("NOT_FOUND", "Release not found");
  return r;
}

async function findProject(conn: DbOrTx, organizationId: string, projectId: string) {
  const [p] = await conn.select({ id: projects.id, key: projects.key, name: projects.name }).from(projects).where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId))).limit(1);
  if (!p) throw new AppError("NOT_FOUND", "Project not found");
  return p;
}

export type ReleaseSummary = Awaited<ReturnType<typeof listReleases>>[number];

export async function listReleases(conn: DB, actorId: string, organizationId: string, projectId?: string | null) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const rows = await conn
    .select({ release: releases, projectKey: projects.key, projectName: projects.name })
    .from(releases)
    .innerJoin(projects, eq(projects.id, releases.projectId))
    .where(and(eq(releases.organizationId, organizationId), projectId ? eq(releases.projectId, projectId) : undefined))
    .orderBy(asc(releases.status), desc(releases.releasedAt), asc(releases.targetDate), desc(releases.createdAt));
  const links = await linkedTasks(conn, organizationId, rows.map((r) => r.release.id));
  return rows.map(({ release: r, projectKey, projectName }) => {
    const mine = links.filter((l) => l.releaseId === r.id);
    const done = mine.filter((l) => l.done).length;
    return {
      id: r.id, name: r.name, projectId: r.projectId, projectKey, projectName, status: r.status, targetDate: r.targetDate,
      releasedAt: r.releasedAt?.toISOString() ?? null, published: r.published, done, total: mine.length,
      progress: mine.length ? done / mine.length : 0,
    };
  });
}

export async function getRelease(conn: DB, actorId: string, organizationId: string, releaseId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const r = await findRelease(conn, organizationId, releaseId);
  const project = await findProject(conn, organizationId, r.projectId);
  const items = (await linkedTasks(conn, organizationId, [r.id])).map((l) => ({
    id: l.id, ref: `${l.key}-${l.taskNumber}`, title: l.title, type: l.type, status: l.status, done: !!l.done,
  }));
  const done = items.filter((t) => t.done).length;
  return {
    id: r.id, name: r.name, status: r.status, targetDate: r.targetDate, releasedAt: r.releasedAt?.toISOString() ?? null,
    notes: r.notes, published: r.published, project, tasks: items, done, total: items.length,
    progress: items.length ? done / items.length : 0, unfinished: items.length - done,
  };
}

const releaseInput = z.object({
  name: z.string().trim().min(1, "Name the release, e.g. v2.4").max(60),
  targetDate: z.string().regex(DATE).nullish(),
  notes: z.string().max(20000).nullish(),
});

async function assertNameFree(conn: DbOrTx, projectId: string, name: string, exceptId?: string) {
  const clash = await conn
    .select({ id: releases.id })
    .from(releases)
    .where(and(eq(releases.projectId, projectId), sql`lower(${releases.name}) = ${name.toLowerCase()}`));
  if (clash.some((c) => c.id !== exceptId)) throw new AppError("CONFLICT", `There's already a release called ${name} in this project`);
}

export async function createRelease(conn: DB, actorId: string, organizationId: string, raw: { projectId: string } & z.input<typeof releaseInput>) {
  const input = releaseInput.extend({ projectId: z.string().uuid() }).parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  await findProject(conn, organizationId, input.projectId);
  await assertNameFree(conn, input.projectId, input.name);
  const [r] = await conn
    .insert(releases)
    .values({ organizationId, projectId: input.projectId, name: input.name, targetDate: input.targetDate ?? null, notes: input.notes ?? null, createdById: actorId })
    .returning();
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "RELEASE_CREATED", entityType: "release", entityId: r!.id, metadata: { name: input.name } });
  return r!;
}

export async function updateRelease(conn: DB, actorId: string, organizationId: string, releaseId: string, raw: Partial<z.input<typeof releaseInput>>) {
  const input = releaseInput.partial().parse(raw);
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const current = await findRelease(conn, organizationId, releaseId);
  if (input.name !== undefined) await assertNameFree(conn, current.projectId, input.name, releaseId);
  const [r] = await conn
    .update(releases)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.targetDate !== undefined ? { targetDate: input.targetDate ?? null } : {}),
      ...(input.notes !== undefined ? { notes: input.notes?.trim() ? input.notes : null } : {}),
    })
    .where(and(eq(releases.id, releaseId), eq(releases.organizationId, organizationId)))
    .returning();
  return r!;
}

export async function deleteRelease(conn: DB, actorId: string, organizationId: string, releaseId: string) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const [r] = await conn.delete(releases).where(and(eq(releases.id, releaseId), eq(releases.organizationId, organizationId))).returning({ name: releases.name });
  if (!r) throw new AppError("NOT_FOUND", "Release not found");
  await conn.insert(auditLogs).values({ organizationId, actorId, action: "RELEASE_DELETED", entityType: "release", entityId: releaseId, metadata: { name: r.name } });
}

/** Link or unlink a task. Only tasks of the release's own project (and workspace) can be added. */
export async function setReleaseTask(conn: DB, actorId: string, organizationId: string, releaseId: string, taskId: string, linked: boolean) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const r = await findRelease(conn, organizationId, releaseId);
  if (!linked) {
    await conn.delete(releaseTasks).where(and(eq(releaseTasks.releaseId, releaseId), eq(releaseTasks.taskId, taskId), eq(releaseTasks.organizationId, organizationId)));
    return;
  }
  const [t] = await conn.select({ projectId: tasks.projectId }).from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.organizationId, organizationId))).limit(1);
  if (!t) throw new AppError("NOT_FOUND", "Task not found");
  if (t.projectId !== r.projectId) throw new AppError("VALIDATION", "Only tasks from this release's project can be added");
  await conn.insert(releaseTasks).values({ organizationId, releaseId, taskId }).onConflictDoNothing();
}

/** Tasks of the release's project that aren't in it yet (search by title or number). */
export async function releaseCandidates(conn: DB, actorId: string, organizationId: string, releaseId: string, q = "", onlyDone = false) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const r = await findRelease(conn, organizationId, releaseId);
  const linked = (await conn.select({ id: releaseTasks.taskId }).from(releaseTasks).where(eq(releaseTasks.releaseId, releaseId))).map((l) => l.id);
  const lastCol = lastColumns(conn, organizationId);
  const term = q.trim();
  const num = term.match(/(\d+)$/)?.[1];
  const rows = await conn
    .select({
      id: tasks.id, title: tasks.title, type: tasks.type, taskNumber: tasks.taskNumber, key: projects.key, status: boardColumns.title,
      done: sql<boolean>`${boardColumns.position} = ${lastCol.pos}`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
    .innerJoin(lastCol, eq(lastCol.projectId, tasks.projectId))
    .where(
      and(
        eq(tasks.organizationId, organizationId),
        eq(tasks.projectId, r.projectId),
        linked.length ? notInArray(tasks.id, linked) : undefined,
        term ? or(ilike(tasks.title, `%${term.replace(/[%_\\]/g, "\\$&")}%`), num ? eq(tasks.taskNumber, Number(num)) : undefined) : undefined,
        onlyDone ? sql`${boardColumns.position} = ${lastCol.pos}` : undefined
      )
    )
    .orderBy(desc(tasks.taskNumber))
    .limit(40);
  return rows.map((t) => ({ id: t.id, ref: `${t.key}-${t.taskNumber}`, title: t.title, type: t.type, status: t.status, done: !!t.done }));
}

/** Notes generated from the release's done tasks (not saved; the editor saves). */
export async function generateReleaseNotes(conn: DB, actorId: string, organizationId: string, releaseId: string) {
  const r = await getRelease(conn, actorId, organizationId, releaseId);
  return generateNotes({ name: r.name, tasks: r.tasks });
}

/**
 * Mark released (or back to planned). Releasing with empty notes fills them in from the done
 * tasks. Returns how many linked tasks aren't done, so the UI can warn.
 */
export async function setReleased(conn: DB, actorId: string, organizationId: string, releaseId: string, released = true) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const current = await getRelease(conn, actorId, organizationId, releaseId);
  const notes = released && !current.notes?.trim() ? generateNotes({ name: current.name, tasks: current.tasks }) : current.notes;
  const [r] = await conn
    .update(releases)
    .set(released ? { status: "released", releasedAt: new Date(), notes } : { status: "planned", releasedAt: null, published: false })
    .where(and(eq(releases.id, releaseId), eq(releases.organizationId, organizationId)))
    .returning();
  await conn.insert(auditLogs).values({
    organizationId, actorId, action: released ? "RELEASE_SHIPPED" : "RELEASE_REOPENED", entityType: "release", entityId: releaseId,
    metadata: { name: current.name, unfinished: current.unfinished },
  });
  return { release: r!, unfinished: current.unfinished };
}

/** Show / hide a released version on the public changelog. */
export async function setPublished(conn: DB, actorId: string, organizationId: string, releaseId: string, published: boolean) {
  await requireOrgPermission(actorId, organizationId, "member", conn);
  const r = await findRelease(conn, organizationId, releaseId);
  if (published && r.status !== "released") throw new AppError("VALIDATION", "Mark the release as released before publishing it");
  await conn.update(releases).set({ published }).where(eq(releases.id, releaseId));
  await conn.insert(auditLogs).values({ organizationId, actorId, action: published ? "RELEASE_PUBLISHED" : "RELEASE_UNPUBLISHED", entityType: "release", entityId: releaseId, metadata: { name: r.name } });
}

export async function setChangelogEnabled(conn: DB, actorId: string, organizationId: string, enabled: boolean) {
  await requireOrgPermission(actorId, organizationId, "admin", conn);
  await conn.update(organizations).set({ changelogEnabled: enabled }).where(eq(organizations.id, organizationId));
  await conn.insert(auditLogs).values({ organizationId, actorId, action: enabled ? "CHANGELOG_ENABLED" : "CHANGELOG_DISABLED", entityType: "organization", entityId: organizationId, metadata: {} });
}

export async function changelogStatus(conn: DB, actorId: string, organizationId: string) {
  await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const [o] = await conn.select({ enabled: organizations.changelogEnabled, slug: organizations.slug }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  return { enabled: !!o?.enabled, slug: o?.slug ?? "" };
}

/** Public (no sign-in): published, released versions newest first. NOT_FOUND unless the workspace turned it on. */
export async function publicChangelog(conn: DbOrTx, orgSlug: string) {
  const [org] = await conn
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug, enabled: organizations.changelogEnabled, suspendedAt: organizations.suspendedAt })
    .from(organizations)
    .where(eq(organizations.slug, orgSlug))
    .limit(1);
  if (!org || !org.enabled || org.suspendedAt) throw new AppError("NOT_FOUND", "Changelog not found");
  const rows = await conn
    .select({ id: releases.id, name: releases.name, releasedAt: releases.releasedAt, notes: releases.notes, projectName: projects.name })
    .from(releases)
    .innerJoin(projects, eq(projects.id, releases.projectId))
    .where(and(eq(releases.organizationId, org.id), eq(releases.status, "released"), eq(releases.published, true), isNotNull(releases.releasedAt)))
    .orderBy(desc(releases.releasedAt))
    .limit(200);
  return {
    org: { name: org.name, slug: org.slug },
    releases: rows.map((r) => ({ id: r.id, name: r.name, projectName: r.projectName, releasedAt: r.releasedAt!.toISOString(), notes: r.notes ?? "" })),
  };
}
