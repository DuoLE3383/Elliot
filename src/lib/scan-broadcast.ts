// ─── Scan broadcast — "TOP coin tiem nang" Telegram template ─────────────────
// Rebuilds the scan message in the user's favourite signal-bot format:
//
//   🏆 PEPE ENA — TOP 2 COIN TIEM NANG NHAT
//   ⏰ 20h34 29/10/2026 │ Lan #6689
//   📋 Vol≥$7M │ PL1≥5%
//
//   ✅ PEPE/USDT 1h │ Score: 60.8 (61%) │ BUY ⚡NEW
//   ────────────────────────────
//   💰 Last price : …
//   … (Support/Res, Volume 24h, R:R, ATR %, PL1 %, Buy pressure)
//   📡 Technical signals: (EMA stack, RSI zone, MACD momentum, ap luc)
//   💡 Trade idea: (Entry range, SL, TP1, TP2)
//
//   ═════════════════════════════════
//   📊 Tong: 2 coins reach tieu chi
//   ⏱ Quet lai after 5 phut
//
// The message is ALWAYS Vietnamese (it mirrors the user's reference template).
// Data sources: the ranked scan rows (per symbol×TF) + a fresh 1h kline fetch
// per candidate for 24h volume / taker-buy pressure + the winning-interval
// klines for EMA/RSI/MACD/S&R. Filters: 24h quote volume ≥ $7M, PL1 (TP1 %)
// ≥ 5, one best combo per symbol, at most TOP_N coins per message.
//
// SERVER-SIDE since the backend-engine refactor: the broadcast runs in the
// Node scheduler (src/lib/engine.ts), klines come straight from Binance via
// klines-direct (no HTTP self-call), the counter/seen state lives in
// $DATA_DIR/scan-bcast.json (localStorage is a browser thing), and the clock
// is Asia/Ho_Chi_Minh — the channel's timezone.

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { dataFile } from "./data-dir";
import { EMA_FAST, atr, ema, macd, rsi } from "./indicators";
import { fetchKlinesDirect } from "./klines-direct";
import { fmtPrice, symbolLabel } from "./i18n";
import type { ScanRow } from "./autotrade";
import type { Kline, Ticker } from "./types";
import {
  BCAST_AUC_MIN,
  BCAST_ACC_MIN,
  BCAST_PL1_MIN,
  BCAST_REPEAT_MS,
  BCAST_SCORE_MIN,
  BCAST_TOP_N,
  BCAST_VOL_MIN,
  gateRow,
  passesCoherence,
  type QualSp,
} from "./bcast-gate";
import { SCAN_DIGEST_POOL, SCAN_DIGEST_TOP_N, pval } from "./params";
import { getMarketPulse } from "./market-pulse";

// MOT thuat toan gate live o ./bcast-gate — re-export to cho old (test, panel)
// still import tu here is that not tao ban why thuat toan.
export {
  BCAST_VOL_MIN,
  BCAST_PL1_MIN,
  BCAST_TOP_N,
  BCAST_SCORE_MIN,
  BCAST_AUC_MIN,
  BCAST_ACC_MIN,
  BCAST_REPEAT_MS,
  PRESSURE_FLOOR_LONG,
  PRESSURE_CAP_SHORT,
  bcastRepeatLeftMs,
  gateRow,
  passesCoherence,
} from "./bcast-gate";
export type { CoherenceInput } from "./bcast-gate";

const CANDIDATE_POOL = 8; // ranked rows inspected before giving up on filters

const HR_LINE = "─────────────────";
const HEAVY_LINE = "═══════════════";
// (escHtml already skip 0.2.45 — tin quet not con nhung ly do block tu du lieu dong)

export interface BcastState {
  /** message counter — "Lan #N" */
  n: number;
  /** `${symbol}-${interval}` keys already broadcast → ⚡NEW tagging */
  seen: Record<string, number>;
  /** symbol → epoch-ms of its last broadcast, ANY interval — re-broadcast cooldown */
  lastB: Record<string, number>;
  /** epoch-ms of lan gui tin "QUET LENH · TOP 10" gan most (0.2.35) */
  scan10?: number;
}

export const BCAST_LS_KEY = "utp.bcast";

// state file — same shape the browser localStorage used, now server-persisted
const STATE_FILE = dataFile("scan-bcast.json");

export function loadBcastState(): BcastState {
  try {
    const raw = readFileSync(STATE_FILE, "utf8");
    if (!raw) return { n: 0, seen: {}, lastB: {} };
    const p = JSON.parse(raw) as Partial<BcastState>;
    return {
      n: typeof p.n === "number" && p.n >= 0 ? Math.floor(p.n) : 0,
      seen: p.seen && typeof p.seen === "object" ? p.seen : {},
      lastB: p.lastB && typeof p.lastB === "object" ? p.lastB : {},
      scan10: typeof p.scan10 === "number" && p.scan10 >= 0 ? p.scan10 : 0,
    };
  } catch {
    return { n: 0, seen: {}, lastB: {} };
  }
}

export function saveBcastState(st: BcastState): void {
  try {
    // keep both maps bounded — only the last 400 keys matter
    const seen = Object.entries(st.seen).sort((a, b) => b[1] - a[1]).slice(0, 400);
    const lastB = Object.entries(st.lastB).sort((a, b) => b[1] - a[1]).slice(0, 400);
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    writeFileSync(
      STATE_FILE,
      JSON.stringify({
        n: st.n,
        seen: Object.fromEntries(seen),
        lastB: Object.fromEntries(lastB),
        scan10: st.scan10 ?? 0,
      }),
      "utf8",
    );
  } catch {
    // unwritable DATA_DIR — counters live for this process only
  }
}

/** Ms left before a symbol may be re-broadcast (0 = allowed now). */
// (moved to bcast-gate.ts — re-exported above)

interface CoinTech {
  row: ScanRow;
  price: number;
  support: number;
  resistance: number;
  vol24h: number; // quote-USDT
  volRatio: number; // vs the 10-day mean 24h volume
  buyPressure: number; // 0..100 taker-buy share of the last 24h
  atrPct: number; // ATR14 / price × 100 on the winning interval
  ema: EmaRead;
  rsiVal: number;
  rsiTxt: string;
  macd: MacdRead;
  isNew: boolean;
}

const lastClosed = (k: Kline[]): Kline => k[Math.max(0, k.length - 2)];

export interface EmaRead {
  txt: string;
  /** direction of the stack: "up" | "down" | "flat" */
  kind: "up" | "down" | "flat";
  /** true only for the full 9>21>89 (or <) stack — a strong, established trend */
  strong: boolean;
}

export function emaStackRead(k: Kline[]): EmaRead {
  const e9 = ema(k, 9);
  const e21 = ema(k, 21);
  const e89 = ema(k, EMA_FAST);
  const i = k.length - 2;
  const a = e9[i];
  const b = e21[i];
  const c = e89[i];
  if (a == null || b == null || c == null) return { txt: "EMA insufficient data", kind: "flat", strong: false };
  // &lt;/&gt; entities — this text is embedded in HTML parse_mode messages
  // (raw "<21<89" made Telegram reject the whole message: "Unsupported start tag")
  if (a > b && b > c) return { txt: "📈 EMA9&gt;21&gt;89 (strong uptrend)", kind: "up", strong: true };
  if (a < b && b < c) return { txt: "📉 EMA9&lt;21&lt;89 (strong downtrend)", kind: "down", strong: true };
  if (a > b) return { txt: "📈 EMA9&gt;21 (weak uptrend)", kind: "up", strong: false };
  if (a < b) return { txt: "📉 EMA9&lt;21 (weak downtrend)", kind: "down", strong: false };
  return { txt: "➡️ EMA flat", kind: "flat", strong: false };
}

export interface MacdRead {
  txt: string;
  /** histogram side: "buy" | "sell" | "flat" */
  dir: "buy" | "sell" | "flat";
  /** |hist| is growing — momentum is accelerating in `dir` */
  rising: boolean;
}

function macdRead(k: Kline[]): MacdRead {
  const { hist } = macd(k);
  const i = k.length - 2;
  const h = hist[i];
  const hp = hist[i - 1];
  if (h == null) return { txt: "MACD insufficient data", dir: "flat", rising: false };
  const rising = hp != null && Math.abs(h) > Math.abs(hp);
  if (h > 0) return { txt: `MACD ↑ Momentum Buy ${rising ? "rising" : "fading"}`, dir: "buy", rising };
  if (h < 0) return { txt: `MACD ↓ Momentum Sell ${rising ? "rising" : "fading"}`, dir: "sell", rising };
  return { txt: "MACD neutral", dir: "flat", rising: false };
}

// passesCoherence — moved to bcast-gate.ts (re-exported above)

function rsiZoneTxt(v: number): string {
  if (v <= 30) return `${v.toFixed(2)} (oversold)`;
  if (v < 45) return `${v.toFixed(2)} (buy zone)`;
  if (v <= 55) return `${v.toFixed(2)} (neutral)`;
  if (v < 70) return `${v.toFixed(2)} (sell zone)`;
  return `${v.toFixed(2)} (overbought)`;
}

/** 24h quote volume, its ratio to the 10-day mean, and taker-buy pressure. */
function dayStats(hourly: Kline[]): { vol24h: number; volRatio: number; buyPressure: number } {
  const n = hourly.length;
  const quote = (k: Kline) => k.v * k.c;
  let vol24 = 0;
  for (let i = Math.max(0, n - 24); i < n; i++) vol24 += quote(hourly[i]);
  const win = Math.min(n, 240); // last 10 days of 1h candles
  let vol10d = 0;
  for (let i = Math.max(0, n - win); i < n; i++) vol10d += quote(hourly[i]);
  const days = win / 24;
  const mean = days > 0 ? vol10d / days : 0;
  let tb = 0;
  let tot = 0;
  for (let i = Math.max(0, n - 24); i < n; i++) {
    tb += hourly[i].tb ?? 0;
    tot += hourly[i].v;
  }
  return {
    vol24h: vol24,
    volRatio: mean > 0 ? vol24 / mean : 1,
    buyPressure: tot > 0 ? (tb / tot) * 100 : 50,
  };
}

function srLevels(k: Kline[]): { support: number; resistance: number } {
  const win = k.slice(Math.max(0, k.length - 96), k.length - 1); // last ~4 days, closed bars
  let support = Infinity;
  let resistance = 0;
  for (const b of win) {
    if (b.l < support) support = b.l;
    if (b.h > resistance) resistance = b.h;
  }
  if (!Number.isFinite(support)) support = k[k.length - 1].c;
  if (resistance <= 0) resistance = k[k.length - 1].c;
  return { support, resistance };
}

function pressureLine(p: number): string | null {
  if (p >= 70) return `💪 Strong buy pressure ${p.toFixed(2)}%`;
  if (p >= 60) return `💪 Moderate buy pressure ${p.toFixed(2)}%`;
  if (p <= 30) return `💪 Strong sell pressure ${(100 - p).toFixed(2)}%`;
  if (p <= 40) return `💪 Moderate sell pressure ${(100 - p).toFixed(2)}%`;
  return null; // neutral — the reference template omits it too
}

const sideWord = (bias: string): string => (bias === "SHORT" ? "Sell" : "Long");
const sideTag = (bias: string): string => (bias === "SHORT" ? "SELL 🔴" : "BUY 🟢");

async function enrich(row: ScanRow, tickers: Record<string, Ticker>, seen: Record<string, number>): Promise<CoinTech | null> {
  try {
    const [tfKlines, hourly] = await Promise.all([
      fetchKlinesDirect(row.symbol, row.interval),
      fetchKlinesDirect(row.symbol, "1h"),
    ]);
    if (tfKlines.length < 60 || hourly.length < 48) return null;
    const { vol24h, volRatio, buyPressure } = dayStats(hourly);
    if (vol24h < pval("BCAST_VOL_MIN", BCAST_VOL_MIN)) return null;
    const tickerPrice = tickers[row.symbol]?.price ?? 0;
    const price = tickerPrice > 0 ? tickerPrice : lastClosed(tfKlines).c;
    const { support, resistance } = srLevels(tfKlines);
    const rsiArr = rsi(tfKlines, 14);
    const rsiVal = rsiArr[tfKlines.length - 2] ?? 50;
    const atrArr = atr(tfKlines, 14);
    const atrVal = atrArr[tfKlines.length - 2] ?? 0;
    return {
      row,
      price,
      support,
      resistance,
      vol24h,
      volRatio,
      buyPressure,
      atrPct: price > 0 ? (atrVal / price) * 100 : 0,
      ema: emaStackRead(tfKlines),
      rsiVal,
      rsiTxt: rsiZoneTxt(rsiVal),
      macd: macdRead(tfKlines),
      isNew: seen[`${row.symbol}-${row.interval}`] == null,
    };
  } catch {
    return null; // fetch failed → next candidate
  }
}

function coinBlock(c: CoinTech): string[] {
  const { row } = c;
  const long = row.bias !== "SHORT";
  const entryLo = long ? c.price : c.price * (1 - 0.003);
  const entryHi = long ? c.price * (1 + 0.003) : c.price;
  const slPrice = long ? c.price * (1 - row.slPct / 100) : c.price * (1 + row.slPct / 100);
  const tp1Price = long ? c.price * (1 + row.tpPct / 100) : c.price * (1 - row.tpPct / 100);
  // TP2 = the natural next level: the opposite S/R when it's beyond TP1…
  const srForSide = long ? c.resistance : c.support;
  const srBeyond = long ? srForSide > tp1Price : srForSide < tp1Price && srForSide > 0;
  // …otherwise project 2× the ATR-scaled TP distance
  const tp2Price = srBeyond ? srForSide : long ? c.price * (1 + (2 * row.tpPct) / 100) : c.price * (1 - (2 * row.tpPct) / 100);
  const tp2Label = srBeyond ? (long ? "resistance" : "support") : "extended";
  const rr = row.slPct > 0 ? row.tpPct / row.slPct : 0;
  const lines = [
     HR_LINE,
    `${sideTag(row.bias)} <b>${row.symbol}</b> ${row.interval} │ Score: <b>${row.score.toFixed(2)}</b> (${Math.round(row.score)}%) │ ${c.isNew ? " ⚡ NEW" : ""}\n`,
    `💰 Last price : <b>$${fmtPrice(c.price)}</b>`,
    `📈 Support/Res    : $${fmtPrice(c.support)} / $${fmtPrice(c.resistance)}`,
    `📊 Volume 24h   : $${(c.vol24h / 1e6).toFixed(2)}M (${c.volRatio.toFixed(2)}x TB)`,
    `⚖️ Risk:Reward  : 1:${rr.toFixed(2)}`,
    `🌊 ATR %        : ${c.atrPct.toFixed(2)}%`,
    `🎯 PL1 %        : ${row.tpPct.toFixed(2)}%`,
    `💪 Buy pressure   : ${c.buyPressure.toFixed(2)}%`,
    "",
    `📡 <b>Technical signals:</b>`,
    `  • ${c.ema.txt}`,
    `  • RSI=${c.rsiTxt}`,
    `  • ${c.macd.txt}`,
  ];
  const pLine = pressureLine(c.buyPressure);
  if (pLine) lines.push(`  • ${pLine}`);
  lines.push(
    "",
    `💡 <b>Trade idea:</b>`,
    `  🎯 Entry (${sideWord(row.bias)}): $${fmtPrice(entryLo)} - $${fmtPrice(entryHi)}`,
    `  🛡️ SL: $${fmtPrice(slPrice)} (${long ? "-" : "+"}${row.slPct.toFixed(2)}%)`,
    `  🏆 TP1: $${fmtPrice(tp1Price)} (${long ? "+" : "-"}${row.tpPct.toFixed(2)}%)`,
    `  🏆 TP2: $${fmtPrice(tp2Price)} (${tp2Label})`,
    `<i>Not investment advice. You are solely responsible for your decisions.</i>`,
  );
  return lines;
}

/** Phan quyet gate cho MOT combo quet — upsert enter bang BcastVerdict (custom.db)
 *  and current thang above panel; Telegram only dang combo verdict "pass". */
export interface BcastVerdictRow {
  symbol: string;
  interval: string;
  side: string;
  score: number;
  auc: number;
  acc: number;
  verdict: "pass" | "reject";
  reason: string;
}

/**
 * Build the whole broadcast message. Returns `text: null` when nothing passes
 * the filters (no message is sent rather than spamming an empty one) — but
 * `verdicts` LUON day du cho moi combo dau enter: here is phan quyet of thuat
 * toan gate duy most (bcast-gate.gateRow) that panel read lai qua DB.
 */
export async function buildTopCoinsMessage(
  rows: ScanRow[],
  tickers: Record<string, Ticker>,
  state: BcastState,
  uniSyms?: Set<string>,
  /** nguong chat luong chung tu cfg — not truyen → BCAST_* mac dinh */
  sp?: QualSp,
): Promise<{ text: string | null; picked: ScanRow[]; verdicts: BcastVerdictRow[] }> {
  const spEff = sp ?? { score: BCAST_SCORE_MIN, auc: BCAST_AUC_MIN, acc: BCAST_ACC_MIN };
  const nowMs = Date.now();
  // ── MOT lan cham duy most bang gateRow cho TAT CA combo ──────────────────
  const verdicts: BcastVerdictRow[] = rows.map((r) => {
    const g = gateRow(r, {
      now: nowMs,
      lastB: state.lastB,
      uniSyms,
      tickerVol: tickers[r.symbol]?.quoteVolume,
      sp,
    });
    return {
      symbol: r.symbol,
      interval: r.interval,
      side: r.bias,
      score: r.score,
      auc: r.auc,
      acc: r.acc,
      verdict: g.pass ? "pass" : "reject",
      reason: g.reason,
    };
  });

  // best combo per symbol among the PASSERS (rows arrive ranked by score)
  const seenSym = new Set<string>();
  const candidates: ScanRow[] = [];
  for (let i = 0; i < rows.length && candidates.length < CANDIDATE_POOL; i++) {
    if (verdicts[i].verdict !== "pass") continue;
    if (seenSym.has(rows[i].symbol)) continue;
    seenSym.add(rows[i].symbol);
    candidates.push(rows[i]);
  }

  const picked: CoinTech[] = [];
  for (const cand of candidates) {
    const c = await enrich(cand, tickers, state.seen);
    if (c) {
      const contra = passesCoherence({
        long: cand.bias !== "SHORT",
        emaKind: c.ema.kind,
        emaStrong: c.ema.strong,
        macdDir: c.macd.dir,
        buyPressure: c.buyPressure,
      });
      if (contra) {
        console.info(`[bcast] ${cand.symbol} ${cand.interval} type: ${contra}`);
        // cap nhat phan quyet — coherence is mot phan of CUNG thuat toan
        const vd = verdicts.find((x) => x.symbol === cand.symbol && x.interval === cand.interval);
        if (vd) {
          vd.verdict = "reject";
          vd.reason = contra;
        }
        continue; // tin hieu tu mau thuan — thu combo ke tiep
      }
      picked.push(c);
    }
    if (picked.length >= pval("BCAST_TOP_N", BCAST_TOP_N)) break;
  }
  if (picked.length === 0) return { text: null, picked: [], verdicts };

  // clock in the CHANNEL's timezone — the server runs UTC, the reader is VN
  const now = new Date();
  const vn = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const vnDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const [hm, dmy] = [vn.format(now), vnDate.format(now)]; // hm = "HH:MM", dmy = "dd/mm/yyyy"
  const hh = hm.slice(0, 2);
  const mm = hm.slice(3, 5);
  const [dd, mo, yyyy] = dmy.split("/");
  const dateStr = `${dd}/${mo}/${yyyy}`;
  const names = picked.map((c) => symbolLabel(c.row.symbol)).join(" ");

  const volMinEff = pval("BCAST_VOL_MIN", BCAST_VOL_MIN);
  const pl1Eff = pval("BCAST_PL1_MIN", BCAST_PL1_MIN);
  const repeatEff = pval("BCAST_REPEAT_MS", BCAST_REPEAT_MS);
  const out: string[] = [
    `============================`,
    `🏆 <b>${names} </b> — TOP ${picked.length} MOST PROMISING COINS`,
    `⏰ ${hh}h${mm} ${dateStr} │ Round #${state.n + 1}`,
    `📋 Vol ≥ $${(volMinEff / 1e6).toFixed(2)}M │ PL1 ≥ ${pl1Eff}% │ Score ≥ ${spEff.score} │ AUC ≥ ${spEff.auc} │ ACC ≥ ${spEff.acc}% │ Repeat ≥ ${Math.round(repeatEff / 3_600_000)}h`,
    `Data: ${CANDIDATE_POOL} best combos out of ${rows.length} scanned combos`,
  ];
  for (const c of picked) out.push(...coinBlock(c), "");
  // PHAN QUYET DAY DU ca when has tin — before here tra `verdicts: []` khien
  // broadcastTick (tick 5 phut) not persist is pass verdict enter bang
  // BcastVerdict: Telegram dang "PASSED THE GATE" but panel web dem thieu,
  // `at` of pass not is refresh. Coherence-reject already mutate in mang
  // o above should mang this luon is phan quyet cuoi same of tick.
  out.push(HEAVY_LINE, `📊 Total: ${picked.length} coins passed the criteria`, `⏱ Next scan in 5 minutes`);
  return { text: out.join("\n"), picked: picked.map((c) => c.row), verdicts };
}

// ─── Scan digest — tin "QUET LENH" 8 gio/lan (0.2.35, khoet gon 0.2.45) ─────
// 0.2.35: tin tong hop 8h/lan — 10 combo tot most theo diem model KE CA not yet
// reach cong (kem ly do block). 0.2.45 theo yeu cau "diem below diem cai dat then
// khoi post cho do spam — post nhung thu need thiet thoi nhu thong tin thi
// truong, tinh hinh phien": tin CHI liet ke combo DAT CONG (🚀 + SL/TP);
// 0 combo reach → KHONG gui gi ca (verdict still write du bang BcastVerdict cho
// panel web). Day tin them 1 dong thong tin thi truong (F&G · BTC.D ·
// funding · long/short) tu market-pulse (0.2.43) — fail-soft, error nguon outside
// not can tin quet.

/** F&G label for the market footer line — English is the app's main language. */
const FG_VN: Record<string, string> = {
  "Extreme Fear": "Extreme Fear",
  Fear: "Fear",
  Neutral: "Neutral",
  Greed: "Greed",
  "Extreme Greed": "Extreme Greed",
};

/** 1 dong "🌡 Thi truong: …" — F&G · BTC.D · funding · long/short. */
async function marketPulseLine(): Promise<string | null> {
  try {
    const mp = await getMarketPulse();
    const parts: string[] = [];
    if (mp.fearGreed) {
      parts.push(`F&G ${mp.fearGreed.now.value} (${FG_VN[mp.fearGreed.now.label] ?? mp.fearGreed.now.label})`);
    }
    if (mp.global?.btcDominance != null) parts.push(`BTC.D ${mp.global.btcDominance.toFixed(2)}%`);
    if (mp.derivatives?.fundingRatePct != null) {
      const f = mp.derivatives.fundingRatePct;
      parts.push(`Funding ${f >= 0 ? "+" : ""}${f.toFixed(2)}%`);
    }
    if (mp.derivatives?.longAccountPct != null) {
      const l = mp.derivatives.longAccountPct;
      parts.push(`L/S ${l.toFixed(2)}/${(100 - l).toFixed(2)}`);
    }
    if (parts.length === 0) return null;
    return `🌡 <b>Market:</b> ${parts.join(" · ")}`;
  } catch {
    return null; // nguon outside dead — tin quet still gui, only thieu dong this
  }
}

export async function buildScanTop10Message(
  rows: ScanRow[],
  tickers: Record<string, Ticker>,
  state: BcastState,
  uniSyms?: Set<string>,
  sp?: QualSp,
): Promise<{ text: string | null; picked: ScanRow[]; verdicts: BcastVerdictRow[] }> {
  const spEff = sp ?? { score: BCAST_SCORE_MIN, auc: BCAST_AUC_MIN, acc: BCAST_ACC_MIN };
  const nowMs = Date.now();
  // MOT lan cham duy most bang gateRow cho TAT CA combo — same thuat toan
  const verdicts: BcastVerdictRow[] = rows.map((r) => {
    const g = gateRow(r, {
      now: nowMs,
      lastB: state.lastB,
      uniSyms,
      tickerVol: tickers[r.symbol]?.quoteVolume,
      sp,
    });
    return {
      symbol: r.symbol,
      interval: r.interval,
      side: r.bias,
      score: r.score,
      auc: r.auc,
      acc: r.acc,
      verdict: g.pass ? "pass" : "reject",
      reason: g.reason,
    };
  });

  // pool: CHI combo DAT CONG (0.2.45 — combo is block not enter tin nua), each
  // symbol mot combo, diem decrease dan, toi da SCAN_DIGEST_POOL to lam giau
  const seenSym = new Set<string>();
  const candidates: ScanRow[] = [];
  for (const r of [...rows].sort((a, b) => b.score - a.score)) {
    const vd = verdicts.find((x) => x.symbol === r.symbol && x.interval === r.interval);
    if (vd?.verdict !== "pass") continue;
    if (seenSym.has(r.symbol)) continue;
    seenSym.add(r.symbol);
    candidates.push(r);
    if (candidates.length >= SCAN_DIGEST_POOL) break;
  }

  const enriched: CoinTech[] = [];
  for (const cand of candidates) {
    const c = await enrich(cand, tickers, state.seen);
    if (!c) continue; // vol/fetch hong — skip khoi tin (verdict giu nhu buildTopCoinsMessage)
    const vd = verdicts.find((x) => x.symbol === cand.symbol && x.interval === cand.interval);
    const contra = passesCoherence({
      long: cand.bias !== "SHORT",
      emaKind: c.ema.kind,
      emaStrong: c.ema.strong,
      macdDir: c.macd.dir,
      buyPressure: c.buyPressure,
    });
    if (contra && vd) {
      vd.verdict = "reject";
      vd.reason = contra;
      continue; // tu mau thuan → thanh reject — not liet ke
    }
    enriched.push(c);
    if (enriched.length >= pval("SCAN_DIGEST_TOP_N", SCAN_DIGEST_TOP_N)) break;
  }
  // 0 combo reach cong after enrich → KHONG gui tin (do spam — 0.2.45);
  // verdict already day du o above, engine still write DB cho panel before when check text.
  if (enriched.length === 0) return { text: null, picked: [], verdicts };

  // clock in the CHANNEL's timezone — the server runs UTC, the reader is VN
  const now = new Date();
  const vn = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const vnDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const [hm, dmy] = [vn.format(now), vnDate.format(now)];
  const [dd, mo, yyyy] = dmy.split("/");
  const nPass = verdicts.filter((v) => v.verdict === "pass").length;

  const out: string[] = [
    `🔍 <b>SCAN · ${enriched.length} COINS PASSED THE GATE</b> (by model score)`,
    `⏰ ${hm} ${dd}/${mo}/${yyyy} │ Round #${state.n + 1} │ <b>${nPass}/${rows.length}</b> combos passed`,
    `📋 Gate: Score ≥ ${spEff.score} │ AUC ≥ ${spEff.auc} │ ACC ≥ ${spEff.acc}% — only gate-passing combos are listed (reject reasons on the web panel)`,
  ];
  enriched.forEach((c, i) => {
    const { row } = c;
    const long = row.bias !== "SHORT";
    const pTxt = long ? `${(row.prob * 100).toFixed(2)}% up` : `${((1 - row.prob) * 100).toFixed(2)}% down`;
    const slPx = long ? c.price * (1 - row.slPct / 100) : c.price * (1 + row.slPct / 100);
    const tpPx = long ? c.price * (1 + row.tpPct / 100) : c.price * (1 - row.tpPct / 100);
    out.push(
      `${HR_LINE}`,
      `${i + 1}. ${sideTag(row.bias)} <b>${row.symbol}</b> ${row.interval} │ Score <b>${row.score.toFixed(2)}</b> · AUC ${row.auc.toFixed(2)} · ACC ${row.acc.toFixed(2)}% · Prob ${pTxt}`,
      `   💰 $${fmtPrice(c.price)} · 24h ${c.vol24h >= 1e6 ? `$${(c.vol24h / 1e6).toFixed(2)}M` : fmtPrice(c.vol24h)} · RSI ${c.rsiVal.toFixed(2)} · ATR ${c.atrPct.toFixed(2)}%${c.isNew ? " · ⚡NEW" : ""}`,
      `   🚀 <b>PASSED THE GATE</b> — SL $${fmtPrice(slPx)} (${row.slPct.toFixed(2)}%) · TP1 $${fmtPrice(tpPx)} (+${row.tpPct.toFixed(2)}%)`,
    );
  });
  out.push(HEAVY_LINE);
  const pulse = await marketPulseLine();
  if (pulse) out.push(pulse);
  out.push(
    `⏱ Digest every 8 hours · sent only when at least one combo passes the gate · engine scans + scores every 5 min (web panel)`,
    `<i>Not investment advice. You are solely responsible for your decisions.</i>`,
  );
  return { text: out.join("\n"), picked: enriched.map((c) => c.row), verdicts };
}
