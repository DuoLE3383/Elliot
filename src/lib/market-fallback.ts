import type { Kline } from "./types";
// ─── market-fallback — futures-only fallback, same symbol only ─────────────
// Binance fapi first (handled by caller), then Bybit linear.
// Never Vision spot, never OKX, never symbol conversion / alias / 1000 scaling.
// Only for public futures market data: klines, ticker 24h, mark price.
// Never for force-open, never for authenticated live.ts.

const BYBIT_INTERVALS: Record<string, string> = {
  "1m": "1", "5m": "5", "15m": "15", "30m": "30",
  "1h": "60", "4h": "240", "1d": "D", "1w": "W",
};

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: signal ?? AbortSignal.timeout(9000) });
  const text = await res.text();
  if (!text.trim()) throw new Error(`bybit: empty body ${url}`);
  if (text.trimStart().startsWith("<")) throw new Error(`bybit: HTML response ${url}`);
  const j = JSON.parse(text) as { retCode?: number; retMsg?: string; result?: unknown };
  if (typeof j.retCode === "number" && j.retCode !== 0) throw new Error(`bybit retCode ${j.retCode}: ${j.retMsg ?? ""}`);
  return j.result;
}

export interface FallbackTicker {
  symbol: string;
  price: number;
  changePct: number;
  high: number;
  low: number;
  quoteVolume: number;
  markPrice?: number;
}

function mapBybitTicker(r: Record<string, string>): FallbackTicker {
  // Bybit price24hPcnt is decimal (0.05 = 5%), Binance changePct is percent (5.0)
  return {
    symbol: String(r.symbol ?? ""),
    price: Number(r.lastPrice) || 0,
    changePct: (Number(r.price24hPcnt) || 0) * 100,
    high: Number(r.highPrice24h) || 0,
    low: Number(r.lowPrice24h) || 0,
    quoteVolume: Number(r.turnover24h) || 0,
    markPrice: Number(r.markPrice) || undefined,
  };
}

export async function fetchBybitKlines(symbol: string, interval: string, limit: number): Promise<Kline[] | null> {
  const sym = symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(sym)) return null;
  const bybitInterval = BYBIT_INTERVALS[interval];
  if (!bybitInterval) return null;
  const lim = Math.min(Math.max(1, Math.floor(limit) || 200), 1000); // Bybit max 1000
  try {
    const result = (await fetchJson(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=${bybitInterval}&limit=${lim}`)) as {
      list?: Array<[string, string, string, string, string, string, string]>;
    };
    const list = result?.list ?? [];
    if (!Array.isArray(list) || list.length === 0) return null;
    // Bybit list is newest-first, reverse to oldest-first like Binance
    return [...list].reverse().map((row) => ({
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5]),
      tb: 0, // Bybit kline has no taker-buy base volume
    }));
  } catch {
    return null;
  }
}

export async function fetchBybitTicker(symbol: string, signal?: AbortSignal): Promise<FallbackTicker | null> {
  const sym = symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(sym)) return null;
  try {
    const result = (await fetchJson(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${sym}`, signal)) as {
      list?: Array<Record<string, string>>;
    };
    const row = result?.list?.[0];
    if (!row) return null;
    const t = mapBybitTicker(row);
    return t.price > 0 ? t : null;
  } catch {
    return null;
  }
}

export async function fetchBybitBoard(): Promise<Map<string, FallbackTicker> | null> {
  try {
    const result = (await fetchJson(`https://api.bybit.com/v5/market/tickers?category=linear`)) as {
      list?: Array<Record<string, string>>;
    };
    const list = result?.list ?? [];
    if (!Array.isArray(list) || list.length === 0) return null;
    const out = new Map<string, FallbackTicker>();
    for (const row of list) {
      const t = mapBybitTicker(row);
      if (t.symbol && t.price > 0) out.set(t.symbol, t);
    }
    return out.size > 0 ? out : null;
  } catch {
    return null;
  }
}

export async function fetchBybitMarkPrice(symbol: string, signal?: AbortSignal): Promise<number | null> {
  const t = await fetchBybitTicker(symbol, signal);
  if (t?.markPrice && t.markPrice > 0) return t.markPrice;
  return null;
}
