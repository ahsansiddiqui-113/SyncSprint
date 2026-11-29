"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { BookOpen, Loader2, MessageCircle, Send, X } from "lucide-react";
import { getMyChatAction, markSupportReadAction, myUnreadSupportAction, sendSupportMessageAction } from "@/actions/support.actions";
import { matchGuide } from "@/lib/support-guide";
import { cn } from "@/lib/utils";

/** Other parts of the app open the chat with this event; it closes when voice opens (and vice versa). */
export const OPEN_SUPPORT = "syncsprint:open-support";
const OPEN_VOICE = "syncsprint:open-voice";

type Msg = { id: string; body: string; fromSupport: boolean; automated?: boolean; authorName: string | null; createdAt: string; pending?: boolean };

const TOPICS = [
  { label: "I found a bug", prefix: "Bug: " },
  { label: "Billing question", prefix: "Billing: " },
  { label: "How do I…?", prefix: "How do I " },
  { label: "Feature idea", prefix: "Idea: " },
];

/** While a customer types, suggest matching parts of the How-it-works guide. */
function useHelpMatches(text: string) {
  return useMemo(() => matchGuide(text, 3), [text]);
}

/** Guide links inside replies ("/how-it-works#members") become clickable. */
function Linked({ text }: { text: string }) {
  const parts = text.split(/(\/how-it-works#[a-z0-9-]+|https?:\/\/[^\s)]+)/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <Link key={i} href={p} target="_blank" className="font-medium text-primary underline underline-offset-2">
            {p.startsWith("/how-it-works") ? "Open in the guide" : p}
          </Link>
        ) : (
          p
        ),
      )}
    </>
  );
}

const timeLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

export function SupportChat({ organizationId, firstName }: { organizationId: string | null; firstName: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [unread, setUnread] = useState(0);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [typingUntil, setTypingUntil] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const matches = useHelpMatches(text);

  const load = useCallback(async () => {
    const r = await getMyChatAction();
    if (!r.ok) return;
    setMsgs((prev) => {
      const pending = prev.filter((m) => m.pending);
      return [...r.messages, ...pending.filter((p) => !r.messages.some((m) => m.body === p.body && !m.fromSupport))];
    });
    if (r.messages.at(-1)?.fromSupport) setTypingUntil(0);
    setLoaded(true);
    if (r.conversation?.unreadForUser) {
      await markSupportReadAction();
      setUnread(0);
    }
  }, []);

  // Closed: check for replies now and then (and when the tab regains focus). Open: every few seconds.
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (stop) return;
      if (open) await load();
      else {
        const r = await myUnreadSupportAction();
        if (r.ok && !stop) setUnread(r.unread);
      }
    };
    void tick();
    const id = window.setInterval(tick, open ? 4000 : 45_000);
    const onFocus = () => void tick();
    window.addEventListener("focus", onFocus);
    return () => {
      stop = true;
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [open, load]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onVoice = () => setOpen(false);
    window.addEventListener(OPEN_SUPPORT, onOpen);
    window.addEventListener(OPEN_VOICE, onVoice);
    return () => {
      window.removeEventListener(OPEN_SUPPORT, onOpen);
      window.removeEventListener(OPEN_VOICE, onVoice);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs, open]);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setText("");
    const temp: Msg = { id: `tmp-${Date.now()}`, body, fromSupport: false, authorName: null, createdAt: new Date().toISOString(), pending: true };
    setMsgs((m) => [...m, temp]);
    const r = await sendSupportMessageAction(body, { organizationId, page: pathname });
    setSending(false);
    if (!r.ok) {
      setMsgs((m) => m.filter((x) => x.id !== temp.id));
      setText(body);
      return void toast.error(r.message);
    }
    setMsgs((m) => m.map((x) => (x.id === temp.id ? r.message : x)));
    if (r.autoReply) {
      // The instant reply is written on the server right after this; check quickly a few times.
      setTypingUntil(Date.now() + 15_000);
      for (const ms of [1200, 2500, 4500, 8000, 12_000]) setTimeout(() => void load(), ms);
      setTimeout(() => setTypingUntil(0), 15_000);
    }
  }

  const toggle = () => {
    // Opening goes through the event so voice closes too; our own listener sets open.
    if (open) setOpen(false);
    else window.dispatchEvent(new Event(OPEN_SUPPORT));
  };

  return (
    <>
      <button
        onClick={toggle}
        aria-label={open ? "Close support chat" : unread ? `Support chat, ${unread} new ${unread === 1 ? "reply" : "replies"}` : "Chat with support"}
        title="Chat with SyncSprint support"
        className="fixed bottom-5 right-5 z-40 flex h-14 w-14 cursor-pointer items-center justify-center rounded-full bg-[#16171d] text-white shadow-lift transition-transform hover:scale-105"
      >
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
        {!open && unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[12px] font-bold ring-2 ring-white">{unread}</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Support chat"
          className="fixed inset-x-0 bottom-0 z-50 flex h-[85vh] flex-col overflow-hidden rounded-t-2xl border border-border bg-white shadow-lift animate-fade-up sm:inset-x-auto sm:bottom-24 sm:right-5 sm:h-[560px] sm:max-h-[calc(100vh-8rem)] sm:w-[380px] sm:rounded-2xl"
        >
          <div className="flex items-center gap-3 bg-linear-to-br from-[#7b68ee] to-[#5b4fd8] px-4 py-4 text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20"><MessageCircle className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <div className="text-[15.5px] font-semibold">SyncSprint support</div>
              <div className="flex items-center gap-1.5 text-[12.5px] text-white/85">
                <span className="h-2 w-2 rounded-full bg-emerald-300" /> We usually reply within a few hours
              </div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close" className="cursor-pointer rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas px-4 py-4">
            {!loaded ? (
              <div className="flex justify-center py-10 text-subtle"><Loader2 className="h-5 w-5 animate-spin" /></div>
            ) : (
              <>
                <div className="max-w-[85%] rounded-2xl rounded-tl-md bg-white px-3.5 py-2.5 text-[14.5px] leading-relaxed shadow-card">
                  Hi {firstName || "there"} 👋 How can we help? Ask anything, report a bug or share an idea. We'll reply here and by email.
                </div>
                {msgs.length === 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {TOPICS.map((t) => (
                      <button
                        key={t.label}
                        onClick={() => {
                          setText(t.prefix);
                          inputRef.current?.focus();
                        }}
                        className="cursor-pointer rounded-full border border-primary/30 bg-white px-3 py-1.5 text-[13px] font-medium text-primary hover:bg-primary-soft"
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                )}
                {msgs.map((m) => (
                  <div key={m.id} className={cn("flex flex-col", m.fromSupport ? "items-start" : "items-end")}>
                    {m.fromSupport && (
                      <span className="mb-0.5 px-1 text-[11.5px] font-medium text-subtle">
                        {m.automated ? "Automatic reply · SyncSprint" : m.authorName ? `${m.authorName.split(" ")[0]} · SyncSprint` : "SyncSprint"}
                      </span>
                    )}
                    <div
                      className={cn(
                        "max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed",
                        m.fromSupport ? "rounded-tl-md bg-white shadow-card" : "rounded-tr-md bg-primary text-white",
                        m.pending && "opacity-70",
                      )}
                    >
                      {m.fromSupport ? <Linked text={m.body} /> : m.body}
                    </div>
                    <span className="mt-0.5 px-1 text-[11px] text-subtle">{m.pending ? "Sending…" : timeLabel(m.createdAt)}</span>
                  </div>
                ))}
                {typingUntil > 0 && !msgs.at(-1)?.fromSupport && (
                  <div className="flex w-fit items-center gap-1 rounded-2xl rounded-tl-md bg-white px-3.5 py-3 shadow-card" aria-label="SyncSprint is typing">
                    {[0, 150, 300].map((d) => (
                      <span key={d} className="h-2 w-2 animate-bounce rounded-full bg-subtle" style={{ animationDelay: d + "ms" }} />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {matches.length > 0 && (
            <div className="border-t border-border bg-primary-soft/40 px-4 py-2.5">
              <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-muted"><BookOpen className="h-3.5 w-3.5" /> This might help right away</div>
              <ul className="space-y-0.5">
                {matches.map((s) => (
                  <li key={s.id}>
                    <Link href={`/how-it-works#${s.id}`} target="_blank" className="text-[13px] font-medium text-primary hover:underline">{s.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="flex items-end gap-2 border-t border-border bg-white p-3"
          >
            <textarea
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder="Write a message…"
              aria-label="Message"
              className="max-h-32 min-h-10 flex-1 resize-none rounded-xl border border-border px-3 py-2 text-[14.5px] outline-none focus:border-primary"
            />
            <button type="submit" disabled={!text.trim() || sending} aria-label="Send" className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-primary text-white transition-colors hover:bg-primary-dark disabled:cursor-default disabled:opacity-40">
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
