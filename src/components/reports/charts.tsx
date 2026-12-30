"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/** Small dependency-free SVG charts shared by the Reports center and the owner growth dashboard. */

export type BarDatum = { label: string; value: number; secondary?: number };

const PRIMARY = "#7b68ee";
const SECONDARY = "#c4bbf7";

// Axis top = 4 round steps, so the quarter gridlines land on clean numbers (no "1.3 tasks").
const nice = (max: number) => {
  if (max <= 0) return 4;
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 && p >= 10 ? 2.5 : n <= 5 ? 5 : 10) * p;
  return step * 4;
};
const fmt = (n: number) => (Math.abs(n) >= 1000 ? `${Math.round(n / 100) / 10}k` : Number.isInteger(n) ? String(n) : n.toFixed(1));

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-4 text-[13px] text-muted">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

export function BarChart({
  data, valueLabel, secondaryLabel, height = 220, format = fmt, className,
}: { data: BarDatum[]; valueLabel: string; secondaryLabel?: string; height?: number; format?: (n: number) => string; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = data.slice(0, 40);
  const hasSecondary = !!secondaryLabel && shown.some((d) => d.secondary !== undefined);
  if (!shown.length) return <div className={cn("flex items-center justify-center rounded-lg bg-surface-2 text-[14px] text-subtle", className)} style={{ height }}>No data for this range</div>;
  const max = nice(Math.max(...shown.map((d) => Math.max(d.value, hasSecondary ? (d.secondary ?? 0) : 0))));
  const W = 640, H = height, padL = 36, padB = 34, padT = 10;
  const plotW = W - padL - 8, plotH = H - padB - padT;
  const slot = plotW / shown.length;
  const barW = Math.max(3, Math.min(42, slot * (hasSecondary ? 0.36 : 0.62)));
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const every = Math.ceil(shown.length / 12);
  return (
    <div className={cn("space-y-2", className)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={valueLabel}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke="#e8e8ef" strokeDasharray={t === 0 ? undefined : "3 3"} />
            <text x={padL - 6} y={y(t) + 4} fontSize="11" textAnchor="end" fill="#8a8f9c">{format(t)}</text>
          </g>
        ))}
        {shown.map((d, i) => {
          const cx = padL + slot * i + slot / 2;
          const x1 = hasSecondary ? cx - barW - 1 : cx - barW / 2;
          return (
            <g key={`${d.label}-${i}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + slot * i} y={padT} width={slot} height={plotH} fill={hover === i ? "#f4f2fe" : "transparent"} />
              <rect x={x1} y={y(d.value)} width={barW} height={Math.max(0, padT + plotH - y(d.value))} rx="3" fill={PRIMARY} />
              {hasSecondary && <rect x={cx + 1} y={y(d.secondary ?? 0)} width={barW} height={Math.max(0, padT + plotH - y(d.secondary ?? 0))} rx="3" fill={SECONDARY} />}
              {i % every === 0 && (
                <text x={cx} y={H - padB + 16} fontSize="11" textAnchor="middle" fill="#6b7080">
                  {d.label.length > 12 ? `${d.label.slice(0, 11)}…` : d.label}
                </text>
              )}
              {hover === i && (
                <text x={cx} y={Math.max(padT + 10, y(Math.max(d.value, d.secondary ?? 0)) - 6)} fontSize="11.5" fontWeight="600" textAnchor="middle" fill="#2d2f3a">
                  {format(d.value)}{hasSecondary ? ` / ${format(d.secondary ?? 0)}` : ""}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <Legend items={[{ label: valueLabel, color: PRIMARY }, ...(hasSecondary ? [{ label: secondaryLabel!, color: SECONDARY }] : [])]} />
    </div>
  );
}

export function LineChart({
  data, label, height = 220, format = fmt, className,
}: { data: { label: string; value: number }[]; label: string; height?: number; format?: (n: number) => string; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className={cn("flex items-center justify-center rounded-lg bg-surface-2 text-[14px] text-subtle", className)} style={{ height }}>No data yet</div>;
  const W = 640, H = height, padL = 48, padB = 30, padT = 14;
  const plotW = W - padL - 12, plotH = H - padB - padT;
  const max = nice(Math.max(...data.map((d) => d.value)));
  const x = (i: number) => padL + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const path = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" ");
  const area = `${path} L${x(data.length - 1).toFixed(1)},${padT + plotH} L${x(0).toFixed(1)},${padT + plotH} Z`;
  const every = Math.ceil(data.length / 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn("w-full", className)} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
      {[0, 0.5, 1].map((t) => (
        <g key={t}>
          <line x1={padL} x2={W - 12} y1={y(t * max)} y2={y(t * max)} stroke="#e8e8ef" strokeDasharray={t ? "3 3" : undefined} />
          <text x={padL - 6} y={y(t * max) + 4} fontSize="11" textAnchor="end" fill="#8a8f9c">{format(t * max)}</text>
        </g>
      ))}
      <path d={area} fill={PRIMARY} opacity="0.1" />
      <path d={path} fill="none" stroke={PRIMARY} strokeWidth="2.5" strokeLinejoin="round" />
      {data.map((d, i) => (
        <g key={`${d.label}-${i}`} onMouseEnter={() => setHover(i)}>
          <rect x={x(i) - plotW / data.length / 2} y={padT} width={Math.max(4, plotW / data.length)} height={plotH} fill="transparent" />
          {(hover === i || data.length === 1) && <circle cx={x(i)} cy={y(d.value)} r="4" fill={PRIMARY} />}
          {i % every === 0 && <text x={x(i)} y={H - 10} fontSize="11" textAnchor="middle" fill="#6b7080">{d.label}</text>}
        </g>
      ))}
      {hover !== null && (
        <text x={Math.min(W - 60, Math.max(padL + 40, x(hover)))} y={padT + 2} fontSize="12" fontWeight="600" textAnchor="middle" fill="#2d2f3a">
          {data[hover]!.label}: {format(data[hover]!.value)}
        </text>
      )}
    </svg>
  );
}
