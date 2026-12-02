# Project Roadmap — Elliot

## Current Phase

- [x] Phase R1 — Regime Guard điều kiện 3-nến + Regime Scoreboard (0.5.85c)
  - [x] `autopsy.regimeBlocksSide(bias, regime, prevAgainst?)` + `altPrevDir(kl, bars=3)`
        — rule pure đối xứng 2 phía, block cần 2 bằng chứng (BTC regime + 3 nến
        đóng cuối của alt cùng chiều ngược) — measure 1d 02/12 n=73: prev=with
        WR 91% +1.73% → GIỮ; prev=against WR 43% −5.20% → BLOCK
  - [x] Engine 2.4a2b (SHORT, mặc định ON) + 2.4a2 (LONG: blanket 0.3.4 mặc định,
        knob `BTC_TREND_LONG_CONDITIONAL=1` bật điều kiện — mẫu LONG trend_down
        mới n=1, chờ scoreboard) — knobs: BTC_TREND_SHORT_BLOCK / BTC_TREND_LONG_BLOCK
  - [x] `src/lib/regime-stats.ts` — aggregation (regime × side) → n/WR/avgROI/payoff
  - [ ] Stats section `regime` wire vào stats.ts (data: autopsy JSON, take 500) —
        **còn thiếu, làm tiếp**
  - [x] `tests/regime-guard.test.mts` (18 check) + hook vào `npm test`
- [ ] Phase R1b — mở rộng gate theo dữ liệu scoreboard (khi regime scoreboard có ≥ 100 lệnh)
  - [ ] chop · SHORT · prev=against (14 lệnh −49.5pp/1d trên measure) — cần n lớn hơn
  - [ ] impulse ngược ≥ 1.5×ATR (IMP_AGAINST: ETH 2.29x → −23.9%) — cần định nghĩa trong engine
- [~] Phase R2 — Vòng bảo vệ hệ thống
  - [ ] Drawdown circuit breaker: pause Auto khi Net ROI session < −X% hoặc open-heat > Y%
  - [ ] Suggestion resolver watchdog: alert anomaly "qua horizon mà chưa resolve"
- [ ] Phase R3 — Vòng lặp thoát lệnh (exit loop)
  - [ ] Exit A/B live scoreboard (variant: trail a·c / giveback / p1Share)
  - [ ] DQF floor history ra UI sparkline + alert khi floor hạ
- [ ] Phase R4 — Ops & polish
  - [ ] LLM Pool Health panel (per-member calls/cooldown/RPD burn)
  - [ ] Telegram weekly digest
  - [ ] Gộp `audit.py` / `patch_*.py` về `scripts/` chuẩn hoá

## Upcoming (theo thứ tự ưu tiên)

1. R2 circuit breaker — trước khi tăng lại tần suất trade.
2. R3 exit scoreboard — chỉ trail 3·14 đang được verify bằng dữ liệu sống.

## Completed (milestones chính)

- 0.2.96 — Wyckoff/Liquid inverse gates
- 0.2.97 — Live mirror + single ledger
- 0.3.2 — DQF dynamic floors
- 0.3.4 — BTC TREND BLOCK (LONG khi `trend_down`) + noise filter 0.8×ATR
- 0.3.54 — audit-fix series (funnel, telegram, capital)
- 0.5.83 — LLM provider pool fallback (429-aware cooldown)
- 0.5.84 — UT trail 3·14 mặc định + runnerTrailGiveback UI
- 0.5.85c — Regime Guard điều kiện 3-nến (BTC trend_up + 3 nến đóng của alt đi lên mới block SHORT; LONG đối xứng qua knob) + Regime Scoreboard
