// ─── /api/journal — default journal for /stats, computed ON THE SERVER ───────────────
// GET /api/journal?interval=15m&symbol=BTCUSDT → journal for one pair
// GET /api/journal?interval=15m&symbol=ALL     → journal AGGREGATED across the 11 staple pairs
//                                                  + per-pair breakdown table
// Uses the exact same papersFrom/kpiFrom of /api/view on DEFAULT settings (SL 6% /
// TP 3.2% / 1× / gate off) — but over its OWN window: JOURNAL_KLINES = 200 candles
// (0.2.52, was the shared 500) so the card reflects the recent regime without
// touching the engine's train/scan window. The browser only renders.
// 0.2.80: payload also tra `papers` — danh sach trade giay day du of CHINH cua book
// 200 klines that, to /stats render bang journal tuong tac (filter + CSV) same mot
// nguon su that voi cac o KPI phia above (KPI and bang khop 1:1 theo cau truc).
// "All pairs" = the standard SYMBOLS list (staples). Custom watchlist pairs are
// intentionally excluded so numbers stay stable and comparable across views.
// ALL results are cached in-memory for 60 s (11× papersFrom on every call would be wasteful);
// single-pair requests go through the normal 10 s klines cache.

import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_SETTINGS,
  JOURNAL_KLINES,
  SYMBOLS,
} from "@/lib/types";
import { fetchKlinesDirectResolved } from "@/lib/klines-direct";
import { signalsFrom } from "@/lib/signals";
import { kpiFrom, papersFrom, type KpiStats } from "@/lib/papers";
import type { Paper } from "@/lib/types";

export const dynamic = "force-dynamic";

export interface JournalPerPair {
  symbol: string;
  kpi: KpiStats;
  /** so tin hieu UT in khung 200 klines (0.2.52) of cap this (cot "basis") */
  signals: number;
}

export interface JournalPayload {
  at: number;
  /** "ALL" or symbol don */
  symbol: string;
  interval: string;
  kpi: KpiStats;
  /** tong so tin hieu in khung — khop "basis" of card journal */
  basis: number;
  /** bang con theo cap — only different null when symbol === "ALL" */
  per: JournalPerPair[] | null;
  /** cap compute error (klines error/mang) — is loai khoi tong hop */
  failed: string[];
  /** 0.2.80 — danh sach trade giay of cua book (ALL = noi lien moi cap, each paper
   *  tu mang symbol) — nguon cho bang journal tuong tac above /stats */
  papers: Paper[];
}

/** Journal MOT cap — same engine papersFrom voi /api/view, but cua book RIENG
 *  200 klines (JOURNAL_KLINES, 0.2.52) — different 500 klines of view.
 *  0.2.80: tra ca papers to /stats render bang tuong tac same nguon voi KPI. */
async function journalOne(
  symbol: string,
  interval: string,
): Promise<{ kpi: KpiStats; basis: number; papers: Paper[] } | null> {
  try {
    const { klines } = await fetchKlinesDirectResolved(symbol, interval, JOURNAL_KLINES, { revalidate: 10 });
    if (klines.length < 10) return null;
    const s = DEFAULT_SETTINGS;
    const raw = signalsFrom(klines, s.atrKey, s.atrPeriod, s.smaPeriod);
    const signals = !s.utOn
      ? []
      : s.smaFilter
        ? raw.signals
        : raw.signals.map((x) => ({ ...x, smaOk: true }));
    const res = papersFrom(
      klines,
      signals,
      raw.sma,
      symbol,
      interval,
      s.slPct,
      s.tpPct,
      s.leverage,
      s.smaFilter,
    );
    return { kpi: kpiFrom(res.papers), basis: signals.length, papers: res.papers };
  } catch {
    return null;
  }
}

/** 11 cap ban song song de cham rate-limit/dut goi (mang VPS tung thay
 * "Unexpected end of JSON input") — thu lai MOT lan after 500ms before when skip. */
async function journalOneRetry(
  symbol: string,
  interval: string,
): Promise<{ kpi: KpiStats; basis: number; papers: Paper[] } | null> {
  const first = await journalOne(symbol, interval);
  if (first) return first;
  await new Promise((r) => setTimeout(r, 500));
  return journalOne(symbol, interval);
}

// ── cache 60s cho payload ALL ────────────────────────────────────────────────
let allCache: { at: number; interval: string; payload: JournalPayload } | null = null;
const ALL_TTL_MS = 60_000;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const interval = (sp.get("interval") ?? "15m").slice(0, 8);
  const symbol = (sp.get("symbol") ?? "BTCUSDT").toUpperCase().slice(0, 20);

  // ── ALL — gop 11 cap tieu chuan + bang con ─────────────────────────────────
  if (symbol === "ALL") {
    if (allCache && allCache.interval === interval && Date.now() - allCache.at < ALL_TTL_MS) {
      return NextResponse.json(allCache.payload, { headers: { "Cache-Control": "no-store" } });
    }
    const rows = await Promise.all(
      SYMBOLS.map(async (sym): Promise<JournalPerPair & { papers: Paper[] } | null> => {
        const r = await journalOneRetry(sym, interval);
        return r ? { symbol: sym, kpi: r.kpi, signals: r.basis, papers: r.papers } : null;
      }),
    );
    // per giu nguyen type open rong (kem papers) — dung cho flatMap bang tuong tac
    const per = rows.filter((x): x is JournalPerPair & { papers: Paper[] } => x != null);
    const failed = SYMBOLS.filter((sym) => !per.some((p) => p.symbol === sym));
    // gop: cong tung truong cong is roi compute lai winRate above tong closed trade
    // (cach gop this khop kpiFrom above mang papers noi lien of moi cap)
    const sum = (f: (k: KpiStats) => number) => per.reduce((acc, p) => acc + f(p.kpi), 0);
    const closed = sum((k) => k.closed);
    const wins = sum((k) => k.wins);
    const kpi: KpiStats = {
      total: sum((k) => k.total),
      closed,
      open: sum((k) => k.open),
      wins,
      losses: closed - wins,
      winRate: closed ? (wins / closed) * 100 : 0,
      tpCount: sum((k) => k.tpCount),
      slCount: sum((k) => k.slCount),
      flipCount: sum((k) => k.flipCount),
      flipWins: sum((k) => k.flipWins),
      flipLosses: sum((k) => k.flipLosses),
      flipNetPnl: sum((k) => k.flipNetPnl),
      netPnl: sum((k) => k.netPnl),
    };
    // bang con: many closed trade before, roi net ROI decrease dan
    per.sort((a, b) => b.kpi.closed - a.kpi.closed || b.kpi.netPnl - a.kpi.netPnl);
    // 0.2.80 — bang tuong tac above /stats: noi lien papers moi cap (each paper tu
    // mang symbol); sort to bang /stats and CSV on dinh bat ke thu tu Promise.all
    const papers = per
      .flatMap((p) => p.papers)
      .sort((a, b) => (b.exitTime ?? b.entryTime) - (a.exitTime ?? a.entryTime));
    const payload: JournalPayload = {
      at: Date.now(),
      symbol: "ALL",
      interval,
      kpi,
      basis: per.reduce((acc, p) => acc + p.signals, 0), // tong tin hieu moi cap
      per,
      failed,
      papers,
    };
    allCache = { at: Date.now(), interval, payload };
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  }

  // ── 1 cap ──────────────────────────────────────────────────────────────────
  // 0.2.52: dung chung journalOneRetry voi duong ALL — mang VPS tung dut goi
  // Binance ("Unexpected end of JSON input"), 1 lan thu duy most de tra 502 oan.
  const r = await journalOneRetry(symbol, interval);
  if (!r) {
    return NextResponse.json({ error: "no klines", symbol }, { status: 502 });
  }
  const payload: JournalPayload = {
    at: Date.now(),
    symbol,
    interval,
    kpi: r.kpi,
    basis: r.basis,
    per: null,
    failed: [],
    papers: r.papers,
  };
  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}
