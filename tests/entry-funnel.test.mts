import { entryPriceDecision, slParamForEntry } from "../src/lib/entry-funnel";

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
  "enters immediately when scan price is unavailable",
  entryPriceDecision(101),
  { kind: "enter", entryPrice: 101 },
);
check(
  "enters at market when drift is within the allowed range",
  entryPriceDecision(100.9, 100),
  { kind: "enter", entryPrice: 100.9 },
);
check(
  "waits for the scan price when market drift exceeds one percent",
  entryPriceDecision(102, 100),
  { kind: "wait", targetPrice: 100, driftPct: 2 },
);
check(
  "treats the exact drift limit as eligible for immediate entry",
  entryPriceDecision(101, 100),
  { kind: "enter", entryPrice: 101 },
);
check(
  "ignores an invalid scan price",
  entryPriceDecision(101, Number.NaN),
  { kind: "enter", entryPrice: 101 },
);
check(
  "manual SL gate uses the configured limit instead of the scan suggestion",
  slParamForEntry("manual", 0.5, 0.2),
  0.5,
);
check(
  "dynamic SL gate uses the candidate level",
  slParamForEntry("dyn", 1, 0.8),
  0.8,
);
check(
  "dynamic SL gate falls back to the configured value when candidate is invalid",
  slParamForEntry("dyn", 1, 0),
  1,
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
