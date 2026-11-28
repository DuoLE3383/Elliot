// Liquidation clamp — ONE definition shared by every book (B engine, B route,
// A Vulcan, C Wyckoff, D Liquid).
//
// movePct is the price move ALREADY MARKED IN THE TRADE'S DIRECTION:
//   LONG : (exit - entry) / entry * 100
//   SHORT: (entry - exit) / entry * 100
// so a positive movePct is always a profit for the holder. The position is
// liquidated when the move AGAINST it reaches -100/leverage % (margin wiped):
// that condition is identical for both sides once movePct is direction-marked.
//
// C1 (audit 29/11/2026): the old inline code flipped the sign for SHORT
// (adverse = -movePct) so a WINNING SHORT large enough (movePct >= +100/lev %)
// matched `adverse <= -(100/lev)` and was booked as -100% — a full loss on a
// big win. This helper removes that sign flip; both sides use the same test.

export function liquidationClampPnl(
  side: "LONG" | "SHORT",
  movePct: number,
  leverage: number,
): number | null {
  void side; // kept in the signature for call-site clarity; math is side-agnostic
  if (!(leverage > 1)) return null; // x1 cannot be liquidated by price move alone
  if (!Number.isFinite(movePct)) return null;
  return movePct <= -(100 / leverage) ? -100 : null;
}
