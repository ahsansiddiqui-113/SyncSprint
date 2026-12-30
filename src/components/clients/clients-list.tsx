"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Archive, Building2, FolderKanban, Mail, Plus, Search, Users, X } from "lucide-react";
import type { listClients } from "@/server/services/clients";
import { createClientAction } from "@/actions/clients.actions";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { formatCents, parseMoney } from "@/components/invoicing/money";

type Client = Awaited<ReturnType<typeof listClients>>[number];

export function ClientsList({
  org,
  clients,
  canManage,
  currency,
  showArchived,
}: {
  org: { id: string; slug: string };
  clients: Client[];
  canManage: boolean;
  currency: string;
  showArchived: boolean;
}) {
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? clients.filter((c) => c.name.toLowerCase().includes(s) || c.email?.toLowerCase().includes(s)) : clients;
  }, [clients, q]);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients" className="pl-9" aria-label="Search clients" />
        </div>
        <Link
          href={showArchived ? `/w/${org.slug}/clients` : `/w/${org.slug}/clients?archived=1`}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[14px] text-muted hover:bg-hover hover:text-foreground"
        >
          <Archive className="h-4 w-4" /> {showArchived ? "Hide archived" : "Show archived"}
        </Link>
        {canManage && !creating && (
          <Button className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> New client
          </Button>
        )}
      </div>

      {creating && <NewClientForm org={org} onClose={() => setCreating(false)} />}

      {clients.length === 0 && !creating ? (
        <Card className="flex flex-col items-center gap-2 p-12 text-center">
          <Building2 className="h-9 w-9 text-subtle" />
          <p className="text-[16px] font-medium">No clients yet</p>
          <p className="max-w-md text-[15px] text-subtle">
            {canManage
              ? "Add the companies you work for, link their projects, and bill tracked time straight from here."
              : "Admins add clients and link projects to them."}
          </p>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-[15px]">
            <thead className="border-b border-border bg-surface-2/60 text-[13px] uppercase tracking-wide text-subtle">
              <tr>
                <th className="px-5 py-3 font-semibold">Client</th>
                <th className="px-5 py-3 font-semibold">Contact</th>
                <th className="px-5 py-3 text-right font-semibold">Projects</th>
                <th className="px-5 py-3 text-right font-semibold">People</th>
                {canManage && <th className="px-5 py-3 text-right font-semibold">Outstanding</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className={cn("border-b border-border last:border-0 hover:bg-hover/60", c.archived && "opacity-60")}>
                  <td className="px-5 py-3.5">
                    <Link href={`/w/${org.slug}/clients/${c.id}`} className="flex items-center gap-3 font-medium hover:text-primary">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-[14px] font-bold text-primary">
                        {c.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="truncate">{c.name}</span>
                      {c.archived && <Badge className="border-zinc-200 bg-zinc-50 text-zinc-500">Archived</Badge>}
                    </Link>
                  </td>
                  <td className="px-5 py-3.5 text-muted">
                    {c.email ? (
                      <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" />{c.email}</span>
                    ) : (
                      <span className="text-subtle">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right tabular-nums">
                    <span className="inline-flex items-center gap-1.5"><FolderKanban className="h-3.5 w-3.5 text-subtle" />{c.projectCount}</span>
                  </td>
                  <td className="px-5 py-3.5 text-right tabular-nums">
                    <span className="inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5 text-subtle" />{c.contactCount}</span>
                  </td>
                  {canManage && (
                    <td className={cn("px-5 py-3.5 text-right tabular-nums", (c.outstandingCents ?? 0) > 0 ? "font-semibold" : "text-subtle")}>
                      {formatCents(c.outstandingCents ?? 0, currency)}
                    </td>
                  )}
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-subtle">No clients match “{q}”.</td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}

function NewClientForm({ org, onClose }: { org: { id: string; slug: string }; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ name: "", email: "", phone: "", website: "", address: "", notes: "", rate: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const rate = f.rate.trim() ? parseMoney(f.rate) : null;
    if (f.rate.trim() && rate === null) return toast.error("Enter the rate as a number, like 120");
    start(async () => {
      const r = await createClientAction(org.id, {
        name: f.name, email: f.email || null, phone: f.phone || null, website: f.website || null, address: f.address || null, notes: f.notes || null, defaultRateCents: rate,
      });
      if (!r.ok) return void toast.error(r.message);
      toast.success("Client added");
      router.push(`/w/${org.slug}/clients/${r.id}`);
    });
  }

  return (
    <Card className="mb-6 p-6">
      <form onSubmit={submit} className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex items-center justify-between md:col-span-2">
          <h2 className="text-[17px] font-semibold">New client</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-subtle hover:bg-hover" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="c-name">Name</Label>
          <Input id="c-name" autoFocus required maxLength={120} value={f.name} onChange={set("name")} placeholder="Acme Inc." className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="c-email">Billing email</Label>
          <Input id="c-email" type="email" value={f.email} onChange={set("email")} placeholder="ap@acme.com" className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="c-phone">Phone</Label>
          <Input id="c-phone" value={f.phone} onChange={set("phone")} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="c-web">Website</Label>
          <Input id="c-web" value={f.website} onChange={set("website")} placeholder="acme.com" className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="c-rate">Default hourly rate</Label>
          <Input id="c-rate" inputMode="decimal" value={f.rate} onChange={set("rate")} placeholder="e.g. 120" className="mt-1.5" />
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="c-addr">Address (shown on invoices)</Label>
          <Textarea id="c-addr" value={f.address} onChange={set("address")} className="mt-1.5 min-h-16" />
        </div>
        <div className="flex justify-end gap-2 md:col-span-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || !f.name.trim()}>{pending ? "Adding…" : "Add client"}</Button>
        </div>
      </form>
    </Card>
  );
}
