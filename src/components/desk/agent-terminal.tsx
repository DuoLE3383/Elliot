"use client";

import type { AgentState, AgentStatus, LogLine } from "@/lib/desk/engine";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/desk/engine";

const STATUS_COLOR: Record<AgentStatus, { text: string; dot: string }> = {
  SCANNING: { text: "text-amber-400", dot: "bg-amber-400" },
  ANALYZING: { text: "text-violet-400", dot: "bg-violet-400" },
  OPENING: { text: "text-emerald-400", dot: "bg-emerald-400" },
  MANAGING: { text: "text-emerald-300", dot: "bg-emerald-300" },
  CLOSING: { text: "text-orange-400", dot: "bg-orange-400" },
  COOLDOWN: { text: "text-zinc-400", dot: "bg-zinc-400" },
};

function lineColor(line: LogLine): string {
  if (line.kind === "think") return "text-violet-300/80";
  if (line.kind === "warn") return "text-orange-300/90";
  if (line.kind === "order") {
    return line.text.includes(" LONG ")
      ? "text-emerald-400 font-bold"
      : line.text.includes(" SHORT ")
        ? "text-red-400 font-bold"
        : "text-zinc-100 font-bold";
  }
  if (line.kind === "close") {
    return line.text.includes("+$") || line.text.includes("+")
      ? "text-emerald-400"
      : "text-red-400";
  }
  return "text-zinc-500";
}

function LogRow({ line }: { line: LogLine }) {
  return (
    <div className={`flex gap-1.5 whitespace-nowrap text-[10.5px] leading-[15px] ${lineColor(line)}`}>
      <span className="shrink-0 text-zinc-600">[{line.t}]</span>
      <span className="truncate">{line.text}</span>
    </div>
  );
}

function MiniSpark({ points, positive }: { points: number[]; positive: boolean }) {
  const pts = points.length >= 2 ? points : [0, 0];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const w = 64;
  const h = 16;
  const step = w / (pts.length - 1);
  const path = pts
    .map((p, i) => `${(i * step).toFixed(1)},${(h - 1.5 - ((p - min) / span) * (h - 3)).toFixed(1)}`)
    .join(" ");
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className={positive ? "text-emerald-400/80" : "text-red-400/80"}
      aria-hidden="true"
    >
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

export function AgentTerminal({ agent }: { agent: AgentState }) {
  const sc = STATUS_COLOR[agent.status];
  const pos = agent.position;
  const winRate = agent.trades > 0 ? (agent.wins / agent.trades) * 100 : 0;
  const pnlPositive = agent.pnlUsd >= 0;
  const tail = agent.logs.slice(-9);

  return (
    <article
      className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)] transition-colors hover:border-white/20"
      aria-label={`Terminal agent ${agent.id} ${agent.codename}`}
    >
      {/* window title bar */}
      <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
        <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
        <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
        <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          {agent.codename.toLowerCase()} · {agent.tag}
        </span>
        <span className={`ml-auto flex shrink-0 items-center gap-1.5 text-[9px] tracking-[0.18em] ${sc.text}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${sc.dot} pulse-dot`} />
          {agent.status}
        </span>
      </div>

      {/* terminal body */}
      <div className="flex h-44 flex-col px-2.5 py-2">
        {/* position readout — 2 fixed lines, video-style data header */}
        {pos ? (
          <div className="shrink-0 space-y-0.5 border-b border-dashed border-white/10 pb-1.5">
            <div className="flex items-center justify-between text-[11px] leading-4">
              <span className="text-zinc-300">
                POS{" "}
                <span className={pos.dir === "LONG" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>
                  {pos.dir}
                </span>{" "}
                <span className="font-bold text-zinc-100">{pos.coin}USDT</span>{" "}
                <span className="text-zinc-400">· {pos.lev}x · ${(pos.sizeUsd / 1000).toFixed(1)}K</span>
              </span>
              <span
                key={pos.uPnlUsd.toFixed(2)}
                className={`font-bold ${pos.uPnlUsd >= 0 ? "text-emerald-400 flash-up" : "text-red-400 flash-down"}`}
              >
                {pos.uPnlUsd >= 0 ? "▲" : "▼"} {fmtUsd(pos.uPnlUsd)} ({fmtPct(pos.uPnlPct)})
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px] leading-4 text-zinc-500">
              <span>
                ENTRY <span className="text-zinc-300">{fmtPrice(pos.entry, pos.dec)}</span>
                <span className="mx-1">→</span>
                MARK{" "}
                <span key={pos.mark} className={`flash-up ${pos.uPnlPct >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                  {fmtPrice(pos.mark, pos.dec)}
                </span>
              </span>
              <span className="text-zinc-600">${Math.round(pos.notionalUsd).toLocaleString("en-US")}</span>
            </div>
          </div>
        ) : (
          <div className="shrink-0 border-b border-dashed border-white/10 pb-1.5 text-[10px] leading-4 text-zinc-600">
            POS — · flat, {agent.status === "OPENING" || agent.status === "CLOSING" ? "routing order…" : "awaiting setup"}
          </div>
        )}

        {/* log stream — newest at bottom, old lines clipped like a live terminal */}
        <div className="mt-1.5 min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full flex-col justify-end">
            {tail.map((line, i) => (
              <LogRow key={`${line.t}-${i}-${line.text.slice(0, 24)}`} line={line} />
            ))}
            <div className="flex gap-1.5 text-[10.5px] leading-[15px] text-emerald-400">
              <span className="text-zinc-600">[{agent.activity}]</span>
              <span className="cursor-blink">▌</span>
            </div>
          </div>
        </div>

        {/* footer stats */}
        <div className="mt-1.5 flex shrink-0 items-end justify-between border-t border-white/10 pt-1.5">
          <div className="text-[10px] leading-4">
            <span className={pnlPositive ? "font-bold text-emerald-400" : "font-bold text-red-400"}>
              {fmtUsd(agent.pnlUsd)}
            </span>{" "}
            <span className="text-zinc-600">session · {agent.trades} trades · {winRate.toFixed(0)}% win</span>
          </div>
          <MiniSpark points={agent.spark} positive={pnlPositive} />
        </div>
      </div>
    </article>
  );
}
