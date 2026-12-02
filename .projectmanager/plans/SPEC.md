# SPEC.md — Elliot

## 1. Regime Guard điều kiện 3-nến + Regime Scoreboard (0.5.85c) — IMPLEMENTED

### 1.1 Semantics

`computeRegime(klines)` (autopsy.ts, có sẵn 0.3.4):

| regime      | điều kiện                                        |
|-------------|--------------------------------------------------|
| `trend_up`  | sma10 > sma20 × 1.001 VÀ slope > +0.15%          |
| `trend_down`| sma10 < sma20 × 0.999 VÀ slope < −0.15%          |
| `chop`      | rangePct (hi−lo)/last của 20 nến cuối < 1.0%     |
| `range`     | còn lại                                           |
| `unknown`   | < 10 nến hợp lệ                                   |

Block rule — `regimeBlocksSide(bias, regime, prevAgainst?)` (pure, autopsy.ts):

- SHORT + BTC `trend_up`: BLOCK chỉ khi **3 nến ĐÃ ĐÓNG cuối của chính alt**
  cùng đi lên (`prevAgainst === true`, tổng thân c−o dương — khớp định nghĩa
  `prev 3 nến` của `measure-entry-1d`). Alt đi xuống (prev=with) → PASS. Không biết
  → PASS (fail-open, gate cần 2 bằng chứng).
- LONG + BTC `trend_down`: rule pure đối xứng (BLOCK khi 3 nến đóng của alt đi
  xuống). **Engine mặc định vẫn blanket 0.3.4** (trend_down → luôn chặn);
  `BTC_TREND_LONG_CONDITIONAL=1` mới bật chế điều kiện — tắt mặc định vì mẫu
  LONG·trend_down mới n=1 (+3.63%), chờ scoreboard đủ mẫu.
- `range` / `chop` / `unknown` → PASS (fail-open)

`altPrevDir(kl, bars=3)` (pure, autopsy.ts): hướng của N nến ĐÃ ĐÓNG cuối (bỏ
nến đang chạy) = dấu của tổng thân (c−o). Nếu measure dùng cách đo khác
(close-to-close) chỉ cần sửa vòng for này.

**Vì sao 0.5.85 một-cắt-đừng bị thay bởi 0.5.85c** — measure 1d 02/12
(`scripts/measure-entry-1d-tmp.mts`, n=73 entry thật, 12 nhóm mutual-exclusive):

| cell (BTC regime × prev alt) | n | WR | avg/lệnh | kết luận |
|---|---|---|---|---|
| trend_up · SHORT · prev=with (alt rơi) | 11 | **91%** | **+1.73%** | GIỮ — cell tốt nhất của SHORT |
| trend_up · SHORT · prev=against (alt nổ lên) | 7 | 43% | −5.20% | BLOCK — đúng target của gate |
| chop · SHORT (with+against) | 32 | ~53% | −2.7% | không đụng kỳ này (payoff, để R1b) |
| LONG · trend_up · prev=against | 4 | 100% | +4.96% | GIỮ (buy the dip trong trend_up) |

Một-cắt-đừng (block mọi SHORT khi BTC trend_up) sẽ giết nhầm cell WR 91% và
chỉ cải thiện +17.4pp/ngày; điều kiện (with/against) chặn đúng 7 lệnh máu
−36.4pp/ngày và giữ lại +19.0pp. Nhất quán với regime-audit 42 ngày (UP SHORT
+54~66% net — fade bounce của thị trường mean-reversion).

### 1.2 Engine wiring (`engine.ts` 2.4a2 + 2.4a2b)

- SHORT (2.4a2b): `best.bias === "SHORT" && symbol ≠ BTCUSDT &&
  BTC_TREND_SHORT_BLOCK ≠ 0`. Fetch BTC 30 nến → `trend_up` thì fetch 5 nến
  của alt → `altPrevDir(altKl, 3)` → block theo `regimeBlocksSide`.
- LONG (2.4a2): mặc định blanket 0.3.4 (`BTC_TREND_LONG_BLOCK` tắt toàn bộ);
  `BTC_TREND_LONG_CONDITIONAL=1` chuyển sang điều kiện như SHORT (3 nến alt
  đi xuống mới block). Fetch lỗi → fail-open (BLOCK BTC lỗi = pass toàn gate;
  nến alt lỗi = prevAgainst null = pass).
- BLOCK → log, `v.lastCycleStatus`, `v.lastGateBlock` (gate `B`, gateName
  `BtcTrend`), Telegram 1 lần/ngày/pair (dedupe `btc-block(-short):...`),
  `return`.

### 1.3 Stats section `regime` (stats.ts, sau `hist`, accent emerald)

- Data: `AutoTrade` đóng có `autopsy` (JSON chứa `regime` — computeRegime trên cửa
  sổ nến của lệnh lúc chấm evidence), `take: 500` gần nhất.
- Aggregation `regimeCells()` (`src/lib/regime-stats.ts`, pure):
  cell = (regime, side) → { n, wins, wr, avgRoi, payoff = avgWin/|avgLoss| }.
- Metric/cell: `LONG|SHORT in <regime>` — n, WR; sub: avg ROI + payoff.
  Tone: n ≥ 5 và avgRoi < 0 → `bad`; avgRoi > 0 → `ok`; mẫu mỏng → `dim`.
- accPct: Wilson 95% trên tổng wins/judged; charts: bars WR mỗi cell (n ≥ 3).
- `state`: `warn` nếu tồn tại cell n ≥ 5 avgRoi < 0, `na` khi không có dữ liệu.

### 1.4 Tests (`tests/regime-guard.test.mts`, 18 check, hook vào `npm test`)

- computeRegime: fixture tăng/giảm dần → `trend_up`/`trend_down`; < 10 nến →
  `unknown`.
- regimeBlocksSide: SHORT 8 case + LONG đối xứng 8 case (prevAgainst
  true/false/null/undefined × regime) — fail-open đúng nghĩa.
- altPrevDir: 3 nến đóng dương/âm, tổng thân = 0 → null, thiếu nến → null,
  nến đang chạy bị bỏ, 2 dương + 1 âm nhẹ → up.

## 2. Drawdown Circuit Breaker (R2 — chưa implement)

- Check đầu mỗi `cycleTick`: Net ROI session (closed) < `CB_NETROI_PCT` (default −10)
  HOẶC open-heat = Σ|ROE vị thế mở| > `CB_OPEN_HEAT_PCT` (default 30) →
  `autoOn = false`, Telegram alert (dedupe 1 lần/episode), ghi `CapitalEvent`.
- Bật lại bằng tay qua panel. Không đụng DQF/live mirror.

## 3. Suggestion Resolver Watchdog (R2)

- Trong tick resolve 5 phút: đếm suggestions `outcome == null` mà
  `createdAt + horizonBars × TF` đã qua > 1h → nếu > 50, state sg = `warn` +
  metric "Overdue unresolved". Kèm last resolve error (klines fetch fail) làm sub.

## 4. Exit A/B Live Scoreboard (R3)

- Input: closed AutoTrades (entry, exit, trail path từ autopsy klines).
- Variant chấm điểm offline thuần: (a·c) ∈ {2·10, 3·14, 4·14} × giveback ∈ {2, 0}
  × p1Share ∈ {50, 30} → exp/lệnh mỗi variant, bảng xếp hạng + Wilson CI.
- Reuse `scripts/trail-ab-backtest.py` logic, port sang `src/lib/exit-ab.ts`.

## 5. LLM Pool Health Panel (R4)

- `llm-pool.ts` expose `poolHealth()`: per member — calls, 429s, cooldownUntil,
  lastError, lastLatencyMs. Route `/api/llm-pool` + dock card. Không log key.

## 6. Telegram Weekly Digest (R4)

- Cron nội bộ 7 ngày: WR, payoff, Net ROI tuần, DQF floor movement (from/to),
  top loser cell theo regime scoreboard. Gửi 1 message HTML.
