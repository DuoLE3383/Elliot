export type EntryPriceDecision =
  | { kind: "enter"; entryPrice: number }
  | { kind: "wait"; targetPrice: number; driftPct: number };

export function slParamForEntry(
  tpMode: "manual" | "dyn" | "auto",
  configuredSlPct: number,
  candidateSlPct: number,
): number {
  if (tpMode === "manual") return configuredSlPct;
  return Number.isFinite(candidateSlPct) && candidateSlPct > 0
    ? candidateSlPct
    : configuredSlPct;
}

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
