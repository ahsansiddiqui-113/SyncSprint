"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Inbox, Loader2, RotateCcw, Send } from "lucide-react";
import { setSupportStatusAction, supportInboxAction, supportReplyAction, supportThreadAction } from "@/actions/support.actions";
import { Logo } from "@/components/ui/card";
import { cn } from "@/lib/utils";

type Row = {
  id: string; status: "open" | "closed"; unread: number; lastMessageAt: string; lastPage: string | null;
  customerName: string; customerEmail: string; orgName: string | null; orgSlug: string | null; plan: string | null;
  preview: string; previewFromSupport: boolean | null;
};
type Msg = { id: string; body: string; fromSupport: boolean; automated?: boolean; authorName: string | null; createdAt: string };
type Thread = {
  conversation: { id: string; status: "open" | "closed"; lastPage: string | null; createdAt: string; customerName: string; customerEmail: string; orgName: string | null; orgSlug: string | null; plan: string | null };
  messages: Msg[];
};

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
};
const stamp = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function SupportInbox({ me, initial, initialId }: { me: { name: string }; initial: Row[]; initialId: string | null }) {
  const [tab, setTab] = useState<"open" | "closed">("open");
  const [rows, setRows] = useState<Row[]>(initial);
  const [selected, setSelected] = useState<string | null>(initialId);
  const [thread, setThread] = useState<Thread | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    const r = await supportInboxAction(tab);
    if (r.ok) setRows(r.conversations as Row[]);
  }, [tab]);

  const loadThread = useCallback(async (id: string) => {
    const r = await supportThreadAction(id);
    if (r.ok) setThread(r as unknown as Thread);
  }, []);

  useEffect(() => {
    void loadList();
    const id = window.setInterval(loadList, 5000);
    return () => window.clearInterval(id);
  }, [loadList]);

  useEffect(() => {
    if (!selected) return setThread(null);
    void loadThread(selected);
    const url = new URL(window.location.href);
    url.searchParams.set("c", selected);
    window.history.replaceState(null, "", url);
    const id = window.setInterval(() => loadThread(selected), 4000);
    return () => window.clearInterval(id);
  }, [selected, loadThread]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [thread?.messages.length]);

  async function send() {
    const body = reply.trim();
    if (!body || !selected || sending) return;
    setSending(true);
    const r = await supportReplyAction(selected, body);
    setSending(false);
    if (!r.ok) return void toast.error(r.message);
    setReply("");
    setThread((t) => (t ? { ...t, conversation: { ...t.conversation, status: "open" }, messages: [...t.messages, r.message] } : t));
    void loadList();
  }

  async function setStatus(status: "open" | "closed") {
    if (!selected) return;
    const r = await setSupportStatusAction(selected, status);
    if (!r.ok) return void toast.error(r.message);
    toast.success(status === "closed" ? "Conversation closed" : "Conversation reopened");
    setThread((t) => (t ? { ...t, conversation: { ...t.conversation, status } } : t));
    void loadList();
  }

  const c = thread?.conversation;
  const unreadTotal = rows.filter((r) => r.unread > 0).length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas">
      <header className="flex items-center gap-3 border-b border-border bg-white px-8 py-3">
        <Logo className="text-[15px] [&_svg]:h-6 [&_svg]:w-6" />
        <span className="rounded-md bg-primary-soft px-2 py-0.5 text-[13px] font-semibold text-primary">Console</span>
        <Link href="/platform" className="ml-6 text-[14px] font-medium text-muted hover:text-foreground">Customers</Link>
        <span className="text-[14px] font-semibold text-foreground">Support inbox</span>
        <Link href="/platform/growth" className="text-[14px] font-medium text-muted hover:text-foreground">Growth</Link>
        <span className="ml-auto text-[14px] text-muted">Replying as {me.name}</span>
        <Link href="/w" className="text-[14px] font-medium text-primary hover:underline">Back to app</Link>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[360px] shrink-0 flex-col border-r border-border bg-white">
          <div className="flex gap-1 border-b border-border p-2">
            {(["open", "closed"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={cn("cursor-pointer rounded-md px-3 py-1.5 text-[13.5px] font-medium capitalize", tab === t ? "bg-primary-soft text-primary" : "text-muted hover:bg-canvas")}
              >
                {t}
                {t === "open" && tab === "open" && unreadTotal > 0 && <span className="ml-1.5 rounded-full bg-rose-500 px-1.5 text-[11.5px] font-bold text-white">{unreadTotal}</span>}
              </button>
            ))}
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {rows.length === 0 && (
              <li className="flex flex-col items-center gap-2 px-6 py-16 text-center text-[14px] text-subtle">
                <Inbox className="h-8 w-8" />
                {tab === "open" ? "No open conversations. Customers reach you from the chat bubble in the app." : "Nothing closed yet."}
              </li>
            )}
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  onClick={() => setSelected(r.id)}
                  className={cn("block w-full cursor-pointer border-b border-border px-4 py-3 text-left hover:bg-canvas", selected === r.id && "bg-primary-soft/50")}
                >
                  <div className="flex items-center gap-2">
                    {r.unread > 0 && <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" aria-label="Unread" />}
                    <span className={cn("truncate text-[14.5px]", r.unread > 0 ? "font-bold" : "font-semibold")}>{r.customerName}</span>
                    <span className="ml-auto shrink-0 text-[12px] text-subtle">{ago(r.lastMessageAt)}</span>
                  </div>
                  <div className="truncate text-[12.5px] text-subtle">{r.orgName ? `${r.orgName} · ${r.plan ?? ""}` : r.customerEmail}</div>
                  <div className={cn("mt-0.5 line-clamp-2 text-[13.5px]", r.unread > 0 ? "text-foreground" : "text-muted")}>
                    {r.previewFromSupport ? "You: " : ""}
                    {r.preview}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          {!selected ? (
            <div className="flex flex-1 items-center justify-center text-[15px] text-subtle">Pick a conversation.</div>
          ) : !thread ? (
            <div className="flex flex-1 items-center justify-center text-subtle"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : (
            <>
              <div className="flex items-center gap-4 border-b border-border bg-white px-6 py-3">
                <div className="min-w-0">
                  <div className="text-[16px] font-semibold">{c!.customerName}</div>
                  <div className="truncate text-[13px] text-muted">
                    {c!.customerEmail}
                    {c!.orgName && <> · {c!.orgName} ({c!.plan})</>}
                    {c!.lastPage && <> · last on <code className="text-[12.5px]">{c!.lastPage}</code></>}
                  </div>
                </div>
                <div className="ml-auto">
                  {c!.status === "open" ? (
                    <button onClick={() => setStatus("closed")} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[13.5px] font-medium hover:bg-canvas">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Close
                    </button>
                  ) : (
                    <button onClick={() => setStatus("open")} className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[13.5px] font-medium hover:bg-canvas">
                      <RotateCcw className="h-4 w-4" /> Reopen
                    </button>
                  )}
                </div>
              </div>

              <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5">
                {thread.messages.map((m) => (
                  <div key={m.id} className={cn("flex flex-col", m.fromSupport ? "items-end" : "items-start")}>
                    <span className="mb-0.5 px-1 text-[11.5px] font-medium text-subtle">{m.automated ? "Automatic reply (from the guide)" : m.fromSupport ? m.authorName ?? "SyncSprint" : c!.customerName} · {stamp(m.createdAt)}</span>
                    <div
                      className={cn(
                        "max-w-[70%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed",
                        m.automated ? "rounded-tr-md border border-dashed border-border bg-white text-muted" : m.fromSupport ? "rounded-tr-md bg-primary text-white" : "rounded-tl-md bg-white shadow-card",
                      )}
                    >
                      {m.body}
                    </div>
                  </div>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
                className="flex items-end gap-2 border-t border-border bg-white p-4"
              >
                <textarea
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  rows={2}
                  maxLength={2000}
                  placeholder={`Reply to ${c!.customerName.split(" ")[0]}… (Enter sends, Shift+Enter for a new line)`}
                  aria-label="Reply"
                  className="max-h-40 flex-1 resize-none rounded-xl border border-border px-3 py-2 text-[14.5px] outline-none focus:border-primary"
                />
                <button type="submit" disabled={!reply.trim() || sending} className="flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 text-[14px] font-semibold text-white hover:bg-primary-dark disabled:cursor-default disabled:opacity-40">
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
