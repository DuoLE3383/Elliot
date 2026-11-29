// ─── VULCAN ENGINE (0.2.93) — book dry-run CHIẾN LƯỢC A, tách biệt hoàn toàn ───
// Sổ A (DonchianBreakout port — ./vulcan) sống trong bảng VulcanBook RIÊNG,
// KHÔNG đụng bảng AutoTrade (book B — Elliott) và engine.ts. Lý do tách bảng:
// một lỗi logic bên A không bao giờ làm vỡ chuỗi vốn của B, và /arena đọc
// được cả hai book để so head-to-head.
//
// Luồng vốn book A: chuỗi tuyến tính như book B (capitalAfter kế thừa) — một vị
// thế mở TOÀN CỤC tại mỗi thời điểm (đơn giản, rà book được bằng audit-book).
// Vốn xuất phát = vốn ví DryRunState sau lần reset gần nhất (cùng mốc với B
// để so sánh công bằng), fallback 1000.
//
// Nhịp: bám mốc nến 15m đóng (mốc :00/:15/:30/:45 + 15s cho kline chốt),
// quét lần lượt VULCAN_SYMBOLS; mở/tköng một vị thế theo decideVulcanLive().
// pm2 restart an toàn: stop/peak/trailArmed lưu trong dòng DB, tick kế tiếp
// tự nhận lại vị thế dở từ nến mới.

import { db } from "./db";
import { tgSendMessage } from "./telegram-store";
import { fmtPrice } from "./i18n";
import { buildTradeHeader } from "./tg-msgs";
import { readUnifiedSettled } from "./unified-balance";
import { stake as stakeFromWallet, settle as settleToWallet, getWallet } from "./staking";
import { liquidationClampPnl } from "./liquidation";
import { fetchKlinesDirect } from "./klines-direct";
import { feeRoi, pval, VUL_ATR_STOP_MULT, VUL_VOL_FACTOR } from "./params";
import { readWallet } from "./autostate";
import { bookAOn } from "./books-flags";
import {
  VULCAN_DEFAULTS,
  computeIndicators,
  entrySignalAt,
  type Candle,
  type VulcanParams,
} from "./vulcan";

// Pair lấy từ pair scan / Universe — KHÔNG hardcode, KHÔNG fallback.
// startVulcanEngine(symbols: string[]) nhận symbols từ scheduler, scan fail -> STANDBY.
export function vulcanSymbolsFromUniverse(universe: string[], topN = 5): string[] {
  return universe.slice(0, topN);
}
export const VULCAN_STAKE_PCT = 10; // mỗi lệnh dùng 10% equity book A
export const VULCAN_LEV = VULCAN_DEFAULTS.leverage; // 5 — đúng chiến lược gốc

/** 0.3.0 — tham số book A đọc runtime (tune-2 "nâng cấp cấp 2"): đúng 2 núm RR
 *  (atrStopMult — độ rộng stop) + quality floor (volFactor — sàn dòng tiền);
 *  phần còn lại giữ VULCAN_DEFAULTS nguyên vẹn như chiến lược gốc. Override
 *  runtime qua setOverride → hiệu lực NẾN 15m KẾ TIẾP (stop mới áp cho lệnh
 *  mới — lệnh đang mở giữ stop lúc mở, đúng nghĩa "không đổi thân phận"). */
function vulcanLiveParams(): VulcanParams {
  return {
    ...VULCAN_DEFAULTS,
    atrStopMult: pval("VUL_ATR_STOP_MULT", VUL_ATR_STOP_MULT),
    volFactor: pval("VUL_VOL_FACTOR", VUL_VOL_FACTOR),
    trailArmRoi: pval("VUL_TRAIL_ARM_ROI", 4),
    trailGapRoi: pval("VUL_TRAIL_GAP_ROI", 2),
    trailLockRoi: pval("VUL_TRAIL_LOCK_ROI", 2),
  };
}

export interface VulcanOpenState {
  side: "LONG" | "SHORT";
  entry: number;
  entryTime: number; // ms — entryTime của dòng DB
  barsHeld: number; // số nến 15m đã trôi qua kể từ nến vào lệnh
  stopPrice: number;
  peak: number;
  trailArmed: boolean;
}

export type VulcanAction =
  | { kind: "hold" }
  | { kind: "open"; side: "LONG" | "SHORT"; entry: number; stopPrice: number; atr: number }
  | { kind: "close"; price: number; exitKind: string };

/** Trailing có thể siết stop/đỉnh — trả kèm để engine ghi DB cho tick sau. */
export interface VulcanLiveState {
  stopPrice: number;
  peak: number;
  trailArmed: boolean;
}

export interface VulcanDecision {
  action: VulcanAction;
  state?: VulcanLiveState;
}

/**
 * Quyết định cho MỘT symbol tại nến đóng cuối cùng (nowIdx = cuối mảng).
 * Thứ tự thoát khớp backtest: 1) stop chạm (gap → khớp open), 2) trailing
 * siết stop, 3) ROI ladder theo phút nắm giữ, 4) tín hiệu thoát mid/RSI
 * (chỉ sau minHoldBars nến). Không có vị thế → xem tín hiệu vào (nến cuối).
 */
export function decideVulcanLive(candles: Candle[], open: VulcanOpenState | null, p: VulcanParams): VulcanDecision {
  const ind = computeIndicators(candles, p);
  const i = candles.length - 1;
  const bar = candles[i];
  if (i < p.donPeriod + 1) return { action: { kind: "hold" } };

  if (open) {
    const state: VulcanLiveState = { stopPrice: open.stopPrice, peak: open.peak, trailArmed: open.trailArmed };
    // 1) stop theo giá (stop đã được trailing siết từ các tick trước)
    if (open.side === "LONG" && bar.l <= state.stopPrice)
      { const isTrailL = state.stopPrice > (open?.entry ?? 0); return { action: { kind: "close", price: Math.min(bar.o, state.stopPrice), exitKind: isTrailL ? "trail" : "sl" }, state }; }
    if (open.side === "SHORT" && bar.h >= state.stopPrice)
      { const isTrailS = state.stopPrice < (open?.entry ?? 0); return { action: { kind: "close", price: Math.max(bar.o, state.stopPrice), exitKind: isTrailS ? "trail" : "sl" }, state }; }

    const movePct = open.side === "LONG" ? ((bar.c - open.entry) / open.entry) * 100 : ((open.entry - bar.c) / open.entry) * 100;
    const heldMin = (bar.t - open.entryTime) / 60000;

    // 2) trailing — cập nhật đỉnh bằng nến hiện tại, siết stop cho các tick sau
    if (open.side === "LONG" && bar.h > state.peak) state.peak = bar.h;
    if (open.side === "SHORT" && (state.peak === 0 || bar.l < state.peak)) state.peak = bar.l;
    // TRAIL PARAMS - khong de so cung: arm / gap / lock lay tu p (Panel / env)
    const peakMovePct = open.side === "LONG"
      ? ((state.peak - open.entry) / open.entry) * 100
      : ((open.entry - state.peak) / open.entry) * 100;
    const peakRoi = peakMovePct * VULCAN_LEV;
    // UNIFIED TRAIL ROI duy nhất: ROI>=4 => stop = ROI-1 (sổ A tp1Roi=null => luôn -1, bám tới TP)
    if (!state.trailArmed && peakRoi >= 4) state.trailArmed = true;
    if (state.trailArmed) {
      const stopRoi = peakRoi - 1;
      const stopMovePct = stopRoi / VULCAN_LEV;
      const ts = open.side === "LONG"
        ? open.entry * (1 + stopMovePct / 100)
        : open.entry * (1 - stopMovePct / 100);
      if (open.side === "LONG" && ts > state.stopPrice) state.stopPrice = ts;
      if (open.side === "SHORT" && ts < state.stopPrice) state.stopPrice = ts;
    }

    // 3) ROI ladder theo % giá + phút nắm giữ
    for (let k = p.roiLadder.length - 1; k >= 0; k--) {
      if (heldMin >= p.roiLadder[k].afterMin && movePct >= p.roiLadder[k].movePct)
        return { action: { kind: "close", price: bar.c, exitKind: `roi_${p.roiLadder[k].movePct}pct` }, state };
    }

    // 4) tín hiệu thoát (mid/RSI) — sau minHoldBars nến
    if (open.barsHeld >= p.minHoldBars) {
      if (open.side === "LONG" && (bar.c < ind.donMid[i] || ind.rsi[i] > p.rsiOverbought))
        return { action: { kind: "close", price: bar.c, exitKind: ind.rsi[i] > p.rsiOverbought ? "rsi_exit" : "mid_exit" }, state };
      if (open.side === "SHORT" && (bar.c > ind.donMid[i] || ind.rsi[i] < p.rsiOversold))
        return { action: { kind: "close", price: bar.c, exitKind: ind.rsi[i] < p.rsiOversold ? "rsi_exit" : "mid_exit" }, state };
    }
    const changed =
      state.stopPrice !== open.stopPrice || state.peak !== open.peak || state.trailArmed !== open.trailArmed;
    return { action: { kind: "hold" }, state: changed ? state : undefined };
  }

  const sig = entrySignalAt(candles, ind, i, p);
  if (!sig) return { action: { kind: "hold" } };
  const entry = bar.c;
  const atr = ind.atr[i];
  let distPct = atr > 0 ? ((p.atrStopMult * atr) / entry) * 100 : p.maxStopDistPct;
  if (distPct > p.maxStopDistPct) distPct = p.maxStopDistPct;
  const stopPrice = sig === "LONG" ? entry * (1 - distPct / 100) : entry * (1 + distPct / 100);
  return { action: { kind: "open", side: sig, entry, stopPrice, atr } };
}

// ── Sổ & chuỗi vốn ───────────────────────────────────────────────────────────

// SINGLE LEDGER: von dau cho lenh moi = wallet-settled (so cai duy nhat), khong dung chuoi capitalAfter rieng cua A nua.
// capitalBefore chi de ra so, von that luon lay tu wallet-settled - lockedMargin o engine B / getLockedMargin.
async function vulcanChainHead(): Promise<number> {
  return await getWallet();
}

async function vulcanSymbolTick(symbol: string, lastCandleT: Map<string, number>): Promise<void> {
  const kl = await fetchKlinesDirect(symbol, "15m", 130);
  if (kl.length < 40) return; // chưa đủ nến cho Donchian 20 + startup
  const lastT = kl[kl.length - 1].t;
  if (lastCandleT.get(symbol) === lastT) return; // nến đã xử lý rồi
  lastCandleT.set(symbol, lastT);

  const openRow = await db.vulcanBook.findFirst({ where: { status: "open" } }); // một vị thế toàn cục book A
  const isOpenForSymbol = openRow?.symbol === symbol;
  const now = Date.now();

  const open: VulcanOpenState | null =
    openRow && isOpenForSymbol
      ? {
          side: openRow.side === "SHORT" ? "SHORT" : "LONG",
          entry: openRow.entryPrice,
          entryTime: openRow.entryTime.getTime(),
          barsHeld: Math.max(0, Math.floor((lastT - openRow.entryTime.getTime()) / 900_000)),
          stopPrice: openRow.stopPrice,
          peak: openRow.peak,
          trailArmed: openRow.trailArmed,
        }
      : null;

  const decision = decideVulcanLive(kl as Candle[], open, vulcanLiveParams());
  const action = decision.action;

  if (action.kind === "close" && openRow && open) {
    const raw =
      open.side === "LONG" ? (action.price - open.entry) / open.entry : (open.entry - action.price) / open.entry;
    const movePct = Math.round(raw * 100 * 100) / 100;
    // L4 fix — clamp -100% thanh lý giống book B: movePct đã đánh dấu chiều, gap giá
    // vượt 100/lev là thanh lý, ROI không thể sâu hơn -100%.
    const rawRoe = Math.round((movePct * VULCAN_LEV - feeRoi(VULCAN_LEV)) * 100) / 100;
    const liq = liquidationClampPnl(open.side === "SHORT" ? "SHORT" : "LONG", movePct, VULCAN_LEV);
    const roePct = liq !== null ? liq : Math.max(-100, rawRoe);
    const stakeAmt = (openRow as any).stakeAmt ?? 0;
    // H2/M2 — claim-first: UPDATE WHERE status="open" chạm trước, path nào đổi
    // được status mới được settle (chống đóng trùng giữa watcher và cycle).
    const claim = await db.vulcanBook.updateMany({
      where: { id: openRow.id, status: "open" },
      data: { status: "closed", exitPrice: action.price, exitTime: new Date(now), exitKind: action.exitKind, movePct, roePct, stakeAmt },
    });
    if (claim.count === 0) return; // đã đóng ở nhịp khác — không settle lần hai
    const after = await settleToWallet(stakeAmt, roePct).catch((e) => { console.error(`[vulcan] SETTLE FAIL ${symbol} id=${openRow.id}: ${e instanceof Error ? e.message : e}`); return 0; });
    // settle qua staking.ts
    console.log(`[vulcan] CLOSE ${open.side} ${symbol} @ ${action.price} (${action.exitKind}) move ${movePct}% ROI ${roePct}% stake S=${stakeAmt} → B=${after}`);
    // D4 — Telegram CLOSE book A (fire-and-forget — lỗi mạng không chặn settlement)
    void tgSendMessage(
      [
        `CLOSE A - ${open.side} ${symbol}`,
        `Exit ${action.price} - ${action.exitKind.toUpperCase()} - So A Vulcan`,
        `Move ${movePct}% - ROI ${roePct}%`,
        `Von S=${stakeAmt} -> B=${after} (lev x${VULCAN_LEV}, stake ${VULCAN_STAKE_PCT}%)`,
      ].join(String.fromCharCode(10)),
      "HTML",
      { dedupeKey: `close:A:${openRow.id}` },
    ).catch(() => {});
    return;
  }

  if (action.kind === "open" && !openRow) {
    // cờ book A tắt → chỉ quản lý exit, không mở lệnh mới (toggle chiến lược /auto)
    if (!bookAOn()) return;
    // SINGLE LEDGER: tru stake THAT truoc create - chainHead cu bo
    // H2 — create fail thì hoàn stake (settleClose với PnL 0)
    const head = await getWallet().catch(() => 0);
    const S = await stakeFromWallet(VULCAN_STAKE_PCT);
    let created: any;
    try {
      created = await db.vulcanBook.create({
      data: {
        symbol,
        side: action.side,
        entryPrice: action.entry,
        entryTime: new Date(now),
        status: "open",
        stopPrice: action.stopPrice,
        peak: action.side === "LONG" ? kl[kl.length - 1].h : kl[kl.length - 1].l,
        trailArmed: false,
        stakeAmt: S,
      },
      });
    } catch (e) {
      await settleToWallet(S, 0).catch((re) => console.error(`[vulcan] REFUND FAIL ${symbol} S=${S}: ${re instanceof Error ? re.message : re}`));
      throw e;
    }
    console.log(`[vulcan] OPEN ${action.side} ${symbol} @ ${action.entry} stop ${action.stopPrice.toFixed(2)} (ATR×${vulcanLiveParams().atrStopMult}) vốn ${head} id=${created.id}`);
    const unifiedBalA = await readUnifiedSettled().then((u) => u.balance).catch(() => undefined);
    void tgSendMessage(
      [
      ...buildTradeHeader("📡", "OPEN", { symbol, interval: "15m", side: action.side, book: "A" }),
      `🎯 Entry <b>${fmtPrice(Number(action.entry))}</b>`,
      `🛑 Stop Loss <b>${fmtPrice(Number(action.stopPrice))}</b> · Trailing — Donchian (no fixed TP)`,
      "",
      `⚖️ Leverage ×5 · Stake 10% of Balance`,
      "",
      ...(unifiedBalA != null ? [`💰 Balance <b>${unifiedBalA.toFixed(2)}</b> USDT`] : []),
      ].join("\n"),
      "HTML",
      { dedupeKey: `open:A:${created.id}` },
    ).catch(() => {});
    return;
  }

  // hold — nhưng nếu trailing vừa siết stop thì cập nhật DB cho tick sau
  if (openRow && isOpenForSymbol && open && decision.state && decision.state.stopPrice !== open.stopPrice) {
    await db.vulcanBook.update({
      where: { id: openRow.id },
      data: { stopPrice: decision.state.stopPrice, peak: decision.state.peak, trailArmed: decision.state.trailArmed },
    });
  }
}

let started = false;

/** Khởi động nhịp book A — gọi MỘT lần lúc boot (engine.ts). VULCAN_A=0 để tắt. */
export function startVulcanEngine(symbols: string[] = []): void {
  if (!symbols.length) { console.warn('[vulcan] Universe empty — STANDBY, no hardcoded pair fallback'); return; }
  const VULCAN_SYMBOLS = symbols;
  if (started || process.env.VULCAN_A === "0") return;
  started = true;
  const lastCandleT = new Map<string, number>();
  const tickAll = async (): Promise<void> => {
    for (const sym of VULCAN_SYMBOLS) {
      try {
        await vulcanSymbolTick(sym, lastCandleT);
      } catch (e) {
        console.error(`[vulcan] ${sym}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  // boot: sau 40s chạy một lượt (nhận lại vị thế dở sau restart), rồi bám mốc 15m
  const boot = setTimeout(() => {
    void tickAll();
    const arm = (): void => {
      const now = Date.now();
      const next = Math.ceil(now / 900_000) * 900_000 + 15_000;
      const t = setTimeout(() => {
        void tickAll().then(arm);
      }, next - now);
      t.unref?.();
    };
    arm();
  }, 40_000);
  boot.unref?.();
  console.warn(`[vulcan] engine A starting — ${symbols.length} symbol (from Universe rank) 15m, lev ${VULCAN_LEV}, stake ${VULCAN_STAKE_PCT}%, book VulcanBook`);
}
