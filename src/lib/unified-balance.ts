// Unified dry-run Balance — one number for every display.
// Single source: DryRunState "wallet-settled" = settled wallet (closed only).
// Updated on every close by bumpSettledWallet(delta) — no full-history scan.
// "wallet" stays as START capital (for ROI denominator), never mutated by closes.
// Fallback: if "wallet-settled" missing, recompute from sum and create it.

import { db } from "./db";

export interface UnifiedSettled {
  balance: number;
  closed: number;
  wins: number;
  winRate: number;
  netPnlPct: number;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;
const SETTLED_ID = "wallet-settled";

async function sumClosedDelta(): Promise<{ delta: number; closed: number; wins: number }> {
  // H8 — delta từng lệnh đóng = stakeAmt × pnlPct/100 (single ledger: S khoá lúc
  // mở, ROI trên S). Chuỗi capitalBefore/capitalAfter đã chết sau migration —
  // dùng nó là delta luôn = 0 và syncsettle kéo balance về start giả.
  let delta = 0, closed = 0, wins = 0;
  const books = [
    { model: "vulcanBook", pct: "roePct" },
    { model: "autoTrade", pct: "pnlPct" },
    { model: "wyckoffBook", pct: "pnlPct" },
    { model: "liquidBook", pct: "pnlPct" },
  ] as const;
  for (const { model, pct } of books) {
    try {
      const rows: any[] = await (db as any)[model].findMany({
        where: { status: "closed" },
        select: { stakeAmt: true, [pct]: true },
      });
      for (const r of rows) {
        const s = Number(r.stakeAmt ?? 0);
        const v = Number((r as any)[pct] ?? NaN);
        if (Number.isFinite(v)) { closed++; if (v > 0) wins++; }
        if (s > 0 && Number.isFinite(v)) delta += (s * v) / 100;
      }
    } catch {}
  }
  return { delta, closed, wins };
}

export async function syncSettledWallet(): Promise<number> {
  const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null);
  const start = wallet?.capital ?? 1000;
  const { delta } = await sumClosedDelta();
  const balance = r2(start + delta);
  await db.dryRunState.upsert({
    where: { id: SETTLED_ID },
    create: { id: SETTLED_ID, capital: balance, resetAt: new Date(), note: "settled" },
    update: { capital: balance, note: "settled" },
  }).catch(() => null);
  return balance;
}

export async function bumpSettledWallet(delta: number): Promise<void> {
  if (!Number.isFinite(delta) || delta === 0) return;
  // H4 — row thiếu thì sync từ lịch sử TRƯỚC rồi vẫn áp delta; trước đây hàm
  // return sớm và BỎ nguyên delta đang gọi (stake không khoá / close không cộng
  // tiền). Lỗi DB không còn bị nuốt: caller (settle path) sẽ thấy và hoàn lệnh.
  const existing = await db.dryRunState.findUnique({ where: { id: SETTLED_ID } }).catch(() => null);
  if (!existing) await syncSettledWallet();
  await db.dryRunState.update({
    where: { id: SETTLED_ID },
    data: { capital: { increment: r2(delta) } },
  });
}

export async function resetSettledWallet(to: number): Promise<void> {
  await db.dryRunState.upsert({
    where: { id: SETTLED_ID },
    create: { id: SETTLED_ID, capital: r2(to), resetAt: new Date(), note: "settled" },
    update: { capital: r2(to), resetAt: new Date(), note: "settled" },
  }).catch(() => null);
}

export async function readUnifiedSettled(): Promise<UnifiedSettled> {
  const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null);
  const start = wallet?.capital ?? 1000;
  const settled = await db.dryRunState.findUnique({ where: { id: SETTLED_ID } }).catch(() => null);
  let balance: number;
  let closed = 0, wins = 0;
  if (settled) {
    balance = r2(settled.capital ?? start);
    const s = await sumClosedDelta().catch(() => ({ delta: 0, closed: 0, wins: 0 }));
    closed = s.closed; wins = s.wins;
  } else {
    const s = await sumClosedDelta();
    balance = r2(start + s.delta);
    closed = s.closed; wins = s.wins;
    await db.dryRunState.upsert({
      where: { id: SETTLED_ID },
      create: { id: SETTLED_ID, capital: balance, resetAt: new Date(), note: "settled" },
      update: { capital: balance, note: "settled" },
    }).catch(() => null);
  }
  return { balance, closed, wins, winRate: closed ? (wins / closed) * 100 : 0, netPnlPct: start > 0 ? r2(((balance - start) / start) * 100) : 0 };
}

// Real-wallet helpers — H9: MỘT định nghĩa "Locked" duy nhất theo stakeAmt.
// Định nghĩa cũ (capitalBefore × stakePct/100) luôn trả 0 sau migration single
// ledger vì không còn ai ghi capitalBefore → guard "hết vốn" của engine thành
// dead code (H1 nửa hai). Locked = tổng stakeAmt lệnh open trên cả 4 book,
// dùng chung cho staking.getLocked và engine guard.
export async function sumOpenStakeAmt(): Promise<number> {
  let locked = 0;
  const models = ["autoTrade", "vulcanBook", "wyckoffBook", "liquidBook"] as const;
  for (const model of models) {
    const rows: any[] = await (db as any)[model].findMany({ where: { status: "open" }, select: { stakeAmt: true } });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      if (Number.isFinite(s) && s > 0) locked += s;
    }
  }
  return Math.round(locked * 100) / 100;
}
export async function getLockedMargin(): Promise<number> {
  return sumOpenStakeAmt();
}
export async function getWalletSnapshot(): Promise<{ settled: number; locked: number; available: number }> {
  const s = await readUnifiedSettled().catch(() => null);
  const settled = s ? s.balance : 1000;
  const locked = await getLockedMargin().catch(() => 0);
  return { settled, locked, available: Math.round((settled - locked) * 100) / 100 };
}
