"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import type { growthOverview, listAnnouncements } from "@/server/services/growth";
import { growthOverviewAction } from "@/actions/platform-growth.actions";
import { cn } from "@/lib/utils";
import { Card, Logo } from "@/components/ui/card";
import { BarChart, LineChart } from "@/components/reports/charts";
import { AnnouncementsAdmin } from "./announcements-admin";

type Overview = Awaited<ReturnType<typeof growthOverview>>;
type Announcement = Awaited<ReturnType<typeof listAnnouncements>>[number];

const money = (centsValue: number) =>
  `$${(centsValue / 100).toLocaleString(undefined, { minimumFractionDigits: centsValue % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const short = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <div className="text-[13px] font-medium text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold tracking-tight tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-[12.5px] text-subtle">{hint}</div>}
    </Card>
  );
}

export function GrowthDashboard({ me, initial, announcements }: { me: { name: string }; initial: Overview; announcements: Announcement[] }) {
  const [data, setData] = useState(initial);
  const [pending, start] = useTransition();

  function setDays(days: number) {
    start(async () => {
      const r = await growthOverviewAction(days);
      if (!r.ok) return void toast.error(r.message);
      setData(r.overview as Overview);
    });
  }

  const k = data.kpis;
  // Weekly buckets keep long ranges readable.
  const bucket = data.days > 90 ? 7 : 1;
  const grouped: { label: string; signups: number; workspaces: number }[] = [];
  data.series.forEach((s, i) => {
    const prev = data.series[i - 1];
    const newWs = prev ? Math.max(0, s.workspaces - prev.workspaces) : 0;
    if (i % bucket === 0) grouped.push({ label: short(s.day), signups: 0, workspaces: 0 });
    const g = grouped[grouped.length - 1]!;
    g.signups += s.signups;
    g.workspaces += newWs;
  });
  const totalMix = data.planMix.reduce((s, p) => s + p.workspaces, 0) || 1;
  const MIX_COLORS = ["#7b68ee", "#3f7cb8", "#0f9d74", "#dd6b00", "#a0a6b4"];

  return (
    <div className="min-h-screen bg-canvas">
      <header className="flex items-center gap-3 border-b border-border bg-white px-8 py-3">
        <Logo className="text-[15px] [&_svg]:h-6 [&_svg]:w-6" />
        <span className="rounded-md bg-primary-soft px-2 py-0.5 text-[13px] font-semibold text-primary">Console</span>
        <Link href="/platform" className="ml-6 text-[14px] font-medium text-muted hover:text-foreground">Customers</Link>
        <Link href="/platform/support" className="text-[14px] font-medium text-muted hover:text-foreground">Support inbox</Link>
        <span className="text-[14px] font-semibold text-foreground">Growth</span>
        <span className="ml-auto text-[14px] text-muted">Signed in as {me.name}</span>
        <Link href="/w" className="text-[14px] font-medium text-primary hover:underline">Back to app</Link>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-6 px-8 py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Growth</h1>
            <p className="mt-1 text-muted">Revenue and adoption across every real workspace (demo workspaces excluded). {data.range.from} → {data.range.to}</p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-border bg-white p-1">
            {pending && <Loader2 className="mx-1 h-4 w-4 animate-spin text-subtle" />}
            {[30, 90, 365].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={cn("cursor-pointer rounded-md px-3 py-1.5 text-[13.5px] font-medium", data.days === d ? "bg-primary-soft text-primary" : "text-muted hover:bg-canvas")}
              >
                {d === 365 ? "1 year" : `${d} days`}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
          <Tile label="MRR" value={money(k.mrrCents)} />
          <Tile label="ARR" value={money(k.arrCents)} />
          <Tile label="Paying" value={String(k.paying)} hint={`of ${k.workspaces} workspaces`} />
          <Tile label="On trial" value={String(k.trialing)} />
          <Tile label="Trial → paid" value={k.trialConversion === null ? "—" : `${k.trialConversion}%`} hint={`${k.converted} of ${k.newWorkspaces} new`} />
          <Tile label="Churned" value={String(k.churned)} hint="subscriptions ended" />
          <Tile label="New workspaces" value={String(k.newWorkspaces)} />
          <Tile label="Signups" value={String(k.signups)} />
        </div>

        <div className="grid gap-6 xl:grid-cols-2">
          <Card className="p-6">
            <h2 className="text-lg font-semibold">MRR</h2>
            <p className="mb-4 text-[13px] text-muted">Daily snapshots (written by the scheduler; today is live).</p>
            <LineChart data={data.series.map((s) => ({ label: short(s.day), value: s.mrrCents / 100 }))} label="MRR" format={(n) => `$${n >= 1000 ? `${Math.round(n / 100) / 10}k` : Math.round(n)}`} />
          </Card>
          <Card className="p-6">
            <h2 className="text-lg font-semibold">Signups & new workspaces</h2>
            <p className="mb-4 text-[13px] text-muted">{bucket === 7 ? "Per week" : "Per day"}</p>
            <BarChart data={grouped.map((g) => ({ label: g.label, value: g.signups, secondary: g.workspaces }))} valueLabel="Signups" secondaryLabel="New workspaces" />
          </Card>
        </div>

        <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr]">
          <Card className="p-6">
            <h2 className="mb-4 text-lg font-semibold">Plan mix</h2>
            <div className="mb-4 flex h-3 overflow-hidden rounded-full bg-surface-2">
              {data.planMix.map((p, i) => (
                <div key={p.plan} style={{ width: `${(p.workspaces / totalMix) * 100}%`, background: MIX_COLORS[i % MIX_COLORS.length] }} title={p.name} />
              ))}
            </div>
            <table className="w-full text-[14px]">
              <thead className="text-left text-[12.5px] uppercase tracking-wide text-muted">
                <tr><th className="py-1.5">Plan</th><th className="py-1.5 text-right">Workspaces</th><th className="py-1.5 text-right">MRR</th></tr>
              </thead>
              <tbody>
                {data.planMix.map((p, i) => (
                  <tr key={p.plan} className="border-t border-border">
                    <td className="py-2"><span className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: MIX_COLORS[i % MIX_COLORS.length] }} />{p.name}</td>
                    <td className="py-2 text-right tabular-nums">{p.workspaces}</td>
                    <td className="py-2 text-right tabular-nums">{money(p.mrrCents)}</td>
                  </tr>
                ))}
                {!data.planMix.length && <tr><td colSpan={3} className="py-6 text-center text-subtle">No workspaces yet</td></tr>}
              </tbody>
            </table>
          </Card>
          <Card className="p-6">
            <h2 className="mb-4 text-lg font-semibold">Top workspaces by MRR</h2>
            <table className="w-full text-[14px]">
              <thead className="text-left text-[12.5px] uppercase tracking-wide text-muted">
                <tr><th className="py-1.5">Workspace</th><th className="py-1.5">Plan</th><th className="py-1.5 text-right">Seats</th><th className="py-1.5 text-right">MRR</th></tr>
              </thead>
              <tbody>
                {data.topWorkspaces.map((w) => (
                  <tr key={w.id} className="border-t border-border">
                    <td className="py-2 font-medium">{w.name}<span className="ml-2 text-[12.5px] text-subtle">{w.slug}</span></td>
                    <td className="py-2 text-muted">{w.planName}{w.phase !== "active" && <span className="ml-1.5 rounded bg-amber-50 px-1.5 text-[12px] text-amber-700">{w.phase}</span>}</td>
                    <td className="py-2 text-right tabular-nums">{w.seats}</td>
                    <td className="py-2 text-right tabular-nums">{money(w.mrrCents)}</td>
                  </tr>
                ))}
                {!data.topWorkspaces.length && <tr><td colSpan={4} className="py-6 text-center text-subtle">No paying workspaces yet</td></tr>}
              </tbody>
            </table>
          </Card>
        </div>

        <AnnouncementsAdmin initial={announcements} />
      </main>
    </div>
  );
}
