"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/growth";

/* Platform owner only: every service call checks requirePlatformAdmin (NOT_FOUND for everyone else). */

export async function growthOverviewAction(days: number) {
  return toResult(async () => {
    const actor = await requireActor();
    return { overview: await svc.growthOverview(db, actor.id, days) };
  });
}

export async function listAnnouncementsAction() {
  return toResult(async () => {
    const actor = await requireActor();
    return { announcements: await svc.listAnnouncements(db, actor.id) };
  });
}

export async function createAnnouncementAction(input: svc.AnnouncementInput) {
  return toResult(async () => {
    const actor = await requireActor();
    return { announcement: await svc.createAnnouncement(db, actor.id, input) };
  });
}

export async function updateAnnouncementAction(id: string, input: Partial<svc.AnnouncementInput>) {
  return toResult(async () => {
    const actor = await requireActor();
    return { announcement: await svc.updateAnnouncement(db, actor.id, id, input) };
  });
}

export async function endAnnouncementAction(id: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { announcement: await svc.endAnnouncement(db, actor.id, id) };
  });
}

export async function deleteAnnouncementAction(id: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteAnnouncement(db, actor.id, id);
    return {};
  });
}

/* Everyone signed in: the banner. Admin-only announcements are decided on the server, never by the client. */

export async function liveAnnouncementsAction(organizationId?: string | null) {
  return toResult(async () => {
    const actor = await requireActor();
    const isAdmin = await svc.isWorkspaceAdmin(db, actor.id, organizationId ?? null);
    return { announcements: await svc.liveAnnouncementsFor(db, actor.id, isAdmin) };
  });
}

export async function dismissAnnouncementAction(id: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.dismissAnnouncement(db, actor.id, id);
    return {};
  });
}
