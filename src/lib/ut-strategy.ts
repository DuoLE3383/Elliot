// ─── UT strategy (ban goc) — pure helpers cho che do strategy="ut" ───────────
//
// 0.2.69 — dry run quay lai CHIEN THUAT GOC before when fine-tune: engine enter
// trade bang correct luat that papers.ts (bo mo phong "mirrors the Pine strategy")
// already dich tu Pine goc of UT Bot Alerts:
//
//   • TIN HIEU  — utTrail (ATR trailing-stop lat chieu, a=atrKey, c=atrPeriod):
//     trend −1 → +1 is BUY, +1 → −1 is SELL. Tin hieu xac nhan luc DONG klines.
//   • VAO LENH  — o gia open of klines NGAY SAU klines tin hieu (live: gia thi truong
//     tai luc engine thay tin hieu). Trade MOI tu cho not has vi the has the is
//     SMA gate block (if smaFilter bat — mac dinh of ban goc is TAT).
//   • TP/SL     — % CO DINH above gia (settings.slPct/tpPct — Pine goc 1.5/3,
//     mac dinh app 6/3.2), doi chieu tung klines, SL uu tien when ca hai same cham.
//   • LAT CHIEU — tin hieu NGUOC phia trade in progress open is reversal: LUON close trade
//     old and open trade nguoc chieu, SMA gate not bao gio block flip.
//   • KHAC      — pyramiding 0 (tin hieu same huong is skip); don bay > 1 has
//     thanh ly cach nhau 100%/don % gia bat loi.
//
// File this THUAN (not fs/db/fetch) — engine.ts dung no cho vong live, test
// dung no to doi chieu 1-1 voi papersFrom above klines that.

import type { EngineSettings, Kline, Signal } from "./types";

export type UtSide = "LONG" | "SHORT";

/** "BUY" → LONG, "SELL" → SHORT (correct sideOf of papers.ts). */
export const utSideOf = (dir: "BUY" | "SELL"): UtSide => (dir === "BUY" ? "LONG" : "SHORT");

/**
 * Tin hieu already xac nhan MOI NHAT — only compute klines DA DONG (papers.ts skip tin hieu
 * above klines in progress hinh thanh: `if (!sig || i >= last) continue`).
 * `formingIndex` = index klines in progress hinh thanh (klines.length − 1).
 */
export function latestConfirmedSignal(signals: Signal[], formingIndex: number): Signal | null {
  for (let i = signals.length - 1; i >= 0; i--) {
    if (signals[i].i < formingIndex) return signals[i];
  }
  return null;
}

/**
 * SMA gate cho MOT klines already close — mirror gateOkAt of papers.ts:
 *  • smaFilter tat → moi trade qua.
 *  • SMA not yet du du lieu (dau cua book) → KHONG block (Pine compute SMA above full
 *    history — null o here is artifact of cua book 500 klines, not must tin hieu).
 *  • LONG need close > SMA, SHORT need close < SMA.
 */
export function utGateOk(side: UtSide, close: number, smaVal: number | null, smaFilter: boolean): boolean {
  if (!smaFilter) return true;
  if (smaVal == null) return true;
  return side === "LONG" ? close > smaVal : close < smaVal;
}

/** SL/TP (%) che do ut giao dich — luon tu EngineSettings of trang chinh
 *  (mot nguon voi bieu do: nhung gi user thay above chart is nhung gi bot danh). */
export function utLevels(s: EngineSettings): { slPct: number; tpPct: number } {
  return { slPct: Math.abs(s.slPct), tpPct: Math.abs(s.tpPct) };
}

// ─── Readout of MOT combo (symbol × khung) ──────────────────────────────────

export interface UtReadout {
  /** `SYM|TF` — khoa state utSeen/utPending */
  key: string;
  symbol: string;
  interval: string;
  /** tin hieu already xac nhan new most (bat ke new/old) — null if cua book not has */
  latest: Signal | null;
  /** thoi diem open klines in progress hinh thanh — moc ARM cho combo new nhin thay lan dau */
  formingTime: number;
  /** gia close of klines DA DONG cuoi same — dau enter of gate cho (pending) */
  lastClose: number;
  /** SMA tai klines already close cuoi same */
  smaVal: number | null;
}

export function utReadoutOf(symbol: string, interval: string, klines: Kline[], signals: Signal[], sma: (number | null)[]): UtReadout {
  const formingIndex = klines.length - 1; // klines cuoi still in progress hinh thanh
  const closedIndex = formingIndex - 1;
  return {
    key: `${symbol}|${interval}`,
    symbol,
    interval,
    latest: latestConfirmedSignal(signals, formingIndex),
    formingTime: klines[formingIndex]?.t ?? 0,
    lastClose: closedIndex >= 0 ? klines[closedIndex].c : 0,
    smaVal: closedIndex >= 0 ? (sma[closedIndex] ?? null) : null,
  };
}

// ─── Quyet dinh flip cho trade in progress open (pure) ────────────────────────────────

export type UtFlipAction =
  | { action: "none" } // not has tin hieu new → giu trade
  | { action: "ignore" } // tin hieu same huong → pyramiding 0, skip
  | { action: "flip"; side: UtSide }; // tin hieu nguoc → DONG + MO NGUOC

/** Ban goc: tin hieu nguoc phia trade in progress open = reversal LUON (not gate,
 *  not model, not LLM). `seen` = thoi diem open klines tin hieu DA xu ly gan
 *  most of combo; tin hieu only "new" when `t > seen`. */
export function utFlipDecision(openSide: UtSide, sig: Signal | null, seen: number): UtFlipAction {
  if (!sig || sig.t <= seen) return { action: "none" };
  const side = utSideOf(sig.dir);
  return side === openSide ? { action: "ignore" } : { action: "flip", side };
}
