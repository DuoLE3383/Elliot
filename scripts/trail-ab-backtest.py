#!/usr/bin/env python3
"""Backtest A/B — Runner trail: ROI-giveback (spec moi) vs lock-50%-excursion (cu).

Nguon nến THẬT 1h: data.binance.vision monthly zips (futures/um) — không cần
fapi (sandbox IP bị Binance ban). Mô phỏng gần engine:
  lev=20 · slPct=1% giá (SL −20% ROI + fee) · tpPct=0.75% giá (TP1 15% ROI)
  share 50% bank tại TP1 (net sau fee round-trip)
  Phase runner (SAU TP1) hai chiến lược:
    NEW  trail = đỉnh ROI − 2%  (khoá chỉ tăng, floor tổng ≥ 3% net)
    OLD  trail = khoá 50% quãng đi thuận (price %), chỉ tăng, floor BE
Chạm SL/TP dùng h/l trong bar; trail chạm dùng adverse extreme trong bar
(l với LONG / h với SHORT — watcher 20s thực tế tinh hơn, ở đây dùng bar 1h
cho CẢ HAI chiến lược như nhau để A/B công bằng).
"""
import io, json, re, sys, urllib.request, zipfile

BASE = "https://data.binance.vision"
PREFIX = "data/futures/um/monthly/klines/{sym}/1h/{sym}-1h-{ym}.zip"

PAIRS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT",
         "1000PEPEUSDT", "TRUMPUSDT", "FARTCOINUSDT", "SUIUSDT", "HYPEUSDT"]
YM = ["2026-10", "2026-11"]

LEV = 20.0
SL_PCT = 1.0      # % giá
TP_PCT = 0.75     # % giá
SHARE = 0.5
FEE_ROI = 1.6     # % ROI round-trip taker (0.04% giá × 2 × 20)
GB = 2.0          # NEW: trail = đỉnh ROI − 2%
OLD_LOCK = 0.5    # OLD: khoá 50% quãng đi
FLOOR_NET = 3.0   # floor tổng ≥ 3% net (Book B)

def fetch_klines(sym: str, ym: str):
    url = f"{BASE}/{PREFIX.format(sym=sym, ym=ym)}"
    try:
        raw = urllib.request.urlopen(url, timeout=60).read()
    except Exception:
        return []
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        name = z.namelist()[0]
        data = z.read(name).decode().strip().splitlines()
    out = []
    for line in data:
        # open_time,open,high,low,close,volume,close_time,qv,count,tbv,tq,tbq,ignore
        p = line.split(",")
        if p[0] == "open_time":
            continue
        out.append((float(p[1]), float(p[2]), float(p[3]), float(p[4])))
    return out  # (o, h, l, c)

def simulate(k):
    """Sinh lệnh giả lập: entry mỗi 8 bar đóng, side theo EMA20 vs EMA89."""
    closes = [c for (_, _, _, c) in k]
    trades = []
    i = 90
    while i < len(k) - 30:
        e20 = sum(closes[i - 20:i]) / 20
        e89 = sum(closes[i - 89:i]) / 89
        if e89 <= 0:
            i += 8; continue
        side = "LONG" if e20 > e89 else "SHORT"
        entry = k[i][3]  # close bar i
        sl = entry * (1 - SL_PCT / 100) if side == "LONG" else entry * (1 + SL_PCT / 100)
        tp = entry * (1 + TP_PCT / 100) if side == "LONG" else entry * (1 - TP_PCT / 100)
        trades.append((i, side, entry, sl, tp))
        i += 8
    return trades

def run_trail(k, trade, mode):
    """Trả về total ROI % của MỘT lệnh theo mode: 'new' (ROI−2) | 'old' (lock 50%)."""
    _, side, entry, sl, tp = trade
    long_ = side == "LONG"
    for j in range(1, len(k)):
        h, l = k[j][1], k[j][2]
        # phase normal — chạm SL trước TP?
        hit_sl = l <= sl if long_ else h >= sl
        hit_tp = h >= tp if long_ else l <= tp
        if hit_sl and not hit_tp:
            return -(SL_PCT * LEV)  # thô, chưa fee
        if hit_tp:
            # bank TP1 (net sau fee)
            p1_net = TP_PCT * LEV - FEE_ROI
            peak_roi = TP_PCT * LEV
            rest = 1 - SHARE
            if mode == "new":
                stop_roi = peak_roi - GB
            else:
                stop_move = TP_PCT * OLD_LOCK  # khoá 50% quãng đi tại TP1
            # chạy runner từ bar sau TP1
            for jj in range(j + 1, len(k)):
                h2, l2 = k[jj][1], k[jj][2]
                move = (h2 - entry) / entry * 100 if long_ else (entry - l2) / entry * 100
                move = max(0.0, move)
                roi = move * LEV
                if mode == "new":
                    peak_roi = max(peak_roi, roi)
                    stop_roi = max(stop_roi, peak_roi - GB)
                    # floor tổng ≥ 3% net
                    need = (FLOOR_NET + FEE_ROI - SHARE * p1_net) / (rest * LEV)
                    stop_roi = max(stop_roi, need)
                    # adverse extreme của bar có chạm stop không?
                    adv = (l2 - entry) / entry * 100 if long_ else (entry - h2) / entry * 100
                    adv_roi = -adv * LEV
                    if adv_roi <= stop_roi:
                        rem_roi = stop_roi
                        total = SHARE * p1_net + rest * (rem_roi - FEE_ROI)
                        return total
                else:
                    stop_move = max(stop_move, move * OLD_LOCK)
                    stop_roi = stop_move * LEV
                    adv = (l2 - entry) / entry * 100 if long_ else (entry - h2) / entry * 100
                    adv_roi = -adv * LEV
                    if adv_roi <= stop_roi:
                        rem_roi = stop_move * LEV
                        total = SHARE * p1_net + rest * (rem_roi - FEE_ROI)
                        return total
            # hết data — đánh giá mark-to-last
            last = k[-1][3]
            rem = (last - entry) / entry * 100 if long_ else (entry - last) / entry * 100
            rem_roi = rem * LEV
            return SHARE * p1_net + (1 - SHARE) * (rem_roi - FEE_ROI)
        # nếu cả hai cùng bar — ưu tiên SL (giống engine ưu tiên rủi ro)
        if hit_sl and hit_tp:
            return -(SL_PCT * LEV)
    return 0.0  # chưa kết luận → bỏ qua (hiếm)

def main():
    rows = {}
    for sym in PAIRS:
        k = []
        for ym in YM:
            k += fetch_klines(sym, ym)
        if len(k) < 300:
            print(f"SKIP {sym} ({len(k)} bars)"); continue
        trades = simulate(k)
        res = {"new": [], "old": []}
        for t in trades:
            for mode in ("new", "old"):
                r = run_trail(k, t, mode)
                res[mode].append(r)
        rows[sym] = res
        print(f"{sym}: {len(trades)} trades · bars {len(k)}")
    agg = {}
    for mode in ("new", "old"):
        all_r = [r for res in rows.values() for r in res[mode]]
        if not all_r: continue
        wins = [r for r in all_r if r > 0]
        whipsaw = [r for r in all_r if 0 < r < FLOOR_NET]  # trail thoát lời nhỏ
        agg[mode] = {
            "n": len(all_r),
            "win_rate": round(100 * len(wins) / len(all_r), 1),
            "avg_roi": round(sum(all_r) / len(all_r), 2),
            "median_roi": sorted(all_r)[len(all_r) // 2],
            "avg_win": round(sum(wins) / len(wins), 2) if wins else 0,
            "avg_loss": round(sum(r for r in all_r if r <= 0) / max(1, len(all_r) - len(wins)), 2),
            "whipsaw_pct": round(100 * len(whipsaw) / len(all_r), 1),
            "net_sum": round(sum(all_r), 1),
        }
        print(f"\n=== {mode.upper()} === {json.dumps(agg[mode], ensure_ascii=False)}")
    # so sánh từng pair
    print("\nPer-pair avg ROI (new vs old):")
    for sym, res in rows.items():
        n = sum(res["new"]) / max(1, len(res["new"]))
        o = sum(res["old"]) / max(1, len(res["old"]))
        print(f"  {sym:14s} new {n:+7.2f}%  old {o:+7.2f}%  Δ {n - o:+6.2f}")
    json.dump({"agg": agg}, open("/tmp/trail_ab.json", "w"))

if __name__ == "__main__":
    main()
