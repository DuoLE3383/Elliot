// ─── live-stream — loi gia realtime kieu san cho /api/stream ─────────────────
// Server bam websocket kline of Binance futures (wss://fstream.binance.com) and
// day phan DUOI day klines (2 klines cuoi) ve client qua SSE ~1 lan/giay. Node old
// not has WebSocket global (18/20 before 21) then tu roi ve REST poll.
//
// Dependency-free on purpose (only ./types + ./params + ./klines-direct — ban
// than klines-direct already dependency-free to esbuild bundle is) should file this:
//   • import is tu route SSE, tu test script (.mts) lan tu CLIENT
//     (page.tsx only fetch mergeTail — ham thuan, not dung node API nao).
//
// Du lieu day di luon is TailEvent { symbol, interval, src, tail, tk, ts }:
//   • tail — 1-2 klines cuoi (klines in progress chay + klines vua close when lan klines);
//   • tk   — ticker 24h tuoi cho header (refresh LIVE_TICKER_MS, has the undefined);
//   • src  — "ws" when in progress bam websocket, "poll" when in progress REST poll.

import type { Kline } from "./types";
import { LIVE_FLUSH_MS, LIVE_POLL_MS, LIVE_TICKER_MS, LIVE_WS_PROBE_MS, LIVE_WS_STALE_MS } from "./params";
import { fetchKlinesDirectResolved, fetchTicker24Direct, type TickerRow } from "./klines-direct";

const BYBIT_WS = "wss://stream.bybit.com/v5/public/linear";
const BYBIT_IV: Record<string, string> = { "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D" };
const bybitIv = (iv: string): string => BYBIT_IV[iv] ?? "15";

export type LiveSrc = "ws" | "poll";

const liveTails = new Map<string, Kline[]>();
export function getLiveTail(symbol: string, interval: string): Kline[] | null {
  return liveTails.get(`${symbol.toUpperCase()}:${interval}`) ?? null;
}
export function setLiveTail(symbol: string, interval: string, tail: Kline[]): void {
  liveTails.set(`${symbol.toUpperCase()}:${interval}`, tail.slice(-2));
}

export interface TailEvent {
  symbol: string;
  interval: string;
  src: LiveSrc;
  /** 1-2 klines cuoi to client va duoi day klines of no */
  tail: Kline[];
  /** ticker 24h tuoi (header chart) — has the not has */
  tk?: Pick<TickerRow, "price" | "changePct" | "high" | "low" | "quoteVolume">;
  ts: number;
}

/**
 * Va duoi day klines bang tail tu luong live — THUAN, client lan test deu dung:
 *   • same open time  → thay klines cuoi (klines in progress chay nhay tung tick);
 *   • open time new   → noi klines new, truot cua book (giu nguyen chieu dai maxLen);
 *   • open time old hon → skip (tin den tre after when client already nap de toan bo).
 * prev rong → tra nguyen prev (doi full load dau tien dinh hinh lich su).
 */
export function mergeTail(prev: Kline[], tail: Kline[], maxLen: number): Kline[] {
  if (!prev.length || !tail.length) return prev;
  const lastT = prev[prev.length - 1].t;
  const fresh = tail.filter((k) => k.t >= lastT);
  if (!fresh.length) return prev;
  let next = prev;
  for (const k of fresh) {
    if (k.t === next[next.length - 1].t) {
      next = next.slice();
      next[next.length - 1] = k;
    } else {
      next = [...next, k];
    }
  }
  if (next.length > maxLen) next = next.slice(next.length - maxLen);
  // fresh only toan klines giong het klines cuoi old → giu nguyen object to React skip re-render
  return next === prev || next[next.length - 1] === prev[prev.length - 1] ? prev : next;
}

/** websocket kline message (USDT-M futures) → Kline; V = taker-buy base volume. */
const wsKToKline = (k: {
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  V?: string;
}): Kline => ({
  t: k.t,
  o: Number(k.o),
  h: Number(k.h),
  l: Number(k.l),
  c: Number(k.c),
  v: Number(k.v),
  tb: Number(k.V) || 0,
});

/**
 * Start luong live cho 1 cap/khung already resolve (alias 1000PEPE… must resolve
 * TRUOC when goi — route dung fetchKlinesDirectResolved to 400/502 correct nghia).
 * Goi `onEvent` each lan flush (only when duoi change) or when ticker 24h refresh.
 * Tra ham don dep; moi timer/websocket deu is thu hoi, an toan when goi 2 lan.
 */
export function startLiveStream(
  symbol: string,
  interval: string,
  onEvent: (ev: TailEvent) => void,
): () => void {
  let stopped = false;
  let mode: LiveSrc = typeof WebSocket === "function" ? "ws" : "poll";
  let lastTwo: Kline[] = [];
  let lastSig = ""; // chu ky duoi already gui → not spam when thi truong cam
  let tk: TailEvent["tk"] | undefined;
  let wsTries = 0;
  let ws: WebSocket | null = null;
  let wsStaleAt = 0;
  let wsOpenedAt = 0;
  let wsMsgs = 0; // so message kline already nhan — probe luc new noi dua enter here
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const id = setTimeout(() => {
      timers.delete(id);
      if (!stopped) fn();
    }, ms);
    timers.add(id);
    return id;
  };
  const cleanup = () => {
    stopped = true;
    if (pingTimer) clearInterval(pingTimer);
    try {
      ws?.close();
    } catch {
      // already close
    }
    for (const id of timers) clearTimeout(id);
    timers.clear();
  };

  const push = (tail: Kline[], withTk: boolean) => {
    if (stopped) return;
    setLiveTail(symbol, interval, lastTwo);
      onEvent({
      symbol,
      interval,
      src: mode,
      tail,
      ...(withTk && tk ? { tk } : {}),
      ts: Date.now(),
    });
  };

  const sendIfChanged = (force = false) => {
    if (!lastTwo.length) return;
    const sig = JSON.stringify(lastTwo);
    if (sig === lastSig && !force) return;
    lastSig = sig;
    push(lastTwo, true);
  };

  /** websocket kline → buffer 2 klines cuoi (thay same t / noi t new) */
  const feed = (k: Kline) => {
    const last = lastTwo[lastTwo.length - 1];
    if (!last || k.t > last.t) lastTwo = [...lastTwo.slice(-1), k];
    else if (k.t === last.t) lastTwo = [...lastTwo.slice(0, -1), k];
    else return;
    wsMsgs++;
    wsStaleAt = Date.now();
  };

  const downgradeToPoll = () => {
    if (stopped || mode === "poll") return;
    mode = "poll";
    // KHONG reset lastSig: if duoi poll ve y het lan gui cuoi (close bang boi
    // proxy chang han) then im — client already has data that roi, gui lai is spam.
    void pollOnce();
  };

  const openWs = () => {
    if (stopped || mode === "poll") return;
    let sock: WebSocket;
    try {
      sock = new WebSocket(BYBIT_WS);
    } catch {
      downgradeToPoll();
      return;
    }
    ws = sock;
    sock.onmessage = (ev: MessageEvent) => {
      try {
        const j = JSON.parse(String(ev.data)) as { topic?: string; data?: Array<{ start: number; open: string; high: string; low: string; close: string; volume: string }> };
        if (!j?.topic || !Array.isArray(j.data)) return;
        for (const k of j.data) {
          feed({ t: Number(k.start), o: Number(k.open), h: Number(k.high), l: Number(k.low), c: Number(k.close), v: Number(k.volume), tb: 0 });
        }
      } catch {
        // frame ban → skip
      }
    };
    sock.onopen = () => {
      if (stopped) return;
      try {
        sock.send(JSON.stringify({ op: "subscribe", args: [`kline.${bybitIv(interval)}.${symbol.toUpperCase()}`] }));
      } catch {
        // onclose xu ly
      }
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        try { sock.send(JSON.stringify({ op: "ping" })); } catch { /* onclose */ }
      }, 20_000);
      wsTries = 0;
      wsOpenedAt = Date.now();
      wsStaleAt = Date.now();
    };
    sock.onclose = () => {
      if (stopped || ws !== sock) return;
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      ws = null;
      if (++wsTries <= 2) later(3_000, openWs);
      else downgradeToPoll();
    };
    sock.onerror = () => {
      try {
        sock.close();
      } catch {
        // onclose will xu ly tiep
      }
    };
  };

  /** REST poll — vong setTimeout tranh chong vong when fetch slow */
  const pollOnce = async () => {
    if (stopped || mode !== "poll") return;
    try {
      const { klines } = await fetchKlinesDirectResolved(symbol, interval, 2);
      if (stopped) return;
      if (klines.length) lastTwo = klines.slice(-2);
      sendIfChanged();
    } catch {
      // Binance lapsed → thu lai after voi chu ky dai hon nho ack qua `later`
    }
    if (stopped || mode !== "poll") return;
    later(LIVE_POLL_MS, () => void pollOnce());
  };

  // watchdog websocket: (a) probe luc new noi — LIVE_WS_PROBE_MS not yet thay
  // message nao is mang/proxy cho handshake but block frame du lieu → ha poll
  // NGAY (not qua vong reconnect), do not to chart im ca phut dau; (b) already thay
  // du lieu roi but cam too LIVE_WS_STALE_MS → close to reconnect, het 2 lan
  // thu then ha han down poll — client still live, only slow hon (REST 2.5s).
  const wsWatchdog = setInterval(() => {
    if (stopped || mode !== "ws") return;
    const silentFor = Date.now() - (wsMsgs ? wsStaleAt : wsOpenedAt || Date.now());
    if (wsMsgs === 0 ? silentFor > LIVE_WS_PROBE_MS : silentFor > LIVE_WS_STALE_MS) {
      if (wsMsgs === 0) {
        downgradeToPoll(); // block frame du lieu — poll dap ung tot hon ngay lap tuc
        try {
          ws?.close();
        } catch {
          // mode already "poll" → onclose skip
        }
      } else {
        try {
          ws?.close();
        } catch {
          // onclose xu ly
        }
      }
    }
  }, 5_000);

  // ticker 24h — refresh dinh ky and day NGAY ca when duoi not change (header need)
  const tickerLoop = async () => {
    if (stopped) return;
    const row = await fetchTicker24Direct(symbol);
    if (stopped) return;
    if (row && row.price > 0) {
      tk = {
        price: row.price,
        changePct: row.changePct,
        high: row.high,
        low: row.low,
        quoteVolume: row.quoteVolume,
      };
      sendIfChanged(true);
    }
    if (!stopped) later(LIVE_TICKER_MS, () => void tickerLoop());
  };

  // flush 1s — only day when duoi change (tin kem ticker new still ep gui qua force)
  const flush = setInterval(() => sendIfChanged(), LIVE_FLUSH_MS);

  // starting: seed duoi bang REST (chac has du lieu ngay) roi noi websocket
  void (async () => {
    try {
      const { klines } = await fetchKlinesDirectResolved(symbol, interval, 2);
      if (stopped) return;
      if (klines.length) lastTwo = klines.slice(-2);
      sendIfChanged(true);
    } catch {
      // route already resolve thanh cong before that → hut lan this then ws/poll will lap
    }
    if (mode === "ws") openWs();
    void tickerLoop();
  })();

  return () => {
    clearInterval(flush);
    clearInterval(wsWatchdog);
    cleanup();
  };
}
