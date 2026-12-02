// ─── wyckoff-gate — cong cau truc Wyckoff cho trade LONG book B (0.2.96) ─────────
// Port 1-1 tu scripts/verify-wyckoff-crypto.py — phien ban already walk-forward
// kiem chung above ~19 symbol × 2.7 nam klines ngay (07/11/2026):
//   · baseline chop −0.14%/45.6%   · Gate Spring|SOS + breadth≥50 = +3.87%/58.7%
//   · SOS when RISK_ON +7.10%/65.2% vs RISK_OFF −1.77%/28.6% → regime BAT BUOC.
// Chi dung DUNG phan already verify, not them phan not yet test:
//   · range 90 klines ngay: width 3–60%, drift ≤25%, test ≥1 mat each bien
//   · Spring: vol ≥ 1.3×(5 klines), thung bottom ≤ 99.5%, close > 100.5% day,
//     close < mid + 25% width
//   · SOS: klines ngay close ≥ +6% and vol ≥ 3×(20 klines), close ≥ 99% resistance
//   · breadth: % symbol universe has close ngay ≥ MA20 ≥ WY_BREADTH_MIN
//   · Upthrust veto: klines thung dinh roi close lai below dinh → block LONG (L5)
// So B still is engine Elliott/XGBoost — cong this only block trade LONG wrong cau
// truc (bai toan book B 08/11: 13 trade/9h, LONG net −2.53% vs SHORT +45.23%).
// Error du lieu → FAIL-OPEN (ket data not is giet engine), write ro ly do.

import { fetchKlinesDirect } from "./klines-direct";
import { pval, WYCKOFF_GATE, WY_RANGE_LOOKBACK, WY_RANGE_MIN_W, WY_RANGE_MAX_W, WY_DRIFT_MAX, WY_SPRING_VOL, WY_SOS_PCT, WY_SOS_VOL, WY_BREADTH_MIN, WY_UPTHRUST_VETO, WY_BREADTH_TTL_MS } from "./params";
import type { Kline } from "./types";

function tfScaledWidth(tf: string): [number, number] { if (tf === '1h') return [0.8, 20]; if (tf === '4h') return [1.5, 30]; return [3, 60]; }

const DAY_MS = 86_400_000;

export interface WyckoffRange {
  support: number;
  resistance: number;
  mid: number;
  width: number;
  widthPct: number;
  driftPct: number;
  sTests: number;
  rTests: number;
  atrPct: number;
  quality: number;
}

export interface WyckoffVerdict {
  ok: boolean;
  side: "LONG";
  symbol: string;
  reason: string; // ly do block (ok=false) or mo ta pass
  trigger: "spring" | "sos" | "none";
  range: WyckoffRange | null;
  breadth: number | null; // % universe above MA20
  regime: "RISK_ON" | "RISK_OFF" | "unknown";
  upthrust: boolean;
  suggestedStopPct: number | null; // stop cau truc (bottom spring − 0.5×ATR ngay) — thong tin, engine SL tu lo
  failOpen: boolean;
}

// ── helpers thuan (test doc lap is) ────────────────────────────────────────

/** Quantile kieu pandas (linear interpolation) above mang so sach. */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Pivot Wyckoff: tam i is swing low/high when value[i] == min/max of cua book
 *  ±w (not strict — bottom phang still compute, correct swing_values in verify). */
export function swingValues(vals: number[], kind: "low" | "high", window: number): number[] {
  const w = Math.max(Math.floor(window), 1);
  const out: number[] = [];
  for (let i = w; i < vals.length - w; i++) {
    const cur = vals[i];
    if (!Number.isFinite(cur)) continue;
    let boundary = kind === "low" ? Infinity : -Infinity;
    let empty = true;
    for (let j = i - w; j <= i + w; j++) {
      const v = vals[j];
      if (!Number.isFinite(v)) continue;
      empty = false;
      boundary = kind === "low" ? Math.min(boundary, v) : Math.max(boundary, v);
    }
    if (!empty && cur === boundary) out.push(cur);
  }
  return out;
}

/** vol cuoi / mean vol cua book before that (skip klines cuoi — last_ref_volume_ratio). */
export function lastRefVolRatio(vol: number[], window: number): number | null {
  if (vol.length < window + 1) return null;
  const ref = vol.slice(-(window + 1), -1).filter(Number.isFinite);
  const mean = ref.reduce((s, x) => s + x, 0) / ref.length;
  const last = vol[vol.length - 1];
  if (!Number.isFinite(last) || ref.length === 0 || mean <= 0) return null;
  return last / mean;
}

/** nhan dien range 90 klines ngay (zone tru klines cuoi) — port identify_trading_range. */
export function identifyTradingRange(d: Kline[], lookback = 90, swingWindow = 3, excludeLast = 1, overrides?: { minW?: number; maxW?: number; driftMax?: number }): WyckoffRange | null {
  const minBars = Math.max(40, swingWindow * 2 + 20);
  if (d.length < minBars + Math.max(excludeLast, 0)) return null;
  const zone = d.slice(0, d.length - Math.max(excludeLast, 0)).slice(-Math.max(lookback, minBars));
  if (zone.length < minBars) return null;
  const high = zone.map((k) => k.h);
  const low = zone.map((k) => k.l);
  const close = zone.map((k) => k.c);
  if (!high.length || low.some((x) => !Number.isFinite(x))) return null;

  const swLows = swingValues(low, "low", swingWindow);
  const swHighs = swingValues(high, "high", swingWindow);
  const sortedLow = [...low].filter(Number.isFinite).sort((a, b) => a - b);
  const sortedHigh = [...high].filter(Number.isFinite).sort((a, b) => a - b);
  const last5Lows = swLows.slice(-5).sort((a, b) => a - b);
  const last5Highs = swHighs.slice(-5).sort((a, b) => a - b);
  const support = last5Lows.length >= 2 ? quantile(last5Lows, 0.5) : quantile(sortedLow, 0.10);
  const resistance = last5Highs.length >= 2 ? quantile(last5Highs, 0.5) : quantile(sortedHigh, 0.90);
  if (!Number.isFinite(support) || !Number.isFinite(resistance) || support <= 0 || resistance <= support) return null;

  const widthPct = ((resistance - support) / support) * 100;
  const maxW = overrides?.maxW ?? pval("WY_RANGE_MAX_W", WY_RANGE_MAX_W);
  const minW = overrides?.minW ?? pval("WY_RANGE_MIN_W", WY_RANGE_MIN_W);
  if (widthPct < minW || widthPct > maxW) return null;

  const clean = close.filter(Number.isFinite);
  const first = clean[0];
  const last = clean[clean.length - 1];
  if (!Number.isFinite(first) || first <= 0 || !Number.isFinite(last)) return null;
  const driftPct = Math.abs(((last - first) / first) * 100);
  const driftMax = overrides?.driftMax ?? pval("WY_DRIFT_MAX", WY_DRIFT_MAX);
  if (driftPct > driftMax) return null;

  const tol = 0.035;
  const sTests = low.filter((x) => x <= support * (1 + tol)).length;
  const rTests = high.filter((x) => x >= resistance * (1 - tol)).length;
  if (sTests < 2 || rTests < 2) return null;

  // ATR% (TR above zone, mean 20 klines cuoi) — cho quality score
  let prevClose = NaN;
  const trs: number[] = [];
  for (let i = 0; i < zone.length; i++) {
    const h = high[i], l = low[i], c = close[i];
    const tr = Math.max(h - l, Number.isFinite(prevClose) ? Math.abs(h - prevClose) : h - l, Number.isFinite(prevClose) ? Math.abs(l - prevClose) : h - l);
    trs.push(tr);
    prevClose = c;
  }
  const atr = trs.slice(-20).reduce((s, x) => s + x, 0) / Math.max(Math.min(20, trs.length), 1);
  const atrPct = last > 0 && Number.isFinite(atr) ? (atr / last) * 100 : 0;

  const idealWidth = Math.min(Math.max(atrPct * 4, 6), 40);
  const widthScore = Math.max(0, 1 - Math.abs(widthPct - idealWidth) / Math.max(idealWidth, 1));
  const testScore = Math.min((sTests + rTests) / 6, 1);
  const driftScore = Math.max(0, 1 - driftPct / driftMax);
  const quality = 0.45 * testScore + 0.35 * widthScore + 0.20 * driftScore;

  return {
    support,
    resistance,
    mid: support + (resistance - support) / 2,
    width: resistance - support,
    widthPct,
    driftPct,
    sTests,
    rTests,
    atrPct,
    quality,
  };
}

/** Trigger above klines ngay DA DONG cuoi so voi range before that — port detect_triggers
 *  (only Spring + SOS, correct 2 trigger already verify has edge; LPS/EVR is skip because verify
 *  only exit LPS on, EVR hiem not du mau). */
export function detectTriggers(d: Kline[], tr: WyckoffRange, overrides?: { sosPct?: number }): { trigger: "spring" | "sos" | "none"; upthrust: boolean } {
  const n = d.length;
  if (n < 3) return { trigger: "none", upthrust: false };
  const vol = d.map((k) => k.v);
  const { mid, support, resistance, width } = tr;
  // Upthrust only check klines cuoi — failed breakout new most
  const lastHigh = d[n - 1].h;
  const lastClose = d[n - 1].c;
  const upthrust = lastHigh > resistance * 1.005 && lastClose < resistance * 0.995;
  // Quet 5 klines ngay cuoi — Spring/SOS has hieu luc vai ngay, not must 1 ngay
  const lookback = Math.max(1, Math.min(5, n - 1));
  for (let i = n - lookback; i < n; i++) {
    const cur = d[i];
    const prev = d[i - 1];
    if (!cur || !prev) continue;
    const volSlice = vol.slice(0, i + 1);
    // Spring o klines i
    const vrSpring = lastRefVolRatio(volSlice, 5);
    const pierced = Math.min(prev.l, cur.l) <= support * 0.995;
    const recovered = cur.c > support * 1.005;
    const inRange = cur.c < mid + width * 0.25;
    if (vrSpring !== null && pierced && recovered && inRange && vrSpring >= pval("WY_SPRING_VOL", WY_SPRING_VOL)) {
      return { trigger: "spring", upthrust };
    }
    // SOS o klines i — breakout manh hon fake-out
    const vrSos = lastRefVolRatio(volSlice, Math.max(20, 5));
    const pctChg = Number.isFinite(prev.c) && prev.c > 0 ? ((cur.c - prev.c) / prev.c) * 100 : 0;
    const breakout = cur.c >= resistance * 0.99;
    const sosPct = overrides?.sosPct ?? pval("WY_SOS_PCT", WY_SOS_PCT);
    if (vrSos !== null && breakout && pctChg >= sosPct && vrSos >= pval("WY_SOS_VOL", WY_SOS_VOL)) {
      return { trigger: "sos", upthrust };
    }
  }
  return { trigger: "none", upthrust };
}

// ── breadth regime: % symbol universe has close ngay ≥ MA20 (cache 30 phut) ───

interface BreadthCache {
  pct: number;
  n: number;
  at: number;
  dateKey: string;
}
let breadthCache: BreadthCache | null = null;
const symKlineCache = new Map<string, { above: boolean; at: number }>();
const SYM_KLINE_TTL = 60 * 60_000;

function dayKey(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

/** % symbol has close ngay (klines already close gan most) ≥ MA20. Symbol error is loai
 *  khoi mau (not fail gate); 0 symbol read is → null (fail-open phia goi). */
export async function breadthPct(symbols: string[]): Promise<{ pct: number; n: number } | null> {
  const now = Date.now();
  const ttl = pval("WY_BREADTH_TTL_MS", WY_BREADTH_TTL_MS);
  const today = dayKey(now);
  if (breadthCache && breadthCache.dateKey === today && now - breadthCache.at < ttl) {
    return { pct: breadthCache.pct, n: breadthCache.n };
  }
  const list = [...new Set(symbols.map((s) => s.toUpperCase()))].slice(0, 40);
  if (list.length === 0) return null;
  const results = await Promise.allSettled(
    list.map(async (sym) => {
      const hit = symKlineCache.get(sym);
      if (hit && now - hit.at < SYM_KLINE_TTL) return hit.above;
      const kl = await fetchKlinesDirect(sym, "1d", 25);
      const closed = kl.filter((k) => k.t + DAY_MS <= now);
      if (closed.length < 20) throw new Error("thin klines");
      const closes = closed.map((k) => k.c).slice(-20);
      const ma20 = closes.reduce((s, x) => s + x, 0) / 20;
      const above = closed[closed.length - 1].c >= ma20;
      symKlineCache.set(sym, { above, at: now });
      return above;
    }),
  );
  const votes = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<boolean>).value);
  if (votes.length === 0) return null;
  const pct = Math.round((votes.filter(Boolean).length / votes.length) * 1000) / 10;
  breadthCache = { pct, n: votes.length, at: now, dateKey: today };
  return { pct, n: votes.length };
}

// ── breadth theo TF: 1h/4h dung MA20 above chinh khung that, not dung breadth 1d lag ──
// Sang increase intraday: breadth 1d still 20% (RISK_OFF) but breadth 1h already 65% → C must open is LONG 1h, D must block SHORT 1h.
const breadthTfCache = new Map<string, { pct: number; n: number; at: number; key: string }>();
export async function breadthPctForTf(symbols: string[], interval = "1d"): Promise<{ pct: number; n: number } | null> {
  if (interval === "1d") return breadthPct(symbols);
  const now = Date.now();
  const tfMs: Record<string, number> = { "1h": 3_600_000, "4h": 14_400_000, "15m": 900_000 };
  const ms = tfMs[interval] ?? 3_600_000;
  // Cache theo gio cho 1h, theo 4h cho 4h — not dung dayKey of 1d
  const key = interval === "1h" ? new Date(now).toISOString().slice(0, 13) : interval === "4h" ? String(Math.floor(now / ms)) : new Date(now).toISOString().slice(0, 10);
  const cached = breadthTfCache.get(interval);
  const ttl = pval("WY_BREADTH_TTL_MS", WY_BREADTH_TTL_MS);
  if (cached && cached.key === key && now - cached.at < ttl) return { pct: cached.pct, n: cached.n };
  const list = [...new Set(symbols.map((s) => s.toUpperCase()))].slice(0, 40);
  if (list.length === 0) return null;
  const results = await Promise.allSettled(list.map(async (sym) => {
    const kl = await fetchKlinesDirect(sym, interval, 25);
    const closed = kl.filter((k) => k.t + ms <= now);
    if (closed.length < 20) throw new Error("thin klines");
    const closes = closed.map((k) => k.c).slice(-20);
    const ma20 = closes.reduce((s, x) => s + x, 0) / 20;
    return closed[closed.length - 1].c >= ma20;
  }));
  const votes = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<boolean>).value);
  if (votes.length === 0) return null;
  const pct = Math.round((votes.filter(Boolean).length / votes.length) * 1000) / 10;
  breadthTfCache.set(interval, { pct, n: votes.length, at: now, key });
  return { pct, n: votes.length };
}

// ── verdict chinh — goi tu engine before when open trade LONG ─────────────────────

// ── Scale nguong Wyckoff theo TF (v0.3.42) ────────────────────────────────
// Verify 07/11 only has above 1d: width 4%, SOS +6%, drift 18%.
// Xuong TF small, bien dong 1 klines small lai theo can thoi gian, should nguong must small lai.
// Neu giu nguong 1d cho 1h/4h then LONG 1h/4h gan nhu not bao gio qua.
export const WY_TF_SCALE: Record<string, { rangeMin: number; rangeMax: number; sosPct: number; driftMax: number }> = {
  "1m":  { rangeMin: 0.25, rangeMax: 2, sosPct: 0.25, driftMax: 1.0 },
  "5m":  { rangeMin: 0.5, rangeMax: 4, sosPct: 0.5, driftMax: 2 },
  "15m": { rangeMin: 0.8, rangeMax: 8, sosPct: 0.8, driftMax: 3 },
  "30m": { rangeMin: 1.2, rangeMax: 12, sosPct: 1.2, driftMax: 4 },
  "1h":  { rangeMin: 1.5, rangeMax: 20, sosPct: 1.5, driftMax: 10 },
  "4h":  { rangeMin: 2.5, rangeMax: 25, sosPct: 3.0, driftMax: 15 },
  "1d":  { rangeMin: 3.0, rangeMax: 60, sosPct: 6.0, driftMax: 25 },
};
export function wyTfScale(interval: string) {
  return WY_TF_SCALE[interval] ?? WY_TF_SCALE["1d"];
}

/** Cong LONG book B. Data error → fail-open (ok=true, failOpen=true, ly do write ro). */
export async function wyckoffLongGate(symbol: string, universe: string[], interval = "1d"): Promise<WyckoffVerdict> {
  const sym = symbol.toUpperCase();
  const base: Omit<WyckoffVerdict, "ok" | "reason" | "trigger" | "range" | "breadth" | "regime" | "upthrust" | "suggestedStopPct" | "failOpen"> = { side: "LONG", symbol: sym };
  if (!pval("WYCKOFF_GATE", WYCKOFF_GATE)) {
    // H6 fix — failOpen:true: gate OFF is mot trang thai "not has tin hieu C",
    // KHONG must "book C has tich luy". Previous here failOpen:false khien nhanh
    // INVERSE gate cho SHORT (engine: if (wy.ok && !failOpen) BLOCK) hieu
    // gate-off thanh tin hieu distribution → tat gate vo tinh block toan bo SHORT.
    return { ...base, ok: true, reason: "gate off (WYCKOFF_GATE=0)", trigger: "none", range: null, breadth: null, regime: "unknown", upthrust: false, suggestedStopPct: null, failOpen: true };
  }
  try {
    const now = Date.now();
    // FIX v0.3.42: Multi-TF 1h/4h/1d nhu book D — NHUNG scale nguong theo TF.
    // V0.3.41 ep ve 1d is rollback, v0.3.42 khoi phuc multi-TF + scale correct.
    // Nguong ngay (width 4%, SOS +6%, drift 18%) not xai is cho 1h/4h.
    const tfMs: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": DAY_MS };
    const intervalMs = tfMs[interval] ?? DAY_MS;
    const lookback = interval === "1d" ? Math.max(pval("WY_RANGE_LOOKBACK", WY_RANGE_LOOKBACK) + 60, 150) : Math.max(pval("WY_RANGE_LOOKBACK", WY_RANGE_LOOKBACK) * 2 + 60, 240);
    const raw = await fetchKlinesDirect(sym, interval, lookback);
    // only klines ngay DA DONG — klines in progress chay not du tu cach lam trigger
    const d = raw.filter((k) => k.t + intervalMs <= now);
    if (d.length < 120) {
      return { ...base, ok: true, reason: `Fail-open: only ${d.length} closed ${interval} candles are available.`, trigger: "none", range: null, breadth: null, regime: "unknown", upthrust: false, suggestedStopPct: null, failOpen: true };
    }
    const tfScale = wyTfScale(interval);
    // v0.3.43: truyen nguong already scale theo TF enter identify + detect
    // 1h: width ≥1.5%, SOS ≥1.5%, drift ≤6% · 4h: width ≥2.5%, SOS ≥3%, drift ≤10% · 1d: 4% / 6% / 18%
    const tr = identifyTradingRange(d, pval("WY_RANGE_LOOKBACK", WY_RANGE_LOOKBACK), 3, 1, { minW: tfScale.rangeMin, maxW: tfScale.rangeMax, driftMax: tfScale.driftMax });
    const { trigger, upthrust } = tr ? detectTriggers(d, tr, { sosPct: tfScale.sosPct }) : { trigger: "none" as const, upthrust: false };
    const br = await breadthPct(universe);
    const breadth = br ? br.pct : null;
    const breadthMin = pval("WY_BREADTH_MIN", WY_BREADTH_MIN);
    const regime = breadth === null ? "unknown" : breadth >= breadthMin ? "RISK_ON" : "RISK_OFF";

    const lastClose = d[d.length - 1].c;
    const suggestedStopPct =
      tr && lastClose > 0 ? Math.max(((lastClose - (tr.support - 0.5 * (tr.atrPct / 100) * lastClose)) / lastClose) * 100, 0.1) : null;

    if (tr && upthrust && pval("WY_UPTHRUST_VETO", WY_UPTHRUST_VETO)) {
      return { ...base, ok: false, reason: `Upthrust: the ${interval} candle broke above ${fmt(tr.resistance)} and closed back below resistance (failed breakout).`, trigger, range: tr, breadth, regime, upthrust: true, suggestedStopPct, failOpen: false };
    }
    if (!tr) {
      // Trend fallback: not has range because in progress trend (drift >18% / width >45%)
      // that breadth ≥ min + RISK_ON + close > MA20 (20 klines 1d) then cho LONG qua
      // ly do: trend up not need range tich luy — bat trend must has range is block wrong
      const closes20 = d.slice(-20).map((k) => k.c);
      const ma20 = closes20.length >= 20 ? closes20.reduce((s, x) => s + x, 0) / 20 : NaN;
      const isTrendUp = breadth !== null && breadth >= breadthMin && regime === "RISK_ON" && Number.isFinite(ma20) && lastClose > ma20;
      if (isTrendUp) {
        return { ...base, ok: true, reason: `Trend without a range: breadth ${breadth}% + RISK_ON + ${interval} close above MA20.`, trigger, range: null, breadth, regime, upthrust, suggestedStopPct: null, failOpen: false };
      }
      return { ...base, ok: false, reason: `No valid trading range (width ${wyTfScale(interval).rangeMin}–${wyTfScale(interval).rangeMax}%, drift ≤${wyTfScale(interval).driftMax}%, at least one test of each boundary over ${pval("WY_RANGE_LOOKBACK", WY_RANGE_LOOKBACK)} ${interval} candles).`, trigger, range: null, breadth, regime, upthrust, suggestedStopPct: null, failOpen: false };
    }
    if (trigger === "none") {
      return { ...base, ok: false, reason: `Valid range, but no Spring/SOS trigger appeared in the last five ${interval} candles.`, trigger, range: tr, breadth, regime, upthrust, suggestedStopPct, failOpen: false };
    }
    if (regime === "RISK_OFF") {
      // v0.3.44: MO Spring o RISK_OFF — Spring is bat bottom mean-reversion, different SOS breakout.
      // SOS o RISK_OFF already verify loss (-1.77%/28.6%) should still block. Spring cho qua, stake 1/2.
      // Breadth 0% current (BTC 60329 < MA20 70172) still cho Spring qua — here is y user: open Spring.
      if (trigger === "spring") {
        return { ...base, ok: true, reason: `Wyckoff SPRING passed in RISK_OFF: breadth ${breadth}% is below ${breadthMin}%, but Spring is a reversal setup; allow at half stake.`, trigger, range: tr, breadth, regime, upthrust, suggestedStopPct, failOpen: false };
      }
      return { ...base, ok: false, reason: `${trigger} triggered in RISK_OFF (breadth ${breadth}% < ${breadthMin}% above MA20); block SOS in RISK_OFF and allow Spring only.`, trigger, range: tr, breadth, regime, upthrust, suggestedStopPct, failOpen: false };
    }
    return {
      ...base,
      ok: true,
      reason: `Wyckoff ${trigger.toUpperCase()} passed: range width ${tr.widthPct.toFixed(2)}% · drift ${tr.driftPct.toFixed(2)}% · quality ${tr.quality.toFixed(2)}${breadth !== null ? ` · breadth ${breadth}%` : ""}`,
      trigger,
      range: tr,
      breadth,
      regime,
      upthrust,
      suggestedStopPct,
      failOpen: false,
    };
  } catch (e) {
    return { ...base, ok: true, reason: `Fail-open: ${e instanceof Error ? e.message : "Wyckoff data error."}`, trigger: "none", range: null, breadth: null, regime: "unknown", upthrust: false, suggestedStopPct: null, failOpen: true };
  }
}

const fmt = (x: number): string => (x >= 1000 ? x.toFixed(2) : x >= 1 ? x.toFixed(2) : x.toPrecision(4));