"use client";

import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { requesterReplyAction, requesterTicketAction } from "@/actions/desk.actions";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { StatusTag, type TicketStatus } from "./sla-badge";

type Msg = { id: string; body: string; fromRequester: boolean; authorName: string; createdAt: Date | string };
type Ticket = { ref: string; subject: string; status: TicketStatus; deskName: string; workspace: string; requesterName: string; createdAt: Date | string; messages: Msg[] };

const stamp = (d: Date | string) => new Date(d).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const STATUS_NOTE: Record<TicketStatus, string> = {
  new: "We've received your request and will reply soon.",
  open: "We're working on it.",
  pending: "We're waiting on a reply from you.",
  resolved: "We think this is sorted. Reply below if you still need help and we'll reopen it.",
  closed: "This request is closed. Please open a new request if you need more help.",
};

export function RequesterThread({ token, initial }: { token: string; initial: Ticket }) {
  const [ticket, setTicket] = useState<Ticket>(initial);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(async () => {
      if (document.hidden) return;
      const r = await requesterTicketAction(token);
      if (r.ok) setTicket(r.ticket as Ticket);
    }, 15_000);
    return () => window.clearInterval(id);
  }, [token]);

  async function send() {
    const text = body.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    const r = await requesterReplyAction(token, text);
    setSending(false);
    if (!r.ok) return setError(r.message);
    setBody("");
    setTicket((t) => ({ ...t, status: r.status, messages: [...t.messages, r.message as Msg] }));
  }

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border p-6">
        <p className="text-[13px] font-medium text-subtle">{ticket.workspace} · {ticket.deskName}</p>
        <div className="mt-1 flex items-start gap-3">
          <h1 className="min-w-0 flex-1 text-2xl font-bold tracking-tight">{ticket.subject}</h1>
          <StatusTag status={ticket.status} className="mt-1.5 text-[13px]" />
        </div>
        <p className="mt-1 text-[14px] text-muted">{ticket.ref} · opened {stamp(ticket.createdAt)}</p>
        <p className="mt-3 rounded-lg bg-canvas px-3 py-2 text-[14px] text-muted">{STATUS_NOTE[ticket.status]}</p>
      </div>

      <div className="space-y-4 bg-canvas/40 px-6 py-5">
        {ticket.messages.map((m) => (
          <div key={m.id} className={cn("flex flex-col", m.fromRequester ? "items-end" : "items-start")}>
            <span className="mb-0.5 px-1 text-[12px] font-medium text-subtle">{m.fromRequester ? "You" : m.authorName} · {stamp(m.createdAt)}</span>
            <div className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed", m.fromRequester ? "rounded-tr-md bg-primary text-white" : "rounded-tl-md bg-white shadow-card")}>
              {m.body}
            </div>
          </div>
        ))}
      </div>

      {ticket.status !== "closed" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="border-t border-border p-5"
        >
          <label htmlFor="rq-reply" className="mb-1.5 block text-[14px] font-medium text-muted">Add a reply</label>
          <textarea
            id="rq-reply"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            maxLength={10_000}
            className="w-full resize-y rounded-xl border border-border bg-white px-3 py-2 text-[15px] outline-none focus:border-primary"
            placeholder="Write your message…"
          />
          {error && <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-[14px] text-rose-800">{error}</p>}
          <div className="mt-3 flex items-center">
            <p className="text-[12.5px] text-subtle">Keep this page&apos;s link private: anyone with it can see this conversation.</p>
            <button type="submit" disabled={!body.trim() || sending} className="ml-auto flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 text-[14px] font-semibold text-white hover:bg-primary-dark disabled:cursor-default disabled:opacity-40">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
            </button>
          </div>
        </form>
      )}
    </Card>
  );
}
