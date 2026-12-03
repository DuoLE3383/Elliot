// liquid-gate — SHORT structure gate, mirror of wyckoffLongGate (LONG).
// XOR rule with Wyckoff: exactly one gate passes = approve in that direction.
// LONG: approve only if Wyckoff pass AND Liquid fail.
// SHORT: approve only if Liquid pass AND Wyckoff fail.
// Both fail = reject (no structure). Both pass = reject (contradiction).
import { fetchKlinesDirect } from "./klines-direct";
import { gateLiquidForLong } from "./liquid-engine";
import { breadthPct, breadthPctForTf, type WyckoffRange } from "./wyckoff-gate";
import type { Kline } from "./types";

const DAY_MS = 86_400_000;

export interface LiquidVerdict {
  ok: boolean;
  side: "SHORT";
  symbol: string;
  reason: string;
  trigger: "upthrust" | "distribution" | "none";
  range: WyckoffRange | null;
  breadth: number | null;
  regime: "RISK_ON" | "RISK_OFF" | "unknown";
  suggestedStopPct: number | null;
  failOpen: boolean;
}


export async function liquidShortGate(symbol: string, universe: string[], interval = "1d"): Promise<LiquidVerdict> {
  const sym = symbol.toUpperCase();
  const base: Omit<LiquidVerdict, "ok" | "reason" | "trigger" | "range" | "breadth" | "regime" | "suggestedStopPct" | "failOpen"> = { side: "SHORT", symbol: sym };
  try {
    const now = Date.now();
    const tfMs: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };
    const intervalMs = tfMs[interval] ?? 86_400_000;
    const raw = await fetchKlinesDirect(sym, interval, 250);
    const d = raw.filter((k) => k.t + intervalMs <= now);
    if (d.length < 220) {
      return { ...base, ok: false, reason: `wait for data: only ${d.length} closed ${interval} candles (need 220)`, trigger: "none", range: null, breadth: null, regime: "unknown", suggestedStopPct: null, failOpen: false };
    }
    const br = await breadthPct(universe).catch(() => null);
    const breadth = br ? br.pct : null;
    if (breadth === null) {
      return { ...base, ok: false, reason: "wait for data: breadth unavailable", trigger: "none", range: null, breadth: null, regime: "unknown", suggestedStopPct: null, failOpen: false };
    }
    // Breadth intraday + BTC trend — block SHORT 1h/4h when thi truong in progress increase, du breadth 1d con low
    const breadthTf = interval !== "1d" ? (await breadthPctForTf(universe, interval).catch(() => null))?.pct ?? null : null;
    let btcUp = false;
    try {
      const btc = await fetchKlinesDirect("BTCUSDT", "1h", 25);
      const closedBtc = btc.filter((k) => k.t + 3_600_000 <= Date.now());
      if (closedBtc.length >= 20) {
        const bc = closedBtc.map((k) => Number((k as any)?.close ?? (k as any)?.c ?? 0));
        const ma20 = bc.slice(-20).reduce((s, x) => s + x, 0) / 20;
        btcUp = bc[bc.length - 1] > ma20;
      }
    } catch {}
    // Single source: gateLiquidForLong -> decideLiquidShort. pass = clean for LONG, !pass = D distribution present.
    const g = gateLiquidForLong(d, breadth, interval, breadthTf, btcUp);
    const regime = breadth >= 60 || (breadthTf !== null && breadthTf >= 60) || btcUp ? "RISK_ON" : "RISK_OFF";
    if (g.pass) return { ...base, ok: false, reason: g.reason, trigger: "none", range: null, breadth, regime, suggestedStopPct: null, failOpen: false };
    return { ...base, ok: true, reason: g.reason, trigger: "distribution", range: null, breadth, regime, suggestedStopPct: null, failOpen: false };
  } catch (e) {
    return { ...base, ok: false, reason: `wait for data: liquid gate error ${e instanceof Error ? e.message : String(e)}`, trigger: "none", range: null, breadth: null, regime: "unknown", suggestedStopPct: null, failOpen: false };
  }
}

export function liquidXorDecision(wyOk: boolean, liqOk: boolean, side: "LONG" | "SHORT", wyFailOpen = false, liqFailOpen = false): { approve: boolean; reason: string } {
  // FAIL-OPEN = khong co signal that, khong duoc tinh la pass cho XOR.
  // Wyckoff/Liquid tra ok:true + failOpen:true when thieu nen / loi doc data.
  // Neu tinh fail-open la pass thi XOR se thay both-pass gia -> chan oan lenh dung.
  const wy = wyOk && !wyFailOpen;
  const liq = liqOk && !liqFailOpen;
  if (side === "LONG") {
    if (wy && !liq) return { approve: true, reason: "XOR PASS LONG: Wyckoff pass, Liquid fail" };
    if (!wy && liq) return { approve: false, reason: "XOR BLOCK LONG: Liquid pass means SHORT structure, contradicts LONG" };
    if (!wy && !liq) return { approve: false, reason: "XOR BLOCK LONG: both fail, no structure" };
    return { approve: false, reason: "XOR BLOCK LONG: both pass, contradiction" };
  }
  if (liq && !wy) return { approve: true, reason: "XOR PASS SHORT: Liquid pass, Wyckoff fail" };
  if (wy && !liq) return { approve: false, reason: "XOR BLOCK SHORT: Wyckoff pass means LONG structure, contradicts SHORT" };
  if (!wy && !liq) return { approve: false, reason: "XOR BLOCK SHORT: both fail, no structure" };
  return { approve: false, reason: "XOR BLOCK SHORT: both pass, contradiction" };
}
