# Project Vision — Elliot

## Overview

Elliot là **Binance Futures auto-trading bot chạy paper-first**: XGBoost train từng
combo (107 pair × 5 TF 5m/15m/30m/1h/4h), entry funnel đa lớp (DQF floors học từ
session → Evolution/autopsy gate → BTC trend → Wyckoff/Liquid structural → LLM
Risk Officer), exit bằng UT ATR trail + TP1 partial + runner giveback. Paper book
(`AutoTrade`) là sự thật duy nhất — live Binance chỉ là **mirror** (`LiveBook`),
tắt mặc định mỗi restart. Ops qua Telegram + panel Next.js trên VPS `/opt/elliott`.

Triết lý cốt lõi: **fail-open mọi gate** (gate không được giết engine), **mọi quyết
định phải đo được bằng số** (DQF/autopsy/consistency check), và **exit quan trọng
hơn entry** (payoff 0.38 với WR 62% = mất tiền đều).

## Key Features (đã có)

- DQF: floors động theo break-even boundary của ENTRY-SCORE band, học từ chính
  trade của bot (`dqf.ts`), có floor history.
- Evolution gate: chặn pair/TF đang wrong-direction âm (autopsy evidence, LV1/LV2).
- BTC TREND BLOCK (0.3.4): LONG alt khi BTC `trend_down` bị chặn.
- Wyckoff C / Liquid D inverse gates cho SHORT/LONG book.
- LLM provider pool (0.5.83): openrouter → groq → z.ai → gemini → cloudflare →
  modelscope, cooldown 429 theo loại quota.
- Live mirror (0.2.97) + single ledger equity + Telegram track record.
- UT trail 3·14 (0.5.84, A/B 3 cửa sổ) + runnerTrailGiveback UI.

## Future Enhancements (auto-evolve 2026-12, xếp theo impact)

1. **Regime Guard điều kiện + Regime Scoreboard** *(0.5.85b, đã triển khai)* — chặn
   SHORT chỉ khi BTC `trend_up` **VÀ nến đóng cuối của alt cũng đi lên** (đuổi
   ngược động lượng) + section stats `regime` đo WR/ROI/payoff theo (regime ×
   side) từ autopsy. Giá trị: đập trúng failure mode thật "thị trường đi lên
   mà bot toàn SHORT rồi SL" mà không giết cell fade tốt nhất (trend_up·SHORT·
   prev=with WR 91% trên measure 1d n=73).
2. **Drawdown Circuit Breaker** — auto-pause Auto + Telegram alert khi Net ROI
   session < −X% hoặc open-heat (tổng ROE các vị thế mở) > Y%. Giá trị: stop-loss
   cho cả hệ thống, bắt buộc có khi đang iterate exit config.
3. **Suggestion Resolver Watchdog** — cảnh báo khi suggestions qua horizon mà
  0 được resolve (anomaly 5000/0 như hiện tại); expose lỗi klines/fetch của tick
   resolve 5 phút. Giá trị: xóa "silent-failure" mode, trust hit-rate model.
4. **Exit A/B Live Scoreboard** — đưa `trail-ab-backtest.py` vào app: các variant
   (trail a·c, giveback, p1Share) chấm điểm trên cùng luồng trade đã đóng, bảng
   xếp hạng tự cập nhật. Giá trị: rút ngắn vòng lặp chọn exit config từ giờ → phút.
5. **LLM Pool Health Panel** — per-member calls/429/cooldown/last-error + ước
   tính RPD burn, từ state của `llm-pool.ts`. Giá trị: thấy trước khi hết quota.
6. **Telegram Weekly Digest** — rollup WR/payoff/DQF floor movement các tuần.

## Success Criteria

- Payoff ≥ 0.8 và Net ROI dương trên 100 trade mới sau 0.5.84 (trail 3·14 + lev 3).
- DQF floors **tự hạ** khi EV band dương trở lại — không chỉnh tay.
- Không còn silent-failure: resolver + pool health hiển thị trạng thái trên panel.
- Live mirror chỉ bật khi cả 3 trên ổn định 2 tuần liên tục.
