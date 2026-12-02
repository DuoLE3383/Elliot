// ─── /api/dqf — San chat luong dong (0.3.2) ──────────────────────────────────
// GET  → file dqf-state.json (state + hist + cong tac) — KHONG dung DB
//        (bai hoc vu integrity_check: poll not is quet DB).
// POST { on: boolean } → bat/tat DQF (giu nguyen state + hist to xem lai);
//        engine read lai o chu ky ke tiep (tick also refresh file).
import { NextResponse } from "next/server";
import { readDqfFile, setDqfOn } from "@/lib/dqf";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(readDqfFile(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { on?: unknown };
    if (typeof body.on !== "boolean") {
      return NextResponse.json({ ok: false, error: "Request body must include a boolean 'on' field." }, { status: 400 });
    }
    const f = setDqfOn(body.on);
    return NextResponse.json({ ok: true, on: f.on });
  } catch {
    return NextResponse.json({ ok: false, error: "Request body must be valid JSON." }, { status: 400 });
  }
}
