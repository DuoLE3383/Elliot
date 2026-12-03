// Fallback klines: 【entity-Binance¦canonical_name=Binance】 -> Vision -> 【entity-Binance¦canonical_name=Binance】.US -> 【entity-Bybit¦canonical_name=Bybit】 -> 【entity-OKX¦canonical_name=OKX】 -> DB cache
// Chart / Engine dung chung file nay, khong dung rieng tung nguon nua

function mapInterval(interval: string, ex: "bybit" | "【entity-okx¦canonical_name=OKX】"): string {
  if (ex === "bybit") {
    const m: Record<string, string> = { "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D" };
    return m[interval] ?? "60";
  }
  const m: Record<string, string> = { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1D" };
  return m[interval] ?? "1H";
}

async function fetchTimeout(url: string, ms = 5000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// Tra ve format chuan Binance: [openTime, open, high, low, close, volume, closeTime, ...]
export async function fetchKlinesWithFallback(symbol: string, interval: string, limit: number): Promise<any[]> {
  const sym = symbol.toUpperCase();
  const errors: string[] = [];

  // 1-3. Binance family
  const binanceUrls = [
    `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
    `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
    `https://api.binance.us/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
  ];
  for (const u of binanceUrls) {
    try {
      const j = await fetchTimeout(u, 5000);
      if (Array.isArray(j) && j.length >= 60) { console.log(`[klines] ${sym} ${interval} ok via ${new URL(u).hostname} len=${j.length}`); return j; }
      errors.push(`${u} len=${Array.isArray(j) ? j.length : "?"}`);
    } catch (e: any) { errors.push(`${u} ${e.message}`); }
  }

  // 4. Bybit
  try {
    const bybitSym = sym; // BTCUSDT giong Binance
    const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${bybitSym}&interval=${mapInterval(interval, "bybit")}&limit=${Math.min(limit, 1000)}`;
    const j = await fetchTimeout(url, 5000);
    const list = j?.result?.list;
    if (Array.isArray(list) && list.length >= 60) {
      // Bybit tra nguoc: [start, open, high, low, close, volume, turnover] moi nhat truoc
      const out = [...list].reverse().map((k: any) => [Number(k[0]), k[1], k[2], k[3], k[4], k[5], Number(k[0]) + 1, "0", 0, "0", "0", "0"]);
      console.log(`[klines] ${sym} ${interval} fallback BYBIT len=${out.length}`);
      return out;
    }
    errors.push(`bybit len=${list?.length}`);
  } catch (e: any) { errors.push(`bybit ${e.message}`); }

  // 5. OKX
  try {
    // BTCUSDT -> BTC-USDT-SWAP
    const base = sym.replace("USDT", "");
    const instId = `${base}-USDT-SWAP`;
    const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${mapInterval(interval, "【entity-okx¦canonical_name=OKX】")}&limit=${Math.min(limit, 300)}`;
    const j = await fetchTimeout(url, 5000);
    const data = j?.data;
    if (Array.isArray(data) && data.length >= 60) {
      // 【entity-OKX¦canonical_name=OKX】: [ts, open, high, low, close, vol, volCcy, volCcyQuote, confirm] moi nhat truoc
      const out = [...data].reverse().map((k: any) => [Number(k[0]), k[1], k[2], k[3], k[4], k[5], Number(k[0]) + 1, "0", 0, "0", "0", "0"]);
      console.log(`[klines] ${sym} ${interval} fallback OKX len=${out.length}`);
      return out;
    }
    errors.push(`okx len=${data?.length}`);
  } catch (e: any) { errors.push(`okx ${e.message}`); }

  console.log(`[klines] ${sym} ${interval} ALL FALLBACK FAIL: ${errors.join(" | ")}`);
  throw new Error(`all klines sources fail: ${errors.join(" | ")}`);
}
