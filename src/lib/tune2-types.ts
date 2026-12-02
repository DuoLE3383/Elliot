// ─── tune2-types — TYPE + HANG SO DUNG CHUNG client ↔ server (0.3.0) ─────────
// File THUAN (not fs/db/prisma) — client component (tune2-card.tsx) import
// is an toan, not dinh error "Can't resolve 'fs'" kieu 0.2.55. Logic luat so
// + do DB + persist nam o tune2.ts (server-only).

export type BookId = "a" | "b" | "c" | "d";

/** So closed trade toi thieu of MOT book before when luat is phep phat ngon. */
export const TUNE2_MIN_N = 5;

export interface Tune2Stats {
  n: number;
  wr: number; // % (roi > 0)
  avgWin: number; // % ROI TB trade win
  avgLoss: number; // % ROI TB trade loss (so AM)
  payoff: number; // |avgWin / avgLoss|
  expectancy: number; // % ROI TB/trade = netRoi / n
  netRoi: number; // % ROI cong don
}

export interface Tune2Extra {
  param: string;
  from: number;
  to: number;
}

export interface Tune2Item {
  book: BookId;
  kind: "rr" | "floor";
  /** tham so CHINH — hien thi from → to; extras di kem (ap same luc). */
  param: string;
  extras: Tune2Extra[];
  from: number;
  to: number;
  /** key i18n — client render ly do theo ngon ngu in progress bat */
  reasonKey: string;
  /** so lieu cam enter reasonKey ({wr} {pay} {n} {from} {to}…) */
  args: Record<string, string | number>;
  status: "pending" | "applied" | "dismissed";
  appliedAt: string | null;
}

export interface Tune2File {
  computedAt: string;
  books: Record<BookId, Tune2Stats | null>;
  items: Tune2Item[];
}

export interface Tune2Cur {
  rr: number;
  floor: number;
  floor2?: number;
  floor3?: number;
}
