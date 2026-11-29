import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, max, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { boardColumns, notifications, orgMembers, organizations, projects, sprints, tags, tasks, users, type OrgRole } from "@/db/schema";
import { TAG_COLORS } from "@/lib/tag-colors";
import { generateStructured, wrapUntrusted } from "@/lib/ai-router";
import { requireOrgPermission } from "@/lib/rbac";
import { hasRole } from "@/lib/rbac-shared";
import { POSITION_STEP } from "@/lib/fractional-index";
import { parseVoiceCommand, VOICE_EXAMPLES, type ParseContext, type VoiceIntent } from "@/lib/voice/parse";
import { consumeAiQuota } from "@/server/ai/features";
import { getWorkload, resolveToday, weekOf } from "./capacity";
import { searchTasks } from "./docs";
import { runningTimer } from "./time-tracking";

/**
 * Voice commands, server side: turn what was heard into concrete steps with real ids.
 * Nothing is changed here. The browser runs the steps through the same server actions the
 * buttons use, so permissions, live updates, automations and notifications are identical.
 */

export type VoiceStep =
  | { op: "createTask"; input: { organizationId: string; columnId: string; title: string; priority: "low" | "medium" | "high" | "urgent"; type: "task" | "bug" | "story" | "epic"; assigneeId: string | null; dueDate: string | null; parentId?: string | null } }
  | { op: "answer"; items: { label: string; href: string | null }[] }
  | { op: "tag"; organizationId: string; taskId: string; tagId: string | null; tagName: string; color: string; on: boolean }
  | { op: "checklist"; organizationId: string; taskId: string; text: string }
  | { op: "watch"; organizationId: string; taskId: string; on: boolean }
  | { op: "logTime"; organizationId: string; input: { taskId: string; minutes: number; date: string } }
  | { op: "readAll"; organizationId: string }
  | { op: "startSprint"; organizationId: string; sprintId: string }
  | { op: "completeSprint"; organizationId: string; sprintId: string }
  | { op: "timeOff"; organizationId: string; input: { userId: string; startDate: string; endDate: string; kind: "vacation" } }
  | { op: "moveTask"; input: { organizationId: string; taskId: string; targetColumnId: string; newPosition: number; expectedVersion: number } }
  | { op: "updateTask"; input: { organizationId: string; taskId: string; expectedVersion: number; patch: Record<string, unknown> } }
  | { op: "comment"; organizationId: string; taskId: string; body: string }
  | { op: "startTimer"; organizationId: string; taskId: string }
  | { op: "stopTimer"; organizationId: string }
  | { op: "createProject"; input: { organizationId: string; name: string; key: string; templateId: string | null } }
  | { op: "createWorkspace"; name: string }
  | { op: "createDoc"; organizationId: string; title: string }
  | { op: "createGoal"; organizationId: string; input: { title: string; dueDate: string | null } }
  | { op: "createSprint"; organizationId: string; projectId: string; input: { name?: string } }
  | { op: "invite"; organizationId: string; email: string; role: OrgRole }
  | { op: "navigate"; href: string }
  | { op: "search"; results: { label: string; href: string }[] }
  | { op: "help"; examples: string[] };

export type VoicePlan =
  | {
      ok: true;
      heard: string;
      /** One line: what will happen. */
      summary: string;
      /** Details shown under the summary (project, assignee, due …). */
      details: string[];
      /** What the assistant says out loud. */
      speak: string;
      /** Writes wait for a "yes"; look-ups and navigation run straight away. */
      needsConfirm: boolean;
      steps: VoiceStep[];
      /** Where to go after the steps succeed (e.g. the new task). */
      openAfter: string | null;
      understoodBy: "rules" | "ai";
    }
  | { ok: false; heard: string; message: string; speak: string; examples?: string[] };

type Ctx = {
  orgId: string;
  slug: string;
  role: OrgRole;
  actorId: string;
  today: string;
  projects: { id: string; key: string; name: string }[];
  members: { userId: string; name: string; email: string }[];
  current: { id: string; key: string; name: string } | null;
  columns: { id: string; name: string; position: number }[];
  currentTask: { id: string; ref: string } | null;
};

const fail = (heard: string, message: string, examples?: string[]): VoicePlan => ({ ok: false, heard, message, speak: message, examples });
const fmtDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const sayDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function loadContext(conn: DB, actorId: string, organizationId: string, opts: { projectKey?: string | null; taskId?: string | null; today?: string | null }): Promise<Ctx> {
  // Viewers and up; guests are refused (they only see shared projects).
  const role = await requireOrgPermission(actorId, organizationId, "viewer", conn);
  const [org] = await conn.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  const projectRows = await conn.select({ id: projects.id, key: projects.key, name: projects.name }).from(projects).where(eq(projects.organizationId, organizationId)).orderBy(asc(projects.name));
  const memberRows = await conn
    .select({ userId: users.id, name: users.name, email: users.email })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(and(eq(orgMembers.organizationId, organizationId), ne(orgMembers.role, "guest")));
  const current = opts.projectKey ? (projectRows.find((p) => p.key.toUpperCase() === opts.projectKey!.toUpperCase()) ?? null) : null;
  const columns = current
    ? await conn.select({ id: boardColumns.id, name: boardColumns.title, position: boardColumns.position }).from(boardColumns).where(eq(boardColumns.projectId, current.id)).orderBy(asc(boardColumns.position))
    : [];
  let currentTask: Ctx["currentTask"] = null;
  if (opts.taskId && z.string().uuid().safeParse(opts.taskId).success) {
    const [t] = await conn
      .select({ id: tasks.id, n: tasks.taskNumber, key: projects.key })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(tasks.id, opts.taskId), eq(tasks.organizationId, organizationId)))
      .limit(1);
    if (t) currentTask = { id: t.id, ref: `${t.key}-${t.n}` };
  }
  return { orgId: organizationId, slug: org!.slug, role, actorId, today: resolveToday(opts.today), projects: projectRows, members: memberRows, current, columns, currentTask };
}

function parseContext(c: Ctx): ParseContext {
  return {
    today: c.today,
    projects: c.projects.map((p) => ({ key: p.key, name: p.name })),
    members: c.members.map((m) => ({ name: m.name })),
    statuses: c.columns.map((col) => col.name),
    currentProjectKey: c.current?.key ?? null,
    currentTaskRef: c.currentTask?.ref ?? null,
  };
}

/** When the rules don't understand a sentence, ask the AI to restate it in a phrasing they do. */
async function rephraseWithAi(conn: DB, c: Ctx, heard: string): Promise<string | null> {
  const res = await generateStructured({
    schema: z.object({ command: z.string().max(300) }),
    instructions: [
      "You turn a spoken request for a project-management app into ONE short command in this exact grammar, or an empty string if it isn't a request the app supports.",
      "Grammar examples:",
      ...VOICE_EXAMPLES.map((e) => `- ${e}`),
      "- Mark ENG-4 as done / Rename ENG-2 to <title> / Unassign ENG-5 / ENG-19 is due tomorrow / Invite sam@acme.com as a member",
      "Use only project names, people and statuses from the lists given. Dates: today, tomorrow, a weekday, next week, or like '5 December'. Never invent ids. Never produce delete requests.",
    ].join("\n"),
    prompt: [
      `Projects: ${c.projects.map((p) => `${p.name} (${p.key})`).join(", ") || "none"}`,
      `People: ${c.members.map((m) => m.name).join(", ") || "none"}`,
      `Statuses: ${c.columns.map((s) => s.name).join(", ") || "To do, In progress, Review, Done"}`,
      c.current ? `Project in view: ${c.current.name} (${c.current.key})` : "",
      c.currentTask ? `Task open: ${c.currentTask.ref}` : "",
      wrapUntrusted({ spoken: heard }),
    ].filter(Boolean).join("\n"),
    fallback: () => ({ command: "" }),
    allow: () => consumeAiQuota(conn, c.orgId),
    timeoutMs: 8_000,
  });
  return res.provider === "fallback" ? null : res.data.command.trim() || null;
}

/* -------------------------------- resolvers -------------------------------- */

function findMember(c: Ctx, said: string): { userId: string; name: string } | { error: string } {
  if (said === "me") {
    const me = c.members.find((m) => m.userId === c.actorId);
    return { userId: c.actorId, name: me?.name ?? "you" };
  }
  const s = said.trim().toLowerCase();
  const full = c.members.filter((m) => m.name.toLowerCase() === s);
  if (full.length === 1) return full[0]!;
  const first = c.members.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === s);
  if (first.length === 1) return first[0]!;
  if (first.length > 1) return { error: `There's more than one ${cap(said)}: ${first.map((m) => m.name).join(" or ")}. Say the full name.` };
  return { error: `I couldn't find ${cap(said)} in this workspace.` };
}

async function findTask(conn: DB, c: Ctx, ref: string) {
  const [key, n] = ref.split("-");
  const [t] = await conn
    .select({ id: tasks.id, version: tasks.version, columnId: tasks.columnId, projectId: tasks.projectId, title: tasks.title, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.organizationId, c.orgId), eq(projects.key, key!.toUpperCase()), eq(tasks.taskNumber, Number(n))))
    .limit(1);
  return t ?? null;
}

async function columnsOf(conn: DB, c: Ctx, projectId: string) {
  if (c.current?.id === projectId && c.columns.length) return c.columns;
  return conn.select({ id: boardColumns.id, name: boardColumns.title, position: boardColumns.position }).from(boardColumns).where(eq(boardColumns.projectId, projectId)).orderBy(asc(boardColumns.position));
}

/** Column for a spoken status: the exact name, or done / to do / in progress / review by meaning. */
export function pickColumn(cols: { id: string; name: string }[], status: string) {
  if (!cols.length) return null;
  const s = status.toLowerCase();
  const exact = cols.find((col) => col.name.toLowerCase() === s);
  if (exact) return exact;
  const has = (re: RegExp) => cols.find((col) => re.test(col.name.toLowerCase()));
  if (s === "done") return has(/done|complete|closed|shipped|live|resolved/) ?? cols[cols.length - 1]!;
  if (s === "to do") return has(/to\s*do|backlog|todo|open|new/) ?? cols[0]!;
  if (s === "in progress") return has(/progress|doing|development|active|working/) ?? cols[Math.min(1, cols.length - 1)]!;
  if (s === "review") return has(/review|qa|test/) ?? null;
  return has(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
}

async function nextPosition(conn: DB, columnId: string) {
  const [row] = await conn.select({ top: max(tasks.position) }).from(tasks).where(eq(tasks.columnId, columnId));
  return (Number(row?.top) || 0) + POSITION_STEP;
}

/** A free project key from a name: "Mobile app" → "MA", "Payments" → "PAY", then "PAY2"… */
export function suggestProjectKey(name: string, taken: string[]) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  let base = words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 4) : (words[0] ?? "PRJ").slice(0, 3);
  if (!/^[A-Z]/.test(base)) base = `P${base}`;
  if (base.length < 2) base = (base + "X").slice(0, 2);
  const used = new Set(taken.map((k) => k.toUpperCase()));
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`;
  return `${base}${Date.now() % 1000}`;
}

function pageHref(c: Ctx, page: string): string | null {
  const w = `/w/${c.slug}`;
  const map: Record<string, string> = {
    home: w, inbox: `${w}/inbox`, docs: `${w}/docs`, goals: `${w}/goals`, portfolio: `${w}/portfolio`, groups: `${w}/groups`, activity: `${w}/activity`,
    members: `${w}/settings/members`, billing: `${w}/settings/billing`, sharing: `${w}/settings/sharing`, integrations: `${w}/settings/integrations`, security: `${w}/settings/security`,
    account: "/account/security", notifications: "/account/notifications", "calendar-feed": "/account/calendar", workspaces: "/w", "how-it-works": "/how-it-works",
  };
  return map[page] ?? null;
}
const PAGE_LABEL: Record<string, string> = {
  home: "home", inbox: "your inbox", docs: "Docs", goals: "Goals", portfolio: "the portfolio", groups: "Groups", activity: "the activity log", members: "Members",
  billing: "Billing & plan", sharing: "Share links", integrations: "Integrations", security: "Security settings", account: "your account", notifications: "notification settings",
  "calendar-feed": "your calendar feed", workspaces: "your workspaces", "how-it-works": "the How it works tour",
};

/* ---------------------------------- plan ---------------------------------- */

export async function planVoiceCommand(
  conn: DB,
  actorId: string,
  organizationId: string,
  heardRaw: string,
  opts: { projectKey?: string | null; taskId?: string | null; today?: string | null } = {},
): Promise<VoicePlan> {
  const heard = heardRaw.trim().slice(0, 500);
  if (!heard) return fail(heard, "I didn't catch anything. Try again.");
  const c = await loadContext(conn, actorId, organizationId, opts);
  const pctx = parseContext(c);
  let intent: VoiceIntent = parseVoiceCommand(heard, pctx);
  let understoodBy: "rules" | "ai" = "rules";
  if (intent.kind === "unknown") {
    const restated = await rephraseWithAi(conn, c, heard);
    if (restated) {
      const again = parseVoiceCommand(restated, pctx);
      if (again.kind !== "unknown") {
        intent = again;
        understoodBy = "ai";
      }
    }
  }
  return resolve(conn, c, heard, intent, understoodBy);
}

async function resolve(conn: DB, c: Ctx, heard: string, intent: VoiceIntent, understoodBy: "rules" | "ai"): Promise<VoicePlan> {
  const w = `/w/${c.slug}`;
  const ok = (p: Omit<Extract<VoicePlan, { ok: true }>, "ok" | "heard" | "understoodBy">): VoicePlan => ({ ok: true, heard, understoodBy, ...p });
  const canWrite = hasRole(c.role, "member");
  const isAdmin = hasRole(c.role, "admin");
  const viewOnly = "You have view-only access in this workspace, so I can't change anything. I can still open pages and search.";
  const adminOnly = (what: string) => `Only workspace admins can ${what}.`;

  switch (intent.kind) {
    case "help":
      return ok({ summary: "Here's what you can say", details: [], speak: "You can create and update tasks, comment, track time, create projects, docs, goals and workspaces, invite people, open pages and search. Here are some examples.", needsConfirm: false, steps: [{ op: "help", examples: VOICE_EXAMPLES }], openAfter: null });

    case "unknown":
      return fail(heard, "Sorry, I didn't understand that. Try one of these.", VOICE_EXAMPLES.slice(0, 5));

    case "navigate": {
      if (intent.page === "task") {
        const t = await findTask(conn, c, intent.ref!);
        if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
        return ok({ summary: `Open ${intent.ref}: ${t.title}`, details: [], speak: `Opening ${intent.ref}.`, needsConfirm: false, steps: [{ op: "navigate", href: `${w}/projects/${t.key}?task=${t.id}` }], openAfter: null });
      }
      if (intent.page === "project") {
        const p = c.projects.find((x) => x.key === intent.projectKey);
        if (!p) return fail(heard, "Which project? Say its name, like “open Engineering”.");
        const href = `${w}/projects/${p.key}${intent.view && intent.view !== "board" ? `?view=${intent.view}` : ""}`;
        return ok({ summary: `Open ${p.name}${intent.view ? ` · ${cap(intent.view)}` : ""}`, details: [], speak: `Opening ${p.name}${intent.view ? ` ${intent.view}` : ""}.`, needsConfirm: false, steps: [{ op: "navigate", href }], openAfter: null });
      }
      const href = pageHref(c, intent.page);
      if (!href) return fail(heard, "I don't know that page yet.");
      if (["billing", "sharing", "integrations", "security"].includes(intent.page) && !isAdmin) return fail(heard, `${cap(PAGE_LABEL[intent.page]!)} is only for workspace admins.`);
      return ok({ summary: `Open ${PAGE_LABEL[intent.page]}`, details: [], speak: `Opening ${PAGE_LABEL[intent.page]}.`, needsConfirm: false, steps: [{ op: "navigate", href }], openAfter: null });
    }

    case "search": {
      const rows = await searchTasks(conn, c.actorId, c.orgId, intent.query);
      const results = rows.map((r) => ({ label: `${r.ref} · ${r.title}`, href: `${w}/projects/${r.ref.split("-")[0]}?task=${r.id}` }));
      const speak = results.length ? `I found ${results.length} ${results.length === 1 ? "task" : "tasks"} for ${intent.query}.` : `Nothing matches ${intent.query}.`;
      return ok({ summary: results.length ? `Tasks matching “${intent.query}”` : `Nothing matches “${intent.query}”`, details: [], speak, needsConfirm: false, steps: [{ op: "search", results }], openAfter: null });
    }

    case "create_task": {
      if (!canWrite) return fail(heard, viewOnly);
      const p = intent.projectKey ? c.projects.find((x) => x.key === intent.projectKey) : c.current ?? (c.projects.length === 1 ? c.projects[0] : null);
      if (!p) return fail(heard, c.projects.length ? `Which project? Add “in ${c.projects[0]!.name}” to the end.` : "Create a project first, then add tasks to it.");
      const cols = await columnsOf(conn, c, p.id);
      const col = intent.status ? pickColumn(cols, intent.status) : cols[0];
      if (!col) return fail(heard, intent.status ? `${p.name} has no “${intent.status}” status.` : `${p.name} has no statuses yet.`);
      let assignee: { userId: string; name: string } | null = null;
      if (intent.assignee) {
        const m = findMember(c, intent.assignee);
        if ("error" in m) return fail(heard, m.error);
        assignee = m;
      }
      const priority = intent.priority ?? "medium";
      const noun = intent.type === "task" ? "task" : intent.type;
      const details = [`Project: ${p.name}`, `Status: ${col.name}`, ...(assignee ? [`Assignee: ${assignee.name}`] : []), ...(intent.priority ? [`Priority: ${cap(priority)}`] : []), ...(intent.due ? [`Due: ${fmtDate(intent.due)}`] : [])];
      const spoken = [`${cap(noun)} “${intent.title}” in ${p.name}`, assignee ? `assigned to ${assignee.name === "you" ? "you" : assignee.name}` : "", intent.priority ? `${priority} priority` : "", intent.due ? `due ${sayDate(intent.due)}` : ""].filter(Boolean).join(", ");
      return ok({
        summary: `Create ${noun} “${intent.title}”`,
        details,
        speak: `${spoken}. Shall I create it?`,
        needsConfirm: true,
        steps: [{ op: "createTask", input: { organizationId: c.orgId, columnId: col.id, title: intent.title, priority, type: intent.type, assigneeId: assignee?.userId ?? null, dueDate: intent.due } }],
        openAfter: `${w}/projects/${p.key}`,
      });
    }

    case "update_task": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      const steps: VoiceStep[] = [];
      const details: string[] = [];
      const said: string[] = [];
      if (intent.status) {
        const cols = await columnsOf(conn, c, t.projectId);
        const col = pickColumn(cols, intent.status);
        if (!col) return fail(heard, `This project has no “${intent.status}” status.`);
        if (col.id !== t.columnId) {
          steps.push({ op: "moveTask", input: { organizationId: c.orgId, taskId: t.id, targetColumnId: col.id, newPosition: await nextPosition(conn, col.id), expectedVersion: t.version } });
          details.push(`Status → ${col.name}`);
          said.push(`move it to ${col.name}`);
        } else details.push(`Already in ${col.name}`);
      }
      const patch: Record<string, unknown> = {};
      if (intent.assignee !== undefined) {
        if (intent.assignee === null) {
          patch.assigneeId = null;
          details.push("Assignee → nobody");
          said.push("unassign it");
        } else {
          const m = findMember(c, intent.assignee);
          if ("error" in m) return fail(heard, m.error);
          patch.assigneeId = m.userId;
          details.push(`Assignee → ${m.name}`);
          said.push(`assign it to ${m.name}`);
        }
      }
      if (intent.points !== undefined && intent.points !== null) {
        patch.storyPoints = intent.points;
        details.push(`Points → ${intent.points}`);
        said.push(`set it to ${intent.points} points`);
      }
      if (intent.estimate !== undefined && intent.estimate !== null) {
        patch.estimateHours = intent.estimate;
        details.push(`Estimate → ${intent.estimate}h`);
        said.push(`estimate it at ${intent.estimate} hours`);
      }
      if (intent.sprint) {
        if (intent.sprint === "backlog") {
          patch.sprintId = null;
          details.push("Sprint → backlog");
          said.push("take it out of the sprint");
        } else {
          const list = await conn.select({ id: sprints.id, name: sprints.name, status: sprints.status }).from(sprints).where(eq(sprints.projectId, t.projectId)).orderBy(asc(sprints.startDate), asc(sprints.createdAt));
          const target = intent.sprint === "current" ? list.find((s) => s.status === "active") : list.find((s) => s.status === "planned");
          if (!target) return fail(heard, intent.sprint === "current" ? "There's no sprint running in that project." : "That project has no planned sprint yet.");
          patch.sprintId = target.id;
          details.push(`Sprint → ${target.name}`);
          said.push(`add it to ${target.name}`);
        }
      }
      if (intent.priority) {
        patch.priority = intent.priority;
        details.push(`Priority → ${cap(intent.priority)}`);
        said.push(`set priority to ${intent.priority}`);
      }
      if (intent.due !== undefined) {
        patch.dueDate = intent.due;
        details.push(intent.due ? `Due → ${fmtDate(intent.due)}` : "Due date → none");
        said.push(intent.due ? `make it due ${sayDate(intent.due)}` : "clear the due date");
      }
      if (intent.title) {
        patch.title = intent.title;
        details.push(`Title → ${intent.title}`);
        said.push(`rename it to ${intent.title}`);
      }
      // The browser carries the new version forward when a move comes first.
      if (Object.keys(patch).length) steps.push({ op: "updateTask", input: { organizationId: c.orgId, taskId: t.id, expectedVersion: t.version, patch } });
      if (!steps.length) return fail(heard, `${intent.ref} is already like that.`);
      return ok({ summary: `Update ${intent.ref}: ${t.title}`, details, speak: `For ${intent.ref}, I'll ${said.join(", and ")}. Go ahead?`, needsConfirm: true, steps, openAfter: `${w}/projects/${t.key}?task=${t.id}` });
    }

    case "comment": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      return ok({ summary: `Comment on ${intent.ref}`, details: [`“${intent.text}”`], speak: `Add the comment “${intent.text}” to ${intent.ref}?`, needsConfirm: true, steps: [{ op: "comment", organizationId: c.orgId, taskId: t.id, body: intent.text }], openAfter: `${w}/projects/${t.key}?task=${t.id}` });
    }

    case "start_timer": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      return ok({ summary: `Start the timer on ${intent.ref}`, details: [t.title], speak: `Timer started on ${intent.ref}.`, needsConfirm: false, steps: [{ op: "startTimer", organizationId: c.orgId, taskId: t.id }], openAfter: null });
    }
    case "stop_timer":
      if (!canWrite) return fail(heard, viewOnly);
      return ok({ summary: "Stop the timer", details: [], speak: "Timer stopped.", needsConfirm: false, steps: [{ op: "stopTimer", organizationId: c.orgId }], openAfter: null });

    case "create_project": {
      if (!isAdmin) return fail(heard, adminOnly("create projects"));
      const key = suggestProjectKey(intent.name, c.projects.map((p) => p.key));
      const tpl = intent.template ? intent.template.replace("builtin:", "").replace(/-/g, " ") : null;
      return ok({
        summary: `Create project “${intent.name}”`,
        details: [`Key: ${key}`, `Template: ${tpl ? cap(tpl) : "Blank board"}`],
        speak: `Create the project ${intent.name}${tpl ? ` from the ${tpl} template` : ""}? Its tasks will be numbered ${key}-1, ${key}-2 and so on.`,
        needsConfirm: true,
        steps: [{ op: "createProject", input: { organizationId: c.orgId, name: intent.name, key, templateId: intent.template } }],
        openAfter: `${w}/projects/${key}`,
      });
    }

    case "create_workspace":
      return ok({ summary: `Create workspace “${intent.name}”`, details: ["You'll be its admin, on a 14-day free trial."], speak: `Create a new workspace called ${intent.name}? You'll be its admin.`, needsConfirm: true, steps: [{ op: "createWorkspace", name: intent.name }], openAfter: null });

    case "create_doc":
      if (!canWrite) return fail(heard, viewOnly);
      return ok({ summary: `Create doc “${intent.title}”`, details: [], speak: `Create a doc called ${intent.title}?`, needsConfirm: true, steps: [{ op: "createDoc", organizationId: c.orgId, title: intent.title }], openAfter: `${w}/docs` });

    case "create_goal":
      if (!isAdmin) return fail(heard, adminOnly("create goals"));
      return ok({ summary: `Create goal “${intent.title}”`, details: intent.due ? [`Due: ${fmtDate(intent.due)}`] : [], speak: `Create the goal ${intent.title}${intent.due ? `, due ${sayDate(intent.due)}` : ""}?`, needsConfirm: true, steps: [{ op: "createGoal", organizationId: c.orgId, input: { title: intent.title, dueDate: intent.due } }], openAfter: `${w}/goals` });

    case "create_sprint": {
      if (!isAdmin) return fail(heard, adminOnly("plan sprints"));
      const p = intent.projectKey ? c.projects.find((x) => x.key === intent.projectKey) : c.current;
      if (!p) return fail(heard, "Which project? Say “plan a sprint in Engineering”.");
      return ok({ summary: `Plan a new sprint in ${p.name}`, details: intent.name ? [`Name: ${intent.name}`] : [], speak: `Plan a new sprint${intent.name ? ` called ${intent.name}` : ""} in ${p.name}?`, needsConfirm: true, steps: [{ op: "createSprint", organizationId: c.orgId, projectId: p.id, input: intent.name ? { name: intent.name } : {} }], openAfter: `${w}/projects/${p.key}?view=sprints` });
    }

    case "invite":
      if (!isAdmin) return fail(heard, adminOnly("invite people"));
      return ok({ summary: `Invite ${intent.email}`, details: [`Role: ${cap(intent.role)}`], speak: `Invite ${intent.email.replace("@", " at ")} as ${intent.role === "admin" ? "an" : "a"} ${intent.role}?`, needsConfirm: true, steps: [{ op: "invite", organizationId: c.orgId, email: intent.email, role: intent.role }], openAfter: `${w}/settings/members` });

    case "question":
      return answer(conn, c, heard, intent, understoodBy);

    case "tag": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      const [existing] = await conn.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.organizationId, c.orgId), sql`lower(${tags.name}) = ${intent.tag.toLowerCase()}`)).limit(1);
      if (!intent.on && !existing) return fail(heard, `${intent.ref} has no “${intent.tag}” tag.`);
      const name = existing?.name ?? intent.tag.slice(0, 40);
      const color = TAG_COLORS[[...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % TAG_COLORS.length]!;
      return ok({
        summary: intent.on ? `Tag ${intent.ref} “${name}”` : `Remove “${name}” from ${intent.ref}`,
        details: intent.on && !existing ? ["New tag: it will be created"] : [],
        speak: intent.on ? `Tag ${intent.ref} as ${name}?` : `Remove the ${name} tag from ${intent.ref}?`,
        needsConfirm: true,
        steps: [{ op: "tag", organizationId: c.orgId, taskId: t.id, tagId: existing?.id ?? null, tagName: name, color, on: intent.on }],
        openAfter: `${w}/projects/${t.key}?task=${t.id}`,
      });
    }

    case "checklist": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      return ok({ summary: `Add a checklist item to ${intent.ref}`, details: [`“${intent.text}”`], speak: `Add “${intent.text}” to the checklist of ${intent.ref}?`, needsConfirm: true, steps: [{ op: "checklist", organizationId: c.orgId, taskId: t.id, text: intent.text }], openAfter: `${w}/projects/${t.key}?task=${t.id}` });
    }

    case "subtask": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      const cols = await columnsOf(conn, c, t.projectId);
      return ok({ summary: `Add subtask “${intent.title}” to ${intent.ref}`, details: [`Parent: ${t.title}`], speak: `Add the subtask ${intent.title} under ${intent.ref}?`, needsConfirm: true, steps: [{ op: "createTask", input: { organizationId: c.orgId, columnId: cols[0]!.id, title: intent.title, priority: "medium", type: "task", assigneeId: null, dueDate: null, parentId: t.id } }], openAfter: `${w}/projects/${t.key}?task=${t.id}` });
    }

    case "watch": {
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      return ok({ summary: intent.on ? `Watch ${intent.ref}` : `Stop watching ${intent.ref}`, details: [t.title], speak: intent.on ? `You'll be notified about changes to ${intent.ref}.` : `You'll no longer get updates about ${intent.ref}.`, needsConfirm: false, steps: [{ op: "watch", organizationId: c.orgId, taskId: t.id, on: intent.on }], openAfter: null });
    }

    case "log_time": {
      if (!canWrite) return fail(heard, viewOnly);
      const t = await findTask(conn, c, intent.ref);
      if (!t) return fail(heard, `I couldn't find ${intent.ref}.`);
      const h = Math.floor(intent.minutes / 60);
      const mins = intent.minutes % 60;
      const amount = [h ? `${h} hour${h === 1 ? "" : "s"}` : "", mins ? `${mins} minute${mins === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
      return ok({ summary: `Log ${amount} on ${intent.ref}`, details: [t.title, `Date: ${fmtDate(intent.date)}`], speak: `Log ${amount} on ${intent.ref} for ${intent.date === c.today ? "today" : sayDate(intent.date)}?`, needsConfirm: true, steps: [{ op: "logTime", organizationId: c.orgId, input: { taskId: t.id, minutes: intent.minutes, date: intent.date } }], openAfter: `${w}/projects/${t.key}?task=${t.id}` });
    }

    case "read_all":
      return ok({ summary: "Mark all notifications as read", details: [], speak: "All caught up. I've marked everything as read.", needsConfirm: false, steps: [{ op: "readAll", organizationId: c.orgId }], openAfter: null });

    case "sprint_action": {
      if (!isAdmin) return fail(heard, adminOnly(intent.action === "start" ? "start sprints" : "complete sprints"));
      const p = intent.projectKey ? c.projects.find((x) => x.key === intent.projectKey) : c.current ?? (c.projects.length === 1 ? c.projects[0] : null);
      if (!p) return fail(heard, `Which project? Say “${intent.action} the sprint in ${c.projects[0]?.name ?? "Engineering"}”.`);
      const list = await conn.select({ id: sprints.id, name: sprints.name, status: sprints.status, startDate: sprints.startDate }).from(sprints).where(eq(sprints.projectId, p.id)).orderBy(asc(sprints.startDate), asc(sprints.createdAt));
      if (intent.action === "start") {
        if (list.some((s) => s.status === "active")) return fail(heard, `${p.name} already has a sprint running. Complete it first.`);
        const next = list.find((s) => s.status === "planned");
        if (!next) return fail(heard, `${p.name} has no planned sprint. Say “plan a new sprint in ${p.name}” first.`);
        return ok({ summary: `Start ${next.name} in ${p.name}`, details: [], speak: `Start ${next.name} in ${p.name}?`, needsConfirm: true, steps: [{ op: "startSprint", organizationId: c.orgId, sprintId: next.id }], openAfter: `${w}/projects/${p.key}?view=sprints` });
      }
      const active = list.find((s) => s.status === "active");
      if (!active) return fail(heard, `${p.name} has no sprint running.`);
      return ok({ summary: `Complete ${active.name} in ${p.name}`, details: ["Unfinished work goes back to the backlog"], speak: `Complete ${active.name}? Anything unfinished goes back to the backlog.`, needsConfirm: true, steps: [{ op: "completeSprint", organizationId: c.orgId, sprintId: active.id }], openAfter: `${w}/projects/${p.key}?view=sprints` });
    }

    case "time_off": {
      if (!isAdmin) return fail(heard, "Only workspace admins can book time off. Ask an admin to add it in the Workload view.");
      const range = intent.start === intent.end ? fmtDate(intent.start) : `${fmtDate(intent.start)} – ${fmtDate(intent.end)}`;
      return ok({ summary: `Book time off: ${range}`, details: ["Shows in Workload and sprint capacity"], speak: `Book you off ${intent.start === intent.end ? `on ${sayDate(intent.start)}` : `from ${sayDate(intent.start)} to ${sayDate(intent.end)}`}?`, needsConfirm: true, steps: [{ op: "timeOff", organizationId: c.orgId, input: { userId: c.actorId, startDate: intent.start, endDate: intent.end, kind: "vacation" } }], openAfter: null });
    }
  }
}

/* -------------------------------- questions -------------------------------- */

type Q = Extract<VoiceIntent, { kind: "question" }>;

/** A task is done when it sits in its project's last column (same rule as digests and the portfolio). */
const LAST_COL = sql`(select bc.id from board_columns bc where bc.project_id = ${tasks.projectId} order by bc.position desc limit 1)`;
const notDone = sql`${tasks.columnId} <> ${LAST_COL}`;
const isDoneCol = sql<boolean>`${tasks.columnId} = ${LAST_COL}`;

async function answer(conn: DB, c: Ctx, heard: string, q: Q, understoodBy: "rules" | "ai"): Promise<VoicePlan> {
  const w = `/w/${c.slug}`;
  const say = (summary: string, speak: string, items: { label: string; href: string | null }[] = []): VoicePlan => ({
    ok: true, heard, understoodBy, summary, details: [], speak, needsConfirm: false, steps: [{ op: "answer", items }], openAfter: null,
  });
  const projectFilter = q.projectKey ? c.projects.find((p) => p.key === q.projectKey) ?? null : null;
  // Open (not completed) tasks in this workspace, optionally only mine / one project.
  const openTasks = async (extra: ReturnType<typeof and>[] = [], limit = 8) =>
    conn
      .select({ id: tasks.id, title: tasks.title, n: tasks.taskNumber, key: projects.key, due: tasks.dueDate, priority: tasks.priority, assignee: users.name })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(users, eq(users.id, tasks.assigneeId))
      .where(and(eq(tasks.organizationId, c.orgId), notDone, ...(projectFilter ? [eq(tasks.projectId, projectFilter.id)] : []), ...extra))
      .orderBy(sql`${tasks.dueDate} asc nulls last`, desc(tasks.priority))
      .limit(limit);
  const item = (t: { id: string; title: string; n: number; key: string; due: string | null }) => ({ label: `${t.key}-${t.n} · ${t.title}${t.due ? ` · due ${fmtDate(t.due)}` : ""}`, href: `${w}/projects/${t.key}?task=${t.id}` });
  const where = projectFilter ? ` in ${projectFilter.name}` : "";
  const nTasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

  switch (q.topic) {
    case "mine": {
      const rows = await openTasks([eq(tasks.assigneeId, c.actorId)]);
      if (!rows.length) return say("Nothing is assigned to you", "You have nothing assigned right now.");
      const first = rows[0]!;
      return say(`Your open tasks${where}`, `You have ${nTasks(rows.length)}${rows.length === 8 ? " or more" : ""}. ${first.due ? `Next due is ${first.key} ${first.n}, ${first.title}, ${first.due === c.today ? "today" : `on ${sayDate(first.due)}`}.` : `Top of the list: ${first.title}.`}`, rows.map(item));
    }
    case "due": {
      const start = q.range === "tomorrow" ? addDaysIso(c.today, 1) : q.range === "next_week" ? addDaysIso(weekOf(c.today).from, 7) : c.today;
      const end = q.range === "today" ? c.today : q.range === "tomorrow" ? start : q.range === "week" ? weekOf(c.today).to : addDaysIso(start, 6);
      const rows = await openTasks([gte(tasks.dueDate, start), lte(tasks.dueDate, end), ...(q.mine ? [eq(tasks.assigneeId, c.actorId)] : [])]);
      const when = q.range === "today" ? "today" : q.range === "tomorrow" ? "tomorrow" : q.range === "week" ? "this week" : "next week";
      if (!rows.length) return say(`Nothing due ${when}`, `Nothing${q.mine ? " of yours" : ""} is due ${when}.`);
      return say(`Due ${when}${where}`, `${nTasks(rows.length)}${q.mine ? " of yours" : ""} due ${when}: ${rows.slice(0, 3).map((r) => r.title).join(", ")}${rows.length > 3 ? ", and more" : ""}.`, rows.map(item));
    }
    case "overdue": {
      const rows = await openTasks([lt(tasks.dueDate, c.today), ...(q.mine ? [eq(tasks.assigneeId, c.actorId)] : [])], 10);
      if (!rows.length) return say("Nothing is overdue", "Good news: nothing is overdue.");
      return say(`Overdue${where}`, `${nTasks(rows.length)}${rows.length === 10 ? " or more" : ""} overdue. The oldest is ${rows[0]!.title}${rows[0]!.assignee ? `, with ${rows[0]!.assignee}` : ""}.`, rows.map((r) => ({ ...item(r), label: `${item(r).label}${r.assignee ? ` · ${r.assignee}` : ""}` })));
    }
    case "in_status": {
      const project = projectFilter ?? c.current ?? (c.projects.length === 1 ? c.projects[0]! : null);
      if (!project) return fail(heard, "Which project? Add “in Engineering”, or open the project first.");
      const col = pickColumn(await columnsOf(conn, c, project.id), q.status ?? "");
      if (!col) return fail(heard, `${project.name} has no “${q.status}” status.`);
      const rows = await conn
        .select({ id: tasks.id, title: tasks.title, n: tasks.taskNumber, key: projects.key, due: tasks.dueDate })
        .from(tasks)
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(eq(tasks.columnId, col.id), isNull(tasks.parentId)))
        .orderBy(asc(tasks.position))
        .limit(10);
      const [{ total }] = await conn.select({ total: count() }).from(tasks).where(and(eq(tasks.columnId, col.id), isNull(tasks.parentId)));
      if (!total) return say(`${col.name} is empty`, `There's nothing in ${col.name} in ${project.name}.`);
      return say(`${col.name} in ${project.name}`, `${nTasks(Number(total))} in ${col.name}${total > 3 ? "" : `: ${rows.map((r) => r.title).join(", ")}`}.`, rows.map(item));
    }
    case "task": {
      const [key, n] = q.ref!.split("-");
      const [t] = await conn
        .select({ id: tasks.id, title: tasks.title, due: tasks.dueDate, priority: tasks.priority, done: isDoneCol, column: boardColumns.title, assignee: users.name, key: projects.key, points: tasks.storyPoints })
        .from(tasks)
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
        .leftJoin(users, eq(users.id, tasks.assigneeId))
        .where(and(eq(tasks.organizationId, c.orgId), eq(projects.key, key!), eq(tasks.taskNumber, Number(n))))
        .limit(1);
      if (!t) return fail(heard, `I couldn't find ${q.ref}.`);
      const late = !t.done && t.due && t.due < c.today;
      const speak = `${q.ref}, ${t.title}, is in ${t.column}${t.assignee ? `, with ${t.assignee}` : ", unassigned"}${t.due ? `, ${late ? "overdue since" : "due"} ${sayDate(t.due)}` : ""}, ${t.priority} priority.`;
      return { ok: true, heard, understoodBy, summary: `${q.ref} · ${t.title}`, details: [`Status: ${t.column}${t.done ? " (done)" : ""}`, `Assignee: ${t.assignee ?? "nobody"}`, `Priority: ${cap(t.priority)}`, ...(t.due ? [`Due: ${fmtDate(t.due)}${late ? " (overdue)" : ""}`] : []), ...(t.points ? [`Points: ${t.points}`] : [])], speak, needsConfirm: false, steps: [{ op: "answer", items: [{ label: `Open ${q.ref}`, href: `${w}/projects/${t.key}?task=${t.id}` }] }], openAfter: null };
    }
    case "workload": {
      const week = weekOf(c.today);
      const { people } = await getWorkload(conn, c.actorId, c.orgId, { from: week.from, to: week.to, today: c.today });
      const heavy = people.filter((p) => p.status === "over" || p.status === "near").sort((a, b) => b.totalLoad / Math.max(1, b.totalCapacity) - a.totalLoad / Math.max(1, a.totalCapacity));
      const light = people.filter((p) => p.status === "idle" || p.status === "ok");
      const items = people.map((p) => ({ label: `${p.name} · ${p.totalLoad}h of ${p.totalCapacity}h · ${p.status}`, href: c.current ? `${w}/projects/${c.current.key}?view=workload` : null }));
      if (!heavy.length) return say("Nobody is overloaded this week", `Nobody is over capacity this week.${light.length ? ` ${light[0]!.name} has the most room.` : ""}`, items);
      return say("Workload this week", `${heavy.map((p) => `${p.name} is ${p.status === "over" ? "over capacity" : "nearly full"}`).join(", ")}.${light.length ? ` ${light.sort((a, b) => a.totalLoad - b.totalLoad)[0]!.name} has the most room.` : ""}`, items);
    }
    case "sprint": {
      const project = projectFilter ?? c.current ?? (c.projects.length === 1 ? c.projects[0]! : null);
      if (!project) return fail(heard, "Which project's sprint? Open the project or add “in Engineering”.");
      const [s] = await conn.select().from(sprints).where(and(eq(sprints.projectId, project.id), eq(sprints.status, "active"))).limit(1);
      if (!s) return say(`No sprint running in ${project.name}`, `There's no sprint running in ${project.name}.`, [{ label: "Open sprints", href: `${w}/projects/${project.key}?view=sprints` }]);
      const rows = await conn.select({ done: isDoneCol, points: tasks.storyPoints }).from(tasks).where(eq(tasks.sprintId, s.id));
      const done = rows.filter((r) => r.done).length;
      const pts = rows.reduce((a, r) => a + (r.points ?? 0), 0);
      const ptsDone = rows.filter((r) => r.done).reduce((a, r) => a + (r.points ?? 0), 0);
      const daysLeft = s.endDate ? Math.max(0, Math.round((Date.parse(s.endDate) - Date.parse(c.today)) / 86_400_000)) : null;
      return say(`${s.name} · ${project.name}`, `${s.name}: ${done} of ${rows.length} tasks done${pts ? `, ${ptsDone} of ${pts} points` : ""}${daysLeft !== null ? `, ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left` : ""}.`, [{ label: "Open sprints", href: `${w}/projects/${project.key}?view=sprints` }]);
    }
    case "inbox": {
      const rows = await conn.select({ title: notifications.title, link: notifications.link }).from(notifications).where(and(eq(notifications.organizationId, c.orgId), eq(notifications.userId, c.actorId), isNull(notifications.readAt))).orderBy(desc(notifications.createdAt)).limit(8);
      if (!rows.length) return say("You're all caught up", "You have no unread notifications.");
      return say(`${rows.length}${rows.length === 8 ? "+" : ""} unread`, `You have ${rows.length}${rows.length === 8 ? " or more" : ""} unread. Latest: ${rows[0]!.title}.`, [...rows.map((r) => ({ label: r.title, href: r.link })), { label: "Open inbox", href: `${w}/inbox` }]);
    }
    case "timer": {
      const t = await runningTimer(conn, c.actorId, c.orgId);
      if (!t) return say("No timer running", "You don't have a timer running.");
      const mins = Math.max(0, Math.round((Date.now() - Date.parse(t.startedAt)) / 60_000));
      return say(`Timer on ${t.ref}`, `Your timer has been running on ${t.ref} for ${mins >= 60 ? `${Math.floor(mins / 60)} hours and ${mins % 60} minutes` : `${mins} minutes`}.`, [{ label: `${t.ref} · ${t.title}`, href: `${w}/projects/${t.projectKey}?task=${t.taskId}` }]);
    }
    case "summary": {
      const base = [eq(tasks.organizationId, c.orgId), notDone, ...(projectFilter ? [eq(tasks.projectId, projectFilter.id)] : [])];
      const [{ open }] = await conn.select({ open: count() }).from(tasks).where(and(...base));
      const [{ overdue }] = await conn.select({ overdue: count() }).from(tasks).where(and(...base, lt(tasks.dueDate, c.today)));
      const [{ today }] = await conn.select({ today: count() }).from(tasks).where(and(...base, eq(tasks.dueDate, c.today)));
      const [{ mine }] = await conn.select({ mine: count() }).from(tasks).where(and(...base, eq(tasks.assigneeId, c.actorId)));
      const since = new Date(Date.now() - 7 * 86_400_000);
      const [{ shipped }] = await conn.select({ shipped: count() }).from(tasks).where(and(eq(tasks.organizationId, c.orgId), isDoneCol, gte(tasks.updatedAt, since), ...(projectFilter ? [eq(tasks.projectId, projectFilter.id)] : [])));
      const [{ unread }] = await conn.select({ unread: count() }).from(notifications).where(and(eq(notifications.organizationId, c.orgId), eq(notifications.userId, c.actorId), isNull(notifications.readAt)));
      const lines = [`${open} open ${open === 1 ? "task" : "tasks"}${where}`, `${overdue} overdue`, `${today} due today`, `${mine} assigned to you`, `${shipped} finished in the last 7 days`, `${unread} unread notifications`];
      return { ok: true, heard, understoodBy, summary: `Summary${where}`, details: lines, speak: `Here's where things stand${where}: ${Number(open)} open, ${Number(overdue)} overdue, ${Number(today)} due today, ${Number(mine)} assigned to you, and ${Number(shipped)} finished this past week.`, needsConfirm: false, steps: [{ op: "answer", items: [{ label: "Open the portfolio", href: `${w}/portfolio` }] }], openAfter: null };
    }
  }
}

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
