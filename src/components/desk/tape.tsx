"use client";

import type { FillState } from "@/lib/desk/engine";
import { fmtPrice, fmtUsd } from "@/lib/desk/engine";

function TapeItem({ fill }: { fill: FillState }) {
  return (
    <span className="mx-4 inline-flex items-center gap-2 whitespace-nowrap text-[11px]">
      <span className="text-zinc-600">{fill.time}</span>
      <span className="text-zinc-400">{fill.agent}</span>
      <span className={fill.side === "BUY" ? "text-emerald-400" : "text-red-400"}>
        {fill.side}
      </span>
      <span className="text-zinc-300">
        {fill.coin}USDT {fill.lev}x ${(fill.sizeUsd / 1000).toFixed(1)}K @ {fmtPrice(fill.price, fill.dec)}
      </span>
      {fill.closedPnl !== null ? (
        <span className={fill.closedPnl >= 0 ? "text-emerald-400" : "text-red-400"}>
          CLOSED {fmtUsd(fill.closedPnl)}
        </span>
      ) : (
        <span className="text-amber-400">OPENED</span>
      )}
      <span className="text-zinc-700">│</span>
    </span>
  );
}

export function ExecutionTape({ fills }: { fills: FillState[] }) {
  if (fills.length === 0) return null;
  return (
    <section
      aria-label="Execution tape"
      aria-live="off"
      className="overflow-hidden border-t border-white/10 bg-black/40"
    >
      <div className="flex items-center">
        <div className="z-10 flex shrink-0 items-center gap-1.5 border-r border-white/10 bg-[#0a0e17] px-3 py-2 text-[10px] tracking-[0.2em] text-amber-400">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 pulse-dot" />
          TAPE
        </div>
        <div className="relative flex-1 overflow-hidden py-2">
          <div className="tape-track flex w-max">
            <div className="flex">
              {fills.map((f) => (
                <TapeItem key={`a-${f.id}`} fill={f} />
              ))}
            </div>
            <div className="flex" aria-hidden="true">
              {fills.map((f) => (
                <TapeItem key={`b-${f.id}`} fill={f} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
