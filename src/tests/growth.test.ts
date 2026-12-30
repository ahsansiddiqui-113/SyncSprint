import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { billingEvents, organizations, platformMetricsDaily, users } from "@/db/schema";
import {
  captureDailyMetrics, createAnnouncement, deleteAnnouncement, dismissAnnouncement, endAnnouncement, growthOverview, isWorkspaceAdmin,
  listAnnouncements, liveAnnouncementsFor, updateAnnouncement,
} from "@/server/services/growth";
import { makeTenant, makeUser, testDb } from "./helpers";
import type { DB } from "@/db";

const DAY = 86_400_000;
let db: DB;
let boss: Awaited<ReturnType<typeof makeUser>>;
let stranger: Awaited<ReturnType<typeof makeUser>>;
const saved = { ids: process.env.PLATFORM_ADMIN_USER_IDS, emails: process.env.PLATFORM_ADMIN_EMAILS };

beforeAll(async () => {
  db = await testDb();
  boss = await makeUser("Growth Boss");
  stranger = await makeUser("Stranger");
  process.env.PLATFORM_ADMIN_USER_IDS = boss.id;
  process.env.PLATFORM_ADMIN_EMAILS = "";
});

afterAll(() => {
  process.env.PLATFORM_ADMIN_USER_IDS = saved.ids;
  process.env.PLATFORM_ADMIN_EMAILS = saved.emails;
});

const payingTeam = (seats: number) => ({ plan: "team" as const, billingStatus: "active" as const, seatsPurchased: seats, currentPeriodEnd: new Date(Date.now() + 200 * DAY) });

describe("owner only", () => {
  it("everyone else gets NOT_FOUND", async () => {
    const t = await makeTenant("GrowNo");
    for (const who of [stranger.id, t.owner.id]) {
      await expect(growthOverview(db, who, 30)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(listAnnouncements(db, who)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(createAnnouncement(db, who, { title: "x", body: "y" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });
});

describe("daily metrics and overview", () => {
  it("captureDailyMetrics is one row per day, refreshed on rerun, and ignores demo workspaces and users", async () => {
    const before = await captureDailyMetrics(db, new Date());
    const real = await makeTenant("GrowReal");
    const demo = await makeTenant("GrowDemo");
    await db.update(organizations).set(payingTeam(10)).where(eq(organizations.id, real.org.id));
    await db.update(organizations).set({ ...payingTeam(40), isDemo: true }).where(eq(organizations.id, demo.org.id));
    await db.update(users).set({ isDemo: true }).where(inArray(users.id, [demo.owner.id, demo.admin.id, demo.member.id, demo.viewer.id]));

    const after = await captureDailyMetrics(db, new Date());
    const again = await captureDailyMetrics(db, new Date());
    expect(again).toEqual(after);
    expect(await db.select().from(platformMetricsDaily).where(eq(platformMetricsDaily.day, after.day))).toHaveLength(1);

    expect(after.workspaces).toBe(before.workspaces + 1);
    expect(after.mrrCents).toBe(before.mrrCents + 3500); // Team: 10 seats × $3.50
    expect(after.paying).toBe(before.paying + 1);
    expect(after.signups).toBe(before.signups + 4); // demo users don't count
    expect(after.users).toBe(before.users + 4);
  });

  it("overview: KPIs, live today point, plan mix, top workspaces, churn", async () => {
    const churner = await makeTenant("GrowChurn");
    await db.insert(billingEvents).values({ organizationId: churner.org.id, source: "polar", type: "lifecycle", summary: "Subscription ended" });
    // An old snapshot inside the window and one outside it.
    const today = new Date().toISOString().slice(0, 10);
    const d10 = new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10);
    const d100 = new Date(Date.now() - 100 * DAY).toISOString().slice(0, 10);
    await db.insert(platformMetricsDaily).values([
      { day: d10, mrrCents: 1000, workspaces: 1, paying: 1, trialing: 0, users: 2, signups: 1 },
      { day: d100, mrrCents: 500, workspaces: 1, paying: 1, trialing: 0, users: 1, signups: 1 },
    ]).onConflictDoNothing();

    const o = await growthOverview(db, boss.id, 30);
    const snap = await captureDailyMetrics(db, new Date());
    expect(o.days).toBe(30);
    expect(o.kpis.mrrCents).toBe(snap.mrrCents);
    expect(o.kpis.arrCents).toBe(snap.mrrCents * 12);
    expect(o.kpis.paying).toBe(snap.paying);
    expect(o.kpis.churned).toBe(1);
    expect(o.kpis.newWorkspaces).toBeGreaterThanOrEqual(3); // GrowNo, GrowReal, GrowChurn (not the demo)
    expect(o.kpis.converted).toBe(1);
    expect(o.kpis.trialConversion).toBe(Math.round((1 / o.kpis.newWorkspaces) * 1000) / 10);
    expect(o.series.map((s) => s.day)).toContain(d10);
    expect(o.series.map((s) => s.day)).not.toContain(d100);
    expect(o.series.at(-1)!.day).toBe(today);
    expect(o.planMix.find((p) => p.plan === "team")).toMatchObject({ workspaces: 1, mrrCents: 3500 });
    expect(o.topWorkspaces[0]).toMatchObject({ name: "GrowReal Org", mrrCents: 3500 });
    expect(o.topWorkspaces.some((w) => w.name === "GrowDemo Org")).toBe(false);

    expect((await growthOverview(db, boss.id, 365)).series.map((s) => s.day)).toContain(d100);
    expect((await growthOverview(db, boss.id, 12345)).days).toBe(30);
  });
});

describe("announcements", () => {
  it("audience, time window, dismissals and ending", async () => {
    const t = await makeTenant("GrowAnn");
    const now = Date.now();
    const all = await createAnnouncement(db, boss.id, { title: "Hello", body: "For everyone", level: "new", linkUrl: "/w" });
    const admins = await createAnnouncement(db, boss.id, { title: "Admins", body: "Billing change", audience: "admins", level: "warning" });
    await createAnnouncement(db, boss.id, { title: "Later", body: "Scheduled", startsAt: new Date(now + DAY) });
    await createAnnouncement(db, boss.id, { title: "Past", body: "Over", startsAt: new Date(now - 3 * DAY), endsAt: new Date(now - DAY) });

    expect(await isWorkspaceAdmin(db, t.admin.id, t.org.id)).toBe(true);
    expect(await isWorkspaceAdmin(db, t.member.id, t.org.id)).toBe(false);
    expect(await isWorkspaceAdmin(db, t.owner.id)).toBe(true);

    const titles = async (userId: string, admin: boolean) => (await liveAnnouncementsFor(db, userId, admin)).map((a) => a.title).sort();
    expect(await titles(t.member.id, false)).toEqual(["Hello"]);
    expect(await titles(t.admin.id, true)).toEqual(["Admins", "Hello"]);
    // The scheduled one shows up once its start passes.
    expect((await liveAnnouncementsFor(db, t.member.id, false, new Date(now + 2 * DAY))).map((a) => a.title).sort()).toEqual(["Hello", "Later"]);

    await dismissAnnouncement(db, t.member.id, all.id);
    await dismissAnnouncement(db, t.member.id, all.id); // idempotent
    expect(await titles(t.member.id, false)).toEqual([]);
    expect(await titles(t.viewer.id, false)).toEqual(["Hello"]);
    expect((await listAnnouncements(db, boss.id)).find((a) => a.id === all.id)!.dismissals).toBe(1);

    await endAnnouncement(db, boss.id, admins.id);
    expect(await titles(t.admin.id, true)).toEqual(["Hello"]);

    await updateAnnouncement(db, boss.id, all.id, { title: "Hello again" });
    expect(await titles(t.viewer.id, false)).toEqual(["Hello again"]);

    await deleteAnnouncement(db, boss.id, all.id);
    expect(await titles(t.viewer.id, false)).toEqual([]);
    await expect(dismissAnnouncement(db, t.member.id, all.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("validates links and the time window", async () => {
    await expect(createAnnouncement(db, boss.id, { title: "x", body: "y", linkUrl: "javascript:alert(1)" })).rejects.toThrow();
    await expect(createAnnouncement(db, boss.id, { title: "x", body: "y", linkUrl: "//evil.example" })).rejects.toThrow();
    await expect(createAnnouncement(db, boss.id, { title: "x", body: "y", startsAt: new Date(Date.now() + DAY), endsAt: new Date() })).rejects.toMatchObject({ code: "VALIDATION" });
    const ok = await createAnnouncement(db, boss.id, { title: "x", body: "y", linkUrl: "https://example.com/changelog" });
    expect(ok.linkUrl).toBe("https://example.com/changelog");
    await deleteAnnouncement(db, boss.id, ok.id);
  });
});
