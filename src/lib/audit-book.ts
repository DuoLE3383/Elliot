// ─── Audit-book — RÀ LẠI SỔ DRY-RUN, tính lại ROI từng lệnh đã đóng ───────────
//
// Bối cảnh (0.2.87): lịch sử dry-run là TÍCH của nhiều phiên bản công thức —
// trước 0.2.77 ROI gross (không phí), thanh lý có lúc không ép −100, DCA ghi
// entry bằng trung bình cộng (sai — bù cùng notional phải là trung bình điều
// hoà, sửa cùng bản này). Sổ vì thế trộn lẫn các lệnh tính theo "luật cũ" với
// lệnh tính theo "luật mới": thống kê win rate — nhất là phía SHORT, vốn hay
// đi kèm bù DCA — không còn phản ánh đúng hiệu quả thật.
//
// Công cụ này KHÔNG đổi luật: nó áp ĐÚNG công thức chốt hiện hành (0.2.77+,
// một nguồn với closeTradeDirect + PATCH /api/autotrade close) lên cặp
// (entryPrice, exitPrice, leverage, exitKind) ĐÃ LƯU của từng lệnh, rồi:
//   • audit  — liệt kê mọi dòng lệch (stored ≠ recomputed) + thống kê
//              LONG/SHORT tách biệt trước & sau khi chuẩn hoá;
//   • repair — ghi ROI đúng + TÍNH LẠI CHUỖI VỐN (capitalBefore/After chạy
//              lại theo thời gian, stake% × ROI) — sửa một dòng mà không
//              tái lập chuỗi vốn là book vẫn sai về equity.
//
// Thuần (không IO) — API route đọc DB rồi truyền vào; test chạy trực tiếp.

import { feeRoi, feeRoiExact, clampStake } from "./params";
import { fetchKlinesDirect } from "./klines-direct";
import { combineClosePnl } from "./trade-mgmt";

// ─── Kiểu đầu vào — struct tối thiểu, ăn khớp với AutoTradeRow ────────────────

export interface AuditTradeRow {
  id: string;
  side: string;
  status: string;
  entryPrice: number;
  exitPrice: number | null;
  leverage: number;
  stakePct: number | null;
  exitKind: string | null;
  pnlPct: number | null;
  p1Pct?: number | null;
  p1Share?: number | null;
  stakeAmt?: number | null; // H8/M7 — margin khoá lúc mở (single ledger)
  capitalBefore: number | null;
  capitalAfter: number | null;
  createdAt: string | Date;
  /** engine ghi lúc MỞ lệnh (0.3.55) — thiếu thì fallback createdAt */
  entryTime?: string | Date | null;
  /** engine ghi lúc ĐÓNG lệnh (0.3.55) — thiếu thì fallback createdAt */
  exitTime?: string | Date | null;
}

export interface AuditRowIssue {
  id: string;
  kind?: "pnl" | "stake";
  side: string;
  symbol?: string;
  interval?: string;
  exitKind: string | null;
  stored: number;
  expected: number;
  diff: number;
}

export interface AuditSideStat {
  side: "LONG" | "SHORT";
  closed: number;
  wins: number;
  winRate: number;
  netPnl: number;
  /** số lệnh của phía này bị tính sai theo công thức hiện hành */
  mismatched: number;
}

export interface AuditReport {
  total: number;
  closed: number;
  checked: number;
  ok: number;
  issues: AuditRowIssue[];
  /** thống kê theo phía — trước (book lưu) và sau (chuẩn hoá công thức hiện hành) */
  sides: { before: AuditSideStat[]; after: AuditSideStat[] };
  /** tổng ROI toàn book: trước vs sau chuẩn hoá */
  netBefore: number;
  netAfter: number;
}

// ─── Công thức chốt HIỆN HÀNH — một nguồn với closeTradeDirect / PATCH close ──
// (entry/exit lấy TỪ DÒNG ĐÃ LƯU — audit không đoán lại giá vào/ra, chỉ tính
// lại ROI đúng luật từ cùng cặp giá mà book ghi.)

/** ROI % kỳ vọng của một lệnh đã đóng theo công thức hiện hành (0.2.77+):
 *  move% × đòn bẩy − phí round-trip; thanh lý (di chuyển bất lợi chạm
 *  100/lev %) ép −100; không bao giờ dưới −100.
 *  0.2.88 — VÁ BUG ĐẢO DẤU: trước đây `adverse = -movePct` cho SHORT khiến
 *  điều kiện `adverse <= -(100/lev)` bắn vào lệnh SHORT THẮNG lớn (move ≥
 *  100/lev %) thay vì lệnh THUA đến hạn thanh lý — một SHORT ×5 thắng ≥20%
 *  giá bị ghi −100 liều mạng. Giờ dùng thẳng movePct ≤ −(100/lev), một nguồn
 *  với liquidationHit() của engine (autotrade.ts) — kiểm thử hồi quy ở
 *  scripts/test-audit-book.mts chốt cả 4 góc LONG/SHORT × thắng/thua. */
export function expectedPnlPctOf(row: Pick<AuditTradeRow, "side" | "entryPrice" | "exitPrice" | "leverage" | "exitKind" | "p1Pct" | "p1Share">): number | null {
  const entry = row.entryPrice;
  const exit = row.exitPrice;
  const lev = row.leverage;
  if (!entry || !exit || !(lev > 0)) return null;
  const movePct = row.side === "SHORT" ? ((entry - exit) / entry) * 100 : ((exit - entry) / entry) * 100;
  let rem = Math.round((movePct * lev - feeRoiExact(lev, entry, exit)) * 100) / 100; // fee exact Binance: notional exit/entry
  if (lev > 1 && movePct <= -(100 / lev)) rem = -100;
  else if (rem < -100) rem = -100;
  // FIX 0.3.x — lệnh Runner đã bank TP1: tổng = combine(p1, rem), không phải rem trần.
  // Đây là lý do XAUT/NEAR/ATOM lưu pnlPct = rem (thiếu phần bank) mà Audit cũ vẫn báo clean.
  return combineClosePnl(row.p1Pct ?? null, row.p1Share ?? null, rem);
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Đợt kiểm tra — trả báo cáo đầy đủ, KHÔNG đụng DB. */
export function auditBook(trades: AuditTradeRow[]): AuditReport {
  const closed = trades.filter((t) => t.status === "closed" && t.exitPrice != null && t.entryPrice > 0);
  const issues: AuditRowIssue[] = [];
  let ok = 0;
  for (const t of closed) {
    const expected = expectedPnlPctOf(t);
    if (expected == null) continue;
    const stored = t.pnlPct ?? 0;
    const pnlBad = Math.abs(stored - expected) > 0.005;
    const storedStake = t.stakePct ?? 10;
    const expectedStake = clampStake(storedStake);
    const stakeBad = Math.abs(storedStake - expectedStake) > 0.005;
    if (!pnlBad && !stakeBad) {
      ok += 1;
      continue;
    }
    if (pnlBad) {
      issues.push({
        id: t.id,
        kind: "pnl",
        side: t.side === "SHORT" ? "SHORT" : "LONG",
        symbol: (t as { symbol?: string }).symbol,
        interval: (t as { interval?: string }).interval,
        exitKind: t.exitKind ?? null,
        stored: round2(stored),
        expected,
        diff: round2(expected - stored),
      });
    }
    if (stakeBad) {
      issues.push({
        id: t.id,
        kind: "stake",
        side: t.side === "SHORT" ? "SHORT" : "LONG",
        symbol: (t as { symbol?: string }).symbol,
        interval: (t as { interval?: string }).interval,
        exitKind: t.exitKind ?? null,
        stored: round2(storedStake),
        expected: expectedStake,
        diff: round2(expectedStake - storedStake),
      });
    }
  }
  return {
    total: trades.length,
    closed: closed.length,
    checked: closed.length,
    ok,
    issues,
    sides: { before: sideStats(trades, false), after: sideStats(trades, true) },
    netBefore: round2(closed.reduce((a, t) => a + (t.pnlPct ?? 0), 0)),
    netAfter: round2(closed.reduce((a, t) => a + (expectedPnlPctOf(t) ?? t.pnlPct ?? 0), 0)),
  };
}

/** Thống kê theo phía — `fixed` = false dùng ROI đang lưu, true dùng ROI chuẩn. */
function sideStats(trades: AuditTradeRow[], fixed: boolean): AuditSideStat[] {
  const out: AuditSideStat[] = [];
  for (const side of ["LONG", "SHORT"] as const) {
    const rows = trades.filter((t) => t.status === "closed" && t.side === side && t.exitPrice != null && t.entryPrice > 0);
    const wins = rows.filter((t) => ((fixed ? expectedPnlPctOf(t) : t.pnlPct) ?? 0) > 0).length;
    const net = rows.reduce((a, t) => a + ((fixed ? expectedPnlPctOf(t) : t.pnlPct) ?? 0), 0);
    const mismatched = rows.filter((t) => {
      const e = expectedPnlPctOf(t);
      const pnlBad = e != null && Math.abs((t.pnlPct ?? 0) - e) > 0.005;
      const stakeBad = Math.abs((t.stakePct ?? 10) - clampStake(t.stakePct ?? 10)) > 0.005;
      return pnlBad || stakeBad;
    }).length;
    out.push({
      side,
      closed: rows.length,
      wins,
      winRate: rows.length ? Math.round((wins / rows.length) * 1000) / 10 : 0,
      netPnl: round2(net),
      mismatched,
    });
  }
  return out;
}

// ─── Repair — sửa ROI + tái lập CHUỖI VỐN theo thời gian ─────────────────────

export interface RepairUpdate {
  stakePct?: number;
  id: string;
  /** ROI đã chuẩn hoá (chỉ xuất hiện khi khác số đang lưu) */
  pnlPct?: number;
  capitalBefore?: number;
  capitalAfter?: number;
}

export interface RepairPlan {
  updates: RepairUpdate[];
  /** số dòng thực sự thay đổi ROI */
  pnlFixed: number;
  /** số dòng bị dán lại mốc vốn (chuỗi vốn chạy lại) */
  capitalRefixed: number;
  /** vốn cuối chuỗi sau repair */
  finalCapital: number | null;
  /** book có >1 lệnh mở — lệnh MỞ bị bỏ qua (không dán lại capitalBefore):
   *  chuỗi vốn chỉ biết mốc tại thời điểm createdAt, ≥2 lệnh mở cùng kẹp
   *  giữa hai lần close thì không có cách gán đúng cho cả hai — re-anchor
   *  loại này sẽ làm méo margin/stake% đang chạy (guard V3). */
  opensSkipped: number;
}

/**
 * Lập kế hoạch sửa toàn book — 0.3.55 RE-ANCHOR theo bất biến CAPITAL-AT-OPEN.
 *
 * Bản ≤0.3.54 nối chuỗi TUẦN TỰ theo createdAt (cb kế thừa ca lệnh trước) —
 * đúng cho book tuần tự thuần, nhưng SAI bản chất cho book chồng vị thế (nhiều
 * lệnh chạy song song): cb của một lệnh là VỐN TẠI THỜI ĐIỂM MỞ (= base + Σ
 * pnl đã chốt trước lúc mở), không phải ca của lệnh close liền trước trong
 * thứ tự createdAt. Chạy repair cũ trên book chồng vị thế là dán sai cb cả hai
 * chiều + ghi lại delta sai — equity vẫn tự hợp lệ (ΣΔ không mất) nhưng từng mốc
 * vốn méo, audit báo "đứt" ồ ạt (46 dòng trên book B thật).
 *
 * Luật 0.3.55 (một nguồn với detector audit-capital-sync + engine ghi cb):
 *   • settle = lệnh đóng đủ dữ liệu, sắp theo thời điểm ĐÓNG (exitTime);
 *   • mốc neo = base ví (wallet-aware) > capitalBefore settle sớm nhất > 1000;
 *   • quét theo thời điểm MỞ tăng dần: cb = anchor + Σ delta các settle đã
 *     chốt với exitTime ≤ entryTime +2s (cửa book cùng tick đóng→mở);
 *   • delta = cb × stake% × ROI% (ROI chuẩn hiện hành), ca = cb + delta, bottom 0;
 *   • lệnh MỞ: chỉ dán cb khi book có ≤1 lệnh mở — ≥2 lệnh mở thì bỏ qua hết
 *     (guard V3, opensSkipped>0) để không méo margin/stake% đang chạy.
 * Chạy hai lần liền cho ra cùng kết quả (idempotent) — lần hai 0 cập nhật.
 */
export function repairBook(trades: AuditTradeRow[], base?: number): RepairPlan {
  const openCount = trades.filter((t) => t.status !== "closed").length;
  const isSettle = (t: AuditTradeRow): boolean =>
    t.status === "closed" && t.exitPrice != null && t.entryPrice > 0;
  const tEn = (t: AuditTradeRow): number => +(new Date(t.entryTime ?? t.createdAt));
  const tEx = (t: AuditTradeRow): number => +(new Date(t.exitTime ?? t.createdAt));
  const storedDelta = (t: AuditTradeRow): number | null =>
    t.capitalAfter != null && t.capitalBefore != null ? round2(t.capitalAfter - t.capitalBefore) : null;

  // settle: mọi lệnh đóng đủ dữ liệu, sắp theo thời điểm ĐÓNG — trật tự tiền
  // thật vào ví, KHÔNG phải createdAt (lệnh mở trước có thể đóng sau).
  const settle = trades.filter(isSettle).sort((a, b) => tEx(a) - tEx(b));
  // mốc neo: base ví (wallet-aware) > capitalBefore của settle sớm nhất > 1000
  const anchor =
    base != null && base > 0
      ? base
      : settle.length > 0
        ? settle[0].capitalBefore ?? 1000
        : 1000;

  // ROI chuẩn hiện hành của từng settle — cũng là ROI sẽ được ghi nếu lệch
  const pnlOf = new Map<string, number>();
  for (const s of settle) pnlOf.set(s.id, expectedPnlPctOf(s) ?? s.pnlPct ?? 0);

  const deltaAt = new Map<string, number>(); // delta chuẩn của settle đã quét
  const updates = new Map<string, RepairUpdate>();
  let sweep = 0;
  let pnlFixed = 0;
  let capitalRefixed = 0;
  let finalCapital: number | null = null;

  const chron = [...trades].sort((a, b) => tEn(a) - tEn(b));
  // Chuoi von: von truoc khi mo = anchor + tong delta cua cac settle da chot truoc gio mo
  const settledDeltaBefore = (t: AuditTradeRow): number => {
    let sum = 0;
    for (const s of settle) {
      if (s.id === t.id) continue;
      if (tEx(s) <= tEn(t) + 2000) sum += round2(((s.stakeAmt ?? 0) * ((pnlOf.get(s.id) ?? s.pnlPct ?? 0) / 100)) * 100) / 100;
    }
    return sum;
  };
  for (const t of chron) {
    // nạp mọi settle đã CHỐT trước lúc MỞ lệnh này (+2s cho đóng/mở cùng tick)
    while (sweep < settle.length && tEx(settle[sweep]) <= tEn(t) + 2_000) {
      const s = settle[sweep];
      if (s.id === t.id) break; // lệnh không tự chốt vào vốn lúc MỞ chính nó
      sweep += 1;
    }
    const u: RepairUpdate = { id: t.id };
    if (isSettle(t)) {
      // M7 fix — KHÔNG còn viết capitalBefore/capitalAfter: chuỗi vốn đã chết
      // sau migration single ledger, caller cũng bỏ 2 spread này. Repair chỉ
      // ghi pnlPct + stakePct (hai thứ còn có nghĩa); capitalRefixed luôn 0 —
      // toast/log không còn nói dối "đã dán lại N mốc vốn".
      const pnl = pnlOf.get(t.id) ?? t.pnlPct ?? 0;
      if (Math.abs((t.pnlPct ?? 0) - pnl) > 0.005) {
        u.pnlPct = pnl;
        pnlFixed += 1;
      }
      const stake = clampStake(t.stakePct ?? 10);
      if (stake !== (t.stakePct ?? 10)) u.stakePct = stake;
      // delta báo cáo theo single ledger: stakeAmt × pnl/100 (chuỗi cb×stake×pnl
      // chỉ đúng khi stake tính trên vốn-dòng — không còn đúng sau migration)
      const delta = round2(((t.stakeAmt ?? 0) * (pnl / 100)) * 100) / 100;
      deltaAt.set(t.id, delta);
      // Ghi lai chuoi von de statLines/Balance doc dung, khong phai de settle lai
      const capBefore = round2(anchor + settledDeltaBefore(t));
      const capAfter = round2(capBefore + delta);
      if ((t.capitalBefore ?? null) !== capBefore) { u.capitalBefore = capBefore; capitalRefixed += 1; }
      if ((t.capitalAfter ?? null) !== capAfter) { u.capitalAfter = capAfter; }
      // finalCapital set after loop as wallet
    } else {
      // lệnh MỞ (hoặc closed thiếu exitPrice): không có delta riêng — không ghi
      // gì vào vốn (H8/M7). Vẫn kiểm stakePct lệch envelope để sửa.
      const isOpen = t.status !== "closed";
      if (isOpen && openCount > 1) continue;
      const stake = clampStake(t.stakePct ?? 10);
      if (stake !== (t.stakePct ?? 10)) u.stakePct = stake;
    }
    if (Object.keys(u).length > 1) updates.set(t.id, u);
  }
  let sumDelta = 0;
  for (const d of deltaAt.values()) sumDelta += d;
  finalCapital = round2(anchor + sumDelta);
  return { updates: [...updates.values()], pnlFixed, capitalRefixed, finalCapital, opensSkipped: openCount > 1 ? openCount : 0 };
}


// Entry close audit 0.4.2
// English only from here on. This check is separate from auditBook.
// auditBook verifies stored ROI from stored entry and exit. It never
// re-derives prices. auditEntryClose verifies entryPrice against the
// closed candle close at entryTime. A ticker entry drifts from close.
// A 0.4.2 entry must equal closed close. Flag when abs diff exceeds 0.5 pct.
// No history rewrite. This is a read-only report.

export interface EntryCloseRow {
  id: string;
  symbol: string;
  interval: string;
  entryPrice: number;
  entryTime: string | Date | number | null;
  createdAt: string | Date;
}

export interface EntryCloseIssue {
  id: string;
  symbol: string;
  interval: string;
  entryPrice: number;
  closePrice: number;
  diffPct: number;
  label: string;
  flagged: boolean;
}

export interface EntryCloseReport {
  total: number;
  checked: number;
  closeCount: number;
  tickerCount: number;
  flaggedCount: number;
  avgAbsDiff: number;
  maxAbsDiff: number;
  issues: Array<EntryCloseIssue>;
}

function tfMinOf(interval: string): number {
  if (interval === "1m") return 1;
  if (interval === "5m") return 5;
  if (interval === "15m") return 15;
  if (interval === "30m") return 30;
  if (interval === "1h") return 60;
  if (interval === "4h") return 240;
  if (interval === "1d") return 1440;
  if (interval === "1w") return 10080;
  return 15;
}

function entryMsOf(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw);
  if (s.trim() === "") return 0;
  const asNum = Number(s);
  if (Number.isFinite(asNum) && s.includes("-") === false && s.includes("/") === false && s.includes(":") === false) return asNum;
  const d = new Date(s).getTime();
  return Number.isFinite(d) ? d : 0;
}

export async function closedCloseAt(symbol: string, interval: string, entryMs: number): Promise<number> {
  try {
    const tfMin = tfMinOf(interval);
    const curStart = entryMs - entryMs % (tfMin * 60000);
    const closedEnd = curStart - 1;
    const kl = await fetchKlinesDirect(symbol, interval, 3, { endTime: closedEnd });
    const last = kl.at(-1);
    if (!last) return 0;
    return last.c;
  } catch {
    return 0;
  }
}

export async function auditEntryClose(trades: Array<AuditTradeRow>): Promise<EntryCloseReport> {
  const closed = trades.filter((t) => t.status === "closed" && t.entryPrice > 0);
  const issues: Array<EntryCloseIssue> = Array.of();
  let closeCount = 0;
  let tickerCount = 0;
  let flaggedCount = 0;
  let sumAbs = 0;
  let maxAbs = 0;
  for (const t of closed) {
    const asRow = t as unknown as EntryCloseRow;
    const entryMs = entryMsOf(asRow.entryTime ?? t.createdAt);
    if (!entryMs) continue;
    const sym = asRow.symbol ?? "";
    const itv = asRow.interval ?? "";
    if (!sym || !itv) continue;
    const closePrice = await closedCloseAt(sym, itv, entryMs);
    if (!closePrice) continue;
    const diffPct = (t.entryPrice - closePrice) / closePrice * 100;
    const absDiff = diffPct < 0 ? -diffPct : diffPct;
    const isClose = absDiff <= 0.001;
    const flagged = absDiff > 0.5;
    if (isClose) closeCount += 1;
    else tickerCount += 1;
    if (flagged) flaggedCount += 1;
    sumAbs += absDiff;
    if (absDiff > maxAbs) maxAbs = absDiff;
    issues.push({
      id: t.id,
      symbol: sym,
      interval: itv,
      entryPrice: t.entryPrice,
      closePrice,
      diffPct: Math.round(diffPct * 10000) / 10000,
      label: isClose ? "close" : "ticker",
      flagged,
    });
  }
  const checked = issues.length;
  return {
    total: trades.length,
    checked,
    closeCount,
    tickerCount,
    flaggedCount,
    avgAbsDiff: checked ? Math.round(sumAbs / checked * 10000) / 10000 : 0,
    maxAbsDiff: Math.round(maxAbs * 10000) / 10000,
    issues,
  };
}

