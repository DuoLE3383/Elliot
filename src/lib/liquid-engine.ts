/**
 * D - LIQUID - Wyckoff Distribution SHORT, runs in parallel with A/B/C.
 * Mirror of Wyckoff C (LONG accumulation) but reversed:
 *   C: Spring/SOS -> LONG | D: Upthrust/Breakdown -> SHORT
 * Only SHORT when RISK_OFF + valid range + Upthrust/Breakdown.
 * Opposite of LONG in C = STAY OUT, not SHORT - D is the SHORT side.
 */
import { detectUpthrust, detectDistribution } from "./wyckoff-engine";
import { identifyTradingRange } from "./wyckoff-gate";
import { fetchKlinesDirect } from "./klines-direct";
import { breadthPct } from "./wyckoff-gate";
import { db } from "./db";
import { tgSendMessage } from "./telegram-store";
import { fmtPrice } from "./i18n";
import { buildTradeHeader } from "./tg-msgs";
import { readUnifiedSettled } from "./unified-balance";
import { stake as stakeFromWallet, settle as settleToWallet } from "./staking";
import { liquidationClampPnl } from "./liquidation";

// Pair lấy từ pair scan / Universe — KHÔNG hardcode, KHÔNG fallback.
// startLiquidEngine(symbols: string[]) nhận symbols từ scheduler, scan fail -> STANDBY.
export function liquidSymbolsFromUniverse(universe: string[]): string[] {
  return [...universe];
}
export const LIQUID_LEV = 3;
export const LIQUID_STAKE_PCT = 10;

export type LiquidDecision =
  | { action: "SHORT"; reason: string; stopPct: number; tp1Pct: number }
  | { action: "WAIT"; reason: string };

export function decideLiquidShort(
  d: any[],
  breadth: number | null,
  breadthMin: number,
  interval = "1d"
): LiquidDecision {
  if (breadth === null)
    return { action: "WAIT", reason: "breadth null - no SHORT khi khong do duoc thi truong" };
  if (breadth >= breadthMin)
    return { action: "WAIT", reason: `RISK_ON (breadth ${breadth}%) - no SHORT while market recovers` };
  const tfScale = { "1h": { rangeMin: 1.5, driftMax: 10 }, "4h": { rangeMin: 2.5, driftMax: 15 }, "1d": { rangeMin: 3.0, driftMax: 25 } } as Record<string, { rangeMin: number; driftMax: number }>;
  const scale = tfScale[interval] ?? tfScale["1d"];
  const range = identifyTradingRange(d, 90, 3, 1, { minW: scale.rangeMin, driftMax: scale.driftMax });
  if (!range)
    return { action: "WAIT", reason: `no valid trading range (width ${scale.rangeMin}-60%, drift <=${scale.driftMax}%, test >=1 each side)` };
  const up = detectUpthrust(d);
  const dist = detectDistribution(d);
  if (!up && !dist)
    return { action: "WAIT", reason: "no Upthrust / Distribution - waiting for distribution confirmation" };
  // CHAT DIST: dist 1 minh (bias + vol kho) chua du - phai dong DUOI resistance moi la breakdown that
  if (!up && dist) {
    const lastC = Number((d[d.length-1] as any)?.close ?? (d[d.length-1] as any)?.c ?? 0);
    const res = (range as any)?.resistance ?? 0;
    if (!res || lastC >= res) return { action: "WAIT", reason: `Distribution chua breakdown - close ${lastC} van >= resistance ${res}` };
  }
  const last: any = d[d.length - 1];
  const entry = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
  if (!entry || entry <= 0) return { action: "WAIT", reason: "invalid entry price" };
  const atrPrice = (range.atrPct / 100) * entry;
  const stopPrice = range.resistance + 0.5 * atrPrice;
  let stopPct = ((stopPrice - entry) / entry) * 100;
  if (!Number.isFinite(stopPct)) stopPct = 2.0;
  stopPct = Math.min(Math.max(stopPct, 0.5), 10);
  const tp1Pct = stopPct * 1.4;
  return {
    action: "SHORT",
    reason: up ? `Upthrust: ${up.reason}` : `Distribution: ${dist!.reason}`,
    stopPct,
    tp1Pct,
  };
}




// ─── Scheduler entry — mirror C, nhưng SHORT ───
let _liquidTimer: any = null;
let _liquidStatus = { state: "STANDBY", reason: "not scanned yet", lastScan: "" };
let _lastDOpenAt = 0; // cooldown D: 15 phut / 1 lenh
export function gateLiquidForLong(d: any[], breadth: number | null, interval = "1d"): { pass: boolean; reason: string } {
  const dec = decideLiquidShort(d, breadth, 60, interval);
  if (dec.action === "SHORT") return { pass: false, reason: `D Liquid: ${dec.reason} - block LONG` };
  return { pass: true, reason: `D Liquid: ${dec.reason} - pass LONG` };
}

export function liquidEngineStatus() { return { ..._liquidStatus }; }
export async function startLiquidEngine(symbols: string[]) {
  console.log(`[liquid] engine D starting — ${symbols.length} symbol (from Universe rank) 1d, lev 3, stake 10%, SHORT distribution`);
  if (_liquidTimer) return;
  const scanOnce = async () => {
    const list = liquidSymbolsFromUniverse(symbols);
    if (list.length === 0) {
      _liquidStatus = { state: "STANDBY", reason: "Empty Universe - waiting for pair scan", lastScan: new Date().toISOString() };
      return;
    }
    // Close open D orders neu cham TP/SL — neu khong, lenh se treo open mai
    try {
      const opens = await db.liquidBook.findMany({ where: { status: "open" } });
      for (const o of opens) {
        const kd: any[] = await fetchKlinesDirect(o.symbol, "1h", 2);
        const last: any = kd[kd.length - 1];
        const mark = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
        if (!mark || !o.entryPrice) continue;
        const movePct = ((mark - o.entryPrice) / o.entryPrice) * 100; // SHORT: move am = loi
        let exitKind: string | null = null;
        if (mark <= o.tpPrice) exitKind = "tp";
        else if (mark >= o.stopPrice) exitKind = "sl";
        // TRAILING D: theo doi day thap nhat (peak), hoi len 2% tu day + dang lai -> chot
        else {
          const peakLow = (o as any).peak && (o as any).peak > 0 ? (o as any).peak : mark;
          const newPeak = Math.min(peakLow, mark);
          if (newPeak !== peakLow) { try { await db.liquidBook.update({ where: { id: o.id }, data: { peak: newPeak } }); } catch {} }
          const profitPct = -movePct * 3;
          if (profitPct > 2 && mark >= newPeak * 1.02) exitKind = "trail";
          // TIME-EXIT: qua 72h khong TP/SL -> dong, khong treo mai
          else if (Date.now() - new Date(o.entryTime).getTime() > 72 * 3600 * 1000) exitKind = "time";
        }
        if (exitKind) {
          // L4 fix — clamp -100% thanh lý: movePct là RAW (SHORT: giá tăng = lỗ),
          // movePct đánh dấu chiều = -movePct; thanh lý khi -movePct <= -100/3.
          const rawPnl = -movePct * 3 - (0.05 * 3 * 2) // feeRoi(3) = 0.05*lev*2, giong B/C
          const liq = liquidationClampPnl("SHORT", -movePct, 3);
          const pnlPct = liq !== null ? liq : Math.max(-100, rawPnl);
          const marginD = Number((o as any).stakeAmt ?? 0);
          // H2/M2 — claim-first: UPDATE WHERE status="open" chạm trước khi settle
          const claim = await db.liquidBook.updateMany({ where: { id: o.id, status: "open" }, data: { status: "closed", exitPrice: mark, exitTime: new Date(), exitKind, exitReason: exitKind === "tp" ? "TP RR 1.4" : exitKind === "trail" ? "Trailing 2% tu day" : exitKind === "time" ? "Time-exit 72h" : "SL", movePct, pnlPct, stakeAmt: marginD } });
          if (claim.count === 0) continue; // đã đóng ở nhịp khác — không settle lần hai
          const capAfterD = await settleToWallet(marginD, pnlPct).catch((e) => { console.error(`[liquid] SETTLE FAIL ${o.symbol} id=${o.id}: ${e instanceof Error ? e.message : e}`); return 0; });
          console.log(`[liquid] CLOSE ${exitKind.toUpperCase()} ${o.symbol} @ ${mark} · pnl ${pnlPct.toFixed(2)}%`);
          // D4 — Telegram CLOSE book D (fire-and-forget) — book D đã có chuỗi vốn +
          // phí round-trip, nên message đủ 4 dòng như A/C
          void tgSendMessage(
            [
              `CLOSE D - ${o.symbol} SHORT`,
              `Exit ${mark} - ${exitKind.toUpperCase()} - So D Liquid`,
              `Move ${movePct.toFixed(2)}% - ROI ${pnlPct.toFixed(2)}%`,
              `Von S=${marginD.toFixed(2)} -> B=${capAfterD.toFixed(2)} (lev x3, stake 10%)`,
            ].join(String.fromCharCode(10)),
            "HTML",
            { dedupeKey: `close:D:${o.id}` },
          ).catch(() => {});
        }
      }
    } catch {}
    let breadth: number | null = null;
    try { const b: any = await (breadthPct as any)(list); breadth = b?.pct ?? null; } catch { breadth = null; }
    let lastReason = "scanning";
    let openedThisScan = 0; // toi da 1 lenh D / scan
    const reasonCount: Record<string, number> = {};
    for (const tf of ["1h", "4h", "1d"]) for (const sym of list) {
      try {
        const d = await fetchKlinesDirect(sym, tf, 250); // D quet sau: detector can 201/220 nen
        if (!d || d.length < 220) continue; // du nen cho ca 2 detector
        const dec = decideLiquidShort(d, breadth, 60, tf);
        lastReason = `${sym}: ${dec.reason}`;
        const key = dec.reason.split(" — ")[0].slice(0, 40);
        reasonCount[key] = (reasonCount[key] ?? 0) + 1;
        if (dec.action === "SHORT" && openedThisScan >= 1) { console.log(`[liquid] SKIP ${sym} - da mo 1 lenh D trong scan nay`); }
        else if (dec.action === "SHORT" && Date.now() - _lastDOpenAt < 15 * 60 * 1000) { console.log(`[liquid] SKIP ${sym} - D cooldown 15p`); }
        else if (dec.action === "SHORT") {
          const last: any = d[d.length - 1];
          const entry = Number(last?.close ?? last?.c ?? last?.closePrice ?? 0);
          if (entry > 0) {
            const existing = await db.liquidBook.findFirst({ where: { symbol: sym, status: "open" } });
            if (!existing) {
              const stopPrice = entry * (1 + dec.stopPct / 100);
              const tpPrice = entry * (1 - (dec.stopPct * 1.4) / 100);
              const { getWallet } = await import("./staking"); const equityD = await getWallet(); const S = await stakeFromWallet(10); _lastDOpenAt = Date.now(); openedThisScan++;
              // H2 — create fail thì hoàn stake D
              try {
                await db.liquidBook.create({ data: { symbol: sym, side: "SHORT", stakeAmt: S, trigger: ("[" + tf + "] " + dec.reason).slice(0, 80), score: 0, breadth, entryPrice: entry, status: "open", stopPrice, tpPrice } });
              } catch (e) {
                await settleToWallet(S, 0).catch((re) => console.error(`[liquid] REFUND FAIL ${sym} S=${S}: ${re instanceof Error ? re.message : re}`));
                throw e;
              }
              console.log(`[liquid] OPEN SHORT ${sym} [${tf}] @ ${entry} · SL ${stopPrice.toFixed(2)} · TP ${tpPrice.toFixed(2)} · ${dec.reason}`);
    const unifiedBalD = await readUnifiedSettled().then((u) => u.balance).catch(() => undefined);
    void tgSendMessage(
      [
      ...buildTradeHeader("📡", "OPEN", { symbol: sym, interval: tf, side: "SHORT", book: "D" }),
      `🎯 Entry <b>${fmtPrice(Number(entry))}</b>`,
      `🛑 Stop Loss <b>${fmtPrice(Number(stopPrice))}</b> (+${dec.stopPct.toFixed(2)}% price)`,
      `🏁 Take Profit <b>${fmtPrice(Number(tpPrice))}</b> (−${(dec.stopPct * 1.4).toFixed(2)}% price)`,
      "",
      `⚖️ Leverage ×3 · Stake 10% of Balance`,
      "",
      ...(unifiedBalD != null ? [`💰 Balance <b>${unifiedBalD.toFixed(2)}</b> USDT`] : []),
      ].join("\n"),
      "HTML",
      { dedupeKey: `open:D:${sym}:${tf}:${entry}` },
    ).catch(() => {});
            } else {
              console.log(`[liquid] SKIP ${sym} - already has open order`);
            }
          }
          if (openedThisScan >= 1) break;
        }
      } catch { continue; }
    }
    _liquidStatus = { state: "SCANNING", reason: lastReason, lastScan: new Date().toISOString() };
    console.log(`[liquid] scan done · breadth ${breadth ?? "?"}% · reasons: ${JSON.stringify(reasonCount)} · last: ${lastReason}`);
  };
  await scanOnce().catch((e) => { console.log(`[liquid] scan error: ${String((e as any)?.message ?? e)}`); _liquidStatus = { state: "STANDBY", reason: "scan error - retry in 60s", lastScan: new Date().toISOString() }; });
  _liquidTimer = setInterval(() => { scanOnce().catch(() => {}); }, 60_000);
  _liquidTimer.unref?.();
}