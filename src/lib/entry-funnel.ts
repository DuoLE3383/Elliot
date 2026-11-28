export type EntryPriceDecision =
  | { kind: "enter"; entryPrice: number }
  | { kind: "wait"; targetPrice: number; driftPct: number };

export function entryPriceDecision(
  marketPrice: number,
  scanPrice?: number,
  maxDriftPct = 1,
): EntryPriceDecision {
  if (!Number.isFinite(scanPrice) || !scanPrice || scanPrice <= 0) {
    return { kind: "enter", entryPrice: marketPrice };
  }

  const driftPct = (Math.abs(marketPrice - scanPrice) / scanPrice) * 100;
  if (driftPct > maxDriftPct) {
    return { kind: "wait", targetPrice: scanPrice, driftPct };
  }

  return { kind: "enter", entryPrice: marketPrice };
}
