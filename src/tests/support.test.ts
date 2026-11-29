import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { outbox, supportConversations, supportMessages, users } from "@/db/schema";
import {
  autoAnswer, draftAutoAnswer, getMyChat, getSupportThread, listSupportInbox, markReadByCustomer, myUnreadSupport, replyAsSupport, sendCustomerMessage, setSupportStatus, supportUnreadTotal,
} from "@/server/services/support";
import { matchGuide } from "@/lib/support-guide";
import { makeTenant, makeUser, testDb } from "./helpers";
import type { DB } from "@/db";

let db: DB;
let boss: Awaited<ReturnType<typeof makeUser>>;
const saved = { ids: process.env.PLATFORM_ADMIN_USER_IDS, emails: process.env.PLATFORM_ADMIN_EMAILS };

beforeAll(async () => {
  db = await testDb();
  boss = await makeUser("Support Boss");
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, boss.id));
  process.env.PLATFORM_ADMIN_USER_IDS = boss.id;
  process.env.PLATFORM_ADMIN_EMAILS = "";
});

afterAll(() => {
  process.env.PLATFORM_ADMIN_USER_IDS = saved.ids;
  process.env.PLATFORM_ADMIN_EMAILS = saved.emails;
});

const mailsTo = async (email: string) => db.select().from(outbox).where(eq(outbox.to, email));

describe("automatic first reply", () => {
  it("matches everyday wording to the right part of the guide", () => {
    expect(matchGuide("How do I add a teammate to my sprint board?").map((s) => s.id)).toContain("members");
    expect(matchGuide("how do i add a temmate to my sprint board")[0]!.id).toBe("members");
    expect(matchGuide("where can I download my invoice")[0]!.id).toBe("billing");
    expect(matchGuide("my authenticator code doesn't work").map((s) => s.id)).toContain("twofa");
    expect(matchGuide("hi")).toEqual([]);
  });

  it("drafts guide answers, or a friendly hand-off when nothing fits", () => {
    const a = draftAutoAnswer("How do I invite a colleague?");
    expect(a).toContain("Sidebar → Workspace → Members");
    expect(a).toContain("/how-it-works#members");
    expect(draftAutoAnswer("Bug: zzzz qqqq")).toMatch(/what you clicked/);
    expect(draftAutoAnswer("blorp flarn wibble")).toMatch(/A person from our team will reply/);
  });

  it("answers once per batch, stays out of the inbox preview, and keeps the conversation unread for the team", async () => {
    const cust = await makeUser("Auto");
    const first = await sendCustomerMessage(db, cust.id, { body: "How do I invite my colleague?" });
    expect(first.autoReply).toBe(true);
    const auto = await autoAnswer(db, first.conversationId, "How do I invite my colleague?");
    expect(auto!.automated).toBe(true);
    expect(auto!.fromSupport).toBe(true);
    const second = await sendCustomerMessage(db, cust.id, { body: "thanks, one more question" });
    expect(second.autoReply).toBe(false); // same unread batch

    const chat = await getMyChat(db, cust.id);
    expect(chat.messages.map((m) => m.automated)).toEqual([false, true, false]);
    const row = (await listSupportInbox(db, boss.id)).find((r) => r.id === first.conversationId)!;
    expect(row.unread).toBe(2);
    expect(row.preview).toBe("thanks, one more question");

    // After a person replies, the bot stays quiet for a while even on a new batch.
    await replyAsSupport(db, boss.id, first.conversationId, "Hi! Sidebar → Members → Invite.");
    const third = await sendCustomerMessage(db, cust.id, { body: "How do I invite another colleague?" });
    expect(third.autoReply).toBe(false);
  });
});

describe("support chat", () => {
  it("a customer only ever sees their own conversation, and follow-ups reuse it", async () => {
    const T = await makeTenant("Chat");
    await sendCustomerMessage(db, T.member.id, { body: "Bug: the board won't load", organizationId: T.org.id, page: "/w/x/p/1" });
    await sendCustomerMessage(db, T.member.id, { body: "Still broken" });
    await sendCustomerMessage(db, T.viewer.id, { body: "Billing: invoice?" });

    const mine = await getMyChat(db, T.member.id);
    expect(mine.messages.map((m) => m.body)).toEqual(["Bug: the board won't load", "Still broken"]);
    const theirs = await getMyChat(db, T.viewer.id);
    expect(theirs.messages.map((m) => m.body)).toEqual(["Billing: invoice?"]);
    expect(theirs.conversation!.id).not.toBe(mine.conversation!.id);

    const [c] = await db.select().from(supportConversations).where(eq(supportConversations.id, mine.conversation!.id));
    expect(c!.organizationId).toBe(T.org.id);
    expect(c!.lastPage).toBe("/w/x/p/1");
    expect(c!.unreadForSupport).toBe(2);
  });

  it("drops a workspace the customer doesn't belong to (context, never access) and rejects junk", async () => {
    const A = await makeTenant("Mine");
    const B = await makeTenant("Theirs");
    await sendCustomerMessage(db, A.member.id, { body: "hello", organizationId: B.org.id, page: "https://evil.example" });
    const { conversation } = await getMyChat(db, A.member.id);
    const [c] = await db.select().from(supportConversations).where(eq(supportConversations.id, conversation!.id));
    expect(c!.organizationId).toBeNull();
    expect(c!.lastPage).toBeNull();
    await expect(sendCustomerMessage(db, A.member.id, { body: "   " })).rejects.toThrow();
    await expect(sendCustomerMessage(db, A.member.id, { body: "x".repeat(2001) })).rejects.toThrow();
  });

  it("rate-limits a flood of messages", async () => {
    const u = await makeUser("Flooder");
    for (let i = 0; i < 20; i++) await sendCustomerMessage(db, u.id, { body: `msg ${i}` });
    await expect(sendCustomerMessage(db, u.id, { body: "one more" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("emails the team once per batch of unread messages", async () => {
    const u = await makeUser("Batcher");
    const before = (await mailsTo(boss.email)).length;
    await sendCustomerMessage(db, u.id, { body: "first" });
    await sendCustomerMessage(db, u.id, { body: "second" });
    const after = await mailsTo(boss.email);
    expect(after.length).toBe(before + 1);
  });

  it("only the SyncSprint team can open the inbox", async () => {
    const T = await makeTenant("Snoop");
    await expect(listSupportInbox(db, T.owner.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(supportUnreadTotal(db, T.owner.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const victim = await makeUser("Victim2");
    await sendCustomerMessage(db, victim.id, { body: "private" });
    const vc = (await getMyChat(db, victim.id)).conversation!;
    await expect(getSupportThread(db, T.owner.id, vc.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(replyAsSupport(db, T.owner.id, vc.id, "hi")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setSupportStatus(db, T.owner.id, vc.id, "closed")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("round-trip: inbox → read → reply → customer unread → closed → reopened by the customer", async () => {
    const cust = await makeUser("Roundtrip");
    await sendCustomerMessage(db, cust.id, { body: "How do I invite people?" });
    const convId = (await getMyChat(db, cust.id)).conversation!.id;

    const inbox = await listSupportInbox(db, boss.id, "open");
    const row = inbox.find((r) => r.id === convId)!;
    expect(row.unread).toBe(1);
    expect(row.preview).toBe("How do I invite people?");
    expect(inbox.findIndex((r) => r.unread === 0)).not.toBe(0); // unread first

    const thread = await getSupportThread(db, boss.id, convId);
    expect(thread.messages).toHaveLength(1);
    expect((await listSupportInbox(db, boss.id)).find((r) => r.id === convId)!.unread).toBe(0);

    const reply = await replyAsSupport(db, boss.id, convId, "Settings → Members → Invite.");
    expect(reply.fromSupport).toBe(true);
    expect(await myUnreadSupport(db, cust.id)).toBe(1);
    expect((await mailsTo(cust.email)).length).toBe(1);
    await replyAsSupport(db, boss.id, convId, "Anything else?");
    expect(await myUnreadSupport(db, cust.id)).toBe(2);
    expect((await mailsTo(cust.email)).length).toBe(1); // one email per batch

    const chat = await getMyChat(db, cust.id);
    expect(chat.messages.map((m) => m.fromSupport)).toEqual([false, true, true]);
    await markReadByCustomer(db, cust.id);
    expect(await myUnreadSupport(db, cust.id)).toBe(0);

    await setSupportStatus(db, boss.id, convId, "closed");
    expect((await listSupportInbox(db, boss.id, "closed")).some((r) => r.id === convId)).toBe(true);
    // Writing again after close starts a fresh open conversation (history stays on the old one).
    await sendCustomerMessage(db, cust.id, { body: "One more thing" });
    const latest = (await getMyChat(db, cust.id)).conversation!;
    expect(latest.id).not.toBe(convId);
    expect(latest.status).toBe("open");
    const old = await db.select().from(supportMessages).where(eq(supportMessages.conversationId, convId));
    expect(old).toHaveLength(3);
  });
});
