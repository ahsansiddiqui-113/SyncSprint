"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertTriangle, Banknote, CalendarClock, FilePlus2, FileText, Hourglass, Receipt, X } from "lucide-react";
import type { invoiceSummary, listInvoices, previewInvoiceFromTime } from "@/server/services/invoicing";
import { createInvoiceFromTimeAction, createManualInvoiceAction, previewInvoiceAction } from "@/actions/invoicing.actions";
import { addMonths, fromUTC, startOfMonth, todayISO, toUTC } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { INVOICE_STATUS_STYLE, formatCents, invoiceLabel } from "@/components/invoicing/money";

type Invoice = Awaited<ReturnType<typeof listInvoices>>[number];
type Summary = Awaited<ReturnType<typeof invoiceSummary>>;
type Preview = Awaited<ReturnType<typeof previewInvoiceFromTime>>;

const FILTERS = [
  { key: "", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "outstanding", label: "Outstanding" },
  { key: "paid", label: "Paid" },
  { key: "void", label: "Void" },
] as const;

export function InvoicesTabs({ slug, active }: { slug: string; active: "invoices" | "rates" }) {
  return (
    <div className="mb-6 flex gap-1 border-b border-border">
      {(["invoices", "rates"] as const).map((t) => (
        <Link
          key={t}
          href={t === "invoices" ? `/w/${slug}/invoices` : `/w/${slug}/invoices/rates`}
          className={cn("-mb-px border-b-2 px-4 py-2.5 text-[15px] font-medium capitalize", active === t ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground")}
        >
          {t === "rates" ? "Rates & currency" : "Invoices"}
        </Link>
      ))}
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string; tone?: string }) {
  return (
    <Card className="flex items-center gap-3 px-5 py-4">
      <Icon className={cn("h-6 w-6", tone ?? "text-primary")} />
      <div>
        <div className="text-[13px] font-medium uppercase tracking-wide text-subtle">{label}</div>
        <div className="text-[22px] font-bold tabular-nums">{value}</div>
      </div>
    </Card>
  );
}

export function InvoicesView({
  org,
  invoices,
  summary,
  status,
  clients,
  openFor,
}: {
  org: { id: string; slug: string };
  invoices: Invoice[];
  summary: Summary;
  status: string;
  clients: { id: string; name: string }[];
  openFor: string | null;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState(openFor !== null);
  const [pending, start] = useTransition();
  const cur = summary.currency;

  return (
    <>
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Hourglass} label="Outstanding" value={formatCents(summary.outstanding, cur)} />
        <Stat icon={AlertTriangle} label="Overdue" value={formatCents(summary.overdue, cur)} tone={summary.overdue ? "text-amber-500" : "text-subtle"} />
        <Stat icon={Banknote} label="Paid this month" value={formatCents(summary.paidThisMonth, cur)} tone="text-emerald-500" />
        <Stat icon={FileText} label="Drafts" value={String(summary.drafts)} tone="text-subtle" />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={f.key ? `/w/${org.slug}/invoices?status=${f.key}` : `/w/${org.slug}/invoices`}
            className={cn("rounded-full border px-3.5 py-1.5 text-[14px] font-medium", status === f.key ? "border-primary bg-primary-soft text-primary" : "border-border text-muted hover:bg-hover")}
          >
            {f.label}
          </Link>
        ))}
        <div className="ml-auto flex gap-2">
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await createManualInvoiceAction(org.id, { lines: [] });
                if (!r.ok) return void toast.error(r.message);
                router.push(`/w/${org.slug}/invoices/${r.id}`);
              })
            }
          >
            <FilePlus2 className="h-4 w-4" /> Blank invoice
          </Button>
          <Button onClick={() => setDialog(true)}><Receipt className="h-4 w-4" /> New invoice from time</Button>
        </div>
      </div>

      {invoices.length === 0 ? (
        <Card className="flex flex-col items-center gap-2 p-12 text-center">
          <Receipt className="h-9 w-9 text-subtle" />
          <p className="text-[16px] font-medium">{status ? "No invoices in this view" : "No invoices yet"}</p>
          <p className="max-w-md text-[15px] text-subtle">Link projects to a client, track time, then turn the billable hours into an invoice in one step.</p>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-[15px]">
            <thead className="border-b border-border bg-surface-2/60 text-[13px] uppercase tracking-wide text-subtle">
              <tr>
                <th className="px-5 py-3 font-semibold">Invoice</th>
                <th className="px-5 py-3 font-semibold">Client</th>
                <th className="px-5 py-3 font-semibold">Status</th>
                <th className="px-5 py-3 font-semibold">Issued</th>
                <th className="px-5 py-3 font-semibold">Due</th>
                <th className="px-5 py-3 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id} className="cursor-pointer border-b border-border last:border-0 hover:bg-hover/60" onClick={() => router.push(`/w/${org.slug}/invoices/${i.id}`)}>
                  <td className="px-5 py-3.5 font-medium"><Link href={`/w/${org.slug}/invoices/${i.id}`} className="hover:text-primary">{invoiceLabel(i.number)}</Link></td>
                  <td className="px-5 py-3.5 text-muted">{i.clientName ?? <span className="text-subtle">No client</span>}</td>
                  <td className="px-5 py-3.5">
                    <Badge className={cn("capitalize", INVOICE_STATUS_STYLE[i.overdue ? "overdue" : i.status])}>{i.overdue ? "Overdue" : i.status}</Badge>
                  </td>
                  <td className="px-5 py-3.5 tabular-nums text-muted">{i.issueDate}</td>
                  <td className="px-5 py-3.5 tabular-nums text-muted">{i.dueDate ?? "—"}</td>
                  <td className={cn("px-5 py-3.5 text-right font-semibold tabular-nums", i.status === "void" && "font-normal text-subtle line-through")}>{formatCents(i.totalCents, i.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {dialog && <FromTimeDialog org={org} clients={clients} initialClient={openFor ?? ""} onClose={() => setDialog(false)} />}
    </>
  );
}

function FromTimeDialog({ org, clients, initialClient, onClose }: { org: { id: string; slug: string }; clients: { id: string; name: string }[]; initialClient: string; onClose: () => void }) {
  const router = useRouter();
  const today = todayISO();
  const lastMonthStart = addMonths(today, -1);
  const lastMonthEnd = fromUTC(new Date(toUTC(startOfMonth(today)).getTime() - 86_400_000));
  const [f, setF] = useState({ clientId: initialClient || clients[0]?.id || "", periodStart: lastMonthStart, periodEnd: lastMonthEnd, groupBy: "project" as "project" | "task" | "person", taxPercent: "0", dueDays: "30" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  const input = () => ({ clientId: f.clientId, periodStart: f.periodStart, periodEnd: f.periodEnd, groupBy: f.groupBy, taxPercent: Number(f.taxPercent) || 0, dueDays: Number(f.dueDays) || 0 });
  const update = (patch: Partial<typeof f>) => {
    setF({ ...f, ...patch });
    setPreview(null);
  };
  const presets = [
    { label: "Last month", from: lastMonthStart, to: lastMonthEnd },
    { label: "This month", from: startOfMonth(today), to: today },
    { label: "Everything to date", from: "2000-01-01", to: today },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 p-4 pt-20" role="dialog" aria-modal="true" aria-label="New invoice from time" onClick={onClose}>
      <Card className="w-full max-w-2xl p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[19px] font-semibold">New invoice from time</h2>
          <button onClick={onClose} className="rounded-md p-1 text-subtle hover:bg-hover" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {clients.length === 0 ? (
          <p className="text-[15px] text-muted">
            Add a client and link its projects first. <Link href={`/w/${org.slug}/clients`} className="text-primary hover:underline">Go to Clients</Link>
          </p>
        ) : (
          <div className="space-y-4">
            <div>
              <Label htmlFor="ft-client">Client</Label>
              <Select id="ft-client" value={f.clientId} onChange={(e) => update({ clientId: e.target.value })} className="mt-1.5">
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label htmlFor="ft-from">From</Label><Input id="ft-from" type="date" value={f.periodStart} onChange={(e) => update({ periodStart: e.target.value })} className="mt-1.5" /></div>
              <div><Label htmlFor="ft-to">To</Label><Input id="ft-to" type="date" value={f.periodEnd} onChange={(e) => update({ periodEnd: e.target.value })} className="mt-1.5" /></div>
            </div>
            <div className="flex flex-wrap gap-2">
              {presets.map((p) => (
                <button key={p.label} type="button" onClick={() => update({ periodStart: p.from, periodEnd: p.to })} className="rounded-full border border-border px-3 py-1 text-[13px] text-muted hover:bg-hover">
                  <CalendarClock className="mr-1 inline h-3.5 w-3.5" />{p.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label htmlFor="ft-group">One line per</Label>
                <Select id="ft-group" value={f.groupBy} onChange={(e) => update({ groupBy: e.target.value as typeof f.groupBy })} className="mt-1.5">
                  <option value="project">Project</option>
                  <option value="task">Task</option>
                  <option value="person">Person</option>
                </Select>
              </div>
              <div><Label htmlFor="ft-tax">Tax %</Label><Input id="ft-tax" inputMode="decimal" value={f.taxPercent} onChange={(e) => update({ taxPercent: e.target.value })} className="mt-1.5" /></div>
              <div><Label htmlFor="ft-due">Due in (days)</Label><Input id="ft-due" inputMode="numeric" value={f.dueDays} onChange={(e) => update({ dueDays: e.target.value })} className="mt-1.5" /></div>
            </div>

            {preview && (
              <div className="rounded-lg border border-border">
                {preview.entries === 0 ? (
                  <p className="p-4 text-[15px] text-subtle">No billable, uninvoiced time for this client in that period.</p>
                ) : (
                  <>
                    {preview.unapproved > 0 && (
                      <div className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-[14px] text-amber-800">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        {preview.unapproved} of {preview.entries} time entries are from weeks that aren't approved yet. They'll still be included.
                      </div>
                    )}
                    <table className="w-full text-[14px]">
                      <tbody>
                        {preview.lines.map((l, i) => (
                          <tr key={i} className="border-b border-border last:border-0">
                            <td className="px-4 py-2">{l.description}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-muted">{l.quantity}h × {formatCents(l.unitCents, preview.currency)}</td>
                            <td className="px-4 py-2 text-right font-medium tabular-nums">{formatCents(l.amountCents, preview.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="space-y-1 border-t border-border bg-surface-2/50 px-4 py-3 text-right text-[14px]">
                      <div>Subtotal <span className="ml-4 inline-block w-28 tabular-nums">{formatCents(preview.subtotalCents, preview.currency)}</span></div>
                      {preview.taxCents > 0 && <div>Tax <span className="ml-4 inline-block w-28 tabular-nums">{formatCents(preview.taxCents, preview.currency)}</span></div>}
                      <div className="text-[16px] font-bold">Total <span className="ml-4 inline-block w-28 tabular-nums">{formatCents(preview.totalCents, preview.currency)}</span></div>
                    </div>
                    {preview.lines.some((l) => l.unitCents === 0) && (
                      <p className="border-t border-border px-4 py-2 text-[13px] text-amber-700">Some time has no rate yet. Set rates under “Rates & currency”, or edit the lines after creating.</p>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button
                variant="outline"
                disabled={pending || !f.clientId}
                onClick={() =>
                  start(async () => {
                    const r = await previewInvoiceAction(org.id, input());
                    if (!r.ok) return void toast.error(r.message);
                    setPreview(r.preview);
                  })
                }
              >
                Preview
              </Button>
              <Button
                disabled={pending || !f.clientId || (preview !== null && preview.entries === 0)}
                onClick={() =>
                  start(async () => {
                    const r = await createInvoiceFromTimeAction(org.id, input());
                    if (!r.ok) return void toast.error(r.message);
                    toast.success(`Draft created from ${r.entries} time entr${r.entries === 1 ? "y" : "ies"}`);
                    router.push(`/w/${org.slug}/invoices/${r.id}`);
                  })
                }
              >
                Create draft
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
