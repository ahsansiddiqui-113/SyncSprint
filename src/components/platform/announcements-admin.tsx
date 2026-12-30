"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Megaphone, Square, Trash2 } from "lucide-react";
import type { listAnnouncements } from "@/server/services/growth";
import { createAnnouncementAction, deleteAnnouncementAction, endAnnouncementAction, listAnnouncementsAction } from "@/actions/platform-growth.actions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";

type Announcement = Awaited<ReturnType<typeof listAnnouncements>>[number];

const LEVEL_STYLE: Record<string, string> = {
  info: "bg-sky-50 text-sky-700 border-sky-200",
  new: "bg-primary-soft text-primary border-primary/30",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
};

const fmt = (d: Date | string | null) => (d ? new Date(d).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

function status(a: Announcement, now = Date.now()) {
  if (new Date(a.startsAt).getTime() > now) return { label: "Scheduled", cls: "bg-sky-50 text-sky-700" };
  if (a.endsAt && new Date(a.endsAt).getTime() <= now) return { label: "Ended", cls: "bg-surface-2 text-muted" };
  return { label: "Live", cls: "bg-emerald-50 text-emerald-700" };
}

/** datetime-local value (local time) → ISO string, or null when empty. */
const toIso = (v: string) => (v ? new Date(v).toISOString() : null);

export function AnnouncementsAdmin({ initial }: { initial: Announcement[] }) {
  const [rows, setRows] = useState(initial);
  const [form, setForm] = useState({ title: "", body: "", level: "info", audience: "all", linkUrl: "", startsAt: "", endsAt: "" });
  const [pending, start] = useTransition();

  async function reload() {
    const r = await listAnnouncementsAction();
    if (r.ok) setRows(r.announcements as Announcement[]);
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await createAnnouncementAction({
        title: form.title, body: form.body, level: form.level as "info", audience: form.audience as "all",
        linkUrl: form.linkUrl || null, startsAt: toIso(form.startsAt), endsAt: toIso(form.endsAt),
      });
      if (!r.ok) return void toast.error(r.message);
      toast.success("Announcement saved");
      setForm({ title: "", body: "", level: "info", audience: "all", linkUrl: "", startsAt: "", endsAt: "" });
      await reload();
    });
  }

  function end(id: string) {
    start(async () => {
      const r = await endAnnouncementAction(id);
      if (!r.ok) return void toast.error(r.message);
      toast.success("Ended");
      await reload();
    });
  }

  function remove(id: string) {
    if (!window.confirm("Delete this announcement? This can't be undone.")) return;
    start(async () => {
      const r = await deleteAnnouncementAction(id);
      if (!r.ok) return void toast.error(r.message);
      setRows((x) => x.filter((a) => a.id !== id));
    });
  }

  return (
    <Card className="p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Megaphone className="h-5 w-5 text-primary" /> Announcements</h2>
      <p className="mb-5 text-[13.5px] text-muted">A slim banner at the top of the app for every user, or only workspace admins. People can dismiss it.</p>

      <form onSubmit={create} className="grid gap-3 rounded-xl border border-border bg-surface-2/50 p-4 md:grid-cols-6">
        <div className="md:col-span-3">
          <Label htmlFor="ann-title">Title</Label>
          <Input id="ann-title" value={form.title} maxLength={120} required onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="New: Reports center" />
        </div>
        <div className="md:col-span-3">
          <Label htmlFor="ann-link">Link (optional)</Label>
          <Input id="ann-link" value={form.linkUrl} maxLength={300} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} placeholder="https://… or /changelog" />
        </div>
        <div className="md:col-span-6">
          <Label htmlFor="ann-body">Message</Label>
          <Textarea id="ann-body" value={form.body} maxLength={1000} required rows={2} onChange={(e) => setForm({ ...form, body: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="ann-level">Level</Label>
          <Select id="ann-level" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
            <option value="info">Info</option>
            <option value="new">New</option>
            <option value="warning">Warning</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="ann-aud">Audience</Label>
          <Select id="ann-aud" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
            <option value="all">Everyone</option>
            <option value="admins">Workspace admins</option>
          </Select>
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="ann-start">Starts (empty = now)</Label>
          <Input id="ann-start" type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
        </div>
        <div className="md:col-span-2">
          <Label htmlFor="ann-end">Ends (empty = until ended)</Label>
          <Input id="ann-end" type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
        </div>
        <div className="flex justify-end md:col-span-6">
          <Button type="submit" disabled={pending || !form.title.trim() || !form.body.trim()}>Publish announcement</Button>
        </div>
      </form>

      <ul className="mt-5 divide-y divide-border">
        {rows.length === 0 && <li className="py-8 text-center text-[14px] text-subtle">No announcements yet.</li>}
        {rows.map((a) => {
          const s = status(a);
          return (
            <li key={a.id} className="flex flex-wrap items-start gap-3 py-3">
              <span className={cn("mt-0.5 rounded border px-1.5 text-[12px] font-semibold capitalize", LEVEL_STYLE[a.level] ?? LEVEL_STYLE.info)}>{a.level}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{a.title}</span>
                  <span className={cn("rounded px-1.5 text-[12px] font-medium", s.cls)}>{s.label}</span>
                  <span className="text-[12.5px] text-subtle">{a.audience === "admins" ? "Admins only" : "Everyone"} · {a.dismissals} dismissed</span>
                </div>
                <p className="mt-0.5 text-[14px] text-muted">{a.body}</p>
                <p className="mt-1 text-[12.5px] text-subtle">
                  {fmt(a.startsAt)} → {a.endsAt ? fmt(a.endsAt) : "until ended"}
                  {a.linkUrl && <> · <span className="break-all">{a.linkUrl}</span></>}
                </p>
              </div>
              <div className="flex gap-2">
                {s.label !== "Ended" && (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => end(a.id)}><Square className="h-3.5 w-3.5" /> End now</Button>
                )}
                <Button size="sm" variant="destructive" disabled={pending} onClick={() => remove(a.id)}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
