// ─── view — payload of /api/view: MOI thu trang chinh compute o server ─────────
// "don het nhung gi in progress chay above web ve chay o server tru chart" — tu 0.2.35
// trinh duyet KHONG con compute signalsFrom/papersFrom/wyckoffFrom/analyze/
// strategy-pies/session-stats/watch-status nua. No only:
//   • ve chart tu klines (/api/klines + SSE /api/stream — phan "tru chart")
//   • poll /api/view 2s/lan and render JSON has san below here.
// Types live o lib rieng (not import server-only) to ca route lan client dung
// chung that not keo db/engine enter bundle trinh duyet.

import type { Analysis } from "./analysis";
import type { CycleStats } from "./cycles";
import type { SessionStat, WhaleDelta } from "./market";
import type { KpiStats, PendingEntry } from "./papers";
import type { SessionVerdict } from "./session-forecast";
import type { EngineSettings, Paper, Signal, WyckoffSettings } from "./types";
import type { WyckoffResult } from "./wyckoff";

/** WyckoffResult after when qua JSON: Int8Array → number[], EMA already lam tron. */
export type WyckoffView = Omit<WyckoffResult, "tints" | "emaF" | "emaS"> & {
  tints: number[];
  emaF: (number | null)[];
  emaS: (number | null)[];
};

/** Trang thai mot cap in watchlist — server compute tu mini-klines 48 klines. */
export type WatchStatus =
  | { kind: "loading" }
  | { kind: "wait" }
  | { kind: "signal"; side: "LONG" | "SHORT"; fresh: boolean };

/** Sparkline already chuan hoa 0..1 (min-max) — client only ve, not compute. */
export interface Sparkline {
  up: boolean;
  pts: number[];
}

export interface WatchRow {
  sym: string;
  status: WatchStatus;
  spark: Sparkline | null;
}

export type PieSliceKey = "tp" | "sl" | "liq" | "flip";
export interface PieSlice {
  key: PieSliceKey;
  n: number;
}
/** Mot donut "Tiem nang chien luoc" — server replay preset above same klines. */
export interface PieStat {
  key: string;
  k: KpiStats;
  slices: PieSlice[];
}

export interface ViewPayload {
  at: number;
  symbol: string;
  interval: string;
  /** so klines server already dung compute (sub "n klines" of panel pies) */
  n: number;
  // ── engine (overlay chart + dock + journal) ────────────────────────────────
  signals: Signal[];
  /** tin hieu DA XAC NHAN (klines close) — dock + rail context */
  confirmed: Signal[];
  sma: (number | null)[];
  stop: (number | null)[];
  trend: number[];
  papers: Paper[];
  open: Paper | null;
  pending: PendingEntry | null;
  kpi: KpiStats;
  /** cong SMA huong — block BUY when gia below SMA, not block SELL */
  gate: { long: boolean; short: boolean; sma: number | null };
  wyckoff: WyckoffView | null;
  // ── phan tich & pies ───────────────────────────────────────────────────────
  analysis: Analysis;
  pies: PieStat[];
  // ── phien + chu ky lich ────────────────────────────────────────────────────
  sessStats: SessionStat[];
  whale: WhaleDelta | null;
  cycles: CycleStats | null;
  /** composite session forecast (0.2.60) — null when not yet du du lieu */
  forecast: SessionVerdict | null;
  // ── watchlist ──────────────────────────────────────────────────────────────
  watch: WatchRow[];
}

/** Truy van /api/view — settings/wyckoff is object con (URL-encoded JSON). */
export interface ViewQuery {
  symbol: string;
  interval: string;
  s: Pick<
    EngineSettings,
    "slPct" | "tpPct" | "leverage" | "atrKey" | "atrPeriod" | "smaPeriod" | "smaFilter" | "utOn"
  >;
  w: Pick<WyckoffSettings, "enabled" | "mode" | "speed" | "sens" | "reqPhaseC">;
  pairs: string[];
}

/** Query string cho /api/view — object con is encodeURIComponent(JSON). */
export function viewQueryString(q: ViewQuery): string {
  const sp = new URLSearchParams({
    symbol: q.symbol,
    interval: q.interval,
    s: JSON.stringify(q.s),
    w: JSON.stringify(q.w),
    pairs: q.pairs.join(","),
  });
  return sp.toString();
}

/** fetch /api/view — tra null when mang/HTTP error (caller giu snapshot old). */
export async function fetchView(q: ViewQuery): Promise<ViewPayload | null> {
  try {
    const res = await fetch(`/api/view?${viewQueryString(q)}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as ViewPayload;
  } catch {
    return null;
  }
}
