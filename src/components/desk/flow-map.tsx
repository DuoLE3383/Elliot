"use client";

import { useEffect, useRef, useState } from "react";
import type { SankeyData, SankeyLink, SankeyNode } from "@/lib/desk/engine";

const TONE_HEX: Record<string, string> = {
  sky: "#38bdf8",
  violet: "#a78bfa",
  emerald: "#34d399",
  teal: "#2dd4bf",
  red: "#f87171",
  amber: "#fbbf24",
  zinc: "#9ca3af",
};

const STATE_HEX: Record<SankeyLink["state"], string> = {
  win: "#34d399",
  loss: "#f87171",
  open: "#fbbf24",
};

interface LaidNode extends SankeyNode {
  x: number;
  y: number;
  h: number;
}

interface LaidLink extends SankeyLink {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
}

const GAP_Y = 7;
const TOP_PAD = 8;
const MIN_H = 18;
const MAX_H = 58;

function ensure<K, V>(m: Map<K, V[]>, k: K): V[] {
  let arr = m.get(k);
  if (!arr) {
    arr = [];
    m.set(k, arr);
  }
  return arr;
}

/** 3-column sankey layout: sources → books → outcomes */
function layout(data: SankeyData, W: number, H: number) {
  const nw = Math.max(86, Math.min(128, (W - 92) / 3));
  const spread = W >= 3 * nw + 2 * 60 + 16;
  const xs = spread
    ? [10, (W - nw) / 2, W - nw - 10]
    : [8, 8 + nw + 34, 8 + 2 * (nw + 34)];
  const cols: SankeyNode[][] = [data.srcs, data.books, data.exits];
  const totals = cols.map((c) => c.reduce((s, n) => s + n.n, 0));
  const maxTotal = Math.max(1, ...totals);
  const maxCount = Math.max(1, ...cols.map((c) => c.length));
  const unit = Math.max(1.6, (H - TOP_PAD * 2 - (maxCount - 1) * GAP_Y) / maxTotal);

  const nodes = new Map<string, LaidNode>();
  cols.forEach((col, ci) => {
    let y = TOP_PAD;
    for (const n of col) {
      const h = Math.min(MAX_H, Math.max(MIN_H, n.n * unit));
      nodes.set(n.id, { ...n, x: xs[ci], y, h });
      y += h + GAP_Y;
    }
  });

  const outOff = new Map<string, number>();
  const inOff = new Map<string, number>();
  const outByNode = new Map<string, SankeyLink[]>();
  const inByNode = new Map<string, SankeyLink[]>();
  for (const l of data.links) {
    ensure(outByNode, l.from).push(l);
    ensure(inByNode, l.to).push(l);
  }
  for (const ls of outByNode.values())
    ls.sort((a, b) => (nodes.get(a.to)?.y ?? 0) - (nodes.get(b.to)?.y ?? 0));
  for (const ls of inByNode.values())
    ls.sort((a, b) => (nodes.get(a.from)?.y ?? 0) - (nodes.get(b.from)?.y ?? 0));

  const links: LaidLink[] = [];
  for (const l of data.links) {
    const s = nodes.get(l.from);
    const t = nodes.get(l.to);
    if (!s || !t) continue;
    const w = Math.min(24, Math.max(3, l.n * unit - 1.5));
    const oOut = outOff.get(l.from) ?? 0;
    outOff.set(l.from, oOut + w);
    const oIn = inOff.get(l.to) ?? 0;
    inOff.set(l.to, oIn + w);
    const y0 = Math.min(s.y + s.h - 2, s.y + oOut + w / 2);
    const y1 = Math.min(t.y + t.h - 2, t.y + oIn + w / 2);
    links.push({ ...l, x0: s.x + nw, y0, x1: t.x, y1, w });
  }
  return { nodes: [...nodes.values()], links, nw };
}

function NodeBox({ n, nw }: { n: LaidNode; nw: number }) {
  const hex = TONE_HEX[n.tone] ?? TONE_HEX.zinc;
  const isExit = n.kind === "exit";
  const pnlState = n.pnl >= 0 ? "#34d399" : "#f87171";
  const twoLines = n.h >= 32;
  const narrow = nw < 108;
  return (
    <g>
      <rect
        x={n.x}
        y={n.y}
        width={nw}
        height={n.h}
        rx={3}
        fill={hex}
        fillOpacity={0.1}
        stroke={hex}
        strokeOpacity={n.id === "E:OPEN" ? 0.9 : 0.55}
        strokeDasharray={n.id === "E:OPEN" ? "4 2.5" : undefined}
      />
      <text
        x={n.x + 7}
        y={n.y + (twoLines ? 13 : n.h / 2 + 3.5)}
        fontSize={10}
        fontWeight={700}
        fill="#e4e4e7"
      >
        {n.label}
      </text>
      {twoLines ? (
        <text x={n.x + 7} y={n.y + n.h - 5} fontSize={8} fill="#8b8b98">
          {narrow ? n.sub.split(" · ")[0] : n.sub}
        </text>
      ) : null}
      <text
        x={n.x + nw - 7}
        y={n.y + (twoLines ? 13 : n.h / 2 + 3.5)}
        fontSize={9.5}
        fontWeight={700}
        textAnchor="end"
        fill={hex}
      >
        {n.n}
      </text>
      {twoLines && n.kind !== "src" && n.pnl !== 0 ? (
        <text
          x={n.x + nw - 7}
          y={n.y + n.h - 5}
          fontSize={8.5}
          fontWeight={700}
          textAnchor="end"
          fill={pnlState}
        >
          {n.pnl >= 0 ? "+" : "-"}${Math.abs(Math.round(n.pnl))}
        </text>
      ) : null}
      {isExit ? null : null}
    </g>
  );
}

export function FlowMap({ sankey }: { sankey: SankeyData }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 780, h: 440 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { nodes, links, nw } = layout(sankey, size.w, size.h);
  const winRate = sankey.trades > 0 ? (sankey.wins / sankey.trades) * 100 : 0;
  const openN = sankey.exits.find((e) => e.id === "E:OPEN")?.n ?? 0;
  const empty = sankey.srcs.length === 0;

  return (
    <article
      aria-label="Elliot flow map"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]"
    >
      {/* window title bar */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
        <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
        <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
        <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
        <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
          elliot flow map · strategies → books → outcomes
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2.5 text-[8.5px] tracking-[0.14em] text-zinc-500">
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> WIN
          </span>
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-red-400" /> LOSS
          </span>
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" /> PENDING
          </span>
          <span className="flex items-center gap-1 text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" /> LIVE
          </span>
        </span>
      </div>

      {/* sankey canvas */}
      <div ref={ref} className="relative min-h-0 flex-1">
        {empty ? (
          <div className="flex h-full items-center justify-center text-[11px] text-zinc-600">
            flow ledger warming up · waiting for first trades…
          </div>
        ) : (
          <svg width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} role="img">
            {/* ribbons */}
            {links.map((l) => {
              const mx = (l.x0 + l.x1) / 2;
              const open = l.state === "open";
              return (
                <path
                  key={`${l.from}->${l.to}`}
                  d={`M ${l.x0} ${l.y0} C ${mx} ${l.y0}, ${mx} ${l.y1}, ${l.x1} ${l.y1}`}
                  fill="none"
                  stroke={STATE_HEX[l.state]}
                  strokeWidth={l.w}
                  strokeOpacity={open ? 0.5 : 0.38}
                  strokeDasharray={open ? "6 3" : undefined}
                  strokeLinecap="butt"
                />
              );
            })}
            {/* nodes */}
            {nodes.map((n) => (
              <NodeBox key={n.id} n={n} nw={nw} />
            ))}
            {/* column captions */}
            <text x={10} y={size.h - 3} fontSize={8} fill="#52525b" letterSpacing="1.5">
              SOURCES
            </text>
            <text
              x={size.w / 2}
              y={size.h - 3}
              fontSize={8}
              fill="#52525b"
              textAnchor="middle"
              letterSpacing="1.5"
            >
              BOOKS
            </text>
            <text
              x={size.w - 10}
              y={size.h - 3}
              fontSize={8}
              fill="#52525b"
              textAnchor="end"
              letterSpacing="1.5"
            >
              OUTCOMES
            </text>
          </svg>
        )}
      </div>

      {/* bottom stats — mirrors the image's 48 symbols · 52.4% win rate · 3 trades */}
      <div className="flex shrink-0 items-center gap-x-3 gap-y-0.5 flex-wrap border-t border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[10px]">
        <span className="text-zinc-300">
          <span className="font-bold text-zinc-100">{sankey.symbols}</span>{" "}
          <span className="text-zinc-500">symbols</span>
        </span>
        <span className="text-zinc-700">│</span>
        <span className="text-zinc-300">
          <span className={`font-bold ${winRate >= 50 ? "text-emerald-400" : "text-red-400"}`}>
            {winRate.toFixed(1)}%
          </span>{" "}
          <span className="text-zinc-500">win rate</span>
        </span>
        <span className="text-zinc-700">│</span>
        <span className="text-zinc-300">
          <span className="font-bold text-zinc-100">{sankey.trades}</span>{" "}
          <span className="text-zinc-500">trades</span>
        </span>
        {openN > 0 ? (
          <>
            <span className="text-zinc-700">│</span>
            <span className="text-zinc-300">
              <span className="font-bold text-amber-400">{openN}</span>{" "}
              <span className="text-zinc-500">running</span>
            </span>
          </>
        ) : null}
        <span className="ml-auto hidden shrink-0 text-[8.5px] tracking-[0.18em] text-violet-300/70 sm:inline">
          RESULTS → AI LOOP · FEEDBACK → GATE
        </span>
      </div>
    </article>
  );
}
