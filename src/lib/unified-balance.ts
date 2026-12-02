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
  // H8 — delta tung closed trade = stakeAmt × pnlPct/100 (single ledger: S khoa luc
  // open, ROI above S). Chuoi capitalBefore/capitalAfter already dead after migration —
  // dung no is delta luon = 0 and syncsettle keo balance ve start gia.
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
  // H4 — row thieu then sync tu lich su TRUOC roi still ap delta; before here ham
  // return som and BO nguyen delta in progress goi (stake not khoa / close not cong
  // tien). Error DB not con is nuot: caller (settle path) will thay and hoan trade.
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

// Real-wallet helpers — H9: MOT dinh nghia "Locked" duy most theo stakeAmt.
// Dinh nghia old (capitalBefore × stakePct/100) luon tra 0 after migration single
// ledger because not con ai write capitalBefore → guard "het von" of engine thanh
// dead code (H1 nua hai). Locked = tong stakeAmt trade open above ca 4 book,
// dung chung cho staking.getLocked and engine guard.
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
