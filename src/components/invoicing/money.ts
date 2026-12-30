/** Pure money/time formatting shared by the clients and invoicing UI. Money is integer cents. */

export function formatCents(cents: number, currency = "USD") {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

/** "12.5" / "$1,200.00" → 1250 / 120000; null when not a number. */
export function parseMoney(input: string): number | null {
  const clean = input.replace(/[^0-9.\-]/g, "");
  if (!clean || clean === "-" || clean === ".") return null;
  const n = Number(clean);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export const centsToInput = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));

/** 90 → "1:30" */
export function fmtMinutes(min: number) {
  if (!min) return "—";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, "0")}`;
}

export const fmtHours = (hours: number) => `${hours.toLocaleString("en-US", { maximumFractionDigits: 1 })}h`;

/** "1:30", "1.5", "90m", "2h" → minutes; null when unreadable. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d+):(\d{1,2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*m(in)?$/))) return Math.round(Number(m[1]));
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*h?$/))) return Math.round(Number(m[1]) * 60);
  if ((m = s.match(/^(\d+)\s*h\s*(\d+)\s*m?$/))) return Number(m[1]) * 60 + Number(m[2]);
  return null;
}

export const INVOICE_STATUS_STYLE: Record<string, string> = {
  draft: "border-zinc-200 bg-zinc-50 text-zinc-600",
  sent: "border-sky-200 bg-sky-50 text-sky-700",
  paid: "border-emerald-200 bg-emerald-50 text-emerald-700",
  void: "border-rose-200 bg-rose-50 text-rose-600",
  overdue: "border-amber-200 bg-amber-50 text-amber-700",
};

export const invoiceLabel = (n: number) => `INV-${String(n).padStart(4, "0")}`;
