"use client";

import { Fragment } from "react";
import type { PipeAgent } from "@/lib/desk/engine";

/**
 * The 8-agent flow — mirrors Elliot's CHEF pipeline diagram:
 * CHEF dispatches down the chain SCANNER → HOLDER WATCH → ANALYST →
 * AUDITOR → SIZER → GUARD → EXECUTE, with SCRIBE running parallel
 * (digest → telegram after every full cycle).
 */

const CHAIN = [
  "CHEF",
  "SCANNER",
  "HOLDER WATCH",
  "ANALYST",
  "AUDITOR",
  "SIZER",
  "GUARD",
  "EXECUTE",
  "SCRIBE",
] as const;

interface Tone {
  box: string;
  dot: string;
  name: string;
  badge: string;
  log: string;
}

function tone(a: PipeAgent): Tone {
  if (a.planned)
    return {
      box: "border-amber-400/25 border-dashed bg-amber-400/[0.03]",
      dot: "bg-amber-400/70",
      name: "text-amber-200/70",
      badge: "text-amber-400/70",
      log: "text-zinc-600",
    };
  if (a.key === "CHEF")
    return {
      box: "border-violet-400/45 bg-violet-400/[0.08] shadow-[0_0_16px_rgba(167,139,250,0.12)]",
      dot: "bg-violet-400 pulse-dot",
      name: "text-violet-200",
      badge: "text-violet-300/90",
      log: "text-violet-100/70",
    };
  if (a.status === "blocked")
    return {
      box: "border-red-400/55 bg-red-400/[0.08] shadow-[0_0_14px_rgba(248,113,113,0.14)]",
      dot: "bg-red-400 pulse-dot",
      name: "text-red-200",
      badge: "text-red-300",
      log: "text-red-200/90",
    };
  if (a.status === "running")
    return {
      box: "border-emerald-400/55 bg-emerald-400/[0.08] shadow-[0_0_14px_rgba(52,211,153,0.14)]",
      dot: "bg-emerald-400 pulse-dot",
      name: "text-emerald-200",
      badge: "text-emerald-300",
      log: "text-emerald-100/85",
    };
  return {
    box: "border-white/10 bg-white/[0.02]",
    dot: "bg-zinc-600",
    name: "text-zinc-300",
    badge: "text-zinc-600",
    log: "text-zinc-500",
  };
}

function badgeText(a: PipeAgent): string {
  if (a.planned) return "PLAN";
  if (a.key === "CHEF") return "ORCH";
  if (a.status === "blocked") return "BLOCK";
  if (a.status === "running") return "RUN";
  return "IDLE";
}

function Node({ a }: { a: PipeAgent }) {
  const t = tone(a);
  const chef = a.key === "CHEF";
  return (
    <div
      className={`shrink-0 rounded-md border px-2.5 py-1 transition-colors duration-300 ${t.box}`}
    >
      <div className="flex items-baseline gap-1.5 leading-[15px]">
        <span className={`h-1.5 w-1.5 shrink-0 translate-y-[-1px] rounded-full ${t.dot}`} />
        <span
          className={`shrink-0 text-[10.5px] font-bold tracking-[0.08em] ${chef ? "text-violet-200" : t.name}`}
        >
          {a.key}
        </span>
        <span className={`shrink-0 text-[8px] font-bold tracking-[0.16em] ${t.badge}`}
        >
          {badgeText(a)}
        </span>
        {a.status === "running" && !a.planned ? (
          <span className="ml-auto shrink-0 text-[8.5px] tabular-nums text-zinc-500">
            {(a.ms / 1000).toFixed(1)}s
          </span>
        ) : null}
      </div>
      <div
        className={`truncate pl-3 text-[9px] leading-[13px] ${t.log}`}
        title={a.log}
      >
        {a.log}
      </div>
    </div>
  );
}

/** vertical connector — arrow head + traveling pulse when the next stage is live */
function Link({ active, parallel }: { active: boolean; parallel?: boolean }) {
  return (
    <div className="relative w-full min-h-[10px] flex-1">
      <div
        className={`absolute left-[13px] top-[-2px] h-[calc(100%+4px)] w-px ${
          active
            ? "bg-emerald-400/45"
            : "bg-gradient-to-b from-white/15 to-white/[0.06]"
        }`}
      />
      <div
        className={`absolute left-[9.5px] bottom-[1px] h-[5px] w-[5px] rotate-45 border-b border-r ${
          active ? "border-emerald-400/70" : "border-white/25"
        }`}
      />
      {parallel ? (
        <span className="absolute left-[20px] top-1/2 -translate-y-1/2 text-[8px] tracking-[0.14em] text-zinc-600">
          ∥ parallel
        </span>
      ) : null}
      {active ? (
        <span className="flow-travel absolute left-[10.5px] top-0 h-1 w-1 rounded-full bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,0.95)]" />
      ) : null}
    </div>
  );
}

export function FlowPipeline({ agents }: { agents: PipeAgent[] }) {
  const byKey = new Map(agents.map((a) => [a.key as string, a]));
  const chain = CHAIN.filter((k) => byKey.has(k));

  return (
    <article
      aria-label="Chef agent flow"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_22px_rgba(0,0,0,0.6)]"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          agent flow
        </span>
        <span className="shrink-0 text-[8.5px] tracking-[0.16em] text-violet-300/80">
          EVOLVE LOG
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-2 py-1.5">
        {chain.map((k, i) => {
          const a = byKey.get(k)!;
          const next = i + 1 < chain.length ? byKey.get(chain[i + 1]) : undefined;
          return (
            <Fragment key={k}>
              {i > 0 ? (
                <Link
                  active={next?.status === "running" && !next?.planned}
                  parallel={k === "SCRIBE"}
                />
              ) : null}
              <Node a={a} />
            </Fragment>
          );
        })}
      </div>
    </article>
  );
}
