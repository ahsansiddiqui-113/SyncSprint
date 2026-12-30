"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/retros";

export async function listRetrosAction(organizationId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { retros: await svc.listRetros(db, actor.id, organizationId) };
  });
}

export async function createRetroAction(
  organizationId: string,
  input: { title: string; projectId?: string | null; sprintId?: string | null; columns?: string[]; anonymous?: boolean; votesPerPerson?: number }
) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.createRetro(db, actor.id, organizationId, input);
    return { id: r.id };
  });
}

export async function deleteRetroAction(organizationId: string, retroId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteRetro(db, actor.id, organizationId, retroId);
    return {};
  });
}

export async function getRetroBoardAction(organizationId: string, retroId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { board: await svc.getRetroBoard(db, actor.id, organizationId, retroId) };
  });
}

export async function addRetroItemAction(organizationId: string, retroId: string, input: { column: string; body: string }) {
  return toResult(async () => {
    const actor = await requireActor();
    const i = await svc.addRetroItem(db, actor.id, organizationId, retroId, input);
    return { id: i.id };
  });
}

export async function editRetroItemAction(organizationId: string, itemId: string, input: { body?: string; column?: string }) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.editRetroItem(db, actor.id, organizationId, itemId, input);
    return {};
  });
}

export async function deleteRetroItemAction(organizationId: string, itemId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteRetroItem(db, actor.id, organizationId, itemId);
    return {};
  });
}

export async function setRetroPhaseAction(organizationId: string, retroId: string, phase: svc.RetroPhase) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setRetroPhase(db, actor.id, organizationId, retroId, phase);
    return {};
  });
}

export async function voteRetroItemAction(organizationId: string, itemId: string, on: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    return await svc.voteRetroItem(db, actor.id, organizationId, itemId, on);
  });
}

export async function retroItemToTaskAction(organizationId: string, itemId: string, projectId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return await svc.retroItemToTask(db, actor.id, organizationId, itemId, projectId);
  });
}
