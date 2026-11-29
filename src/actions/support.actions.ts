"use server";

import { after } from "next/server";
import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/support";

/* Customers: only ever their own conversation (the user id comes from the session). */

export async function getMyChatAction() {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.getMyChat(db, actor.id);
  });
}

export async function myUnreadSupportAction() {
  return toResult(async () => {
    const actor = await requireActor();
    return { unread: await svc.myUnreadSupport(db, actor.id) };
  });
}

export async function markSupportReadAction() {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.markReadByCustomer(db, actor.id);
    return {};
  });
}

export async function sendSupportMessageAction(body: string, context: { organizationId?: string | null; page?: string | null } = {}) {
  return toResult(async () => {
    const actor = await requireActor();
    const sent = await svc.sendCustomerMessage(db, actor.id, { body, organizationId: context.organizationId ?? null, page: context.page ?? null });
    // The instant reply runs after the response, so sending never waits on it; the chat polls for it.
    if (sent.autoReply) {
      after(async () => {
        try {
          await svc.autoAnswer(db, sent.conversationId, body);
        } catch (err) {
          console.warn("[support] auto-answer failed", err);
        }
      });
    }
    return { message: sent.message, autoReply: sent.autoReply };
  });
}

/* SyncSprint team (platform admins); everyone else gets NOT_FOUND. */

export async function supportInboxAction(status: "open" | "closed" = "open") {
  return toResult(async () => {
    const actor = await requireActor();
    return { conversations: await svc.listSupportInbox(db, actor.id, status), unread: await svc.supportUnreadTotal(db, actor.id) };
  });
}

export async function supportThreadAction(conversationId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.getSupportThread(db, actor.id, conversationId);
  });
}

export async function supportReplyAction(conversationId: string, body: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { message: await svc.replyAsSupport(db, actor.id, conversationId, body) };
  });
}

export async function setSupportStatusAction(conversationId: string, status: "open" | "closed") {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setSupportStatus(db, actor.id, conversationId, status);
    return {};
  });
}
