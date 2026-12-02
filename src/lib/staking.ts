// staking.ts - SINGLE LEDGER, 1 cuc stake.
// B = Balance (von tong, khong doi when mo) = Free + Locked
// S = Stake = S% x FREE (margin khoa vao lenh)  ← H1 fix: compute above Free, not above tong so du
// Free = wallet-settled hien tai (da tru stake cac lenh mo)
// Locked = sum stakeAmt lenh dang mo (mot dinh nghia duy most — H9)
// Mo: settleOpen(pct) -> B giu nguyen, Free -= S, Locked += S
// Dong: settleClose(S, pnlPct) -> exited = S + S x PnL%, Free += exited, Locked -= S, B' = Free + Locked
//
// H1 (audit 29/11/2026): before here S = B × pct/100 voi B = Free + Locked — stake
// compute above ca phan already khoa, Free is day enter am when many trade open. Gio S luon
// compute above Free should S ≤ Free tuyet doi; guard "het von" of engine (H1 nua hai)
// hoat dong lai nho getLockedMargin read correct stakeAmt.
// M5: cac duong DE TIEN (settleOpen/settleClose) read vi che do STRICT — error DB
// lan up caller thay because fallback 1000 im lang; duong hien thi still fallback.
import { bumpSettledWallet, readUnifiedSettled, sumOpenStakeAmt } from "./unified-balance";

// Free = wallet-settled hien tai (da tru stake cac lenh mo) — fallback 1000 only
// dung cho hien thi, KHONG dung in settle path (settleOpen/settleClose dung getFreeStrict).
export async function getFree(): Promise<number> {
  const u = await readUnifiedSettled().catch(() => null);
  return u?.balance ?? 1000;
}
// STRICT read cho cac path dung tien — M5: error DB must no exit, not stake above von bia.
async function getFreeStrict(): Promise<number> {
  const u = await readUnifiedSettled(); // not catch — error lan up
  return u.balance;
}
// Locked = sum stakeAmt lenh open tren ca 4 so — MOT dinh nghia duy most (H9),
// chuyen huong sang unified-balance.sumOpenStakeAmt (same nguon voi getLockedMargin).
export async function getLocked(): Promise<number> {
  return sumOpenStakeAmt().catch(() => 0);
}
// B = Free + Locked
export async function getBalance(): Promise<number> {
  return Math.round(((await getFree()) + (await getLocked())) * 100) / 100;
}
// Alias cu: getWallet = Free (de code cu khong vo)
export async function getWallet(): Promise<number> { return getFree(); }

export async function settleOpen(stakePct: number): Promise<{ B: number; S: number; Free: number; Locked: number }> {
  // H1 — S compute above FREE (tien con dung is), not above tong so du gom ca Locked.
  // pct ≤ 100 ⇒ S ≤ Free tuyet doi, Free not the is day enter am.
  const Free0 = await getFreeStrict();
  const S = Math.round(Free0 * (stakePct / 100) * 100) / 100;
  if (S > 0) await bumpSettledWallet(-S); // Free -= S, B khong doi — error DB lan up (H4/M5), caller hoan trade
  const Free = await getFree();
  const Locked = await getLocked();
  return { B: Math.round((Free + Locked) * 100) / 100, S, Free, Locked };
}

export async function settleClose(S: number, pnlPct: number): Promise<{ B: number; exited: number; Free: number; Locked: number }> {
  const exited = Math.round((S + S * (pnlPct / 100)) * 100) / 100;
  await bumpSettledWallet(exited); // Free += exited, Locked giam theo DB (lenh da dong) — error lan up (H4)
  const Free = await getFree();
  const Locked = await getLocked();
  const B = Math.round((Free + Locked) * 100) / 100;
  return { B, exited, Free, Locked };
}

// Alias cu cho code dang goi stake/settle
export async function stake(pct: number): Promise<number> { return (await settleOpen(pct)).S; }
export async function settle(stakeAmt: number, pnlPct: number): Promise<number> { return (await settleClose(stakeAmt, pnlPct)).B; }
