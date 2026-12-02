import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
  const u = new URL(req.url);
  const symbol = (u.searchParams.get("symbol") ?? "").toUpperCase();
  const interval = u.searchParams.get("interval") ?? "";
  const side = (u.searchParams.get("side") ?? "").toUpperCase();
  // Dung raw SQL to not phu thuoc Prisma model has methodId hay not yet.
  // H8 — win/netUsd theo single ledger: stakeAmt × pnlPct/100 (chuoi
  // capitalBefore/After already dead — netUsd tung luon = 0).
  const rows = (await (db as any).$queryRawUnsafe(
    `SELECT "symbol","interval","side","stakeAmt","pnlPct" FROM "AutoTrade" WHERE "methodId"='force' AND "status"='closed'`
  )) as any[];
  const f = rows.filter((r) => (!symbol || r.symbol === symbol) && (!interval || r.interval === interval) && (!side || r.side === side));
  const n = f.length;
  const wins = f.filter((r) => (r.pnlPct ?? 0) > 0).length;
  const netUsd = Math.round(f.reduce((s, r) => s + ((r.stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100, 0) * 100) / 100;
  const netPct = f.reduce((s, r) => s + (r.pnlPct ?? 0), 0);
  return NextResponse.json({ n, wins, wr: n ? (wins / n) * 100 : 0, netUsd, netPct });
}
