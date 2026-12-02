import { regimeBlocksSide, computeRegime } from "../src/lib/autopsy";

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

console.log("regimeBlocksSide — LONG (0.3.4, giữ nguyên):");
check("LONG + trend_down → BLOCK", regimeBlocksSide("LONG", "trend_down"), true);
check("LONG + trend_down + prevBarUp bất kỳ → vẫn BLOCK", regimeBlocksSide("LONG", "trend_down", true), true);
check("LONG + trend_up → PASS", regimeBlocksSide("LONG", "trend_up"), false);
check("LONG + chop → PASS", regimeBlocksSide("LONG", "chop"), false);
check("LONG + range → PASS", regimeBlocksSide("LONG", "range"), false);
check("LONG + unknown → PASS", regimeBlocksSide("LONG", "unknown"), false);

console.log("regimeBlocksSide — SHORT điều kiện (0.5.85b, measure 1d n=73):");
check("SHORT + trend_up + alt nến đóng cuối ĐI LÊN → BLOCK (đuổi ngược động lượng)", regimeBlocksSide("SHORT", "trend_up", true), true);
check("SHORT + trend_up + alt nến đóng cuối đi XUỐNG (prev=with, WR 91%) → PASS", regimeBlocksSide("SHORT", "trend_up", false), false);
check("SHORT + trend_up + không biết nến alt (fail-open) → PASS", regimeBlocksSide("SHORT", "trend_up", null), false);
check("SHORT + trend_up + không truyền prevBarUp → PASS (cần 2 bằng chứng)", regimeBlocksSide("SHORT", "trend_up"), false);
check("SHORT + trend_down → PASS (thuận hướng)", regimeBlocksSide("SHORT", "trend_down"), false);
check("SHORT + chop → PASS", regimeBlocksSide("SHORT", "chop"), false);
check("SHORT + range → PASS", regimeBlocksSide("SHORT", "range"), false);
check("SHORT + unknown → PASS", regimeBlocksSide("SHORT", "unknown"), false);

console.log("computeRegime — phân loại cơ bản:");
const kl = (o: number, c: number) => ({ t: 0, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
const up = Array.from({ length: 30 }, (_, i) => kl(100 + i, 100 + i + 1));   // leo đều
const dn = Array.from({ length: 30 }, (_, i) => kl(200 - i, 200 - i - 1));   // rơi đều
const flat = Array.from({ length: 30 }, () => kl(100, 100.02));              // nằm im
check("30 nến leo dốc → trend_up", computeRegime(up), "trend_up");
check("30 nến rơi dốc → trend_down", computeRegime(dn), "trend_down");
check("nến quá ít → unknown", computeRegime(up.slice(0, 5)), "unknown");

console.log(`\nregime-guard: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
