import { AlarmClock, CheckCircle2, Clock, Timer } from "lucide-react";
import { cn } from "@/lib/utils";

export type SlaState = "none" | "ok" | "due_soon" | "breached";
export type TicketStatus = "new" | "open" | "pending" | "resolved" | "closed";

export const STATUS_LABEL: Record<TicketStatus, string> = { new: "New", open: "Open", pending: "Pending", resolved: "Resolved", closed: "Closed" };
export const STATUS_STYLE: Record<TicketStatus, string> = {
  new: "border-violet-200 bg-violet-50 text-violet-700",
  open: "border-sky-200 bg-sky-50 text-sky-700",
  pending: "border-amber-200 bg-amber-50 text-amber-700",
  resolved: "border-emerald-200 bg-emerald-50 text-emerald-700",
  closed: "border-zinc-200 bg-zinc-50 text-zinc-500",
};

export function StatusTag({ status, className }: { status: TicketStatus; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-md border px-1.5 py-px text-[12px] font-semibold", STATUS_STYLE[status], className)}>{STATUS_LABEL[status]}</span>;
}

/** "in 3h", "12m ago" */
export function relTime(d: Date | string | null | undefined, now = Date.now()) {
  if (!d) return "";
  const diff = new Date(d).getTime() - now;
  const m = Math.round(Math.abs(diff) / 60000);
  const s = m < 1 ? "now" : m < 60 ? `${m}m` : m < 60 * 24 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  if (s === "now") return s;
  return diff >= 0 ? `in ${s}` : `${s} ago`;
}

export function SlaBadge({ state, dueAt, compact }: { state: SlaState; dueAt?: Date | string | null; compact?: boolean }) {
  if (state === "none") return null;
  const map = {
    ok: { cls: "border-emerald-200 bg-emerald-50 text-emerald-700", icon: dueAt ? Clock : CheckCircle2, label: dueAt ? `Due ${relTime(dueAt)}` : "SLA met" },
    due_soon: { cls: "border-amber-200 bg-amber-50 text-amber-700", icon: Timer, label: `Due ${relTime(dueAt)}` },
    breached: { cls: "border-rose-200 bg-rose-50 text-rose-700", icon: AlarmClock, label: dueAt ? `Overdue ${relTime(dueAt).replace(" ago", "")}` : "SLA missed" },
  }[state];
  const Icon = map.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-px text-[12px] font-semibold", map.cls)} title={dueAt ? `SLA due ${new Date(dueAt).toLocaleString()}` : undefined}>
      <Icon className="h-3 w-3" aria-hidden />
      {compact ? (state === "breached" ? "Overdue" : state === "due_soon" ? "Due soon" : map.label) : map.label}
    </span>
  );
}
