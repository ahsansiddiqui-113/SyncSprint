"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/standups";

type StandupInput = { name: string; teamId?: string | null; questions?: string[]; days?: number[]; active?: boolean };

export async function listStandupsAction(organizationId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { standups: await svc.listStandups(db, actor.id, organizationId) };
  });
}

export async function todayStandupsAction(organizationId: string, clientToday: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { today: await svc.todayFor(db, actor.id, organizationId, clientToday) };
  });
}

export async function createStandupAction(organizationId: string, input: StandupInput) {
  return toResult(async () => {
    const actor = await requireActor();
    const s = await svc.createStandup(db, actor.id, organizationId, input);
    return { id: s.id };
  });
}

export async function updateStandupAction(organizationId: string, standupId: string, input: Partial<StandupInput>) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateStandup(db, actor.id, organizationId, standupId, input);
    return {};
  });
}

export async function deleteStandupAction(organizationId: string, standupId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteStandup(db, actor.id, organizationId, standupId);
    return {};
  });
}

export async function submitStandupEntryAction(
  organizationId: string,
  standupId: string,
  input: { date: string; answers: string[]; blocked: boolean; mood?: number | null }
) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.submitEntry(db, actor.id, organizationId, standupId, input);
    return {};
  });
}

export async function standupSummaryAction(organizationId: string, standupId: string, date: string, clientToday?: string) {
  return toResult(async () => {
    const actor = await requireActor();
    const [summary, history] = await Promise.all([
      svc.standupSummary(db, actor.id, organizationId, standupId, date),
      svc.standupHistory(db, actor.id, organizationId, standupId, 14, clientToday),
    ]);
    return { summary, history };
  });
}
