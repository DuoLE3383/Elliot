// ─── FORCE LEARN — server-side, read tu AutoTrade methodId="force" ───
// Not dung localStorage: close chay o server, browser not thay.
// Train auto: EXCLUDE methodId="force" (not nhieu model).
// Force learn: only hoc OUTCOME theo symbol+TF+side.
export type ForceStats = { n: number; wins: number; wr: number; netUsd: number; netPct: number };
export async function fetchForceStats(symbol: string, interval: string, side: string): Promise<ForceStats | null> {
  const r = await fetch(`/api/force-stats?symbol=${symbol}&interval=${interval}&side=${side}`, { cache: "no-store" });
  if (!r.ok) return null;
  return r.json();
}
export function shouldWarnForce(st: ForceStats | null, symbol: string, interval: string, side: string): string | null {
  if (!st || st.n === 0) return null;
  if (st.n >= 3 && st.wr < 34) return `Force ${symbol} ${interval} ${side} lost ${st.n - st.wins}/${st.n} times, net ${st.netUsd >= 0 ? "+" : ""}$${st.netUsd.toFixed(2)} — consider avoiding further force entries`;
  if (st.n >= 2 && st.netUsd < 0) return `Force ${symbol} ${interval} ${side} is down $${Math.abs(st.netUsd).toFixed(2)} after ${st.n} attempts`;
  return null;
}
