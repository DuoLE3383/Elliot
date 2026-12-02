// ─── Regime scoreboard (0.5.85) — WR/ROI theo (regime × side) ────────────────
// Nguồn dữ liệu: `regime` trong autopsy evidence của TỪNG lệnh đã đóng —
// computeRegime() chạy trên cửa sổ nến của chính lệnh đó lúc chấm evidence.
// Mục đích vận hành: định lượng bằng SỐ các nhận định kiểu "thị trường đi lên
// thì SHORT toàn SL" — thay vì cảm giác. Pure function, không đụng DB/network:
// caller (stats.ts) query AutoTrade + parse autopsy JSON rồi đưa rows vào.

export interface RegimeRow {
  side: string;
  pnlPct: number | null;
  /** regime từ autopsy JSON; null/undefined → "unknown" */
  regime?: string | null;
}

export interface RegimeCell {
  regime: string;
  side: "LONG" | "SHORT";
  n: number;
  wins: number;
  /** win rate % (0..100) tính trên n */
  wr: number;
  /** avg pnlPct % trên n */
  avgRoi: number;
  /** avgWin / |avgLoss| — null khi thiếu một trong hai phía */
  payoff: number | null;
}

const REGIMES = ["trend_up", "trend_down", "range", "chop", "unknown"] as const;

export function regimeCells(rows: RegimeRow[]): RegimeCell[] {
  const cells: RegimeCell[] = [];
  for (const regime of REGIMES) {
    for (const side of ["LONG", "SHORT"] as const) {
      const rs = rows.filter(
        (r) => (r.regime ?? "unknown") === regime && r.side === side && r.pnlPct != null,
      ) as Array<RegimeRow & { pnlPct: number }>;
      if (rs.length === 0) continue;
      const wins = rs.filter((r) => r.pnlPct > 0).length;
      const avgRoi = rs.reduce((s, r) => s + r.pnlPct, 0) / rs.length;
      const winRs = rs.filter((r) => r.pnlPct > 0);
      const lossRs = rs.filter((r) => r.pnlPct <= 0);
      const avgWin = winRs.length > 0 ? winRs.reduce((s, r) => s + r.pnlPct, 0) / winRs.length : null;
      const avgLoss = lossRs.length > 0 ? lossRs.reduce((s, r) => s + Math.abs(r.pnlPct), 0) / lossRs.length : null;
      cells.push({
        regime,
        side,
        n: rs.length,
        wins,
        wr: (wins / rs.length) * 100,
        avgRoi: Math.round(avgRoi * 100) / 100,
        payoff: avgWin != null && avgLoss != null && avgLoss > 0 ? avgWin / avgLoss : null,
      });
    }
  }
  return cells;
}
