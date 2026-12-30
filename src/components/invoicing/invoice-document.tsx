import { cn } from "@/lib/utils";
import { formatCents } from "@/components/invoicing/money";

export type InvoiceDocData = {
  label: string;
  status: "draft" | "sent" | "paid" | "void";
  issueDate: string;
  dueDate: string | null;
  currency: string;
  subtotalCents: number;
  taxPercent: number;
  taxCents: number;
  totalCents: number;
  notes: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  workspaceName: string;
  client: { name: string; email: string | null; address: string | null; phone: string | null } | null;
  lines: { id: string; description: string; quantity: number; unitCents: number; amountCents: number }[];
};

const fmtQty = (q: number) => q.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** The printable invoice sheet (public link and in-app preview). */
export function InvoiceDocument({ inv, className }: { inv: InvoiceDocData; className?: string }) {
  const stamp = inv.status === "paid" ? "Paid" : inv.status === "void" ? "Void" : null;
  return (
    <article className={cn("invoice-sheet relative overflow-hidden rounded-xl border border-border bg-white p-10 shadow-card print:rounded-none print:border-0 print:p-0 print:shadow-none", className)}>
      {stamp && (
        <div
          aria-label={`Status: ${stamp}`}
          className={cn(
            "pointer-events-none absolute right-10 top-24 rotate-[-14deg] rounded-lg border-4 px-5 py-1.5 text-[34px] font-black uppercase tracking-widest opacity-80",
            stamp === "Paid" ? "border-emerald-500 text-emerald-600" : "border-rose-500 text-rose-600"
          )}
        >
          {stamp}
        </div>
      )}
      <header className="flex flex-wrap items-start justify-between gap-6 border-b border-border pb-8">
        <div>
          <div className="text-[13px] font-semibold uppercase tracking-widest text-subtle">From</div>
          <div className="mt-1 text-[22px] font-bold">{inv.workspaceName}</div>
        </div>
        <div className="text-right">
          <div className="text-[30px] font-bold tracking-tight text-primary print:text-black">Invoice</div>
          <div className="mt-0.5 font-mono text-[15px] text-muted">{inv.label}</div>
        </div>
      </header>

      <section className="grid grid-cols-1 gap-6 py-8 sm:grid-cols-2">
        <div>
          <div className="text-[13px] font-semibold uppercase tracking-widest text-subtle">Bill to</div>
          {inv.client ? (
            <div className="mt-1 text-[15px] leading-relaxed">
              <div className="font-semibold">{inv.client.name}</div>
              {inv.client.address && <div className="whitespace-pre-line text-muted">{inv.client.address}</div>}
              {inv.client.email && <div className="text-muted">{inv.client.email}</div>}
              {inv.client.phone && <div className="text-muted">{inv.client.phone}</div>}
            </div>
          ) : (
            <div className="mt-1 text-subtle">—</div>
          )}
        </div>
        <dl className="grid grid-cols-[auto_auto] justify-end gap-x-6 gap-y-1 text-[15px] sm:text-right">
          <dt className="text-subtle">Issued</dt><dd className="tabular-nums">{inv.issueDate}</dd>
          {inv.dueDate && (<><dt className="text-subtle">Due</dt><dd className="tabular-nums">{inv.dueDate}</dd></>)}
          {inv.periodStart && inv.periodEnd && (<><dt className="text-subtle">Period</dt><dd className="tabular-nums">{inv.periodStart} – {inv.periodEnd}</dd></>)}
          {inv.paidAt && (<><dt className="text-subtle">Paid</dt><dd className="tabular-nums">{inv.paidAt.slice(0, 10)}</dd></>)}
        </dl>
      </section>

      <table className="w-full text-[15px]">
        <thead>
          <tr className="border-y border-border text-left text-[13px] uppercase tracking-wide text-subtle">
            <th className="py-2.5 pr-3 font-semibold">Description</th>
            <th className="w-24 px-3 py-2.5 text-right font-semibold">Qty</th>
            <th className="w-32 px-3 py-2.5 text-right font-semibold">Rate</th>
            <th className="w-36 py-2.5 pl-3 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l) => (
            <tr key={l.id} className="border-b border-border">
              <td className="py-3 pr-3">{l.description}</td>
              <td className="px-3 py-3 text-right tabular-nums">{fmtQty(l.quantity)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatCents(l.unitCents, inv.currency)}</td>
              <td className="py-3 pl-3 text-right tabular-nums">{formatCents(l.amountCents, inv.currency)}</td>
            </tr>
          ))}
          {inv.lines.length === 0 && (
            <tr><td colSpan={4} className="py-6 text-center text-subtle">No lines yet.</td></tr>
          )}
        </tbody>
      </table>

      <div className="mt-6 flex justify-end">
        <dl className="w-72 space-y-1.5 text-[15px]">
          <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums">{formatCents(inv.subtotalCents, inv.currency)}</dd></div>
          {inv.taxPercent > 0 && (
            <div className="flex justify-between"><dt className="text-muted">Tax ({inv.taxPercent}%)</dt><dd className="tabular-nums">{formatCents(inv.taxCents, inv.currency)}</dd></div>
          )}
          <div className="flex justify-between border-t border-border pt-2 text-[19px] font-bold">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatCents(inv.totalCents, inv.currency)}</dd>
          </div>
          {inv.status === "paid" && <div className="flex justify-between text-emerald-700"><dt>Amount due</dt><dd className="tabular-nums">{formatCents(0, inv.currency)}</dd></div>}
        </dl>
      </div>

      {inv.notes && (
        <section className="mt-10 border-t border-border pt-6">
          <div className="text-[13px] font-semibold uppercase tracking-widest text-subtle">Notes</div>
          <p className="mt-1.5 whitespace-pre-line text-[15px] text-muted">{inv.notes}</p>
        </section>
      )}
    </article>
  );
}
