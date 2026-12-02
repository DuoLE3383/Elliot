// ─── engine — the backend auto engine (scan · train · universe · broadcast ·
// cycle · digests · resolve) ──────────────────────────────────────────────────
// Everything heavy that used to live in the BROWSER (auto-panel metronomes,
// the XGB worker pool, the paper-trade cycle runner) now runs HERE, in the
// standalone Node process, 24/7 with no tab open:
//
//   • every 20s  — watcher: SL/TP/liquidation of the open paper position +
//                  one-shot "sát TP/SL" warnings (was the intra-cycle interval)
//   • every 60s  — main tick:
//       · hourly/daily Telegram digests (marker-guarded, cfg-gated)
//       · 5-min bucket → refresh scan if stale + TOP-coin broadcast
//       · 8h bucket   → universe re-rank + broadcast
//       · cycle due   → paper-trade cycle (manage open position / enter best)
//       · every 5 min → resolve pending suggestions against live prices
//
// Heavy combos (scan/train) run through XgbPoolNode — worker_threads, real
// parallelism on the VPS. Job lanes (engine-jobs) give the "nhiều người bấm →
// bắt chờ" semantics: one lane per kind, FIFO, identical queued jobs coalesce.
//
// Config (cfg/settings/pairs/leverage) is SYNCED from the browser (localStorage
// stays the editing surface) via POST /api/engine {action:"sync"} and persisted
// to $DATA_DIR/engine.json — so a reboot resumes the exact same engine. Until
// the first sync the scheduler stays idle (a fresh deploy must not start
// scanning the whole universe uninvited).
//
// Never throws from ticks — a failed pass logs and waits for the next one.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { db } from "./db";
import { dataFile } from "./data-dir";
import { dqfTick, dqfEffectiveSync } from "./dqf";
import {
  AUTO_DEFAULTS,
  bestTradeableAvoid,
  comboMemoryOf,
  comboMemoryReason,
  flipDecision,
  feeRoi,
  levAdjSlTp,
  levNormScale,
  liquidationHit,
  lvOfRunParams,
  nearHit,
  passesChaseGuard,
  rankRows,
  roiOf,
  rollingChampions,
  rowOf,
  scoreOf,
  sanitizeTpMode,
  slCooldownLeft,
  flipCooldownLeft,
  slTpHit,
  trailNextPeak,
  trailStopPrice,
  trailMovePct,
  trailRoiStopPrice,
  trailAutoLevels,
  withChampion,
  confluenceBlend,
  sanitizeRunTf,
  sanitizeFloors,
  type AutoConfig,
  type AutoTradeRow,
  type ChampRun,
  type ScanRow,
} from "./autotrade";
import { sessionOf, sessionOverlap, sessionStats } from "./market";
import { readAutoState, serialize } from "./autostate";
import { altPrevDir, autopsyBackfill, autopsyClosedTrade, autopsyGate, computeRegime, recentAutopsyLessons, recentFlipLessons, regimeBlocksSide } from "./autopsy";
import { aliasFuturesSymbol, type EngineSettings, type Ticker } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { atrLevelsAtEntry, dynLevelsAtEntry } from "./indicators";
import { llmReview, resolveLlmEndpoint, type LlmVerdict } from "./llm";
import { methodIdOf, methodSnapshot } from "./method";
import { runAgentTick } from "./self-improve";
import { fetchKlinesDirect, fetchBoard24h } from "./klines-direct";
import { getLiveTail } from "./live-stream";
import { wyckoffLongGate } from "./wyckoff-gate";
import { liquidShortGate, liquidXorDecision } from "./liquid-gate";
import { startVulcanEngine } from "./vulcan-engine";
import { startWyckoffEngine, wyckoffEngineStatus } from "./wyckoff-engine";
import { startLiquidEngine } from "./liquid-engine";
import { getBooksFlags, setBooksFlags } from "./books-flags";
import { liveClose, liveOpen } from "./binance-live";
import { binanceStatus, effectiveKeys, testBinanceKeys } from "./binance-keys";
import { XgbPoolNode, xgbPoolAvailable, xgbPoolSize } from "./xgb-pool-node";
import { labCfgOf, maybeAutoLab } from "./strategy-lab";
import { evolveInfo, evolveRound, evolveWatch, type EvolveBridge } from "./evolve";
import {
  UNIVERSE,
  UNIVERSE_INTERVAL,
  UNIVERSE_LOOKBACK_CANDLES,
  UNIVERSE_SCAN_MS,
  rankUniverse,
  scorePair,
  universeBroadcastText,
  universeFingerprint,
  type UniverseRow,
} from "./universe";
import { buildTopCoinsMessage, buildScanTop10Message, loadBcastState, saveBcastState } from "./scan-broadcast";
import { loadScanState, saveScanState } from "./scan-state";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";
import { pushAutoDigests } from "./autodigest";
import { msgDca, msgLlmVeto, msgNear, msgOpen, msgTp1 } from "./tg-msgs";
import { getLockedMargin, readUnifiedSettled } from "./unified-balance";
import { settle as settleToWallet, getWallet, stake as stakeFromWallet } from "./staking";
import { notifyClosed, tgMuted } from "./tg-alerts";
import { enqueueJob, jobViews } from "./engine-jobs";
import { directionalPnl, outcomeOf } from "./history";
import {
  AUTOPSY_BACKFILL_MS,
  AUTOPSY_ON,
  CHAMP_WINDOW,
  LLM_FAIL_CLOSED,
  LLM_TIMEOUT_MS,
  MEM_LOSE_STREAK,
  MEM_LOOKBACK,
  MEM_NET_FLOOR,
  NOISE_BAND,
  NEAR_FRAC,
  RR_TP_RATIO,
  RISK_TIER_MIN,
  RISK_TIER_SCORE,
  SCAN_DIGEST_EVERY_MS,
  SCAN_DIGEST_OFFSET_MS,
  SCAN_FRESH_MS,
  SCAN_PAIRS_TARGET,
  SCAN_TTL,
  TICKERS_TTL,
  TP_LIQ_SAFE,
  UNIVERSE_MIN_CANDLES,
  RISK_MAX_STAKE,
  allowDcaAdd,
  clampLev,
  clampStake,
  pval,
} from "./params";
import { hydrateParams } from "./params-store";
import { type TradeLesson, type XgbResult } from "./xgb";
import {
  SL_DEEP_FRAC,
  TRAIL_KIND,
  combineClosePnl,
  movePct1x,
  runnerTp2,
  slConfirmStep,
  trailHit,
  trailRatchet,
  runnerTrailPct,
  runnerTrailFloor,
  tp1Plan,
  TRAIL_ROI_ARM,
  TRAIL_ROI_GIVEBACK,
  type SlPending,
} from "./trade-mgmt";
import { AGENT_PRESETS, type AgentId } from "./agent-presets";
import { entryPriceDecision } from "./entry-funnel";
import { createCycleCoordinator } from "./cycle-coordinator";
import { liquidationClampPnl } from "./liquidation";
import { holdEngineLease } from "./engine-lease";

// ─── engine state (global + persisted) ───────────────────────────────────────

interface EnginePersisted {
  cfg: AutoConfig;
  settings: EngineSettings;
  pairs: string[];
  leverage: number;
  syncedAt: number | null;
  /** next paper-trade cycle due at (epoch ms) */
  nextCycleAt: number;
  /** near-hit one-shot flags for the current position (legacy 1 slot - chi de doc file cu) */
  warned: { id: string; tp: boolean; sl: boolean };
  /** per-trade: warned[tradeId] = {tp, sl} - multi-position khong ghi de nhau */
  warnedById: Record<string, { tp: boolean; sl: boolean }>;
  /** per-trade: dca[tradeId] = {count, stake0, prices} */
  dcaById: Record<string, { count: number; stake0: number; prices: number[] }>;
  /** DCA bookkeeping for the current position — tranche prices give the exact
   *  notional-weighted average entry; survives restarts via engine.json */
  dca: { id: string; count: number; stake0: number; prices: number[] };
  /** TRAILING STOP — đỉnh/gáy giá tốt nhất seen since entry của vị thế đang mở
   *  (LONG = đỉnh cao nhất, SHORT = bottom thấp nhất; khởi tạo = entryPrice).
   *  Sống qua restart nhờ engine.json; đổi lệnh thì reset (xem updateTrail).
   *  0.2.63: kèm bộ thông số trailing ĐÃ KHOÁ cho lệnh đó — act/dist (đề xuất
   *  tự động từ ATR(cặp×khung)×đòn bẩy khi trailAuto, hoặc số thủ công khi
   *  tắt/lỗi dữ liệu), atrPct/lev là đầu vào của phép đề xuất, src ghi nguồn
   *  ("atr" | "cfg"), auto = đã thử đề xuất cho lệnh này chưa (chỉ thử 1 lần). */
  trail: { id: string; peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean };
  /** per-trade trail - multi-position khong ghi de peak nhau */
  trailById: Record<string, { peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean }>;
  llmLast: { symbol: string; interval: string; side: string; verdict: string; reason: string; ms: number; at: number } | null;
  /** 0.3.3 — SL confirm: lần đo đầu thấy giá vượt SL (đợi nhịp kế tiếp xác nhận
   *  để wick một nhịp không quét sạch stop); null = không có gì đang chờ */
  slPending: SlPending | null;
  /** per-trade SL-confirm - moi lenh cho confirm rieng */
  slPendingById: Record<string, SlPending>;
  /** 0.2.97 — cờ bật/tắt từng book chiến lược (book B đi theo cfg.on như cũ).
   *  Tắt = không mở lệnh MỚI; vị thế đang mở vẫn được exit bình thường. */
  books: { a: boolean; c: boolean };
  /** 0.2.97 — LIVE mirror: true = mọi lệnh giấy mở/đóng của book B được gửi
   *  MARKET order thật qua Binance (bảng LiveBook). Chỉ bật bằng liveStart
   *  (yêu cầu key hợp lệ + test OK + xác nhận từ UI); restart giữ nguyên. */
  live: { on: boolean; confirmedAt: number | null };
}

interface EngineVolatile {
  scan: { rows: ScanRow[]; at: number } | null;
  universe: { rows: UniverseRow[]; at: number } | null;
  tickers: Record<string, Ticker>;
  tickersAt: number;
  lastCycleStatus: string;
  statusLog: { at: number; status: string; kind: "blocked" | "status" }[];
  lastGatePass: { symbol: string; interval: string; side: string; score: number; gate: string; gateName: string; at: number } | null;
  lastGateBlock: { symbol: string; interval: string; side: string; score: number; gate: string; gateName: string; reason: string; at: number } | null;
  lastCycleAt: number;
}

interface EngineGlobal {
  __elliottEngine?: {
    p: EnginePersisted;
    v: EngineVolatile;
    loaded: boolean;
  };
}

const g = globalThis as EngineGlobal;
let scanPriceWatchAt = 0;
const attemptedScanPriceCombos = new Set<string>();

// M2 — in-flight guard cho đường đóng: cùng process, hai luồng (watcher/cycle/
// setTimeout flip) không bao giờ cùng vào phần settle của MỘT lệnh. Cross-
// process chặn bằng claim UPDATE WHERE status="open" bên dưới.
const closingInFlight = new Set<string>();

/** per-trade warned: lay/tape entry theo tradeId - khong bao gio ghi de lenh khac */
function warnedOf(id: string): { tp: boolean; sl: boolean } {
  const p = g.__elliottEngine!.p;
  if (!p.warnedById) p.warnedById = {};
  return (p.warnedById[id] ??= { tp: false, sl: false });
}
/** per-trade DCA: lay/tape entry theo tradeId */
function dcaOf(id: string, stake0 = 0, entryPrice = 0): { count: number; stake0: number; prices: number[] } {
  const p = g.__elliottEngine!.p;
  if (!p.dcaById) p.dcaById = {};
  return (p.dcaById[id] ??= { count: 0, stake0, prices: entryPrice > 0 ? [entryPrice] : [] });
}
/** lenh da dong -> xoa entry per-trade de map khong ro */
function dropTradeState(id: string): void {
  const p = g.__elliottEngine!.p;
  if (p.warnedById) delete p.warnedById[id];
  if (p.dcaById) delete p.dcaById[id];
  if ((p as any).trailById) delete (p as any).trailById[id];
  if ((p as any).slPendingById) delete (p as any).slPendingById[id];
}
/** per-trade trail: lay/tape entry theo tradeId - migrate slot cu neu trung id */
function trailOf(id: string, entryPrice = 0): { peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg"; auto: boolean } {
  const p = g.__elliottEngine!.p as any;
  if (!p.trailById) p.trailById = {};
  if (!p.trailById[id]) {
    if (p.trail?.id === id) p.trailById[id] = { peak: p.trail.peak, act: p.trail.act, dist: p.trail.dist, atrPct: p.trail.atrPct, lev: p.trail.lev, src: p.trail.src, auto: p.trail.auto };
    else p.trailById[id] = { peak: entryPrice, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false };
  }
  return p.trailById[id];
}
function slPendingGet(id: string): SlPending | null {
  const p = g.__elliottEngine!.p as any;
  if (p.slPendingById?.[id]) return p.slPendingById[id];
  if (p.slPending?.id === id) { if (!p.slPendingById) p.slPendingById = {}; p.slPendingById[id] = p.slPending; return p.slPending; }
  return null;
}
function slPendingSet(id: string, v: SlPending | null): void {
  const p = g.__elliottEngine!.p as any;
  if (!p.slPendingById) p.slPendingById = {};
  if (v) p.slPendingById[id] = v; else delete p.slPendingById[id];
}
function defaults(): { p: EnginePersisted; v: EngineVolatile } {
  return {
    p: {
      cfg: { ...AUTO_DEFAULTS },
      settings: { ...DEFAULT_SETTINGS },
      pairs: [],
      leverage: 1,
      syncedAt: null,
      nextCycleAt: 0,
      warned: { id: "", tp: false, sl: false },
      warnedById: {},
      dca: { id: "", count: 0, stake0: 0, prices: [] },
      dcaById: {},
      trail: { id: "", peak: 0, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false },
      trailById: {},
      llmLast: null,
      slPending: null,
      slPendingById: {},
      books: { a: true, c: true },
      live: { on: false, confirmedAt: null },
    },
    v: {
      scan: null,
      universe: null,
      tickers: {},
      tickersAt: 0,
      lastCycleStatus: "",
      statusLog: [],
      lastGatePass: null,
      lastGateBlock: null,
      lastCycleAt: 0,
    },
  };
}

function loadEngine(): void {
  if (g.__elliottEngine?.loaded) {
    // global sống sót qua hot-reload (module cũ tạo trước khi có field mới) —
    // bù nốt các phần thiếu để p.trail/p.dca/... không bao giờ là undefined
    const p0 = g.__elliottEngine.p;
    if (!p0.trail) p0.trail = { id: "", peak: 0, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg", auto: false };
    else {
      // bản 0.2.62 chỉ có {id, peak} — bù nốt các field đề xuất 0.2.63
      p0.trail.act = typeof p0.trail.act === "number" ? p0.trail.act : 0;
      p0.trail.dist = typeof p0.trail.dist === "number" ? p0.trail.dist : 0;
      p0.trail.atrPct = typeof p0.trail.atrPct === "number" ? p0.trail.atrPct : 0;
      p0.trail.lev = typeof p0.trail.lev === "number" ? p0.trail.lev : 0;
      if (p0.trail.src !== "atr" && p0.trail.src !== "cfg") p0.trail.src = "cfg";
      p0.trail.auto = p0.trail.auto === true;
    }
    if (!p0.warned) p0.warned = { id: "", tp: false, sl: false };
    if (!p0.warnedById) p0.warnedById = {};
    if (p0.warned?.id && !p0.warnedById[p0.warned.id]) p0.warnedById[p0.warned.id] = { tp: p0.warned.tp, sl: p0.warned.sl };
    if (!p0.dca) p0.dca = { id: "", count: 0, stake0: 0, prices: [] };
    if (!p0.dcaById) p0.dcaById = {};
    if (p0.dca?.id && !p0.dcaById[p0.dca.id]) p0.dcaById[p0.dca.id] = { count: p0.dca.count, stake0: p0.dca.stake0, prices: [...p0.dca.prices] };
    if (!p0.books) p0.books = { a: true, c: true };
    if (!p0.live) p0.live = { on: false, confirmedAt: null };
    if (!p0.slPending) p0.slPending = null;
    const v0 = g.__elliottEngine.v;
    if (!Array.isArray(v0.statusLog)) v0.statusLog = [];
    setBooksFlags(p0.books);
    return;
  }
  const d = defaults();
  g.__elliottEngine = { ...d, loaded: true };
  // last scan/universe snapshots from disk — a pm2 restart no longer blanks
  // the panel with "No scan data yet" until the next 5-min bucket re-scans
  Object.assign(g.__elliottEngine.v, loadScanState());
  try {
    const file = dataFile("engine.json");
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<EnginePersisted>;
      const p = g.__elliottEngine.p;
      if (raw.cfg) {
        p.cfg = { ...AUTO_DEFAULTS, ...raw.cfg };
        // AGENTS — Agent là nguồn duy nhất, panel số cũ vô hiệu
        p.cfg = applyAgentPreset(p.cfg);
        // 0.2.74: "atr" (ATR thuần) → "dyn" (pair × time × volume) — một nguồn
        // với loadAutoConfig/syncEngine, engine.json cũ map thẳng
        p.cfg.tpMode = sanitizeTpMode(p.cfg.tpMode);
        // ngưỡng chung — kẹp + migration legacy 0.55/55 (thời "no UI") trong một nguồn
        Object.assign(p.cfg, sanitizeFloors(p.cfg.minAuc, p.cfg.minAcc, p.cfg.minScore));
        p.cfg = applyAgentPreset(p.cfg); // LOCK preset-last
        p.cfg.runTf = sanitizeRunTf(p.cfg.runTf);
      }
      if (raw.settings) p.settings = { ...DEFAULT_SETTINGS, ...raw.settings };
      if (Array.isArray(raw.pairs)) p.pairs = raw.pairs.filter((x) => typeof x === "string").slice(0, 200);
      // RISK ENVELOPE (0.2.79) — trần đòn bẩy: kẹp TẠI ĐỌC nên p.leverage luôn
      // nằm trong trần bất kể engine.json/browser đẩy gì lên (0 = tắt).
      if (typeof raw.leverage === "number" && raw.leverage >= 1) p.leverage = clampLev(raw.leverage);
      if (typeof raw.syncedAt === "number") p.syncedAt = raw.syncedAt;
      if (typeof raw.nextCycleAt === "number") p.nextCycleAt = raw.nextCycleAt;
      if (raw.warned && typeof raw.warned === "object") p.warned = raw.warned;
      if ((raw as any).warnedById && typeof (raw as any).warnedById === "object") p.warnedById = (raw as any).warnedById;
      if (p.warned?.id && !p.warnedById[p.warned.id]) p.warnedById[p.warned.id] = { tp: p.warned.tp, sl: p.warned.sl };
      if ((raw as any).dcaById && typeof (raw as any).dcaById === "object") p.dcaById = (raw as any).dcaById;
      if (raw.dca && typeof raw.dca === "object" && typeof raw.dca.id === "string") {
        p.dca = {
          id: raw.dca.id,
          count: typeof raw.dca.count === "number" ? Math.max(0, raw.dca.count) : 0,
          stake0: typeof raw.dca.stake0 === "number" && raw.dca.stake0 > 0 ? raw.dca.stake0 : 0,
          prices: Array.isArray(raw.dca.prices) ? raw.dca.prices.filter((x) => typeof x === "number" && x > 0) : [],
        };
        if (!p.dcaById[p.dca.id]) p.dcaById[p.dca.id] = { count: p.dca.count, stake0: p.dca.stake0, prices: [...p.dca.prices] };
      }
      if (raw.llmLast) p.llmLast = raw.llmLast;
      // 0.3.3 — SL confirm state (sống qua restart cùng engine.json)
      if (raw.slPending && typeof raw.slPending === "object" && typeof raw.slPending.id === "string") {
        p.slPending = { id: raw.slPending.id, since: Number(raw.slPending.since) || Date.now(), price: Number(raw.slPending.price) || 0 };
      }
      if (raw.books && typeof raw.books === "object") {
        p.books = { a: raw.books.a !== false, c: raw.books.c !== false };
        setBooksFlags(p.books);
      }
      if (raw.live && typeof raw.live === "object") {
        p.live = { on: raw.live.on === true, confirmedAt: typeof raw.live.confirmedAt === "number" ? raw.live.confirmedAt : null };
      }
      if ((raw as any).trailById && typeof (raw as any).trailById === "object") (p as any).trailById = (raw as any).trailById;
      if ((raw as any).slPendingById && typeof (raw as any).slPendingById === "object") (p as any).slPendingById = (raw as any).slPendingById;
      if (raw.trail && typeof raw.trail === "object" && typeof raw.trail.id === "string") {
        p.trail = {
          id: raw.trail.id,
          peak: typeof raw.trail.peak === "number" && raw.trail.peak > 0 ? raw.trail.peak : 0,
          act: typeof raw.trail.act === "number" && raw.trail.act > 0 ? raw.trail.act : 0,
          dist: typeof raw.trail.dist === "number" && raw.trail.dist > 0 ? raw.trail.dist : 0,
          atrPct: typeof raw.trail.atrPct === "number" && raw.trail.atrPct > 0 ? raw.trail.atrPct : 0,
          lev: typeof raw.trail.lev === "number" && raw.trail.lev > 0 ? raw.trail.lev : 0,
          src: raw.trail.src === "atr" ? "atr" : "cfg",
          auto: raw.trail.auto === true,
        };
      }
    }
  } catch {
    // corrupt state — start from defaults, the next sync rewrites it
  }
}

function persistEngine(): void {
  try {
    const file = dataFile("engine.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(g.__elliottEngine!.p, null, 2) + "\n", "utf8");
  } catch {
    // unwritable DATA_DIR — engine config lives for this process only
  }
}

const eng = (): { p: EnginePersisted; v: EngineVolatile } => {
  loadEngine();
  return g.__elliottEngine!;
};

const logTgOpen = (symbol: string, side: string, p: Promise<{ ok: boolean; deduped?: boolean; detail?: string }>) =>
  p.then((r) =>
    console.log(`[tg] OPEN ${symbol} ${side} → ${r.ok ? (r.deduped ? "DEDUPED" : "SENT") : "NOT SENT " + (r.detail ?? "")}`),
  ).catch((e) => console.log(`[tg] OPEN ${symbol} ${side} → THREW ${e instanceof Error ? e.message : e}`));
const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);

// ─── tickers (whole futures board, aliased to watchlist names) ───────────────

async function getTickers(): Promise<Record<string, Ticker>> {
  const { p, v } = eng();
  // FAIL-CLOSED: cache qua han TTL*2 thi coi nhu khong co gia, khong tra gia ket 118.
  // Board bi ban (-1003) thi throw de caller tu choi mo/dong, khong dung gia cu.
  if (Date.now() - v.tickersAt < TICKERS_TTL && Object.keys(v.tickers).length > 0) return v.tickers;
  if (Date.now() - v.tickersAt > TICKERS_TTL * 2) v.tickers = {}; // xoa cache ket, bat buoc fetch moi hoac fail
  const board = await fetchBoard24h();
  const map: Record<string, Ticker> = {};
  // want bao giờ cũng gồm cả UNIVERSE (trước đây chỉ khi broadcast bật): scan
  // giờ đệm watchlist lên SCAN_PAIRS_TARGET bằng symbol UNIVERSE — mark price
  // / volume của pair đệm phải có sẵn để entry/gate không rơi về giá nến cũ.
  const want = new Set<string>([...p.pairs, ...UNIVERSE]);
  for (const name of want) {
    const perp = aliasFuturesSymbol(name) ?? (/^[A-Z0-9]{5,20}$/.test(name) ? name : null);
    if (!perp) continue;
    const row = board.get(perp);
    if (row) {
      map[name] = { symbol: name, price: row.price, changePct: row.changePct, high: row.high, low: row.low, quoteVolume: row.quoteVolume };
      map[perp] = map[name]; // alias both ways — scan rows may carry either
    }
  }
  v.tickers = map;
  v.tickersAt = Date.now();
  return map;
}


// ─── MARK PRICE — giá mark thật lúc khớp (không phải close nến cũ) ─────
// Lấy từ board 24h (last price ≈ mark). Fallback closePriceOf nếu board hụt.
// Gate + entry + SL/TP đều phải dùng mark này thì mới live được.
function assertTpValid(entry: number, tpPct: number): void {
  if (!(tpPct > 0) || Math.abs(entry * (1 + tpPct / 100) - entry) < 1e-9) throw new Error(`TP invalid: tpPct=${tpPct} entry=${entry} -> TP==entry, refuse to open`);
}

async function markPriceOf(symbol: string, interval: string): Promise<number> {
  try {
    const tickers = await getTickers();
    const t = tickers[symbol] ?? tickers[aliasFuturesSymbol(symbol) ?? ""];
    if (t && t.price > 0) return t.price;
  } catch {}
  return closePriceOf(symbol, interval);
}

// EXIT PRICE — lastPrice (Binance Futures market fill).
// Entry = markPriceOf. Exit = lastPrice from ticker (last traded price).
// Trigger (TP/SL/liq) is checked on mark, fill is at lastPrice at close moment.
// Fallback to last closed candle close only if ticker fails.
// triggerLast: last price da chup tai tick lam dieu kien thoa (WS/ticker cache).
// Neu co -> dung luon, khong fetch REST lai (tranh lech vai giay giua trigger va fill).
async function lastPriceOf(symbol: string): Promise<number> {
  const tickers = await getTickers();
  const alias = (() => { try { return aliasFuturesSymbol(symbol); } catch { return undefined; } })();
  const candidates = [symbol, alias, symbol.replace(/^(1000|10000|100000)/, ""), symbol.toUpperCase()].filter(Boolean) as string[];
  for (const c of candidates) {
    const tk = (tickers as any)[c];
    if (tk && tk.price > 0) return tk.price;
  }
  console.warn(`[engine] lastPriceOf: no ticker for ${symbol} candidates=${candidates.join(",")}`);
  return 0;
}

async function exitPriceOf(symbol: string, interval: string, triggerLast?: number): Promise<number> {
  // EXIT = lastPrice (Binance Futures market fill). triggerLast da chup tai tick trigger -> dung luon.
  if (triggerLast && triggerLast > 0) return triggerLast;
  try {
    const last = await lastPriceOf(symbol);
    if (last > 0) return last;
  } catch {}
  return closePriceOf(symbol, interval); // fallback hiem khi ticker fail
}

async function closePriceOf(symbol: string, interval: string): Promise<number> {
  try {
    const kl = await fetchKlinesDirect(symbol, interval, 3);
    if (kl.length === 0) return 0;
    let tfMin = 15;
    if (interval === "1m") tfMin = 1;
    if (interval === "5m") tfMin = 5;
    if (interval === "15m") tfMin = 15;
    if (interval === "30m") tfMin = 30;
    if (interval === "1h") tfMin = 60;
    if (interval === "4h") tfMin = 240;
    if (interval === "1d") tfMin = 1440;
    if (interval === "1w") tfMin = 10080;
    const last = kl.at(-1);
    if (!last) return 0;
    const lastIsClosed = last.t + tfMin * 60000 <= Date.now();
    const closed = lastIsClosed ? last : kl.at(-2);
    if (!closed) return last.c;
    return closed.c;
  } catch {
    return 0;
  }
}

// ─── DB helpers (mirror the /api/autotrade + /api/finetune routes) ───────────

async function runCount(symbol: string, interval: string): Promise<number> {
  try {
    return await db.finetuneRun.count({ where: { symbol, interval } });
  } catch {
    return 0;
  }
}

/** Persist one train result — Suggestion + FinetuneRun (kind auto train/finetune). */
async function persistTrainResult(
  sym: string,
  itv: string,
  res: XgbResult,
  entryPrice: number,
  lv: number,
): Promise<{ suggestionId: string | null; runId: string | null }> {
  const count = await runCount(sym, itv);
  const sug = await db.suggestion.create({
    data: {
      symbol: sym,
      interval: itv,
      bias: res.suggestion.bias,
      prob: res.suggestion.prob,
      confidence: res.suggestion.confidence,
      slPct: res.suggestion.slPct,
      tpPct: res.suggestion.tpPct,
      atrKey: res.suggestion.atrKey,
      atrPeriod: res.suggestion.atrPeriod,
      smaFilter: res.suggestion.smaFilter,
      smaPeriod: res.suggestion.smaPeriod,
      acc: res.acc,
      auc: res.auc,
      horizonBars: res.horizon,
      entryPrice,
    },
  });
  const run = await db.finetuneRun.create({
    data: {
      symbol: sym,
      interval: itv,
      kind: count > 0 ? "finetune" : "train",
      samples: res.samples,
      valSamples: res.valSamples,
      acc: res.acc,
      auc: res.auc,
      logloss: res.logloss,
      trees: res.trees,
      horizon: res.horizon,
      importance: JSON.stringify(res.importance ?? []),
      params: JSON.stringify({
        ...res.params,
        lv,
        marginAtr: Number(res.marginAtr.toFixed(2)),
        ...(res.platt ? { platt: { a: res.platt.a, b: res.platt.b, eceRaw: Number(res.platt.eceRaw.toFixed(2)), eceCal: Number(res.platt.eceCal.toFixed(2)) } } : {}),
        ...(res.reliability ? { reliability: res.reliability.map((r) => ({ ...r, avgP: Number(r.avgP.toFixed(2)), win: Number(r.win.toFixed(2)) })) } : {}),
        ...(res.lessons ? { lessons: res.lessons } : {}),
        ...(res.tuned ? { tuned: res.tuned } : {}),
      }),
    },
  });
  return { suggestionId: sug.id, runId: run.id };
}

/** Close the open paper position — same math as PATCH /api/autotrade close.
 *  After TP/SL, order is AUTOPSIED (both wins and losses)
 *  fire-and-forget: does not block cycle/watcher, errors only logged. Lesson stays in DB,
 *  reloaded on next review of same pair. exitKind "flip" = đóng vì
 *  AUTO-FLIP (model đảo chiều đủ tin cậy — xem tryFlip). "trail" = lệnh bị
 *  trailing/BE-stop đưa về (0.2.61 trailing · 0.3.3 runner-trail sau TP1).
 *  0.3.3 — COMBINE CLOSE: lệnh đã qua TP1 partial (p1Pct != null) thì ROI tổng
 *  = p1Share × p1Pct (phần banked tại TP1, SAU PHÍ riêng) + (1−p1Share) × phần
 *  còn lại (SAU PHÍ round-trip riêng) — một lệnh vẫn một dòng book, chuỗi vốn
 *  capitalBefore/After không phá vỡ. */
export async function closeTradeDirect(
  id: string,
  exitPrice: number,
  exitKind: "tp" | "sl" | "manual" | "flip" | "trail",
  triggerLast?: number,
): Promise<AutoTradeRow | null> {
  const row = await db.autoTrade.findUnique({ where: { id } });
  if (!row || row.status !== "open") return null;
  if (closingInFlight.has(id)) return null; // luồng khác đang đóng lệnh này
  closingInFlight.add(id);
  try {
  // EXIT = lastPrice. Entry stays mark. triggerPrice = mark luc trigger, effExit = last luc fill.
  const triggerPrice = exitPrice;
  const exitLast = await exitPriceOf(row.symbol, row.interval, triggerLast).catch(() => 0); // name kept, value is now lastPrice
  const effExit = exitLast > 0 ? exitLast : exitPrice;
  if (exitLast > 0 && Math.abs(exitLast - exitPrice) > 1e-9) console.log(`[engine] exit fill: mark ${exitPrice} -> lastPrice ${exitLast} (${row.symbol} ${row.interval} ${exitKind})`);
  exitPrice = effExit;
  const movePct =
    row.side === "SHORT" ? ((row.entryPrice - exitPrice) / row.entryPrice) * 100 : ((exitPrice - row.entryPrice) / row.entryPrice) * 100;
  // ROI SAU PHÍ (0.2.77) — phí mỗi bên tính trên notional nên mức ăn vào ROI
  // = FEE_PCT × lev mỗi bên; lệnh chốt trừ đúng round-trip 2 bên (entry đã
  // trả lúc mở + exit trả ngay lúc này). Thanh lý vẫn −100 (margin đã sạch —
  // phí chẳng còn gì để trừ); phí cũng không kéo ROI xuống dưới bottom −100.
  let remPnl = Math.round((movePct * row.leverage - feeRoi(row.leverage)) * 100) / 100;
  // C1 fix — liquidation clamp qua helper chung: movePct đã đánh dấu chiều theo
  // vị thế (dương = lãi) nên thanh lý là movePct <= -100/lev cho CẢ HAI phía.
  // Code cũ đảo dấu cho SHORT (adverse = -movePct) khiến SHORT THẮNG đủ lớn
  // bị book thành lỗ -100% (một lệnh thắng bị nuốt toàn bộ stake).
  const liqClamp = liquidationClampPnl(row.side === "SHORT" ? "SHORT" : "LONG", movePct, row.leverage);
  if (liqClamp !== null) remPnl = liqClamp;
  else if (remPnl < -100) remPnl = -100;
  // 0.3.3 — hợp nhất phần đã bank tại TP1 (p1Pct đã sau phí riêng) với phần runner
  const pnlPct = combineClosePnl(row.p1Pct, row.p1Share, remPnl);
  const stakeAmt = (row as any).stakeAmt ?? 0;
  const stakePct = row.stakePct ?? 100;
  // M2 — CLAIM-FIRST: UPDATE ... WHERE status="open" CHẠM TRƯỚC khi settle.
  // Watcher + cycleTick + setTimeout flip có thể cùng gọi đóng một lệnh: path
  // nào đổi được status (count=1) mới được settle; path kia nhận count=0 và
  // thoát — hết risk settle hai lần cộng PnL hài lầm (H2/M2).
  const claim = await db.autoTrade.updateMany({
    where: { id, status: "open" },
    data: { status: "closed", exitPrice, exitTime: new Date(), pnlPct, exitKind, exitBasis: "last", exitTriggerPrice: triggerPrice, exitFillPrice: effExit },
  });
  if (claim.count === 0) return null; // đã đóng ở path khác — KHÔNG settle lần nữa
  // SINGLE LEDGER: close lay S tu row.stakeAmt. Settle sau claim: nếu settle
  // fail thì lệnh đã closed mà wallet short credit → log đỏ + Telegram (thấy ngay,
  // sửa tay được) thay vì nuốt lỗ im lặng (H4).
  try {
    await settleToWallet(stakeAmt, pnlPct); // settleClose -> B
  } catch (se) {
    console.error(`[engine] SETTLE FAIL after close ${row.symbol} ${row.side} id=${id} S=${stakeAmt} pnl=${pnlPct}% — wallet short ${stakeAmt + (stakeAmt * pnlPct) / 100} USDT: ${se instanceof Error ? se.message : se}`);
    if (tgReady()) void tgSendMessage(`⚠️ <b>SETTLE FAIL</b> ${row.symbol} ${row.side} (${exitKind}) — trade closed nhưng ví chưa cộng ${stakeAmt + (stakeAmt * pnlPct) / 100} USDT. Cần repair thủ công.`, "HTML").catch(() => {});
  }
  const updated = await db.autoTrade.findUnique({ where: { id } });
  if (!updated) return null; // row bị xoá giữa chừng (housekeeping) — state dọn ở finally
  // trailing state của lệnh vừa đóng hết giá trị — dọn ngay để snapshot không
  // hiển thị đỉnh cũ (new order có id khác thì updateTrail cũng tự reset)
  // trail/slPending per-trade cua lenh vua dong - dropTradeState ben duoi xoa
  // per-trade warned/dca cua lenh vua dong het gia tri - xoa de map khong ro
  // (chi goi SAU khi DB da closed - dong fail thi state giu lai de nhip sau dong tiep)
  dropTradeState(id);
  persistEngine();
  if (pval("AUTOPSY_ON", AUTOPSY_ON)) {
    const { p } = eng();
    void (() => { const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel }); void autopsyClosedTrade(updated, { url: ep.url, model: ep.model }); })();
  }
  // LIVE MIRROR (0.2.97) — lệnh giấy đóng → MARKET reduceOnly ngược chiều trên
  // sàn. Fire-and-forget, lỗi chỉ log: live không bao giờ giết dry-run.
  mirrorLiveClose(updated.symbol, updated.side === "SHORT" ? "SHORT" : "LONG", id, exitKind);
  return serialize(updated);
  } finally {
    closingInFlight.delete(id);
  }
}

// ─── LIVE MIRROR (0.2.97) — book giấy quyết định, sàn thật khớp theo ───────────
// Hai điểm gọi duy nhất: liveOpen (mỗi db.autoTrade.create: cycleTick +
// tryFlip) và liveClose (closeTradeDirect — mọi đường đóng đều qua đây: tp/sl/
// manual/flip/trail). Dry-run luôn chạy; live chỉ là lớp mirror ghi bảng
// LiveBook. liveStart/liveStop là api công khai của /api/engine.

function mirrorLiveOpen(symbol: string, side: "LONG" | "SHORT", tradeId: string, leverage: number, stakePct: number): void {
  const { p } = eng();
  if (!p.live.on) return;
  void liveOpen(symbol, side, tradeId, leverage, stakePct, `mirror ${new Date().toISOString()}`).then((r) => {
    if (!r.ok) console.log(`[engine] live mirror OPEN was not executed — ${r.note}`);
  });
}

function mirrorLiveClose(symbol: string, side: "LONG" | "SHORT", tradeId: string, exitKind: string): void {
  const { p } = eng();
  if (!p.live.on) return;
  void liveClose(symbol, side, tradeId, exitKind).then((r) => {
    if (!r.ok) console.log(`[engine] live mirror CLOSE was not executed — ${r.note}`);
  });
}

/** Bật LIVE — yêu cầu key Binance hợp lệ (đã test OK). Trả thông báo chốt. */
export async function engineLiveStart(): Promise<{ ok: boolean; note: string }> {
  const { p } = eng();
  if (!effectiveKeys()) return { ok: false, note: "Binance API key is not configured. Save a key in Binance API settings first." };
  const t = await testBinanceKeys();
  if (!t.ok) return { ok: false, note: `API key is not ready: ${t.note}` };
  if (t.canTrade === false) return { ok: false, note: "The API key does not have trading permission (canTrade=false)." };
  p.live = { on: true, confirmedAt: Date.now() };
  persistEngine();
  console.warn(`[engine] LIVE MODE ENABLED — Book B paper orders will be mirrored as real Binance market orders (balance ${t.totalWalletBalance ?? "?"} USDT)`);
  return { ok: true, note: `LIVE enabled — balance ${t.totalWalletBalance ?? "?"} USDT · all Book B paper orders will execute as real orders` };
}

/** Tắt LIVE — không đảo lệnh đang mở trên sàn (mirror chỉ bám dry-run). */
export function engineLiveStop(): { ok: boolean; note: string } {
  const { p } = eng();
  p.live = { on: false, confirmedAt: p.live.confirmedAt };
  persistEngine();
  console.warn("[engine] LIVE MODE OFF - mirror stopped; open live positions (if any) must be closed manually or matched by next dry-run");
  return { ok: true, note: "LIVE disabled — dry-run continues normally." };
}

// ─── Signal totals — đếm TÍCH LUỸ tín hiệu server đã quét thấy ──────────────
// Mỗi lượt quét (scanCore), combo nào model bật hướng LONG/SHORT (≠ NEUTRAL)
// được cộng 1. KPI "Signals this window" trên trang chính tính số trong KHUNG
// nến trình duyệt (signalsFrom) — số này là TỔNG suốt đời server, sống qua
// pm2 restart nhờ bảng SignalTotal. Cache module-scope vì engineSnapshot là
// hàm đồng bộ; refresh lúc boot + sau mỗi lần bump.
let signalTotals: Record<string, number> = {};

async function refreshSignalTotals(): Promise<void> {
  try {
    const rows = await db.signalTotal.findMany();
    signalTotals = Object.fromEntries(rows.map((r) => [`${r.symbol}|${r.interval}`, r.total]));
  } catch {
    // DB chớp/không sẵn sàng — giữ cache cũ, lần quét kế sẽ ăn lại
  }
}
void refreshSignalTotals(); // boot — fire-and-forget, không chặn import

async function bumpSignalTotals(rows: ScanRow[]): Promise<void> {
  const dirs = rows.filter((r) => r.bias !== "NEUTRAL");
  if (dirs.length === 0) return;
  try {
    for (const r of dirs) {
      await db.signalTotal.upsert({
        where: { symbol_interval: { symbol: r.symbol, interval: r.interval } },
        create: { symbol: r.symbol, interval: r.interval, total: 1 },
        update: { total: { increment: 1 } },
      });
    }
    await refreshSignalTotals();
  } catch {
    // đếm là best-effort — không được ảnh hưởng luồng quét
  }
}

// ─── scan / train / universe cores (run inside job lanes) ────────────────────

/**
 * Load closed dry-run trades as per-combo TradeLesson lists (newest-first,
 * capped per combo). Shared by scanCore AND trainCore — 0.2.86: trước giờ chỉ
 * nút Train mới nạp bài học lệnh thật, còn model của vòng QUÉT 5 phút (nơi
 * quyết định entry) lại train thuần kline → "train/xgb không tác dụng vào
 * lệnh kế tiếp". Từ bản này MỌI model quét đều học từ track record của chính
 * nó: lệnh thắng/thua được lặp ×LESSON_WEIGHT trong TRAIN split (val giữ thuần
 * kline → AUC/ACC vẫn so được với champion — gate không phình).
 */
async function loadTradeLessons(): Promise<Map<string, TradeLesson[]>> {
  const map = new Map<string, TradeLesson[]>();
  try {
    const closed = await db.autoTrade.findMany({
      where: { status: "closed" }, // lay ca NULL, loc force bang JS o duoi
      orderBy: { exitTime: "desc" },
      take: 500,
    });
    for (const t of closed) {
      if (!t.exitTime) continue;
      if ((t as any).methodId === "force") continue; // chi bo force, giu NULL
      const key = `${t.symbol}|${t.interval}`;
      const lst = map.get(key) ?? [];
      if (lst.length < 40) {
        lst.push({
          t: new Date(t.entryTime).getTime(),
          side: t.side === "SHORT" ? "SHORT" : "LONG",
          pnl: t.pnlPct ?? 0,
        });
      }
      map.set(key, lst);
    }
    if (map.size > 0)
      console.log(
        `[engine] trade lessons — ${[...map.values()].reduce((a, x) => a + x.length, 0)} closed trades across ${map.size} combo(s)`,
      );
  } catch {
    // no trade history — trains run on klines only, as before
  }
  return map;
}

// ─── scan pairs — đệm watchlist lên SCAN_PAIRS_TARGET theo thứ tự UNIVERSE ───
// "toi muốn scan 100 pair": watchlist đồng bộ từ trình duyệt chỉ ~57 pair →
// cơ hội vào lệnh ít, scan cứ loanh quanh con số đó. scanCore MẶC ĐỊNH
// (opts?.pairs undefined — scan định kỳ 5 phút, digest 8h, cycle vào lệnh)
// quét union: watchlist ĐỨNG ĐẦU (ưu chọn của người dùng, không cắt bớt),
// thiếu tới target thì bù theo THỨ TỰ UNIVERSE (staples trước, đúng thứ tự
// đã xếp trong universe.ts). Quét chủ đích (top-30 universe trong
// broadcastTick, rescan tay một pair…) KHÔNG bị đệm — caller đã chọn đúng
// danh sách cần. Target ≤ watchlist hoặc giá lạ → trả nguyên danh sách.
function scanPairsFor(base: string[]): string[] {
  const target = pval("SCAN_PAIRS_TARGET", SCAN_PAIRS_TARGET);
  if (!Number.isFinite(target) || target <= base.length) return base;
  const out = [...base];
  const have = new Set(out);
  for (const sym of UNIVERSE) {
    if (out.length >= target) break;
    if (!have.has(sym)) {
      out.push(sym);
      have.add(sym);
    }
  }
  return out;
}
export { scanPairsFor }; // test + panel debug — logic MỘT chỗ, không bản sao

async function scanCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
  opts?: { pairs?: string[]; intervals?: string[] },
  triggerCycle = true,
): Promise<Record<string, unknown>> {
  const { p, v } = eng();
  // MẶC ĐỊNH (không truyền pairs) → đệm watchlist lên SCAN_PAIRS_TARGET bằng
  // UNIVERSE — "toi muốn scan 100 pair"; quét chủ đích giữ nguyên danh sách.
  const pairs = opts?.pairs ? opts.pairs : scanPairsFor(p.pairs);
  const intervals = opts?.intervals ?? p.cfg.runTf;
  const pool = new XgbPoolNode();
  const combos = pairs.length * intervals.length;
  const collected: ScanRow[] = [];
  let done = 0;
  // 0.2.86 — model quét học từ book dry-run (best-effort: DB chớp → train thuần kline)
  const tradeMap = await loadTradeLessons();
  report({ progress: { done: 0, total: combos, current: "" }, extra: { workers: pool.parallelism } });
  try {
    await pool.runQueue(
      pairs.flatMap((sym) =>
        intervals.map((itv) => ({
          sym,
          itv,
          difficulty: 0, // fair race — difficulty pinned 0
          trades: tradeMap.get(`${sym}|${itv}`),
        })),
      ),
      p.settings,
      {
        onComboStart: (sym, itv) => report({ progress: { done, total: combos, current: `${sym} ${itv}` } }),
        onComboDone: (sym, itv, res, scanPrice) => {
          collected.push(rowOf(res, sym, itv, scanPrice));
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
        onComboFail: () => {
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
      },
    );
  } finally {
    pool.destroy();
  }
  // confluence — các model cùng symbol vote chung bằng log-odds (autotrade.ts):
  // khung giờ đồng thuận → prob/score đội lên, lệch nhau → xả về 0.5 → NEUTRAL
  const blended = confluenceBlend(collected);
  const nBlend = blended.filter((r, i) => r.prob !== collected[i].prob).length;
  if (nBlend > 0) console.log(`[engine] confluence — ${nBlend}/${blended.length} row merged multi-timeframe votes for same symbol`);
  const ranked = rankRows(blended);
  // champion map — 0.2.86 ROLLING champion: đỉnh AUC trong N run GẦN NHẤT mỗi
  // combo và CHỈ run difficulty 0 đủ tư cách (quét so quét — cùng thang đo;
  // train tay difficulty cao có dead-zone/horizon khác hẳn, không còn nâng
  // thanh ngang vĩnh viễn làm combo bị khoá suốt đời). CHAMP_WINDOW = 0 →
  // legacy all-time. Một query, tính trong JS — không đổi schema.
  try {
    const runs = await db.finetuneRun.findMany({
      select: { symbol: true, interval: true, acc: true, auc: true, params: true },
      orderBy: { createdAt: "desc" },
      take: 4000,
    });
    const champRuns: ChampRun[] = runs.map((r) => ({
      symbol: r.symbol,
      interval: r.interval,
      acc: r.acc,
      auc: r.auc,
      lv: lvOfRunParams(r.params),
    }));
    const champ = rollingChampions(champRuns, pval("CHAMP_WINDOW", CHAMP_WINDOW));
    for (const row of ranked) {
      const c = champ.get(`${row.symbol}|${row.interval}`);
      if (c) Object.assign(row, withChampion(row, c.auc, c.acc));
    }
    console.log(`[engine] scan enriched — ${ranked.filter((r) => r.regressed).length}/${ranked.length} regressed vs champion (rolling ${pval("CHAMP_WINDOW", CHAMP_WINDOW)} lv0-runs)`);
  } catch {
    // no history yet → rows stay unflagged
  }
  v.scan = { rows: ranked, at: Date.now() };
  saveScanState({ scan: v.scan });
  if (triggerCycle && !opts && p.cfg.on && p.syncedAt) {
    void requestCycleTick().catch((e) =>
      console.error(`[engine] post-scan entry cycle failed: ${e instanceof Error ? e.message : e}`),
    );
  }
  // đếm tích luỹ — nền, không chặn/không hỏng quét nếu DB chớp
  void bumpSignalTotals(ranked);
  return { rows: ranked.length, workers: pool.parallelism };
}

async function trainCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
  opts: { mode: "all" } | { mode: "single"; sym: string; itv: string; persist: boolean },
): Promise<Record<string, unknown>> {
  const { p } = eng();
  const tfs = p.cfg.runTf; // chỉ train các khung đang bật
  const list =
    opts.mode === "all" ? p.pairs.flatMap((sym) => tfs.map((itv) => ({ sym, itv }))) : [{ sym: opts.sym, itv: opts.itv }];
  if (list.length === 0) return { saved: 0, total: 0 };

  const pool = new XgbPoolNode();
  const combos = list.length;
  let done = 0;
  let saved = 0;
  let failed = 0;
  let lastError: string | null = null;
  const ranked: { sym: string; itv: string; res: XgbResult }[] = [];
  let best: { symbol: string; interval: string; acc: number; auc: number; score: number } | null = null;
  let lastResult: Record<string, unknown> | null = null;
  const lessonTotals = { n: 0, wins: 0, agree: 0 };
  // pre-resolve every combo's difficulty from its persisted run count — the
  // worker needs it up-front (browser pool used to fetch it itself)
  const diffs = new Map<string, number>();
  for (const s of list) diffs.set(`${s.sym}|${s.itv}`, await runCount(s.sym, s.itv));
  // win/lose lessons — closed dry-run trades per combo (helper chung với
  // scanCore từ 0.2.86 — cùng một nguồn bài học cho cả train lẫn quét)
  const tradeMap = await loadTradeLessons();
  report({ progress: { done: 0, total: combos, current: "" }, extra: { workers: pool.parallelism } });
  try {
    await pool.runQueue(
      list.map((s) => ({
        sym: s.sym,
        itv: s.itv,
        difficulty: diffs.get(`${s.sym}|${s.itv}`) ?? 0,
        trades: tradeMap.get(`${s.sym}|${s.itv}`),
      })),
      p.settings,
      {
        onComboStart: (sym, itv) => report({ progress: { done, total: combos, current: `${sym} ${itv}` } }),
        onComboProgress: (sym, itv, pr) => {
          // worker-side tree progress — the single-train dialog bar reads
          // extra.progress; multi-combo passes keep the done/total bar instead
          if (opts.mode === "single") report({ progress: { done, total: combos, current: `${sym} ${itv}` }, extra: { progress: pr } });
        },
        onComboDone: async (sym, itv, res, entryPrice) => {
          if (opts.mode === "single" && !opts.persist) {
            // silent auto-retrain (pair/interval switch) — compute only, the
            // suggestion history stays user-driven (same as the old client flow)
            lastResult = { res, entryPrice };
            done += 1;
            report({ progress: { done, total: combos, current: "" } });
            return;
          }
          try {
            const ids = await persistTrainResult(sym, itv, res, entryPrice, diffs.get(`${sym}|${itv}`) ?? 0);
            saved += 1;
            ranked.push({ sym, itv, res });
            if (res.lessons) {
              lessonTotals.n += res.lessons.n;
              lessonTotals.wins += res.lessons.wins;
              lessonTotals.agree += res.lessons.agree;
            }
            if (opts.mode === "single") lastResult = { res, entryPrice, ...ids };
          } catch {
            // persist failure → combo counts as done but not saved
            if (opts.mode === "single") lastResult = { res, entryPrice };
          }
          done += 1;
          report({ progress: { done, total: combos, current: "" } });
        },
        onComboFail: (sym, itv, error) => {
          // KHÔNG nuốt lỗi nữa (03/11 — nút Train "chết im"): combo fail phải
          // thấy được ở job extra + pm2 log, client đọc lastError để toast.
          failed += 1;
          lastError = `${sym} ${itv}: ${error}`;
          console.warn(`[engine] train fail — ${lastError}`);
          done += 1;
          report({ progress: { done, total: combos, current: "" }, extra: { failed, lastError } });
        },
      },
    );
  } finally {
    pool.destroy();
  }
  for (const r of ranked) {
    const sc = scoreOf(r.res);
    if (!best || sc > best.score) best = { symbol: r.sym, interval: r.itv, acc: r.res.acc, auc: r.res.auc, score: sc };
  }
  if (saved > 0) invalidateTrainSnapshot(); // panel train-history refreshes on the next poll
  // 0.2.36 — Strategy Lab TỰ chạy sau mỗi lượt train có lưu: sinh + backtest
  // lại ứng viên chiến lược (baseline cfg hiện tại + grid + biến thể theo
  // feature gain của champion). maybeAutoLab tự throttle 12h/combo nên pass
  // định kỳ không spam; chạy NỀN tuần tự, không chặn trả kết quả train.
  if (saved > 0) {
    void (async () => {
      for (const r of ranked) {
        await maybeAutoLab(r.sym, r.itv, labCfgOf(p.settings));
      }
      console.log(`[engine] background strategy lab completed for ${ranked.length} saved combo(s)`);
    })();
  }
  // channel summary for a full pass — same message the client trainer used to send
  if (opts.mode === "all" && saved > 0 && tgReady()) {
    try {
      const lines = [
        "🧠 <b>Complete Trainer</b>",
        `${p.pairs.length} pair × ${p.cfg.runTf.length} TF (${p.cfg.runTf.join(",")}) · saved <b>${saved}/${combos}</b> combos`,
        best
          ? `🏆 Best: <b>#${best.symbol}</b> ${best.interval} · ACC ${best.acc.toFixed(2)}% · AUC ${best.auc.toFixed(2)} · Score ${best.score.toFixed(2)}`
          : "",
        lessonTotals.n > 0
          ? `🎓 Lessons: <b>${lessonTotals.n}</b> samples (${lessonTotals.wins} win · ${lessonTotals.n - lessonTotals.wins} lose) — model agrees on direction ${lessonTotals.agree}/${lessonTotals.n}`
          : "",
        `⚙️ ${pool.parallelism} backend workers${xgbPoolAvailable() ? "" : " (sequential fallback)"}`,
      ].filter(Boolean);
      void tgSendMessage(lines.join("\n"), "HTML");
    } catch {
      // summary is best-effort
    }
  }
  return { saved, total: combos, failed, ...(lastError ? { lastError } : {}), best, ...(opts.mode === "single" && lastResult ? { result: lastResult } : {}) };
}

// ─── train history snapshot (GET /api/engine → train) ───────────────────────
// "lưu train history và có thể chọn bản tốt nhất" — the history IS the
// FinetuneRun table; the snapshot exposes total + latest runs and crowns the
// best run per combo (champion). Cached 60s — the panel polls every 3s and
// sqlite shouldn't aggregate the whole history per poll.

export interface TrainRunLite {
  symbol: string;
  interval: string;
  kind: string;
  acc: number;
  auc: number;
  at: number;
  /** this run is its combo's champion (best-ever AUC → ACC) */
  best: boolean;
}

export interface TrainSnapshot {
  at: number;
  total: number;
  latest: TrainRunLite[];
}

let trainCache: TrainSnapshot | null = null;

async function trainSnapshot(): Promise<TrainSnapshot> {
  if (trainCache && Date.now() - trainCache.at < 60_000) return trainCache;
  try {
    const [total, runs, hist] = await Promise.all([
      db.finetuneRun.count(),
      db.finetuneRun.findMany({ orderBy: { createdAt: "desc" }, take: 12 }),
      db.finetuneRun.findMany({
        select: { symbol: true, interval: true, acc: true, auc: true, params: true },
        orderBy: { createdAt: "desc" },
        take: 4000,
      }),
    ]);
    // cùng luật champion với scanCore (0.2.86): rolling N run lv-0 — nhãn
    // "best" trên panel khớp với cái gate engine đang dùng, không lệch nguồn
    const champ = rollingChampions(
      hist.map((r) => ({ symbol: r.symbol, interval: r.interval, acc: r.acc, auc: r.auc, lv: lvOfRunParams(r.params) })),
      pval("CHAMP_WINDOW", CHAMP_WINDOW),
    );
    const latest: TrainRunLite[] = runs.map((r) => {
      const c = champ.get(`${r.symbol}|${r.interval}`);
      return {
        symbol: r.symbol,
        interval: r.interval,
        kind: r.kind,
        acc: r.acc,
        auc: r.auc,
        at: new Date(r.createdAt).getTime(),
        best: c != null && r.auc >= c.auc && r.acc >= c.acc,
      };
    });
    trainCache = { at: Date.now(), total, latest };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!trainCache) trainCache = { at: 0, total: 0, latest: [] };
  }
  return trainCache;
}

function invalidateTrainSnapshot(): void {
  trainCache = null;
  void trainSnapshot();
}

// ─── broadcast verdict snapshot (GET /api/engine → bcast) ────────────────────
// "phải dùng chung thuật toán và chung 1 database tại backend chứ!!" — bảng
// BcastVerdict là nguồn duy nhất: broadcast tick chấm mọi combo bằng
// bcast-gate.gateRow() và upsert vào đây; panel đọc snapshot này. Telegram
// chỉ đăng combo "pass" của CÙNG bảng đó. Cached 60s như trainSnapshot.

export interface BcastVerdictLite {
  symbol: string;
  interval: string;
  side: string;
  score: number;
  auc: number;
  acc: number;
  verdict: string;
  reason: string;
  at: number;
}

export interface BcastSnapshot {
  at: number;
  pass: number;
  total: number;
  cooldown: number;
  rows: BcastVerdictLite[];
}

let bcastCache: BcastSnapshot | null = null;

async function bcastSnapshot(): Promise<BcastSnapshot> {
  if (bcastCache && Date.now() - bcastCache.at < 60_000) return bcastCache;
  try {
    const rows = await db.bcastVerdict.findMany({
      orderBy: [{ verdict: "asc" }, { score: "desc" }],
      take: 200,
    });
    const lite: BcastVerdictLite[] = rows.map((r) => ({
      symbol: r.symbol,
      interval: r.interval,
      side: r.side,
      score: r.score,
      auc: r.auc,
      acc: r.acc,
      verdict: r.verdict,
      reason: r.reason,
      at: new Date(r.at).getTime(),
    }));
    bcastCache = {
      at: Date.now(),
      pass: lite.filter((r) => r.verdict === "pass").length,
      total: lite.length,
      cooldown: lite.filter((r) => r.reason.includes("cooldown")).length,
      rows: lite,
    };
  } catch {
    // DB down — keep whatever cache exists (or the empty snapshot)
    if (!bcastCache) bcastCache = { at: 0, pass: 0, total: 0, cooldown: 0, rows: [] };
  }
  return bcastCache;
}

function invalidateBcastSnapshot(): void {
  bcastCache = null;
  void bcastSnapshot();
}

async function universeCore(
  report: (patch: { progress?: { done: number; total: number; current: string }; extra?: Record<string, unknown> }) => void,
): Promise<Record<string, unknown>> {
  const { p, v } = eng();
  report({ progress: { done: 0, total: UNIVERSE.length, current: "" } });
  const out: UniverseRow[] = [];
  let i = 0;
  for (const sym of UNIVERSE) {
    try {
      const k = await fetchKlinesDirect(sym, UNIVERSE_INTERVAL, UNIVERSE_LOOKBACK_CANDLES);
      if (k.length >= UNIVERSE_MIN_CANDLES) out.push(scorePair(sym, k));
    } catch {
      // một pair lỗi không cản lần quét
    }
    i += 1;
    report({ progress: { done: i, total: UNIVERSE.length, current: sym } });
  }
  if (out.length === 0) return { top: 0 };
  const top = rankUniverse(out);
  // Previous ranking for Δ + anti-spam (identical top-N → skip Telegram)
  const prevRows = v.universe?.rows ?? [];
  const prevSyms = prevRows.slice(0, 10).map((r) => r.symbol.replace("USDT", ""));
  const prevFp = universeFingerprint(prevRows);
  const nextFp = universeFingerprint(top);
  const at = Date.now();
  v.universe = { rows: top, at };
  saveScanState({ universe: v.universe });
  // Universe Telegram: only when ranking changed OR first post after cold start
  if (tgReady() && p.cfg.broadcast) {
    try {
      if (prevFp && prevFp === nextFp) {
        console.log(`[engine] universe TG skipped — top-${nextFp.split("|").length} unchanged`);
      } else {
        await tgSendMessage(
          universeBroadcastText(top, { prevSyms, at }),
          "HTML",
        );
      }
    } catch (e) {
      console.error(`[engine] universe broadcast failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { top: top.length };
}

// ─── job lane submit helpers (used by /api/engine AND the scheduler) ─────────

export function submitScan(
  opts?: { pairs?: string[]; intervals?: string[] },
  triggerCycle = true,
): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const { p } = eng();
  // label đếm ĐÚNG số pair sẽ quét — mặc định đã đệm lên SCAN_PAIRS_TARGET
  const nPairs = (opts?.pairs ? opts.pairs : scanPairsFor(p.pairs)).length;
  const label = `scan:${nPairs}p${opts?.intervals ? `·${opts.intervals.join("+")}` : ""}`;
  const j = enqueueJob("scan", label, (report) => scanCore(report, opts, triggerCycle));
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitTrainAll(): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const j = enqueueJob("train", "all", (report) => trainCore(report, { mode: "all" }));
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitTrainSingle(sym: string, itv: string, persist = true): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const j = enqueueJob("train", `single:${sym} ${itv}${persist ? "" : "·view"}`, (report) =>
    trainCore(report, { mode: "single", sym, itv, persist }),
  );
  return { promise: j.promise, coalesced: j.coalesced };
}

export function submitUniverse(): { promise: Promise<Record<string, unknown>>; coalesced: boolean } {
  const j = enqueueJob("universe", "8h", (report) => universeCore(report));
  return { promise: j.promise, coalesced: j.coalesced };
}

// ─── broadcast tick — phán quyết "TOP coin" 5 phút (KHÔNG còn tự gửi Telegram) ─
// 0.2.35: "tin nhắn scan top 10 coin chỉ thông báo 8 tiếng 1 lần" — nhịp gửi
// Telegram của luồng scan chuyển hoàn toàn sang scanDigestTick (8h/lần, tin
// QUÉT LỆNH · TOP 10). Tick 5 phút này giữ nguyên NỘI DUNG phán quyết: quét
// tươi nếu già, chấm cổng mọi combo (kèm coherence) và ghi bảng BcastVerdict
// — panel web đọc mỗi nhịp, chỉ riêng TIN Telegram là 8h/lần.

async function broadcastTick(): Promise<void> {
  const { p, v } = eng();
  if (!p.cfg.broadcast || !p.syncedAt) return; // chỉ chấm — không cần Telegram-ready
  // fresh scan first — join the running scan lane instead of stacking a new one
  if (!v.scan || Date.now() - v.scan.at > SCAN_FRESH_MS) {
    try {
      await submitScan().promise;
    } catch {
      return; // scan failed — skip this broadcast, the next bucket retries
    }
  }
  // universe top-30 — nếu watchlist ∩ top-30 = ∅ thì quét nhanh riêng top-30
  const uniSyms = (v.universe?.rows ?? []).map((r) => r.symbol);
  const uniSet = new Set(uniSyms);
  if (uniSyms.length > 0 && !(v.scan?.rows ?? []).some((r) => uniSet.has(r.symbol))) {
    try {
      await submitScan({ pairs: uniSyms.slice(0, 30), intervals: ["1h", "4h"] }).promise;
    } catch {
      // quét nhanh hỏng — vẫn chạy gate trên snapshot cũ, verdict sẽ nói rõ
    }
  }
  const rows = v.scan?.rows ?? [];
  if (rows.length === 0) return;
  const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
  const state = loadBcastState();
  let built: Awaited<ReturnType<typeof buildTopCoinsMessage>> | null = null;
  try {
    // MỘT thuật toán gate — uniSet truyền thẳng vào gateRow, mọi combo đều
    // được chấm (kể cả ngoài universe) và phán quyết được ghi vào DB;
    // sp = cùng bộ ba ngưỡng chung mà entry/DCA đang dùng (cfg — panel chỉnh một chỗ)
    built = await buildTopCoinsMessage(rows, tickers, state, uniSet, {
      score: p.cfg.minScore,
      auc: p.cfg.minAuc,
      acc: p.cfg.minAcc,
    });
  } catch (e) {
    console.error(`[engine] broadcast build failed: ${e instanceof Error ? e.message : e}`);
    return;
  }
  if (!built) return; // phòng thủ — catch đã return, nhánh này chỉ để TS thu hẹp kiểu
  // verdicts → bảng BcastVerdict (custom.db) — nguồn chung panel + Telegram
  try {
    for (const vd of built.verdicts) {
      await db.bcastVerdict.upsert({
        where: { symbol_interval: { symbol: vd.symbol, interval: vd.interval } },
        create: {
          symbol: vd.symbol,
          interval: vd.interval,
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
        },
        update: {
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
          at: new Date(), // refresh mốc thời gian mỗi lần chấm gate — không thì `at` mãi giữ lần đầu ghi, lọc "recent" sẽ sai
        },
      });
    }
    invalidateBcastSnapshot();
  } catch (e) {
    console.error(`[engine] verdict persist failed: ${e instanceof Error ? e.message : e}`);
  }
  // 0.2.35 — KHÔNG gửi built.text nữa: tin scan trên Telegram chỉ 8h/lần qua
  // scanDigestTick (dưới). state.n/seen/lastB cũng chuyển theo (⚡NEW + cooldown
  // đếm theo lần GỬI, không phải lần chấm).
}

// ─── scan digest tick — tin "QUÉT LỆNH" ĐỀU ĐỊNH 8h/lần ──────────────────────
// "thêm tin nhắn scan lệnh vào telegram … tin nhắn scan top 10 coin chỉ thông
// báo 8 tiếng 1 lần". 0.2.45 — "điểm dưới điểm cài đặt thì khỏi post cho đỡ
// spam": chỉ gửi khi CÓ combo đạt cổng (kèm 1 dòng thị trường); 0 combo đạt →
// text null, im lặng — verdict vẫn ghi DB cho panel web trước khi check text.
// Lệch pha +4h so với bucket universe để hai tin dài không dồn một lúc.
async function scanDigestTick(): Promise<void> {
  const { p, v } = eng();
  if (!p.cfg.broadcast || !p.syncedAt || !tgReady()) return;
  // scan tươi trước — join lane đang chạy thay vì chồng thêm job mới
  if (!v.scan || Date.now() - v.scan.at > SCAN_FRESH_MS) {
    try {
      await submitScan().promise;
    } catch {
      return; // scan hỏng — bucket sau thử lại
    }
  }
  const rows = v.scan?.rows ?? [];
  if (rows.length === 0) return;
  const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
  const uniSet = new Set((v.universe?.rows ?? []).map((r) => r.symbol));
  const state = loadBcastState();
  let built: Awaited<ReturnType<typeof buildScanTop10Message>> | null = null;
  try {
    built = await buildScanTop10Message(rows, tickers, state, uniSet, {
      score: p.cfg.minScore,
      auc: p.cfg.minAuc,
      acc: p.cfg.minAcc,
    });
  } catch (e) {
    console.error(`[engine] scan digest build failed: ${e instanceof Error ? e.message : e}`);
    return;
  }
  if (!built) return;
  // phán quyết (kèm coherence) → bảng BcastVerdict — CÙNG một thuật toán
  try {
    for (const vd of built.verdicts) {
      await db.bcastVerdict.upsert({
        where: { symbol_interval: { symbol: vd.symbol, interval: vd.interval } },
        create: {
          symbol: vd.symbol,
          interval: vd.interval,
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
        },
        update: {
          side: vd.side,
          score: vd.score,
          auc: vd.auc,
          acc: vd.acc,
          verdict: vd.verdict,
          reason: vd.reason,
          at: new Date(), // refresh mốc thời gian mỗi lần chấm gate — không thì `at` mãi giữ lần đầu ghi, lọc "recent" sẽ sai
        },
      });
    }
    invalidateBcastSnapshot();
  } catch (e) {
    console.error(`[engine] digest verdict persist failed: ${e instanceof Error ? e.message : e}`);
  }
  if (!built.text) return; // scan rỗng sau enrich — im thay vì gửi tin rỗng
  const now = Date.now();
  state.n += 1;
  state.scan10 = now;
  for (const r of built.picked) {
    state.seen[`${r.symbol}-${r.interval}`] = now;
    state.lastB[r.symbol] = now;
  }
  saveBcastState(state);
  if (tgMuted("scan")) {
    console.log(`[engine] scan digest muted (TG_MUTE) — top ${built.picked.length} of ${rows.length} rows`);
    return;
  }
  try {
    await tgSendMessage(built.text, "HTML");
    console.log(`[engine] scan digest sent — top ${built.picked.length} of ${rows.length} rows`);
  } catch (e) {
    console.error(`[engine] scan digest send failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── suggestions resolve — score pending suggestions against live prices ─────

const intervalMs = (itv: string): number => {
  const map: Record<string, number> = {
    "1m": 60_000,
    "5m": 300_000,
    "15m": 900_000,
    "30m": 1_800_000,
    "1h": 3_600_000,
    "2h": 7_200_000,
    "4h": 14_400_000,
    "1d": 86_400_000,
    "1w": 604_800_000,
  };
  return map[itv] ?? 300_000;
};

async function resolveTick(): Promise<void> {
  try {
    const pending = await db.suggestion.findMany({
      where: { outcome: null, entryPrice: { gt: 0 } },
      orderBy: { createdAt: "asc" },
      take: 300,
    });
    if (pending.length === 0) return;
    const board = await fetchBoard24h().catch(() => null);
    if (!board) return;
    const now = Date.now();
    let resolved = 0;
    for (const s of pending) {
      const deadline = new Date(s.createdAt).getTime() + s.horizonBars * intervalMs(s.interval);
      if (deadline > now) continue;
      // 0.2.35 — giá tra TRỰC TIẾP từ board 24h (toàn bộ futures board) cho
      // ĐÚNG symbol của suggestion, kể cả cặp ngoài watchlist/universe (client
      // từng nộp giá hộ mỗi 5 phút — luồng đó đã xoá, resolve phải tự đủ)
      const perp = (aliasFuturesSymbol(s.symbol) ?? s.symbol).toUpperCase();
      const row = board.get(perp);
      const exit = row && row.price > 0 ? row.price : 0;
      if (exit <= 0) continue;
      const bias = s.bias as "LONG" | "SHORT" | "NEUTRAL";
      await db.suggestion.update({
        where: { id: s.id },
        data: {
          outcome: outcomeOf(bias, s.entryPrice, exit),
          exitPrice: exit,
          pnlPct: directionalPnl(bias, s.entryPrice, exit),
          resolvedAt: new Date(),
        },
      });
      resolved += 1;
    }
    if (resolved > 0) console.log(`[engine] resolved ${resolved} pending suggestion(s)`);
  } catch (e) {
    console.error(`[engine] resolve tick failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── paper-trade cycle (port of the client runCycle) ──────────────────────────

/**
 * LLM Risk Officer duyệt MỘT setup — dùng chung cho cả luồng regular entry
 * (cycleTick §2.5) và luồng FLIP (tryFlip): nạp bài học autopsy của cặp,
 * gọi llama, ghi llmLast (kể cả unreachable — hết "chốt chặn im lặng"), gửi
 * tin veto. LLM CHẾT thì tuỳ tham số LLM_FAIL_CLOSED: fail-open (mặc định) cho
 * qua đường XGBoost-only; fail-closed chặn (vetoed=true). Verdict trả về để
 * caller ghi vào cột llmVerdict/llmReason của lệnh (autopsy đối chiếu sau).
 * Setup kèm champ_check — champion–challenger: LLM thấy model đang đứng gần
 * hay xa đỉnh best-ever của cặp này (dữ liệu champion ĐƯỢC ĐỌC vào prompt).
 */
async function llmGate(
  row: ScanRow,
  side: "LONG" | "SHORT",
  slPct: number,
  tpPct: number,
  track?: string,
  /** isFlip=true khi duyệt FLIP (tryFlip) — lúc này engine nạp thêm
   *  recentFlipLessons (exitKind="flip" của cặp này) và truyền vào LlmSetup.
   *  flipLessons để LLM thấy hậu quả flip cụ thể thay vì chỉ entry lessons chung. */
  /** M3 — tradeLev = đòn bẩy THẬT lệnh sẽ mở (thiếu thì fallback p.leverage) */
  opts?: { isFlip?: boolean; tradeLev?: number },
): Promise<{ verdict: LlmVerdict | null; vetoed: boolean }> {
  const { p, v } = eng();
  const c = p.cfg;
  let vetoed = false;
  let lastVerdict: LlmVerdict | null = null;
  try {
    // learning loop: autopsy of closed orders of THIS pair itself (mới nhất
    // trước, ≤5 bài) đi kèm setup — Risk Officer phán trên hậu quả thật.
    const lessons = pval("AUTOPSY_ON", AUTOPSY_ON) ? await recentAutopsyLessons(row.symbol).catch(() => []) : [];
    // FLIP learning loop - only load when reviewing a flip: the SEPARATE autopsy of
    // lệnh exitKind="flip" cùng cặp. Tách khỏi entry lessons để LLM phán flip
    // trên bằng chứng flip (vd "4/5 flip gần đây thua vì whipsaw 1h").
    const flipLessons =
      opts?.isFlip && pval("AUTOPSY_ON", AUTOPSY_ON) ? await recentFlipLessons(row.symbol).catch(() => []) : [];
    if (lessons.length > 0 || flipLessons.length > 0)
      console.log(
        `[engine] LLM review ${row.symbol} ${row.interval}${opts?.isFlip ? " (FLIP)" : ""} — nạp ${lessons.length} bài autopsy + ${flipLessons.length} bài flip`,
      );
    const failClosed = c.llmFailClosed === true;
    // Cap at 90s by default — user reports reviews finish in ~1 min; 300s only
    // masked hangs from json_schema / wrong model id.
    const timeoutMs = Math.max(15_000, Math.min(180_000, (c.llmTimeoutSec || 90) * 1000));
    // SAME URL resolution as /ai ping — env wins so "Connected" matches review
    const ep = resolveLlmEndpoint({ url: c.llmUrl, model: c.llmModel });
    const openSessions = sessionOf(Date.now());
    const overlap = sessionOverlap(Date.now());
    let pairBull: number | undefined;
    let pairDrift: number | undefined;
    let uniScore: number | undefined;
    let vol7d: number | undefined;
    let volScore: number | undefined;
    try {
      const kl = await fetchKlinesDirect(row.symbol, "1h", 240);
      const st = sessionStats(kl);
      const cur = st.find((x) => openSessions.includes(x.key)) ?? st[0];
      pairBull = cur?.bullPct ?? undefined;
      pairDrift = cur?.driftPct ?? undefined;
      const uni = scorePair(row.symbol, kl);
      uniScore = uni.score;
      vol7d = uni.quoteVolume7d;
      volScore = uni.volScore;
    } catch {}
    const verdict = await llmReview(
      ep.url,
      ep.model,
      {
      symbol: row.symbol,
        interval: row.interval,
        side,
        prob: row.prob,
        confidence: row.confidence,
        auc: row.auc,
        acc: row.acc,
        slPct,
        tpPct,
        // M3 fix — Risk Officer phán trên đòn bẩy THẬT lệnh sẽ mở (tradeLev sau
        // clampLev+stakeCompLev), không phải p.leverage của cfg — liq_check/fee_check
        // trước đây đánh giá sai hoàn toàn.
        leverage: opts?.tradeLev ?? p.leverage,
        // RISK ENVELOPE — Risk Officer thấy ĐÚNG stake engine sẽ cam (sau kẹp
        // trần), không phải số trên panel; prompt dòng risk phản ánh số thật.
        stakePct: clampStake(c.riskPct),
        horizon: row.horizon,
        samples: row.samples,
        score: row.score,
        gatePassed: true, // caller already passed gate + noise band
        track,
        ...(row.champAuc ? { champAuc: row.champAuc, champAcc: row.champAcc } : {}),
        sessionOpen: openSessions.join("+"),
        sessionOverlap: overlap,
        sessionBullPct: pairBull,
        sessionDriftPct: pairDrift,
        universeScore: uniScore,
        quoteVolume7d: vol7d,
        volScore: volScore,
        lessons: lessons.length > 0 ? lessons : undefined,
        flipLessons: flipLessons.length > 0 ? flipLessons : undefined,
      },
      timeoutMs,
    );
    lastVerdict = verdict;
    if (verdict) {
      p.llmLast = {
        symbol: row.symbol,
        interval: row.interval,
        side,
        verdict: verdict.verdict,
        reason: verdict.reasons[0] ?? "",
        ms: verdict.ms ?? 0,
        at: Date.now(),
      };
      persistEngine();
    } else {
      p.llmLast = {
        symbol: row.symbol,
        interval: row.interval,
        side,
        verdict: "unreachable",
        reason: failClosed
          ? "llama-server unreachable — fail-CLOSED blocks this entry"
          : "llama-server unreachable — fail-OPEN lets XGB entry through (default)",
        ms: timeoutMs,
        at: Date.now(),
      };
      persistEngine();
      if (failClosed) {
        vetoed = true;
        v.lastCycleStatus = `LLM unreachable — fail-closed blocks ${row.symbol} ${row.interval}`;
      }
    }
    if (verdict && verdict.verdict === "skip") {
      vetoed = true;
      v.lastCycleStatus = `LLM veto ${row.symbol} ${row.interval}`;
      if (tgReady() && !tgMuted("veto")) void tgSendMessage(msgLlmVeto(row, verdict), "HTML");
    }
  } catch {
    if (c.llmFailClosed === true) {
      vetoed = true;
      v.lastCycleStatus = `LLM error — fail-closed blocks ${row.symbol} ${row.interval}`;
    }
  }
  return { verdict: lastVerdict, vetoed };
}


// B 0.3.4 — dynamic leverage 5x-20x theo score + ATR
// score vừa đủ gate -> 5x, mạnh +15 điểm -> 20x, ATR to -> tự hạ lev
// Trần cứng 20x — không bao giờ vượt, dù score cao tới đâu

// ─── AGENTS — nguồn duy nhất: ./agent-presets (UI + engine + digest cùng số) ──
function applyAgentPreset(cfg: any): any {
  const id = (cfg?.agent || "HERCULES") as AgentId;
  if (id === "OLYMPUS") return cfg; // OLYMPUS locked — chưa map, giữ cfg hiện tại
  const pr = AGENT_PRESETS[id] || AGENT_PRESETS.HERCULES;
  // Giữ runTf user enabled/tắt — preset Agent không được ghi đè TF
  return { ...cfg, ...pr, runTf: cfg?.runTf?.length ? cfg.runTf : [...pr.runTf] };
}

export function dynLeverage(score: number, minScore: number, atrPct: number): number {
  const scorePart = 5 + Math.min(15, Math.max(0, score - minScore)) * 1.0;
  const volPart = Math.max(0.33, Math.min(1, 0.6 / Math.max(0.3, atrPct)));
  const lev = Math.round(scorePart * volPart);
  return Math.min(20, Math.max(5, lev));
}

// stake nho -> lev lon bu notional: stake 10% => x1, stake 2% => x5, cap 25
function stakeCompLev(baseLev: number, stakePct: number): number {
  const comp = 10 / Math.max(1, stakePct);
  return Math.min(25, Math.max(5, Math.round(baseLev * comp)));
}

// (ledgerCapitalNow đã xoá — dead code: công thức vốn duy nhất sống trong
// readAutoState (autostate.ts: wallet.capital ?? 1000 + ΣΔ full history) và
// mirror ở POST /api/autotrade open; không ai gọi hàm này nữa.)

// ─── PENDING 5-MIN SETTLE — chạy đầu cycleTick ─────────────────────────
// Pending chờ đúng 5 phút: hết hạn mới xét. Stake chỉ khi BOTH:
//  (1) giá live chạm entry ±0.5%, (2) gate còn pass trên scan row mới nhất
//       (bias == side, score >= minScore, auc/acc >= floors).
// Fail 1 trong 2 → cancel_pending, pnl 0, vốn không đổi, autopsy lesson gửi office relearn.
async function settlePendings(): Promise<void> {
  const pendings = await db.autoTrade.findMany({ where: { status: "pending" }, orderBy: { entryTime: "asc" } });
  if (!pendings.length) return;
  const { p, v } = eng();
  const c = p.cfg as any;
  const now = new Date();
  for (const pend of pendings) {
    if (!isPendingExpired(pend.entryTime, pend.interval, now)) continue;
    let live = 0;
    try { live = await closePriceOf(pend.symbol, pend.interval); } catch { live = 0; }
    if (!live) live = pend.entryPrice;
    const fresh = (v.scan?.rows ?? []).find((r: any) => r.symbol === pend.symbol && r.interval === pend.interval);
    const gatePass = !!fresh && fresh.bias === (pend.side === "SHORT" ? "SHORT" : "LONG")
      && (fresh.score ?? 0) >= (c.minScore ?? 0)
      && (fresh.auc ?? 1) >= ((c as any).minAuc ?? 0)
      && (fresh.acc ?? 100) >= ((c as any).minAcc ?? 0);
    const touched = priceTouched(pend.entryPrice, live);
    if (gatePass && touched) {
      const updated = await db.autoTrade.update({ where: { id: pend.id }, data: { status: "open", entryTime: now } });
      const trade = serialize(updated);
      mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, trade.leverage ?? 1, trade.stakePct ?? 100);
      warnedOf(trade.id); dcaOf(trade.id, trade.stakePct ?? 100, trade.entryPrice);
      v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice} — pending promoted after gate and price-touch confirmation`;
      try {
        const stNow = await readAutoState();
        await tgSendMessage(msgOpen(trade, Number(stNow.capital ?? 0), undefined, (await readUnifiedSettled().catch(() => null))?.balance), "HTML", { dedupeKey: `open:${pend.id}` });
      } catch (e) { console.error(`[engine] Telegram OPEN (pending promote) fail ${pend.symbol}:`, e); }
      console.log(`[engine] PENDING PROMOTE ${pend.symbol} ${pend.interval} ${pend.side} @ ${pend.entryPrice} — gate + touch pass after 5 min`);
    } else {
      await db.autoTrade.update({ where: { id: pend.id }, data: { status: "closed", exitKind: "cancel_pending", exitPrice: live, exitTime: now, pnlPct: 0, autopsy: JSON.stringify({ outcome: "cancel_pending", tag: "pending_cancel_5min", why: [`gatePass=${gatePass} touched=${touched} live=${live} entry=${pend.entryPrice} score=${fresh?.score ?? null} bias=${fresh?.bias ?? null}`, "pending expired after exactly 5 min — gate or price touch failed, no stake"], lesson: "pending_cancel_5min: do not re-enter same package immediately, office relearn" }) } });
      v.lastCycleStatus = `${pend.symbol} ${pend.interval} ${pend.side} — pending cancelled after gate=${gatePass}, price touch=${touched}`;
      try { await tgSendMessage(`❌ CANCEL PENDING ${pend.symbol} ${pend.interval} ${pend.side} @ ${pend.entryPrice} — 5-minute window expired; gate=${gatePass}, price touch=${touched}; no stake was used.`, "HTML", { dedupeKey: `cancel_pending:${pend.id}` }); } catch {}
      console.log(`[engine] PENDING CANCEL ${pend.symbol} ${pend.interval} ${pend.side} — gate=${gatePass} touch=${touched} after 5 min`);
    }
  }
  persistEngine();
}

async function cycleTick(): Promise<void> {
  await settlePendings(); // MARK: settle pending cũ còn sót (promote ngay, không đợi)
  const { p, v } = eng();
  const c = p.cfg;
  if (!c.on || !p.syncedAt) return;
  v.lastCycleAt = Date.now();
  v.lastGatePass = null;
  v.lastGateBlock = null;
  try {
    const st = await readAutoState();

    // 0.3.2 — DQF: sàn chất lượng ĐỘNG học từ toàn bộ Elliott session (bảng
    // AutoTrade, mỗi lệnh có auc/acc/score lúc vào). Một lần đo/quyết mỗi cycle
    // — cả flip lẫn vào-lệnh bên dưới đều dùng sàn HIỆU LỰC này (override lớp
    // ngoài cfg panel; tắt/đủ mẫu thì passthrough cfg — xem src/lib/dqf.ts).
    const fl = await dqfTick(c);
    if (fl.src === "dqf" && (fl.minScore !== c.minScore || fl.minAuc !== c.minAuc || fl.minAcc !== c.minAcc)) {
      console.log(`[engine] effective DQF floors: Score ${c.minScore}→${fl.minScore} · AUC ${c.minAuc.toFixed(2)}→${fl.minAuc.toFixed(2)} · ACC ${c.minAcc}→${fl.minAcc}`);
    }

    // 1) manage the open position against the live price
    const opens = st.opens ?? (st.open ? [st.open] : []);
    for (const open of opens) {
      const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
      const price = tickers[open.symbol]?.price ?? 0;
      if (price > 0) {
        // 1.0) 0.3.3 — MỘT luồng chấm thoát dùng chung với watcher (evalExit):
        // trailing / liq / TP1-runner / TP2 / runner-trail / SL-confirm / DCA-at-stop
        const ex = await evalExit(open, price);
        if (ex?.closed) {
          const closed = ex.closed;
          v.lastCycleStatus = `${closed.symbol} ${closed.interval} closed ${closed.exitKind ?? ""}`;
          void notifyClosed(closed);
          continue; // da dong 1 lenh - sang lenh ke — the next cycle re-evaluates entry
        }
        if (ex?.tp1 || ex?.dca || ex?.pending) {
          v.lastCycleStatus = ex.tp1
            ? `${open.symbol} ${open.interval} TP1 partial — runner continues (SL at breakeven)`
            : ex.dca
              ? `${open.symbol} ${open.interval} DCA — position retained, SL/TP re-anchored`
              : `${open.symbol} ${open.interval} SL awaiting confirmation (shallow wick)`;
          continue; // trạng thái mới đã ghi — next cycle quản lý tiếp
        }
        const roi = roiOf(open.side, open.entryPrice, price, open.leverage);
        const base = `${open.symbol} ${open.interval} ${open.side} · ROI ${roi >= 0 ? "+" : ""}${roi.toFixed(2)}%`;
        // 1.5) AUTO-FLIP — thị trường luôn biến động, dự báo chỉ là dự báo:
        // scan (5 phút/lần) thấy tín hiệu NGƯỢC phía lệnh đủ tin cậy trên
        // CÙNG cặp/khung → đóng old order + mở lệnh đảo chiều NGAY this cycle
        // (flipDecision quyết định "đủ tin cậy"; tryFlip thực hiện đóng/mở).
        if (!c.autoFlip) {
          v.lastCycleStatus = base;
          continue;
        }
        const scan = v.scan && Date.now() - v.scan.at <= SCAN_TTL ? v.scan : null;
        const row = scan?.rows.find((r) => r.symbol === open.symbol && r.interval === open.interval);
        // flip cooldown — anti-churn: nếu combo just flipped, đợi flipCooldownMin
        // phút mới cho flip again. 0 = tắt (giữ hành vi cũ). Trade list newest-first.
        const flipCd = flipCooldownLeft(st.trades, open.symbol, open.interval, c.flipCooldownMin);
        if (flipCd > 0) {
          v.lastCycleStatus = `${base} · flip cooldown: ${flipCd}m remaining`;
          continue;
        }
        const d = flipDecision(open, row, { ...c, minScore: fl.minScore, minAuc: fl.minAuc, minAcc: fl.minAcc });
        if (d.ok && row) {
          // tryFlip tự ghi status mọi nhánh (flip done / LLM chặn / lỗi) —
          // trả xong là this cycle xong, new order sống độc lập từ next cycle
          await tryFlip(open, row, price);
          continue;
        }
        // có tín hiệu ngược chiều nhưng chưa đạt ngưỡng → hiện rõ LÝ DO chờ,
        // không âm thầm; model đồng thuận/NEUTRAL → giữ status ROI như cũ
        v.lastCycleStatus =
          row && row.bias !== "NEUTRAL" && row.bias !== open.side ? `${base} · flip waiting: ${d.why}` : base;
      }
    }

    // 2) no open position → rank the scan and enter the best tradeable row
    let rows = v.scan?.rows ?? [];
    // N1 — chốt phiên bản scan cycle này tiêu thụ NGAY LÚC ĐỌC rows; nếu scan
    // mới lưu về sau dòng này thì markScanConsumed sẽ giữ queued cho nhịp sau.
    let consumedScanAt = v.scan?.at ?? 0;
    if (rows.length === 0 || Date.now() - (v.scan?.at ?? 0) > SCAN_TTL) {
      v.lastCycleStatus = "Scanning";
      try {
        await submitScan(undefined, false).promise;
        rows = v.scan?.rows ?? [];
        consumedScanAt = v.scan?.at ?? 0; // rescan xong — cycle tiêu thụ scan mới này
      } catch {
        v.lastCycleStatus = "Scan failed";
        return;
      }
    }
    cycleCoordinator.markScanConsumed(consumedScanAt);
    if (rows.length === 0) {
      v.lastCycleStatus = "Scan returned no candidates";
      return;
    }
    const { allInCooldown, cands, regressedCount, blocked } = bestTradeableAvoid(
      rows,
      fl.minAuc,
      fl.minAcc,
      st.trades,
      c.cooldownMin,
      c.whaleFilter,
      pval("NOISE_BAND", NOISE_BAND),
      fl.minScore,
      p.leverage, // EV gate (0.2.89) — dùng đòn bẩy thật của lệnh kế
    );
    // walk the ranked candidates: regressed/cooldown-blocked combos are skipped,
    // then the chase guard rejects same-side re-entries until price has reversed
    // back through the level that stopped us ("SL xong vào lại giá cao hơn" → hết)
    const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
    // COMBO MEMORY (0.2.86) — combo đang thua streak dài / net ROI cửa book gần
    // nhất quá âm bị tạm type: AUC/ACC không đo được hiệu quả live, book dry-run
    // mới là sự thật. Knob MEM_* chỉnh runtime trên /ai (0 = tắt tầng đó).
    const memCfg = {
      loseStreak: pval("MEM_LOSE_STREAK", MEM_LOSE_STREAK),
      netFloor: pval("MEM_NET_FLOOR", MEM_NET_FLOOR),
      lookback: pval("MEM_LOOKBACK", MEM_LOOKBACK),
    };
    let best: ScanRow | null = null;
    let price = 0;
    let guardBlocked = 0;
    let memBlocked = 0;
    let memWhy = "";
    let waitingForScanPrice: { candidate: ScanRow; targetPrice: number; driftPct: number } | null = null;
    // ── WYCKOFF PRE-FILTER — quét trước, không chặn sau ──
    // C Wyckoff là cổng vào: LONG nào không có Spring/SOS ở nến ngày thì loại
    // ngay khỏi cands, khỏi tốn công tính SL/TP dyn + noise + LLM.
    // SHORT không đụng (book B SHORT đang net +45%). A Vulcan chỉ fallback khi
    // cands rỗng sau pre-filter — không chạy song song với B.
    // TP/SL/Trail/Flip/UT là Execution chung — A/B/C đều dùng chung.
    {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const kept: typeof cands = [];
      let wyBlocked = 0;
      for (const cand of cands) {
        if (cand.bias !== "LONG") { kept.push(cand); continue; }
        try {
          const wy = await wyckoffLongGate(cand.symbol, wyUniverse, cand.interval);
          const liq = await liquidShortGate(cand.symbol, wyUniverse, cand.interval).catch(() => ({ ok: false, reason: "liquid gate error - fail-open as fail" } as any));
          const xor = liquidXorDecision(wy.ok, liq.ok, "LONG", (wy as any).failOpen, (liq as any).failOpen);
          if (!xor.approve) { wyBlocked++; (cand as any).score = Math.max(0, ((cand as any).score ?? 0) - 5); (cand as any).wyPenalty = true; }
// Prob <60% huong ve lenh: avg +0.39, win 68.1% - phat -5, khong chan han de giu mau hoc
          const probToward = cand.bias === "LONG" ? (cand as any).prob ?? 0.5 : 1 - ((cand as any).prob ?? 0.5);
          if (probToward < 0.60) { (cand as any).score = Math.max(0, ((cand as any).score ?? 0) - 5); (cand as any).probPenalty = true; }
          kept.push(cand);
        } catch { kept.push(cand); }
      }
      if (wyBlocked > 0) console.log(`[engine] Wyckoff pre-filter (memory v0.3.50, C -5 penalty without exclusion) — excluded ${wyBlocked}/${cands.length} LONG candidates without Spring/SOS; ${kept.length} remain`);
      cands.splice(0, cands.length, ...kept);
    }
    const openKeys = new Set((st.opens ?? (st.open ? [st.open] : [])).map((o) => `${o.symbol}|${o.interval}`));
    for (const cand of cands) {
      if (openKeys.has(`${cand.symbol}|${cand.interval}`)) continue; // multi: combo nay da co lenh
      const px = await markPriceOf(cand.symbol, cand.interval);
      if (px <= 0) continue;
      if (slCooldownLeft(st.trades, cand.symbol, cand.interval, c.cooldownMin) !== 0) continue;
      if (!passesChaseGuard(st.trades, cand.symbol, cand.interval, cand.bias, px)) {
        guardBlocked++;
        continue;
      }
      const mem = comboMemoryOf(st.trades, cand.symbol, cand.interval, memCfg.lookback);
      const why = comboMemoryReason(mem, memCfg.loseStreak, memCfg.netFloor);
      if (why) {
        memBlocked++;
        if (!memWhy) memWhy = `${cand.symbol} ${cand.interval}: ${why}`;
        continue;
      }
      const priceDecision = entryPriceDecision(px, cand.scanPrice);
      if (priceDecision.kind === "wait") {
        waitingForScanPrice ??= {
          candidate: cand,
          targetPrice: priceDecision.targetPrice,
          driftPct: priceDecision.driftPct,
        };
        guardBlocked++;
        continue;
      }
      best = cand;
      price = priceDecision.entryPrice;
      break;
    }
    if (!best) {
      const memTag = memBlocked > 0 ? ` · ${memBlocked} losing combo(s) in memory` : "";
      // 0.3.1 — "no tradeable combo" phải NÓI LÝ DO: ghép đếm từng cổng chặn
      // (chỉ hiện cổng > 0). Trước đây status trơ khi bảng scan vẫn đầy signal
      // → không ai biết dry-run đứng yên vì sàn chất lượng / whale / noise
      // band / sàn SHORT / EV gate cổng nào.
      const why = [
        blocked.floor > 0 ? `floor ${blocked.floor}` : "",
        blocked.regress > 0 ? `regress ${blocked.regress}` : "",
        blocked.whale > 0 ? `whale ${blocked.whale}` : "",
        blocked.band > 0 ? `noise ${blocked.band}` : "",
        blocked.shortMin > 0 ? `short ${blocked.shortMin}` : "",
        blocked.ev > 0 ? `EV ${blocked.ev}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const whyTag = why ? ` (${why})` : "";
      const floorTag = blocked.floor > 0
        ? ` · floor score≥${fl.minScore} AUC≥${fl.minAuc.toFixed(2)} ACC≥${fl.minAcc}%`
        : "";
      if (cands.length === 0 && rows.length > 0) {
        console.log(`[engine] 0 combo tradeable — ${rows.length} scan rows${whyTag}`);
      }
      v.lastCycleStatus =
        waitingForScanPrice
          ? `Waiting for ${waitingForScanPrice.candidate.symbol} ${waitingForScanPrice.candidate.interval} to revisit scan price ${waitingForScanPrice.targetPrice} (${waitingForScanPrice.driftPct.toFixed(2)}% away)`
          : guardBlocked > 0
          ? `Price guard — waiting for price to return (${guardBlocked} combos)${memTag}`
          : allInCooldown
            ? regressedCount > 0
              ? `all in cooldown · ${regressedCount} combo regress${memTag}`
              : `all in cooldown${memTag}`
            : regressedCount > 0
              ? `no tradeable combo · ${regressedCount} regress${whyTag}${floorTag}`
              : memBlocked > 0
                ? `Best candidate blocked by loss memory — ${memWhy}${floorTag}`
                : `no tradeable combo${whyTag}${floorTag}`;
      if (memBlocked > 0) console.log(`[engine] combo memory blocked ${memBlocked} combo(s), for example ${memWhy}`);
      return;
    }
    v.lastCycleStatus = `${best.symbol} ${best.interval} passed the scan gate; applying entry filters`;

    // 2.2) live DYNAMIC levels at entry (tpMode "dyn") — pair × time × volume:
    // ATR%(pair·khung) × heat(TR 5 nến gần vs ATR) × vol(20 vs 100 nến), đo
    // tại THỜI ĐIỂM entry. ROI không còn là số cứng — mỗi coin, mỗi phút,
    // mỗi chế độ volume một bộ SL/TP riêng.
    const coef = best.atrCoef > 0 ? best.atrCoef : c.atrCoef;
    let live: { slPct: number; tpPct: number; atrPct: number; heatMul: number; volMul: number } | null = null;
    if (c.tpMode === "dyn") {
      try {
        // 0.3.0 — TP = SL × RR_TP_RATIO (tune-2 cấp 2): ratio trước đây cứng 1.4
        // trong dynLevelsAtEntry, giờ là tham số runtime — đề xuất RR cấp 2 áp
        // được ngay tick kế tiếp mà không cần build lại.
        live = dynLevelsAtEntry(await fetchKlinesDirect(best.symbol, best.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO));
      } catch {
        // fail-open — keep the train-time scan-row levels
      }
      if (live && (Math.abs(live.heatMul - 1) > 0.01 || Math.abs(live.volMul - 1) > 0.01)) {
        console.log(
          `[engine] SL/TP dyn @ ${best.symbol} ${best.interval}: ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)} (pair/time/volume)`,
        );
      }
    }
    const entrySl = c.tpMode === "manual" ? c.slPct : c.tpMode === "dyn" && live ? live.slPct : best.slPct;
    const entryTp = c.tpMode === "manual" ? c.tpPct : c.tpMode === "dyn" && live ? live.tpPct : best.tpPct;
    // 2.3) SL/TP × LEVERAGE (0.2.72) — khoảng cách chuẩn hoá theo đòn bẩy để
    // ROI-at-SL không phình theo lev (lin: ref/lev, chỉ thu hẹp khi lev > ref)
    // + mui an toàn thanh khoản (SL ≤ TP_LIQ_SAFE% đường tới liq — áp MỌI mode,
    // manual chỉ bỏ qua scale, không bỏ qua mui). R:R giữ nguyên.
    // B 0.3.4 — dynamic lev riêng cho lệnh này (không dùng p.leverage chung)
    let tradeLev = clampLev(dynLeverage(best.score, c.minScore, live?.atrPct ?? entrySl));
    console.log(`[engine] B 0.3.4 dynLev @ ${best.symbol} ${best.interval}: score ${best.score.toFixed(2)} · ATR ${(live?.atrPct ?? entrySl).toFixed(2)}% -> x${tradeLev}`);
    let levScale = c.tpMode === "manual" ? 1 : levNormScale(tradeLev);
    let adj = levAdjSlTp(entrySl, entryTp, levScale, tradeLev);
    let finalSl = adj.slPct;
    let finalTp = adj.tpPct;
    // B 0.3.4 — SL-noise guard: SL phải >= 0.8x ATR, nếu không skip
    // (SL nằm trong noise = bị quét như lệnh FLOKI cũ)
    const atrNow = live?.atrPct ?? entrySl;
    // 5m SL floor: SL không được dưới max(1.5x ATR, 0.80%) — chống quét trên TF nhỏ
    // dù lev-norm / ref có bị đổi lại. TP kéo theo cùng hệ số để giữ R:R.
    if (best.interval === "5m") {
      const slFloor = Math.max(atrNow * 2.5, Math.max(0.6, 4 / tradeLev));
      if (finalSl < slFloor) {
        const k = slFloor / finalSl;
        finalSl = slFloor;
        finalTp = finalTp * k;
      }
    }
    if (finalSl < atrNow * 0.8) {
      console.log(`[engine] B 0.3.4 noise_block ${best.symbol} ${best.interval} — SL ${finalSl.toFixed(2)}% < 0.8x ATR ${atrNow.toFixed(2)}% -> skip`);
      v.lastCycleStatus = `Noise filter blocked ${best.symbol} — SL is below 0.8x ATR`;
      return;
    }
    if (finalSl !== entrySl || finalTp !== entryTp) {
      console.log(
        `[engine] SL/TP lev-adjust @ ×${tradeLev}: ${(entrySl*tradeLev).toFixed(2)}/${(entryTp*tradeLev).toFixed(2)}% ROI → ${(finalSl*tradeLev).toFixed(2)}/${(finalTp*tradeLev).toFixed(2)}% ROI (scale ${levScale.toFixed(2)} · liq-cap ${((pval("TP_LIQ_SAFE", TP_LIQ_SAFE) / 100) * (100 / tradeLev)).toFixed(2)}%)`,
      );
    }

    // 2.4a) EVOLUTION GATE (SPY) - autopsyGate la gate chan that, khong chi bao cao.
    // BLOCK -> chan mo lenh + Telegram 1 lan/episode (dedupe). REQUIRE_CONFIRM LV1 -> cho qua, can xac nhan.
    // LV2 van scan o observe/paper (scan khong bi chan, chi chan mo lenh). Loi DB -> PASS fail-open.
    try {
      const evo = await autopsyGate(best.symbol, best.interval);
      if (evo.decision === "BLOCK") {
        const lv = evo.reason.includes("LV2") ? "LV2" : "BLOCK";
        const st = (evo as any).stats;
        const statsLine = st ? `100 trades: wrong-direction ${st.wrong100}/${st.total100} (${st.wrongRate100}% of losses) | 24h: wrong ${st.g24}/30` : `24h wrong ${evo.wrongCount}`;
        const msg = `🚫 EVOLUTION ${lv} BLOCK — ${best.symbol} ${best.interval} ${best.bias}\n${evo.reason}\n📊 ${statsLine}\n📚 ${(evo.lessons[0] ?? "").slice(0, 200)}\n➡️ Next: do not open a new position. LV2 continues scanning in observe/paper mode but does not trade.\n🔓 Resume when: 24h wrong-direction count is below 3, or one candle closes in the correct direction with a confirming 5m trend (LV1 confirmation).`;
        console.log(`[engine] EVOLUTION BLOCK ${best.symbol} ${best.interval} - ${evo.reason} | ${statsLine}`);
        v.lastCycleStatus = `EVOLUTION ${lv} BLOCK ${best.symbol} — ${evo.reason}`;
        if (tgReady() && !tgMuted("veto")) void tgSendMessage(msg, "HTML", { dedupeKey: `evo-block:${best.symbol}:${best.interval}:${evo.wrongCount}:${new Date().toISOString().slice(0, 10)}` });
        return;
      }
      if (evo.decision === "REQUIRE_CONFIRM") {
        console.log(`[engine] EVOLUTION LV1 REQUIRE_CONFIRM ${best.symbol} ${best.interval} - ${evo.reason} — allowing entry after one candle closes in the correct direction with a confirming 5m trend`);
      }
    } catch (e) { console.log(`[engine] autopsyGate error ${best.symbol} - fail-open`, e); }
    // 2.4a2) BTC TREND FILTER - filter moi, khong sua Entry/Exit logic.
    // LONG alt trong BTC trend_down = danh nguoc song thi truong -> BLOCK (0.3.4
    // blanket, mac dinh). 0.5.85c: bat BTC_TREND_LONG_CONDITIONAL=1 de chuyen
    // sang DIEU KIEN (doi xung canh SHORT 2.4a2b): chi chane khi 3 nen DONG
    // cuoi cua alt cung di XUONG (duoi nguoc dong luong); alt tu di len ->
    // PASS. Mac dinh TAT vi mau LONG trend_down moi n=1 (+3.63%) — cho regime
    // scoreboard du mau roi bat. Knob BTC_TREND_LONG_BLOCK=0 tat toan bo.
    // BTCUSDT tu no thi skip. unknown/chop/range/trend_up -> PASS fail-open.
    if (best.bias === "LONG" && best.symbol !== "BTCUSDT" && String(pval("BTC_TREND_LONG_BLOCK", "1")) !== "0") {
      try {
        const btcKl = await fetchKlinesDirect("BTCUSDT", best.interval, 30);
        const btcRegime = computeRegime(btcKl);
        if (btcRegime === "trend_down") {
          let block = true; // 0.3.4 blanket mac dinh
          if (String(pval("BTC_TREND_LONG_CONDITIONAL", "0")) === "1") {
            let prevAgainst: boolean | null = null;
            try {
              const altKl = await fetchKlinesDirect(best.symbol, best.interval, 5);
              const dir = altPrevDir(altKl, 3);
              prevAgainst = dir === "down" ? true : dir === "up" ? false : null;
            } catch { prevAgainst = null; }
            block = regimeBlocksSide("LONG", btcRegime, prevAgainst);
          }
          if (block) {
            const msg = `🚫 BTC TREND BLOCK — ${best.symbol} ${best.interval} LONG\nBTC ${best.interval} regime=trend_down (SMA10 < SMA20, slope < -0.15%)${String(pval("BTC_TREND_LONG_CONDITIONAL", "0")) === "1" ? " VÀ 3 nến đóng cuối của " + best.symbol + " đi XUỐNG" : ""} — this altcoin LONG would trade against BTC's trend.\n➡️ Next: wait for BTC to leave trend_down (trend_up / range / chop) before opening an altcoin LONG.\n🔓 Resume when: BTC regime is no longer trend_down.`;
            console.log(`[engine] BTC TREND BLOCK LONG ${best.symbol} ${best.interval} - BTC ${best.interval} trend_down${String(pval("BTC_TREND_LONG_CONDITIONAL", "0")) === "1" ? " + alt prev 3 bars down" : ""}`);
            v.lastCycleStatus = `BTC TREND BLOCK LONG ${best.symbol} — BTC ${best.interval} trend_down`;
            if (tgReady() && !tgMuted("veto")) void tgSendMessage(msg, "HTML", { dedupeKey: `btc-block:${best.symbol}:${best.interval}:${new Date().toISOString().slice(0, 10)}` });
            return;
          }
        }
      } catch (e) { console.log(`[engine] BTC trend filter error ${best.symbol} - fail-open`, e); }
    }
    // 2.4a2b) BTC TREND FILTER — cánh SHORT (0.5.85c), ĐIỀU KIỆN theo động lượng
    // 3 NẾN ĐÃ ĐÓNG của chính alt (khớp measure entry-1d). Failure mode thật
    // từ vận hành: "thị trường đi lên mà bot toàn SHORT rồi SL" — nhưng measure
    // 1d 02/12 (n=73) cho thấy trọn cell trend_up·SHORT không phải là máu:
    // prev=with (alt tự rơi) WR 91% avg +1.73%, chỉ prev=against (3 nến trước
    // của coin đi lên ngược chiều SHORT) WR 43% avg −5.20%. Vậy BTC trend_up
    // là điều kiện CẦN chứ chưa ĐỦ: block chỉ khi 3 nến đóng cuối của alt
    // cũng đi lên (đuổi ngược động lượng cả BTC lẫn coin).
    // BTCUSDT tự nó bỏ qua; tắt bằng params BTC_TREND_SHORT_BLOCK=0. Nến alt
    // không lấy được → fail-open PASS (gate không được giết engine).
    if (best.bias === "SHORT" && best.symbol !== "BTCUSDT" && String(pval("BTC_TREND_SHORT_BLOCK", "1")) !== "0") {
      try {
        const btcKl = await fetchKlinesDirect("BTCUSDT", best.interval, 30);
        const btcRegime = computeRegime(btcKl);
        if (btcRegime === "trend_up") {
          // 3 nến ĐÃ ĐÓNG cuối của alt (bỏ nến đang chạy): up = đuổi SHORT
          // ngược động lượng, down = prev=with (WR 91%), null = fail-open.
          let prevAgainst: boolean | null = null;
          try {
            const altKl = await fetchKlinesDirect(best.symbol, best.interval, 5);
            const dir = altPrevDir(altKl, 3);
            prevAgainst = dir === "up" ? true : dir === "down" ? false : null;
          } catch { prevAgainst = null; }
          if (regimeBlocksSide("SHORT", btcRegime, prevAgainst)) {
            const msg = `🚫 BTC TREND BLOCK — ${best.symbol} ${best.interval} SHORT\nBTC ${best.interval} regime=trend_up (SMA10 > SMA20, slope > +0.15%) VÀ 3 nến đóng cuối của ${best.symbol} đi LÊN — lệnh SHORT này đuổi ngược động lượng cả BTC lẫn chính coin.\n➡️ Next: chờ ${best.symbol} đóng đủ nến đi xuống (hoặc BTC rời trend_up) rồi SHORT lại.\n🔓 Resume when: BTC không còn trend_up, hoặc 3 nến đóng cuối của coin đi xuống.`;
            console.log(`[engine] BTC TREND BLOCK SHORT ${best.symbol} ${best.interval} - BTC ${best.interval} trend_up + alt prev3 ${prevAgainst ? "UP" : "?"}`);
            v.lastCycleStatus = `BTC TREND BLOCK SHORT ${best.symbol} — BTC ${best.interval} trend_up + alt going up`;
            v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: "SHORT", score: best.score, gate: "B", gateName: "BtcTrend", reason: `BTC ${best.interval} trend_up + alt prev3 bars up`, at: Date.now() };
            if (tgReady() && !tgMuted("veto")) void tgSendMessage(msg, "HTML", { dedupeKey: `btc-block-short:${best.symbol}:${best.interval}:${new Date().toISOString().slice(0, 10)}` });
            return;
          }
        }
      } catch (e) { console.log(`[engine] BTC trend filter (SHORT) error ${best.symbol} - fail-open`, e); }
    }
    // 2.4b) WYCKOFF GATE (0.2.96) — cổng cấu trúc cho lệnh LONG book B. Port ĐÚNG
    // ngưỡng đã walk-forward verify trên nến ngày crypto (07/11): LONG chỉ vào
    // khi có range tích luỹ hợp lệ + Spring/SOS ở nến ngày đã đóng + breadth
    // ≥ ngưỡng; Upthrust (thủng đỉnh rồi đóng lại dưới đỉnh) bị veto. SHORT
    // không đụng — book B SHORT đang net +45% ROI, không phá cái đang chạy tốt.
    // Data lỗi → fail-open (gate không được giết engine), lý do ghi rõ log.
    if (best.bias === "LONG") {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const liq = await liquidShortGate(best.symbol, wyUniverse, best.interval).catch(() => ({ ok: false, reason: "liquid gate error" } as any));
      // QUY UOC: LONG filter bang D - D pass (co UT / phan phoi) thi BLOCK, D fail / khong co gi thi PASS, chi load 1 filter
      if (liq.ok && !(liq as any).failOpen) {
        console.log(`[engine] INVERSE gate BLOCK LONG ${best.symbol} ${best.interval} - D pass: ${liq.reason}`);
        v.lastCycleStatus = `LONG ${best.symbol} blocked by inverse D gate`;
        v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: 'LONG', score: best.score, gate: 'D', gateName: 'Liquid', reason: liq.reason, at: Date.now() };
        return;
      }
      console.log(`[engine] INVERSE gate PASS LONG ${best.symbol} ${best.interval} - D fail / no signal: ${liq.reason} - sach, cho qua`);
        v.lastGatePass = { symbol: best.symbol, interval: best.interval, side: 'LONG', score: best.score, gate: 'D', gateName: 'Liquid', at: Date.now() };
    }
    if (best.bias === "SHORT") {
      const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
      const wy = await wyckoffLongGate(best.symbol, wyUniverse, best.interval).catch(() => ({ ok: false, reason: "wyckoff gate error" } as any));
      // QUY UOC: SHORT filter bang C - C pass (co tich luy) thi BLOCK, C fail / khong co gi thi PASS, chi load 1 filter
      if (wy.ok && !(wy as any).failOpen) {
        console.log(`[engine] INVERSE gate BLOCK SHORT ${best.symbol} ${best.interval} - C pass: ${wy.reason}`);
        v.lastCycleStatus = `SHORT ${best.symbol} blocked by inverse C gate`;
        v.lastGateBlock = { symbol: best.symbol, interval: best.interval, side: 'SHORT', score: best.score, gate: 'C', gateName: 'Wyckoff', reason: wy.reason, at: Date.now() };
        return;
      }
      console.log(`[engine] INVERSE gate PASS SHORT ${best.symbol} ${best.interval} - C fail / no signal: ${wy.reason} - sach, cho qua`);
        v.lastGatePass = { symbol: best.symbol, interval: best.interval, side: 'SHORT', score: best.score, gate: 'C', gateName: 'Wyckoff', at: Date.now() };
    }

    // 2.5) LLM risk officer — silent. LLM CHẾT thì tuỳ tham số LLM_FAIL_CLOSED:
    //  • fail-open (mặc định)  → lệnh vẫn vào đường XGBoost-only, nhưng lượt
    //    duyệt bị bỏ qua được ghi llmLast "unreachable" (trang /ai hiện rõ —
    //    hết cảnh "chốt chặn cuối im lặng vô hình").
    //  • fail-closed (bật) → không duyệt được = không mở lệnh.
    // Track record thật của bot (st.stats) đi kèm setup — LLM phán trên bằng
    // chứng vận hành, không chỉ metrics của một run train đơn lẻ.
    const closedN = st.stats.closed;
    const track =
      closedN > 0
        ? `${st.stats.wins}W/${closedN - st.stats.wins}L · win rate ${st.stats.winRate.toFixed(2)}% · net ${st.stats.netPnlPct >= 0 ? "+" : ""}${st.stats.netPnlPct.toFixed(2)}% ROI (${closedN} paper trades)`
        : undefined;
    // RISK ENVELOPE + STAKE THEO TIN CẬY — dời LÊN TRƯỚC LLM review (M3) để
    // Risk Officer thấy đúng lev/stake lệnh sẽ mở: stake = min(cfg.riskPct,
    // RISK_MAX_STAKE); score yếu hạ về RISK_TIER_MIN; RISK_TIER_SCORE = 0 → tắt.
    const tierExtra = pval("RISK_TIER_SCORE", RISK_TIER_SCORE);
    const tierMin = pval("RISK_TIER_MIN", RISK_TIER_MIN);
    const strong = tierExtra <= 0 || best.score >= c.minScore + tierExtra;
    const stakeWanted = strong ? c.riskPct : Math.min(c.riskPct, Math.max(0.5, tierMin));
    const stakeUsed = clampStake(stakeWanted);
    tradeLev = clampLev(stakeCompLev(tradeLev, stakeUsed));
    const { verdict: lastVerdict, vetoed } = await llmGate(
      best,
      best.bias as "LONG" | "SHORT",
      finalSl,
      finalTp,
      track,
      { tradeLev },
    );
    if (vetoed) {
      v.lastCycleStatus = `${best.symbol} ${best.interval} filtered out by the LLM risk review`;
      return;
    }

    // 3) open the position (DB race-safe — reject while another is open)
    const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: best.symbol, interval: best.interval } });
    if (existing) {
      v.lastCycleStatus = `${best.symbol} ${best.interval} already has an open position`;
      return;
    }
    // DUP-SIGNAL GUARD: DB is the source of truth (the in-memory trades cache can lag).
    // Block only a near-identical re-entry: same symbol/interval/side, a trade closed
    // within DUP_WINDOW_MS, and entry within DUP_PRICE_TOL of that trade's entry.
    // SL / trail / tp re-entries on a genuinely new signal (different price) are NOT blocked.
    {
      const DUP_WINDOW_MS = 5 * 60_000;
      const DUP_PRICE_TOL = 0.001; // 0.1%
      const dupSide = best.bias === "SHORT" ? "SHORT" : "LONG";
      const dup = await db.autoTrade.findFirst({
        where: {
      symbol: best.symbol,
          interval: best.interval,
          side: dupSide,
          status: "closed",
          exitTime: { gte: new Date(Date.now() - DUP_WINDOW_MS) },
        },
        orderBy: { exitTime: "desc" },
      });
      if (dup && dup.exitTime && Math.abs(dup.entryPrice - price) / price <= DUP_PRICE_TOL) {
        const ago = Math.round((Date.now() - new Date(dup.exitTime).getTime()) / 1000);
        console.info(`[engine] DUP-SIGNAL skip ${best.symbol} ${best.interval} ${dupSide} @ ${price} — same entry as trade closed ${ago}s ago`);
        v.lastCycleStatus = `Duplicate signal skipped: ${best.symbol} ${best.interval}`;
        return;
      }
    }
    const stNow = await readAutoState();
    const capitalNow = stNow.capital ?? c.capital;
    const usedMargin = await getLockedMargin().catch(() => 0); // real wallet: locked across ALL books, not just Book B
    // multi-position: von gioi han = tong margin, khong gioi han so lenh
    // (khối tier/stake đã dời lên trước LLM review — xem M3 phía trên)
  // tinh lai SL/TP theo lev moi - lev cu x5 tinh SL/TP sai ROI-at-SL
  levScale = c.tpMode === "manual" ? 1 : levNormScale(tradeLev);
  adj = levAdjSlTp(entrySl, entryTp, levScale, tradeLev);
  finalSl = adj.slPct; finalTp = adj.tpPct; // bu lev khi stake nho
  // Re-apply 5m floor sau bu lev theo stake - floor truoc do bi ghi de
  if (best.interval === "5m") {
    const slFloor2 = Math.max(atrNow * 2.5, Math.max(0.6, 4 / tradeLev));
    if (finalSl < slFloor2) {
      const k2 = slFloor2 / finalSl;
      finalSl = slFloor2;
      finalTp = finalTp * k2;
    }
  }
    console.log(`[engine] lev bu stake @ stake ${stakeUsed}% -> x${tradeLev}`);
    // multi: het von thi dung - margin lenh moi = capitalNow * stakeUsed%
    const needMargin = (capitalNow * stakeUsed) / 100;
    if (usedMargin + needMargin > capitalNow) {
      console.log(`[engine] multi het von: da dung ${usedMargin.toFixed(2)} / ${capitalNow.toFixed(2)} - skip ${best.symbol} ${best.interval} (can ${needMargin.toFixed(2)})`);
      v.lastCycleStatus = `Insufficient available margin: ${usedMargin.toFixed(2)} / ${capitalNow.toFixed(2)} USDT is in use`;
      return;
    }
    if (stakeUsed < c.riskPct) {
      console.log(
        `[engine] stake ${c.riskPct}% → ${stakeUsed}% (${strong ? `cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}%` : `score ${best.score} < ngưỡng mạnh ${c.minScore + tierExtra} — tier nền ${tierMin}%`})`,
      );
    }
    // SINGLE LEDGER: tru stake THAT truoc khi create - neu khong tru thi dong cong lai stake ma
    // H2 — create fail (SQLite busy / ràng buộc) thì HOÀN stake ngay: tiền ảo
    // không bốc hơi cách im lặng nữa.
    const S = await stakeFromWallet(stakeUsed); // settleOpen -> S, B giu nguyen
    let created: Awaited<ReturnType<typeof db.autoTrade.create>>;
    try {
      created = await db.autoTrade.create({
      data: {
        status: "open", // MARK IMMEDIATE: entry = mark lúc vào, SL/TP suy ra từ entry này
        symbol: best.symbol,
        interval: best.interval,
        side: best.bias === "SHORT" ? "SHORT" : "LONG",
        entryPrice: price,
        slPct: finalSl,
        tpPct: finalTp,
        leverage: tradeLev,
        stakePct: stakeUsed,
        prob: best.prob,
        acc: best.acc,
        auc: best.auc,
        score: best.score,
        stakeAmt: S,
        methodId: methodIdOf(methodSnapshot(c, p.leverage)),
        // verdict LLM LÚC VÀO LỆNH — đi kèm lệnh để autopsy đối chiếu "risk
        // officer duyệt go mà lệnh vẫn thua" một cách khách quan (0.2.28).
        // null (lỗi bất ngờ trước khi gọi) cũng ghi rõ, không đoán mò.
        llmVerdict: lastVerdict ? lastVerdict.verdict : "unreachable",
        llmReason: lastVerdict?.reasons[0] ? lastVerdict.reasons[0].slice(0, 180) : null,
      },
      });
    } catch (e) {
      // H2 — hoàn nguyên settleOpen khi create fail (settleClose với PnL 0)
      await settleToWallet(S, 0).catch((re) =>
        console.error(`[engine] REFUND FAIL after create error ${best.symbol} ${best.interval} S=${S}: ${re instanceof Error ? re.message : re}`),
      );
      throw e;
    }
    const trade = serialize(created);
    mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, tradeLev, stakeUsed); // MARK: stake ngay
    v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice}${stakeUsed < c.riskPct ? ` · stake ${stakeUsed}%` : ""}`;
    warnedOf(trade.id); dcaOf(trade.id, stakeUsed, trade.entryPrice); // MARK: SL/TP suy ra từ entry mark (flip pending)
    persistEngine();
    if (tgReady()) {
      // note kẹp stake (envelope + tier) nối đuôi note SL/TP — 1 dòng, mọi nguồn thấy
      const capNote = stakeUsed < c.riskPct
        ? strong
        ? `🛡 stake ${c.riskPct}% → ${stakeUsed}% (RISK_MAX_STAKE cap)`
          : `🛡 stake ${c.riskPct}% → ${stakeUsed}% (score ${best.score} < ${c.minScore + tierExtra} — tier nền)`
        : "";
      const baseNote =
        c.tpMode === "dyn" && live
          ? `📏 SL/TP động = ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)}${levScale < 1 ? ` · lev-norm ×${levScale.toFixed(2)} @ ×${tradeLev}` : ""} → SL ${finalSl}% · TP ${finalTp}% — pair/time/volume đo tại entry`
          : finalSl !== entrySl || finalTp !== entryTp
            ? `📏 SL/TP capped by liquidation safety @ ×${p.leverage}: ${entrySl}/${entryTp}% → ${finalSl}/${finalTp}% (max ${pval("TP_LIQ_SAFE", TP_LIQ_SAFE)}% of the liquidation distance)`
            : "";
      const note = [baseNote, capNote].filter(Boolean).join(" · ") || undefined;
      void logTgOpen(trade.symbol, trade.side, tgSendMessage(
        msgOpen(trade, capitalNow, note, await readUnifiedSettled().then((u) => u.balance).catch(() => undefined), { locked: Math.round((usedMargin + needMargin) * 100) / 100, available: Math.round((capitalNow - usedMargin - needMargin) * 100) / 100 }),
        "HTML",
      ));
    }
  } catch (e) {
    console.error(`[engine] cycle tick failed: ${e instanceof Error ? e.message : e}`);
    v.lastCycleStatus = `cycle error: ${e instanceof Error ? e.message : "unknown"}`;
  }
}

const cycleCoordinator = createCycleCoordinator(cycleTick, () => eng().v.scan?.at ?? 0);

async function requestCycleTick(force = false): Promise<void> {
  await cycleCoordinator.request(force);
}

// ─── auto-flip — đóng old order (exitKind "flip") + mở lệnh đảo chiều ngay ─────
//
// "Thị trường luôn biến động nên dự báo chỉ là dự báo; 5 phút scan một lần —
// if scan sees a signal change reliable enough to flip, flip IMMEDIATELY." Flow:
//   1. Đóng old order với exitKind "flip" (autopsy tự chạy fire-and-forget;
//      không rơi vào SL-cooldown/chase guard — flip là luận điểm MỚI, không
//      phải đu theo lỗ cũ).
//   2. SL/TP động của new order đo lại tại giá bây giờ (tpMode "dyn") — y hệt
//      luồng regular entry.
//   3. Risk Officer duyệt lệnh đảo chiều qua llmGate (chung luồng entry):
//      veto → staying out chờ next cycle; unreachable → fail-open/closed theo
//      tham số như entry thường.
//   4. Mở lệnh ngược chiều trên CÙNG combo (race-safe như luồng thường) +
//      Telegram. Trả true = old order đã xử lý xong (kể cả khi không mở new order).

async function tryFlip(open: AutoTradeRow, row: ScanRow, price: number): Promise<boolean> {
  const flipClose = await markPriceOf(row.symbol, row.interval);
  if (flipClose > 0) price = flipClose;
  const { p, v } = eng();
  const c = p.cfg;
  const from = open.side;
  const to = row.bias === "SHORT" ? "SHORT" : "LONG";

  // 2.9) WYCKOFF GATE (0.2.96) — chạy TRƯỚC khi đóng old order: flip sang LONG
  // if gate blocks, KEEP the open order as-is (do not close then leave empty,
  // trái với llmGate chạy sau đóng — cổng cấu trúc phải rẻ và chạy trước).
  if (to === "LONG") {
    const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
    const liq = await liquidShortGate(row.symbol, wyUniverse, row.interval).catch(() => ({ ok: false, reason: "liquid gate error" } as any));
    // QUY UOC FLIP: flip to LONG filter bang D - D pass thi giu lenh cu, D fail thi cho lat, chi load 1 filter
    if (liq.ok && !(liq as any).failOpen) {
      console.log(`[engine] INVERSE gate BLOCK flip to LONG ${row.symbol} - D pass: ${liq.reason} - keep ${from} order`);
      v.lastCycleStatus = `flip to LONG blocked by INVERSE - D pass - keep old order`;
      return false;
    }
  }
  if (to === "SHORT") {
    const wyUniverse = [...new Set([...p.pairs, ...(v.scan?.rows ?? []).map((r) => r.symbol)])];
    const wy = await wyckoffLongGate(row.symbol, wyUniverse, row.interval).catch(() => ({ ok: false, reason: "wyckoff gate error" } as any));
    // QUY UOC FLIP: flip to SHORT filter bang C - C pass thi giu lenh cu, C fail thi cho lat, chi load 1 filter
    if (wy.ok && !(wy as any).failOpen) {
      console.log(`[engine] INVERSE gate BLOCK flip to SHORT ${row.symbol} - C pass: ${wy.reason} - keep ${from} order`);
      v.lastCycleStatus = `flip to SHORT blocked by INVERSE - C pass - keep old order`;
      return false;
    }
  }

  // 1) đóng old order
  const closed = await closeTradeDirect(open.id, price, "flip");
  if (!closed) return false; // lệnh đã đóng bởi watcher/luồng khác — bỏ qua
  console.log(
    `[engine] FLIP ${open.symbol} ${open.interval} ${from}→${to} @ ${price} — đóng old order ROI ${(closed.pnlPct ?? 0) >= 0 ? "+" : ""}${(closed.pnlPct ?? 0).toFixed(2)}%`,
  );
  v.lastCycleStatus = `${open.symbol} ${open.interval} FLIP ${from}→${to}`;
  void notifyClosed(closed);

  // 2) SL/TP động measured at flip price (tpMode "dyn") — fail-open giữ mức scan row;
  //    y hệt luồng regular entry: pair × time × volume tại FLIP time
  const coef = row.atrCoef > 0 ? row.atrCoef : c.atrCoef;
  let live: { slPct: number; tpPct: number; atrPct: number; heatMul: number; volMul: number } | null = null;
  if (c.tpMode === "dyn") {
    try {
      live = dynLevelsAtEntry(await fetchKlinesDirect(row.symbol, row.interval), coef, pval("RR_TP_RATIO", RR_TP_RATIO));
    } catch {
      // fail-open — keep the scan-row levels
    }
  }
  const slPct = c.tpMode === "manual" ? c.slPct : c.tpMode === "dyn" && live ? live.slPct : row.slPct;
  const tpPct = c.tpMode === "manual" ? c.tpPct : c.tpMode === "dyn" && live ? live.tpPct : row.tpPct;
  // SL/TP × LEVERAGE (0.2.72) — y hệt luồng regular entry: scale theo lev
  // (manual bỏ qua) + mui thanh khoản, R:R giữ nguyên.
  const levScale = c.tpMode === "manual" ? 1 : levNormScale(p.leverage);
  const adj = levAdjSlTp(slPct, tpPct, levScale, p.leverage);
  let finalSl = adj.slPct;
  let finalTp = adj.tpPct;
  if (finalSl !== slPct || finalTp !== tpPct) {
    console.log(
      `[engine] SL/TP lev-adjust (flip) @ ×${p.leverage}: ${slPct}/${tpPct}% → ${finalSl}/${finalTp}% (scale ${levScale.toFixed(2)})`,
    );
  }

  // 3) Risk Officer duyệt lệnh đảo chiều — Y HỆT luồng entry (kể cả track record)
  const st = await readAutoState();
  const track =
    st.stats.closed > 0
      ? `${st.stats.wins}W/${st.stats.closed - st.stats.wins}L · win rate ${st.stats.winRate.toFixed(2)}% · net ${st.stats.netPnlPct >= 0 ? "+" : ""}${st.stats.netPnlPct.toFixed(2)}% ROI (${st.stats.closed} paper trades)`
      : undefined;
  const { verdict: lastVerdict, vetoed } = await llmGate(row, to, finalSl, finalTp, track, { isFlip: true });
  if (vetoed) {
    v.lastCycleStatus = `flip ${from}→${to} blocked - staying out, will re-check next cycle`;
    return true; // old order ĐÃ đóng — không ôm chiều cũ, cũng không mở mới
  }

  // 4) mở lệnh ngược chiều (DB race-safe như luồng thường)
  const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: row.symbol, interval: row.interval } });
  if (existing) return true; // watcher/luồng khác vừa mở — đừng đụng vào
  const stNow = await readAutoState();
  const capitalNow = stNow.capital ?? c.capital;
  // RISK ENVELOPE — flip cam stake ĐÃ KẸP trần như lệnh thường (một nguồn)
  const stakeUsed = clampStake(c.riskPct);
  if (stakeUsed < c.riskPct) {
    console.log(`[engine] stake (flip) ${c.riskPct}% → ${stakeUsed}% (cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}%)`);
  }
  // SINGLE LEDGER (flip): lenh cu da settle o buoc truoc, gio tru stake lenh moi THAT
  // H2 — flip cũng hoàn stake nếu create fail (cùng cơ chế với luồng mở thường)
  const SFlip = await stakeFromWallet(stakeUsed); // settleOpen flip -> SFlip
  let createdFlip: Awaited<ReturnType<typeof db.autoTrade.create>>;
  try {
    createdFlip = await db.autoTrade.create({
    data: {
      status: "open", // MARK IMMEDIATE (flip): entry = mark at flip
      symbol: row.symbol,
      interval: row.interval,
      side: to,
      entryPrice: price,
      slPct: finalSl,
      tpPct: finalTp,
      leverage: p.leverage,
      stakePct: stakeUsed,
      prob: row.prob,
      acc: row.acc,
      auc: row.auc,
      score: row.score,
      stakeAmt: SFlip,
      methodId: methodIdOf(methodSnapshot(c, p.leverage)),
      // verdict LLM AT FLIP — đi kèm lệnh để autopsy đối chiếu sau này
      llmVerdict: lastVerdict ? lastVerdict.verdict : "unreachable",
      llmReason: lastVerdict?.reasons[0] ? lastVerdict.reasons[0].slice(0, 180) : null,
    },
    });
  } catch (e) {
    // H2 — hoàn stake flip khi create fail
    await settleToWallet(SFlip, 0).catch((re) =>
      console.error(`[engine] REFUND FAIL after flip create error ${row.symbol} S=${SFlip}: ${re instanceof Error ? re.message : re}`),
    );
    throw e;
  }
  const created = createdFlip;
  const trade = serialize(created);
  mirrorLiveOpen(trade.symbol, trade.side === "SHORT" ? "SHORT" : "LONG", trade.id, p.leverage, stakeUsed); // MARK flip: stake ngay
  v.lastCycleStatus = `${trade.symbol} ${trade.interval} ${trade.side} @ ${trade.entryPrice} (flipped from ${from})${stakeUsed < c.riskPct ? ` · stake ${stakeUsed}% (capped below ${c.riskPct}%)` : ""}`;
  warnedOf(trade.id); dcaOf(trade.id, stakeUsed, trade.entryPrice);
  persistEngine();
  if (tgReady()) {
    const capNote = stakeUsed < c.riskPct ? `🛡 stake ${c.riskPct}% → ${stakeUsed}% (RISK_MAX_STAKE cap)` : "";
    const baseNote =
      c.tpMode === "dyn" && live
        ? `📏 SL/TP động = ATR ${live.atrPct.toFixed(2)}% × ${coef} · time ×${live.heatMul.toFixed(2)} · vol ×${live.volMul.toFixed(2)}${levScale < 1 ? ` · lev-norm ×${levScale.toFixed(2)} @ ×${p.leverage}` : ""} → SL ${finalSl}% · TP ${finalTp}% — pair/time/volume đo lúc FLIP 🔄`
        : finalSl !== slPct || finalTp !== tpPct
          ? `📏 SL/TP capped by liquidation safety @ ×${p.leverage}: ${slPct}/${tpPct}% → ${finalSl}/${finalTp}% (max ${pval("TP_LIQ_SAFE", TP_LIQ_SAFE)}% of the liquidation distance)`
          : "";
    const note = [baseNote, capNote].filter(Boolean).join(" · ") || undefined;
    void logTgOpen(trade.symbol, trade.side, tgSendMessage(
      msgOpen(trade, capitalNow, note, await readUnifiedSettled().then((u) => u.balance).catch(() => undefined), { locked: Math.round((capitalNow * stakeUsed / 100) * 100) / 100, available: Math.round((capitalNow - capitalNow * stakeUsed / 100) * 100) / 100 }),
      "HTML",
    ));
  }
  return true;
}

// ─── DCA rescue — average in + re-anchor SL/TP while the model still confirms ─
//
// The old flow died exactly at the stop and instantly re-entered the same side
// at a worse price (the "SL xong vào lại giá cao hơn" bleed). Now, when price
// pushes against the position — at 70% of the way to the stop (near) or right
// at it (cross) — and the freshest scan still backs the original side with a
// decisive probability, the engine adds ONE more tranche of the original stake
// instead: entryPrice becomes the notional-weighted average of the tranches,
// and SL/TP re-anchor on that average automatically (they are % distances, the
// absolute levels always derive from entryPrice). Model stale, flipped, in
// the coin-flip band or below the DCA quality floor (AUC 0.6 · ACC 70,
// never looser than the panel's entry floors) → fail-safe: no DCA, the stop
// does its job. Hard caps:
// cfg.dcaMax adds per position; the RISK ENVELOPE total-stake ceiling
// (RISK_MAX_STAKE — 0.2.79) rejects adds that would push the committed
// stake past the roof (averaging down at full size is martingale);
// liquidation is never rescued.

async function dcaRescue(open: AutoTradeRow, price: number, trigger: "near" | "cross"): Promise<boolean> {
  const { p, v } = eng();
  const c = p.cfg;
  if (c.dcaMax <= 0) return false;
  const dcaSt = dcaOf(open.id, open.stakePct ?? c.riskPct, open.entryPrice);
  // DCA-BUSY GUARD: một lần DCA đang chạy (đang await DB) thì nhịp watcher/cycle khác bỏ qua,
  // và bộ đếm được tăng TRƯỚC await để không ai đọc giá trị cũ.
  if ((dcaSt as any).busy) return false;
  if (dcaSt.count >= c.dcaMax) return false;
  // DCA BAD TICK — giá DCA lệch >30% so với entry là tick lỗi (XMR 116 vs 506), không bù
  if (open.entryPrice > 0 && Math.abs(price - open.entryPrice) / open.entryPrice > 0.30) { console.log(`[engine] DCA BAD TICK SKIP ${open.symbol} ${open.interval} price ${price} vs entry ${open.entryPrice}`); return false; }
  // RISK ENVELOPE (0.2.79) — tổng stake (đã cam + bù) không vượt trần: bù
  // averaging-down khi stake đã đầy là martingale, SL phải được làm việc.
  // Đặt TRƯỚC mọi check scan/model — phép toán rẻ nhất và là hard cap.
  const stake0Env = dcaSt.stake0 || open.stakePct || c.riskPct;
  if (!allowDcaAdd(open.stakePct ?? c.riskPct, stake0Env)) {
    console.info(
      `[engine] DCA ${open.symbol} ${open.interval} bỏ: tổng stake ${((open.stakePct ?? c.riskPct) + stake0Env).toFixed(2)}% vượt cap RISK_MAX_STAKE ${pval("RISK_MAX_STAKE", RISK_MAX_STAKE)}% — để SL làm việc`,
    );
    return false;
  }
  // fail-safe: a FRESH scan must still confirm the original side decisively
  const scan = v.scan;
  if (!scan || Date.now() - scan.at > SCAN_TTL) return false;
  const row = scan.rows.find((r) => r.symbol === open.symbol && r.interval === open.interval);
  if (!row || row.bias !== open.side || Math.abs(row.prob - 0.5) < pval("NOISE_BAND", NOISE_BAND)) return false;
  // model-quality floor — NGƯỠNG CHUNG (cùng bộ ba với broadcast gate): model dưới
  // ngưỡng thì không bù thêm — để SL làm việc
  if (row.auc < c.minAuc || row.acc < c.minAcc || row.score < c.minScore) {
    console.info(
      `[engine] DCA ${open.symbol} ${open.interval} bỏ: model thoái hóa AUC ${row.auc.toFixed(2)} / ACC ${row.acc.toFixed(2)}% / điểm ${row.score.toFixed(2)} dưới ngưỡng chung ${c.minAuc.toFixed(2)} / ${c.minAcc.toFixed(2)}% / ${c.minScore} — để SL làm việc`,
    );
    return false;
  }

  const stake0 = dcaSt.stake0 || open.stakePct || c.riskPct;
  const tranchePrices = dcaSt.prices.length > 0 ? dcaSt.prices : [open.entryPrice];
  const count = dcaSt.count;
  // 0.2.87 — SỬA SAI SỔ: mỗi bù DCA cam cùng NOTIONAL (stake0 % vốn) chứ không
  // cùng lượng coin → bình quân giá phải là TRUNG BÌNH ĐIỀU HÒA (tổng notional
  // chia tổng lượng = n / Σ(1/pᵢ)), KHÔNG phải trung bình cộng. Cộng đơn giản
  // ghi entry sai cả hai phía: LONG bù giá thấp ghi entry CAO hơn thật (lãi bị
  // khoét), SHORT bù giá cao ghi entry CAO hơn thật (thắng được phình, lỗ bị
  // che) — SL/TP re-anchor theo entry sai theo. Sạch lệnh không DCA → mean thuần.
  const all = [...tranchePrices, price];
  const nAll = all.length;
  const avgEntry =
    Math.round((all.reduce((a, x) => a + (x > 0 ? 1 / x : 0), 0) > 0 ? nAll / all.reduce((a, x) => a + (x > 0 ? 1 / x : 0), 0) : 0) * 1e8) / 1e8;
  const newStakePct = Math.round(((open.stakePct ?? c.riskPct) + stake0) * 100) / 100;
  (dcaSt as any).busy = true;
  dcaSt.count = count + 1; dcaSt.stake0 = stake0; dcaSt.prices = [...tranchePrices, price];
  let SDca = 0;
  try {
    // H3 — DCA cam margin THAT tu ledger: stake tranche bù trước khi update.
    // Trước đây phần bù là margin ảo không tồn trong Locked, đóng lệnh chỉ
    // settle stake gốc → lệnh DCA thắng được cộng thừa tiền, thua không ai chịu lỗ.
    SDca = await stakeFromWallet(stake0);
    if (!(SDca > 0)) {
      dcaSt.count = count; dcaSt.prices = tranchePrices; // không đủ Free — hoàn tác cả đếm + prices, không để giá lỗi dính avg
      console.info(`[engine] DCA ${open.symbol} ${open.interval} skip: Free insufficient for DCA stake ${stake0}%`);
      return false;
    }
    const updated = await db.autoTrade.update({
      where: { id: open.id },
      data: { entryPrice: avgEntry, stakePct: newStakePct, slPct: Math.round((open.slPct + (c.dcaTp1SlExtra ?? 1)) * 100) / 100, stakeAmt: { increment: SDca } },
    });
    const trade = serialize(updated);
    Object.assign(warnedOf(open.id), { tp: false, sl: false }); // new levels → fresh warns
    persistEngine();
    v.lastCycleStatus = `${open.symbol} ${open.interval} DCA #${count + 1}/${c.dcaMax} @ ${price}`;
    if (tgReady()) {
      void tgSendMessage(
        msgDca(trade, price, open.entryPrice, { prob: row.prob, auc: row.auc, acc: row.acc }, count + 1, c.dcaMax, trigger),
        "HTML",
      );
    }
    console.log(
      `[engine] DCA ${open.symbol} ${open.interval} #${count + 1}/${c.dcaMax} @ ${price} — avg ${avgEntry}, stake ${newStakePct}%`,
    );
    return true;
  } catch (e) {
    dcaSt.count = count; dcaSt.prices = tranchePrices; // DB lỗi → hoàn tác cả đếm + prices
    if (SDca > 0) await settleToWallet(SDca, 0).catch((re) => console.error(`[engine] DCA REFUND FAIL ${open.symbol} S=${SDca}: ${re instanceof Error ? re.message : re}`)); // H2 — refund DCA stake on update fail
    console.error(`[engine] DCA failed: ${e instanceof Error ? e.message : e}`);
    return false;
  } finally {
    (dcaSt as any).busy = false;
  }
}

// ─── Trailing stop — đỉnh giá chạy theo, stop bám cách một khoảng ─────────

/** Cập nhật đỉnh trailing cho vị thế đang mở + tính stop hiện hành. Trả
 *  { stop: null, hit: false } khi trailing tắt trong cfg. Đổi lệnh (id khác)
 *  thì tự reset peak = entryPrice. Chỉ persist khi đỉnh TIẾN (LONG giá mới
 *  cao hơn / SHORT thấp hơn) — lùi giá không làm stop tuột xuống.
 *
 *  0.2.63 — TỰ ĐỀ XUẤT THEO PAIR × ĐÒN BẨY × KHUNG GIỜ: với mỗi lệnh, LẦN ĐẦU
 *  tiên trail-tick thấy nó (id đổi), đo ATR(14)% trên chính khung giao dịch
 *  của lệnh (fetchKlinesDirect symbol+interval — đúng 1 request, chỉ khi chưa
 *  có đề xuất) rồi trailAutoLevels() khoá act/dist riêng, lưu trong p.trail
 *  (sống qua restart). Khoá MỘT LẦN cho cả đời lệnh — giữa lệnh không dao động
 *  theo ATR mới. Klines lỗi → fallback 2 số thủ công cfg (src "cfg"), không
 *  retry nữa trong lệnh đó (auto=true chặn spam Binance mỗi tick 20s). */
async function updateTrail(
  open: AutoTradeRow,
  price: number,
  c: AutoConfig,
): Promise<{ stop: number | null; hit: boolean; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg" }> {
  const { p } = eng();
  if (!c.trailOn) return { stop: null, hit: false, act: 0, dist: 0, atrPct: 0, lev: 0, src: "cfg" };
  const tr = trailOf(open.id, open.entryPrice);
  // khoá đề xuất riêng cho lệnh — chỉ chạy 1 lần kể cả user bật trailAuto giữa chừng
  if (c.trailAuto && !tr.auto) {
    tr.auto = true; // đặt TRƯỚC await — tick song song không đo lại
    tr.lev = open.leverage;
    try {
      const kl = await fetchKlinesDirect(open.symbol, open.interval, 100);
      const live = atrLevelsAtEntry(kl); // chỉ lấy atrPct — sl/tp của lệnh không đụng vào
      if (live) {
        const lv = trailAutoLevels(live.atrPct, open.leverage);
        tr.act = lv.actPct;
        tr.dist = lv.distPct;
        tr.atrPct = Math.round(live.atrPct * 100) / 100;
        tr.src = "atr";
        console.log(
          `[engine] suggested trail ${open.symbol} ${open.interval}: ATR ${live.atrPct.toFixed(2)}% × leverage ${open.leverage} (scale ${lv.levScale}) → activation ${lv.actPct}% · distance ${lv.distPct}%`,
        );
      }
    } catch {
      // klines lỗi — dùng số thủ công, không retry trong lệnh này
    }
    if (tr.src !== "atr") {
      tr.act = c.trailActPct;
      tr.dist = c.trailDistPct;
      tr.src = "cfg";
    }
    persistEngine();
  }
  const useAuto = c.trailAuto && tr.src === "atr";
  const act = useAuto ? tr.act : c.trailActPct;
  const dist = useAuto ? tr.dist : c.trailDistPct;
  const peak = trailNextPeak(open.side, tr.peak, price);
  if (peak !== tr.peak) {
    tr.peak = peak;
    persistEngine();
  }
  // Trail ROI: peakROI >= arm => stopROI = peakROI - giveback (đuổi theo, nhường 2% ROI)
  const peakRoi = trailMovePct(open.side, open.entryPrice, peak) * open.leverage;
  const arm = c.trailRoiArm ?? TRAIL_ROI_ARM;
  const giveback = c.trailRoiGiveback ?? TRAIL_ROI_GIVEBACK;
  const roiStop = trailRoiStopPrice(open.side, open.entryPrice, peakRoi, open.leverage, arm, giveback);
  const stop = roiStop ?? trailStopPrice(open.side, open.entryPrice, peak, act, dist, open.leverage);
  const curRoi = trailMovePct(open.side, open.entryPrice, price) * open.leverage;
  const hit = stop != null && (roiStop != null
    ? curRoi <= peakRoi - giveback
    : open.side === "SHORT" ? price >= stop : price <= stop);
  return { stop, hit, act, dist, atrPct: tr.atrPct, lev: tr.lev, src: tr.src };
}

// ─── evalExit — MỘT nơi chấm thoát lệnh, dùng chung watcher + cycle (0.3.3) ──
// Cả hai nhịp (watcher 20s + cycle 5m) phải chấm Y HỆT nhau, không đường nào
// đóng trước làm hỏng TP1 partial. Trả về:
//   { closed, kind } — lệnh ĐÃ đóng (tp/sl/trail)
//   { tp1: true }    — vừa bank TP1, lệnh chuyển runner phase (vẫn mở)
//   { dca: true }    — vừa DCA thêm, avg/SL/TP re-anchor (vẫn mở)
//   { pending: true }— SL chờ confirm thêm nhịp (wick nông — "SL non" hết)
//   null             — không có gì xảy ra
// Runner phase (đã bank TP1): SL khoá tại TP1/trail, trail ratchet đuổi theo
// tới khi hết position — KHÔNG chốt cứng TP2, KHÔNG SL gốc, KHÔNG DCA, KHÔNG
// trailing cũ: lời đã có sàn, phần còn lại chỉ chạy lời (0.3.40).
export interface ExitEval {
  closed?: AutoTradeRow | null;
  kind?: "tp" | "sl" | "trail" | "flip";
  /** vừa bank TP1 — lệnh chuyển runner phase (vẫn mở) */
  tp1?: boolean;
  /** vừa DCA thêm (avg/SL/TP re-anchor) — lệnh vẫn mở */
  dca?: boolean;
  /** SL chờ confirm thêm nhịp (wick nông) — lệnh vẫn mở */
  pending?: boolean;
}

async function evalExit(open: AutoTradeRow, price: number, lastPrice?: number): Promise<ExitEval | null> {
  // price = mark (trigger). last = lastPrice chup ngay tai tick trigger (1 lan, khong fetch lai trong close).
  const mark = price;
  const last = lastPrice && lastPrice > 0 ? lastPrice : (await lastPriceOf(open.symbol).catch(() => 0)) || mark;
  // BAD TICK SKIP — XMR 25/11: mark 116.1 vs entry 506.91 (-77%) là tick lỗi, không SL/TP/DCA/liq
  // last = lastPrice chụp tại tick trigger, tin cậy hơn mark đơn lẻ. Lệch >20% trong 1 tick = tick lỗi.
  if (last > 0 && Math.abs(mark - last) / last > 0.20) { console.log(`[engine] BAD TICK SKIP ${open.symbol} ${open.interval} mark ${mark} vs last ${last} (entry ${open.entryPrice}) — bỏ nhịp này`); return null; }
  const { p } = eng();
  const c = p.cfg;
  const liq = liquidationHit(open.side, price, open.entryPrice, open.leverage);
  // runner phase = đã bank TP1 (p1Pct + tp2Pct nằm trên ROW — sống qua restart,
  // không cần engine.json)
  const runner = (open.p1Pct ?? null) != null && (open.tp2Pct ?? null) != null;

  if (runner) {
    if (liq) return { closed: await closeTradeDirect(open.id, price, "sl", last), kind: "sl" };
    const move1x = movePct1x(open.side, open.entryPrice, price);
    // 0.3.40 — BỎ chốt cứng TP2: runner để lời chạy, trail đuổi theo tới khi hết
    // position (spec user: "TP mở rộng thì trail lại đuổi theo tiếp cho đến khi
    // hết position"). tp2Pct chỉ còn là số tham chiếu hiển thị.
    const trail = Math.max(0, open.trailPct ?? 0);
    if (trailHit(open.side, price, open.entryPrice, trail)) {
      // Trail trigger = mark cham stop, fill = last (khong fill bang stop ly thuyet)
      return { closed: await closeTradeDirect(open.id, mark, TRAIL_KIND, last), kind: TRAIL_KIND };
    }
    // ratchet lock profit — CHỈ TĂNG, state nằm trên ROW (restart an toàn)
    // Runner trail = ROI runner − runnerTrailGiveback (UI chỉnh được, spec user
    // "khi chạm TP1 trail = ROI - 2% (hoặc set ở UI)"). Floor để tổng >= 3% net.
    const gb = Math.max(0, c.runnerTrailGiveback ?? 2);
    const floorTrail = runnerTrailFloor(open.p1Pct ?? 0, open.p1Share ?? 0.7, open.leverage, feeRoi(open.leverage));
    const lock = Math.max(trail, runnerTrailPct(Math.max(0, move1x), open.leverage, gb), floorTrail);
    if (lock > trail) {
      try {
        await db.autoTrade.update({ where: { id: open.id }, data: { trailPct: lock } });
        console.log(`[engine] RUNNER trail ${open.symbol} ${open.interval} — lock profit ${lock.toFixed(2)}% (từ ${trail.toFixed(2)}%)`);
      } catch {
        // ghi hụt — nhịp kế tiếp ratchet lại từ mức cũ
      }
    }
    return null;
  }

  // ── NORMAL PHASE — chưa qua TP1
  // 1) trailing stop cũ (0.2.61) — bảo vệ lời TRƯỚC SL/TP tĩnh như cũ; khi
  //    runner bật thì cơ chế này chỉ có vai trò TRƯỚC TP1 (sau TP1 là trail
  //    riêng của runner phía trên — BE + ratchet, không đụng p.trail nữa).
  const trail = await updateTrail(open, price, c);
  if (trail.hit) {
    // 0.3.41 spec user #5: trail hit TRƯỚC TP1 → close 100% tại stop (không partial).
    // Trail trigger = mark, fill = last (khong fill bang stop)
    return { closed: await closeTradeDirect(open.id, mark, "trail", last), kind: "trail" };
  }
  const kind = slTpHit(open.side, price, open.entryPrice, open.slPct, open.tpPct);
  if (liq) return { closed: await closeTradeDirect(open.id, price, "sl", last), kind: "sl" };
  if (kind === "tp") {
    // 0.3.3 — TP1 PARTIAL → RUNNER ("chốt sớm" hết: nửa bank, nửa chạy ra RR cao
    // hơn — muốn RR lớn không cần đẩy TP xa tới mức không còn lệnh nào chạm).
    // KHÔNG arm khi đã DCA (avg đã dời, stake đã nhân — chốt toàn bộ như cũ).
    const plan = tp1Plan(c, open.tpPct, open.leverage, dcaOf(open.id).count);
    if (plan) {
      try {
        // p1Pct lưu SAU PHÍ round-trip riêng của phần banked (cùng settlement
        // 0.2.77 với closeTradeDirect) — combine lúc đóng ra ROI tổng đúng.
        const p1Net = Math.round((plan.p1Pct - feeRoi(open.leverage)) * 100) / 100;
        // trail arm ngay tại TP1 = ROI_TP1 − runnerTrailGiveback (ROI scale,
        // đổi sang % giá bằng /lev) — floor "tổng ≥ 3% net" giữ như cũ
        const gbArm = Math.max(0, c.runnerTrailGiveback ?? 2);
        await db.autoTrade.update({
          where: { id: open.id },
          data: { p1Pct: p1Net, p1Share: plan.share, tp2Pct: plan.tp2Pct, trailPct: Math.max(runnerTrailPct(open.tpPct, open.leverage, gbArm), runnerTrailFloor(p1Net, plan.share, open.leverage, feeRoi(open.leverage))) },
        });
        console.log(
          `[engine] TP1 partial ${open.symbol} ${open.interval} — bank ${(plan.share * 100).toFixed(2)}% stake (+${p1Net.toFixed(2)}% ROI sau phí) · runner SL khoá tại giá TP1 (${open.tpPct.toFixed(2)}% giá) · để lời chạy theo trail`,
        );
        Object.assign(warnedOf(open.id), { tp: false, sl: false });
        if ((p as any).trailById) delete (p as any).trailById[open.id];
        slPendingSet(open.id, null);
        persistEngine();
        if (tgReady()) void tgSendMessage(msgTp1(open, price, plan.share, plan.tp2Pct, p1Net, "tp"), "HTML");
        return { tp1: true };
      } catch (e) {
        console.error(`[engine] TP1 partial failed: ${e instanceof Error ? e.message : e} — đóng toàn bộ như cũ`);
      }
    }
    return { closed: await closeTradeDirect(open.id, price, "tp", last), kind: "tp" };
  }
  if (kind === "sl") {
    // last-chance DCA at the stop itself — giữ nguyên hành vi cũ (ưu tiên trước
    // confirm; never on liquidation — liq đã return ở trên)
    if (await dcaRescue(open, price, "cross")) {
      slPendingSet(open.id, null);
      persistEngine();
      return { dca: true };
    }
    // 0.3.3 — SL CONFIRM: vượt sâu (≥15% bề rộng stop) đóng ngay; wick nông đợi
    // nhịp kế tiếp xác nhận — quét một nhịp rồi quay đầu không còn quét sạch stop
    const adverse1x = -movePct1x(open.side, open.entryPrice, price);
    const deep = adverse1x >= Math.abs(open.slPct) * (1 + SL_DEEP_FRAC);
    const step = slConfirmStep(slPendingGet(open.id), open.id, Date.now(), true, deep, c.slConfirmTicks);
    slPendingSet(open.id, step.next);
    persistEngine();
    if (step.close) return { closed: await closeTradeDirect(open.id, price, "sl", last), kind: "sl" };
    if (step.next && Date.now() - step.next.since < 1_000) {
      console.log(
        `[engine] SL confirm ${open.symbol} ${open.interval} — vượt ${adverse1x.toFixed(2)}% (SL ${Math.abs(open.slPct).toFixed(2)}%)${deep ? " SÂU" : " nông"}, đợi nhịp kế xác nhận (slConfirmTicks ${c.slConfirmTicks})`,
      );
    }
    return { pending: true };
  }
  // không chạm gì — xoá pending cũ nếu còn treo
  if (slPendingGet(open.id)) {
    slPendingSet(open.id, null);
    persistEngine();
  }
  return null;
}

// ─── watcher tick — intra-cycle SL/TP/liquidation + near-hit warnings ────────

async function watcherTick(): Promise<void> {
  const { p, v } = eng();
  const c = p.cfg;
  if (!c.on || !p.syncedAt) return;
  try {
    const scan = v.scan;
    if (scan && Date.now() - scan.at <= SCAN_TTL) {
      if (scanPriceWatchAt !== scan.at) {
        scanPriceWatchAt = scan.at;
        attemptedScanPriceCombos.clear();
      }
      const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
      const touchedRow = scan.rows.find((row) => {
        if (!row.scanPrice) return false;
        const key = `${row.symbol}|${row.interval}`;
        const marketPrice = tickers[row.symbol]?.price ?? 0;
        const inRange = marketPrice > 0 && entryPriceDecision(marketPrice, row.scanPrice).kind === "enter";
        if (!inRange) attemptedScanPriceCombos.delete(key);
        return inRange && !attemptedScanPriceCombos.has(key);
      });
      if (touchedRow) {
        attemptedScanPriceCombos.add(`${touchedRow.symbol}|${touchedRow.interval}`);
        void requestCycleTick(true).catch((e) =>
          console.error(`[engine] scan-price entry cycle failed: ${e instanceof Error ? e.message : e}`),
        );
      }
    }

    const st = await readAutoState();
    const opens = st.opens ?? (st.open ? [st.open] : []);
    if (opens.length === 0) return;
    const tickers = await getTickers().catch(() => ({}) as Record<string, Ticker>);
    // multi-position: watcher quet TUNG lenh, khong chi lenh dau
    for (const open of opens) {
    const tickerPrice = tickers[open.symbol]?.price ?? 0;
    // bat wick: lay low/high nen hien tai tu luong live chung (WS), fallback REST 2 nen
    // SHORT: low cham TP + cap nhat peak, high cham SL/trail. LONG nguoc lai.
    let wickLow = 0, wickHigh = 0;
    const tail = getLiveTail(open.symbol, open.interval);
    if (tail && tail.length) {
      const k = tail[tail.length - 1];
      wickLow = k.l; wickHigh = k.h;
    } else {
      try {
        const kl = await fetchKlinesDirect(open.symbol, open.interval, 2);
        const k = kl[kl.length - 1];
        if (k) { wickLow = k.l; wickHigh = k.h; }
      } catch { /* fallback ticker */ }
    }
    // chon gia de cham exit: wick chi phat hien cham, gia cat = SL/TP, khong thi ticker; wick chi dung de cap nhat peak trail
    let price = tickerPrice;
    if (wickLow > 0 && wickHigh > 0) {
      const tpP = open.side === "SHORT" ? open.entryPrice * (1 - Math.abs(open.tpPct) / 100) : open.entryPrice * (1 + Math.abs(open.tpPct) / 100);
      const slP = open.side === "SHORT" ? open.entryPrice * (1 + Math.abs(open.slPct) / 100) : open.entryPrice * (1 - Math.abs(open.slPct) / 100);
      if (open.side === "SHORT" && wickHigh >= slP) price = slP; // wick chi phat hien cham, cat bang SL
      else if (open.side === "LONG" && wickLow <= slP) price = slP; // wick chi phat hien cham, cat bang SL
      else if (open.side === "SHORT" && wickLow <= tpP) price = tpP; // cat bang TP
      else if (open.side === "LONG" && wickHigh >= tpP) price = tpP; // cat bang TP
      else if (open.side === "SHORT") price = Math.min(tickerPrice || wickLow, wickLow); // cap nhat peak trail bang low
      else price = Math.max(tickerPrice || wickHigh, wickHigh);
    }
    if (price <= 0) continue;
    // 0.3.3 — MỘT luồng chấm thoát (trailing / liq / TP1-runner / TP2 / runner-
    // trail / SL-confirm / DCA-at-stop) nằm trong evalExit — cùng thuật toán
    // với cycleTick §1, không đường nào đóng trước làm hỏng TP1 partial.
    const ex = await evalExit(open, price);
    if (ex?.closed) {
      void notifyClosed(ex.closed);
      // book the fresh entry a few seconds later — same as the client flow
      if (c.on) {
        setTimeout(() => {
          void requestCycleTick().catch((e) =>
            console.error(`[engine] post-close cycle failed: ${e instanceof Error ? e.message : e}`),
          );
        }, 3_000);
      }
      continue;
    }
    if (ex?.tp1 || ex?.dca) continue; // trạng thái mới đã ghi — nhịp kế tiếp quản lý tiếp
    const runner = (open.p1Pct ?? null) != null;
    if (runner || ex?.pending) continue; // runner: evalExit tự lo near-TP2 · pending: SL đã thấy, chờ nhịp kế
    // near-hit warning — once per side per position (normal phase)
    const wNear = warnedOf(open.id);
    const near = nearHit(open.side, price, open.entryPrice, open.slPct, open.tpPct);
    if (near && !wNear[near]) {
      wNear[near] = true;
      persistEngine();
      if (tgReady() && !tgMuted("near")) void tgSendMessage(msgNear(open, price, near), "HTML");
    }
    // price inside the near-SL band and the model still confident → DCA now,
    // before the stop ever fires (the warn above already announced the risk)
    if (near === "sl") await dcaRescue(open, price, "near");
    } // end for opens
  } catch (e) {
    console.error(`[engine] watcher tick failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ─── config sync (the browser pushes its localStorage config here) ───────────

export function syncEngine(input: {
  cfg?: Partial<AutoConfig>;
  settings?: Partial<EngineSettings>;
  pairs?: string[];
  leverage?: number;
  /** 0.2.97 — bật/tắt book A / book C (book B theo cfg.on) */
  books?: { a?: boolean; c?: boolean };
}): void {
  const { p } = eng();
  if (input.cfg) {
    p.cfg = { ...p.cfg, ...input.cfg };
    // AGENTS — sync từ browser cũng phải qua preset, panel số vô hiệu
    p.cfg = applyAgentPreset(p.cfg);
    // 0.2.74: "atr" → "dyn" — tab cũ còn cache giá trị pre-0.2.74 cũng map
    // thẳng khi sync (một nguồn với loadAutoConfig/loadEngine)
    p.cfg.tpMode = sanitizeTpMode(p.cfg.tpMode);
    // ngưỡng chung — browser gửi gì cũng bị kẹp về vùng hợp lệ (một nguồn với
    // engine.json/localStorage); migration legacy nằm trong sanitizeFloors
    Object.assign(p.cfg, sanitizeFloors(p.cfg.minAuc, p.cfg.minAcc, p.cfg.minScore));
        p.cfg = applyAgentPreset(p.cfg); // LOCK preset-last
    p.cfg.runTf = sanitizeRunTf(p.cfg.runTf);
  }
  if (input.settings) p.settings = { ...p.settings, ...input.settings };
  if (Array.isArray(input.pairs)) {
    p.pairs = input.pairs
      .map((s) => String(s).toUpperCase().slice(0, 20))
      .filter((s) => /^[A-Z0-9]{5,20}$/.test(s))
      .filter((s, i, arr) => arr.indexOf(s) === i)
      .slice(0, 200);
  }
  // RISK ENVELOPE (0.2.79) — browser đẩy gì cũng bị trần RISK_MAX_LEV kẹp lại
  // (một nguồn với loadEngine; 0 = tắt). Vị thế đang mở giữ leverage lúc mở.
  if (typeof input.leverage === "number" && input.leverage >= 1 && input.leverage <= 125) p.leverage = clampLev(input.leverage);
  // 0.2.97 — cờ chiến lược A/C: tắt chỉ ngừng mở mới, exit vẫn chạy
  if (input.books && typeof input.books === "object") {
    setBooksFlags(input.books);
    p.books = getBooksFlags();
  }
  p.syncedAt = Date.now();
  // Auto just turned ON (or first sync with Auto already on) → fire the first
  // cycle shortly (mirrors the client's "immediate tick on enable")
  if (p.cfg.on && p.nextCycleAt === 0) p.nextCycleAt = Date.now() + 2_000;
  if (!p.cfg.on) p.nextCycleAt = 0;
  persistEngine();
  console.log(
    `[engine] synced — pairs ${p.pairs.length} · TF ${p.cfg.runTf.join("/")} · ngưỡng ${p.cfg.minScore}/${p.cfg.minAuc}/${p.cfg.minAcc} (điểm/AUC/ACC) · auto ${p.cfg.on ? "ON" : "off"} · broadcast ${p.cfg.broadcast ? "ON" : "off"} · cycle ${p.cfg.cycleMin}m`,
  );
}

// ─── snapshot for GET /api/engine ─────────────────────────────────────────────

export function engineSnapshot(): {
  synced: boolean;
  syncedAt: number | null;
  cfg: AutoConfig;
  /** đòn bẩy engine đang dùng (p.leverage — KHÔNG nằm trong AutoConfig) */
  leverage: number;
  pairs: number;
  scan: { rows: ScanRow[]; at: number } | null;
  universe: { rows: UniverseRow[]; at: number } | null;
  train: TrainSnapshot;
  bcast: BcastSnapshot;
  cycle: { lastAt: number; status: string; nextAt: number };
  /** 0.3.2 — sàn chất lượng HIỆU LỰC cycle gần nhất (DQF tự học hoặc cfg panel
   *  khi tắt/chưa đủ mẫu) — panel/tooltip dùng đúng số engine đang lọc */
  floors: { minScore: number; minAuc: number; minAcc: number; src: "dqf" | "cfg"; why: string; on: boolean };
  /** trailing-stop state của vị thế đang mở — kèm bộ thông số đã khoá cho lệnh
   *  (act/dist/atrPct/lev/src — 0.2.63): panel hiện đúng số engine đang dùng
   *  thay vì tự tính từ cfg chung. */
  trail: { id: string; peak: number; act: number; dist: number; atrPct: number; lev: number; src: "atr" | "cfg" } | null;
  llmLast: EnginePersisted["llmLast"];
  jobs: ReturnType<typeof jobViews>;
  workers: { pool: number; bundled: boolean };
  telegram: boolean;
  /** 0.2.97 — cờ chiến lược A/C + trạng thái LIVE mirror */
  books: { a: boolean; c: boolean };
  live: { on: boolean; confirmedAt: number | null; keys: boolean };
  /** 0.2.97 — trạng thái book C Wyckoff (breadth %, dòng trạng thái tick cuối) */
  wyckoff: { breadth: number | null; status: string; tickAt: number };
  /** tổng tín hiệu tích luỹ per combo `SYM|TF` (bảng SignalTotal — 0.2.32) */
  signalTotals: Record<string, number>;
  statusLog: EngineVolatile["statusLog"];
  /** trail per-trade `tradeId -> trail` (multi-position) — panel đọc trails, trail giữ lại cho tương thích cũ */
  trails: Record<string, any>;
} {
  const { p, v } = eng();
  const status = v.lastCycleStatus.trim();
  const lastStatus = v.statusLog[v.statusLog.length - 1];
  if (status && (lastStatus?.status !== status || lastStatus.at !== v.lastCycleAt)) {
    const kind = /block|veto|no tradeable|price guard|chase guard|cooldown|error|failed|empty|skip|cancel|filtered out|insufficient available margin|already has an open position/i.test(status)
      ? "blocked"
      : "status";
    v.statusLog.push({ at: v.lastCycleAt || Date.now(), status, kind });
    if (v.statusLog.length > 100) v.statusLog.splice(0, v.statusLog.length - 100);
  }
  return {
    ...( { lastGatePass: (v as any).lastGatePass ?? null, lastGateBlock: (v as any).lastGateBlock ?? null } as any ),
    synced: p.syncedAt != null,
    syncedAt: p.syncedAt,
    cfg: p.cfg,
    leverage: p.leverage,
    pairs: p.pairs.length,
    scan: v.scan,
    universe: v.universe,
    train: trainCache ?? { at: 0, total: 0, latest: [] },
    bcast: bcastCache ?? { at: 0, pass: 0, total: 0, cooldown: 0, rows: [] },
    cycle: { lastAt: v.lastCycleAt, status: v.lastCycleStatus, nextAt: p.nextCycleAt },
    statusLog: v.statusLog,
    floors: dqfEffectiveSync(p.cfg),
    trails: (p as any).trailById ?? {},
    trail:
      (() => { const es = Object.entries((p as any).trailById ?? {}); if (!es.length) return null; const [tid, tr] = es[0] as any; return tr.peak > 0 ? { id: tid, peak: tr.peak, act: tr.act, dist: tr.dist, atrPct: tr.atrPct, lev: tr.lev, src: tr.src } : null; })(),
    llmLast: p.llmLast,
    jobs: jobViews(),
    workers: { pool: xgbPoolSize(), bundled: xgbPoolAvailable() },
    telegram: tgReady(),
    books: getBooksFlags(),
    live: { on: p.live.on, confirmedAt: p.live.confirmedAt, keys: !!effectiveKeys() },
    wyckoff: wyckoffEngineStatus(),
    signalTotals: { ...signalTotals },
  };
}

// ─── scheduler ────────────────────────────────────────────────────────────────

let started = false;
let leaseRetry: ReturnType<typeof setInterval> | null = null;

// ─── Tự tiến hoá (0.2.54) — bridge + lịch chạy ────────────────────────────────
// Vòng khép kín: Strategy Lab + LLM đề xuất → backtest nến thật → áp kẻ thắng
// vào settings → theo dõi lệnh giấy thật → tự hoàn tác nếu tệ hơn mốc. Chi
// tiết thuật toán ở evolve.ts; nơi này chỉ giữ state engine và đặt lịch.
const evolveBridge: EvolveBridge = {
  settings: () => eng().p.settings,
  universe: () => ({ pairs: eng().p.pairs, runTf: eng().p.cfg.runTf }),
  applyLab: (cfg) => {
    const { p } = eng();
    p.settings = {
      ...p.settings,
      slPct: cfg.slPct,
      tpPct: cfg.tpPct,
      atrKey: cfg.atrKey,
      atrPeriod: Math.round(cfg.atrPeriod),
      smaPeriod: Math.round(cfg.smaPeriod),
      smaFilter: cfg.smaFilter === true,
    };
    persistEngine();
  },
  closedSince: async (at) => {
    const rows = await db.autoTrade.findMany({
      where: { status: "closed", exitTime: { gte: at } },
      select: { pnlPct: true },
    });
    const n = rows.length;
    return { n, expectancy: n ? rows.reduce((s, r) => s + (r.pnlPct ?? 0), 0) / n : 0 };
  },
  llmEndpoint: () => {
    const { p } = eng();
    const ep = resolveLlmEndpoint({ url: p.cfg.llmUrl, model: p.cfg.llmModel });
    return { url: ep.url, model: ep.model, timeoutMs: Math.max(15_000, Math.min(180_000, (p.cfg.llmTimeoutSec || 90) * 1000)) };
  },
  tg: (html) => {
    if (tgReady()) void tgSendMessage(html, "HTML");
  },
  log: (msg) => console.log(`[evolve] ${msg}`),
};

/** Chạy MỘT vòng tiến hoá ngay (nút trên /ai + lần đầu sau boot). */
export async function runEvolveRoundNow(): Promise<{ decision: string; combo: string; note: string }> {
  const out = await evolveRound(evolveBridge);
  console.log(`[evolve] round → ${out.decision}: ${out.note}`);
  return out;
}

/** Quét theo dõi sau khi áp (tự hoàn tác nếu tệ hơn mốc). */
export async function runEvolveWatchNow(): Promise<{ decision: string; combo: string; note: string }> {
  const out = await evolveWatch(evolveBridge);
  console.log(`[evolve] watch → ${out.decision}: ${out.note}`);
  return out;
}

/** Thông tin tiến hoá cho /api/evolve — kèm tiến độ theo dõi. */
export async function getEvolveInfo() {
  return evolveInfo(evolveBridge);
}

/** Idempotent — global flag survives dev-mode module reloads. */
export async function startEngineScheduler(): Promise<void> {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  // M1 — cross-process lease: chỉ MỘT process Node được chạy scheduler (pm2
  // cluster / 2 deployment trước đây = 2 engine mở lệnh trùng nhau). Lỗi lease
  // fail-open để deployment đơn lẻ không mất engine. Chưa có lease → thử lại
  // mỗi 30s (leader chết, instance này tiếp quản trong 1 TTL).
  const held = await holdEngineLease().catch((e) => {
    console.warn(`[engine] lease check failed (fail-open): ${e instanceof Error ? e.message : e}`);
    return true;
  });
  if (!held) {
    if (!leaseRetry) {
      console.log("[engine] another process holds the engine lease — scheduler idle, retrying every 30s");
      leaseRetry = setInterval(() => void startEngineScheduler(), 30_000);
      leaseRetry.unref?.();
    }
    return;
  }
  if (leaseRetry) { clearInterval(leaseRetry); leaseRetry = null; }
  const gg = globalThis as { __elliottEngineSched?: boolean };
  if (started || gg.__elliottEngineSched) return;
  started = true;
  gg.__elliottEngineSched = true;
  // Runtime param overrides (db/params-override.json) — hydrate BEFORE any
  // scheduler tick reads pval(); changing a value on /ai takes effect on the
  // very next tick with no pm2 restart needed.
  try {
    hydrateParams();
  } catch {
    // override unavailable — params.ts defaults keep working
  }
  loadEngine();

  // Sổ C — funnel Wyckoff gốc (0.2.97): tick riêng 20 phút trên nến ngày, độc
  // lập cycle book B. Sổ A (Vulcan) đã tự start ở instrumentation lúc boot.
  startWyckoffEngine();
  startLiquidEngine([...UNIVERSE]); // D Liquid — SHORT distribution, cùng Universe với C

  // train/broadcast-verdict snapshots for GET /api/engine — warm now, refresh every minute
  void trainSnapshot();
  const trainIv = setInterval(() => void trainSnapshot(), 60_000);
  trainIv.unref?.();
  void bcastSnapshot();
  const bcastIv = setInterval(() => void bcastSnapshot(), 60_000);
  bcastIv.unref?.();

  const lastBcast = { bucket: 0 };
  const lastUni = { bucket: 0 };
  // bucket 8h LỆCH PHA +4h cho tin "QUÉT LỆNH · TOP 10" — universe rơi 0/8/16h,
  // digest rơi 4/12/20h (giờ máy chủ) để hai tin dài không dồn một lúc
  const lastDigest = { bucket: 0 };
  const lastImprove = { bucket: -1 };
  const lastResolve = { at: 0 };
  // at=0 → lượt mổ bổ sung đầu tiên chạy ngay tick đầu tiên (~15s sau boot);
  // sau đó mỗi lượt cách nhau 6h (AUTOPSY_BACKFILL_MS)
  const lastAutopsyBf = { at: 0 };

  const tick = async (): Promise<void> => {
    const { p } = eng();
    // M1 — renew lease mỗi tick (TTL 90s > nhịp 60s); mất lease chỉ log, không
    // giết engine (fail-open — trường hợp thật chỉ xảy ra khi DB đóng băng).
    void holdEngineLease().catch(() => {});
    // autopsy backfill — nằm TRƯỚC cổng syncedAt: mổ bổ sung chỉ cần DB +
    // klines + LLM, không phụ thuộc cfg engine sync từ trình duyệt (0.2.33)
    if (Date.now() - lastAutopsyBf.at >= AUTOPSY_BACKFILL_MS) {
      lastAutopsyBf.at = Date.now();
      void autopsyBackfill(3).catch((e) =>
        console.error(`[autopsy] backfill: ${e instanceof Error ? e.message : e}`),
      );
    }
    if (!p.syncedAt) return; // idle until the first browser sync
    try {
      // hourly / daily stat digests (marker-guarded inside the lib) — 0.2.35:
      // KHÔNG còn đòi cfg.on: thống kê là báo cáo, không phải phần của auto
      // trading — bật chế độ Giờ/Ngày là chảy, auto tắt vẫn chảy
      if (p.cfg.statHourly || p.cfg.statDaily) {
        await pushAutoDigests({ hourly: p.cfg.statHourly, daily: p.cfg.statDaily }).catch(() => undefined);
      }
      // 5-min bucket — verdicts "TOP coin" (scan refresh included; KHÔNG gửi TG)
      const b5 = Math.floor(Date.now() / (5 * 60_000));
      if ((p.cfg.broadcast || p.cfg.on) && b5 !== lastBcast.bucket) {
        lastBcast.bucket = b5;
        await broadcastTick().catch((e) => console.error(`[engine] broadcast tick: ${e instanceof Error ? e.message : e}`));
      }
      // 8h bucket — universe re-rank
      const b8 = Math.floor(Date.now() / UNIVERSE_SCAN_MS);
      if (b8 !== lastUni.bucket) {
        lastUni.bucket = b8;
        if (tgReady() || p.cfg.on) await submitUniverse().promise.catch(() => undefined);
      }
      // 8h bucket lệch +4h — tin Telegram "QUÉT LỆNH · TOP 10" (0.2.35)
      const d8 = Math.floor((Date.now() - SCAN_DIGEST_OFFSET_MS) / pval("SCAN_DIGEST_EVERY_MS", SCAN_DIGEST_EVERY_MS));
      if (d8 !== lastDigest.bucket) {
        lastDigest.bucket = d8;
        await scanDigestTick().catch((e) => console.error(`[engine] scan digest: ${e instanceof Error ? e.message : e}`));
      }
      // suggestions resolve — every 5 min
      if (Date.now() - lastResolve.at > 5 * 60_000) {
        lastResolve.at = Date.now();
        await resolveTick();
      }

      // 4h bucket - auto-train all (fix: truoc gio train chi bam tay, 20h khong train la chet)
      const bTrain = Math.floor(Date.now() / (4 * 60 * 60_000));
      if ((globalThis as any).__autoTrainBucket !== bTrain) {
        (globalThis as any).__autoTrainBucket = bTrain;
        void submitTrainAll().promise.then((r) => console.log(`[engine] auto-train done ${JSON.stringify(r).slice(0, 200)}`)).catch((e) => console.error(`[engine] auto-train fail: ${e instanceof Error ? e.message : e}`));
      }

      // 6h self-improve agent (P1–P4) — measure methods, tighten/restore gates
      const bImp = Math.floor(Date.now() / (6 * 60 * 60_000));
      if (bImp !== lastImprove.bucket) {
        lastImprove.bucket = bImp;
        try {
          await runAgentTick(p.cfg, p.leverage, (patch) => {
            p.cfg = { ...p.cfg, ...patch };
            // AGENTS — KHÔNG preset ở đây: đây là self-improve evolve, không phải panel
            persistEngine();
          });
        } catch (e) {
          console.error(`[engine] self-improve: ${e instanceof Error ? e.message : e}`);
        }
      }

      // paper-trade cycle due?
      if (p.cfg.on && (p.nextCycleAt <= 0 || Date.now() >= p.nextCycleAt)) {
        p.nextCycleAt = Date.now() + p.cfg.cycleMin * 60_000;
        persistEngine();
        await requestCycleTick();
      }
    } catch (e) {
      console.error(`[engine] tick error: ${e instanceof Error ? e.message : e}`);
    }
  };

  const watcher = (): void => {
    void watcherTick();
  };

  // one visible line per boot — its ABSENCE in server logs means this module
  // never loaded (stale build) and the backend engine is NOT running
  const { p } = eng();
    p.nextCycleAt = 0; // HOT: scan thay dat la tick ngay, khong doi 15m dau
  console.log(
    `[engine] scheduler armed — scan/train/universe/cycle run on the server (synced: ${p.syncedAt ? "yes" : "waiting for first client sync"}, workers: ${xgbPoolAvailable() ? "threads" : "inline fallback"})`,
  );

  const boot = setTimeout(() => {
    void tick();
  }, 15_000);
  boot.unref?.();
  const iv = setInterval(() => void tick(), 60_000);
  iv.unref?.();
  const ivw = setInterval(watcher, 20_000);
  ivw.unref?.();

  // 0.2.54 — nhịp tự tiến hoá: vòng đầu sau 10 phút boot, sau đó mỗi
  // EVOLVE_ROUND_MIN phút (mặc định 6h); theo dõi sau-áp mỗi 30 phút.
  const evBoot = setTimeout(() => void runEvolveRoundNow(), 10 * 60_000);
  evBoot.unref?.();
  const evIv = setInterval(() => void runEvolveRoundNow(), 6 * 3_600_000);
  evIv.unref?.();
  const evWatchIv = setInterval(() => void runEvolveWatchNow(), 30 * 60_000);
  evWatchIv.unref?.();

  // 0.2.93 — book A (Vulcan/DonchianBreakout port): engine riêng bảng VulcanBook,
  // bám nến 15m, KHÔNG đụng chuỗi vốn book B. VULCAN_A=0 để tắt.
  try {
    startVulcanEngine([...UNIVERSE]);
  } catch (e) {
    console.error(`[vulcan] failed to start: ${e instanceof Error ? e.message : String(e)}`);
  }
}
import { isPendingExpired, priceTouched } from "@/lib/pending-entry";
