// ─── /api/stats — thong ke toan app cho trang /stats + LLM phan tich nguyen nhan goc ───
// GET → StatsSnapshot: each section (sessions / combo / universe / auto / dock /
// open / hist / sg) kem metrics that + CO SO LOGIC + kiem cheo NHAT QUAN chay
// that + CHUAN XAC (Wilson 95% can below). Read-only, not write DB.
// Hai section client-side (journal / analysis) trang /stats tu compute tu
// /api/klines bang correct ham papersFrom/analyze of app — not dua enter here because
// chung need klines + settings phia trinh duyet.

import { NextResponse } from "next/server";
import { buildStatsSnapshot } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const snap = await buildStatsSnapshot();
    return NextResponse.json(snap, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "stats failed" },
      { status: 500 },
    );
  }
}
