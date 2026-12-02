// Trail duy most: ROI NET (already tru phi). Not dung ATR, not dung % gia tho.
import { feeRoi } from "./params";

/** Sau TP1: trail only kich hoat when ROI net > 3% (do net, already tru phi). */
export const RUNNER_ARM_NET = 3;
/** Sau TP1: trail only kich hoat when ROI net > 3% (do net, already tru phi). */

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

/** ROI net = % bien dong gia × lev − feeRoi(lev). */
export function netRoiAt(side: string, entry: number, price: number, lev: number): number {
  if (!entry || !price || !lev) return 0;
  const move = side === "SHORT" ? (entry - price) / entry : (price - entry) / entry;
  return move * 100 * lev - feeRoi(lev);
}

/** Gia tuong ung mot muc ROI net. */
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
