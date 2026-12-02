// ─── trade-mgmt — quan ly thoat trade after when enter (0.3.2) ─────────────────────
// Tra loi phan hoi that of user: "cac trade is chot som and SL non… increase RR then
// not bat is trade nua". Ba co che, all PURE (not IO, test is doc lap):
//
//   1. SL CONFIRM — SL not con close ngay lan cham dau tien: gia must exceed SL
//      in ≥ slConfirmTicks lan do lien tiep (watcher 20s/lan) HOAC exceed sau
//      ≥ SL_DEEP_FRAC × slPct then new chot. Wick quet SL roi quay dau → trade live
//      ("SL non" het). Liquidation still tuc thoi nhu old.
//
//   2. TP1 PARTIAL → RUNNER — cham TP lan dau KHONG close toan bo: chot phan
//      share (mac dinh 50%), phan con lai thanh runner voi:
//        • SL doi ve HOA VAN (breakeven, trailPct = 0) — rui ro = 0,
//        • TP open rong tpPct × runnerTpMult (mac dinh ×2 → RR that 1:2.8+),
//        • trail khoa loi nhuan: each lan gia chay thuan hon, khoa
//          move × runnerTrailLock (mac dinh khoa 50% quang di), only increase dan.
//      → "chot som" het because mot nua still chay tiep; muon RR high not need siet
//      cong enter trade — runner chay exit RR. Banked ROI nam above trade (p1Pct/
//      p1Share) and hop most luc close (combineClosePnl) — mot trade still mot dong
//      book, chuoi von capitalBefore/After not pha vo.
//
//   3. COMBINE CLOSE — close between runner phase: ROI tong = p1Share × p1Pct +
//      (1−p1Share) × phan con lai. DCA already xong before TP1 then stakePct giu
//      nguyen in runner phase (engine not DCA after TP1) should delta von compute
//      truc tiep above stakePct nhu old.
//
// Engine (engine.ts) is noi duy most goi DB/fetch — module this not import gi
// outside chuan, giu thuan to `npx tsx scripts/test-trade-mgmt.ts` chay noi.

/** exitKind new of runner close boi trail/BE — them enter whitelist route +
 *  DIGEST_KIND + hist kinds (already lam o autotrade.ts / route.ts / stats.ts). */
export const TRAIL_KIND = "trail";

/** Cham SL must exceed sau ≥ 15% be rong stop new close NGAY not cho confirm. */
export const SL_DEEP_FRAC = 0.15;

/** Trail ROI (B) — arm: dinh ROI exceed muc this (%) new bat dau doi trail. */
export const TRAIL_ROI_ARM = 4;
/** Trail ROI (B) — duoi theo: stop bam dinh, nhuong lai correct so % ROI this
 *  (spec user 0.3.40: "ROI > 3% doi trail toi 2% roi duoi theo ROI"). */
export const TRAIL_ROI_GIVEBACK = 5;
/** Trail ROI duy most — after TP1 nhuong 2% ROI to chay, before TP1 nhuong 1%. */
export const TRAIL_ROI_GIVEBACK_AFTER_TP1 = 6;

// ─── 1 · SL confirm — wick mot nhip not con quet sach stop ─────────────────

export interface SlPending {
  id: string;
  since: number;
  /** gia lan do dau tien thay exceed SL — only to log */
  price: number;
}

export interface SlConfirmStep {
  /** true = du bang chung cham THAT (giu lien tuc or exceed sau) → close */
  close: boolean;
  /** state new need luu (null = xoa) */
  next: SlPending | null;
}

/**
 * Mot buoc may trang thai confirm SL — goi each nhip watcher (mac dinh 20s).
 *  • crossNow = gia DANG nam outside SL phia bat loi.
 *  • deepBreach = exceed sau hon SL_DEEP_FRAC × slPct — lo that, not cho.
 *  • confirmTicks ≤ 0 → tat confirm: hanh vi old, cham is close ngay.
 *  • pending of LENH KHAC (change vi the) → dem lai tu dau.
 * Wick 1 nhip (crossNow roi het) → next=null, not close — correct muc tieu.
 */
export function slConfirmStep(
  pending: SlPending | null,
  tradeId: string,
  now: number,
  crossNow: boolean,
  deepBreach: boolean,
  confirmTicks: number,
  tickMs = 20_000,
): SlConfirmStep {
  if (!crossNow) return { close: false, next: null };
  if (deepBreach) return { close: true, next: null };
  if (confirmTicks <= 0) return { close: true, next: null };
  if (confirmTicks === 1) return { close: true, next: null }; // 1 nhip = cham is close (hanh vi old)
  const fresh: SlPending = { id: tradeId, since: now, price: 0 };
  const p = pending && pending.id === tradeId ? pending : fresh;
  // confirmTicks = so lan do LIEN TIEP thay exceed (lan dau write pending is lan 1):
  // lan thu N xay exit when elapsed ≥ (N−1)×tickMs — N=2 → lan do thu 2 (20s after) close
  if (now - p.since >= (confirmTicks - 1) * tickMs) return { close: true, next: null };
  return { close: false, next: p };
}

// ─── 2 · Runner — BE/trail hit, ratchet lock profit, TP2 ────────────────────────

/** Phia thuan current of trade, % GIA (not nhan don bay). */
export function movePct1x(side: string, entry: number, price: number): number {
  if (!entry || !price) return 0;
  return side === "SHORT" ? ((entry - price) / entry) * 100 : ((price - entry) / entry) * 100;
}

/**
 * Trail/BE stop hit — dung in runner phase (SAU TP1): stop not con is
 * slPct below entry that is muc KHOA LOI above entry (trailPct ≥ 0):
 *   LONG : hit when price ≤ entry × (1 + trailPct/100)
 *   SHORT: hit when price ≥ entry × (1 − trailPct/100)
 * trailPct = 0 chinh is breakeven. Dong voi exitKind "trail".
 */
export function trailHit(side: string, price: number, entry: number, trailPct: number): boolean {
  if (!entry || !price) return false;
  const t = Math.max(0, trailPct);
  return side === "SHORT" ? price >= entry * (1 - t / 100) : price <= entry * (1 + t / 100);
}

/**
 * Ratchet lock profit — CHI TANG: candidate = quang di thuan lan this × lock
 * (mac dinh khoa 50% excursion). Gia tut → giu nguyen muc already khoa. Round 3 so
 * le (0.001% gia ≈ du min cho moi cap).
 */
export function trailRatchet(cur: number, move1x: number, lock: number): number {
  const candidate = Math.max(0, move1x) * Math.min(1, Math.max(0, lock));
  return Math.round(Math.max(cur, candidate) * 1000) / 1000;
}
/** Runner trail = ROI runner - 2% (gross). move1x = price move % tu entry. Tra ve trailPct (price %). */
export function runnerTrailPct(move1x: number, leverage: number, givebackRoi = 2): number {
  if (!leverage || leverage <= 0) return 0;
  const candidate = Math.max(0, move1x) - givebackRoi / leverage;
  return Math.round(Math.max(0, candidate) * 1000) / 1000;
}
/** Floor trailPct (price %) de tong trade >= 3% NET: total = share*p1Net + (1-share)*(trailPct*lev - fee). */
export function runnerTrailFloor(p1Net: number, share: number, leverage: number, feeRoiVal: number): number {
  const rest = 1 - share;
  if (!leverage || rest <= 0) return 0;
  const need = (3 - share * p1Net + rest * feeRoiVal) / (rest * leverage);
  return Math.round(Math.max(0, need) * 1000) / 1000;
}

/** TP2 — TP open rong of runner (price move %): tpPct × runnerTpMult, min = tp1. */
export function runnerTp2(tpPct: number, tpMult: number): number {
  return Math.round(Math.max(tpPct, tpPct * Math.max(1, tpMult)) * 1000) / 1000;
}

export interface Tp1Plan {
  /** phan CHOT tai TP1, 0..1 (runnerSharePct/100) */
  share: number;
  /** ROI% banked luc TP1 (= tpPct × leverage) */
  p1Pct: number;
  /** TP open rong of runner (price move %) */
  tp2Pct: number;
}

/**
 * Quyet dinh TP1 has chuyen runner not:
 *  • runnerOn bat + share hop le (0 < share < 1)
 *  • KHONG chay when already DCA (dcaCount > 0): avg already doi, stake already nhan doi —
 *    uu tien chot toan bo nhu old, not phuc tap them.
 * p1Pct compute tu muc TP HIEN TAI of trade (slTpHit already xac nhan cham).
 */
export function tp1Plan(cfg: { runnerOn: boolean; runnerSharePct: number; runnerTpMult: number }, tpPct: number, leverage: number, dcaCount: number): Tp1Plan | null {
  if (!cfg.runnerOn || dcaCount > 0) return null;
  const share = cfg.runnerSharePct / 100;
  if (!(share > 0 && share < 1)) return null;
  return { share, p1Pct: Math.round(tpPct * leverage * 100) / 100, tp2Pct: runnerTp2(tpPct, cfg.runnerTpMult) };
}

// ─── 3 · Combine close — hop most phan already bank voi phan runner when close ──────

/**
 * ROI tong of trade has TP1 partial:
 *   total = share × p1Pct + (1 − share) × remPnl
 * share/p1Pct null → tra nguyen remPnl (trade thuong). Round 2 so le.
 */
export function combineClosePnl(p1Pct: number | null | undefined, p1Share: number | null | undefined, remPnl: number): number {
  if (p1Pct == null || p1Share == null || p1Share <= 0) return Math.round(remPnl * 100) / 100;
  const share = p1Share > 1 ? Math.min(1, p1Share / 100) : Math.min(1, Math.max(0, p1Share)); // chuan hoa: DB 0..1, cu 0..100
  const total = share * p1Pct + (1 - share) * remPnl;
  return Math.round(total * 100) / 100;
}
