import { NextRequest, NextResponse } from "next/server";
import { getSqueezeReport } from "@/lib/squeeze";

export const dynamic = "force-dynamic";

/**
 * GET /api/squeeze?symbol=BTCUSDT
 * Radar suc ep don bay (OI + long/short + taker + funding) — lop du lieu that
 * Coinglass tong hop, fetch thang tu Binance Futures (public, not need key).
 * Dung to du bao som dump / short-squeeze before when gia chay.
 */
export async function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(raw)) {
    return NextResponse.json({ error: "invalid symbol" }, { status: 400 });
  }
  try {
    const report = await getSqueezeReport(raw);
    return NextResponse.json(report, { headers: { "Cache-Control": "public, max-age=30" } });
  } catch (e) {
    return NextResponse.json(
      { error: "squeeze_unavailable", detail: e instanceof Error ? e.message : "fetch failed" },
      { status: 502 },
    );
  }
}
