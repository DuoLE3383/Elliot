import { fetchBinance } from "@/lib/bfetch";
// ─── Session forecast v2 — composite multi-factor verdict (SERVER) ───────────
// 0.2.60 — "need scan and loc manh hon to tim exit phan doan huong di of phien
// ro rang hon".
//
// Ban old (0.2.35–0.2.59): MOT quy tac Bull<40%/>60% above klines 1h of phien →
// phan large thoi gian tra NEUTRAL because each tin hieu dung mot minh, cua book 1h
// ngan (~40 ngay) and not has yeu to ngu canh nao different.
//
// v2 gop 10 phieu bau has trong so thanh MOT diem composite −100..+100:
//   1. sessionBull  (w=2.0) — Bull% phien toi, tin cay theo n mau
//   2. sessionDrift (w=1.0) — drift trung binh each klines of phien
//   3. regime       (w=2.0) — gia vs SMA200 khung in progress xem (loc huong TT)
//   4. momentum24h  (w=1.0) — % change 24h (compute theo THOI GIAN, correct moi TF)
//   5. weekday      (w=1.5) — tan suat thu that close increase (klines ngay ~5,5 nam)
//   6. calendar     (w=0.5) — dau/cuoi thang, cuoi quy (bucket rieng)
//   7. whale        (w=1.5) — taker delta 20 klines / tong volume cua book
//   8. fearGreed    (w=1.0) — contrarian tai cuc tri (mua so / ban tham)
//   9. derivatives  (w=1.0) — funding high + long chat choi → lean nguoc
//  10. liquidation  (w=SESS_LIQ_WEIGHT, mac dinh 2.5 — 0.2.69) — radar
//      squeeze (OI + L/S + taker + funding): dump → lean am, short-squeeze
//      → lean duong. Previous 0.2.69 radar only is dong ⛓ thong bao (weight 0
//      in verdict); gio is phieu don large most, chinh is above panel /ai.
//
// Moi phieu has "reliability" theo so mau: mau mong tu mo di (n/du). Moi phieu
// kem chu giai thich tra ve in payload → panel liet ke tung yeu to, het
// hop den. NGUYEN TAC: thong ke/chu ky = BOI CANH phan doan, KHONG truc tiep
// open trade — engine enter trade still di qua XGBoost + Risk Officer nhu old.

import { binanceHosts, binanceJson } from "./klines-direct";
import type { Kline } from "./types";
import { fmtCompact, nextSessionOpen, type SessionKey, type SessionStat, type WhaleDelta } from "./market";
import { cycleForecast, cycleStats, type CycleStats } from "./cycles";
import { getMarketPulse, type MarketPulse } from "./market-pulse";
import { getSqueezeReport, type SqueezeReport } from "./squeeze";
import { pval, CYCLE_DAYS, SESS_CALL_BAND, SESS_LIQ_WEIGHT } from "./params";

// ─── helpers ──────────────────────────────────────────────────────────────────

const clamp1 = (x: number): number => Math.max(-1, Math.min(1, x));
/** reliability 0..1 — mau mong then phieu mo di (n=du mau → 1). */
const rel = (n: number, full: number): number => Math.max(0.05, Math.min(1, n / full));

const DOW_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_MS = 86_400_000;

// ─── deep daily fetch — phan trang nguoc endTime (fetchKlinesDirect cap 1000) ─

/** mapRow giong klines-direct.ts (not export o that — giu ban local). */
const row = (r: unknown): Kline => {
  const a = r as [number, string, string, string, string, string, number, string, number, string];
  return { t: a[0], o: Number(a[1]), h: Number(a[2]), l: Number(a[3]), c: Number(a[4]), v: Number(a[5]), tb: Number(a[9]) || 0 };
};

/**
 * Nap toi da `days` klines 1d Binance futures bang cach di LUI theo endTime
 * (each chunk ≤1000). Dung cho thong ke chu ky lich — 2000 ngay ≈ 5,5 nam,
 * exceed xa cua book 1000 ngay (2,7 nam) old → ~256 mau/thu thay because ~142.
 */
async function fetchDailyDeep(symbol: string, days: number): Promise<Kline[]> {
  const host = binanceHosts()[0] ?? "https://fapi.binance.com";
  const out: Kline[] = [];
  let endTime: number | undefined;
  for (let guard = 0; guard < 4 && out.length < days; guard++) {
    const lim = Math.min(1000, days - out.length);
    const url = `${host}/fapi/v1/klines?symbol=${symbol}&interval=1d&limit=${lim}${endTime ? `&endTime=${endTime}` : ""}`;
    const res = await fetchBinance(url, { signal: AbortSignal.timeout(9000), cache: "no-store" });
    if (!res.ok) break;
    const raw = (await binanceJson<unknown[]>(res, host)).map(row);
    if (!raw.length) break;
    out.unshift(...raw);
    endTime = raw[0].t - 1;
    if (raw.length < lim) break; // het lich su (cap new listing)
  }
  return out;
}

// cache 30 phut — klines ngay new has gia tri 1 lan/ngay
let deepCache: { at: number; klines: Kline[] } | null = null;
const DEEP_TTL_MS = 30 * 60_000;

export async function deepDaily(symbol = "BTCUSDT"): Promise<Kline[]> {
  if (deepCache && Date.now() - deepCache.at < DEEP_TTL_MS) return deepCache.klines;
  const days = pval("CYCLE_DAYS", CYCLE_DAYS);
  try {
    const klines = await fetchDailyDeep(symbol, days);
    if (klines.length >= 60) {
      deepCache = { at: Date.now(), klines };
      return klines;
    }
  } catch {
    // mang/API hong → dung cache old if has
  }
  return deepCache?.klines ?? [];
}

// ─── composite verdict ────────────────────────────────────────────────────────

export interface VerdictFactor {
  key: string;
  /** giai thich ngan (EN — ngon ngu chinh of app) */
  text: string;
  /** lean −1..+1 (null = not du du lieu) */
  lean: number | null;
  weight: number;
}

export interface SessionVerdict {
  /** diem composite −100..+100 */
  score: number;
  call: "BULL" | "BEAR" | "NEUTRAL";
  /** 0..100 = |score| */
  confidence: number;
  /** nguong BULL/BEAR already dung (SESS_CALL_BAND) */
  band: number;
  factors: VerdictFactor[];
  targetSession: SessionKey | null;
  opensInMin: number | null;
  at: number;
}

export interface VerdictInputs {
  now: number;
  klines: Kline[];
  sessStats: SessionStat[];
  whale: WhaleDelta | null;
  daily: Kline[];
  pulse: MarketPulse | null;
  /** radar squeeze (OI + L/S + taker + funding) — null/undefined = not yet has
   *  → phieu liquidation current dong "unavailable" (lean null, nhu moi phieu
   *  thieu du lieu). Caller already fetch san (session-bcast) then truyen lai. */
  squeeze?: SqueezeReport | null;
}

/** HAM THUAN — moi phieu compute tu dau enter; test is voi du lieu tong hop. */
export function sessionVerdict(inp: VerdictInputs): SessionVerdict {
  const { klines, sessStats, whale, daily, pulse } = inp;
  const now = inp.now;
  const nx = nextSessionOpen(now);
  const lastClosed = klines.length - 2;
  const lastClose = klines[lastClosed]?.c ?? klines[klines.length - 1]?.c;
  const factors: VerdictFactor[] = [];
  const push = (key: string, weight: number, lean: number | null, text: string): void => {
    factors.push({ key, weight, lean, text });
  };

  // 1 + 2 — phien toi above cua book 1h/TF in progress xem
  const st = nx ? sessStats.find((s) => s.key === nx.key) : undefined;
  if (st?.bullPct != null) {
    const r = rel(st.candles, 150);
    push("session", 2, clamp1((st.bullPct - 50) / 20) * r, `Bull ${st.bullPct.toFixed(2)}% of ${nx!.key} candles (n=${st.candles}${r < 0.5 ? ", thin sample" : ""})`);
  } else {
    push("session", 2, null, "no session stat");
  }
  if (st?.driftPct != null) {
    push("drift", 1, clamp1(st.driftPct / 0.05) * rel(st.candles, 150), `mean drift ${st.driftPct >= 0 ? "+" : ""}${st.driftPct.toFixed(2)}% per candle`);
  } else {
    push("drift", 1, null, "no drift stat");
  }

  // 3 — regime: gia vs SMA200 khung in progress xem (cua book ≥100 klines new has y nghia)
  if (lastClose != null && lastClosed >= 99) {
    const w = Math.min(200, lastClosed);
    let sum = 0;
    for (let i = lastClosed - w + 1; i <= lastClosed; i++) sum += klines[i].c;
    const sma = sum / w;
    const dev = ((lastClose - sma) / sma) * 100;
    push("regime", 2, clamp1(dev / 1.5), `price ${dev >= 0 ? "+" : ""}${dev.toFixed(2)}% vs SMA200 (viewed TF)`);
  } else {
    push("regime", 2, null, "not enough candles for SMA200");
  }

  // 4 — momentum 24h theo thoi gian (correct moi TF)
  if (lastClose != null) {
    const cutoff = now - DAY_MS;
    let base: number | null = null;
    for (let i = lastClosed; i >= 0; i--) {
      if (klines[i].t <= cutoff) {
        base = klines[i].c;
        break;
      }
    }
    if (base != null && base > 0) {
      const ret = ((lastClose - base) / base) * 100;
      push("momentum", 1, clamp1(ret / 2.5), `24h change ${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`);
    } else {
      push("momentum", 1, null, "window shorter than 24h");
    }
  }

  // 5 + 6 — chu ky lich tu klines ngay (BTC — hieu ung lich is of ca thi truong)
  const cs: CycleStats | null = daily.length >= 60 ? cycleStats(daily) : null;
  if (cs && nx) {
    const target = now + nx.inMin * 60_000;
    const fc = cycleForecast(target, cs);
    const b = fc.dow;
    if (b.upPct != null) {
      push(
        "weekday",
        1.5,
        clamp1((b.upPct - 50) / 10) * rel(b.n, 200),
        `${DOW_EN[fc.dowIndex]} closes up ${b.upPct.toFixed(2)}% (n=${b.n} daily candles ≈ ${(cs.days / 365).toFixed(2)}y)`,
      );
    } else {
      push("weekday", 1.5, null, "no weekday stats");
    }
    const sp = fc.special;
    if (sp && sp.bucket.upPct != null && sp.bucket.n >= 30) {
      push("calendar", 0.5, clamp1((sp.bucket.upPct - 50) / 10) * rel(sp.bucket.n, 100), `${sp.label} window: ${sp.bucket.upPct.toFixed(2)}% up (n=${sp.bucket.n})`);
    } else {
      push("calendar", 0.5, null, "ordinary calendar day");
    }
  } else {
    push("weekday", 1.5, null, "no daily history");
    push("calendar", 0.5, null, "no daily history");
  }

  // 7 — taker delta so voi tong volume cua book
  if (whale && whale.n > 0 && lastClosed >= 0) {
    const from = Math.max(0, lastClosed - whale.n + 1);
    let vol = 0;
    for (let i = from; i <= lastClosed; i++) vol += klines[i].v;
    if (vol > 0) {
      const pct = (whale.net / vol) * 100;
      push("whale", 1.5, clamp1(pct / 3), `taker Δ ${fmtCompact(whale.net)} over ${whale.n} candles (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% of volume)`);
    } else {
      push("whale", 1.5, null, "no volume data");
    }
  } else {
    push("whale", 1.5, null, "no taker data");
  }

  // 8 — Fear & Greed: contrarian tai cuc tri
  const fg = pulse?.fearGreed?.now.value ?? null;
  if (fg != null) {
    const lean = fg <= 20 ? 1 : fg <= 32 ? 0.5 : fg >= 80 ? -1 : fg >= 68 ? -0.5 : 0;
    push("feargreed", 1, lean, `F&G ${fg} ${pulse?.fearGreed?.now.label ?? ""} — contrarian at extremes (buy fear / fade greed)`);
  } else {
    push("feargreed", 1, null, "F&G unavailable");
  }

  // 9 — derivatives: funding high + long chat choi → rui ro xa
  const d = pulse?.derivatives ?? null;
  if (d) {
    let l = 0;
    const parts: string[] = [];
    if (d.fundingRatePct != null) {
      l += -clamp1((d.fundingRatePct - 0.01) / 0.03);
      parts.push(`funding ${d.fundingRatePct >= 0 ? "+" : ""}${d.fundingRatePct.toFixed(2)}%`);
    }
    if (d.longAccountPct != null) {
      l += d.longAccountPct >= 68 ? -0.5 : d.longAccountPct <= 45 ? 0.5 : 0;
      parts.push(`${d.longAccountPct.toFixed(2)}%L / ${(100 - d.longAccountPct).toFixed(2)}%S`);
    }
    push("derivs", 1, clamp1(l / 2), `crowding: ${parts.join(" · ")} — crowded longs pay funding, often precede flushes`);
  } else {
    push("derivs", 1, null, "derivatives unavailable");
  }

  // 10 — liquidation cascade (0.2.69): radar squeeze up thanh phieu bau.
  // DUMP → lean am (dam dong long ket, cascade ban ep), PUMP → lean duong
  // (short squeeze dot shorts day gia up), CALM → lean 0 (has du lieu, not
  // has nhien lieu — pha loang phieu con lai ve neutral is correct nghia).
  // Trong so SESS_LIQ_WEIGHT (mac dinh 2.5 = phieu don large most) read pval
  // each lan compute → chinh above panel /ai has hieu luc tin session ke tiep.
  const sqz = inp.squeeze ?? null;
  const liqW = pval("SESS_LIQ_WEIGHT", SESS_LIQ_WEIGHT);
  if (sqz) {
    const r = sqz.risk;
    const dir = r.lean === "dump" ? -1 : r.lean === "pump" ? 1 : 0;
    const parts = [
      sqz.lsRatio != null ? `LS ${sqz.lsRatio.toFixed(2)}` : null,
      sqz.takerBuySell != null ? `taker ${sqz.takerBuySell.toFixed(2)}` : null,
      sqz.oiChgPct.h4 != null ? `OI 4h ${sqz.oiChgPct.h4 >= 0 ? "+" : ""}${sqz.oiChgPct.h4.toFixed(2)}%` : null,
      sqz.fundingRatePct != null ? `funding ${sqz.fundingRatePct >= 0 ? "+" : ""}${sqz.fundingRatePct.toFixed(2)}%/8h` : null,
    ].filter((x): x is string => x != null);
    push(
      "liquidation",
      liqW,
      (dir * r.score) / 100,
      `radar ${r.score}/100 ${r.lean.toUpperCase()}${parts.length > 0 ? ` — ${parts.join(" · ")}` : ""}`,
    );
  } else {
    push("liquidation", liqW, null, "squeeze radar unavailable");
  }

  // ── tong phieu ──
  let ws = 0;
  let acc = 0;
  for (const f of factors) {
    if (f.lean == null) continue;
    acc += f.lean * f.weight;
    ws += f.weight;
  }
  const score = ws > 0 ? Math.round((acc / ws) * 100) : 0;
  const band = Math.max(10, Math.min(45, pval("SESS_CALL_BAND", SESS_CALL_BAND)));
  return {
    score,
    call: score >= band ? "BULL" : score <= -band ? "BEAR" : "NEUTRAL",
    confidence: Math.abs(score),
    band,
    factors,
    targetSession: nx?.key ?? null,
    opensInMin: nx?.inMin ?? null,
    at: now,
  };
}

/** Be mat cho /api/view + session-broadcast: tu nap daily sau + market pulse
 *  + radar squeeze (when caller not yet truyen). Moi nguon fail-soft rieng. */
export async function buildSessionVerdict(inp: {
  symbol: string;
  klines: Kline[];
  sessStats: SessionStat[];
  whale: WhaleDelta | null;
  daily?: Kline[] | null;
  /** caller already fetch radar (session-bcast dung chung cho dong ⛓) — not
   *  truyen then tu fetch theo inp.symbol (cache 3 phut of squeeze.ts). */
  squeeze?: SqueezeReport | null;
}): Promise<SessionVerdict | null> {
  try {
    const [daily, pulse, sq] = await Promise.all([
      inp.daily && inp.daily.length >= 60 ? Promise.resolve(inp.daily) : deepDaily("BTCUSDT"),
      getMarketPulse().catch(() => null),
      inp.squeeze !== undefined ? Promise.resolve(inp.squeeze) : getSqueezeReport(inp.symbol).catch(() => null),
    ]);
    return sessionVerdict({ now: Date.now(), klines: inp.klines, sessStats: inp.sessStats, whale: inp.whale, daily, pulse, squeeze: sq });
  } catch {
    return null; // fail-soft — panel still hien thi thong ke don nhu old
  }
}

/** 4 phieu manh most theo |lean×w| — dung cho tin Telegram gon. */
export function topFactorLine(v: SessionVerdict): string {
  const arr = v.factors.filter((f) => f.lean != null && Math.abs(f.lean) >= 0.1);
  arr.sort((a, b) => Math.abs(b.lean! * b.weight) - Math.abs(a.lean! * a.weight));
  return arr
    .slice(0, 10)
    .map((f) => `${f.key} ${f.lean! > 0 ? "▲" : "▼"}${Math.abs(f.lean!).toFixed(2)}`)
    .join(" · ");
}
