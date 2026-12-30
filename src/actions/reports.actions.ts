"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/reports";

export async function runReportAction(organizationId: string, query: svc.ReportQuery) {
  return toResult(async () => {
    const actor = await requireActor();
    return { report: await svc.runReport(db, actor.id, organizationId, query) };
  });
}

export async function setReportSubscriptionAction(organizationId: string, report: svc.ReportKey, frequency: "off" | "daily" | "weekly") {
  return toResult(async () => {
    const actor = await requireActor();
    return svc.setReportSubscription(db, actor.id, organizationId, report, frequency);
  });
}
