# patch_autopsy_trail.py — chỉ đổi nhãn/lesson cho lệnh thoát bằng trail
import pathlib, sys
p = pathlib.Path.home()/"Elliot/src/lib/autopsy.ts"
s = p.read_text(encoding="utf-8")
anchor = '  if (outcome === "win" && (finalTag === "noise_stop"'
assert s.count(anchor) == 1, f"anchor khớp {s.count(anchor)} lần"
new = '''  // TRAIL-EXIT: lệnh thoát bằng trailing stop không phải SL — không gắn normal_sl/wrong_dir
  if (input.exitKind === "trail") {
    finalTag = outcome === "win" ? "trail_win" : "trail_exit";
    lesson = `${finalTag}: closed by trailing stop, ROI ${(input.pnlPct ?? 0).toFixed(2)}% — trail exit, not a stop-loss hit`;
  }
'''
s = s.replace(anchor, new + anchor, 1)
p.write_text(s, encoding="utf-8")
print("đã patch autopsy.ts")
