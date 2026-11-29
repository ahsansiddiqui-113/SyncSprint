import { describe, expect, it } from "vitest";
import { cleanUtterance, parseSpokenDate, parseVoiceCommand, type ParseContext } from "@/lib/voice/parse";

// Wednesday 2 December 2026.
const TODAY = "2026-12-02";
const ctx: ParseContext = {
  today: TODAY,
  projects: [
    { key: "ENG", name: "Engineering" },
    { key: "MKT", name: "Marketing launch" },
    { key: "WEB", name: "Client website" },
  ],
  members: [{ name: "Sam Okafor" }, { name: "Priya Patel" }, { name: "Alex Rivera" }],
  statuses: ["To do", "In progress", "Review", "Done"],
  currentProjectKey: "ENG",
  currentTaskRef: "ENG-7",
};
const p = (s: string, c: Partial<ParseContext> = {}) => parseVoiceCommand(s, { ...ctx, ...c });

describe("voice: spoken dates", () => {
  const d = (s: string) => parseSpokenDate(s, TODAY);
  it("understands relative days", () => {
    expect(d("today")).toBe("2026-12-02");
    expect(d("tomorrow")).toBe("2026-12-03");
    expect(d("the day after tomorrow")).toBe("2026-12-04");
    expect(d("in 3 days")).toBe("2026-12-05");
    expect(d("in two weeks")).toBe("2026-12-16");
    expect(d("next week")).toBe("2026-12-09");
  });
  it("understands weekdays", () => {
    expect(d("friday")).toBe("2026-12-04");
    expect(d("this friday")).toBe("2026-12-04");
    expect(d("next friday")).toBe("2026-12-11");
    expect(d("monday")).toBe("2026-12-07");
    expect(d("wednesday")).toBe("2026-12-09"); // said on a Wednesday: next week
    expect(d("end of the week")).toBe("2026-12-04");
  });
  it("understands calendar dates and rolls past ones into next year", () => {
    expect(d("5 december")).toBe("2026-12-05");
    expect(d("december 24th")).toBe("2026-12-24");
    expect(d("the 3rd of march")).toBe("2027-03-03");
    expect(d("2027-01-15")).toBe("2027-01-15");
    expect(d("end of the month")).toBe("2026-12-31");
    expect(d("31 june")).toBeNull();
  });
});

describe("voice: cleaning", () => {
  it("drops wake words and politeness", () => {
    expect(cleanUtterance("Hey SyncSprint, could you please open the inbox.")).toBe("open the inbox");
    expect(cleanUtterance("can you create a task to call the bank please")).toBe("create a task to call the bank");
  });
});

describe("voice: creating tasks", () => {
  it("reads title, type, person, priority and date in any order", () => {
    expect(p("Create a bug called login fails on Safari, assign it to Sam, high priority, due Friday")).toEqual({
      kind: "create_task", title: "Login fails on Safari", projectKey: null, assignee: "Sam", priority: "high", type: "bug", due: "2026-12-04", status: null,
    });
  });
  it("finds the project by name or key and keeps 'for' in titles that aren't people", () => {
    expect(p("add a task to update the pricing page for mobile in marketing launch due next week")).toMatchObject({
      kind: "create_task", title: "Update the pricing page for mobile", projectKey: "MKT", due: "2026-12-09", assignee: null,
    });
    expect(p("new ticket in WEB: homepage hero copy")).toMatchObject({ kind: "create_task", projectKey: "WEB", title: "Homepage hero copy", type: "task" });
  });
  it("assigns to me, to a person 'for', and understands urgent / status", () => {
    expect(p("create an urgent task for Priya to fix the webhook retries")).toMatchObject({ kind: "create_task", assignee: "Priya", priority: "urgent", title: "Fix the webhook retries" });
    expect(p("add a high-priority bug: checkout times out")).toMatchObject({ kind: "create_task", type: "bug", priority: "high", title: "Checkout times out" });
    expect(p("log a story in review called export to csv and assign to me")).toMatchObject({ kind: "create_task", type: "story", status: "Review", assignee: "me", title: "Export to csv" });
  });
  it("needs a title", () => {
    expect(p("create a task")).toEqual({ kind: "unknown" });
  });
});

describe("voice: changing one task", () => {
  it("moves by status name or synonym", () => {
    expect(p("move ENG-12 to done")).toEqual({ kind: "update_task", ref: "ENG-12", status: "Done" });
    expect(p("mark eng 12 as complete")).toEqual({ kind: "update_task", ref: "ENG-12", status: "done" });
    expect(p("put task 12 in review")).toEqual({ kind: "update_task", ref: "ENG-12", status: "Review" });
    expect(p("close MKT-3")).toEqual({ kind: "update_task", ref: "MKT-3", status: "done" });
    expect(p("move E N G 4 to in progress")).toEqual({ kind: "update_task", ref: "ENG-4", status: "In progress" });
  });
  it("assigns, reprioritises, reschedules in one sentence", () => {
    expect(p("assign ENG-19 to me and make it urgent")).toEqual({ kind: "update_task", ref: "ENG-19", assignee: "me", priority: "urgent" });
    expect(p("ENG-19 is due tomorrow")).toEqual({ kind: "update_task", ref: "ENG-19", due: "2026-12-03" });
    expect(p("push this task to next monday")).toEqual({ kind: "update_task", ref: "ENG-7", due: "2026-12-07" });
    expect(p("unassign ENG-5")).toEqual({ kind: "update_task", ref: "ENG-5", assignee: null });
    expect(p("set the priority of ENG-5 to low")).toEqual({ kind: "update_task", ref: "ENG-5", priority: "low" });
  });
  it("renames, comments and tracks time", () => {
    expect(p("rename ENG-2 to Checkout v2")).toEqual({ kind: "update_task", ref: "ENG-2", title: "Checkout v2" });
    expect(p("comment on ENG-12: the fix is ready for review")).toEqual({ kind: "comment", ref: "ENG-12", text: "The fix is ready for review" });
    expect(p("start the timer on this task")).toEqual({ kind: "start_timer", ref: "ENG-7" });
    expect(p("stop the timer")).toEqual({ kind: "stop_timer" });
  });
  it("opens a task by key", () => {
    expect(p("open ENG-12")).toEqual({ kind: "navigate", page: "task", ref: "ENG-12" });
  });
  it("ignores keys of projects that don't exist", () => {
    expect(p("move XYZ-12 to done").kind).toBe("unknown");
  });
});

describe("voice: creating other things", () => {
  it("projects with templates, workspaces, docs, goals, sprints", () => {
    expect(p("create a project called Mobile app using the scrum template")).toEqual({ kind: "create_project", name: "Mobile app", template: "builtin:scrum" });
    expect(p("make a new marketing project called Spring launch")).toEqual({ kind: "create_project", name: "Spring launch", template: "builtin:marketing" });
    expect(p("create a workspace called acme studio")).toEqual({ kind: "create_workspace", name: "Acme studio" });
    expect(p("write a doc called Q1 launch plan")).toEqual({ kind: "create_doc", title: "Q1 launch plan" });
    expect(p("create a goal to reach 100 customers by the end of the month")).toEqual({ kind: "create_goal", title: "Reach 100 customers", due: "2026-12-31" });
    expect(p("plan a new sprint in engineering called Sprint 9")).toEqual({ kind: "create_sprint", projectKey: "ENG", name: "Sprint 9" });
  });
  it("invites with spoken emails and roles", () => {
    expect(p("invite sam at acme dot com as an admin")).toEqual({ kind: "invite", email: "sam@acme.com", role: "admin" });
    expect(p("invite ana@client.io as a guest")).toEqual({ kind: "invite", email: "ana@client.io", role: "guest" });
    expect(p("invite priya.p@acme.com")).toEqual({ kind: "invite", email: "priya.p@acme.com", role: "member" });
  });
});

describe("voice: getting around", () => {
  it("opens pages", () => {
    expect(p("go to inbox")).toEqual({ kind: "navigate", page: "inbox" });
    expect(p("show me the billing page")).toEqual({ kind: "navigate", page: "billing" });
    expect(p("open my account")).toEqual({ kind: "navigate", page: "account" });
    expect(p("goals")).toEqual({ kind: "navigate", page: "goals" });
  });
  it("opens projects and views", () => {
    expect(p("open the engineering timeline")).toEqual({ kind: "navigate", page: "project", projectKey: "ENG", view: "timeline" });
    expect(p("open marketing launch")).toEqual({ kind: "navigate", page: "project", projectKey: "MKT", view: null });
    expect(p("show the calendar")).toEqual({ kind: "navigate", page: "project", projectKey: "ENG", view: "calendar" });
    expect(p("show the calendar", { currentProjectKey: null }).kind).toBe("unknown");
  });
  it("searches and helps", () => {
    expect(p("search for invoices")).toEqual({ kind: "search", query: "invoices" });
    expect(p("what can I say")).toEqual({ kind: "help" });
    expect(p("sing me a song")).toEqual({ kind: "unknown" });
  });
});

describe("voice: questions", () => {
  it("about me and dates", () => {
    expect(p("what's assigned to me")).toEqual({ kind: "question", topic: "mine", projectKey: null });
    expect(p("what should I work on next")).toMatchObject({ kind: "question", topic: "mine" });
    expect(p("what's due today")).toEqual({ kind: "question", topic: "due", range: "today", mine: false, projectKey: null });
    expect(p("what do I have due this week")).toMatchObject({ kind: "question", topic: "due", range: "week", mine: true });
    expect(p("anything overdue in marketing launch")).toEqual({ kind: "question", topic: "overdue", mine: false, projectKey: "MKT" });
  });
  it("about statuses, tasks, people and sprints", () => {
    expect(p("what's in review")).toEqual({ kind: "question", topic: "in_status", status: "Review", projectKey: null });
    expect(p("how many tasks are still in progress")).toMatchObject({ kind: "question", topic: "in_status", status: "In progress" });
    expect(p("what's the status of ENG-12")).toEqual({ kind: "question", topic: "task", ref: "ENG-12" });
    expect(p("who is working on ENG-9")).toEqual({ kind: "question", topic: "task", ref: "ENG-9" });
    expect(p("who's overloaded this week")).toEqual({ kind: "question", topic: "workload" });
    expect(p("how's the sprint going")).toEqual({ kind: "question", topic: "sprint", projectKey: null });
    expect(p("any new notifications")).toEqual({ kind: "question", topic: "inbox" });
    expect(p("how long has my timer been running")).toEqual({ kind: "question", topic: "timer" });
    expect(p("give me a summary of engineering")).toEqual({ kind: "question", topic: "summary", projectKey: "ENG" });
  });
});

describe("voice: more task actions", () => {
  it("logs time with durations and days", () => {
    expect(p("log 2 hours on ENG-12")).toEqual({ kind: "log_time", ref: "ENG-12", minutes: 120, date: TODAY });
    expect(p("I spent an hour and a half on ENG-12 yesterday")).toEqual({ kind: "log_time", ref: "ENG-12", minutes: 90, date: "2026-12-01" });
    expect(p("track 45 minutes on this task")).toEqual({ kind: "log_time", ref: "ENG-7", minutes: 45, date: TODAY });
  });
  it("tags, checklists, subtasks and watching", () => {
    expect(p("tag ENG-12 as backend")).toEqual({ kind: "tag", ref: "ENG-12", tag: "backend", on: true });
    expect(p("add the security tag to ENG-12")).toEqual({ kind: "tag", ref: "ENG-12", tag: "security", on: true });
    expect(p("remove the backend tag from ENG-12")).toEqual({ kind: "tag", ref: "ENG-12", tag: "backend", on: false });
    expect(p("add a checklist item to ENG-12: update the docs")).toEqual({ kind: "checklist", ref: "ENG-12", text: "Update the docs" });
    expect(p("add a subtask to ENG-12 called write tests")).toEqual({ kind: "subtask", ref: "ENG-12", title: "Write tests" });
    expect(p("watch ENG-12")).toEqual({ kind: "watch", ref: "ENG-12", on: true });
    expect(p("stop watching ENG-12")).toEqual({ kind: "watch", ref: "ENG-12", on: false });
  });
  it("points, estimates and sprints", () => {
    expect(p("set ENG-12 to 5 points")).toEqual({ kind: "update_task", ref: "ENG-12", points: 5 });
    expect(p("estimate ENG-12 at 2 days")).toEqual({ kind: "update_task", ref: "ENG-12", estimate: 16 });
    expect(p("add ENG-12 to the current sprint")).toEqual({ kind: "update_task", ref: "ENG-12", sprint: "current" });
    expect(p("take ENG-12 out of the sprint")).toEqual({ kind: "update_task", ref: "ENG-12", sprint: "backlog" });
  });
  it("workspace-wide actions", () => {
    expect(p("mark all notifications as read")).toEqual({ kind: "read_all" });
    expect(p("start the next sprint in engineering")).toEqual({ kind: "sprint_action", action: "start", projectKey: "ENG" });
    expect(p("complete the current sprint")).toEqual({ kind: "sprint_action", action: "complete", projectKey: null });
    expect(p("I'm off next friday")).toEqual({ kind: "time_off", start: "2026-12-11", end: "2026-12-11" });
    expect(p("book time off from monday to wednesday")).toEqual({ kind: "time_off", start: "2026-12-07", end: "2026-12-09" });
  });
});
