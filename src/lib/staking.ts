// staking.ts - SINGLE LEDGER, 1 cuc stake.
// B = Balance (von tong, khong doi khi mo) = Free + Locked
// S = Stake = S% x FREE (margin khoa vao lenh)  ← H1 fix: tính trên Free, không trên tổng số dư
// Free = wallet-settled hien tai (da tru stake cac lenh mo)
// Locked = sum stakeAmt lenh dang mo (một định nghĩa duy nhất — H9)
// Mo: settleOpen(pct) -> B giu nguyen, Free -= S, Locked += S
// Dong: settleClose(S, pnlPct) -> exited = S + S x PnL%, Free += exited, Locked -= S, B' = Free + Locked
//
// H1 (audit 29/11/2026): trước đây S = B × pct/100 với B = Free + Locked — stake
// tính trên cả phần đã khoá, Free bị đẩy vào âm khi nhiều lệnh mở. Giờ S luôn
// tính trên Free nên S ≤ Free tuyệt đối; guard "hết vốn" của engine (H1 nửa hai)
// hoạt động lại nhờ getLockedMargin đọc đúng stakeAmt.
// M5: các đường ĐỀ TIỀN (settleOpen/settleClose) đọc ví chế độ STRICT — lỗi DB
// lan lên caller thay vì fallback 1000 im lặng; đường hiển thị vẫn fallback.
import { bumpSettledWallet, readUnifiedSettled, sumOpenStakeAmt } from "./unified-balance";

// Free = wallet-settled hien tai (da tru stake cac lenh mo) — fallback 1000 chỉ
// dùng cho hiển thị, KHÔNG dùng trong settle path (settleOpen/settleClose dùng getFreeStrict).
export async function getFree(): Promise<number> {
  const u = await readUnifiedSettled().catch(() => null);
  return u?.balance ?? 1000;
}
// STRICT read cho các path đụng tiền — M5: lỗi DB phải nổ ra, không stake trên vốn bịa.
async function getFreeStrict(): Promise<number> {
  const u = await readUnifiedSettled(); // không catch — lỗi lan lên
  return u.balance;
}
// Locked = sum stakeAmt lenh open tren ca 4 so — MỘT định nghĩa duy nhất (H9),
// chuyển hướng sang unified-balance.sumOpenStakeAmt (cùng nguồn với getLockedMargin).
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
  // H1 — S tính trên FREE (tiền còn dùng được), không trên tổng số dư gồm cả Locked.
  // pct ≤ 100 ⇒ S ≤ Free tuyệt đối, Free không thể bị đẩy vào âm.
  const Free0 = await getFreeStrict();
  const S = Math.round(Free0 * (stakePct / 100) * 100) / 100;
  if (S > 0) await bumpSettledWallet(-S); // Free -= S, B khong doi — lỗi DB lan lên (H4/M5), caller hoàn lệnh
  const Free = await getFree();
  const Locked = await getLocked();
  return { B: Math.round((Free + Locked) * 100) / 100, S, Free, Locked };
}

export async function settleClose(S: number, pnlPct: number): Promise<{ B: number; exited: number; Free: number; Locked: number }> {
  const exited = Math.round((S + S * (pnlPct / 100)) * 100) / 100;
  await bumpSettledWallet(exited); // Free += exited, Locked giam theo DB (lenh da dong) — lỗi lan lên (H4)
  const Free = await getFree();
  const Locked = await getLocked();
  const B = Math.round((Free + Locked) * 100) / 100;
  return { B, exited, Free, Locked };
}

// Alias cu cho code dang goi stake/settle
export async function stake(pct: number): Promise<number> { return (await settleOpen(pct)).S; }
export async function settle(stakeAmt: number, pnlPct: number): Promise<number> { return (await settleClose(stakeAmt, pnlPct)).B; }
