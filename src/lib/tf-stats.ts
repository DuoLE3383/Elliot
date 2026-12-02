// ─── tf-stats — closed trade theo KHUNG GIO + calibration prob↔that (0.2.79) ────
// Audit 04/11 yeu cau: "Break your results down by timeframe, with fees and
// funding separated out" + "Compare the live hit rate to predicted probability
// bucket by bucket (calibration)". Thu vien THUAN (not DB, not fs) to test
// doi chung tay is; scripts/stats-tf.mts nap DB that roi goi.
//
// QUAN TRONG — ROI GROSS TINH LAI TU GIA, not read pnlPct luu in DB:
// closed trade TRUOC 0.2.77 luu pnlPct GROSS (not yet tru phi), tu 0.2.77 is NET —
// tron hai doi so in mot bang is tu hoa mat. Gross = bien dong gia × lev
// compute tu entryPrice/exitPrice/side (dong most moi phien ban); phi =
// feeRoi(lev, 2) — DUNG cong thuc settlement engine in progress chay (FEE_PCT read
// runtime pval); net = max(−100, gross − fee) — thanh ly chot −100 (margin
// sach, phi not con gi to an). Funding CHUA is mo hinh hoa — output write
// ro, not gia vo has so.

import { INTERVALS } from "./types";
import { feeRoi } from "./params";

/** Dau enter toi gian of MOT closed trade — map thang tu AutoTrade DB row. */
export interface TfTradeRow {
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  exitPrice: number | null;
  leverage: number;
  stakePct: number | null;
  prob: number | null;
  /** pnlPct luu in DB (phien ban-dependent — CHI to doi chieu cheo) */
  pnlPct: number | null;
  exitKind: string | null;
  entryTime: Date;
  exitTime: Date | null;
}

/** ROI phan ra of mot trade: gross (gia) / fee (2 ben taker) / net. */
export interface TfRowRoi {
  /** bien dong gia × leverage, % ROI (thanh ly kep −100) */
  gross: number;
  /** phi round-trip 2 ben, % ROI (duong — so is tru) */
  fee: number;
  /** gross − fee, san −100 */
  net: number;
  /** true = margin is quet (bien dong nguoc chieu cham 100/lev) */
  isLiq: boolean;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;

/** Phan ra ROI mot trade tu GIA (version-independent) — xem header file. */
export function rowRoi(r: Pick<TfTradeRow, "side" | "entryPrice" | "exitPrice" | "leverage">): TfRowRoi {
  const lev = r.leverage > 0 ? r.leverage : 1;
  if (!(r.entryPrice > 0) || r.exitPrice == null || !(r.exitPrice > 0)) {
    return { gross: 0, fee: 0, net: 0, isLiq: false }; // thieu gia — not doan mo
  }
  const move =
    r.side === "SHORT"
      ? ((r.entryPrice - r.exitPrice) / r.entryPrice) * 100
      : ((r.exitPrice - r.entryPrice) / r.entryPrice) * 100;
  // thanh ly: bien dong NGUOC chieu cham 100/lev % (correct nguong closeTradeDirect)
  const adverse = -move;
  const isLiq = lev > 1 && adverse >= 100 / lev - 1e-9;
  const gross = isLiq ? -100 : move * lev;
  const fee = feeRoi(lev, 2);
  const net = Math.max(-100, gross - fee);
  return { gross: r2(gross), fee: r2(fee), net: r2(net), isLiq };
}

/** Stats mot khung gio (moi closed trade above moi symbol of khung that). */
export interface TfStat {
  interval: string;
  /** so closed trade */
  n: number;
  /** so trade net > 0 (after phi) */
  wins: number;
  winRate: number;
  /** Σ gross ROI % */
  grossRoi: number;
  /** Σ phi ROI % (duong) */
  feeRoi: number;
  /** Σ net ROI % */
  netRoi: number;
  /** net ROI trung binh each trade */
  avgNet: number;
  /** don bay trung binh */
  avgLev: number;
  /** stake % trung binh */
  avgStake: number;
  /** thoi gian giu trade trung binh, phut (null when thieu exitTime) */
  avgHoldMin: number | null;
  /** dem theo exitKind (tp | sl | flip | trail | manual) */
  exits: Record<string, number>;
  /** Σ net ROI rieng trade FLIP — theo doi cho chay mau */
  flipNet: number;
  /** equity chain (if muon quy ROI → % von: each trade × stakePct) */
  netEquityPct: number;
}

/** Gop MOT danh sach trade thanh 1 dong thong ke (dung cho ca per-TF and ALL). */
function aggregate(interval: string, list: TfTradeRow[]): TfStat {
  let wins = 0;
  let gross = 0;
  let fee = 0;
  let net = 0;
  let levSum = 0;
  let stakeSum = 0;
  let stakeN = 0;
  let holdSum = 0;
  let holdN = 0;
  const exits: Record<string, number> = {};
  let flipNet = 0;
  let equity = 0;
  for (const r of list) {
    const roi = rowRoi(r);
    gross += roi.gross;
    fee += roi.fee;
    net += roi.net;
    if (roi.net > 0) wins++;
    levSum += r.leverage > 0 ? r.leverage : 1;
    if (r.stakePct != null) {
      stakeSum += r.stakePct;
      stakeN++;
    }
    if (r.exitTime && r.entryTime) {
      const mins = (r.exitTime.getTime() - r.entryTime.getTime()) / 60_000;
      if (mins >= 0) {
        holdSum += mins;
        holdN++;
      }
    }
    const k = r.exitKind ?? "other";
    exits[k] = (exits[k] ?? 0) + 1;
    if (k === "flip") flipNet += roi.net;
    equity += (roi.net * (r.stakePct ?? 0)) / 100;
  }
  const n = list.length;
  return {
    interval,
    n,
    wins,
    winRate: Math.round((wins / n) * 1000) / 10,
    grossRoi: r2(gross),
    feeRoi: r2(fee),
    netRoi: r2(net),
    avgNet: r2(net / n),
    avgLev: r2(levSum / n),
    avgStake: stakeN > 0 ? r2(stakeSum / stakeN) : 0,
    avgHoldMin: holdN > 0 ? Math.round(holdSum / holdN) : null,
    exits,
    flipNet: r2(flipNet),
    netEquityPct: r2(equity),
  };
}

/** Phan tich theo khung gio — tra ve theo thu tu INTERVALS, khung la dung cuoi. */
export function tfBreakdown(rows: TfTradeRow[]): TfStat[] {
  const byTf = new Map<string, TfTradeRow[]>();
  for (const r of rows) {
    const l = byTf.get(r.interval);
    if (l) l.push(r);
    else byTf.set(r.interval, [r]);
  }
  const order = [...INTERVALS, ...[...byTf.keys()].filter((i) => !(INTERVALS as readonly string[]).includes(i)).sort()];
  const out: TfStat[] = [];
  for (const interval of order) {
    const list = byTf.get(interval);
    if (!list || list.length === 0) continue;
    out.push(aggregate(interval, list));
  }
  return out;
}

/** Mot bucket calibration — model TUNG noi tu tin co nao vs win THAT co nao. */
export interface CalBucket {
  /** can below bucket (inclusive) */
  lo: number;
  /** can above bucket (exclusive; bucket cuoi is catch-all) */
  hi: number;
  n: number;
  /** pWin trung binh model tuyen bo, % */
  avgPred: number;
  /** ti le win that (net > 0), % */
  winRate: number;
  /** winRate − avgPred, diem % (am = model NOI THAI) */
  gap: number;
}

/** Ranh gioi bucket pWin (trailing catch-all o cuoi) — buoc 0.05 tu 0.55. */
export const CAL_EDGES = [0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 1.01] as const;

/** Calibration: bucket pWin luc enter trade (LONG: prob, SHORT: 1−prob — prob is
 *  P(up)) doi chieu ti le win that SAU PHI. Bang gap am dong loat = model
 *  over-confident (or leakage/label-mismatch — correct chan doan need check). */
export function calibrationBuckets(rows: TfTradeRow[]): CalBucket[] {
  const pts = rows
    .filter((r) => r.prob != null && r.exitPrice != null)
    .map((r) => ({ p: r.side === "SHORT" ? 1 - (r.prob as number) : (r.prob as number), win: rowRoi(r).net > 0 }))
    .filter((x) => x.p > 0.5); // below 0.5 = model tu noi nguoc phia — not bucket
  const out: CalBucket[] = [];
  for (let i = 0; i < CAL_EDGES.length - 1; i++) {
    const lo = CAL_EDGES[i];
    const hi = CAL_EDGES[i + 1];
    const b = pts.filter((x) => x.p >= lo && x.p < hi);
    if (b.length === 0) continue;
    const avg = b.reduce((a, x) => a + x.p, 0) / b.length;
    const wr = (b.filter((x) => x.win).length / b.length) * 100;
    out.push({
      lo,
      hi,
      n: b.length,
      avgPred: Math.round(avg * 1000) / 10,
      winRate: Math.round(wr * 10) / 10,
      gap: Math.round((wr - avg * 100) * 10) / 10,
    });
  }
  return out;
}

/** Tong toan bo trade (dong "ALL") — same phep gop, not fetch trung binh of
 *  cac trung binh (hold/stake compute truc tiep tu tung trade). */
export function tfTotal(rows: TfTradeRow[]): TfStat {
  if (rows.length === 0) {
    return {
      interval: "ALL",
      n: 0,
      wins: 0,
      winRate: 0,
      grossRoi: 0,
      feeRoi: 0,
      netRoi: 0,
      avgNet: 0,
      avgLev: 0,
      avgStake: 0,
      avgHoldMin: null,
      exits: {},
      flipNet: 0,
      netEquityPct: 0,
    };
  }
  return aggregate("ALL", rows);
}
