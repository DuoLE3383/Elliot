"use client";

import type { AgentState, AgentStatus } from "@/lib/desk/engine";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/desk/engine";

function agentBadge2(name: string) {
  const base = "inline-block px-1.5 py-0.5 rounded border font-bold tracking-wider text-xs leading-none ";
  if (name === "ATHENA") return base + "bg-violet-500/25 text-violet-200 border-violet-400/60";
  if (name === "OLYMPUS") return base + "bg-sky-500/25 text-sky-200 border-sky-400/60";
  if (name === "WYCKOFF") return base + "bg-amber-500/25 text-amber-200 border-amber-400/60";
  if (name === "REGINE") return base + "bg-pink-500/25 text-pink-200 border-pink-400/60";
  if (name === "FUNNEL") return base + "bg-teal-500/25 text-teal-200 border-teal-400/60";
  if (name === "EXITLOOM") return base + "bg-rose-500/25 text-rose-200 border-rose-400/60";
  return base + "bg-zinc-700/70 text-zinc-100 border-zinc-500/50";
}




const STATUS_STYLE: Record<
  AgentStatus,
  { badge: string; edge: string; dot: string }
> = {
  SCANNING: {
    badge: "text-amber-400 border-amber-400/30 bg-amber-400/10",
    edge: "border-l-amber-400/60",
    dot: "bg-amber-400",
  },
  ANALYZING: {
    badge: "text-violet-400 border-violet-400/30 bg-violet-400/10",
    edge: "border-l-violet-400/60",
    dot: "bg-violet-400",
  },
  OPENING: {
    badge: "text-emerald-400 border-emerald-400/30 bg-emerald-400/10",
    edge: "border-l-emerald-400/70",
    dot: "bg-emerald-400",
  },
  MANAGING: {
    badge: "text-emerald-300 border-emerald-300/30 bg-emerald-300/10",
    edge: "border-l-emerald-300/70",
    dot: "bg-emerald-300",
  },
  CLOSING: {
    badge: "text-orange-400 border-orange-400/30 bg-orange-400/10",
    edge: "border-l-orange-400/60",
    dot: "bg-orange-400",
  },
  COOLDOWN: {
    badge: "text-zinc-400 border-zinc-400/25 bg-zinc-400/10",
    edge: "border-l-zinc-400/40",
    dot: "bg-zinc-400",
  },
};

function Spark({
  points,
  positive,
  w = 72,
  h = 22,
}: {
  points: number[];
  positive: boolean;
  w?: number;
  h?: number;
}) {
  const pts = points.length >= 2 ? points : [0, 0];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const step = w / (pts.length - 1);
  const path = pts
    .map((p, i) => {
      const x = (i * step).toFixed(1);
      const y = (h - 2 - ((p - min) / span) * (h - 4)).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
  const last = path.split(" ").pop();
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className={positive ? "text-emerald-400" : "text-red-400"}
      aria-hidden="true"
    >
      <polyline
        points={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        opacity="0.9"
      />
      {last ? (
        <circle cx={last.split(",")[0]} cy={last.split(",")[1]} r="1.6" fill="currentColor" />
      ) : null}
    </svg>
  );
}

export function AgentCard({ agent }: { agent: AgentState }) {
  const style = STATUS_STYLE[agent.status];
  const pos = agent.position;
  const winRate = agent.trades > 0 ? (agent.wins / agent.trades) * 100 : 0;
  const pnlPositive = agent.pnlUsd >= 0;

  return (
    <article
      className={`rounded-md border border-white/10 border-l-2 ${style.edge} bg-white/[0.02] px-3 py-2.5 transition-colors hover:bg-white/[0.04]`}
      aria-label={`Agent ${agent.id} ${agent.codename}`}
    >
      {/* header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[10px] text-zinc-500">
            AGENT-{String(agent.id).padStart(2, "0")}
          </span>
          <span className="truncate text-xs font-bold tracking-wider text-zinc-100">
            <span className={agentBadge2(agent.codename)}>{agent.codename}</span>
          </span>
        </div>
        <span
          className={`flex shrink-0 items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-[9px] tracking-widest ${style.badge}`}
        >
          <span className={`h-1 w-1 rounded-full ${style.dot} pulse-dot`} />
          {agent.status}
        </span>
      </div>

      {/* position block */}
      {pos ? (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span
                className={`rounded-sm px-1 py-0.5 text-[9px] font-bold tracking-wider ${
                  pos.dir === "LONG"
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-red-500/15 text-red-400"
                }`}
              >
                {pos.dir}
              </span>
              <span className="text-xs font-bold text-zinc-100">${pos.coin}</span>
              <span className="text-[10px] text-zinc-500">{(pos.mark ? pos.sizeUsd / pos.mark : 0).toFixed(2)} SOL</span>
            </div>
            <span
              key={pos.uPnlUsd.toFixed(2)}
              className={`text-xs font-bold ${
                pos.uPnlUsd >= 0 ? "text-emerald-400 flash-up" : "text-red-400 flash-down"
              }`}
            >
              {pos.uPnlUsd >= 0 ? "▲" : "▼"} {fmtUsd(pos.uPnlUsd)} · {fmtPct(pos.uPnlPct)}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-3 text-[10px] leading-4">
            <div className="flex justify-between">
              <span className="text-zinc-500">ENTRY</span>
              <span className="text-zinc-300">{fmtPrice(pos.entry, pos.dec)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">MARK</span>
              <span
                key={pos.mark}
                className={`${
                  pos.uPnlPct >= 0 ? "text-emerald-300" : "text-red-300"
                } flash-up`}
              >
                {fmtPrice(pos.mark, pos.dec)}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex items-center justify-between">
          <span className="text-[10px] text-zinc-600">no open position</span>
          <span className="text-[10px] text-zinc-600">{agent.status === "CLOSING" || agent.status === "OPENING" ? "…" : "·"}</span>
        </div>
      )}

      {/* session stats */}
      <div className="mt-2 flex items-end justify-between gap-2 border-t border-white/5 pt-1.5">
        <div className="text-[10px] leading-4">
          <div className={pnlPositive ? "text-emerald-400" : "text-red-400"}>
            {fmtUsd(agent.pnlUsd)} <span className="text-zinc-600">session</span>
          </div>
          <div className="text-zinc-500">
            {agent.trades} trades · {winRate.toFixed(0)}% win
          </div>
        </div>
        <Spark points={agent.spark} positive={pnlPositive} />
      </div>

      {/* activity line */}
      <div className="mt-1.5 truncate text-[10px] italic text-zinc-500">
        {agent.activity}
        <span className="ml-0.5 not-italic text-emerald-400 cursor-blink">▌</span>
      </div>
    </article>
  );
}