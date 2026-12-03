import { getMarkPrice } from "../src/lib/mark-price";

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

const originalFetch = globalThis.fetch;
const originalNow = Date.now;
let now = 1_000_000;
let freshPriceUnavailable = false;
const signals: AbortSignal[] = [];

Date.now = () => now;
globalThis.fetch = async (input, init) => {
  if (init?.signal) signals.push(init.signal as AbortSignal);
  if (String(input).includes("premiumIndex")) {
    return new Response(JSON.stringify({ markPrice: freshPriceUnavailable ? "0" : "123.45" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(
    JSON.stringify({
      retCode: 0,
      result: { list: [{ symbol: "TESTUSDT", lastPrice: "0", markPrice: "0" }] },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

try {
  check("returns a fresh mark price", await getMarkPrice("TESTUSDT"), 123.45);
  freshPriceUnavailable = true;
  now += 3_001;
  check("does not return an expired mark when providers have no fresh price", await getMarkPrice("TESTUSDT"), 0);
  check("uses an abortable request for the direct mark-price lookup", signals.length > 0, true);
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
