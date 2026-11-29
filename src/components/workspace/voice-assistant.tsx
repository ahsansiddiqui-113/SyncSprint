"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Keyboard, Loader2, Mic, MicOff, Send, Sparkles, Volume2, VolumeX, X } from "lucide-react";
import { planVoiceAction } from "@/actions/voice.actions";
import { addCommentAction, createTaskAction, moveTaskAction, updateTaskAction } from "@/actions/task.actions";
import { addTimeEntryAction, createDocAction, createGoalAction, markNotificationsReadAction, startTimerAction, stopTimerAction } from "@/actions/collab.actions";
import { createInviteAction, createOrganizationAction, createProjectAction } from "@/actions/workspace.actions";
import { completeSprintAction, createSprintAction, startSprintAction } from "@/actions/sprint.actions";
import { addChecklistItemAction, createTagAction, setTaskTagAction } from "@/actions/breakdown.actions";
import { setWatchingAction } from "@/actions/customize.actions";
import { addTimeOffAction } from "@/actions/capacity.actions";
import type { VoicePlan, VoiceStep } from "@/server/services/voice";
import { VOICE_EXAMPLES } from "@/lib/voice/parse";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** Other parts of the app (the sidebar button) open the assistant with this event. */
export const OPEN_VOICE = "syncsprint:open-voice";

/* ---- the browser's speech recognition (Chrome, Edge, Safari); not in TypeScript's DOM types ---- */
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
function newRecognition(): Recognition | null {
  if (typeof window === "undefined") return null;
  const C = (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
  return C ? new C() : null;
}

type Phase = "idle" | "listening" | "thinking" | "confirm" | "running" | "done" | "error";
type Plan = Extract<VoicePlan, { ok: true }>;

const YES = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go(?:\s+ahead)?|do\s+it|confirm|create\s+it|please\s+do|sounds\s+good|correct|right)\b/i;
const NO = /^(?:no|nope|cancel|stop|don'?t|never\s*mind|wait)\b/i;

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const readPref = (k: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
};
const writePref = (k: string, v: boolean) => {
  try {
    localStorage.setItem(k, v ? "1" : "0");
  } catch {}
};

export function VoiceAssistant({ org }: { org: { id: string; slug: string } }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState("");
  const [interim, setInterim] = useState("");
  const [typed, setTyped] = useState("");
  const [typing, setTyping] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useState<{ text: string; details?: string[]; examples?: string[]; links?: { label: string; href: string | null }[] } | null>(null);
  const [speakOn, setSpeakOn] = useState(true);
  const [supported, setSupported] = useState(true);
  // The browser supports speech but the microphone permission was refused.
  const [micBlocked, setMicBlocked] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const confirmRec = useRef<Recognition | null>(null);
  const planRef = useRef<Plan | null>(null);
  planRef.current = plan;

  useEffect(() => {
    setSupported(!!newRecognition());
    setSpeakOn(readPref("ss.voice.speak", true));
  }, []);

  const projectKey = pathname.match(/^\/w\/[^/]+\/projects\/([^/?#]+)/)?.[1] ?? null;
  const taskId = params.get("task");

  /* -------------------------------- speaking -------------------------------- */
  const say = useCallback(
    (text: string, then?: () => void) => {
      if (!speakOn || typeof window === "undefined" || !("speechSynthesis" in window)) return then?.();
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text.replace(/[“”]/g, ""));
      u.rate = 1.05;
      u.onend = () => then?.();
      u.onerror = () => then?.();
      window.speechSynthesis.speak(u);
    },
    [speakOn],
  );

  const stopAll = useCallback(() => {
    rec.current?.abort();
    confirmRec.current?.abort();
    rec.current = null;
    confirmRec.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  const close = useCallback(() => {
    stopAll();
    setOpen(false);
    setPhase("idle");
    setPlan(null);
    setMessage(null);
    setHeard("");
    setInterim("");
  }, [stopAll]);

  /* --------------------------------- running --------------------------------- */
  const run = useCallback(
    async (p: Plan) => {
      confirmRec.current?.abort();
      setPhase("running");
      let lastTask: { id: string; version: number; key?: string; number?: number } | null = null;
      let openHref = p.openAfter;
      const fail = (text: string) => {
        setPhase("error");
        setMessage({ text });
        say(text);
      };
      try {
        for (const step of p.steps as VoiceStep[]) {
          switch (step.op) {
            case "navigate":
              router.push(step.href);
              break;
            case "search":
            case "help":
            case "answer":
              break;
            case "tag": {
              let tagId = step.tagId;
              if (!tagId) {
                const c = await createTagAction(step.organizationId, step.tagName, step.color);
                if (!c.ok) return fail(c.message);
                tagId = c.tag.id;
              }
              const r = await setTaskTagAction(step.organizationId, step.taskId, tagId, step.on);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "checklist": {
              const r = await addChecklistItemAction(step.organizationId, step.taskId, step.text);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "watch": {
              const r = await setWatchingAction(step.organizationId, step.taskId, step.on);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "logTime": {
              const r = await addTimeEntryAction(step.organizationId, step.input);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "readAll": {
              const r = await markNotificationsReadAction(step.organizationId, []);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "startSprint": {
              const r = await startSprintAction(step.organizationId, step.sprintId);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "completeSprint": {
              const r = await completeSprintAction(step.organizationId, step.sprintId, "backlog");
              if (!r.ok) return fail(r.message);
              break;
            }
            case "timeOff": {
              const r = await addTimeOffAction(step.organizationId, step.input);
              if (!r.ok) return fail(r.message);
              break;
            }
              break;
            case "createTask": {
              const r = await createTaskAction(step.input, localToday());
              if (!r.ok) return fail(r.message);
              lastTask = { id: r.task.id, version: r.task.version, number: r.task.taskNumber };
              if (openHref) openHref = `${openHref.split("?")[0]}?task=${r.task.id}`;
              break;
            }
            case "moveTask": {
              const r = await moveTaskAction({ ...step.input, expectedVersion: lastTask?.id === step.input.taskId ? lastTask.version : step.input.expectedVersion }, localToday());
              if (!r.ok) return fail(r.message);
              if (r.conflict) return fail("Someone changed that task a moment ago. Say it again to retry.");
              lastTask = { id: r.task.id, version: r.task.version };
              break;
            }
            case "updateTask": {
              const r = await updateTaskAction({ ...step.input, expectedVersion: lastTask?.id === step.input.taskId ? lastTask.version : step.input.expectedVersion }, localToday());
              if (!r.ok) return fail(r.message);
              if (r.conflict) return fail("Someone changed that task a moment ago. Say it again to retry.");
              lastTask = { id: r.task.id, version: r.task.version };
              break;
            }
            case "comment": {
              const r = await addCommentAction(step.organizationId, step.taskId, step.body);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "startTimer": {
              const r = await startTimerAction(step.organizationId, step.taskId);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "stopTimer": {
              const r = await stopTimerAction(step.organizationId);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "createProject": {
              const r = await createProjectAction(step.input);
              if (!r.ok) return fail(r.message);
              openHref = `/w/${org.slug}/projects/${r.key}`;
              break;
            }
            case "createWorkspace": {
              // Redirects to the new workspace when it succeeds.
              const r = await createOrganizationAction(step.name);
              if (r && !r.ok) return fail(r.message);
              break;
            }
            case "createDoc": {
              const r = await createDocAction(step.organizationId, step.title);
              if (!r.ok) return fail(r.message);
              openHref = `/w/${org.slug}/docs/${r.id}`;
              break;
            }
            case "createGoal": {
              const r = await createGoalAction(step.organizationId, step.input);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "createSprint": {
              const r = await createSprintAction(step.organizationId, step.projectId, step.input);
              if (!r.ok) return fail(r.message);
              break;
            }
            case "invite": {
              const r = await createInviteAction(step.organizationId, step.email, step.role);
              if (!r.ok) return fail(r.message);
              break;
            }
          }
        }
      } catch (err) {
        // A successful redirect (new workspace) arrives here as Next's redirect signal: let it through.
        if (err && typeof err === "object" && "digest" in err && String((err as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")) throw err;
        return fail("Something went wrong. Please try again.");
      }
      router.refresh();
      const onlyLook = p.steps.every((s) => s.op === "navigate" || s.op === "search" || s.op === "help" || s.op === "answer");
      if (onlyLook) {
        const search = p.steps.find((s) => s.op === "search");
        const help = p.steps.find((s) => s.op === "help");
        setPhase("done");
        const ans = p.steps.find((s) => s.op === "answer");
        setMessage({
          text: p.summary,
          // Answers without their own detail lines (sprint progress, "nothing is overdue"…) show what was said.
          details: p.details.length ? p.details : ans && ans.op === "answer" && ans.items.length <= 1 ? [p.speak] : undefined,
          links: search && search.op === "search" ? search.results : ans && ans.op === "answer" ? ans.items : undefined,
          examples: help && help.op === "help" ? help.examples : undefined,
        });
        say(p.speak);
        if (p.steps.some((s) => s.op === "navigate")) setTimeout(close, 900);
        return;
      }
      const doneText = p.needsConfirm ? `Done: ${p.summary.charAt(0).toLowerCase()}${p.summary.slice(1)}.` : p.speak;
      setPhase("done");
      setMessage({ text: doneText, links: openHref ? [{ label: "Open it", href: openHref }] : undefined });
      say(p.needsConfirm ? "Done." : p.speak);
      toast.success(doneText);
    },
    [close, org.slug, router, say],
  );

  /** After reading a plan out, listen briefly for "yes" / "no". */
  const listenForYesNo = useCallback(() => {
    const r = newRecognition();
    if (!r) return;
    confirmRec.current = r;
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      const said = (e.results[e.results.length - 1]?.[0].transcript ?? "").trim();
      const p = planRef.current;
      if (!p) return;
      if (YES.test(said)) void run(p);
      else if (NO.test(said)) {
        setPhase("idle");
        setPlan(null);
        setMessage({ text: "Cancelled. Nothing was changed." });
        say("Okay, cancelled.");
      }
    };
    r.onerror = () => {};
    r.onend = () => {
      if (confirmRec.current === r) confirmRec.current = null;
    };
    try {
      r.start();
    } catch {}
  }, [run, say]);

  /* ------------------------------- understanding ------------------------------ */
  const understand = useCallback(
    async (text: string) => {
      const said = text.trim();
      if (!said) {
        setPhase("idle");
        return;
      }
      setHeard(said);
      setInterim("");
      setPhase("thinking");
      setMessage(null);
      setPlan(null);
      const r = await planVoiceAction(org.id, said, { projectKey, taskId, today: localToday() });
      if (!r.ok) {
        setPhase("error");
        setMessage({ text: r.message });
        say(r.message);
        return;
      }
      const p = r.plan;
      if (!p.ok) {
        setPhase("error");
        setMessage({ text: p.message, examples: p.examples });
        say(p.speak);
        return;
      }
      if (!p.needsConfirm) return void run(p);
      setPlan(p);
      setPhase("confirm");
      say(p.speak, () => {
        if (planRef.current === p && supported && !micBlocked) listenForYesNo();
      });
    },
    [listenForYesNo, micBlocked, org.id, projectKey, run, say, supported, taskId],
  );

  /* -------------------------------- listening -------------------------------- */
  const listen = useCallback(() => {
    stopAll();
    setMessage(null);
    setPlan(null);
    setHeard("");
    setInterim("");
    const r = newRecognition();
    if (!r) {
      setSupported(false);
      setTyping(true);
      return;
    }
    rec.current = r;
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = "";
    r.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText += res[0].transcript;
        else live += res[0].transcript;
      }
      setInterim(live || finalText);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setMicBlocked(true);
        setPhase("error");
        setMessage({ text: "Microphone access is blocked. Allow it in your browser's address bar, or type your command instead." });
        setTyping(true);
      } else if (e.error === "no-speech") {
        setPhase("error");
        setMessage({ text: "I didn't hear anything. Tap the mic and try again." });
      } else if (e.error !== "aborted") {
        setPhase("error");
        setMessage({ text: "Voice input stopped. Tap the mic to try again, or type instead." });
      }
    };
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = null;
      if (finalText.trim()) void understand(finalText);
      else setPhase((ph) => (ph === "listening" ? "idle" : ph));
    };
    setPhase("listening");
    try {
      r.start();
    } catch {
      setPhase("idle");
    }
  }, [stopAll, understand]);

  /* ------------------------------ open / keyboard ----------------------------- */
  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      setTimeout(() => listen(), 50);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyV") {
        e.preventDefault();
        if (open && phase === "listening") rec.current?.stop();
        // Through the event, so the support chat (same corner) closes too.
        else window.dispatchEvent(new Event(OPEN_VOICE));
      }
    };
    // Opening the support chat closes this panel (they share the bottom-right corner).
    const onSupport = () => {
      stopAll();
      setOpen(false);
    };
    window.addEventListener(OPEN_VOICE, onOpen);
    window.addEventListener("syncsprint:open-support", onSupport);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_VOICE, onOpen);
      window.removeEventListener("syncsprint:open-support", onSupport);
      window.removeEventListener("keydown", onKey);
    };
  }, [listen, open, phase, stopAll]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "Enter" && phase === "confirm" && planRef.current && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        void run(planRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, open, phase, run]);

  useEffect(() => () => stopAll(), [stopAll]);

  /* ----------------------------------- UI ----------------------------------- */
  const toggleSpeak = () => {
    const v = !speakOn;
    setSpeakOn(v);
    writePref("ss.voice.speak", v);
    if (!v && "speechSynthesis" in window) window.speechSynthesis.cancel();
  };

  return (
    <>
      {/* Floating mic on phones (the sidebar, with its mic button, is hidden there). */}
      {!open && (
        <button
          onClick={() => window.dispatchEvent(new Event(OPEN_VOICE))}
          title="Voice commands (Alt+V)"
          aria-label="Voice commands"
          className="fixed bottom-24 right-5 z-40 flex h-14 w-14 cursor-pointer items-center justify-center rounded-full bg-primary text-white shadow-glow transition-transform hover:scale-105 md:hidden"
        >
          <Mic className="h-6 w-6" />
        </button>
      )}

      {open && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 sm:bottom-20 sm:right-5 sm:left-auto sm:justify-end" role="dialog" aria-label="Voice commands">
          <div className="w-full max-w-md animate-fade-up rounded-2xl border border-border bg-white shadow-lift">
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <Sparkles className="h-4 w-4 text-primary" />
              <span className="text-[15px] font-semibold">Voice commands</span>
              <span className="ml-auto flex items-center gap-1">
                <button onClick={toggleSpeak} title={speakOn ? "Spoken replies on" : "Spoken replies off"} aria-label={speakOn ? "Turn spoken replies off" : "Turn spoken replies on"} className="cursor-pointer rounded-md p-1.5 text-subtle hover:bg-hover hover:text-foreground">
                  {speakOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                </button>
                <button onClick={() => setTyping((t) => !t)} title="Type a command" aria-label="Type a command" className={cn("cursor-pointer rounded-md p-1.5 hover:bg-hover hover:text-foreground", typing ? "text-primary" : "text-subtle")}>
                  <Keyboard className="h-4 w-4" />
                </button>
                <button onClick={close} aria-label="Close" className="cursor-pointer rounded-md p-1.5 text-subtle hover:bg-hover hover:text-foreground">
                  <X className="h-4 w-4" />
                </button>
              </span>
            </div>

            <div className="space-y-3 px-4 py-4">
              {/* What was heard */}
              <div className="flex items-start gap-3">
                <button
                  onClick={() => (phase === "listening" ? rec.current?.stop() : listen())}
                  disabled={!supported || phase === "thinking" || phase === "running"}
                  aria-label={phase === "listening" ? "Stop listening" : "Start listening"}
                  className={cn(
                    "relative flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full text-white transition-colors disabled:cursor-default disabled:opacity-50",
                    phase === "listening" ? "bg-rose-500" : "bg-primary hover:bg-primary-dark",
                  )}
                >
                  {phase === "listening" && <span className="absolute inset-0 animate-ping rounded-full bg-rose-400/50" />}
                  {supported ? <Mic className="relative h-5 w-5" /> : <MicOff className="h-5 w-5" />}
                </button>
                <div className="min-w-0 flex-1 pt-1">
                  <div className="text-[12.5px] font-semibold uppercase tracking-wide text-subtle">
                    {phase === "listening" ? "Listening…" : phase === "thinking" ? "Understanding…" : phase === "running" ? "Working on it…" : heard ? "You said" : supported ? "Tap the mic and speak" : "Type a command"}
                  </div>
                  <div className={cn("mt-0.5 text-[15px] leading-snug", !(interim || heard) && "text-subtle")}>
                    {interim || heard || (supported ? "e.g. “Create a bug called login fails on Safari, due Friday”" : "Voice input isn't available in this browser. Chrome, Edge and Safari support it.")}
                  </div>
                </div>
                {(phase === "thinking" || phase === "running") && <Loader2 className="mt-2 h-5 w-5 animate-spin text-primary" />}
              </div>

              {/* The plan, waiting for a yes */}
              {phase === "confirm" && plan && (
                <div className="rounded-xl border border-primary/30 bg-primary-soft/50 p-3">
                  <div className="text-[15px] font-semibold">{plan.summary}</div>
                  {plan.details.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 text-[13.5px] text-muted">
                      {plan.details.map((d) => <li key={d}>{d}</li>)}
                    </ul>
                  )}
                  <div className="mt-3 flex items-center gap-2">
                    <Button size="sm" onClick={() => void run(plan)}><Check className="h-4 w-4" /> Do it</Button>
                    <Button size="sm" variant="outline" onClick={() => { confirmRec.current?.abort(); setPlan(null); setPhase("idle"); setMessage({ text: "Cancelled. Nothing was changed." }); }}>Cancel</Button>
                    <span className="ml-auto text-[12px] text-subtle">{supported && speakOn && !micBlocked ? "or say “yes”" : "or press Enter"}</span>
                  </div>
                  {plan.understoodBy === "ai" && <div className="mt-2 text-[12px] text-subtle">Understood with AI help. Check the details.</div>}
                </div>
              )}

              {/* Results, errors, help */}
              {message && (
                <div className={cn("rounded-xl p-3 text-[14px]", phase === "error" ? "border border-amber-200 bg-amber-50 text-amber-900" : "border border-border bg-surface-2/60")}>
                  <div className="font-medium">{message.text}</div>
                  {message.details && (
                    <ul className="mt-1.5 space-y-0.5 text-[13.5px] text-muted">
                      {message.details.map((d) => <li key={d}>{d}</li>)}
                    </ul>
                  )}
                  {message.links && message.links.length > 0 && (
                    <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                      {message.links.map((l, i) => (
                        <li key={`${i}-${l.label}`}>
                          {l.href ? (
                            <Link href={l.href} onClick={close} className="text-[13.5px] font-medium text-primary hover:underline">{l.label}</Link>
                          ) : (
                            <span className="text-[13.5px] text-muted">{l.label}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {message.examples && (
                    <ul className="mt-2 space-y-1 text-[13px] text-muted">
                      {message.examples.map((ex) => (
                        <li key={ex}>
                          <button onClick={() => void understand(ex)} className="cursor-pointer text-left hover:text-primary hover:underline">“{ex}”</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Typing fallback (also handy in meetings) */}
              {(typing || !supported) && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const t = typed;
                    setTyped("");
                    void understand(t);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    placeholder="Type a command…"
                    autoFocus
                    aria-label="Type a command"
                    className="h-10 min-w-0 flex-1 rounded-lg border border-border px-3 text-[14.5px] outline-none focus:border-primary"
                  />
                  <Button size="sm" disabled={!typed.trim() || phase === "thinking"} aria-label="Send"><Send className="h-4 w-4" /></Button>
                </form>
              )}

              {phase === "idle" && !message && !heard && (
                <div className="text-[13px] text-muted">
                  <div className="mb-1 font-semibold text-subtle">Try saying</div>
                  <ul className="space-y-1">
                    {VOICE_EXAMPLES.slice(0, 4).map((ex) => (
                      <li key={ex}>
                        <button onClick={() => void understand(ex)} className="cursor-pointer text-left hover:text-primary hover:underline">“{ex}”</button>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 text-[12px] text-subtle">Shortcut: Alt+V · Nothing is changed until you say yes.</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
