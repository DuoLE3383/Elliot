// ─── /api/autotrade — dry-run auto-trading position book ─────────────────────
// GET   → { trades, open, capital, stats } — capital = last closed capitalAfter,
//         falling back to the open position's entry capital (never null while a
//         position exists — the digest used to render "? USDT")
// GET ?part=open → { open, capital } NHẸ cho dải "lệnh đang mở" đầu trang
//         (chỉ 1 hàng DB — không kéo 200 lệnh lịch sử lẫn bảng combo)
// POST  { action: "open", symbol, interval, side, entryPrice, slPct, tpPct,
//         leverage, stakePct, prob, acc, auc, score, capitalBefore }
//         → opens ONE position; rejected while another is open
// PATCH { action: "close", id, exitPrice, exitKind } → settles ROI + capital
// PATCH { action: "reset" }                          → wipe the whole book
// PATCH { action: "reset_capital", capital?, note? }  → LỆNH CAPITAL RESET (0.2.86):
//         xoá sạch book lệnh + ghi vốn mới vào ví DryRunState (một dòng id
//         "wallet"). capital thiếu → giữ vốn ví hiện có (lần reset trước) hoặc
//         1000. readAutoState rơi về ví khi book trống → UI thấy tiền NGAY, và
//         capitalBefore của lệnh kế tiếp bắt đầu đúng từ con số đó.
// PATCH { action: "audit", repair?: bool }           → RÀ SỔ DRY-RUN (0.2.87):
//         tính lại ROI mọi lệnh closed theo công thức hiện hành (phí round-trip
//         + thanh lý −100), thống kê LONG/SHORT tách biệt trước/sau chuẩn hoá.
//         repair=true → ghi ROI đúng + CHẠY LẠI CHUỖI VỐN toàn book.
// DELETE ?id                                    → remove one row (housekeeping)

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db"
import { getWallet, stake as stakeFromWallet, settle as settleToWallet } from "@/lib/staking";
import { fetchBoard24h } from "@/lib/klines-direct";
import { isCorruptDbError, corruptDbHint } from "@/lib/db-hardening";
import { readAutoState, readOpenPosition, readWallet, serialize } from "@/lib/autostate";
import { feeRoi } from "@/lib/autotrade";
import { combineClosePnl } from "@/lib/trade-mgmt";
import { autopsyClosedTrade } from "@/lib/autopsy";
import { auditBook, repairBook, auditEntryClose } from "@/lib/audit-book";
import { closeTradeDirect } from "@/lib/engine";
import { clampStake } from "@/lib/params";
import { tgSendMessage } from "@/lib/telegram-store";
import { getMarkPrice } from "@/lib/mark-price";
import { msgOpen } from "@/lib/tg-msgs";
import { readUnifiedSettled, resetSettledWallet } from "@/lib/unified-balance";

export const dynamic = "force-dynamic";

const num = (v: unknown, lo: number, hi: number, fb: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};

// 0.2.92 — DB hỏng (SQLITE_CORRUPT) không còn 500 trần: trả 503 + hint đầy đủ,
// UI hiện luôn hướng dẫn .recover thay vì "failed" vô nghĩa.
const corruptDbResponse = () =>
  NextResponse.json(
    { ok: false, error: "db_corrupt", message: corruptDbHint() },
    { status: 503 },
  );

export async function GET(req: NextRequest) {
  // ?part=open — dải vị thế đang mở poll mỗi 5s; chỉ 1 hàng, rẻ cho điện thoại
  if (req.nextUrl.searchParams.get("part") === "open") {
    return NextResponse.json(await readOpenPosition());
  }
  return NextResponse.json(await readAutoState());
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (body.action !== "open") {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase().slice(0, 20) : "";
  const interval = typeof body.interval === "string" ? body.interval.slice(0, 8) : "";
  const side = body.side === "SHORT" ? "SHORT" : "LONG";
  // MARK: entry phải là mark thật lúc khớp, không lấy entryPrice bịa từ body/scan.
  // Body entryPrice chỉ là fallback nếu board hụt.
  let entryPrice = await getMarkPrice(symbol);
  if (entryPrice <= 0) {
    entryPrice = num(body.entryPrice, 0, Infinity, 0);
  }
  if (!symbol || !interval || entryPrice <= 0) {
    return NextResponse.json({ error: "symbol, interval, entryPrice required" }, { status: 400 });
  }

  const existing = await db.autoTrade.findFirst({ where: { status: { in: ["open", "pending"] }, symbol, interval } });
  if (existing) {
    return NextResponse.json({ error: "position_open", open: serialize(existing) }, { status: 409 });
  }

  // SINGLE LEDGER: von = staking getWallet() - da tru stake cac lenh dang mo, da cong settled PnL
  const equityNow = await getWallet();
  // L1 — validate stake tại MỘT điểm: mọi ngưỡng stake đi qua clampStake
  // (envelope RISK_MAX_STAKE) thay vì ba bộ luật lệch nhau.
  const stakePctNow = clampStake(num(body.stakePct, 1, 100, 10));
  // H2 — stake TRƯỚC create nhưng có HOÀN: create fail (SQLite busy, ràng buộc)
  // thì hoàn stake ngay, tiền ảo không bốc hơi cách im lặng.
  const stakeAmtNow = await stakeFromWallet(stakePctNow); // mo tru stake ngay
  let row: Awaited<ReturnType<typeof db.autoTrade.create>>;
  try {
    row = await db.autoTrade.create({
    data: {
      status: "open", // MARK IMMEDIATE: entryPrice gửi lên đã là mark, SL/TP suy ra từ entry này
      symbol,
      interval,
      side,
      entryPrice,
      slPct: num(body.slPct, 0.1, 90, 2),
      tpPct: num(body.tpPct, 0.1, 90, 3),
      leverage: num(body.leverage, 1, 125, 10),
      // P5 — fallback stakePct 10% (không 1%): body thiếu stakePct (caller cũ)
      // trước đây rơi về 1% khiến margin gần bằng 0, chuỗi vốn gần như đứng yên.
      // 10% khớp AUTO_DEFAULTS.riskPct=3 → hiệu dụng 10% và các lựa chọn panel.
      stakePct: stakePctNow,
      prob: num(body.prob, 0, 1, 0.5),
      acc: num(body.acc, 0, 100, 0),
      auc: num(body.auc, 0, 1, 0.5),
      score: num(body.score, -1000, 1000, 0),
      stakeAmt: stakeAmtNow,
      methodId: typeof body.methodId === "string" && body.methodId ? body.methodId.slice(0, 64) : null,
    },
    });
  } catch (e) {
    // H2 — hoàn stake đã trừ khi create fail (settleClose với PnL 0 = hoàn nguyên settleOpen)
    await settleToWallet(stakeAmtNow, 0).catch((re) =>
      console.error(`[autotrade] REFUND FAIL after create error for ${symbol}: ${re instanceof Error ? re.message : re}`),
    );
    throw e;
  }
  const trade = serialize(row);
  // MARK IMMEDIATE: POST open creates OPEN ngay tại mark.
  // Previously this route created the row and returned 201 without any Telegram call,
  // so force-open positions were silent even though the Telegram test send works.
  // Telegram failure must not fail the open: log it and still return 201.
  try {
    const tg = await tgSendMessage(msgOpen(trade, equityNow, undefined, await getWallet()), "HTML", { dedupeKey: `open:${row.id}` });
    if (!tg.ok) console.error(`[autotrade] Telegram OPEN failed for ${row.symbol}: ${tg.detail ?? "unknown"}`);
  } catch (e) {
    console.error(`[autotrade] Telegram OPEN error for ${row.symbol}: ${e instanceof Error ? e.message : "unknown"}`);
  }
  return NextResponse.json({ trade }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  if (body.action === "reset") {
    try {
      // 0.2.93 → H5 fix — wipe/factory xoá ĐỦ 4 book (B AutoTrade, A VulcanBook,
      // C WyckoffBook, D LiquidBook): trước đây chỉ xoá A+B, lệnh C/D đang mở
      // giữ nguyên stakeAmt → Locked lệch, ví phóng to ảo sau reset.
      await db.$transaction([db.autoTrade.deleteMany({}), db.vulcanBook.deleteMany({}), db.wyckoffBook.deleteMany({}), db.liquidBook.deleteMany({})]);
    } catch (e) {
      if (isCorruptDbError(e)) return corruptDbResponse();
      throw e;
    }
    return NextResponse.json({ ok: true });
  }

  // ─── CAPITAL RESET DRY-RUN (0.2.86) — lệnh người dùng yêu cầu riêng ───
  // Xoá sạch book + đặt lại vốn về con số mong muốn (mặc định giữ vốn ví/lần
  // trước hoặc 1000). Vốn sống trong bảng DryRunState nên sau reset UI hiện
  // ngay, pm2 restart không mất, và lệnh kế mở với capitalBefore đúng.
  if (body.action === "reset_capital") {
    const wallet = await readWallet();
    const cap =
      body.capital == null
        ? wallet.capital ?? 1000
        : num(body.capital, 1, 10_000_000, wallet.capital ?? 1000);
    const resetAt = new Date();
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 60) : "api";
    try {
      // 0.2.93 — wipe/factory xoá CẢ hai book (B: AutoTrade, A: VulcanBook) —
      // nút "Wipe & reset" nghĩa là về lại trắng từ đầu cho toàn bộ arena
      await db.$transaction([
        db.autoTrade.deleteMany(),
        db.vulcanBook.deleteMany(),
        db.wyckoffBook.deleteMany(),
        db.liquidBook.deleteMany(),
        db.dryRunState.upsert({ where: { id: "wallet" }, create: { id: "wallet", capital: cap, resetAt, note }, update: { capital: cap, resetAt, note } }),
      ]);
      await resetSettledWallet(cap);
    } catch (e) {
      if (isCorruptDbError(e)) return corruptDbResponse();
      throw e;
    }
    console.log(`[autotrade] reset_capital — ledger cleared, capital reset to ${cap} USDT (${note})`);
    const oldCap = wallet.capital ?? 1000;
    try {
      await tgSendMessage(`🔄 <b>CAPITAL RESET</b>\n💰 ${oldCap.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} → <b>${cap.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b> USDT · Arena B restarts from 0\n📝 ${note}`, "HTML");
    } catch { /* telegram loi — reset von van giu nguyen, khong block response */ }
    return NextResponse.json({ ok: true, capital: cap, resetAt: resetAt.toISOString() });
  }

  // ─── RÀ SỔ DRY-RUN (0.2.87) — tính lại ROI mọi lệnh đã đóng theo công thức
  // hiện hành + thống kê LONG/SHORT tách biệt. repair=false (mặc định): chỉ
  // BÁO (dry audit). repair=true: ghi ROI đúng + CHẠY LẠI CHUỖI VỐN toàn book —
  // sửa một dòng mà không tái lập chuỗi vốn là equity vẫn sai.
  if (body.action === "audit") {
    const rows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    const report = auditBook(rows);
    if (body.repair === true) {
      // 0.3.55 — repair re-anchor theo vốn-lúc-mở, mốc neo = base ví thật
      const wallet = await readWallet();
      const plan = repairBook(rows as any, wallet.capital != null && wallet.capital > 0 ? wallet.capital : undefined);
      for (const u of plan.updates) {
        await db.autoTrade.update({
          where: { id: u.id },
          data: {
            ...(u.pnlPct !== undefined ? { pnlPct: u.pnlPct } : {}),
            ...(u.capitalBefore !== undefined ? { capitalBefore: u.capitalBefore } : {}),
            ...(u.capitalAfter !== undefined ? { capitalAfter: u.capitalAfter } : {}),
            ...(u.stakePct !== undefined ? { stakePct: u.stakePct } : {}),
          },
        });
      }
      if (plan.finalCapital != null && plan.finalCapital > 0) {
        await resetSettledWallet(plan.finalCapital);
        console.log('[autotrade] audit+repair — synced wallet to finalCapital', plan.finalCapital);
      }
      const after = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
      const reportAfter = auditBook(after);
      console.log(
        `[autotrade] audit+repair — fixed ${plan.pnlFixed} ROI values, restored ${plan.capitalRefixed} capital baselines; ${reportAfter.issues.length} discrepancies remain (rows missing entry/exit can be skipped)`,
      );
      return NextResponse.json({
        ok: true,
        repaired: true,
        pnlFixed: plan.pnlFixed,
        capitalRefixed: plan.capitalRefixed,
        finalCapital: plan.finalCapital,
        opensSkipped: plan.opensSkipped,
        report: reportAfter,
        reportBefore: report,
      });
    }
    return NextResponse.json({ ok: true, repaired: false, report });
  }

  
  // Entry close audit 0.4.2. Read only. Compares entryPrice against closed candle close at entryTime.
  // Returns close vs ticker label and flags diff over 0.5 pct. No history rewrite.
  if (body.action === "audit-entry-close") {
    const rows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    const report = await auditEntryClose(rows as any);
    return NextResponse.json({ ok: true, report });
  }

if (body.action !== "close") {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const row = await db.autoTrade.findUnique({ where: { id } });
  if (!row || row.status !== "open") {
    return NextResponse.json({ error: "open position not found" }, { status: 404 });
  }

  const exitPrice = num(body.exitPrice, 0, Infinity, 0);
  if (exitPrice <= 0) return NextResponse.json({ error: "exitPrice required" }, { status: 400 });
  const exitKind =
    body.exitKind === "tp" ? "tp" as const : body.exitKind === "sl" ? "sl" as const : body.exitKind === "flip" ? "flip" as const : body.exitKind === "trail" ? "trail" as const : "manual" as const;

  // H2/M2 — một settlement, MỘT cửa vào: PATCH close gọi thẳng closeTradeDirect
  // của engine (claim-first + clamp thanh lý C1 + settle). Trước đây khối này
  // nhân bản logic đóng của engine (kể cả bug C1) và settle/update theo thứ tự
  // riêng — hai đường có thể đóng trùng một lệnh.
  const closed = await closeTradeDirect(id, exitPrice, exitKind);
  if (!closed) return NextResponse.json({ error: "already closed" }, { status: 409 });
  void autopsyClosedTrade({ ...closed, status: "closed" } as any);
  return NextResponse.json({ trade: closed });
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  // M8 — xoá lệnh ĐANG MỞ phải hoàn stake trước: tiền đã bị trừ lúc mở,
  // xoá không hoàn thì stake mất vĩnh viễn khỏi ví single-ledger.
  try {
    const row = await db.autoTrade.findUnique({ where: { id } }).catch(() => null);
    if (row && row.status === "open") {
      const stakeAmt = Number((row as any).stakeAmt ?? 0);
      if (stakeAmt > 0) {
        await settleToWallet(stakeAmt, 0).catch((e) =>
          console.error(`[autotrade] DELETE refund failed for ${id} (stake ${stakeAmt}): ${e instanceof Error ? e.message : e}`),
        );
      }
    }
    await db.autoTrade.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
