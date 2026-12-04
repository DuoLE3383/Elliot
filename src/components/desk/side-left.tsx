"use client";

import type { AgentState, PipeAgent, UniverseRow } from "@/lib/desk/engine";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/desk/engine";

/* --------------------- CHEF pipeline · compact vertical ------------------- */

function pipeTone(a: PipeAgent): { dot: string; key: string; log: string } {
  if (a.status === "blocked")
    return { dot: "bg-red-400 pulse-dot", key: "text-red-300", log: "text-red-300/90" };
  if (a.status === "running")
    return { dot: "bg-emerald-400 pulse-dot", key: "text-emerald-300", log: "text-emerald-200/80" };
  if (a.planned) return { dot: "bg-zinc-700", key: "text-zinc-500", log: "text-zinc-600" };
  return { dot: "bg-zinc-600", key: "text-zinc-300", log: "text-zinc-500" };
}

export function PipelineMini({ agents }: { agents: PipeAgent[] }) {
  return (
    <article
      aria-label="Chef pipeline"
      className="shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_20px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          agent pipeline · chef dispatch
        </span>
        <span className="shrink-0 text-[8.5px] tracking-[0.16em] text-violet-300/80">
          EVOLVE LOG +1/STAGE
        </span>
      </div>
      <div className="divide-y divide-white/5">
        {agents.map((a) => {
          const tone = pipeTone(a);
          return (
            <div key={a.key} className="flex items-center gap-1.5 px-2 py-[3.5px]">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} />
              <span
                className={`w-[74px] shrink-0 truncate text-[9.5px] font-bold tracking-wider ${tone.key}`}
              >
                {a.key}
              </span>
              <span
                className={`min-w-0 flex-1 truncate text-[9px] leading-[13px] ${tone.log}`}
                title={a.log}
              >
                {a.planned ? "planned · not wired" : a.log}
              </span>
              <span className="shrink-0 text-[8.5px] tabular-nums text-zinc-600">
                {a.planned ? "—" : a.status === "running" ? `${(a.ms / 1000).toFixed(1)}s` : ""}
              </span>
            </div>
          );
        })}
      </div>
    </article>
  );
}

/* --------------------- agents · open positions only ----------------------- */

export function OpenAgents({ agents }: { agents: AgentState[] }) {
  const open = agents.filter((a) => a.position);
  return (
    <article
      aria-label="Agents with open positions"
      className="flex min-h-[120px] flex-1 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_20px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          agents · open positions
        </span>
        <span className="shrink-0 text-[9px] tracking-[0.16em] text-amber-400">
          {open.length}/12
        </span>
      </div>
      <div className="min-h-0 flex-1 desk-scroll overflow-y-auto divide-y divide-white/5">
        {open.length === 0 ? (
          <div className="px-2.5 py-3 text-[10px] leading-4 text-zinc-600">
            no open positions · scanning 100 pairs…
          </div>
        ) : (
          open.map((a) => {
            const pos = a.position!;
            const pos_ = pos.uPnlUsd >= 0;
            const last = a.logs[a.logs.length - 1];
            return (
              <div key={a.id} className="px-2.5 py-1.5">
                <div className="flex items-baseline gap-1.5 text-[10px] leading-[15px]">
                  <span className="shrink-0 font-bold text-zinc-200">{a.codename}</span>
                  <span
                    className={`shrink-0 font-bold ${
                      pos.dir === "LONG" ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {pos.dir}
                  </span>
                  <span className="min-w-0 truncate font-bold text-zinc-100">{pos.coin}</span>
                  <span
                    key={pos.uPnlUsd.toFixed(2)}
                    className={`ml-auto shrink-0 font-bold tabular-nums ${
                      pos_ ? "text-emerald-400 flash-up" : "text-red-400 flash-down"
                    }`}
                  >
                    {pos_ ? "▲" : "▼"} {fmtUsd(pos.uPnlUsd)}
                  </span>
                </div>
                <div className="flex items-baseline gap-1.5 text-[9px] leading-[13px] text-zinc-500">
                  <span className="shrink-0 tabular-nums">
                    {pos.lev}x · ${(pos.sizeUsd / 1000).toFixed(1)}K
                  </span>
                  <span className="min-w-0 truncate tabular-nums" title={`${fmtPrice(pos.entry, pos.dec)} → ${fmtPrice(pos.mark, pos.dec)}`}>
                    E {fmtPrice(pos.entry, pos.dec)} → M{" "}
                    <span className={pos_ ? "text-emerald-300" : "text-red-300"}>
                      {fmtPrice(pos.mark, pos.dec)}
                    </span>
                  </span>
                  <span className="ml-auto shrink-0 tabular-nums">{fmtPct(pos.uPnlPct)} roe</span>
                </div>
                {last ? (
                  <div className="truncate text-[9px] leading-[12px] text-zinc-600" title={last.text}>
                    {last.text}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </article>
  );
}

/* --------------------------- universe · top scan -------------------------- */

export function MiniUniverse({ rows }: { rows: UniverseRow[] }) {
  const top = rows.slice(0, 6);
  return (
    <article
      aria-label="Universe top scan"
      className="shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_20px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          universe · top scan
        </span>
        <span className="shrink-0 text-[8.5px] tracking-[0.16em] text-zinc-500">100 PAIRS</span>
      </div>
      <div className="divide-y divide-white/5">
        {top.map((r) => (
          <div key={r.sym} className="flex items-baseline gap-1.5 px-2.5 py-[3px] text-[9.5px]">
            <span className="w-4 shrink-0 text-zinc-600 tabular-nums">{r.rank}</span>
            <span
              className={`w-14 shrink-0 font-bold ${r.staple ? "text-sky-300" : "text-zinc-300"}`}
            >
              {r.sym}
            </span>
            <span className="min-w-0 flex-1 truncate text-right tabular-nums text-zinc-400">
              {fmtPrice(r.price, r.dec)}
            </span>
            <span
              className={`w-14 shrink-0 text-right tabular-nums ${
                r.chg24h >= 0 ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {fmtPct(r.chg24h)}
            </span>
          </div>
        ))}
      </div>
    </article>
  );
}
