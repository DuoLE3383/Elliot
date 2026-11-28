// C1 regression tests — liquidation clamp per side × profit/loss.
// The old inline code flipped the sign for SHORT so a winning SHORT
// (movePct >= +100/lev %) was booked as -100%. These 6 cases lock the fix.
import { liquidationClampPnl } from "../src/lib/liquidation";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
  if (ok) passed++;
  else {
    failed++;
    console.error(`    expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

check(
  "LONG profit +5% @ x20 — no clamp",
  liquidationClampPnl("LONG", 5, 20),
  null,
);
check(
  "LONG loss -6% @ x20 — liquidated (-100)",
  liquidationClampPnl("LONG", -6, 20),
  -100,
);
check(
  "SHORT profit +5% @ x20 — no clamp (C1 bug booked this as -100)",
  liquidationClampPnl("SHORT", 5, 20),
  null,
);
check(
  "SHORT loss -6% @ x20 — liquidated (-100)",
  liquidationClampPnl("SHORT", -6, 20),
  -100,
);
check(
  "exact boundary movePct = -100/lev @ x20 — liquidated",
  liquidationClampPnl("LONG", -5, 20),
  -100,
);
check(
  "x1 leverage — never clamped",
  liquidationClampPnl("SHORT", -150, 1),
  null,
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
