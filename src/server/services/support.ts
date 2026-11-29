import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { orgMembers, organizations, supportConversations, supportMessages, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { appBaseUrl } from "@/lib/base-url";
import { isPlatformAdmin } from "@/lib/platform";
import { aiConfigured, generateStructured, wrapUntrusted } from "@/lib/ai-router";
import { firstSentence, matchGuide, wherePath } from "@/lib/support-guide";
import { consumeAiQuota } from "@/server/ai/features";
import { requirePlatformAdmin } from "./platform-admin";
import { sendEmail } from "./outbound";

/**
 * Live support chat between customers and the SyncSprint team (platform admins).
 * Customers only ever see their own conversation. The team answers from /platform/support.
 * The workspace a customer writes from is stored as context only; it never grants access to it.
 */

const bodySchema = z.string().trim().min(1, "Write a message first").max(2000, "Keep messages under 2,000 characters");
const MAX_PER_10_MIN = 20;

/** `automated`: the instant first reply from the guide (a support message with no author). */
export type SupportMessage = { id: string; body: string; fromSupport: boolean; automated: boolean; authorName: string | null; createdAt: string };

const toMsg = (m: { id: string; body: string; fromSupport: boolean; authorId?: string | null; authorName: string | null; createdAt: Date }): SupportMessage => ({
  id: m.id, body: m.body, fromSupport: m.fromSupport, automated: m.fromSupport && !m.authorId, authorName: m.authorName, createdAt: m.createdAt.toISOString(),
});

async function messagesOf(conn: DB, conversationId: string, limit = 200) {
  const rows = await conn
    .select({ id: supportMessages.id, body: supportMessages.body, fromSupport: supportMessages.fromSupport, authorId: supportMessages.authorId, authorName: users.name, createdAt: supportMessages.createdAt })
    .from(supportMessages)
    .leftJoin(users, eq(users.id, supportMessages.authorId))
    .where(eq(supportMessages.conversationId, conversationId))
    .orderBy(desc(supportMessages.createdAt))
    .limit(limit);
  return rows.reverse().map(toMsg);
}

/** Everyone who answers support: platform admins by id or (verified) email. */
async function supportTeam(conn: DB) {
  const ids = (process.env.PLATFORM_ADMIN_USER_IDS ?? "").split(",").map((s) => s.trim()).filter((s) => z.string().uuid().safeParse(s).success);
  const emails = (process.env.PLATFORM_ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!ids.length && !emails.length) return [];
  const rows = await conn
    .select({ id: users.id, email: users.email, emailVerified: users.emailVerified, name: users.name })
    .from(users)
    .where(ids.length && emails.length ? sql`${users.id} in ${ids} or lower(${users.email}) in ${emails}` : ids.length ? inArray(users.id, ids) : sql`lower(${users.email}) in ${emails}`);
  return rows.filter((u) => isPlatformAdmin(u));
}

/* -------------------------------- customers -------------------------------- */

/** The customer's latest conversation and its messages (none yet → empty). */
export async function getMyChat(conn: DB, userId: string) {
  const [c] = await conn
    .select({ id: supportConversations.id, status: supportConversations.status, unreadForUser: supportConversations.unreadForUser })
    .from(supportConversations)
    .where(eq(supportConversations.userId, userId))
    .orderBy(desc(supportConversations.lastMessageAt))
    .limit(1);
  if (!c) return { conversation: null, messages: [] as SupportMessage[] };
  return { conversation: c, messages: await messagesOf(conn, c.id) };
}

export async function myUnreadSupport(conn: DB, userId: string) {
  const [row] = await conn.select({ n: sql<number>`coalesce(sum(${supportConversations.unreadForUser}), 0)` }).from(supportConversations).where(eq(supportConversations.userId, userId));
  return Number(row?.n ?? 0);
}

export async function markReadByCustomer(conn: DB, userId: string) {
  await conn.update(supportConversations).set({ unreadForUser: 0 }).where(and(eq(supportConversations.userId, userId), gt(supportConversations.unreadForUser, 0)));
}

export async function sendCustomerMessage(conn: DB, userId: string, raw: { body: string; organizationId?: string | null; page?: string | null }) {
  const body = bodySchema.parse(raw.body);
  const since = new Date(Date.now() - 10 * 60_000);
  const [{ recent }] = await conn
    .select({ recent: count() })
    .from(supportMessages)
    .innerJoin(supportConversations, eq(supportConversations.id, supportMessages.conversationId))
    .where(and(eq(supportConversations.userId, userId), eq(supportMessages.fromSupport, false), gte(supportMessages.createdAt, since)));
  if (Number(recent) >= MAX_PER_10_MIN) throw new AppError("QUOTA_EXCEEDED", "You've sent a lot of messages. Give us a moment to catch up.");

  // Keep the workspace only if the customer really belongs to it (context, never access).
  let organizationId: string | null = null;
  if (raw.organizationId && z.string().uuid().safeParse(raw.organizationId).success) {
    const [m] = await conn.select({ id: orgMembers.id }).from(orgMembers).where(and(eq(orgMembers.organizationId, raw.organizationId), eq(orgMembers.userId, userId))).limit(1);
    if (m) organizationId = raw.organizationId;
  }
  const page = raw.page && raw.page.startsWith("/") ? raw.page.slice(0, 300) : null;

  const result = await conn.transaction(async (tx) => {
    let [c] = await tx.select().from(supportConversations).where(and(eq(supportConversations.userId, userId), eq(supportConversations.status, "open"))).orderBy(desc(supportConversations.lastMessageAt)).limit(1);
    const firstUnread = !c || c.unreadForSupport === 0;
    if (!c) {
      [c] = await tx.insert(supportConversations).values({ userId, organizationId, lastPage: page }).returning();
    }
    const [m] = await tx.insert(supportMessages).values({ conversationId: c!.id, authorId: userId, fromSupport: false, body }).returning();
    await tx
      .update(supportConversations)
      .set({ unreadForSupport: sql`${supportConversations.unreadForSupport} + 1`, lastMessageAt: m!.createdAt, lastPage: page ?? c!.lastPage, organizationId: organizationId ?? c!.organizationId })
      .where(eq(supportConversations.id, c!.id));
    // Answer instantly from the guide at the start of a batch, unless a person from the team replied in the last half hour.
    const [human] = await tx
      .select({ id: supportMessages.id })
      .from(supportMessages)
      .where(and(eq(supportMessages.conversationId, c!.id), eq(supportMessages.fromSupport, true), isNotNull(supportMessages.authorId), gte(supportMessages.createdAt, new Date(Date.now() - 30 * 60_000))))
      .limit(1);
    return { conversationId: c!.id, message: m!, firstUnread, autoReply: firstUnread && !human };
  });

  // Tell the team once per batch of unread messages (not on every line).
  if (result.firstUnread) {
    const [me] = await conn.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    const team = await supportTeam(conn);
    for (const t of team) {
      if (t.id === userId) continue;
      await sendEmail(conn, {
        to: t.email,
        subject: `New support message from ${me?.name ?? "a customer"}`,
        text: `${me?.name ?? "A customer"} (${me?.email ?? "unknown"}) wrote:\n\n${body}\n\nReply in the support inbox: ${appBaseUrl()}/platform/support?c=${result.conversationId}`,
      });
    }
  }
  const [author] = await conn.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  return { message: toMsg({ ...result.message, authorName: author?.name ?? null }), conversationId: result.conversationId, autoReply: result.autoReply };
}

/**
 * The instant first reply: points the customer at the right part of the guide (AI-written when a key is set,
 * otherwise from the guide text). It never marks the conversation as handled; a person still answers.
 */
export async function autoAnswer(conn: DB, conversationId: string, question: string) {
  const [c] = await conn.select({ id: supportConversations.id, organizationId: supportConversations.organizationId }).from(supportConversations).where(eq(supportConversations.id, conversationId)).limit(1);
  if (!c) return null;
  const matches = matchGuide(question, 3);
  let body = draftAutoAnswer(question, matches);
  if (aiConfigured() && matches.length > 0) {
    const res = await generateStructured({
      schema: z.object({ answer: z.string().max(900), covered: z.boolean() }),
      instructions: [
        "You are the first-line helper in SyncSprint's support chat (a project-management app).",
        "Answer the customer's question in 2-4 short, friendly sentences using ONLY the guide sections given. Say exactly where to click.",
        "If the guide sections don't answer it, set covered=false and leave answer empty. Never invent features, prices, or promises. Plain text, no markdown.",
      ].join("\n"),
      prompt: [
        "Guide sections:",
        ...matches.map((s) => `- ${s.title} (where: ${wherePath(s)}): ${s.body}`),
        wrapUntrusted({ question }),
      ].join("\n"),
      fallback: () => ({ answer: "", covered: false }),
      allow: c.organizationId ? () => consumeAiQuota(conn, c.organizationId!) : undefined,
      timeoutMs: 10_000,
    });
    if (res.provider !== "fallback" && res.data.covered && res.data.answer.trim()) {
      body = [res.data.answer.trim(), "", "More in the guide:", ...matches.map((s) => `• ${s.title}: /how-it-works#${s.id}`), "", AUTO_FOOTER].join("\n");
    }
  }
  const [m] = await conn.insert(supportMessages).values({ conversationId, authorId: null, fromSupport: true, body: body.slice(0, 2000) }).returning();
  return toMsg({ ...m!, authorName: null });
}

const AUTO_FOOTER = "If this doesn't solve it, just reply. A person from our team will answer here, usually within a few hours.";

/** The guide-only reply (no AI). Exported for tests. */
export function draftAutoAnswer(question: string, matches = matchGuide(question, 3)) {
  if (matches.length > 0) {
    const lines = matches.map((s) => `• ${s.title}: ${wherePath(s)}\n  ${firstSentence(s.body)}\n  /how-it-works#${s.id}`);
    return ["Here's what usually answers this:", "", ...lines, "", AUTO_FOOTER].join("\n");
  }
  const q = question.trim().toLowerCase();
  if (q.startsWith("bug")) {
    return "Thanks for reporting this. A person from our team will look into it and reply here, usually within a few hours.\n\nIt helps a lot if you tell us what you clicked, what you expected, and what happened instead.";
  }
  if (q.startsWith("billing")) {
    return "Thanks! Your plan, seats and invoices are under Sidebar → Workspace → Billing & plan (/how-it-works#billing).\n\n" + AUTO_FOOTER;
  }
  return "Thanks for your message! A person from our team will reply here, usually within a few hours. We'll email you too, so you can close this window.";
}

/* ------------------------------ SyncSprint team ------------------------------ */

export async function listSupportInbox(conn: DB, adminId: string, status: "open" | "closed" = "open") {
  await requirePlatformAdmin(conn, adminId);
  const rows = await conn
    .select({
      id: supportConversations.id,
      status: supportConversations.status,
      unread: supportConversations.unreadForSupport,
      lastMessageAt: supportConversations.lastMessageAt,
      lastPage: supportConversations.lastPage,
      customerName: users.name,
      customerEmail: users.email,
      orgName: organizations.name,
      orgSlug: organizations.slug,
      plan: organizations.plan,
      preview: sql<string>`(select m.body from support_messages m where m.conversation_id = ${supportConversations.id} and not (m.from_support and m.author_id is null) order by m.created_at desc limit 1)`,
      previewFromSupport: sql<boolean>`(select m.from_support from support_messages m where m.conversation_id = ${supportConversations.id} and not (m.from_support and m.author_id is null) order by m.created_at desc limit 1)`,
    })
    .from(supportConversations)
    .innerJoin(users, eq(users.id, supportConversations.userId))
    .leftJoin(organizations, eq(organizations.id, supportConversations.organizationId))
    .where(eq(supportConversations.status, status))
    .orderBy(desc(sql`${supportConversations.unreadForSupport} > 0`), desc(supportConversations.lastMessageAt))
    .limit(200);
  return rows.map((r) => ({ ...r, lastMessageAt: r.lastMessageAt.toISOString(), preview: (r.preview ?? "").slice(0, 140) }));
}

export async function supportUnreadTotal(conn: DB, adminId: string) {
  await requirePlatformAdmin(conn, adminId);
  const [row] = await conn.select({ n: count() }).from(supportConversations).where(and(eq(supportConversations.status, "open"), gt(supportConversations.unreadForSupport, 0)));
  return Number(row?.n ?? 0);
}

/** Opening a thread marks it read for the team. */
export async function getSupportThread(conn: DB, adminId: string, conversationId: string) {
  await requirePlatformAdmin(conn, adminId);
  if (!z.string().uuid().safeParse(conversationId).success) throw new AppError("NOT_FOUND");
  const [c] = await conn
    .select({
      id: supportConversations.id, status: supportConversations.status, lastPage: supportConversations.lastPage, createdAt: supportConversations.createdAt,
      customerName: users.name, customerEmail: users.email, orgName: organizations.name, orgSlug: organizations.slug, plan: organizations.plan,
    })
    .from(supportConversations)
    .innerJoin(users, eq(users.id, supportConversations.userId))
    .leftJoin(organizations, eq(organizations.id, supportConversations.organizationId))
    .where(eq(supportConversations.id, conversationId))
    .limit(1);
  if (!c) throw new AppError("NOT_FOUND");
  await conn.update(supportConversations).set({ unreadForSupport: 0 }).where(eq(supportConversations.id, conversationId));
  return { conversation: { ...c, createdAt: c.createdAt.toISOString() }, messages: await messagesOf(conn, conversationId) };
}

export async function replyAsSupport(conn: DB, adminId: string, conversationId: string, rawBody: string) {
  await requirePlatformAdmin(conn, adminId);
  const body = bodySchema.parse(rawBody);
  if (!z.string().uuid().safeParse(conversationId).success) throw new AppError("NOT_FOUND");
  const res = await conn.transaction(async (tx) => {
    const [c] = await tx.select().from(supportConversations).where(eq(supportConversations.id, conversationId)).limit(1);
    if (!c) throw new AppError("NOT_FOUND");
    const [m] = await tx.insert(supportMessages).values({ conversationId, authorId: adminId, fromSupport: true, body }).returning();
    await tx
      .update(supportConversations)
      .set({ unreadForUser: sql`${supportConversations.unreadForUser} + 1`, unreadForSupport: 0, lastMessageAt: m!.createdAt, status: "open" })
      .where(eq(supportConversations.id, conversationId));
    return { message: m!, customerId: c.userId, firstUnread: c.unreadForUser === 0 };
  });
  // Email the customer once per batch of replies, so they don't miss it if they closed the app.
  if (res.firstUnread) {
    const [u] = await conn.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, res.customerId)).limit(1);
    if (u && !u.email.endsWith("@demo.syncsprint.local")) {
      await sendEmail(conn, {
        to: u.email,
        subject: "SyncSprint support replied",
        text: `Hi ${u.name.split(/\s+/)[0] || "there"},\n\nWe replied to your message:\n\n${body}\n\nOpen SyncSprint and click the chat bubble in the bottom-right corner to continue: ${appBaseUrl()}/w`,
      });
    }
  }
  const [author] = await conn.select({ name: users.name }).from(users).where(eq(users.id, adminId)).limit(1);
  return toMsg({ ...res.message, authorName: author?.name ?? null });
}

export async function setSupportStatus(conn: DB, adminId: string, conversationId: string, status: "open" | "closed") {
  await requirePlatformAdmin(conn, adminId);
  if (!z.string().uuid().safeParse(conversationId).success) throw new AppError("NOT_FOUND");
  const [c] = await conn.update(supportConversations).set({ status, ...(status === "closed" ? { unreadForSupport: 0 } : {}) }).where(eq(supportConversations.id, conversationId)).returning({ id: supportConversations.id });
  if (!c) throw new AppError("NOT_FOUND");
}

/** Oldest-first list used by tests and exports. */
export async function conversationMessages(conn: DB, conversationId: string) {
  return conn.select().from(supportMessages).where(eq(supportMessages.conversationId, conversationId)).orderBy(asc(supportMessages.createdAt));
}
