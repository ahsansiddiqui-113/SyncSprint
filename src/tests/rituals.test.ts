import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tasks, teamMembers, teams } from "@/db/schema";
import type { DB } from "@/db";
import {
  createStandup, deleteStandup, isoWeekday, listStandups, standupHistory, standupReminders, standupSummary, submitEntry, todayFor, updateStandup,
} from "@/server/services/standups";
import {
  addRetroItem, createRetro, deleteRetro, deleteRetroItem, editRetroItem, getRetroBoard, listRetros, retroItemToTask, setRetroPhase, voteRetroItem,
} from "@/server/services/retros";
import { makeTenant, makeUser, addMember, testDb } from "./helpers";

let db: DB;
let a: Awaited<ReturnType<typeof makeTenant>>;
let b: Awaited<ReturnType<typeof makeTenant>>;
const today = new Date().toISOString().slice(0, 10);
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

beforeAll(async () => {
  db = await testDb();
  a = await makeTenant("RitA");
  b = await makeTenant("RitB");
});

describe("stand-ups", () => {
  it("knows ISO weekdays", () => {
    expect(isoWeekday("2026-12-28")).toBe(1); // Monday
    expect(isoWeekday("2027-01-03")).toBe(7); // Sunday
  });

  it("lets only participants answer, and summarizes missing people, blockers and mood", async () => {
    const [team] = await db.insert(teams).values({ organizationId: a.org.id, name: "Devs", handle: "devs", color: "#7b68ee", leadId: a.member.id }).returning();
    const dev2 = await makeUser("Dev Two");
    await addMember(a.org.id, dev2.id, "member");
    await db.insert(teamMembers).values([
      { organizationId: a.org.id, teamId: team!.id, userId: a.member.id },
      { organizationId: a.org.id, teamId: team!.id, userId: dev2.id },
    ]);

    // Plain members can't create stand-ups; the team's lead can create one for their team.
    await expect(createStandup(db, dev2.id, a.org.id, { name: "Nope", teamId: team!.id })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await expect(createStandup(db, a.member.id, a.org.id, { name: "Everyone" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    const s = await createStandup(db, a.member.id, a.org.id, { name: "Dev daily", teamId: team!.id, days: ALL_DAYS });
    expect(s.questions).toHaveLength(3);

    // The admin isn't on the team, so can't answer.
    await expect(submitEntry(db, a.admin.id, a.org.id, s.id, { date: today, answers: ["x"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(submitEntry(db, a.member.id, a.org.id, s.id, { date: today, answers: ["", "", ""] })).rejects.toMatchObject({ code: "VALIDATION" });

    await submitEntry(db, a.member.id, a.org.id, s.id, { date: today, answers: ["Shipped login", "Billing", "Waiting on API keys"], blocked: true, mood: 2 });
    // Editing replaces the entry (one per person per day).
    await submitEntry(db, a.member.id, a.org.id, s.id, { date: today, answers: ["Shipped login", "Billing", "Waiting on API keys"], blocked: true, mood: 3 });

    const mine = await todayFor(db, a.member.id, a.org.id, today);
    expect(mine.standups.map((x) => x.id)).toContain(s.id);
    expect(mine.standups.find((x) => x.id === s.id)!.entry!.mood).toBe(3);
    expect((await todayFor(db, a.admin.id, a.org.id, today)).standups.map((x) => x.id)).not.toContain(s.id);

    const sum = await standupSummary(db, a.viewer.id, a.org.id, s.id, today);
    expect(sum.entries).toHaveLength(1);
    expect(sum.blockers.map((e) => e.userId)).toEqual([a.member.id]);
    expect(sum.missing.map((m) => m.id)).toEqual([dev2.id]);
    expect(sum.moodAverage).toBe(3);
    expect(sum.memberCount).toBe(2);

    const hist = await standupHistory(db, a.viewer.id, a.org.id, s.id, 3, today);
    expect(hist[0]).toMatchObject({ date: today, answered: 1, members: 2, blocked: 1 });

    // Reminders: dev2 hasn't answered; the member has.
    const rem = (await standupReminders(db, new Date())).filter((r) => r.standupId === s.id);
    expect(rem.map((r) => r.userId)).toEqual([dev2.id]);
    expect(rem[0]).toMatchObject({ email: dev2.email, standupName: "Dev daily" });

    // Paused stand-ups don't remind anyone.
    await updateStandup(db, a.admin.id, a.org.id, s.id, { active: false });
    expect((await standupReminders(db, new Date())).filter((r) => r.standupId === s.id)).toEqual([]);
  });

  it("includes every contributor when there's no team, but not viewers", async () => {
    const s = await createStandup(db, a.admin.id, a.org.id, { name: "All hands", days: ALL_DAYS });
    const rem = (await standupReminders(db, new Date())).filter((r) => r.standupId === s.id).map((r) => r.userId);
    expect(rem).toEqual(expect.arrayContaining([a.owner.id, a.admin.id, a.member.id]));
    expect(rem).not.toContain(a.viewer.id);
    await expect(submitEntry(db, a.viewer.id, a.org.id, s.id, { date: today, answers: ["hi"] })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });
    expect((await listStandups(db, a.viewer.id, a.org.id)).find((x) => x.id === s.id)!.canManage).toBe(false);
  });

  it("isolates tenants", async () => {
    const s = await createStandup(db, a.admin.id, a.org.id, { name: "Iso", days: ALL_DAYS });
    await expect(standupSummary(db, b.owner.id, b.org.id, s.id, today)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(submitEntry(db, b.owner.id, b.org.id, s.id, { date: today, answers: ["x"] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(submitEntry(db, b.owner.id, a.org.id, s.id, { date: today, answers: ["x"] })).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    await expect(deleteStandup(db, b.owner.id, b.org.id, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const [bTeam] = await db.insert(teams).values({ organizationId: b.org.id, name: "B team", handle: "bteam", color: "#7b68ee" }).returning();
    await expect(createStandup(db, a.admin.id, a.org.id, { name: "Cross", teamId: bTeam!.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listStandups(db, b.owner.id, b.org.id)).map((x) => x.id)).not.toContain(s.id);
  });
});

describe("retros", () => {
  it("enforces phases, the vote limit, anonymity and links action items to tasks", async () => {
    const r = await createRetro(db, a.member.id, a.org.id, { title: "Sprint 12", projectId: a.project.id, votesPerPerson: 2 });
    expect(r.columns).toEqual(["Went well", "To improve", "Action items"]);
    await expect(createRetro(db, a.viewer.id, a.org.id, { title: "x" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });

    const good = await addRetroItem(db, a.member.id, a.org.id, r.id, { column: "Went well", body: "Pairing" });
    const bad = await addRetroItem(db, a.admin.id, a.org.id, r.id, { column: "To improve", body: "Flaky CI" });
    const act = await addRetroItem(db, a.admin.id, a.org.id, r.id, { column: "Action items", body: "Fix the flaky CI job" });
    await expect(addRetroItem(db, a.member.id, a.org.id, r.id, { column: "Nope", body: "x" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(editRetroItem(db, a.member.id, a.org.id, bad.id, { body: "mine now" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await editRetroItem(db, a.member.id, a.org.id, good.id, { body: "Pairing sessions" });

    // Voting is closed while collecting; phases move one step at a time, only by the creator or an admin.
    await expect(voteRetroItem(db, a.member.id, a.org.id, good.id, true)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(setRetroPhase(db, a.owner.id, a.org.id, r.id, "done")).rejects.toMatchObject({ code: "VALIDATION" });
    const outsider = await makeUser("Retro Member");
    await addMember(a.org.id, outsider.id, "member");
    await expect(setRetroPhase(db, outsider.id, a.org.id, r.id, "voting")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setRetroPhase(db, a.member.id, a.org.id, r.id, "voting");

    await expect(addRetroItem(db, a.member.id, a.org.id, r.id, { column: "Went well", body: "late" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(deleteRetroItem(db, a.member.id, a.org.id, good.id)).rejects.toMatchObject({ code: "VALIDATION" });

    await voteRetroItem(db, a.member.id, a.org.id, bad.id, true);
    await voteRetroItem(db, a.member.id, a.org.id, bad.id, true); // same card twice counts once
    const left = await voteRetroItem(db, a.member.id, a.org.id, act.id, true);
    expect(left.votesLeft).toBe(0);
    await expect(voteRetroItem(db, a.member.id, a.org.id, good.id, true)).rejects.toMatchObject({ code: "VALIDATION" });
    await voteRetroItem(db, a.member.id, a.org.id, act.id, false);
    await voteRetroItem(db, a.member.id, a.org.id, good.id, true);
    await voteRetroItem(db, a.admin.id, a.org.id, bad.id, true);

    const board = await getRetroBoard(db, a.member.id, a.org.id, r.id);
    expect(board.votesLeft).toBe(0);
    const byId = new Map(board.items.map((i) => [i.id, i]));
    expect(byId.get(bad.id)!.votes).toBe(2);
    expect(byId.get(bad.id)!.votedByMe).toBe(true);
    // Anonymous: others' authors are hidden, my own card shows me.
    expect(byId.get(bad.id)!.authorId).toBeNull();
    expect(byId.get(bad.id)!.authorName).toBeNull();
    expect(byId.get(good.id)!.authorId).toBe(a.member.id);
    expect(byId.get(good.id)!.mine).toBe(true);

    await setRetroPhase(db, a.member.id, a.org.id, r.id, "done");
    await expect(voteRetroItem(db, a.admin.id, a.org.id, good.id, true)).rejects.toMatchObject({ code: "VALIDATION" });

    const made = await retroItemToTask(db, a.member.id, a.org.id, act.id, a.project.id);
    expect(made.ref).toMatch(/^ENG-\d+$/);
    const [task] = await db.select().from(tasks).where(eq(tasks.id, made.taskId));
    expect(task!.title).toBe("Fix the flaky CI job");
    expect(task!.columnId).toBe(a.columns[0]!.id);
    const after = await getRetroBoard(db, a.member.id, a.org.id, r.id);
    expect(after.items.find((i) => i.id === act.id)).toMatchObject({ taskId: made.taskId, taskRef: made.ref });
    await expect(retroItemToTask(db, a.member.id, a.org.id, act.id, a.project.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("shows authors when the retro isn't anonymous", async () => {
    const r = await createRetro(db, a.admin.id, a.org.id, { title: "Open retro", anonymous: false });
    await addRetroItem(db, a.admin.id, a.org.id, r.id, { column: "Went well", body: "Demos" });
    const board = await getRetroBoard(db, a.viewer.id, a.org.id, r.id);
    expect(board.items[0]).toMatchObject({ authorId: a.admin.id, mine: false });
    expect(board.canContribute).toBe(false);
  });

  it("isolates tenants", async () => {
    const r = await createRetro(db, a.member.id, a.org.id, { title: "Iso retro" });
    const item = await addRetroItem(db, a.member.id, a.org.id, r.id, { column: "Action items", body: "Do it" });
    await expect(getRetroBoard(db, b.owner.id, b.org.id, r.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(addRetroItem(db, b.owner.id, b.org.id, r.id, { column: "Went well", body: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(voteRetroItem(db, b.owner.id, b.org.id, item.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setRetroPhase(db, b.owner.id, b.org.id, r.id, "voting")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteRetro(db, b.owner.id, b.org.id, r.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A task can't be made in another tenant's project.
    await expect(retroItemToTask(db, a.member.id, a.org.id, item.id, b.project.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createRetro(db, b.owner.id, b.org.id, { title: "x", projectId: a.project.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listRetros(db, b.owner.id, b.org.id)).map((x) => x.id)).not.toContain(r.id);
    await deleteRetro(db, a.member.id, a.org.id, r.id);
  });
});
