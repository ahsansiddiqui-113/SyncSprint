import { cn } from "@/lib/utils";

/** Renders plain-text release notes: "## Heading", "- bullet" and paragraphs. Safe (no HTML). */
export function ReleaseNotes({ notes, className }: { notes: string; className?: string }) {
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (!bullets.length) return;
    const items = bullets;
    bullets = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="space-y-1.5">
        {items.map((b, i) => (
          <li key={i} className="flex gap-2.5 leading-relaxed">
            <span className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70" aria-hidden />
            <span><Ref text={b} /></span>
          </li>
        ))}
      </ul>
    );
  };
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^\s*[-*]\s+/.test(line)) bullets.push(line.replace(/^\s*[-*]\s+/, ""));
    else {
      flush();
      if (!line.trim()) continue;
      const h = line.match(/^#{1,4}\s+(.*)$/);
      blocks.push(
        h ? (
          <h3 key={`h-${blocks.length}`} className="pt-2 text-[13px] font-bold uppercase tracking-wider text-muted first:pt-0">{h[1]}</h3>
        ) : (
          <p key={`p-${blocks.length}`} className="leading-relaxed">{line}</p>
        )
      );
    }
  }
  flush();
  return <div className={cn("space-y-3 text-[15.5px] text-foreground", className)}>{blocks}</div>;
}

/** Leading "KEY-12" refs are shown as a subtle monospace tag. */
function Ref({ text }: { text: string }) {
  const m = text.match(/^([A-Z][A-Z0-9]{0,9}-\d+)\s+(.*)$/);
  if (!m) return <>{text}</>;
  return (
    <>
      <span className="mr-1.5 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-muted">{m[1]}</span>
      {m[2]}
    </>
  );
}

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  const pct = Math.round(value * 100);
  return (
    <div className={cn("h-2 overflow-hidden rounded-full bg-surface-2", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className={cn("h-full rounded-full transition-all duration-500", value >= 1 ? "bg-emerald-500" : "bg-primary")} style={{ width: `${Math.max(value > 0 ? 2 : 0, pct)}%` }} />
    </div>
  );
}
