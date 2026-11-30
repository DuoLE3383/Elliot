// Trail duy nhất: ROI NET (đã trừ phí). Không dùng ATR, không dùng % giá thô.
import { feeRoi } from "./params";

/** Sau TP1: trail chỉ kích hoạt khi ROI net > 3% (đo net, đã trừ phí). */
export const RUNNER_ARM_NET = 3;
/** Sau TP1: trail chỉ kích hoạt khi ROI net > 3% (đo net, đã trừ phí). */

export interface TrailRoiInput {
  side: string;
  entry: number;
  lev: number;
  price: number;
  peakPrice: number;
  arm: number;
  giveback: number;
  givebackAfter: number;
  tp1Done: boolean;
}

export interface TrailRoiResult {
  peakNet: number;
  curNet: number;
  stopNet: number | null;
  stopPrice: number | null;
  hit: boolean;
}

/** ROI net = % biến động giá × lev − feeRoi(lev). */
export function netRoiAt(side: string, entry: number, price: number, lev: number): number {
  if (!entry || !price || !lev) return 0;
  const move = side === "SHORT" ? (entry - price) / entry : (price - entry) / entry;
  return move * 100 * lev - feeRoi(lev);
}

/** Giá tương ứng một mức ROI net. */
export function priceAtNetRoi(side: string, entry: number, netRoi: number, lev: number): number {
  const grossRoi = netRoi + feeRoi(lev);
  const m = grossRoi / lev / 100;
  return side === "SHORT" ? entry * (1 - m) : entry * (1 + m);
}

export function trailRoiDecide(i: TrailRoiInput): TrailRoiResult {
  const peakNet = netRoiAt(i.side, i.entry, i.peakPrice, i.lev);
  const curNet = netRoiAt(i.side, i.entry, i.price, i.lev);
  const arm = i.tp1Done ? RUNNER_ARM_NET : i.arm;
  if (peakNet < arm) {
    return { peakNet, curNet, stopNet: null, stopPrice: null, hit: false };
  }
  const gb = i.tp1Done ? i.givebackAfter : i.giveback;
  const stopNet = Math.max(0, peakNet - gb);
  const stopPrice = priceAtNetRoi(i.side, i.entry, stopNet, i.lev);
  return { peakNet, curNet, stopNet, stopPrice, hit: curNet <= stopNet };
}
