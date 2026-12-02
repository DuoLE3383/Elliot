import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { settle } from "@/lib/staking";
import { liquidationClampPnl } from "@/lib/liquidation";
// PATCH /api/wyckoff - dong dung book WYCKOFF - cung cong thuc force-close-liquid + closeTradeDirect
// body: { action: "close", id, exitPrice, exitKind } - id co the co prefix "C-" tu books-open
export async function PATCH(req: NextRequest) {
  try {
    const body: any = await req.json().catch(() => ({}));
    if (body.action !== "close") return NextResponse.json({ error: "unknown action" }, { status: 400 });
    const rawId = String(body.id ?? "");
    const id = rawId.startsWith("C-") ? rawId.slice(2) : rawId;
    const exitPrice = Number(body.exitPrice);
    const exitKind = String(body.exitKind ?? "manual");
    if (!id || !(exitPrice > 0)) return NextResponse.json({ error: "bad id/exitPrice" }, { status: 400 });
    const row: any = await (db as any).wyckoffBook.findUnique({ where: { id } });
    if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
    if (row.status !== "open") return NextResponse.json({ error: "already closed" }, { status: 409 });
    const entry = Number(row.entryPrice ?? 0);
    if (!(entry > 0)) return NextResponse.json({ error: "bad entry" }, { status: 400 });
    const lev = Number(row.leverage ?? 1);
    const side = String(row.side ?? "LONG").toUpperCase();
    const movePrice = ((exitPrice - entry) / entry) * 100;
    const moveProfit = side === "SHORT" ? -movePrice : movePrice;
    const rawPnl = moveProfit * lev - 0.1 * lev;
    const liq = liquidationClampPnl(side === "SHORT" ? "SHORT" : "LONG", moveProfit, lev);
    const pnlPct = liq !== null ? liq : Math.max(-100, Math.round(rawPnl * 100) / 100);
    const stakeAmt = Number(row.stakeAmt ?? 0);
    const claim = await (db as any).wyckoffBook.updateMany({ where: { id, status: "open" }, data: { status: "closed", exitPrice, exitTime: new Date(), exitKind, exitReason: "Manual close from UI", movePct: movePrice, pnlPct, stakeAmt } });
    if (claim.count === 0) return NextResponse.json({ error: "already closed" }, { status: 409 });
    const capAfter = await settle(stakeAmt, pnlPct);
    return NextResponse.json({ trade: { ...row, status: "closed", exitPrice, exitTime: new Date().toISOString(), exitKind, pnlPct, movePct: movePrice }, capAfter });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message ?? e) }, { status: 500 });
  }
}
