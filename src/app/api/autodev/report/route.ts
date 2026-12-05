// ─── /api/autodev/report — feed a bug into the AUTO-DEV pipeline ─────────────
// POST { text } → enqueues the bug (deduped by signature, bypasses the
// count>=2 auto-capture gate) and kicks one autodev tick immediately. All
// cycle guards still apply: kill switch AUTO_DEV=0, running lock, daily cap.
// GET → 405 (pipeline state lives at /api/autodev/status).

import { NextRequest, NextResponse } from "next/server";
import { kickAutodevNow, reportManualBug } from "@/lib/autodev";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { text?: unknown } = {};
  try { body = (await req.json()) as { text?: unknown }; } catch { /* empty/invalid body */ }
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return NextResponse.json({ ok: false, error: "missing text" }, { status: 400 });
  const r = reportManualBug(text);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.reason ?? "report rejected" }, { status: 400 });
  const kicked = kickAutodevNow();
  console.log(`[autodev] manual report queued: ${r.title} (deduped=${r.deduped}, kicked=${kicked})`);
  return NextResponse.json({ ok: true, sig: r.sig, title: r.title, deduped: r.deduped, kicked });
}

export async function GET() {
  return NextResponse.json({ ok: false, error: "use POST { text } to report a bug; state at /api/autodev/status" }, { status: 405 });
}
