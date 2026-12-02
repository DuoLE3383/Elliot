import { regimeBlocksSide, computeRegime, altPrevDir } from "../src/lib/autopsy";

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

console.log("regimeBlocksSide — SHORT điều kiện (0.5.85c, measure 1d n=73):");
check("SHORT + trend_up + 3 nến đóng cuối alt ĐI LÊN (đuổi ngược động lượng) → BLOCK", regimeBlocksSide("SHORT", "trend_up", true), true);
check("SHORT + trend_up + 3 nến đóng cuối đi XUỐNG (prev=with, WR 91%) → PASS", regimeBlocksSide("SHORT", "trend_up", false), false);
check("SHORT + trend_up + không biết nến alt (fail-open) → PASS", regimeBlocksSide("SHORT", "trend_up", null), false);
check("SHORT + trend_up + không truyền prevAgainst → PASS (cần 2 bằng chứng)", regimeBlocksSide("SHORT", "trend_up"), false);
check("SHORT + trend_down → PASS (thuận hướng)", regimeBlocksSide("SHORT", "trend_down"), false);
check("SHORT + chop / range / unknown → PASS", [regimeBlocksSide("SHORT", "chop"), regimeBlocksSide("SHORT", "range"), regimeBlocksSide("SHORT", "unknown")], [false, false, false]);

console.log("regimeBlocksSide — LONG đối xứng (0.5.85c, pure rule; blanket 0.3.4 là engine wiring khi knob tắt):");
check("LONG + trend_down + 3 nến đóng cuối alt đi XUỐNG (đuổi ngược động lượng) → BLOCK", regimeBlocksSide("LONG", "trend_down", true), true);
check("LONG + trend_down + 3 nến đóng cuối đi LÊN (prev=with) → PASS", regimeBlocksSide("LONG", "trend_down", false), false);
check("LONG + trend_down + không biết (fail-open, pure) → PASS", regimeBlocksSide("LONG", "trend_down", null), false);
check("LONG + trend_up / chop / range / unknown → PASS", [regimeBlocksSide("LONG", "trend_up"), regimeBlocksSide("LONG", "chop"), regimeBlocksSide("LONG", "range"), regimeBlocksSide("LONG", "unknown")], [false, false, false, false]);

console.log("computeRegime — phân loại cơ bản:");
const kl = (o: number, c: number) => ({ t: 0, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
const up = Array.from({ length: 30 }, (_, i) => kl(100 + i, 100 + i + 1));   // leo đều
const dn = Array.from({ length: 30 }, (_, i) => kl(200 - i, 200 - i - 1));   // rơi đều
check("30 nến leo dốc → trend_up", computeRegime(up), "trend_up");
check("30 nến rơi dốc → trend_down", computeRegime(dn), "trend_down");
check("nến quá ít → unknown", computeRegime(up.slice(0, 5)), "unknown");

console.log("altPrevDir — 3 nến ĐÃ ĐÓNG (bỏ nến đang chạy):");
// len=5: index 0..4, nến đang chạy = 4, 3 nến đóng = 1,2,3
check("3 nến đóng dương → up (nến đang chạy bỏ qua)", altPrevDir([kl(100, 100), kl(100, 101), kl(101, 102), kl(102, 103), kl(103, 90)], 3), "up");
check("3 nến đóng âm → down", altPrevDir([kl(100, 100), kl(100, 99), kl(99, 98), kl(98, 97), kl(97, 120)], 3), "down");
check("thân cộng dồn bằng 0 → null", altPrevDir([kl(100, 100), kl(100, 101), kl(101, 100), kl(100, 100), kl(100, 100)], 3), null);
check("không đủ nến (len < bars+2) → null", altPrevDir([kl(100, 101), kl(101, 102), kl(102, 103), kl(103, 104)], 3), null);
check("2 nến tăng mạnh + 1 nến giảm nhẹ → up (tổng thân)", altPrevDir([kl(100, 100), kl(100, 102), kl(102, 103), kl(103, 102.5), kl(102.5, 90)], 3), "up");

console.log(`\nregime-guard: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
