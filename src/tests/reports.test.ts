import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLogs, outbox, reportSubscriptions, tasks, timeEntries } from "@/db/schema";
import { csvCell, mySubscriptions, reportCsv, resolveRange, runReport, sendDueReportEmails, setReportSubscription, toCsv } from "@/server/services/reports";
import { makeTenant, testDb } from "./helpers";
import type { DB } from "@/db";

const DAY = 86_400_000;
// Fixed clock (a Monday) so the numbers never depend on today's date.
const NOW = new Date("2026-06-15T12:00:00Z");
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);
const RANGE = { from: "2026-06-01", to: "2026-06-15" };

let db: DB;
let A: Awaited<ReturnType<typeof makeTenant>>;
let B: Awaited<ReturnType<typeof makeTenant>>;
let n = 100;

async function seedTask(opts: { title: string; col: number; createdAt: string; doneAt?: string; dueDate?: string; assigneeId?: string | null; estimateHours?: number }) {
  const [t] = await db
    .insert(tasks)
    .values({
      organizationId: A.org.id, projectId: A.project.id, columnId: A.columns[opts.col]!.id, taskNumber: ++n, title: opts.title, position: n * 1000,
      createdAt: at(opts.createdAt), dueDate: opts.dueDate ?? null, assigneeId: opts.assigneeId ?? null, estimateHours: opts.estimateHours ?? null,
    })
    .returning();
  if (opts.doneAt) {
    await db.insert(auditLogs).values({
      organizationId: A.org.id, actorId: A.member.id, action: "TASK_MOVED", entityType: "task", entityId: t!.id,
      metadata: { fromColumnId: A.columns[1]!.id, targetColumnId: A.columns[opts.col]!.id }, createdAt: at(opts.doneAt),
    });
  }
  return t!;
}

beforeAll(async () => {
  db = await testDb();
  A = await makeTenant("RepA");
  B = await makeTenant("RepB");
  const last = A.columns.length - 1;
  await seedTask({ title: "done 1", col: last, createdAt: "2026-06-02", doneAt: "2026-06-04" }); // 2 days
  await seedTask({ title: "done 2", col: last, createdAt: "2026-06-03", doneAt: "2026-06-10" }); // 7 days
  await seedTask({ title: "done before range", col: last, createdAt: "2026-05-01", doneAt: "2026-05-10" });
  const o1 = await seedTask({ title: "late", col: 1, createdAt: "2026-06-01", dueDate: "2026-06-10", assigneeId: A.member.id, estimateHours: 3 });
  await seedTask({ title: "soon", col: 0, createdAt: "2026-06-01", dueDate: "2026-06-20", assigneeId: A.member.id, estimateHours: 2 });
  await seedTask({ title: "late unassigned", col: 0, createdAt: "2026-06-01", dueDate: "2026-06-01" });
  // Time: 2 h billable + 1 h non-billable in range for the member; 30 min outside the range for the admin.
  await db.insert(timeEntries).values([
    { organizationId: A.org.id, taskId: o1.id, userId: A.member.id, startedAt: at("2026-06-05"), endedAt: at("2026-06-05"), minutes: 120, billable: true },
    { organizationId: A.org.id, taskId: o1.id, userId: A.member.id, startedAt: at("2026-06-06"), endedAt: at("2026-06-06"), minutes: 60, billable: false },
    { organizationId: A.org.id, taskId: o1.id, userId: A.admin.id, startedAt: at("2026-05-01"), endedAt: at("2026-05-01"), minutes: 30, billable: true },
  ]);
});

describe("report numbers", () => {
  it("throughput counts tasks finished per week in the range", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "throughput", ...RANGE }, NOW);
    expect(r.rows).toEqual([{ week: "2026-06-01", done: 1 }, { week: "2026-06-08", done: 1 }, { week: "2026-06-15", done: 0 }]);
    expect(r.summary).toMatch(/^2 tasks finished/);
  });

  it("cycle time: median and 85th percentile days, per project", async () => {
    const r = await runReport(db, A.viewer.id, A.org.id, { report: "cycleTime", ...RANGE }, NOW);
    expect(r.rows).toEqual([{ project: "RepA Project", done: 2, medianDays: 2, p85Days: 7 }]);
  });

  it("overdue: open tasks past due, by assignee and project", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "overdue", ...RANGE }, NOW);
    const total = r.rows.reduce((s, x) => s + Number(x.count), 0);
    expect(total).toBe(2);
    expect(r.rows).toContainEqual({ assignee: A.member.name, project: "RepA Project", count: 1, oldestDue: "2026-06-10", daysLate: 5 });
    expect(r.rows).toContainEqual(expect.objectContaining({ assignee: "Unassigned", count: 1, oldestDue: "2026-06-01" }));
  });

  it("workload: open tasks and estimate hours per person", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "workload" }, NOW);
    expect(r.rows).toContainEqual({ assignee: A.member.name, open: 2, estimateHours: 5, overdue: 1, dueThisWeek: 1 });
    // The tenant's starter task + the unassigned late one.
    expect(r.rows).toContainEqual(expect.objectContaining({ assignee: "Unassigned", open: 2, overdue: 1 }));
  });

  it("time logged: hours per person and per project, billable split, range respected", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "timeLogged", ...RANGE }, NOW);
    expect(r.rows).toEqual([
      { group: "Person", name: A.member.name, hours: 3, billableHours: 2, nonBillableHours: 1 },
      { group: "Project", name: "RepA Project", hours: 3, billableHours: 2, nonBillableHours: 1 },
    ]);
  });

  it("project health: open, done, overdue, % done", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "projectHealth", ...RANGE }, NOW);
    expect(r.rows).toEqual([{ project: "RepA Project", open: 4, done: 3, overdue: 2, doneInRange: 2, percentDone: 43 }]);
  });

  it("project filter and range defaults", async () => {
    const r = await runReport(db, A.member.id, A.org.id, { report: "throughput", projectId: A.project.id }, NOW);
    expect(r.range).toEqual({ from: "2026-05-17", to: "2026-06-15" });
    expect(() => resolveRange("2026-06-10", "2026-06-01")).toThrow();
    expect(() => resolveRange("2025-01-01", "2026-06-01")).toThrow();
  });
});

describe("CSV", () => {
  it("escapes quotes, commas and newlines", () => {
    expect(toCsv([{ a: 'x,"y"', b: "line\nbreak", c: 3 }])).toBe('a,b,c\r\n"x,""y""","line\nbreak",3\r\n');
  });

  it("guards against formula injection but leaves numbers alone", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
  });

  it("exports a report with a filename", async () => {
    const { csv, filename } = await reportCsv(db, A.member.id, A.org.id, { report: "throughput", ...RANGE }, NOW);
    expect(filename).toMatch(/-throughput-2026-06-01-to-2026-06-15\.csv$/);
    expect(csv.split("\r\n")[0]).toBe("Week of,Tasks done");
  });
});

describe("tenant isolation", () => {
  it("another workspace's member is refused, and can't filter by a foreign project", async () => {
    await expect(runReport(db, B.member.id, A.org.id, { report: "workload" }, NOW)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    await expect(runReport(db, A.member.id, A.org.id, { report: "workload", projectId: B.project.id }, NOW)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setReportSubscription(db, B.member.id, A.org.id, "workload", "weekly")).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    const other = await runReport(db, B.member.id, B.org.id, { report: "projectHealth", ...RANGE }, NOW);
    expect(other.rows).toEqual([expect.objectContaining({ project: "RepB Project", open: 1, done: 0 })]);
  });
});

describe("subscriptions", () => {
  const mails = async (to: string) => db.select().from(outbox).where(eq(outbox.to, to));

  it("emails each due subscription once per period", async () => {
    await setReportSubscription(db, A.member.id, A.org.id, "throughput", "weekly");
    await setReportSubscription(db, A.admin.id, A.org.id, "overdue", "daily");
    expect(await mySubscriptions(db, A.member.id, A.org.id)).toEqual([expect.objectContaining({ report: "throughput", frequency: "weekly" })]);

    expect(await sendDueReportEmails(db, NOW)).toBe(2);
    const first = await mails(A.member.email);
    expect(first).toHaveLength(1);
    expect(first[0]!.subject).toContain("Throughput");
    expect(first[0]!.body).toContain(`/w/${A.org.slug}/reports?report=throughput`);

    expect(await sendDueReportEmails(db, new Date(NOW.getTime() + 3_600_000))).toBe(0);
    expect(await sendDueReportEmails(db, new Date(NOW.getTime() + DAY))).toBe(1); // daily only
    expect(await mails(A.admin.email)).toHaveLength(2);
    expect(await sendDueReportEmails(db, new Date(NOW.getTime() + 7 * DAY))).toBe(2);
    expect(await mails(A.member.email)).toHaveLength(2);
  });

  it("unsubscribing stops the emails", async () => {
    await setReportSubscription(db, A.member.id, A.org.id, "throughput", "off");
    await setReportSubscription(db, A.admin.id, A.org.id, "overdue", "off");
    expect(await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.organizationId, A.org.id))).toHaveLength(0);
    expect(await sendDueReportEmails(db, new Date(NOW.getTime() + 30 * DAY))).toBe(0);
  });
});
