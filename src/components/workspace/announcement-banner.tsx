"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Info, Sparkles, TriangleAlert, X } from "lucide-react";
import { dismissAnnouncementAction, liveAnnouncementsAction } from "@/actions/platform-growth.actions";
import { cn } from "@/lib/utils";

type Live = { id: string; title: string; body: string; level: string; linkUrl: string | null };

const STYLE: Record<string, { bar: string; icon: typeof Info }> = {
  info: { bar: "bg-sky-50 text-sky-900 border-sky-200", icon: Info },
  new: { bar: "bg-primary-soft text-[#3b2fa0] border-primary/25", icon: Sparkles },
  warning: { bar: "bg-amber-50 text-amber-900 border-amber-200", icon: TriangleAlert },
};

/**
 * Slim, dismissible banner with the newest live announcement from the SyncSprint team.
 * Pass the current workspace id so admin-only announcements follow your role there;
 * without it, being an admin of any workspace counts. The server decides, never the client.
 */
export function AnnouncementBanner({ organizationId }: { organizationId?: string | null } = {}) {
  const [items, setItems] = useState<Live[]>([]);

  useEffect(() => {
    let alive = true;
    void liveAnnouncementsAction(organizationId ?? null).then((r) => {
      if (alive && r.ok) setItems(r.announcements as Live[]);
    });
    return () => {
      alive = false;
    };
  }, [organizationId]);

  const a = items[0];
  if (!a) return null;
  const s = STYLE[a.level] ?? STYLE.info!;
  const external = /^https?:\/\//i.test(a.linkUrl ?? "");

  function dismiss() {
    setItems((x) => x.slice(1));
    void dismissAnnouncementAction(a!.id);
  }

  return (
    <div role="status" className={cn("flex items-center gap-2.5 border-b px-4 py-1.5 text-[13.5px]", s.bar)}>
      <s.icon className="h-4 w-4 shrink-0" />
      <span className="font-semibold">{a.title}</span>
      <span className="min-w-0 truncate opacity-90">{a.body}</span>
      {a.linkUrl && (
        <a
          href={a.linkUrl}
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className="inline-flex shrink-0 items-center gap-0.5 font-semibold underline-offset-2 hover:underline"
        >
          Learn more <ArrowRight className="h-3.5 w-3.5" />
        </a>
      )}
      <button onClick={dismiss} aria-label="Dismiss announcement" className="ml-auto shrink-0 cursor-pointer rounded p-1 opacity-70 hover:bg-black/5 hover:opacity-100">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
