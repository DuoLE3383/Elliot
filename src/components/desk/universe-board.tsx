"use client";

import type { UniverseRow } from "@/lib/desk/engine";
import { fmtPct, fmtPrice } from "@/lib/desk/engine";

function trendTag(t: number): { arrow: string; label: string; cls: string } {
  if (t >= 0.15) return { arrow: "▲", label: "markup", cls: "text-emerald-400" };
  if (t <= -0.15) return { arrow: "▼", label: "markdown", cls: "text-red-400" };
  return { arrow: "◆", label: "range", cls: "text-zinc-500" };
}

function PairTile({ row }: { row: UniverseRow }) {
  const tt = trendTag(row.trend);
  return (
    <div className="rounded-sm border border-white/5 bg-white/[0.02] px-2 py-1.5 transition-colors hover:border-white/15">
      <div className="flex items-center gap-1.5 text-[10px] leading-4">
        <span className={row.staple ? "font-bold text-amber-400/90" : "text-zinc-600"}>
          #{row.rank}
        </span>
        <span className="min-w-0 truncate font-bold tracking-wider text-zinc-200">
          {row.sym}USDT
        </span>
        <span className={`ml-auto shrink-0 text-[9px] ${tt.cls}`}>
          {tt.arrow} {Math.abs(row.trend).toFixed(2)}
        </span>
      </div>
      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-[11px] leading-4">
        <span className="font-bold text-zinc-300">{fmtPrice(row.price, row.dec)}</span>
        <span className={row.chg24h >= 0 ? "text-emerald-400" : "text-red-400"}>
          {fmtPct(row.chg24h)}
        </span>
      </div>
      <div className="mt-0.5 flex items-center justify-between text-[9px] leading-3 text-zinc-600">
        <span>ATR {row.atrPct.toFixed(1)}% · {tt.label}</span>
        {row.staple ? (
          <span className="shrink-0 rounded-sm border border-amber-400/30 bg-amber-400/10 px-1 text-[8.5px] tracking-widest text-amber-400">
            STAPLE
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function UniverseBoard({ rows }: { rows: UniverseRow[] }) {
  return (
    <section aria-label="Universe board" className="mx-auto w-full max-w-[1600px] px-4 pb-4">
      <article className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]">
        {/* window title bar */}
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
          <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
          <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
            universe · scan 100 pairs · rank atr+trend · ~/elliot/desk
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[9px] tracking-[0.18em] text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400 pulse-dot" />
            240×1H LOOKBACK · TOP 60 PUBLISHED · RESCAN 8H · MIN VOL $30M
          </span>
        </div>

        <div className="max-h-[292px] desk-scroll overflow-y-auto p-2">
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {rows.map((row) => (
              <PairTile key={row.sym} row={row} />
            ))}
          </div>
        </div>
      </article>
    </section>
  );
}
