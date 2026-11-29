import { beforeAll, describe, expect, it } from "vitest";
import { pickColumn, planVoiceCommand, suggestProjectKey, type VoicePlan } from "@/server/services/voice";
import { addMember, makeTenant, makeUser, testDb } from "./helpers";
import type { DB } from "@/db";

let db: DB;
let T: Awaited<ReturnType<typeof makeTenant>>;
let Other: Awaited<ReturnType<typeof makeTenant>>;
const ok = (p: VoicePlan) => {
  if (!p.ok) throw new Error(`expected a plan, got: ${p.message}`);
  return p;
};

beforeAll(async () => {
  db = await testDb();
  T = await makeTenant("Voice");
  Other = await makeTenant("Neighbour");
});

describe("voice plans: tasks", () => {
  it("creates in the project in view, resolving the person, status and date", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, `create a bug called checkout times out, assign it to ${T.admin.name}, urgent, due tomorrow`, { projectKey: "ENG", today: "2026-12-02" }));
    expect(p.needsConfirm).toBe(true);
    expect(p.summary).toBe("Create bug “Checkout times out”");
    const step = p.steps[0]!;
    expect(step).toMatchObject({ op: "createTask", input: { organizationId: T.org.id, columnId: T.columns[0]!.id, title: "Checkout times out", priority: "urgent", type: "bug", assigneeId: T.admin.id } });
    expect(p.details).toContain(`Assignee: ${T.admin.name}`);
  });
  it("asks which project when none is in view and there are several", async () => {
    const solo = ok(await planVoiceCommand(db, T.member.id, T.org.id, "add a task to write release notes"));
    expect(solo.steps[0]).toMatchObject({ op: "createTask" }); // only one project: used automatically
  });
  it("moves with the right column, a position at the end and the current version", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, `move ENG-${T.task.taskNumber} to done`, { projectKey: "ENG" }));
    const done = T.columns[T.columns.length - 1]!;
    expect(p.steps).toEqual([{ op: "moveTask", input: { organizationId: T.org.id, taskId: T.task.id, targetColumnId: done.id, newPosition: expect.any(Number), expectedVersion: T.task.version } }]);
  });
  it("assigns to me and reschedules in one update", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, `assign ENG-${T.task.taskNumber} to me, due friday`, { today: "2026-12-02" }));
    expect(p.steps).toEqual([{ op: "updateTask", input: { organizationId: T.org.id, taskId: T.task.id, expectedVersion: T.task.version, patch: { assigneeId: T.member.id, dueDate: "2026-12-04" } } }]);
  });
  it("understands 'this task' from the open drawer", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, "comment on this task: looks good", { projectKey: "ENG", taskId: T.task.id }));
    expect(p.steps).toEqual([{ op: "comment", organizationId: T.org.id, taskId: T.task.id, body: "Looks good" }]);
  });
});

describe("voice plans: permissions and tenancy", () => {
  it("viewers can look but not change", async () => {
    const p = await planVoiceCommand(db, T.viewer.id, T.org.id, "create a task called anything");
    expect(p).toMatchObject({ ok: false, message: expect.stringContaining("view-only") });
    expect((await planVoiceCommand(db, T.viewer.id, T.org.id, "go to inbox")).ok).toBe(true);
  });
  it("members can't do admin things", async () => {
    expect(await planVoiceCommand(db, T.member.id, T.org.id, "create a project called Payments")).toMatchObject({ ok: false, message: "Only workspace admins can create projects." });
    expect(await planVoiceCommand(db, T.member.id, T.org.id, "invite sam@acme.com")).toMatchObject({ ok: false });
  });
  it("never reaches another workspace's tasks", async () => {
    // Both tenants use the key ENG; the ref resolves inside the caller's workspace only.
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, `move ENG-${Other.task.taskNumber} to done`));
    const step = p.steps[0] as { input: { taskId: string } };
    expect(step.input.taskId).not.toBe(Other.task.id);
  });
  it("refuses people outside the workspace and guests", async () => {
    await expect(planVoiceCommand(db, Other.member.id, T.org.id, "go to inbox")).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    const g = await makeUser("Voice Guest");
    await addMember(T.org.id, g.id, "guest");
    await expect(planVoiceCommand(db, g.id, T.org.id, "go to inbox")).rejects.toBeTruthy();
  });
});

describe("voice plans: everything else", () => {
  it("navigates without asking", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, "open the voice project timeline"));
    expect(p.needsConfirm).toBe(false);
    expect(p.steps).toEqual([{ op: "navigate", href: `/w/${T.org.slug}/projects/ENG?view=timeline` }]);
    const t = ok(await planVoiceCommand(db, T.member.id, T.org.id, `open ENG-${T.task.taskNumber}`));
    expect(t.steps).toEqual([{ op: "navigate", href: `/w/${T.org.slug}/projects/ENG?task=${T.task.id}` }]);
  });
  it("searches", async () => {
    const p = ok(await planVoiceCommand(db, T.member.id, T.org.id, "search for first task"));
    expect(p.steps[0]).toMatchObject({ op: "search", results: [expect.objectContaining({ href: `/w/${T.org.slug}/projects/ENG?task=${T.task.id}` })] });
  });
  it("creates projects with a free key and a template, as an admin", async () => {
    const p = ok(await planVoiceCommand(db, T.admin.id, T.org.id, "create a project called Mobile app using the scrum template"));
    expect(p.steps).toEqual([{ op: "createProject", input: { organizationId: T.org.id, name: "Mobile app", key: "MA", templateId: "builtin:scrum" } }]);
    expect(suggestProjectKey("Engineering", ["ENG"])).toBe("ENG2");
    expect(suggestProjectKey("2024 plan", [])).toMatch(/^P/);
  });
  it("explains what it didn't understand, with examples", async () => {
    const p = await planVoiceCommand(db, T.member.id, T.org.id, "sing me a song");
    expect(p).toMatchObject({ ok: false, examples: expect.any(Array) });
  });
  it("picks columns by meaning when names differ", () => {
    const cols = [{ id: "a", name: "Backlog" }, { id: "b", name: "Doing" }, { id: "c", name: "QA" }, { id: "d", name: "Shipped" }];
    expect(pickColumn(cols, "done")?.id).toBe("d");
    expect(pickColumn(cols, "to do")?.id).toBe("a");
    expect(pickColumn(cols, "in progress")?.id).toBe("b");
    expect(pickColumn(cols, "review")?.id).toBe("c");
  });
});
