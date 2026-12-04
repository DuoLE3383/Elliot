"use client";

import type { PipeAgent } from "@/lib/desk/engine";

function PipeChip({ a }: { a: PipeAgent }) {
  const running = a.status === "running";
  const blocked = a.status === "blocked";
  const rightLabel = a.planned ? null : blocked ? "BLOCKED" : running ? `${(a.ms / 1000).toFixed(1)}s` : "idle";
  return (
    <div
      className={`min-w-0 rounded-sm border px-2 py-1.5 transition-colors duration-300 ${
        blocked
          ? "border-red-400/40 bg-red-400/[0.06]"
          : running
            ? "border-emerald-400/40 bg-emerald-400/[0.06]"
            : a.planned
              ? "border-dashed border-white/15 bg-white/[0.015]"
              : "border-white/10 bg-white/[0.02]"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            blocked
              ? "bg-red-400 pulse-dot"
              : running
                ? "bg-emerald-400 pulse-dot"
                : "bg-zinc-600"
          }`}
        />
        <span
          className={`min-w-0 truncate font-bold tracking-wider ${
            blocked
              ? "text-red-300"
              : running
                ? "text-emerald-300"
                : a.planned
                  ? "text-zinc-500"
                  : "text-zinc-300"
          } ${a.key.length > 9 ? "text-[9.5px]" : "text-[11px]"}`}
        >
          {a.key}
        </span>
        {rightLabel ? (
          <span className="ml-auto shrink-0 text-[8.5px] tracking-widest text-zinc-600">
            {rightLabel}
          </span>
        ) : null}
      </div>
      <div className="mt-0.5 truncate text-[9px] text-zinc-600">
        {a.planned ? `planned · ${a.role}` : a.role}
      </div>
      <div
        className={`mt-0.5 truncate text-[10px] leading-[14px] ${
          blocked ? "text-red-300/90" : running ? "text-emerald-200/90" : "text-zinc-500"
        }`}
        title={a.log}
      >
        {a.log}
      </div>
    </div>
  );
}

export function PipelineStrip({ agents }: { agents: PipeAgent[] }) {
  const running = agents.filter((a) => a.status === "running").length;
  const blocked = agents.filter((a) => a.status === "blocked").length;
  return (
    <section aria-label="Agent pipeline" className="mx-auto w-full max-w-[1600px] px-4 pt-3">
      <article className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]">
        {/* window title bar */}
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
          <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
          <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
            agent pipeline · chef orchestrates scanner → analyst → auditor → sizer → guard → execute
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[9px] tracking-[0.18em] text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
            {running} RUNNING{blocked > 0 ? ` · ${blocked} BLOCKED` : ""} · EVOLVE LOG +1/STAGE
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5 p-2 sm:grid-cols-3 xl:grid-cols-9">
          {agents.map((a) => (
            <PipeChip key={a.key} a={a} />
          ))}
        </div>
      </article>
    </section>
  );
}
