// ─── /api/binance-keys — key Binance API cho auto trade (0.2.96) ─────────────
// GET            → trang thai (masked key, nguon store/env, lastTest)
// POST save      → {apiKey, apiSecret} luu server-side (db/binance-keys.json 600)
// POST test      → goi /fapi/v2/account signed — only DOC, not dat trade nao
// POST clear     → xoa key khoi store
// Secret not bao gio tra ve client. Trade dry-run KHONG change — key only nam
// cho cho live mode after this (bat bang flag rieng, not must ban this).

import { NextRequest, NextResponse } from "next/server";
import { binanceStatus, clearBinanceKeys, saveBinanceKeys, testBinanceKeys } from "@/lib/binance-keys";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(binanceStatus());
}

export async function POST(req: NextRequest) {
  let body: { action?: string; apiKey?: string; apiSecret?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  try {
    if (body.action === "save") {
      const r = saveBinanceKeys(String(body.apiKey ?? ""), String(body.apiSecret ?? ""));
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
      return NextResponse.json({ ok: true, status: binanceStatus() });
    }
    if (body.action === "test") {
      const r = await testBinanceKeys();
      return NextResponse.json({ ok: r.ok, note: r.note, result: r, status: binanceStatus() });
    }
    if (body.action === "clear") {
      clearBinanceKeys();
      return NextResponse.json({ ok: true, status: binanceStatus() });
    }
    return NextResponse.json({ error: "Invalid action. Expected save, test, or clear." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "binance-keys failed" }, { status: 500 });
  }
}
