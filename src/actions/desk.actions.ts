"use server";

import { db } from "@/db";
import { AppError, toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/desk";

/* ------------------------- public (no sign-in, token only) ------------------------- */

export async function submitPortalRequestAction(
  portalToken: string,
  input: { name: string; email: string; subject: string; body: string; priority?: "low" | "medium" | "high" | "urgent" },
  honeypot = "",
) {
  return toResult(async () => {
    // Bots fill every field, including the invisible one: pretend it worked.
    if (honeypot) return { ref: null as string | null, followUrl: null as string | null };
    const r = await svc.submitPortalRequest(db, portalToken, input);
    return { ref: r.ref as string | null, followUrl: `/help/t/${r.accessToken}` as string | null };
  });
}

export async function requesterTicketAction(accessToken: string) {
  return toResult(async () => {
    const t = await svc.getRequesterTicket(db, accessToken);
    if (!t) throw new AppError("NOT_FOUND", "This request wasn't found");
    return { ticket: t };
  });
}

export async function requesterReplyAction(accessToken: string, body: string) {
  return toResult(async () => svc.requesterReply(db, accessToken, body));
}

/* ------------------------------------ agents ------------------------------------ */

export async function deskQueueAction(organizationId: string, filter: svc.QueueFilter) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.listQueue(db, actor.id, organizationId, filter);
  });
}

export async function deskTicketAction(organizationId: string, ticketId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.getTicket(db, actor.id, organizationId, ticketId);
  });
}

export async function deskReplyAction(organizationId: string, ticketId: string, input: { body: string; internal?: boolean; status?: svc.TicketStatus }) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.replyToTicket(db, actor.id, organizationId, ticketId, input);
  });
}

export async function updateDeskTicketAction(
  organizationId: string,
  ticketId: string,
  input: { status?: svc.TicketStatus; priority?: svc.TicketPriority; assigneeId?: string | null; clientId?: string | null; subject?: string },
) {
  return toResult(async () => {
    const actor = await requireActor();
    const t = await svc.updateTicket(db, actor.id, organizationId, ticketId, input);
    return { status: t.status, priority: t.priority, assigneeId: t.assigneeId };
  });
}

export async function createAgentTicketAction(
  organizationId: string,
  input: { deskId: string; name: string; email: string; subject: string; body: string; priority?: svc.TicketPriority; assigneeId?: string | null; notify?: boolean },
) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.createAgentTicket(db, actor.id, organizationId, input);
  });
}

export async function createTaskFromTicketAction(organizationId: string, ticketId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.createTaskFromTicket(db, actor.id, organizationId, ticketId);
  });
}

export async function applyMacroAction(organizationId: string, ticketId: string, macroId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.applyMacro(db, actor.id, organizationId, ticketId, macroId);
  });
}

/* ------------------------------------ admins ------------------------------------ */

type DeskInput = {
  name?: string; key?: string; intro?: string | null; projectId?: string | null;
  firstResponseMins?: number | null; resolveMins?: number | null; portalEnabled?: boolean;
};

export async function listDesksAction(organizationId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { desks: await svc.listDesks(db, actor.id, organizationId) };
  });
}

export async function createDeskAction(organizationId: string, input: DeskInput & { name: string; key: string }) {
  return toResult(async () => {
    const actor = await requireActor();
    const d = await svc.createDesk(db, actor.id, organizationId, input);
    return { id: d.id };
  });
}

export async function updateDeskAction(organizationId: string, deskId: string, input: DeskInput) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateDesk(db, actor.id, organizationId, deskId, input);
    return {};
  });
}

export async function rotatePortalTokenAction(organizationId: string, deskId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    const d = await svc.rotatePortalToken(db, actor.id, organizationId, deskId);
    return { portalToken: d.portalToken };
  });
}

export async function deleteDeskAction(organizationId: string, deskId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteDesk(db, actor.id, organizationId, deskId);
    return {};
  });
}

export async function createMacroAction(organizationId: string, input: { title: string; body: string; deskId?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    const m = await svc.createMacro(db, actor.id, organizationId, input);
    return { macro: { id: m.id, title: m.title, body: m.body, deskId: m.deskId } };
  });
}

export async function updateMacroAction(organizationId: string, macroId: string, input: { title?: string; body?: string; deskId?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    const m = await svc.updateMacro(db, actor.id, organizationId, macroId, input);
    return { macro: { id: m.id, title: m.title, body: m.body, deskId: m.deskId } };
  });
}

export async function deleteMacroAction(organizationId: string, macroId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteMacro(db, actor.id, organizationId, macroId);
    return {};
  });
}
