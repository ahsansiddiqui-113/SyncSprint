"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { AlarmClock, BarChart3, Clock, Download, HeartPulse, Loader2, Mail, Timer, Users } from "lucide-react";
import type { ReportKey, ReportResult } from "@/server/services/reports";
import { runReportAction, setReportSubscriptionAction } from "@/actions/reports.actions";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { BarChart } from "./charts";

type Freq = "off" | "daily" | "weekly";

const CARDS: { key: ReportKey; title: string; description: string; icon: typeof BarChart3 }[] = [
  { key: "throughput", title: "Throughput", description: "Tasks finished per week", icon: BarChart3 },
  { key: "cycleTime", title: "Cycle time", description: "Median & 85th pct days to done", icon: Timer },
  { key: "overdue", title: "Overdue work", description: "Past-due tasks by person & project", icon: AlarmClock },
  { key: "workload", title: "Workload", description: "Open tasks & estimate hours per person", icon: Users },
  { key: "timeLogged", title: "Time logged", description: "Hours per person & project, billable split", icon: Clock },
  { key: "projectHealth", title: "Project health", description: "Open, done, overdue & % done", icon: HeartPulse },
];

/** Report keys whose numbers depend on the date range (the others are "right now"). */
const RANGED: ReportKey[] = ["throughput", "cycleTime", "timeLogged", "projectHealth"];

export function ReportsCenter({
  org, projects, initial, subscriptions,
}: {
  org: { id: string; slug: string };
  projects: { id: string; name: string; key: string }[];
  initial: ReportResult;
  subscriptions: Partial<Record<ReportKey, Freq>>;
}) {
  const [report, setReport] = useState<ReportResult>(initial);
  const [key, setKey] = useState<ReportKey>(initial.key);
  const [from, setFrom] = useState(initial.range.from);
  const [to, setTo] = useState(initial.range.to);
  const [projectId, setProjectId] = useState(initial.projectId ?? "");
  const [subs, setSubs] = useState(subscriptions);
  const [loading, startLoading] = useTransition();
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("report", key);
    url.searchParams.set("from", from);
    url.searchParams.set("to", to);
    if (projectId) url.searchParams.set("project", projectId);
    else url.searchParams.delete("project");
    window.history.replaceState(null, "", url);
  }, [key, from, to, projectId]);

  function load(next: { key?: ReportKey; from?: string; to?: string; projectId?: string }) {
    const q = { key, from, to, projectId, ...next };
    if (next.key) setKey(next.key);
    if (next.from !== undefined) setFrom(next.from);
    if (next.to !== undefined) setTo(next.to);
    if (next.projectId !== undefined) setProjectId(next.projectId);
    if (!q.from || !q.to) return;
    startLoading(async () => {
      const r = await runReportAction(org.id, { report: q.key, from: q.from, to: q.to, projectId: q.projectId || null });
      if (!r.ok) return void toast.error(r.message);
      setReport(r.report);
    });
  }

  function preset(days: number) {
    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    load({ from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) });
  }

  function toggleEmail(freq: Freq) {
    startSaving(async () => {
      const r = await setReportSubscriptionAction(org.id, key, freq);
      if (!r.ok) return void toast.error(r.message);
      setSubs((s) => ({ ...s, [key]: r.frequency }));
      toast.success(r.frequency === "off" ? "You won't get this report by email" : `We'll email you this report ${r.frequency}`);
    });
  }

  const csvHref = `/api/export/report?${new URLSearchParams({ org: org.id, report: key, from, to, ...(projectId ? { project: projectId } : {}) })}`;
  const freq = subs[key] ?? "off";
  const numeric = (v: unknown) => typeof v === "number";

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {CARDS.map((c) => (
          <button
            key={c.key}
            onClick={() => load({ key: c.key })}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-4 text-left shadow-card transition-colors",
              key === c.key ? "border-primary ring-2 ring-primary/15" : "border-border hover:border-border-strong"
            )}
          >
            <span className={cn("rounded-lg p-2", key === c.key ? "bg-primary text-white" : "bg-primary-soft text-primary")}>
              <c.icon className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-[15px] font-semibold">{c.title}</span>
              <span className="mt-0.5 block text-[13px] text-muted">{c.description}</span>
              {subs[c.key] && subs[c.key] !== "off" && (
                <span className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-primary"><Mail className="h-3 w-3" /> Emailed {subs[c.key]}</span>
              )}
            </span>
          </button>
        ))}
      </div>

      <Card className="p-6">
        <div className="flex flex-wrap items-end gap-3">
          <div className="mr-auto">
            <h2 className="flex items-center gap-2 text-xl font-semibold">
              {report.title}
              {loading && <Loader2 className="h-4 w-4 animate-spin text-subtle" />}
            </h2>
            <p className="mt-1 text-[14.5px] text-muted">{report.summary}</p>
          </div>
          <label className="text-[13px] font-medium text-muted">
            From
            <Input type="date" value={from} max={to} onChange={(e) => load({ from: e.target.value })} className="mt-1 h-9 w-[150px]" />
          </label>
          <label className="text-[13px] font-medium text-muted">
            To
            <Input type="date" value={to} min={from} onChange={(e) => load({ to: e.target.value })} className="mt-1 h-9 w-[150px]" />
          </label>
          <div className="flex gap-1 pb-0.5">
            {[7, 30, 90].map((d) => (
              <button key={d} onClick={() => preset(d)} className="h-9 cursor-pointer rounded-lg border border-border px-2.5 text-[13px] font-medium text-muted hover:bg-hover">
                {d}d
              </button>
            ))}
          </div>
          <label className="text-[13px] font-medium text-muted">
            Project
            <Select value={projectId} onChange={(e) => load({ projectId: e.target.value })} className="mt-1 h-9 w-[190px]">
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </label>
        </div>
        {!RANGED.includes(key) && <p className="mt-3 text-[13px] text-subtle">This report shows work as it stands today; the dates don't change it.</p>}

        <div className="mt-6">
          <BarChart data={report.chart} valueLabel={report.chartLabel.value} secondaryLabel={report.chartLabel.secondary} />
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <a href={csvHref} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border-strong bg-white px-3.5 text-[14px] font-medium hover:bg-hover">
            <Download className="h-4 w-4" /> Download CSV
          </a>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[14px]">
            <input type="checkbox" className="h-4 w-4 accent-[#7b68ee]" checked={freq !== "off"} disabled={saving} onChange={(e) => toggleEmail(e.target.checked ? "weekly" : "off")} />
            <Mail className="h-4 w-4 text-muted" /> Email me
          </label>
          {freq !== "off" && (
            <Select value={freq} disabled={saving} onChange={(e) => toggleEmail(e.target.value as Freq)} className="h-9 w-[120px]">
              <option value="weekly">Weekly</option>
              <option value="daily">Daily</option>
            </Select>
          )}
          <span className="ml-auto text-[13px] text-subtle">{report.rows.length} row{report.rows.length === 1 ? "" : "s"} · {report.range.from} → {report.range.to}</span>
        </div>

        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-[14px]">
            <thead className="bg-surface-2 text-left text-[12.5px] uppercase tracking-wide text-muted">
              <tr>
                {report.columns.map((c, i) => (
                  <th key={c.key} className={cn("px-3 py-2 font-semibold", i > 0 && numeric(report.rows[0]?.[c.key]) && "text-right")}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.rows.length === 0 && (
                <tr>
                  <td colSpan={report.columns.length} className="px-3 py-10 text-center text-subtle">Nothing to show for these filters.</td>
                </tr>
              )}
              {report.rows.map((row, ri) => (
                <tr key={ri} className="border-t border-border">
                  {report.columns.map((c, i) => (
                    <td key={c.key} className={cn("px-3 py-2", i > 0 && numeric(row[c.key]) && "text-right tabular-nums")}>{row[c.key] ?? "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
