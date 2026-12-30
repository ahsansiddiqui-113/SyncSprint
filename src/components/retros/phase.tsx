import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export const PHASE_LABEL: Record<string, string> = { collecting: "Collecting", voting: "Voting", done: "Done" };
const PHASE_STYLE: Record<string, string> = {
  collecting: "border-sky-200 bg-sky-50 text-sky-700",
  voting: "border-amber-200 bg-amber-50 text-amber-700",
  done: "border-emerald-200 bg-emerald-50 text-emerald-700",
};

export function PhaseChip({ phase }: { phase: string }) {
  return <span className={cn("shrink-0 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold", PHASE_STYLE[phase])}>{PHASE_LABEL[phase] ?? phase}</span>;
}

/** collecting → voting → done, with the current step highlighted. */
export function PhaseStepper({ phase }: { phase: string }) {
  const steps = ["collecting", "voting", "done"];
  const at = steps.indexOf(phase);
  return (
    <ol className="flex items-center gap-2" aria-label="Retro phase">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-full border-2 text-[13px] font-bold",
              i < at && "border-primary bg-primary text-white",
              i === at && "border-primary bg-primary-soft text-primary",
              i > at && "border-border-strong text-subtle"
            )}
            aria-current={i === at ? "step" : undefined}
          >
            {i < at ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className={cn("text-[14.5px] font-medium", i === at ? "text-foreground" : "text-subtle")}>{PHASE_LABEL[s]}</span>
          {i < steps.length - 1 && <span className={cn("mx-1 h-0.5 w-8 rounded", i < at ? "bg-primary" : "bg-border")} />}
        </li>
      ))}
    </ol>
  );
}
