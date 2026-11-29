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
