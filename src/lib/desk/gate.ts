// DESK GATE 0 / 0 / 0 = mở hết, không lọc. Cả 4 book A/B/C/D đều đánh.
// 1m / 5m only - không đánh TF khác.
export const DESK_GATE = { ev: 0, confluence: 0, score: 0 } as const;
export const DESK_BOOKS = ["A", "B", "C", "D"] as const;
export const DESK_TFS = ["1m", "5m"] as const;
export type DeskBook = (typeof DESK_BOOKS)[number];
export function deskGatePass(): boolean { return true; }
