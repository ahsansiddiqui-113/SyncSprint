"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import { planVoiceCommand } from "@/server/services/voice";

/**
 * Understand one spoken (or typed) command. Read-only: it returns a plan; the browser then runs
 * the plan's steps through the normal server actions, each with its own permission check.
 */
export async function planVoiceAction(organizationId: string, heard: string, context: { projectKey?: string | null; taskId?: string | null; today?: string | null } = {}) {
  return toResult(async () => {
    const actor = await requireActor();
    const plan = await planVoiceCommand(db, actor.id, organizationId, String(heard ?? "").slice(0, 500), {
      projectKey: context.projectKey ?? null,
      taskId: context.taskId ?? null,
      today: context.today ?? null,
    });
    return { plan };
  });
}
