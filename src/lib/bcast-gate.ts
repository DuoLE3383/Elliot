// ─── Bcast gate — MOT thuat toan cham chat luong dung chung ──────────────────
// "must dung chung thuat toan and chung 1 database tai backend chu!!"
//
// Previous here panel hien thi moi combo quet con Telegram tu cham theo cong rieng
// → hai ben noi hai thu tieng. Gio here moi combo quet deu is cham DUNG MOT
// LAN bang gateRow() below here — phan quyet upsert enter bang BcastVerdict of
// custom.db; Telegram only dang combo "pass", panel read same bang that qua
// GET /api/engine → "bcast". Not the lech nhau because not has thuat toan thu hai.

import type { ScanRow } from "./autotrade";
import {
  BCAST_ACC_MIN,
  BCAST_AUC_MIN,
  BCAST_PL1_MIN,
  BCAST_REPEAT_MS,
  BCAST_SCORE_MIN,
  BCAST_VOL_MIN,
  PRESSURE_CAP_SHORT,
  PRESSURE_FLOOR_LONG,
  pval,
} from "./params";

// ── Tham so config of gate live o ./params — MOT nguon dinh nghia; re-export
// to scan-broadcast/test import tu here not change path (re-export not tao
// ban why should still is mot nguon).
export {
  BCAST_ACC_MIN,
  BCAST_AUC_MIN,
  BCAST_PL1_MIN,
  BCAST_REPEAT_MS,
  BCAST_SCORE_MIN,
  BCAST_TOP_N,
  BCAST_VOL_MIN,
  PRESSURE_CAP_SHORT,
  PRESSURE_FLOOR_LONG,
} from "./params";

/** Bo ba setpoint chung (engine truyen tu cfg — panel chinh mot cho) */
export interface QualSp {
  score: number;
  auc: number;
  acc: number;
}

/** Ms remaining before a symbol may be broadcast again (0 = free now). */
export function bcastRepeatLeftMs(lastMs: number | undefined, now = Date.now()): number {
  if (!lastMs || lastMs <= 0) return 0;
  return Math.max(0, lastMs + pval("BCAST_REPEAT_MS", BCAST_REPEAT_MS) - now);
}

export interface GateCtx {
  now: number;
  /** symbol → epoch-ms lan broadcast cuoi (state scan-bcast.json) */
  lastB: Record<string, number>;
  /** top-N universe 8h — outside tap this is loai */
  uniSyms?: Set<string>;
  /** quoteVolume 24h tu ticker (when has — pre-filter before when tra tien fetch kline) */
  tickerVol?: number;
  /** nguong chat luong chung tu cfg — KHONG truyen → dung BCAST_* mac dinh.
   *  Cung bo ba this con is isTradeable() dung luc open trade/bu DCA. */
  sp?: QualSp;
}

export interface GateVerdict {
  pass: boolean;
  /** short English reject reason — shown on the panel + pm2 log */
  reason: string;
}

/**
 * Cong DUY NHAT cho broadcast. Thu tu check tu re toi dat:
 * universe → AUC → ACC → diem → PL1 → volume → cooldown.
 * (Coherence EMA/MACD/ap luc nam o buoc enrich has kline — passesCoherence()
 * also nam in module this should still is mot nguon.)
 */
export function gateRow(r: ScanRow, ctx: GateCtx): GateVerdict {
  const sp = ctx.sp ?? { score: pval("BCAST_SCORE_MIN", BCAST_SCORE_MIN), auc: pval("BCAST_AUC_MIN", BCAST_AUC_MIN), acc: pval("BCAST_ACC_MIN", BCAST_ACC_MIN) };
  if (ctx.uniSyms && !ctx.uniSyms.has(r.symbol)) {
    return { pass: false, reason: `outside top-${ctx.uniSyms.size} 8h universe` };
  }
  if (r.auc < sp.auc) return { pass: false, reason: `AUC ${r.auc.toFixed(2)} < ${sp.auc}` };
  if (r.acc < sp.acc) return { pass: false, reason: `ACC ${r.acc.toFixed(2)}% < ${sp.acc}%` };
  if (r.score < sp.score) return { pass: false, reason: `score ${r.score.toFixed(2)} < ${sp.score}` };
  const pl1 = pval("BCAST_PL1_MIN", BCAST_PL1_MIN);
  if (r.tpPct < pl1) return { pass: false, reason: `PL1 ${r.tpPct.toFixed(2)}% < ${pl1}%` };
  const volMin = pval("BCAST_VOL_MIN", BCAST_VOL_MIN);
  if (ctx.tickerVol != null && ctx.tickerVol > 0 && ctx.tickerVol < volMin) {
    return { pass: false, reason: `vol24h $${(ctx.tickerVol / 1e6).toFixed(2)}M < $${(volMin / 1e6).toFixed(2)}M` };
  }
  const left = bcastRepeatLeftMs(ctx.lastB[r.symbol], ctx.now);
  if (left > 0) return { pass: false, reason: `cooldown ${Math.ceil(left / 60_000)}m left` };
  return { pass: true, reason: "" };
}

export interface CoherenceInput {
  long: boolean;
  emaKind: "up" | "down" | "flat";
  emaStrong: boolean;
  macdDir: "buy" | "sell" | "flat";
  buyPressure: number;
}

/**
 * Bo loc tin hieu tu mau thuan — tra ve ly do loai, or null when reach.
 *
 * 1) "Keo dao roi": BUY when EMA stack downtrend MANH (9<21<50), hay SELL when
 *    uptrend MANH — trade dam thang enter trend already thiet lap. Model has the tim
 *    edge mean-reversion, but broadcast cho nguoi read then message khoe
 *    "Downtrend manh" canh goi y BUY only dang mat niem tin (PEPE 15m 4:11,
 *    PEPE 1h 4:21 — hai chieu nguoc nhau in 10 phut).
 * 2) Ap luc mua ban nghich cuc doan: BUY when taker-ban chiem ≥58% (pressure
 *    ≤42%) hay SELL when taker-mua chiem ≥58% — phe that in progress ap dao hoan toan.
 */
export function passesCoherence(i: CoherenceInput): string | null {
  const floorL = pval("PRESSURE_FLOOR_LONG", PRESSURE_FLOOR_LONG);
  const capS = pval("PRESSURE_CAP_SHORT", PRESSURE_CAP_SHORT);
  if (i.long && i.emaKind === "down" && i.emaStrong) return "strong EMA downtrend but suggests BUY (catching a falling knife)";
  if (!i.long && i.emaKind === "up" && i.emaStrong) return "strong EMA uptrend but suggests SELL (chasing the top)";
  if (i.long && i.buyPressure <= floorL) return `buy pressure only ${i.buyPressure.toFixed(2)}% but suggests BUY`;
  if (!i.long && i.buyPressure >= capS) return `buy pressure ${i.buyPressure.toFixed(2)}% but suggests SELL`;
  return null;
}
