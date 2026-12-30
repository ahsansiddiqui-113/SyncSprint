"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Archive, ArchiveRestore, Clock, FileText, FolderKanban, Globe, Link2, Mail, MapPin, Pencil, Phone, Plus, Receipt, Trash2, Unlink, UserRound, X } from "lucide-react";
import type { ClientOverview } from "@/server/services/clients";
import {
  addContactAction, deleteClientAction, deleteContactAction, setClientArchivedAction, setProjectClientAction, updateClientAction,
} from "@/actions/clients.actions";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { INVOICE_STATUS_STYLE, centsToInput, fmtHours, formatCents, invoiceLabel, parseMoney } from "@/components/invoicing/money";

type ProjectOption = { id: string; name: string; key: string; clientId: string | null; clientName: string | null };

function Stat({ label, value, hint, icon: Icon }: { label: string; value: string; hint?: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <Card className="flex items-start gap-3 px-5 py-4">
      <Icon className="mt-0.5 h-5 w-5 text-primary" />
      <div className="min-w-0">
        <div className="text-[13px] font-medium uppercase tracking-wide text-subtle">{label}</div>
        <div className="mt-0.5 text-[22px] font-bold tabular-nums">{value}</div>
        {hint && <div className="text-[13px] text-subtle">{hint}</div>}
      </div>
    </Card>
  );
}

export function ClientDetail({ org, data, allProjects }: { org: { id: string; slug: string }; data: ClientOverview; allProjects: ProjectOption[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const { client, money, canManage } = data;
  const currency = money?.currency ?? "USD";

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, done?: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error((r as { message: string }).message);
      if (done) toast.success(done);
      router.refresh();
    });

  return (
    <div className="space-y-6">
      {client.archived && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[15px] text-amber-800">This client is archived. It's hidden from lists and new invoices.</div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Clock} label="Hours this month" value={fmtHours(data.hoursMonth)} hint={`${fmtHours(data.hoursAll)} all time`} />
        <Stat icon={FolderKanban} label="Projects" value={String(data.projects.length)} />
        {money && <Stat icon={Receipt} label="Unbilled" value={formatCents(money.unbilledCents, currency)} hint={`${fmtHours(money.unbilledMinutes / 60)} billable time not yet invoiced`} />}
        {money && <Stat icon={FileText} label="Outstanding" value={formatCents(money.outstandingCents, currency)} hint={`${formatCents(money.paidCents, currency)} paid of ${formatCents(money.invoicedCents, currency)}`} />}
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          {/* Projects */}
          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[17px] font-semibold">Projects</h2>
              {canManage && <LinkProject org={org} clientId={client.id} options={allProjects.filter((p) => p.clientId !== client.id)} onDone={() => router.refresh()} />}
            </div>
            {data.projects.length === 0 ? (
              <p className="text-[15px] text-subtle">No projects linked yet. {canManage ? "Link one so its time can be invoiced to this client." : ""}</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.projects.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-3">
                    <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[13px] text-muted">{p.key}</span>
                    <Link href={`/w/${org.slug}/projects/${p.key}`} className="min-w-0 flex-1 truncate font-medium hover:text-primary">{p.name}</Link>
                    <span className="text-[14px] tabular-nums text-muted">{fmtHours(p.hoursMonth)} this month · {fmtHours(p.hoursAll)} total</span>
                    {canManage && (
                      <button
                        className="rounded-md p-1.5 text-subtle hover:bg-hover hover:text-rose-600"
                        title="Unlink project"
                        aria-label={`Unlink ${p.name}`}
                        disabled={pending}
                        onClick={() => run(() => setProjectClientAction(org.id, p.id, null), "Project unlinked")}
                      >
                        <Unlink className="h-4 w-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Invoices */}
          {money && (
            <Card className="p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-[17px] font-semibold">Invoices</h2>
                <Link href={`/w/${org.slug}/invoices?new=${client.id}`} className="inline-flex items-center gap-1.5 text-[14px] font-medium text-primary hover:underline">
                  <Plus className="h-4 w-4" /> Invoice unbilled time
                </Link>
              </div>
              {money.invoices.length === 0 ? (
                <p className="text-[15px] text-subtle">No invoices yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {money.invoices.map((i) => (
                    <li key={i.id} className="flex items-center gap-3 py-3">
                      <Link href={`/w/${org.slug}/invoices/${i.id}`} className="font-medium hover:text-primary">{invoiceLabel(i.number)}</Link>
                      <Badge className={cn("capitalize", INVOICE_STATUS_STYLE[i.status])}>{i.status}</Badge>
                      <span className="flex-1 text-[14px] text-subtle">Issued {i.issueDate}{i.dueDate ? ` · due ${i.dueDate}` : ""}</span>
                      <span className={cn("tabular-nums", i.status === "void" && "line-through text-subtle")}>{formatCents(i.totalCents, currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-6">
          {/* Details */}
          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[17px] font-semibold">Details</h2>
              {canManage && !editing && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>
              )}
            </div>
            {editing ? (
              <EditClient org={org} client={client} currency={currency} onDone={(saved) => { setEditing(false); if (saved) router.refresh(); }} />
            ) : (
              <dl className="space-y-3 text-[15px]">
                <Row icon={Mail} value={client.email} href={client.email ? `mailto:${client.email}` : undefined} />
                <Row icon={Phone} value={client.phone} />
                <Row icon={Globe} value={client.website} href={client.website ? (client.website.startsWith("http") ? client.website : `https://${client.website}`) : undefined} />
                <Row icon={MapPin} value={client.address} />
                {canManage && <Row icon={Receipt} value={client.defaultRateCents != null ? `${formatCents(client.defaultRateCents, currency)} / hour default` : "No default rate (member and workspace rates apply)"} />}
                {client.notes && <p className="whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-2 text-[14px] text-muted">{client.notes}</p>}
              </dl>
            )}
          </Card>

          {/* Contacts */}
          <Contacts org={org} clientId={client.id} contacts={data.contacts} canManage={canManage} onChanged={() => router.refresh()} />

          {canManage && (
            <Card className="flex flex-wrap gap-2 p-4">
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => run(() => setClientArchivedAction(org.id, client.id, !client.archived), client.archived ? "Client restored" : "Client archived")}
              >
                {client.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                {client.archived ? "Restore" : "Archive"}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={pending}
                onClick={() => {
                  if (!confirm(`Delete ${client.name}? Its projects stay, but lose the link. Clients with invoices can only be archived.`)) return;
                  start(async () => {
                    const r = await deleteClientAction(org.id, client.id);
                    if (!r.ok) return void toast.error(r.message);
                    toast.success("Client deleted");
                    router.push(`/w/${org.slug}/clients`);
                  });
                }}
              >
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ icon: Icon, value, href }: { icon: React.ComponentType<{ className?: string }>; value: string | null; href?: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-subtle" />
      {value ? (
        href ? <a href={href} className="break-all text-primary hover:underline" target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{value}</a> : <span className="whitespace-pre-wrap">{value}</span>
      ) : (
        <span className="text-subtle">—</span>
      )}
    </div>
  );
}

function EditClient({ org, client, currency, onDone }: { org: { id: string }; client: ClientOverview["client"]; currency: string; onDone: (saved: boolean) => void }) {
  const [pending, start] = useTransition();
  const [f, setF] = useState({
    name: client.name, email: client.email ?? "", phone: client.phone ?? "", website: client.website ?? "", address: client.address ?? "", notes: client.notes ?? "", rate: centsToInput(client.defaultRateCents),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  function save(e: React.FormEvent) {
    e.preventDefault();
    const rate = f.rate.trim() ? parseMoney(f.rate) : null;
    if (f.rate.trim() && rate === null) return toast.error("Enter the rate as a number");
    start(async () => {
      const r = await updateClientAction(org.id, client.id, {
        name: f.name, email: f.email || null, phone: f.phone || null, website: f.website || null, address: f.address || null, notes: f.notes || null, defaultRateCents: rate,
      });
      if (!r.ok) return void toast.error(r.message);
      toast.success("Saved");
      onDone(true);
    });
  }
  return (
    <form onSubmit={save} className="space-y-3">
      <div><Label htmlFor="e-name">Name</Label><Input id="e-name" required value={f.name} onChange={set("name")} className="mt-1" /></div>
      <div><Label htmlFor="e-email">Billing email</Label><Input id="e-email" type="email" value={f.email} onChange={set("email")} className="mt-1" /></div>
      <div><Label htmlFor="e-phone">Phone</Label><Input id="e-phone" value={f.phone} onChange={set("phone")} className="mt-1" /></div>
      <div><Label htmlFor="e-web">Website</Label><Input id="e-web" value={f.website} onChange={set("website")} className="mt-1" /></div>
      <div><Label htmlFor="e-rate">Default hourly rate ({currency})</Label><Input id="e-rate" inputMode="decimal" value={f.rate} onChange={set("rate")} className="mt-1" /></div>
      <div><Label htmlFor="e-addr">Address</Label><Textarea id="e-addr" value={f.address} onChange={set("address")} className="mt-1 min-h-16" /></div>
      <div><Label htmlFor="e-notes">Notes</Label><Textarea id="e-notes" value={f.notes} onChange={set("notes")} className="mt-1 min-h-16" /></div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => onDone(false)}>Cancel</Button>
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

function LinkProject({ org, clientId, options, onDone }: { org: { id: string }; clientId: string; options: ProjectOption[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [pending, start] = useTransition();
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={!options.length}><Link2 className="h-4 w-4" /> Link project</Button>;
  const chosen = options.find((p) => p.id === projectId);
  return (
    <div className="flex items-center gap-2">
      <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-9 w-64" aria-label="Project to link">
        <option value="">Choose a project…</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>{p.key} · {p.name}{p.clientName ? ` (now ${p.clientName})` : ""}</option>
        ))}
      </Select>
      <Button
        size="sm"
        disabled={!projectId || pending}
        onClick={() => {
          if (chosen?.clientName && !confirm(`${chosen.name} belongs to ${chosen.clientName}. Move it to this client?`)) return;
          start(async () => {
            const r = await setProjectClientAction(org.id, projectId, clientId);
            if (!r.ok) return void toast.error(r.message);
            toast.success("Project linked");
            setOpen(false);
            setProjectId("");
            onDone();
          });
        }}
      >
        Link
      </Button>
      <button onClick={() => setOpen(false)} className="rounded-md p-1 text-subtle hover:bg-hover" aria-label="Cancel"><X className="h-4 w-4" /></button>
    </div>
  );
}

function Contacts({ org, clientId, contacts, canManage, onChanged }: { org: { id: string }; clientId: string; contacts: ClientOverview["contacts"]; canManage: boolean; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: "", email: "", phone: "", title: "" });
  const [pending, start] = useTransition();
  function add(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await addContactAction(org.id, clientId, { name: f.name, email: f.email || null, phone: f.phone || null, title: f.title || null });
      if (!r.ok) return void toast.error(r.message);
      setF({ name: "", email: "", phone: "", title: "" });
      setAdding(false);
      onChanged();
    });
  }
  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[17px] font-semibold">People</h2>
        {canManage && !adding && <Button size="sm" variant="ghost" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add</Button>}
      </div>
      {adding && (
        <form onSubmit={add} className="mb-4 space-y-2 rounded-lg border border-border p-3">
          <Input autoFocus required placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className="h-9" />
          <Input placeholder="Role, e.g. Head of Marketing" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} className="h-9" />
          <Input type="email" placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} className="h-9" />
          <Input placeholder="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} className="h-9" />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={pending || !f.name.trim()}>Add person</Button>
          </div>
        </form>
      )}
      {contacts.length === 0 && !adding ? (
        <p className="text-[15px] text-subtle">No contacts yet.</p>
      ) : (
        <ul className="space-y-3">
          {contacts.map((c) => (
            <li key={c.id} className="group flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2"><UserRound className="h-4 w-4 text-subtle" /></span>
              <div className="min-w-0 flex-1 text-[14px]">
                <div className="font-medium text-[15px]">{c.name}{c.title && <span className="font-normal text-subtle"> · {c.title}</span>}</div>
                {c.email && <a href={`mailto:${c.email}`} className="block truncate text-primary hover:underline">{c.email}</a>}
                {c.phone && <div className="text-muted">{c.phone}</div>}
              </div>
              {canManage && (
                <button
                  className="rounded-md p-1 text-subtle opacity-0 hover:bg-hover hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                  aria-label={`Remove ${c.name}`}
                  onClick={() => confirm(`Remove ${c.name}?`) && start(async () => { const r = await deleteContactAction(org.id, c.id); if (!r.ok) toast.error(r.message); else onChanged(); })}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
