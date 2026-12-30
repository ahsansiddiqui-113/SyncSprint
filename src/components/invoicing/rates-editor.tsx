"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Coins, Info, Plus, Trash2 } from "lucide-react";
import type { listRates } from "@/server/services/invoicing";
import { deleteRateAction, setCurrencyAction, setRateAction } from "@/actions/invoicing.actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { formatCents, parseMoney } from "@/components/invoicing/money";

type Rate = Awaited<ReturnType<typeof listRates>>[number];

const scopeLabel = (r: Rate) =>
  r.userId && r.projectId ? `${r.userName} on ${r.projectName}` : r.projectId ? `Everyone on ${r.projectName}` : r.userId ? `${r.userName} (any project)` : "Workspace default";

const rank = (r: Rate) => (r.userId && r.projectId ? 0 : r.projectId ? 1 : r.userId ? 2 : 4);

export function RatesEditor({
  org,
  rates,
  currency,
  members,
  projects,
}: {
  org: { id: string };
  rates: Rate[];
  currency: string;
  members: { id: string; name: string }[];
  projects: { id: string; name: string; key: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ userId: "", projectId: "", rate: "" });
  const [cur, setCur] = useState(currency);

  const sorted = [...rates].sort((a, b) => rank(a) - rank(b) || scopeLabel(a).localeCompare(scopeLabel(b)));

  function add(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseMoney(f.rate);
    if (cents === null || cents < 0) return toast.error("Enter the hourly rate as a number, like 95");
    start(async () => {
      const r = await setRateAction(org.id, { userId: f.userId || null, projectId: f.projectId || null, rateCents: cents });
      if (!r.ok) return void toast.error(r.message);
      toast.success("Rate saved");
      setF({ userId: "", projectId: "", rate: "" });
      router.refresh();
    });
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <div className="space-y-6 xl:col-span-2">
        <Card className="p-6">
          <h2 className="mb-1 text-[17px] font-semibold">Hourly rates</h2>
          <p className="mb-5 flex items-start gap-1.5 text-[14px] text-subtle">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            The most specific rate wins: person on a project → project → person → the client's default rate → workspace default.
          </p>
          <form onSubmit={add} className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface-2/40 p-4">
            <div className="min-w-44 flex-1">
              <Label htmlFor="r-user">Person</Label>
              <Select id="r-user" value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })} className="mt-1.5">
                <option value="">Anyone</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </div>
            <div className="min-w-44 flex-1">
              <Label htmlFor="r-project">Project</Label>
              <Select id="r-project" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} className="mt-1.5">
                <option value="">Any project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.key} · {p.name}</option>)}
              </Select>
            </div>
            <div>
              <Label htmlFor="r-rate">Rate / hour ({currency})</Label>
              <Input id="r-rate" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="95" className="mt-1.5 w-32" />
            </div>
            <Button type="submit" disabled={pending || !f.rate.trim()}><Plus className="h-4 w-4" /> Save rate</Button>
          </form>

          {sorted.length === 0 ? (
            <p className="text-[15px] text-subtle">No rates yet. Without a rate, time is invoiced at {formatCents(0, currency)} (you can still edit lines on the draft).</p>
          ) : (
            <ul className="divide-y divide-border">
              {sorted.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3">
                  <span className="flex-1">{scopeLabel(r)}</span>
                  <span className="font-semibold tabular-nums">{formatCents(r.rateCents, currency)} / h</span>
                  <button
                    className="rounded-md p-1.5 text-subtle hover:bg-hover hover:text-rose-600"
                    aria-label={`Delete rate for ${scopeLabel(r)}`}
                    disabled={pending}
                    onClick={() => start(async () => { const x = await deleteRateAction(org.id, r.id); if (!x.ok) toast.error(x.message); else router.refresh(); })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="h-fit p-6">
        <h2 className="mb-1 flex items-center gap-2 text-[17px] font-semibold"><Coins className="h-5 w-5 text-primary" /> Currency</h2>
        <p className="mb-4 text-[14px] text-subtle">Used for rates and new invoices. Existing invoices keep their currency.</p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await setCurrencyAction(org.id, cur);
              if (!r.ok) return void toast.error(r.message);
              setCur(r.currency);
              toast.success(`Currency set to ${r.currency}`);
              router.refresh();
            });
          }}
        >
          <Input value={cur} onChange={(e) => setCur(e.target.value.toUpperCase())} maxLength={3} className="w-24 font-mono uppercase" aria-label="Currency code" list="currency-codes" />
          <datalist id="currency-codes">
            {["USD", "EUR", "GBP", "CAD", "AUD", "INR", "PKR", "AED", "SGD", "JPY", "CHF", "SEK", "NZD", "ZAR", "BRL"].map((c) => <option key={c} value={c} />)}
          </datalist>
          <Button type="submit" variant="outline" disabled={pending || cur === currency}>Save</Button>
        </form>
      </Card>
    </div>
  );
}
