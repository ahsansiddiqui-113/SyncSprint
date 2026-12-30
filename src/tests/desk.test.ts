import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { deskTickets, outbox, tasks } from "@/db/schema";
import {
  applyMacro, assignTicket, createAgentTicket, createDesk, createMacro, createTaskFromTicket, deleteDesk, deleteMacro, getPortal, getRequesterTicket,
  getTicket, listDesks, listMacros, listQueue, replyToTicket, requesterReply, rotatePortalToken, setTicketStatus, slaState, submitPortalRequest,
  updateDesk, updateMacro, updateTicket,
} from "@/server/services/desk";
import { makeTenant, testDb } from "./helpers";
import type { DB } from "@/db";

let db: DB;
beforeAll(async () => {
  db = await testDb();
});

const mailsTo = (email: string) => db.select().from(outbox).where(eq(outbox.to, email));
let seq = 0;
const email = () => `requester-${++seq}-${Date.now()}@example.test`;
const req = (e = email(), extra: Partial<{ subject: string; body: string }> = {}) => ({ name: "Rae Quester", email: e, subject: extra.subject ?? "Printer on fire", body: extra.body ?? "Please help, it's smoking." });

async function setup(label: string, opts: { project?: boolean; sla?: boolean } = {}) {
  const T = await makeTenant(label);
  const desk = await createDesk(db, T.admin.id, T.org.id, {
    name: "Help", key: "help", intro: "Ask us anything",
    projectId: opts.project ? T.project.id : null,
    firstResponseMins: opts.sla === false ? null : 60, resolveMins: opts.sla === false ? null : 24 * 60,
  });
  return { ...T, desk };
}

describe("slaState", () => {
  const created = new Date("2026-01-01T10:00:00Z");
  const base = { status: "new" as const, createdAt: created, firstResponseDueAt: new Date("2026-01-01T11:00:00Z"), firstResponseAt: null, resolveDueAt: new Date("2026-01-02T10:00:00Z"), resolvedAt: null };
  it("tracks the first-response target, then resolution", () => {
    expect(slaState({ ...base, firstResponseDueAt: null, resolveDueAt: null }, created)).toBe("none");
    expect(slaState(base, new Date("2026-01-01T10:30:00Z"))).toBe("ok");
    expect(slaState(base, new Date("2026-01-01T10:50:00Z"))).toBe("due_soon");
    expect(slaState(base, new Date("2026-01-01T11:01:00Z"))).toBe("breached");
    const answered = { ...base, status: "open" as const, firstResponseAt: new Date("2026-01-01T10:20:00Z") };
    expect(slaState(answered, new Date("2026-01-01T12:00:00Z"))).toBe("ok");
    expect(slaState(answered, new Date("2026-01-02T05:00:00Z"))).toBe("due_soon");
    expect(slaState(answered, new Date("2026-01-02T11:00:00Z"))).toBe("breached");
    expect(slaState({ ...answered, firstResponseAt: new Date("2026-01-01T12:00:00Z") }, new Date("2026-01-01T12:01:00Z"))).toBe("breached");
  });
  it("reports met or missed once done", () => {
    const done = { ...base, status: "resolved" as const, firstResponseAt: new Date("2026-01-01T10:20:00Z"), resolvedAt: new Date("2026-01-01T15:00:00Z") };
    expect(slaState(done, new Date("2026-03-01T00:00:00Z"))).toBe("ok");
    expect(slaState({ ...done, resolvedAt: new Date("2026-01-03T00:00:00Z") }, new Date("2026-03-01T00:00:00Z"))).toBe("breached");
  });
});

describe("portal", () => {
  it("numbers tickets per desk, sets SLA due times, stores the first message and emails a follow-up link", async () => {
    const T = await setup("Portal");
    expect(await getPortal(db, T.desk.portalToken)).toMatchObject({ name: "Help", intro: "Ask us anything", key: "HELP" });
    const now = new Date();
    const e = email();
    const a = await submitPortalRequest(db, T.desk.portalToken, req(e), now);
    const b = await submitPortalRequest(db, T.desk.portalToken, req(), now);
    expect(a.ref).toBe("HELP-1");
    expect(b.ref).toBe("HELP-2");
    const [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, a.ticketId));
    expect(t!.status).toBe("new");
    expect(t!.firstResponseDueAt!.getTime()).toBe(now.getTime() + 60 * 60_000);
    expect(t!.resolveDueAt!.getTime()).toBe(now.getTime() + 24 * 60 * 60_000);
    const view = await getRequesterTicket(db, a.accessToken);
    expect(view!.messages.map((m) => m.body)).toEqual(["Please help, it's smoking."]);
    const mails = await mailsTo(e);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toContain("[HELP-1]");
    expect(mails[0]!.body).toContain(`/help/t/${a.accessToken}`);
  });

  it("validates input and refuses unknown or disabled portals", async () => {
    const T = await setup("PortalVal");
    await expect(submitPortalRequest(db, T.desk.portalToken, { ...req(), email: "nope" })).rejects.toThrow();
    await expect(submitPortalRequest(db, "nope", req())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await updateDesk(db, T.admin.id, T.org.id, T.desk.id, { portalEnabled: false });
    expect(await getPortal(db, T.desk.portalToken)).toBeNull();
    await expect(submitPortalRequest(db, T.desk.portalToken, req())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await getRequesterTicket(db, "unknown-token")).toBeNull();
  });

  it("rate-limits by email per desk", async () => {
    const T = await setup("Rate");
    const e = email();
    for (let i = 0; i < 5; i++) await submitPortalRequest(db, T.desk.portalToken, req(e));
    await expect(submitPortalRequest(db, T.desk.portalToken, req(e))).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    await expect(submitPortalRequest(db, T.desk.portalToken, req())).resolves.toBeTruthy();
    // Window passes.
    await expect(submitPortalRequest(db, T.desk.portalToken, req(e), new Date(Date.now() + 11 * 60_000))).resolves.toBeTruthy();
  });
});

describe("agent work", () => {
  it("internal notes are never shown to or emailed to the requester; first reply sets first response and opens", async () => {
    const T = await setup("Notes");
    const e = email();
    const s = await submitPortalRequest(db, T.desk.portalToken, req(e));
    await replyToTicket(db, T.member.id, T.org.id, s.ticketId, { body: "Secret: customer is VIP", internal: true });
    let [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.status).toBe("new");
    expect(t!.firstResponseAt).toBeNull();
    expect(await mailsTo(e)).toHaveLength(1); // only the confirmation

    const r = await replyToTicket(db, T.member.id, T.org.id, s.ticketId, { body: "On it!" });
    expect(r.status).toBe("open");
    [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.firstResponseAt).not.toBeNull();
    const firstAt = t!.firstResponseAt!.getTime();
    await replyToTicket(db, T.member.id, T.org.id, s.ticketId, { body: "Second reply", status: "pending" });
    [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.firstResponseAt!.getTime()).toBe(firstAt);
    expect(t!.status).toBe("pending");

    const mails = await mailsTo(e);
    expect(mails).toHaveLength(3);
    expect(mails.some((m) => m.body?.includes("VIP"))).toBe(false);
    const view = await getRequesterTicket(db, s.accessToken);
    expect(view!.messages.map((m) => m.body)).toEqual(["Please help, it's smoking.", "On it!", "Second reply"]);
    expect(JSON.stringify(view)).not.toContain(T.member.email);
    const agent = await getTicket(db, T.viewer.id, T.org.id, s.ticketId);
    expect(agent.messages.filter((m) => m.internal).map((m) => m.body)).toEqual(["Secret: customer is VIP"]);
  });

  it("requester replies reopen pending/resolved tickets; closed ones refuse", async () => {
    const T = await setup("Reopen");
    const s = await submitPortalRequest(db, T.desk.portalToken, req());
    await setTicketStatus(db, T.member.id, T.org.id, s.ticketId, "resolved");
    let [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.resolvedAt).not.toBeNull();
    const r = await requesterReply(db, s.accessToken, "Still broken");
    expect(r.status).toBe("open");
    [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.resolvedAt).toBeNull();
    await setTicketStatus(db, T.member.id, T.org.id, s.ticketId, "pending");
    expect((await requesterReply(db, s.accessToken, "Hello?")).status).toBe("open");
    await setTicketStatus(db, T.member.id, T.org.id, s.ticketId, "closed");
    await expect(requesterReply(db, s.accessToken, "Again")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("viewers read but can't reply or change tickets", async () => {
    const T = await setup("Viewer");
    const s = await submitPortalRequest(db, T.desk.portalToken, req());
    const q = await listQueue(db, T.viewer.id, T.org.id, { deskId: T.desk.id });
    expect(q.tickets.map((x) => x.ref)).toEqual(["HELP-1"]);
    expect(q.counts.new).toBe(1);
    await expect(replyToTicket(db, T.viewer.id, T.org.id, s.ticketId, { body: "hi" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });
    await expect(updateTicket(db, T.viewer.id, T.org.id, s.ticketId, { priority: "high" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });
    await expect(createDesk(db, T.member.id, T.org.id, { name: "X", key: "XX" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
  });

  it("filters the queue by assignee, status and search", async () => {
    const T = await setup("Queue");
    const a = await submitPortalRequest(db, T.desk.portalToken, req(undefined, { subject: "Login fails" }));
    await submitPortalRequest(db, T.desk.portalToken, req(undefined, { subject: "Invoice question" }));
    await assignTicket(db, T.member.id, T.org.id, a.ticketId, T.member.id);
    await expect(assignTicket(db, T.member.id, T.org.id, a.ticketId, T.viewer.id)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await listQueue(db, T.member.id, T.org.id, { assignee: "me" })).tickets.map((t) => t.subject)).toEqual(["Login fails"]);
    expect((await listQueue(db, T.member.id, T.org.id, { assignee: "unassigned" })).tickets.map((t) => t.subject)).toEqual(["Invoice question"]);
    expect((await listQueue(db, T.member.id, T.org.id, { q: "invoice" })).tickets).toHaveLength(1);
    expect((await listQueue(db, T.member.id, T.org.id, { q: "HELP-1" })).tickets.map((t) => t.subject)).toEqual(["Login fails"]);
    await setTicketStatus(db, T.member.id, T.org.id, a.ticketId, "resolved");
    const q = await listQueue(db, T.member.id, T.org.id, {});
    expect(q.tickets).toHaveLength(1);
    expect(q.counts).toMatchObject({ new: 1, resolved: 1 });
    expect((await listQueue(db, T.member.id, T.org.id, { status: "resolved" })).tickets).toHaveLength(1);
  });

  it("creates a task from a ticket in the desk's project and links it", async () => {
    const T = await setup("Escalate", { project: true });
    const s = await submitPortalRequest(db, T.desk.portalToken, req());
    const r = await createTaskFromTicket(db, T.member.id, T.org.id, s.ticketId);
    const [task] = await db.select().from(tasks).where(eq(tasks.id, r.task.id));
    expect(task!.projectId).toBe(T.project.id);
    expect(task!.columnId).toBe(T.columns[0]!.id);
    expect(task!.title).toBe("[HELP-1] Printer on fire");
    const view = await getTicket(db, T.member.id, T.org.id, s.ticketId);
    expect(view.ticket.task?.id).toBe(r.task.id);
    expect(view.ticket.task?.ref).toBe(r.task.ref);
    await expect(createTaskFromTicket(db, T.member.id, T.org.id, s.ticketId)).rejects.toMatchObject({ code: "CONFLICT" });

    const N = await setup("NoProject");
    const s2 = await submitPortalRequest(db, N.desk.portalToken, req());
    await expect(createTaskFromTicket(db, N.member.id, N.org.id, s2.ticketId)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("logs tickets on someone's behalf and fills macros", async () => {
    const T = await setup("Agent");
    const e = email();
    const t = await createAgentTicket(db, T.member.id, T.org.id, { deskId: T.desk.id, name: "Phone Caller", email: e, subject: "Called in", body: "Notes from the call" });
    expect(t.ref).toBe("HELP-1");
    expect(await mailsTo(e)).toHaveLength(1);
    const m = await createMacro(db, T.admin.id, T.org.id, { title: "Thanks", body: "Hi {{first_name}}, thanks for {{ref}}. — {{agent}}" });
    const filled = await applyMacro(db, T.member.id, T.org.id, t.id, m.id);
    expect(filled.body).toBe(`Hi Phone, thanks for HELP-1. — ${T.member.name}`);
    expect((await listMacros(db, T.member.id, T.org.id, T.desk.id)).map((x) => x.title)).toEqual(["Thanks"]);
  });

  it("keys are unique per workspace", async () => {
    const T = await setup("Keys", { sla: false });
    await expect(createDesk(db, T.admin.id, T.org.id, { name: "Other", key: "HELP" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(createDesk(db, T.admin.id, T.org.id, { name: "Bad", key: "h" })).rejects.toThrow();
    const s = await submitPortalRequest(db, T.desk.portalToken, req());
    const [t] = await db.select().from(deskTickets).where(eq(deskTickets.id, s.ticketId));
    expect(t!.firstResponseDueAt).toBeNull();
  });
});

describe("tenant isolation", () => {
  it("another workspace's member gets an error from every agent function", async () => {
    const A = await setup("IsoA", { project: true });
    const B = await setup("IsoB");
    const s = await submitPortalRequest(db, A.desk.portalToken, req());
    const macro = await createMacro(db, A.admin.id, A.org.id, { title: "M", body: "x" });
    const outsider = B.admin.id; // admin of B: strongest role elsewhere

    // Calling with A's org: not a member.
    const viaA: Array<() => Promise<unknown>> = [
      () => listDesks(db, outsider, A.org.id),
      () => createDesk(db, outsider, A.org.id, { name: "X", key: "XX" }),
      () => updateDesk(db, outsider, A.org.id, A.desk.id, { name: "pwn" }),
      () => rotatePortalToken(db, outsider, A.org.id, A.desk.id),
      () => deleteDesk(db, outsider, A.org.id, A.desk.id),
      () => listQueue(db, outsider, A.org.id, {}),
      () => getTicket(db, outsider, A.org.id, s.ticketId),
      () => replyToTicket(db, outsider, A.org.id, s.ticketId, { body: "x" }),
      () => updateTicket(db, outsider, A.org.id, s.ticketId, { status: "closed" }),
      () => createAgentTicket(db, outsider, A.org.id, { deskId: A.desk.id, ...req() }),
      () => createTaskFromTicket(db, outsider, A.org.id, s.ticketId),
      () => listMacros(db, outsider, A.org.id),
      () => createMacro(db, outsider, A.org.id, { title: "x", body: "y" }),
      () => updateMacro(db, outsider, A.org.id, macro.id, { title: "x" }),
      () => deleteMacro(db, outsider, A.org.id, macro.id),
      () => applyMacro(db, outsider, A.org.id, s.ticketId, macro.id),
    ];
    for (const fn of viaA) await expect(fn()).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });

    // Calling with their own org but A's ids: not found.
    const viaB: Array<() => Promise<unknown>> = [
      () => updateDesk(db, outsider, B.org.id, A.desk.id, { name: "pwn" }),
      () => rotatePortalToken(db, outsider, B.org.id, A.desk.id),
      () => deleteDesk(db, outsider, B.org.id, A.desk.id),
      () => getTicket(db, outsider, B.org.id, s.ticketId),
      () => replyToTicket(db, outsider, B.org.id, s.ticketId, { body: "x" }),
      () => updateTicket(db, outsider, B.org.id, s.ticketId, { status: "closed" }),
      () => createAgentTicket(db, outsider, B.org.id, { deskId: A.desk.id, ...req() }),
      () => createTaskFromTicket(db, outsider, B.org.id, s.ticketId),
      () => createMacro(db, outsider, B.org.id, { title: "x", body: "y", deskId: A.desk.id }),
      () => updateMacro(db, outsider, B.org.id, macro.id, { title: "x" }),
      () => deleteMacro(db, outsider, B.org.id, macro.id),
      () => applyMacro(db, outsider, B.org.id, s.ticketId, macro.id),
      () => createDesk(db, outsider, B.org.id, { name: "X", key: "XY", projectId: A.project.id }),
    ];
    for (const fn of viaB) await expect(fn()).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|VALIDATION/) });
    // A ticket in B can't be assigned to A's member.
    const sb = await submitPortalRequest(db, B.desk.portalToken, req());
    await expect(assignTicket(db, outsider, B.org.id, sb.ticketId, A.member.id)).rejects.toMatchObject({ code: "VALIDATION" });
    // B's queue never shows A's tickets.
    expect((await listQueue(db, outsider, B.org.id, { status: "all" })).tickets.every((t) => t.deskId === B.desk.id)).toBe(true);
    // Nothing in A changed.
    const view = await getTicket(db, A.member.id, A.org.id, s.ticketId);
    expect(view.ticket.status).toBe("new");
    expect(view.messages).toHaveLength(1);
    expect((await db.select().from(tasks).where(and(eq(tasks.organizationId, A.org.id), like(tasks.title, "[HELP%")))).length).toBe(0);
  });
});
