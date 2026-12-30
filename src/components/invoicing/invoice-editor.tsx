"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Ban, CheckCircle2, Copy, ExternalLink, Eye, GripVertical, Pencil, Plus, Save, Send, Trash2 } from "lucide-react";
import type { getInvoice } from "@/server/services/invoicing";
import { markInvoicePaidAction, sendInvoiceAction, updateDraftInvoiceAction, voidInvoiceAction } from "@/actions/invoicing.actions";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { InvoiceDocument } from "@/components/invoicing/invoice-document";
import { INVOICE_STATUS_STYLE, centsToInput, formatCents, parseMoney } from "@/components/invoicing/money";

type Invoice = Awaited<ReturnType<typeof getInvoice>>;
type LineDraft = { key: string; description: string; quantity: string; unit: string; projectId: string | null };

let seq = 0;
const toDraft = (l: Invoice["lines"][number]): LineDraft => ({ key: l.id, description: l.description, quantity: String(l.quantity), unit: centsToInput(l.unitCents), projectId: l.projectId });

export function InvoiceEditor({ org, initial, clients, publicUrl }: { org: { id: string; slug: string }; initial: Invoice; clients: { id: string; name: string }[]; publicUrl: string }) {
  const router = useRouter();
  const [inv, setInv] = useState(initial);
  const [mode, setMode] = useState<"edit" | "preview">(initial.status === "draft" ? "edit" : "preview");
  const [pending, start] = useTransition();
  const isDraft = inv.status === "draft";

  const [lines, setLines] = useState<LineDraft[]>(initial.lines.map(toDraft));
  const [meta, setMeta] = useState({ clientId: initial.client?.id ?? "", issueDate: initial.issueDate, dueDate: initial.dueDate ?? "", taxPercent: String(initial.taxPercent), notes: initial.notes ?? "" });
  const [dirty, setDirty] = useState(false);
  const touch = () => setDirty(true);

  const parsed = lines.map((l) => {
    const q = Number(l.quantity);
    const u = parseMoney(l.unit);
    return { ...l, q: Number.isFinite(q) ? q : NaN, u, amount: Number.isFinite(q) && u !== null ? Math.round(q * u) : 0 };
  });
  const subtotal = parsed.reduce((s, l) => s + l.amount, 0);
  const tax = Math.round((subtotal * (Number(meta.taxPercent) || 0)) / 100);

  const save = (after?: () => void) => {
    const bad = parsed.find((l) => !l.description.trim() || Number.isNaN(l.q) || l.u === null);
    if (bad) return toast.error("Each line needs a description, a quantity and a rate");
    start(async () => {
      const r = await updateDraftInvoiceAction(org.id, inv.id, {
        clientId: meta.clientId || null,
        issueDate: meta.issueDate,
        dueDate: meta.dueDate || null,
        taxPercent: Number(meta.taxPercent) || 0,
        notes: meta.notes || null,
        lines: parsed.map((l) => ({ description: l.description.trim(), quantity: l.q, unitCents: l.u!, projectId: l.projectId })),
      });
      if (!r.ok) return void toast.error(r.message);
      setInv(r.invoice);
      setLines(r.invoice.lines.map(toDraft));
      setDirty(false);
      if (after) after();
      else toast.success("Saved");
    });
  };

  const act = (fn: () => Promise<{ ok: true; invoice: Invoice } | { ok: false; message: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error(r.message);
      setInv(r.invoice);
      setMode("preview");
      toast.success(done);
      router.refresh();
    });

  const send = () => {
    const go = () =>
      start(async () => {
        const r = await sendInvoiceAction(org.id, inv.id, true);
        if (!r.ok) return void toast.error(r.message);
        setInv(r.invoice);
        setMode("preview");
        toast.success(r.emailedTo ? `Sent to ${r.emailedTo}` : "Marked as sent. The client has no email — share the link yourself.");
        router.refresh();
      });
    if (dirty) save(go);
    else go();
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy. The link is: " + publicUrl);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Badge className={cn("text-[14px] capitalize", INVOICE_STATUS_STYLE[inv.status])}>{inv.status}</Badge>
        {inv.timeEntries > 0 && <span className="text-[14px] text-subtle">{inv.timeEntries} time entries · {Math.floor(inv.timeMinutes / 60)}h {String(Math.round(inv.timeMinutes % 60)).padStart(2, "0")}m billed</span>}
        <div className="ml-auto flex flex-wrap gap-2">
          {isDraft && (
            <div className="flex rounded-lg border border-border-strong bg-white p-0.5">
              {(["edit", "preview"] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[14px] font-medium capitalize", mode === m ? "bg-primary-soft text-primary" : "text-muted hover:text-foreground")}>
                  {m === "edit" ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}{m}
                </button>
              ))}
            </div>
          )}
          <Button variant="outline" size="sm" onClick={copyLink}><Copy className="h-4 w-4" /> Copy client link</Button>
          <a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[15px] font-medium text-muted hover:bg-hover hover:text-foreground">
            <ExternalLink className="h-4 w-4" /> Open
          </a>
          {isDraft && dirty && <Button size="sm" variant="outline" disabled={pending} onClick={() => save()}><Save className="h-4 w-4" /> Save</Button>}
          {(isDraft || inv.status === "sent") && (
            <Button size="sm" variant={isDraft ? "default" : "outline"} disabled={pending} onClick={send}>
              <Send className="h-4 w-4" /> {isDraft ? "Send" : "Resend"}
            </Button>
          )}
          {(isDraft || inv.status === "sent") && (
            <Button size="sm" variant={isDraft ? "outline" : "default"} disabled={pending} onClick={() => act(() => markInvoicePaidAction(org.id, inv.id), "Marked as paid")}>
              <CheckCircle2 className="h-4 w-4" /> Mark paid
            </Button>
          )}
          {(isDraft || inv.status === "sent") && (
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => confirm(`Void ${inv.label}? Its tracked time becomes unbilled again. This can't be undone.`) && act(() => voidInvoiceAction(org.id, inv.id), "Invoice voided")}
            >
              <Ban className="h-4 w-4" /> Void
            </Button>
          )}
        </div>
      </div>

      {isDraft && mode === "edit" ? (
        <Card className="p-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="md:col-span-2">
              <Label htmlFor="iv-client">Client</Label>
              <Select id="iv-client" value={meta.clientId} onChange={(e) => (setMeta({ ...meta, clientId: e.target.value }), touch())} className="mt-1.5">
                <option value="">No client</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div><Label htmlFor="iv-issue">Issue date</Label><Input id="iv-issue" type="date" value={meta.issueDate} onChange={(e) => (setMeta({ ...meta, issueDate: e.target.value }), touch())} className="mt-1.5" /></div>
            <div><Label htmlFor="iv-due">Due date</Label><Input id="iv-due" type="date" value={meta.dueDate} onChange={(e) => (setMeta({ ...meta, dueDate: e.target.value }), touch())} className="mt-1.5" /></div>
          </div>

          <table className="mt-6 w-full text-[15px]">
            <thead className="border-b border-border text-left text-[13px] uppercase tracking-wide text-subtle">
              <tr>
                <th className="w-6" />
                <th className="py-2 pr-2 font-semibold">Description</th>
                <th className="w-28 px-2 py-2 text-right font-semibold">Qty / hours</th>
                <th className="w-36 px-2 py-2 text-right font-semibold">Rate ({inv.currency})</th>
                <th className="w-36 px-2 py-2 text-right font-semibold">Amount</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {parsed.map((l, i) => (
                <tr key={l.key} className="border-b border-border">
                  <td className="text-subtle"><GripVertical className="h-4 w-4" /></td>
                  <td className="py-2 pr-2">
                    <Input value={l.description} maxLength={300} onChange={(e) => (setLines(lines.map((x, j) => (j === i ? { ...x, description: e.target.value } : x))), touch())} className="h-9" aria-label="Description" />
                  </td>
                  <td className="px-2 py-2">
                    <Input inputMode="decimal" value={l.quantity} onChange={(e) => (setLines(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x))), touch())} className={cn("h-9 text-right", Number.isNaN(l.q) && "border-rose-400")} aria-label="Quantity" />
                  </td>
                  <td className="px-2 py-2">
                    <Input inputMode="decimal" value={l.unit} onChange={(e) => (setLines(lines.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x))), touch())} className={cn("h-9 text-right", l.u === null && "border-rose-400")} aria-label="Rate" />
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatCents(l.amount, inv.currency)}</td>
                  <td className="text-right">
                    <button onClick={() => (setLines(lines.filter((_, j) => j !== i)), touch())} className="rounded-md p-1.5 text-subtle hover:bg-hover hover:text-rose-600" aria-label="Remove line"><Trash2 className="h-4 w-4" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => (setLines([...lines, { key: `new-${++seq}`, description: "", quantity: "1", unit: "", projectId: null }]), touch())}>
            <Plus className="h-4 w-4" /> Add line
          </Button>

          <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <Label htmlFor="iv-notes">Notes (payment details, thanks…)</Label>
              <Textarea id="iv-notes" value={meta.notes} onChange={(e) => (setMeta({ ...meta, notes: e.target.value }), touch())} className="mt-1.5" />
            </div>
            <dl className="ml-auto w-72 space-y-2 self-end text-[15px]">
              <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums">{formatCents(subtotal, inv.currency)}</dd></div>
              <div className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-2 text-muted">Tax <Input inputMode="decimal" value={meta.taxPercent} onChange={(e) => (setMeta({ ...meta, taxPercent: e.target.value }), touch())} className="h-8 w-16 text-right" aria-label="Tax percent" />%</dt>
                <dd className="tabular-nums">{formatCents(tax, inv.currency)}</dd>
              </div>
              <div className="flex justify-between border-t border-border pt-2 text-[18px] font-bold"><dt>Total</dt><dd className="tabular-nums">{formatCents(subtotal + tax, inv.currency)}</dd></div>
            </dl>
          </div>
          <div className="mt-6 flex justify-end">
            <Button disabled={pending || !dirty} onClick={() => save()}><Save className="h-4 w-4" /> Save draft</Button>
          </div>
        </Card>
      ) : (
        <div className="mx-auto max-w-4xl">
          <InvoiceDocument inv={inv} />
        </div>
      )}
    </div>
  );
}
