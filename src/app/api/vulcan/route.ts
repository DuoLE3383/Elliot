import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { settle } from "@/lib/staking";
import { liquidationClampPnl } from "@/lib/liquidation";
import { readWallet } from "@/lib/autostate";

export const dynamic = "force-dynamic";

// GET /api/vulcan - audit rieng Book A (VulcanBook), khong dung vao B/C/D
export async function GET() {
  try {
    const rows: any[] = await (db as any).vulcanBook.findMany({ orderBy: { createdAt: "asc" } });
    const open = rows.filter((r) => r.status === "open");
    const closed = rows.filter((r) => r.status === "closed");
    const totalPnlUsd = closed.reduce((s, r) => s + (Number(r.pnlPct ?? 0) * Number(r.stakeAmt ?? 0)) / 100, 0);
    const wallet = await readWallet().catch(() => null);
    return NextResponse.json({ ok: true, book: "A-vulcan", total: rows.length, open: open.length, closed: closed.length, totalPnlUsd, wallet, capitalBase: 1000 });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message ?? e) }, { status: 500 });
  }
}

// PATCH /api/vulcan - dong dung book VULCAN + wipe rieng Book A
export async function PATCH(req: NextRequest) {
  try {
    const body: any = await req.json().catch(() => ({}));
    if (body.action === "wipe") {
      if (body.confirm !== "WIPE-A") return NextResponse.json({ error: "confirm WIPE-A required" }, { status: 400 });
      const rows: any[] = await (db as any).vulcanBook.findMany({});
      const openRows = rows.filter((r) => r.status === "open");
      let refunded = 0;
      for (const r of openRows) {
        const stakeAmt = Number(r.stakeAmt ?? 0);
        if (stakeAmt > 0) {
          try { await settle(stakeAmt, 0); refunded += stakeAmt; } catch {}
        }
      }
      const res = await (db as any).vulcanBook.deleteMany({});
      const walletAfter = await readWallet().catch(() => null);
      return NextResponse.json({ ok: true, deleted: res.count, openRefunded: openRows.length, refundedStake: refunded, walletAfter, capitalBase: 1000 });
    }
    if (body.action !== "close") return NextResponse.json({ error: "unknown action" }, { status: 400 });
    const rawId = String(body.id ?? "");
    const id = rawId.startsWith("A-") ? rawId.slice(2) : rawId;
    const exitPrice = Number(body.exitPrice);
    const exitKind = String(body.exitKind ?? "manual");
    if (!id || !(exitPrice > 0)) return NextResponse.json({ error: "bad id/exitPrice" }, { status: 400 });
    const row: any = await (db as any).vulcanBook.findUnique({ where: { id } });
    if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
    if (row.status !== "open") return NextResponse.json({ error: "already closed" }, { status: 409 });
    const entry = Number(row.entryPrice ?? 0);
    if (!(entry > 0)) return NextResponse.json({ error: "bad entry" }, { status: 400 });
    const lev = Number(row.leverage ?? 5);
    const side = String(row.side ?? "LONG").toUpperCase();
    const movePrice = ((exitPrice - entry) / entry) * 100;
    const moveProfit = side === "SHORT" ? -movePrice : movePrice;
    const rawPnl = moveProfit * lev - 0.1 * lev;
    const liq = liquidationClampPnl(side === "SHORT" ? "SHORT" : "LONG", moveProfit, lev);
    const pnlPct = liq !== null ? liq : Math.max(-100, Math.round(rawPnl * 100) / 100);
    const stakeAmt = Number(row.stakeAmt ?? 0);
    const claim = await (db as any).vulcanBook.updateMany({ where: { id, status: "open" }, data: { status: "closed", exitPrice, exitTime: new Date(), exitKind, exitReason: "Manual close from UI", movePct: movePrice, pnlPct, stakeAmt } });
    if (claim.count === 0) return NextResponse.json({ error: "already closed" }, { status: 409 });
    const capAfter = await settle(stakeAmt, pnlPct);
    return NextResponse.json({ trade: { ...row, status: "closed", exitPrice, exitTime: new Date().toISOString(), exitKind, pnlPct, movePct: movePrice }, capAfter });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message ?? e) }, { status: 500 });
  }
}
