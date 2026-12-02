// ─── STRATEGY LAB — sinh NHIEU ung vien chien luoc + backtest A/B ────────────
//
// History: suggestFrom() old is greedy top-1 — each tang (ATR coef → UT
// key×period → SMA gate) only giu 1 winner, ~21 ung vien con lai is vut im
// lang should not has A/B that. Lab this giu LAI moi ung vien, backtest TAT CA
// bang correct thuat toan engine (signalsFrom → papersFrom → kpiFrom, ROI compute
// theo leverage nhu trade giay that) above klines that, roi luu CA THANG LAN
// THUA enter bang StrategyVariant → bang xep hang expectancy has so sanh is.
//
// Ung vien gom 2 nguon:
//   1. GRID — quet tham so cung quanh cfg current (baseline + 5 ATR coef +
//      12 UT combo + 4 SMA gate) — nhu suggestFrom old but KHONG greedy.
//   2. FEATURE-DRIVEN — read feature importance of champion FinetuneRun
//      (34 yeu to in progress train: ret/rsi/atr/sma/ema/volZ/body/wick/whale/ut/
//      session/hour/dow/dom/qEnd/atrRank/bbwRank/donchian/wyckoff…), each NHOM
//      yeu to sinh correct 1 bien the kem gia thuyet tieng Viet, gan ten feature
//      gain high most of nhom → "chien luoc dua theo yeu to in progress train".
//
// Chay server-side (0.2.35 already don compute khoi trinh duyet). Auto-lab after
// each lan train dung throttle 12h/combo to not spam Binance. Not import
// engine.ts (vong lap) — caller truyen cfg current enter.

import { db } from "./db";
import { atr } from "./indicators";
import { fetchKlinesDirectResolved } from "./klines-direct";
import { kpiFrom, papersFrom } from "./papers";
import { signalsFrom } from "./signals";
import { DEFAULT_SETTINGS, type Kline } from "./types";

// ─── Types ────────────────────────────────────────────────────────────────────

/** Not gian cau hinh mot bien the — correct cac tham so engine has that. */
export interface LabConfig {
  slPct: number;
  tpPct: number;
  atrKey: number;
  atrPeriod: number;
  smaFilter: boolean;
  smaPeriod: number;
  leverage: number;
}

export interface LabMetrics {
  /** so trade giay already close in cua book backtest */
  trades: number;
  wins: number;
  /** %, kpiFrom — win = ROI > 0 (khop dinh nghia moi noi) */
  winRate: number;
  /** tong ROI% cac closed trade */
  netPnl: number;
  /** netPnl / trades — tieu chi xep hang chinh */
  expectancy: number;
  avgWin: number;
  avgLoss: number;
  tpCount: number;
  slCount: number;
  flipCount: number;
  /** drawdown sau most above duong ROI cong don (≤ 0) */
  maxDd: number;
}

export interface LabCandidate {
  name: string;
  /** gia thuyet tieng Viet — dua yeu to nao, cho dieu gi */
  hypothesis: string;
  /** feature gain chinh gan voi bien the ("" = thuan grid/quet) */
  sourceFeature: string;
  /** true = moc so sanh cfg in progress chay */
  baseline: boolean;
  config: LabConfig;
}

export interface LabScored {
  candidate: LabCandidate;
  metrics: LabMetrics;
  /** ms backtest rieng bien the this */
  backtestMs: number;
}

export interface FeatureGain {
  name: string;
  gain: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

const configKey = (c: LabConfig): string =>
  [
    c.slPct,
    c.tpPct,
    c.atrKey,
    c.atrPeriod,
    c.smaFilter ? 1 : 0,
    c.smaFilter ? c.smaPeriod : 0,
    c.leverage,
  ].join("|");

/** ATR(14) of klines close cuoi, compute % gia — dung cho SL/TP theo ATR. */
export function atrNowPct(klines: Kline[]): number {
  const li = klines.length - 2; // klines close cuoi (klines cuoi is klines in progress chay)
  const close = klines[li]?.c ?? klines[klines.length - 1]?.c ?? 0;
  if (!close) return 1;
  const a = atr(klines, 14)[li] ?? close * 0.01;
  return (a / close) * 100;
}

/** cfg engine (object large, has them llmUrl…) → LabConfig, phong ho thieu field. */
export function labCfgOf(c: unknown): LabConfig {
  const o = (c ?? {}) as Record<string, unknown>;
  const num = (k: string, fb: number): number => {
    const v = Number(o[k]);
    return Number.isFinite(v) && v > 0 ? v : fb;
  };
  return {
    slPct: num("slPct", DEFAULT_SETTINGS.slPct),
    tpPct: num("tpPct", DEFAULT_SETTINGS.tpPct),
    atrKey: num("atrKey", DEFAULT_SETTINGS.atrKey),
    atrPeriod: Math.round(num("atrPeriod", DEFAULT_SETTINGS.atrPeriod)),
    smaPeriod: Math.round(num("smaPeriod", DEFAULT_SETTINGS.smaPeriod)),
    leverage: num("leverage", DEFAULT_SETTINGS.leverage),
    smaFilter: o.smaFilter === true,
  };
}

export function parseImportance(s: string | null | undefined): FeatureGain[] {
  if (!s) return [];
  try {
    const arr = JSON.parse(s) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is FeatureGain => {
        if (typeof x !== "object" || x == null) return false;
        const o = x as Record<string, unknown>;
        return typeof o.name === "string" && typeof o.gain === "number";
      })
      .sort((a, b) => b.gain - a.gain);
  } catch {
    return [];
  }
}

// ─── Backtest — correct thuat toan engine ────────────────────────────────────────

/** Chay mot cau hinh qua engine giay that: UT Bot → SMA gate → papers → KPI. */
export function backtestLab(klines: Kline[], cfg: LabConfig, symbol: string, interval: string): LabMetrics {
  const raw = signalsFrom(klines, cfg.atrKey, cfg.atrPeriod, cfg.smaPeriod);
  const signals = cfg.smaFilter ? raw.signals : raw.signals.map((s) => ({ ...s, smaOk: true }));
  const res = papersFrom(
    klines,
    signals,
    raw.sma,
    symbol,
    interval,
    cfg.slPct,
    cfg.tpPct,
    cfg.leverage,
    cfg.smaFilter,
  );
  const k = kpiFrom(res.papers);
  let eq = 0;
  let peak = 0;
  let maxDd = 0;
  let winSum = 0;
  let lossSum = 0;
  for (const p of res.papers) {
    if (p.status !== "closed") continue;
    const pnl = p.pnlPct ?? 0;
    eq += pnl;
    peak = Math.max(peak, eq);
    maxDd = Math.min(maxDd, eq - peak);
    if (pnl > 0) winSum += pnl;
    else if (pnl < 0) lossSum += pnl;
  }
  return {
    trades: k.closed,
    wins: k.wins,
    winRate: k.winRate,
    netPnl: k.netPnl,
    expectancy: k.closed ? k.netPnl / k.closed : 0,
    avgWin: k.wins ? winSum / k.wins : 0,
    avgLoss: k.losses ? lossSum / k.losses : 0,
    tpCount: k.tpCount,
    slCount: k.slCount,
    flipCount: k.flipCount,
    maxDd,
  };
}

// ─── Sinh ung vien ────────────────────────────────────────────────────────────

/** GRID quanh cfg current — baseline + 5 ATR coef + 12 UT + 4 SMA gate.
 *  Khu trung lap ngay in grid: coin ATR small (BTC 15m ~0,2%) many coef different
 *  nhau exit same SL/TP after clamp/round — only giu ung vien dau tien of each config. */
export function gridLab(base: LabConfig, klines: Kline[]): LabCandidate[] {
  const out: LabCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: LabCandidate) => {
    const key = configKey(c.config);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  push({
    name: "Baseline",
    hypothesis: "Baseline — current engine cfg; a candidate is worth applying only when it clearly beats this.",
    sourceFeature: "",
    baseline: true,
    config: { ...base },
  });
  const ap = atrNowPct(klines);
  // SL/TP theo ATR — multiplier tu tim nhu suggestFrom old but giu lai ca 5
  for (const coef of [1, 1.5, 2, 2.5, 3]) {
    const slPct = round1(clamp(ap * coef, 0.3, 20));
    const tpPct = round1(clamp(slPct * 1.4, 0.4, 28));
    if (slPct === base.slPct && tpPct === base.tpPct) continue;
    push({
      name: `SL/TP ATR ×${coef}`,
      hypothesis: `SL = current ATR (${round2(ap)}%) × ${coef}, TP = 1.4×SL — wider when volatile, tighter when calm.`,
      sourceFeature: "atrPct",
      baseline: false,
      config: { ...base, slPct, tpPct },
    });
  }
  // UT Bot key × period
  for (const key of [1, 1.5, 2, 3]) {
    for (const period of [7, 10, 14]) {
      if (key === base.atrKey && period === base.atrPeriod) continue;
      push({
        name: `UT ${key}·${period}`,
        hypothesis: `UT Bot key ${key} / period ${period} — more sensitive stop (catches reversals early, more noise) or slower (fewer trades, rides the full trend) vs cfg ${base.atrKey}·${base.atrPeriod}.`,
        sourceFeature: "utTrend",
        baseline: false,
        config: { ...base, atrKey: key, atrPeriod: period, smaFilter: false },
      });
    }
  }
  // SMA trend gate
  for (const period of [50, 100, 150, 200]) {
    if (base.smaFilter && period === base.smaPeriod) continue;
    push({
      name: `Gate SMA${period}`,
      hypothesis: `Enable SMA${period} trend gate: LONG only above SMA, SHORT only below — skips counter-trend, enters later.`,
      sourceFeature: "sma20",
      baseline: false,
      config: { ...base, smaFilter: true, smaPeriod: period },
    });
  }
  return out;
}

/**
 * FEATURE-DRIVEN — map nhom yeu to in progress train → 1 bien the has gia thuyet ro.
 * Moi nhom only sinh when champion importance has feature of nhom; lead = feature
 * gain high most of nhom (champion run luu san 34 gain in FinetuneRun).
 */
export function featureLab(importance: FeatureGain[], base: LabConfig, klines: Kline[]): LabCandidate[] {
  if (!importance.length) return [];
  const ap = atrNowPct(klines);
  const leadOf = (feats: string[]): string | null => {
    for (const f of importance) if (feats.includes(f.name)) return f.name;
    return null;
  };
  const seen = new Set<string>();
  const out: LabCandidate[] = [];
  const push = (lead: string | null, build: () => LabCandidate) => {
    if (!lead) return;
    const c = build();
    const key = configKey(c.config);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  // 1 · Dong luong (ret1/ret3/ret10/rsi14) → TP rong 1,6×SL chay theo da
  const leadMomentum = leadOf(["ret1", "ret3", "ret10", "rsi14"]);
  push(leadMomentum, () => ({
    name: "Momentum — wide TP",
    hypothesis: `Model trusts momentum most (${leadMomentum} highest gain): widen TP to 1.6×SL to ride momentum instead of exiting early at 1.4×.`,
    sourceFeature: leadMomentum!,
    baseline: false,
    config: { ...base, tpPct: round1(clamp(base.slPct * 1.6, 0.4, 28)) },
  }));

  // 2 · Bien dong (atrPct/atrRank/bbwRank/donchian) → SL/TP noi 2,5×ATR
  const leadVol = leadOf(["atrPct", "atrRank", "bbwRank", "donchian"]);
  push(leadVol, () => {
    const slPct = round1(clamp(ap * 2.5, 0.3, 20));
    return {
      name: "High volatility — go wide",
      hypothesis: `High-volatility group (${leadVol} highest gain): SL = ATR (${round2(ap)}%) × 2.5, TP = 1.4×SL — absorb wider swings so noise does not sweep the stop before price moves.`,
      sourceFeature: leadVol!,
      baseline: false,
      config: { ...base, slPct, tpPct: round1(clamp(slPct * 1.4, 0.4, 28)) },
    };
  });

  // 3 · UT Bot (utTrend/stopDist) → duong dung nhay key 1·7
  const leadUt = leadOf(["utTrend", "stopDist"]);
  push(leadUt, () => ({
    name: "Sensitive UT 1·7",
    hypothesis: `UT/stop is the leading factor (${leadUt} highest gain): drop key to 1, period 7 — exit early when micro trend flips, at the cost of more trades.`,
    sourceFeature: leadUt!,
    baseline: false,
    config: { ...base, atrKey: 1, atrPeriod: 7, smaFilter: false },
  }));

  // 4 · MA (sma20/sma100/ema89) → cong SMA100
  const leadMa = leadOf(["sma20", "sma100", "ema89"]);
  push(leadMa, () => ({
    name: "MA-led — SMA100 gate",
    hypothesis: `MA is the main signal (${leadMa} highest gain): enable SMA100 gate — LONG above SMA, SHORT below, filtering out counter-structure trades.`,
    sourceFeature: leadMa!,
    baseline: false,
    config: { ...base, smaFilter: true, smaPeriod: 100 },
  }));

  // 5 · Khoi luong/cau truc klines (volZ/whale×3/body/wick) → chot fast 1,2×SL
  const leadVol2 = leadOf(["volZ", "whaleVol", "whaleAbsorb", "whaleClv", "body", "wick"]);
  push(leadVol2, () => ({
    name: "Flow — quick exit",
    hypothesis: `Volume/candle is the key (${leadVol2} highest gain): whales flip fast, so TP tight at 1.2×SL — take the certain part of the move and exit.`,
    sourceFeature: leadVol2!,
    baseline: false,
    config: { ...base, tpPct: round1(clamp(base.slPct * 1.2, 0.4, 28)) },
  }));

  // 6 · Thoi gian (session/hour/dow/dom/qEnd) → SL gon + cong SMA200
  const leadTime = leadOf([
    "sessSydney", "sessTokyo", "sessLondon", "sessNewyork", "sessOverlap", "sessAge",
    "hourSin", "hourCos", "dowSin", "dowCos", "domStart", "domEnd", "qEnd",
  ]);
  push(leadTime, () => {
    const slPct = round1(clamp(ap * 1, 0.3, 20));
    return {
      name: "Golden hour — tight SL",
      hypothesis: `Timing decides (${leadTime} highest gain): SL = 1×ATR (${round2(slPct)}%) to enter on the strong session beat, plus SMA200 gate for the big trend.`,
      sourceFeature: leadTime!,
      baseline: false,
      config: { ...base, slPct, tpPct: round1(clamp(slPct * 1.4, 0.4, 28)), smaFilter: true, smaPeriod: 200 },
    };
  });

  // 7 · Wyckoff (wy×6) → cau truc large: TP rong 1,8×SL + cong SMA100
  const leadWy = leadOf(["wyRangePos", "wyRangeW", "wyClimax", "wySpring", "wyEffort", "wyTrend"]);
  push(leadWy, () => ({
    name: "Wyckoff — wait for structure",
    hypothesis: `Wyckoff phase leads (${leadWy} highest gain): widen TP to 1.8×SL + SMA100 gate — markup/markdown phases run long, do not exit mid-way.`,
    sourceFeature: leadWy!,
    baseline: false,
    config: { ...base, tpPct: round1(clamp(base.slPct * 1.8, 0.4, 28)), smaFilter: true, smaPeriod: 100 },
  }));

  return out;
}

/** Grid + feature-driven, khu trung lap config, backtest het, xep theo expectancy. */
export function generateLab(
  klines: Kline[],
  base: LabConfig,
  importance: FeatureGain[],
  symbol: string,
  interval: string,
): LabScored[] {
  const candidates: LabCandidate[] = [];
  const seen = new Set<string>();
  for (const c of [...gridLab(base, klines), ...featureLab(importance, base, klines)]) {
    const key = configKey(c.config);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(c);
  }
  const scored: LabScored[] = candidates.map((candidate) => {
    const t0 = performance.now();
    const metrics = backtestLab(klines, candidate.config, symbol, interval);
    return { candidate, metrics, backtestMs: Math.round(performance.now() - t0) };
  });
  // baseline luon noi dau when hoa expectancy (moc so sanh must nhin thay)
  scored.sort((a, b) => {
    const d = b.metrics.expectancy - a.metrics.expectancy;
    return d !== 0 ? d : Number(b.candidate.baseline) - Number(a.candidate.baseline);
  });
  return scored;
}

// ─── Persist + auto ───────────────────────────────────────────────────────────

const KLINE_LIMIT_LAB = 500;

/**
 * Chay lab cho mot combo and LUU ket qua: xoa cac bien the not yet ap dung old of
 * combo, chen bo new (baseline + grid + feature-driven, already cham). Tra so bien
 * the luu. Klines/cfg/importance truyen san then dung luon — thieu tu nap.
 */
export async function runStrategyLab(
  symbol: string,
  interval: string,
  opts?: {
    klines?: Kline[];
    base?: LabConfig;
    importance?: FeatureGain[];
  },
): Promise<number> {
  const klines =
    opts?.klines && opts.klines.length > 60
      ? opts.klines
      : (await fetchKlinesDirectResolved(symbol, interval, KLINE_LIMIT_LAB)).klines;
  const base = opts?.base ?? labCfgOf(null);
  let importance = opts?.importance;
  if (!importance) {
    const champ = await db.finetuneRun.findFirst({
      where: { symbol, interval },
      orderBy: [{ auc: "desc" }, { acc: "desc" }, { createdAt: "desc" }],
    });
    importance = parseImportance(champ?.importance);
  }
  const scored = generateLab(klines, base, importance ?? [], symbol, interval);
  // bo old not yet ap dung is nen A/B error thoi — thay toan bo; ban already ap dung giu lai
  await db.strategyVariant.deleteMany({ where: { symbol, interval, applied: false } });
  const now = new Date();
  for (const s of scored) {
    await db.strategyVariant.create({
      data: {
        symbol,
        interval,
        name: s.candidate.name.slice(0, 80),
        hypothesis: s.candidate.hypothesis.slice(0, 400),
        sourceFeature: s.candidate.sourceFeature.slice(0, 40),
        config: JSON.stringify(s.candidate.config),
        baseline: s.candidate.baseline,
        scored: true,
        metrics: JSON.stringify({
          trades: s.metrics.trades,
          wins: s.metrics.wins,
          winRate: Math.round(s.metrics.winRate * 10) / 10,
          netPnl: Math.round(s.metrics.netPnl * 100) / 100,
          expectancy: Math.round(s.metrics.expectancy * 1000) / 1000,
          avgWin: Math.round(s.metrics.avgWin * 100) / 100,
          avgLoss: Math.round(s.metrics.avgLoss * 100) / 100,
          tpCount: s.metrics.tpCount,
          slCount: s.metrics.slCount,
          flipCount: s.metrics.flipCount,
          maxDd: Math.round(s.metrics.maxDd * 100) / 100,
        }),
        applied: false,
        createdAt: now,
        scoredAt: now,
      },
    });
  }
  return scored.length;
}

/** Auto-lab after train — throttle 12h/combo, error nuot lang (not anh huong train). */
export async function maybeAutoLab(symbol: string, interval: string, base?: LabConfig): Promise<boolean> {
  try {
    const cutoff = new Date(Date.now() - 12 * 3_600_000);
    const recent = await db.strategyVariant.count({
      where: { symbol, interval, createdAt: { gte: cutoff } },
    });
    if (recent > 0) return false; // lab of combo con tuoi — not chay lai
    await runStrategyLab(symbol, interval, { base });
    return true;
  } catch {
    return false; // lab is phu — not bao gio lam fail flow train
  }
}
