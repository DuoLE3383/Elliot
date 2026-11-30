// Test scanPairsFor — "toi muốn scan 100 pair"
// Run: npx tsx scripts/test-scan-pairs.mts
import { UNIVERSE } from "../src/lib/universe";
import { SCAN_PAIRS_TARGET } from "../src/lib/params";

// replicate the padding algorithm (engine.ts scanPairsFor is not importable
// standalone — engine pulls DB); assert UNIVERSE supports the target first
function scanPairsFor(base: string[], target: number): string[] {
  if (!Number.isFinite(target) || target <= base.length) return base;
  const out = [...base];
  const have = new Set(out);
  for (const sym of UNIVERSE) {
    if (out.length >= target) break;
    if (!have.has(sym)) {
      out.push(sym);
      have.add(sym);
    }
  }
  return out;
}

let fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) fail++;
};

// 1) UNIVERSE đủ rộng + không trùng
const uniq = new Set(UNIVERSE);
check("UNIVERSE no duplicates", uniq.size === UNIVERSE.length, `${uniq.size}/${UNIVERSE.length}`);
check("UNIVERSE >= SCAN_PAIRS_TARGET", UNIVERSE.length >= SCAN_PAIRS_TARGET, `${UNIVERSE.length} vs target ${SCAN_PAIRS_TARGET}`);
check("UNIVERSE all USDT perp symbols", UNIVERSE.every((s) => /^[A-Z0-9]+USDT$/.test(s)));

// 2) watchlist 57 pair (đều nằm trong UNIVERSE) → đệm đúng 100
const wl57 = UNIVERSE.slice(0, 57);
const p1 = scanPairsFor(wl57, SCAN_PAIRS_TARGET);
check("watchlist 57 ⊂ UNIVERSE → padded 100", p1.length === 100, `${p1.length}`);
check("watchlist giữ nguyên vị trí đầu", p1.slice(0, 57).join(",") === wl57.join(","));
check("đệm không trùng", new Set(p1).size === p1.length);

// 3) watchlist có pair NGOÀI UNIVERSE → vẫn đủ 100 (đệm phần còn lại)
const wlMixed = [...UNIVERSE.slice(0, 40), "CUSTOM1USDT", "CUSTOM2USDT"];
const p2 = scanPairsFor(wlMixed, SCAN_PAIRS_TARGET);
check("watchlist mixed 42 → padded 100", p2.length === 100, `${p2.length}`);
check("custom pairs đứng đầu được giữ", p2.slice(0, 42).join(",") === wlMixed.join(","));

// 4) watchlist đã ≥ 100 → KHÔNG cắt, trả nguyên
const wl120 = [...UNIVERSE, ...UNIVERSE.slice(0, 18)];
const p3 = scanPairsFor(wl120, SCAN_PAIRS_TARGET);
check("watchlist 125 → giữ nguyên 125", p3.length === 125, `${p3.length}`);

// 5) target = 0 / NaN → tắt đệm
check("target 0 → tắt đệm", scanPairsFor(wl57, 0).length === 57);
check("target NaN → tắt đệm", scanPairsFor(wl57, Number.NaN).length === 57);

// 6) UNIVERSE 107 symbol — 29 pair mới 12/2026 đều có mặt
const added = ["1000SHIBUSDT", "TRUMPUSDT", "FARTCOINUSDT", "PUMPUSDT", "PENGUUSDT", "SPXUSDT", "PNUTUSDT", "MOODENGUSDT", "GOATUSDT", "ACTUSDT", "NEIROUSDT", "AIXBTUSDT", "CAKEUSDT", "PYTHUSDT", "JTOUSDT", "ETHFIUSDT", "WUSDT", "ZROUSDT", "ENSUSDT", "DASHUSDT", "1000LUNCUSDT", "BERAUSDT", "IPUSDT", "TAIKOUSDT", "XPLUSDT", "USUALUSDT", "SYRUPUSDT", "SPKUSDT", "AVNTUSDT"];
check("29 pair mới đủ mặt trong UNIVERSE", added.every((s) => UNIVERSE.includes(s)), `${added.filter((s) => !UNIVERSE.includes(s)).length} missing`);

if (fail > 0) {
  console.log(`\n${fail} test(s) FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
