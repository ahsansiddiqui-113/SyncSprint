"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/invoicing";

type Line = { description: string; quantity: number; unitCents: number; projectId?: string | null };

/* ---------------------------------- rates ---------------------------------- */

export async function listRatesAction(organizationId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { rates: await svc.listRates(db, actor.id, organizationId) };
  });
}

export async function setRateAction(organizationId: string, input: { userId?: string | null; projectId?: string | null; rateCents: number }) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.setRate(db, actor.id, organizationId, input);
    return { id: r.id };
  });
}

export async function deleteRateAction(organizationId: string, rateId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteRate(db, actor.id, organizationId, rateId);
    return {};
  });
}

export async function setCurrencyAction(organizationId: string, currency: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { currency: await svc.setCurrency(db, actor.id, organizationId, currency) };
  });
}

/* -------------------------------- timesheets -------------------------------- */

export async function myWeekAction(organizationId: string, day: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { week: await svc.getMyWeek(db, actor.id, organizationId, day) };
  });
}

export async function addWeekEntryAction(organizationId: string, input: { taskId: string; day: string; minutes: number; note?: string | null; billable?: boolean }) {
  return toResult(async () => {
    const actor = await requireActor();
    const e = await svc.addWeekEntry(db, actor.id, organizationId, input);
    return { id: e.id };
  });
}

export async function updateWeekEntryAction(organizationId: string, entryId: string, input: { minutes?: number; note?: string | null; billable?: boolean }) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateWeekEntry(db, actor.id, organizationId, entryId, input);
    return {};
  });
}

export async function deleteWeekEntryAction(organizationId: string, entryId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteWeekEntry(db, actor.id, organizationId, entryId);
    return {};
  });
}

export async function submitTimesheetAction(organizationId: string, day: string, note?: string | null) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.submitTimesheet(db, actor.id, organizationId, day, note);
    return {};
  });
}

export async function withdrawTimesheetAction(organizationId: string, day: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.withdrawTimesheet(db, actor.id, organizationId, day);
    return {};
  });
}

export async function approvalsAction(organizationId: string, status: svc.TimesheetStatus = "submitted") {
  return toResult(async () => {
    const actor = await requireActor();
    return { sheets: await svc.listTimesheetsForApproval(db, actor.id, organizationId, status) };
  });
}

export async function decideTimesheetAction(organizationId: string, timesheetId: string, decision: "approve" | "reject" | "reopen", note?: string | null) {
  return toResult(async () => {
    const actor = await requireActor();
    const fn = decision === "approve" ? svc.approveTimesheet : decision === "reject" ? svc.rejectTimesheet : svc.reopenTimesheet;
    await fn(db, actor.id, organizationId, timesheetId, note);
    return {};
  });
}

/* --------------------------------- invoices --------------------------------- */

type FromTime = { clientId: string; periodStart: string; periodEnd: string; groupBy?: "project" | "task" | "person"; taxPercent?: number; dueDays?: number; notes?: string | null };

export async function previewInvoiceAction(organizationId: string, input: FromTime) {
  return toResult(async () => {
    const actor = await requireActor();
    return { preview: await svc.previewInvoiceFromTime(db, actor.id, organizationId, input) };
  });
}

export async function createInvoiceFromTimeAction(organizationId: string, input: FromTime) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.createInvoiceFromTime(db, actor.id, organizationId, input);
    return { id: r.invoice.id, unapproved: r.unapproved, entries: r.entries };
  });
}

export async function createManualInvoiceAction(organizationId: string, input: { clientId?: string | null; lines?: Line[]; taxPercent?: number; dueDate?: string | null; notes?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    const inv = await svc.createManualInvoice(db, actor.id, organizationId, input);
    return { id: inv.id };
  });
}

export async function updateDraftInvoiceAction(
  organizationId: string,
  invoiceId: string,
  input: { clientId?: string | null; lines?: Line[]; taxPercent?: number; dueDate?: string | null; issueDate?: string; notes?: string | null }
) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateDraftInvoice(db, actor.id, organizationId, invoiceId, input);
    return { invoice: await svc.getInvoice(db, actor.id, organizationId, invoiceId) };
  });
}

export async function sendInvoiceAction(organizationId: string, invoiceId: string, email = true) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.sendInvoice(db, actor.id, organizationId, invoiceId, { email });
    return { emailedTo: r.emailedTo, invoice: await svc.getInvoice(db, actor.id, organizationId, invoiceId) };
  });
}

export async function markInvoicePaidAction(organizationId: string, invoiceId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.markInvoicePaid(db, actor.id, organizationId, invoiceId);
    return { invoice: await svc.getInvoice(db, actor.id, organizationId, invoiceId) };
  });
}

export async function voidInvoiceAction(organizationId: string, invoiceId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    const r = await svc.voidInvoice(db, actor.id, organizationId, invoiceId);
    return { released: r.released, invoice: await svc.getInvoice(db, actor.id, organizationId, invoiceId) };
  });
}

export async function listInvoicesAction(organizationId: string, status: svc.InvoiceStatus | "outstanding" | null = null) {
  return toResult(async () => {
    const actor = await requireActor();
    const [invoices, summary] = await Promise.all([svc.listInvoices(db, actor.id, organizationId, { status }), svc.invoiceSummary(db, actor.id, organizationId)]);
    return { invoices, summary };
  });
}
