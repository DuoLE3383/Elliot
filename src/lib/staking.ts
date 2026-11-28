// staking.ts - SINGLE LEDGER, 1 cuc stake.
// B = Balance (von tong, khong doi khi mo)
// S = Stake = S% x B (margin khoa vao lenh)
// Free = B - Locked (tien con dung duoc)
// Locked = sum stakeAmt lenh dang mo
// Mo: settleOpen(pct) -> B giu nguyen, Free -= S, Locked += S
// Dong: settleClose(S, pnlPct) -> exited = S + S x PnL%, Free += exited, Locked -= S, B' = Free + Locked
import { bumpSettledWallet, readUnifiedSettled } from "./unified-balance";

// Free = wallet-settled hien tai (da tru stake cac lenh mo)
export async function getFree(): Promise<number> {
  const u = await readUnifiedSettled().catch(() => null);
  return u?.balance ?? 1000;
}
// Locked = sum stakeAmt lenh open - tinh tu DB, khong luu rieng de khoi lech
export async function getLocked(): Promise<number> {
  try {
    const { db } = await import("./db");
    const [a, b, c, d] = await Promise.all([
      db.autoTrade.findMany({ where: { status: "open" }, select: { stakeAmt: true } }).catch(() => []),
      db.vulcanBook.findMany({ where: { status: "open" } }).catch(() => []),
      db.wyckoffBook.findMany({ where: { status: "open" } }).catch(() => []),
      db.liquidBook.findMany({ where: { status: "open" } }).catch(() => []),
    ]);
    // Locked = sum stakeAmt lenh open
    let sum = 0;
    for (const r of a as any[]) sum += (r as any).stakeAmt ?? 0;
    for (const r of [...(b as any[]), ...(c as any[]), ...(d as any[])] as any[]) sum += (r as any).stakeAmt ?? 0;
    return Math.round(sum * 100) / 100;
  } catch { return 0; }
}
// B = Free + Locked
export async function getBalance(): Promise<number> {
  return Math.round(((await getFree()) + (await getLocked())) * 100) / 100;
}
// Alias cu: getWallet = Free (de code cu khong vo)
export async function getWallet(): Promise<number> { return getFree(); }

export async function settleOpen(stakePct: number): Promise<{ B: number; S: number; Free: number; Locked: number }> {
  const B = await getBalance();
  const S = Math.round(B * (stakePct / 100) * 100) / 100;
  if (S > 0) await bumpSettledWallet(-S).catch(() => null); // Free -= S, B khong doi
  const Free = await getFree();
  const Locked = await getLocked();
  return { B, S, Free, Locked };
}

export async function settleClose(S: number, pnlPct: number): Promise<{ B: number; exited: number; Free: number; Locked: number }> {
  const exited = Math.round((S + S * (pnlPct / 100)) * 100) / 100;
  await bumpSettledWallet(exited).catch(() => null); // Free += exited, Locked giam theo DB (lenh da dong)
  const Free = await getFree();
  const Locked = await getLocked();
  const B = Math.round((Free + Locked) * 100) / 100;
  return { B, exited, Free, Locked };
}

// Alias cu cho code dang goi stake/settle
export async function stake(pct: number): Promise<number> { return (await settleOpen(pct)).S; }
export async function settle(stakeAmt: number, pnlPct: number): Promise<number> { return (await settleClose(stakeAmt, pnlPct)).B; }
