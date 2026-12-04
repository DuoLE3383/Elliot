import { db } from "@/lib/db";

export const DESK_WALLET_ID = "desk";
export const DESK_START_EQUITY = 100000;

export interface DeskWallet {
  id: string;
  mode: "desk";
  settled: number;
  locked: number;
  available: number;
  equity: number;
  pnlUsd: number;
  startEquity: number;
  positions: number;
}

// Wallet riêng cho desk. Không đụng DryRunState "wallet" / "live" của main.
// Chưa có row "desk" thì tạo mới 100000, không tự trừ / cộng PnL của main.
export async function getDeskWallet(): Promise<DeskWallet> {
  const row = await db.dryRunState.findUnique({ where: { id: DESK_WALLET_ID } });
  if (!row) {
    await db.dryRunState.create({
      data: { id: DESK_WALLET_ID, capital: DESK_START_EQUITY, note: JSON.stringify({ src: "desk" }) },
    });
    return { id: DESK_WALLET_ID, mode: "desk", settled: DESK_START_EQUITY, locked: 0, available: DESK_START_EQUITY, equity: DESK_START_EQUITY, pnlUsd: 0, startEquity: DESK_START_EQUITY, positions: 0 };
  }
  const settled = row.capital ?? DESK_START_EQUITY;
  return { id: DESK_WALLET_ID, mode: "desk", settled, locked: 0, available: settled, equity: settled, pnlUsd: settled - DESK_START_EQUITY, startEquity: DESK_START_EQUITY, positions: 0 };
}
