"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/releases";

export async function listReleasesAction(organizationId: string, projectId?: string | null) {
  return toResult(async () => {
    const actor = await requireActor();
    return { releases: await svc.listReleases(db, actor.id, organizationId, projectId) };
  });
}

export async function getReleaseAction(organizationId: string, releaseId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { release: await svc.getRelease(db, actor.id, organizationId, releaseId) };
  });
}

export async function createReleaseAction(organizationId: string, input: { projectId: string; name: string; targetDate?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.createRelease(db, actor.id, organizationId, input);
    return { id: r.id };
  });
}

export async function updateReleaseAction(organizationId: string, releaseId: string, input: { name?: string; targetDate?: string | null; notes?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateRelease(db, actor.id, organizationId, releaseId, input);
    return {};
  });
}

export async function deleteReleaseAction(organizationId: string, releaseId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteRelease(db, actor.id, organizationId, releaseId);
    return {};
  });
}

export async function setReleaseTaskAction(organizationId: string, releaseId: string, taskId: string, linked: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setReleaseTask(db, actor.id, organizationId, releaseId, taskId, linked);
    return {};
  });
}

export async function releaseCandidatesAction(organizationId: string, releaseId: string, q: string, onlyDone = false) {
  return toResult(async () => {
    const actor = await requireActor();
    return { tasks: await svc.releaseCandidates(db, actor.id, organizationId, releaseId, q, onlyDone) };
  });
}

export async function generateReleaseNotesAction(organizationId: string, releaseId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { notes: await svc.generateReleaseNotes(db, actor.id, organizationId, releaseId) };
  });
}

export async function setReleasedAction(organizationId: string, releaseId: string, released: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.setReleased(db, actor.id, organizationId, releaseId, released);
    return { unfinished: r.unfinished };
  });
}

export async function setPublishedAction(organizationId: string, releaseId: string, published: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setPublished(db, actor.id, organizationId, releaseId, published);
    return {};
  });
}

export async function setChangelogEnabledAction(organizationId: string, enabled: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setChangelogEnabled(db, actor.id, organizationId, enabled);
    return {};
  });
}
