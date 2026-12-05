// ─── /api/autodev/status — AUTO-DEV pipeline state for the desk box ──────────
// GET → { enabled, running, armed, nextRunAt, intervalMin, runsToday,
//         maxRunsPerDay, version, repoRoot, llm:{url,model}, openCount,
//         bugs[≤15], lastRelease, pendingRelease }
// Read-only; safe to poll every 30s from the desk UI.

import { NextResponse } from "next/server";
import { autodevStatus } from "@/lib/autodev";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(autodevStatus());
}
