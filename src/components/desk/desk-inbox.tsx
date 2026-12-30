"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Inbox, ListPlus, Loader2, Lock, MessageSquareText, Plus, Search, Send, Settings, X, Zap } from "lucide-react";
import {
  applyMacroAction, createAgentTicketAction, createTaskFromTicketAction, deskQueueAction, deskReplyAction, deskTicketAction, updateDeskTicketAction,
} from "@/actions/desk.actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { PriorityFlag, PRIORITY_STYLE } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { relTime, SlaBadge, StatusTag, STATUS_LABEL, type SlaState, type TicketStatus } from "./sla-badge";

type Priority = "low" | "medium" | "high" | "urgent";
type Desk = { id: string; name: string; key: string; openCount: number; hasProject: boolean };
type Member = { id: string; name: string; canWork: boolean };
type Macro = { id: string; title: string; deskId: string | null };
type Row = {
  id: string; ref: string; deskId: string; deskName: string; subject: string; status: TicketStatus; priority: Priority;
  requesterName: string; requesterEmail: string; assigneeId: string | null; assigneeName: string | null; lastActivityAt: Date | string;
  sla: SlaState; slaDueAt: Date | string | null;
};
type Msg = { id: string; body: string; fromRequester: boolean; internal: boolean; authorId: string | null; authorName: string; createdAt: Date | string };
type Detail = {
  ticket: {
    id: string; ref: string; deskId: string; deskName: string; deskHasProject: boolean; subject: string; status: TicketStatus; priority: Priority; channel: string;
    requesterName: string; requesterEmail: string; assignee: { id: string; name: string } | null; client: { id: string; name: string } | null;
    task: { id: string; ref: string; projectKey: string } | null; createdAt: Date | string; firstResponseAt: Date | string | null; sla: SlaState; slaDueAt: Date | string | null;
  };
  messages: Msg[];
};
type StatusTab = TicketStatus | "active" | "all";
type Counts = Record<TicketStatus, number>;

const TABS: { id: StatusTab; label: string }[] = [
  { id: "active", label: "Active" }, { id: "new", label: "New" }, { id: "open", label: "Open" }, { id: "pending", label: "Pending" },
  { id: "resolved", label: "Resolved" }, { id: "closed", label: "Closed" }, { id: "all", label: "All" },
];
const STATUSES: TicketStatus[] = ["new", "open", "pending", "resolved", "closed"];
const PRIORITIES: Priority[] = ["urgent", "high", "medium", "low"];
const stamp = (d: Date | string) => new Date(d).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function DeskInbox({
  org, me, canWork, isAdmin, desks, members, macros, initialId,
}: {
  org: { id: string; slug: string };
  me: { id: string; name: string };
  canWork: boolean;
  isAdmin: boolean;
  desks: Desk[];
  members: Member[];
  macros: Macro[];
  initialId: string | null;
}) {
  const [deskId, setDeskId] = useState<string>("");
  const [tab, setTab] = useState<StatusTab>("active");
  const [assignee, setAssignee] = useState<"all" | "me" | "unassigned">("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [counts, setCounts] = useState<Counts>({ new: 0, open: 0, pending: 0, resolved: 0, closed: 0 });
  const [selected, setSelected] = useState<string | null>(initialId);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [newOpen, setNewOpen] = useState(false);

  const loadList = useCallback(async () => {
    const r = await deskQueueAction(org.id, { deskId: deskId || null, status: tab, assignee, q });
    if (r.ok) {
      setRows(r.tickets as Row[]);
      setCounts(r.counts);
    }
  }, [org.id, deskId, tab, assignee, q]);

  const loadDetail = useCallback(async (id: string) => {
    const r = await deskTicketAction(org.id, id);
    if (r.ok) setDetail(r as unknown as Detail);
    else if (r.code === "NOT_FOUND") {
      setSelected(null);
      toast.error("That ticket is gone");
    }
  }, [org.id]);

  useEffect(() => {
    const t = window.setTimeout(loadList, q ? 250 : 0);
    const id = window.setInterval(loadList, 10_000);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(id);
    };
  }, [loadList, q]);

  useEffect(() => {
    if (!selected) return setDetail(null);
    void loadDetail(selected);
    const url = new URL(window.location.href);
    url.searchParams.set("t", selected);
    window.history.replaceState(null, "", url);
    const id = window.setInterval(() => loadDetail(selected), 8000);
    return () => window.clearInterval(id);
  }, [selected, loadDetail]);

  const refresh = () => {
    void loadList();
    if (selected) void loadDetail(selected);
  };

  const activeCount = counts.new + counts.open + counts.pending;
  const tabCount = (t: StatusTab) => (t === "active" ? activeCount : t === "all" ? activeCount + counts.resolved + counts.closed : counts[t]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select aria-label="Desk" value={deskId} onChange={(e) => setDeskId(e.target.value)} className="h-10 w-56">
          <option value="">All desks</option>
          {desks.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.key})</option>)}
        </Select>
        <div className="flex rounded-lg border border-border bg-white p-0.5" role="group" aria-label="Assignee">
          {(["all", "me", "unassigned"] as const).map((a) => (
            <button key={a} onClick={() => setAssignee(a)} className={cn("cursor-pointer rounded-md px-3 py-1.5 text-[13.5px] font-medium", assignee === a ? "bg-primary-soft text-primary" : "text-muted hover:bg-canvas")}>
              {a === "all" ? "Everyone" : a === "me" ? "Mine" : "Unassigned"}
            </button>
          ))}
        </div>
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search subject, requester, HELP-12" className="h-10 pl-9" aria-label="Search tickets" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {isAdmin && (
            <Link href={`/w/${org.slug}/desk/settings`} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border-strong bg-white px-3.5 text-[15px] font-medium hover:bg-hover">
              <Settings className="h-4 w-4" /> Settings
            </Link>
          )}
          {canWork && <Button onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" /> New ticket</Button>}
        </div>
      </div>

      <Card className="flex h-[calc(100vh-260px)] min-h-[520px] overflow-hidden">
        <aside className="flex w-[380px] shrink-0 flex-col border-r border-border">
          <div className="flex flex-wrap gap-1 border-b border-border p-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cn("cursor-pointer rounded-md px-2.5 py-1 text-[13px] font-medium", tab === t.id ? "bg-primary-soft text-primary" : "text-muted hover:bg-canvas")}
              >
                {t.label} <span className="text-[12px] opacity-70">{tabCount(t.id)}</span>
              </button>
            ))}
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {rows === null && <li className="flex justify-center py-16 text-subtle"><Loader2 className="h-6 w-6 animate-spin" /></li>}
            {rows?.length === 0 && (
              <li className="flex flex-col items-center gap-2 px-6 py-16 text-center text-[14px] text-subtle">
                <Inbox className="h-8 w-8" />
                {q ? "No tickets match your search." : tab === "active" ? "All caught up. New requests from your portal land here." : "Nothing here."}
              </li>
            )}
            {rows?.map((r) => (
              <li key={r.id}>
                <button
                  onClick={() => setSelected(r.id)}
                  className={cn("block w-full cursor-pointer border-b border-border px-4 py-3 text-left hover:bg-canvas", selected === r.id && "bg-primary-soft/50")}
                >
                  <div className="flex items-center gap-2">
                    <PriorityFlag priority={r.priority} size={13} />
                    <span className="text-[12.5px] font-semibold text-subtle">{r.ref}</span>
                    <StatusTag status={r.status} />
                    <span className="ml-auto shrink-0 text-[12px] text-subtle">{relTime(r.lastActivityAt)}</span>
                  </div>
                  <div className={cn("mt-1 truncate text-[14.5px]", r.status === "new" ? "font-bold" : "font-semibold")}>{r.subject}</div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span className="truncate text-[13px] text-muted">{r.requesterName}</span>
                    <span className="text-[12.5px] text-subtle">· {r.assigneeName ?? "Unassigned"}</span>
                    <span className="ml-auto"><SlaBadge state={r.sla} dueAt={r.slaDueAt} compact /></span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col bg-canvas/40">
          {!selected ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[15px] text-subtle">
              <MessageSquareText className="h-8 w-8" /> Pick a ticket to read and reply.
            </div>
          ) : !detail || detail.ticket.id !== selected ? (
            <div className="flex flex-1 items-center justify-center text-subtle"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : (
            <TicketPane key={detail.ticket.id} org={org} me={me} canWork={canWork} detail={detail} members={members} macros={macros.filter((m) => !m.deskId || m.deskId === detail.ticket.deskId)} onChange={refresh} setDetail={setDetail} />
          )}
        </section>
      </Card>

      {newOpen && (
        <NewTicketDialog
          org={org}
          desks={desks}
          members={members.filter((m) => m.canWork)}
          defaultDesk={deskId || desks[0]?.id || ""}
          onClose={() => setNewOpen(false)}
          onCreated={(id) => {
            setNewOpen(false);
            setSelected(id);
            void loadList();
          }}
        />
      )}
    </>
  );
}

function TicketPane({
  org, me, canWork, detail, members, macros, onChange, setDetail,
}: {
  org: { id: string; slug: string };
  me: { id: string; name: string };
  canWork: boolean;
  detail: Detail;
  members: Member[];
  macros: Macro[];
  onChange: () => void;
  setDetail: (fn: (d: Detail | null) => Detail | null) => void;
}) {
  const t = detail.ticket;
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [sendStatus, setSendStatus] = useState<"" | TicketStatus>("");
  const [sending, setSending] = useState(false);
  const [escalating, setEscalating] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [detail.messages.length]);

  async function patch(input: { status?: TicketStatus; priority?: Priority; assigneeId?: string | null }) {
    const r = await updateDeskTicketAction(org.id, t.id, input);
    if (!r.ok) return void toast.error(r.message);
    if (input.status) toast.success(`Marked ${STATUS_LABEL[input.status].toLowerCase()}`);
    onChange();
  }

  async function send() {
    const text = body.trim();
    if (!text || sending) return;
    setSending(true);
    const r = await deskReplyAction(org.id, t.id, { body: text, internal, status: sendStatus || undefined });
    setSending(false);
    if (!r.ok) return void toast.error(r.message);
    setBody("");
    setSendStatus("");
    setDetail((d) => (d ? { ...d, ticket: { ...d.ticket, status: r.status }, messages: [...d.messages, r.message as Msg] } : d));
    toast.success(internal ? "Note added" : `Reply sent to ${t.requesterEmail}`);
    onChange();
  }

  async function insertMacro(id: string) {
    if (!id) return;
    const r = await applyMacroAction(org.id, t.id, id);
    if (!r.ok) return void toast.error(r.message);
    setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${r.body}` : r.body));
  }

  async function escalate() {
    setEscalating(true);
    const r = await createTaskFromTicketAction(org.id, t.id);
    setEscalating(false);
    if (!r.ok) return void toast.error(r.message);
    toast.success(`Created ${r.task.ref}`);
    onChange();
  }

  return (
    <>
      <div className="border-b border-border bg-white px-6 py-4">
        <div className="flex items-start gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[13px] text-subtle">
              <span className="font-semibold">{t.ref}</span> · {t.deskName} · via {t.channel} · opened {stamp(t.createdAt)}
            </div>
            <h2 className="mt-0.5 truncate text-[18px] font-semibold">{t.subject}</h2>
            <div className="truncate text-[13.5px] text-muted">
              {t.requesterName} &lt;{t.requesterEmail}&gt;{t.client && <> · {t.client.name}</>}
            </div>
          </div>
          <div className="ml-auto flex shrink-0 flex-col items-end gap-1.5">
            <SlaBadge state={t.sla} dueAt={t.slaDueAt} />
            {t.firstResponseAt && <span className="text-[12px] text-subtle">First reply {relTime(t.firstResponseAt)}</span>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select aria-label="Status" disabled={!canWork} value={t.status} onChange={(e) => patch({ status: e.target.value as TicketStatus })} className="h-9 w-36 text-[14px]">
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </Select>
          <Select aria-label="Priority" disabled={!canWork} value={t.priority} onChange={(e) => patch({ priority: e.target.value as Priority })} className="h-9 w-32 text-[14px]">
            {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_STYLE[p].label}</option>)}
          </Select>
          <Select aria-label="Assignee" disabled={!canWork} value={t.assignee?.id ?? ""} onChange={(e) => patch({ assigneeId: e.target.value || null })} className="h-9 w-48 text-[14px]">
            <option value="">Unassigned</option>
            {members.filter((m) => m.canWork || m.id === t.assignee?.id).map((m) => <option key={m.id} value={m.id}>{m.id === me.id ? `${m.name} (me)` : m.name}</option>)}
          </Select>
          {canWork && !t.assignee && (
            <Button size="sm" variant="ghost" onClick={() => patch({ assigneeId: me.id })}>Take it</Button>
          )}
          <div className="ml-auto">
            {t.task ? (
              <Link href={`/w/${org.slug}/projects/${t.task.projectKey}?task=${t.task.id}`} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[13.5px] font-medium hover:bg-canvas">
                <ExternalLink className="h-4 w-4" /> {t.task.ref}
              </Link>
            ) : canWork ? (
              <Button
                size="sm"
                variant="outline"
                disabled={escalating}
                title={t.deskHasProject ? "Create a task in the desk's project" : "Pick a project for this desk in Desk settings first"}
                onClick={escalate}
              >
                {escalating ? <Loader2 className="h-4 w-4 animate-spin" /> : <ListPlus className="h-4 w-4" />} Create task
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5">
        {detail.messages.map((m) => (
          <div key={m.id} className={cn("flex flex-col", m.fromRequester ? "items-start" : "items-end")}>
            <span className="mb-0.5 flex items-center gap-1 px-1 text-[11.5px] font-medium text-subtle">
              {m.internal && <Lock className="h-3 w-3" />}
              {m.internal ? `Internal note · ${m.authorName}` : m.authorName} · {stamp(m.createdAt)}
            </span>
            <div
              className={cn(
                "max-w-[75%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed",
                m.internal ? "rounded-tr-md border border-amber-200 bg-amber-50 text-amber-950" : m.fromRequester ? "rounded-tl-md bg-white shadow-card" : "rounded-tr-md bg-primary text-white",
              )}
            >
              {m.body}
            </div>
          </div>
        ))}
      </div>

      {canWork ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className={cn("border-t border-border p-4 sm:pr-20" /* room for the floating support bubble */, internal ? "bg-amber-50/60" : "bg-white")}
        >
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-border bg-white p-0.5" role="group" aria-label="Message type">
              <button type="button" onClick={() => setInternal(false)} className={cn("cursor-pointer rounded-md px-3 py-1 text-[13px] font-medium", !internal ? "bg-primary-soft text-primary" : "text-muted")}>Reply</button>
              <button type="button" onClick={() => setInternal(true)} className={cn("flex cursor-pointer items-center gap-1 rounded-md px-3 py-1 text-[13px] font-medium", internal ? "bg-amber-100 text-amber-800" : "text-muted")}>
                <Lock className="h-3 w-3" /> Internal note
              </button>
            </div>
            {macros.length > 0 && (
              <label className="flex items-center gap-1.5 text-[13px] text-muted">
                <Zap className="h-3.5 w-3.5" />
                <select value="" onChange={(e) => void insertMacro(e.target.value)} className="h-8 cursor-pointer rounded-md border border-border bg-white px-2 text-[13px]" aria-label="Insert macro">
                  <option value="">Insert macro…</option>
                  {macros.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                </select>
              </label>
            )}
            <span className="ml-auto text-[12.5px] text-subtle">{internal ? "Only your team sees notes." : `Emails ${t.requesterEmail}`}</span>
          </div>
          <div className="flex items-end gap-2">
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={3}
              maxLength={10_000}
              placeholder={internal ? "Add a note for your team…" : `Reply to ${t.requesterName.split(" ")[0]}… (Ctrl+Enter sends)`}
              aria-label={internal ? "Internal note" : "Reply"}
              className="max-h-48 flex-1 resize-none rounded-xl border border-border bg-white px-3 py-2 text-[14.5px] outline-none focus:border-primary"
            />
            <div className="flex flex-col gap-1.5">
              <select value={sendStatus} onChange={(e) => setSendStatus(e.target.value as TicketStatus | "")} className="h-8 cursor-pointer rounded-md border border-border bg-white px-2 text-[12.5px]" aria-label="Status after sending">
                <option value="">Keep status</option>
                {STATUSES.map((s) => <option key={s} value={s}>Set {STATUS_LABEL[s].toLowerCase()}</option>)}
              </select>
              <button type="submit" disabled={!body.trim() || sending} className={cn("flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-4 text-[14px] font-semibold text-white disabled:cursor-default disabled:opacity-40", internal ? "bg-amber-600 hover:bg-amber-700" : "bg-primary hover:bg-primary-dark")}>
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : internal ? <Lock className="h-4 w-4" /> : <Send className="h-4 w-4" />} {internal ? "Add note" : "Send"}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="border-t border-border bg-white px-6 py-3 text-[13.5px] text-subtle">You have view access. Ask an admin for member access to reply.</div>
      )}
    </>
  );
}

function NewTicketDialog({
  org, desks, members, defaultDesk, onClose, onCreated,
}: {
  org: { id: string };
  desks: Desk[];
  members: Member[];
  defaultDesk: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [pending, setPending] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal aria-labelledby="new-ticket-title" onClick={onClose}>
      <Card className="w-full max-w-lg p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center">
          <h2 id="new-ticket-title" className="text-[18px] font-semibold">Log a ticket for someone</h2>
          <button onClick={onClose} className="ml-auto cursor-pointer rounded-md p-1 text-muted hover:bg-canvas" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const get = (k: string) => String(fd.get(k) ?? "");
            setPending(true);
            const r = await createAgentTicketAction(org.id, {
              deskId: get("deskId"), name: get("name"), email: get("email"), subject: get("subject"), body: get("body"),
              priority: get("priority") as Priority, assigneeId: get("assigneeId") || null, notify: fd.get("notify") === "on",
            });
            setPending(false);
            if (!r.ok) return void toast.error(r.message);
            toast.success(`Created ${r.ref}`);
            onCreated(r.id);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label htmlFor="nt-desk">Desk</Label><Select id="nt-desk" name="deskId" defaultValue={defaultDesk} className="h-10">{desks.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></div>
            <div className="space-y-1"><Label htmlFor="nt-pri">Priority</Label><Select id="nt-pri" name="priority" defaultValue="medium" className="h-10">{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_STYLE[p].label}</option>)}</Select></div>
            <div className="space-y-1"><Label htmlFor="nt-name">Requester name</Label><Input id="nt-name" name="name" required maxLength={120} className="h-10" /></div>
            <div className="space-y-1"><Label htmlFor="nt-email">Requester email</Label><Input id="nt-email" name="email" type="email" required maxLength={255} className="h-10" /></div>
          </div>
          <div className="space-y-1"><Label htmlFor="nt-subject">Subject</Label><Input id="nt-subject" name="subject" required maxLength={200} className="h-10" /></div>
          <div className="space-y-1"><Label htmlFor="nt-body">What they need</Label><Textarea id="nt-body" name="body" required rows={4} maxLength={10_000} /></div>
          <div className="space-y-1"><Label htmlFor="nt-assignee">Assignee</Label>
            <Select id="nt-assignee" name="assigneeId" defaultValue="" className="h-10"><option value="">Unassigned</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          </div>
          <label className="flex items-center gap-2 text-[14px] text-muted"><input type="checkbox" name="notify" defaultChecked /> Email them a confirmation with their follow-up link</label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button disabled={pending}>{pending && <Loader2 className="h-4 w-4 animate-spin" />} Create ticket</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
