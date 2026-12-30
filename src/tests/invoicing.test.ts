import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { outbox, timeEntries, timesheets } from "@/db/schema";
import { addDays, startOfWeek } from "@/lib/dates";
import {
  addContact, createClient, deleteClient, getClientOverview, listClients, setClientArchived, setProjectClient, updateClient,
} from "@/server/services/clients";
import {
  addWeekEntry, approveTimesheet, createInvoiceFromTime, createManualInvoice, deleteRate, deleteWeekEntry, getInvoice, getMyWeek, getPublicInvoice,
  groupEntries, invoiceSummary, listInvoices, listRates, listTimesheetsForApproval, markInvoicePaid, previewInvoiceFromTime, rejectTimesheet, reopenTimesheet,
  resolveRate, sendInvoice, setRate, submitTimesheet, today, updateDraftInvoice, updateWeekEntry, voidInvoice,
} from "@/server/services/invoicing";
import { createTask } from "@/server/services/tasks";
import { makeTenant, testDb } from "./helpers";
import type { DB } from "@/db";

let db: DB;
beforeAll(async () => {
  db = await testDb();
});

// A full week in the past, so "no future time" never interferes.
const lastWeek = addDays(startOfWeek(today()), -7);
const mon = lastWeek;
const tue = addDays(lastWeek, 1);

const mailsTo = (email: string) => db.select().from(outbox).where(eq(outbox.to, email));

describe("rate resolution", () => {
  const U = "u1", P = "p1";
  it("prefers member+project, then project, member, client default, workspace default", () => {
    const all = [
      { userId: U, projectId: P, rateCents: 500 },
      { userId: null, projectId: P, rateCents: 400 },
      { userId: U, projectId: null, rateCents: 300 },
      { userId: null, projectId: null, rateCents: 100 },
    ];
    expect(resolveRate(all, { userId: U, projectId: P, clientDefaultCents: 200 })).toBe(500);
    expect(resolveRate(all.slice(1), { userId: U, projectId: P, clientDefaultCents: 200 })).toBe(400);
    expect(resolveRate(all.slice(2), { userId: U, projectId: P, clientDefaultCents: 200 })).toBe(300);
    expect(resolveRate(all.slice(3), { userId: U, projectId: P, clientDefaultCents: 200 })).toBe(200);
    expect(resolveRate(all.slice(3), { userId: U, projectId: P, clientDefaultCents: null })).toBe(100);
    expect(resolveRate([], { userId: U, projectId: P })).toBe(0);
    // Someone else's member+project rate never applies.
    expect(resolveRate([{ userId: "u2", projectId: P, rateCents: 900 }], { userId: U, projectId: P })).toBe(0);
  });

  it("groups by project and rate with exact-minute amounts", () => {
    const base = { userName: "Ann", day: mon, taskId: "t1", ref: "ENG-1", title: "T", projectId: "p1", projectName: "Site" };
    const lines = groupEntries(
      [{ ...base, id: "a", userId: "u1", minutes: 20 }, { ...base, id: "b", userId: "u1", minutes: 20 }, { ...base, id: "c", userId: "u2", minutes: 90 }],
      [{ userId: "u2", projectId: null, rateCents: 20000 }],
      10000,
      "project"
    );
    expect(lines).toHaveLength(2);
    const at100 = lines.find((l) => l.unitCents === 10000)!;
    expect(at100.amountCents).toBe(6700); // 40 min = 0.67 h shown × $100/h
    expect(at100.quantity).toBe(0.67);
    expect(lines.find((l) => l.unitCents === 20000)!.amountCents).toBe(30000);
  });
});

describe("clients", () => {
  it("admins manage clients, contacts and project links; members only read without money", async () => {
    const T = await makeTenant("Cli");
    const c = (await createClient(db, T.admin.id, T.org.id, { name: "Acme", email: "billing@acme.test", defaultRateCents: 12000 }))!;
    await expect(createClient(db, T.admin.id, T.org.id, { name: "Acme" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(createClient(db, T.member.id, T.org.id, { name: "Nope" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await addContact(db, T.admin.id, T.org.id, c.id, { name: "Wile", email: "wile@acme.test", title: "CTO" });
    await setProjectClient(db, T.admin.id, T.org.id, T.project.id, c.id);
    await expect(setProjectClient(db, T.member.id, T.org.id, T.project.id, null)).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await updateClient(db, T.admin.id, T.org.id, c.id, { phone: "555" });

    const asMember = await getClientOverview(db, T.member.id, T.org.id, c.id);
    expect(asMember.projects.map((p) => p.id)).toEqual([T.project.id]);
    expect(asMember.contacts[0]!.name).toBe("Wile");
    expect(asMember.money).toBeNull();
    expect(asMember.client.defaultRateCents).toBeNull();
    expect((await listClients(db, T.member.id, T.org.id))[0]!.outstandingCents).toBeNull();

    const asAdmin = await getClientOverview(db, T.admin.id, T.org.id, c.id);
    expect(asAdmin.money).not.toBeNull();
    expect(asAdmin.client.phone).toBe("555");

    await setClientArchived(db, T.admin.id, T.org.id, c.id, true);
    expect(await listClients(db, T.admin.id, T.org.id)).toHaveLength(0);
    expect(await listClients(db, T.admin.id, T.org.id, { includeArchived: true })).toHaveLength(1);
  });

  it("another workspace's admin is refused", async () => {
    const A = await makeTenant("CliA");
    const B = await makeTenant("CliB");
    const c = (await createClient(db, A.admin.id, A.org.id, { name: "Secret" }))!;
    await expect(getClientOverview(db, B.admin.id, A.org.id, c.id)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    await expect(getClientOverview(db, B.admin.id, B.org.id, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateClient(db, B.admin.id, B.org.id, c.id, { name: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteClient(db, B.admin.id, B.org.id, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Linking someone else's project to your own client fails too.
    const mine = (await createClient(db, B.admin.id, B.org.id, { name: "Mine" }))!;
    await expect(setProjectClient(db, B.admin.id, B.org.id, A.project.id, mine.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("timesheets", () => {
  it("submit locks the week, reject unlocks it, approve locks it for good", async () => {
    const T = await makeTenant("Ts");
    const e = await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: mon, minutes: 90, note: "Kickoff" });
    await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: tue, minutes: 30 });
    let week = await getMyWeek(db, T.member.id, T.org.id, tue);
    expect(week.weekStart).toBe(mon);
    expect(week.rows).toHaveLength(1);
    expect(week.rows[0]!.days.slice(0, 2)).toEqual([90, 30]);
    expect(week.total).toBe(120);
    expect(week.status).toBe("draft");

    await updateWeekEntry(db, T.member.id, T.org.id, e.id, { billable: false });
    await expect(updateWeekEntry(db, T.viewer.id, T.org.id, e.id, { minutes: 5 })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });
    await expect(updateWeekEntry(db, T.admin.id, T.org.id, e.id, { minutes: 5 })).rejects.toMatchObject({ code: "FORBIDDEN" });

    await submitTimesheet(db, T.member.id, T.org.id, mon);
    await expect(addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: tue, minutes: 10 })).rejects.toMatchObject({ code: "CONFLICT" });

    const queue = await listTimesheetsForApproval(db, T.admin.id, T.org.id);
    expect(queue.map((s) => s.userId)).toEqual([T.member.id]);
    expect(queue[0]!.total).toBe(120);
    await expect(listTimesheetsForApproval(db, T.member.id, T.org.id)).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });

    await rejectTimesheet(db, T.admin.id, T.org.id, queue[0]!.id, "Kickoff was 60 minutes");
    expect((await mailsTo(T.member.email)).some((m) => m.subject?.includes("sent back") && m.body?.includes("Kickoff was 60 minutes"))).toBe(true);
    week = await getMyWeek(db, T.member.id, T.org.id, mon);
    expect(week.status).toBe("rejected");
    expect(week.decisionNote).toBe("Kickoff was 60 minutes");
    await updateWeekEntry(db, T.member.id, T.org.id, e.id, { minutes: 60 });

    await submitTimesheet(db, T.member.id, T.org.id, mon);
    await approveTimesheet(db, T.admin.id, T.org.id, queue[0]!.id);
    expect((await mailsTo(T.member.email)).some((m) => m.subject?.includes("approved"))).toBe(true);
    await expect(updateWeekEntry(db, T.member.id, T.org.id, e.id, { minutes: 30 })).rejects.toThrow(/approved and locked/);
    await expect(deleteWeekEntry(db, T.member.id, T.org.id, e.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(approveTimesheet(db, T.admin.id, T.org.id, queue[0]!.id)).rejects.toMatchObject({ code: "CONFLICT" });

    await reopenTimesheet(db, T.admin.id, T.org.id, queue[0]!.id, "Fix the note");
    await deleteWeekEntry(db, T.member.id, T.org.id, e.id);
    expect((await getMyWeek(db, T.member.id, T.org.id, mon)).total).toBe(30);
  });

  it("refuses an empty week and other workspaces' admins", async () => {
    const A = await makeTenant("TsA");
    const B = await makeTenant("TsB");
    await expect(submitTimesheet(db, A.member.id, A.org.id, mon)).rejects.toMatchObject({ code: "VALIDATION" });
    await addWeekEntry(db, A.member.id, A.org.id, { taskId: A.task.id, day: mon, minutes: 30 });
    const s = await submitTimesheet(db, A.member.id, A.org.id, mon);
    await expect(approveTimesheet(db, B.admin.id, B.org.id, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(approveTimesheet(db, B.admin.id, A.org.id, s.id)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    // Logging time on another workspace's task fails.
    await expect(addWeekEntry(db, B.member.id, B.org.id, { taskId: A.task.id, day: mon, minutes: 30 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("invoices", () => {
  async function setup(label: string) {
    const T = await makeTenant(label);
    const client = (await createClient(db, T.admin.id, T.org.id, { name: `${label} Client`, email: `ap-${label.toLowerCase()}@client.test`, defaultRateCents: 10000 }))!;
    await setProjectClient(db, T.admin.id, T.org.id, T.project.id, client.id);
    const task2 = await createTask(db, T.member.id, { organizationId: T.org.id, columnId: T.columns[0]!.id, title: "Second" });
    return { ...T, client, task2 };
  }

  it("builds lines from billable time, applies tax, and never bills the same time twice", async () => {
    const T = await setup("Inv");
    await setRate(db, T.admin.id, T.org.id, { userId: T.member.id, rateCents: 15000 }); // member rate beats client default
    await setRate(db, T.admin.id, T.org.id, { userId: T.member.id, rateCents: 12000 }); // replaces, doesn't duplicate
    expect(await listRates(db, T.admin.id, T.org.id)).toHaveLength(1);
    await expect(setRate(db, T.member.id, T.org.id, { rateCents: 1 })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });

    await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: mon, minutes: 60 });
    await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task2.id, day: tue, minutes: 30 });
    await addWeekEntry(db, T.admin.id, T.org.id, { taskId: T.task.id, day: tue, minutes: 120 }); // client default $100
    await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: tue, minutes: 45, billable: false });

    const preview = await previewInvoiceFromTime(db, T.admin.id, T.org.id, { clientId: T.client.id, periodStart: mon, periodEnd: addDays(mon, 6), groupBy: "task", taxPercent: 10 });
    expect(preview.entries).toBe(3);
    expect(preview.unapproved).toBe(3);

    const { invoice, unapproved, entries } = await createInvoiceFromTime(db, T.admin.id, T.org.id, {
      clientId: T.client.id, periodStart: mon, periodEnd: addDays(mon, 6), groupBy: "task", taxPercent: 10,
    });
    expect(entries).toBe(3);
    expect(unapproved).toBe(3);
    // task1: member 60m @120 = 12000, admin 120m @100 = 20000; task2: member 30m @120 = 6000
    expect(invoice.subtotalCents).toBe(38000);
    expect(invoice.totalCents).toBe(41800);
    expect(invoice.number).toBe(1);
    const detail = await getInvoice(db, T.admin.id, T.org.id, invoice.id);
    expect(detail.lines).toHaveLength(3);
    expect(detail.taxCents).toBe(3800);
    expect(detail.timeEntries).toBe(3);

    await expect(createInvoiceFromTime(db, T.admin.id, T.org.id, { clientId: T.client.id, periodStart: mon, periodEnd: addDays(mon, 6) })).rejects.toMatchObject({ code: "VALIDATION" });
    // Invoiced time can't be changed by its author.
    const [billed] = await db.select().from(timeEntries).where(and(eq(timeEntries.invoiceId, invoice.id), eq(timeEntries.userId, T.member.id)));
    await expect(updateWeekEntry(db, T.member.id, T.org.id, billed!.id, { minutes: 1 })).rejects.toThrow(/already on an invoice/);

    // Void releases the time; a new invoice picks it up with the next number.
    const voided = await voidInvoice(db, T.admin.id, T.org.id, invoice.id);
    expect(voided.released).toBe(3);
    const again = await createInvoiceFromTime(db, T.admin.id, T.org.id, { clientId: T.client.id, periodStart: mon, periodEnd: addDays(mon, 6), groupBy: "project" });
    expect(again.invoice.number).toBe(2);
    expect(again.invoice.subtotalCents).toBe(38000);
    expect((await getInvoice(db, T.admin.id, T.org.id, again.invoice.id)).lines).toHaveLength(2); // one per rate
    await deleteRate(db, T.admin.id, T.org.id, (await listRates(db, T.admin.id, T.org.id))[0]!.id);
  });

  it("only approved weeks are excluded from the warning", async () => {
    const T = await setup("Appr");
    await addWeekEntry(db, T.member.id, T.org.id, { taskId: T.task.id, day: mon, minutes: 60 });
    const s = await submitTimesheet(db, T.member.id, T.org.id, mon);
    await approveTimesheet(db, T.admin.id, T.org.id, s.id);
    await addWeekEntry(db, T.admin.id, T.org.id, { taskId: T.task.id, day: mon, minutes: 60 });
    const r = await createInvoiceFromTime(db, T.admin.id, T.org.id, { clientId: T.client.id, periodStart: mon, periodEnd: mon });
    expect(r.entries).toBe(2);
    expect(r.unapproved).toBe(1);
  });

  it("drafts are editable, sending emails the client, paid and void follow the rules", async () => {
    const T = await setup("Man");
    const inv = await createManualInvoice(db, T.admin.id, T.org.id, { clientId: T.client.id, lines: [{ description: "Setup fee", quantity: 1, unitCents: 50000 }], taxPercent: 0 });
    const edited = await updateDraftInvoice(db, T.admin.id, T.org.id, inv.id, {
      lines: [{ description: "Setup fee", quantity: 1, unitCents: 50000 }, { description: "Licences", quantity: 3, unitCents: 1999 }],
      taxPercent: 7.5,
      notes: "Thanks!",
    });
    expect(edited.subtotalCents).toBe(55997);
    expect(edited.totalCents).toBe(55997 + Math.round(55997 * 0.075));

    const sent = await sendInvoice(db, T.admin.id, T.org.id, inv.id);
    expect(sent.emailedTo).toBe(T.client.email);
    const mails = await mailsTo(T.client.email!);
    expect(mails.some((m) => m.body?.includes(`/invoice/${inv.publicToken}`))).toBe(true);
    await expect(updateDraftInvoice(db, T.admin.id, T.org.id, inv.id, { notes: "x" })).rejects.toMatchObject({ code: "CONFLICT" });

    expect((await listInvoices(db, T.admin.id, T.org.id, { status: "outstanding" })).map((i) => i.id)).toEqual([inv.id]);
    expect((await invoiceSummary(db, T.admin.id, T.org.id)).outstanding).toBe(edited.totalCents);
    await markInvoicePaid(db, T.admin.id, T.org.id, inv.id);
    const sum = await invoiceSummary(db, T.admin.id, T.org.id);
    expect(sum.paidThisMonth).toBe(edited.totalCents);
    expect(sum.outstanding).toBe(0);
    await expect(voidInvoice(db, T.admin.id, T.org.id, inv.id)).rejects.toMatchObject({ code: "CONFLICT" });
    const overview = await getClientOverview(db, T.admin.id, T.org.id, T.client.id);
    expect(overview.money!.paidCents).toBe(edited.totalCents);
  });

  it("members and other workspaces can't touch invoices", async () => {
    const A = await setup("IsoA");
    const B = await makeTenant("IsoB");
    const inv = await createManualInvoice(db, A.admin.id, A.org.id, { lines: [{ description: "x", quantity: 1, unitCents: 100 }] });
    await expect(createManualInvoice(db, A.member.id, A.org.id, { lines: [] })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await expect(listInvoices(db, A.member.id, A.org.id)).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await expect(getInvoice(db, A.member.id, A.org.id, inv.id)).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    for (const fn of [getInvoice, sendInvoice, markInvoicePaid, voidInvoice] as const) {
      await expect(fn(db, B.admin.id, B.org.id, inv.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(fn(db, B.admin.id, A.org.id, inv.id)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    }
    await expect(updateDraftInvoice(db, B.admin.id, B.org.id, inv.id, { notes: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createInvoiceFromTime(db, B.admin.id, B.org.id, { clientId: A.client.id, periodStart: mon, periodEnd: mon })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listRates(db, B.admin.id, A.org.id)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    await expect(setRate(db, B.admin.id, B.org.id, { projectId: A.project.id, rateCents: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listInvoices(db, B.admin.id, B.org.id)).toEqual([]);
  });

  it("the public link shows the invoice; unknown tokens find nothing", async () => {
    const T = await setup("Pub");
    const inv = await createManualInvoice(db, T.admin.id, T.org.id, { clientId: T.client.id, lines: [{ description: "Design", quantity: 2, unitCents: 7500 }] });
    const pub = await getPublicInvoice(db, inv.publicToken);
    expect(pub!.label).toBe("INV-0001");
    expect(pub!.client!.name).toBe(T.client.name);
    expect(pub!.workspaceName).toBe(T.org.name);
    expect(pub!.totalCents).toBe(15000);
    expect(pub!.lines[0]).not.toHaveProperty("projectId");
    expect(await getPublicInvoice(db, "nope-nope-nope-nope-nope")).toBeNull();
    expect(await getPublicInvoice(db, "../../etc")).toBeNull();
    await voidInvoice(db, T.admin.id, T.org.id, inv.id);
    expect((await getPublicInvoice(db, inv.publicToken))!.status).toBe("void");
  });
});

describe("timesheet rows stay per tenant", () => {
  it("no sheet rows leak across workspaces", async () => {
    const A = await makeTenant("Leak");
    await addWeekEntry(db, A.member.id, A.org.id, { taskId: A.task.id, day: mon, minutes: 15 });
    await submitTimesheet(db, A.member.id, A.org.id, mon);
    const rows = await db.select().from(timesheets).where(eq(timesheets.userId, A.member.id));
    expect(rows.every((r) => r.organizationId === A.org.id)).toBe(true);
  });
});
