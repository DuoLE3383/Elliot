// 0.2.87 — RÀ SỔ DRY-RUN + sửa sai toán DCA + gate SHORT chọn lọc:
//   1. expectedPnlPctOf — công thức chốt hiện hành (phí round-trip, thanh lý
//      −100) tính ĐÚNG cho cả SHORT lẫn LONG (một nguồn với closeTradeDirect).
//   2. auditBook — phát hiện dòng lệch + thống kê LONG/SHORT trước/sau chuẩn hoá.
//   3. repairBook — single ledger (M7): chỉ sửa pnlPct lệch công thức + stakePct
//      lệch envelope; KHÔNG còn viết capitalBefore/After — vốn là wallet.
//   4. bestTradeableAvoid — SHORT mới cần 1−prob ≥ SHORT_PROB_MIN (0.6);
//      LONG giữ nguyên noise band; knob ≤ 0.5 tắt (đối xứng cũ).
import {
  auditBook,
  expectedPnlPctOf,
  repairBook,
  type AuditTradeRow,
} from "../src/lib/audit-book";
import { bestTradeableAvoid, type AutoTradeRow, type ScanRow } from "../src/lib/autotrade";

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ""}`);
  }
};

// ─── 1 · expectedPnlPctOf — SHORT/LONG đối xứng phép toán, lệch dấu ──────────
check("SHORT thắng: entry 100 → exit 97 @×10 = +29% ROI (30 − 1 phí)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 97, leverage: 10, exitKind: "tp" }) === 29);
check("LONG thắng: entry 100 → exit 103 @×10 = +29% ROI", expectedPnlPctOf({ side: "LONG", entryPrice: 100, exitPrice: 103, leverage: 10, exitKind: "tp" }) === 29);
check("SHORT thua: entry 100 → exit 103 @×10 = −31% ROI (−30 − 1 phí)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 103, leverage: 10, exitKind: "sl" }) === -31);
check("LONG thua: entry 100 → exit 97 @×10 = −31% ROI", expectedPnlPctOf({ side: "LONG", entryPrice: 100, exitPrice: 97, leverage: 10, exitKind: "sl" }) === -31);
check("SHORT thanh lý: entry 100 → exit 111 @×10 (−11% ≥ 10%) → −100", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 111, leverage: 10, exitKind: "sl" }) === -100);
check("LONG thanh lý: entry 100 → exit 89 @×10 → −100", expectedPnlPctOf({ side: "LONG", entryPrice: 100, exitPrice: 89, leverage: 10, exitKind: "sl" }) === -100);
check("×1 đứng im: −0.1% (phí round-trip)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 100, leverage: 1, exitKind: "manual" }) === -0.1);
check("thiếu exit → null (không đoán)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: null, leverage: 10, exitKind: null }) === null);

// ─── 1b · HỒI QUY 0.2.88 — bug đảo dấu thanh lý phía SHORT ───────────────────
// Trước 0.2.88: `adverse = -movePct` cho SHORT khiến điều kiện
// `adverse <= -(100/lev)` bắn vào lệnh SHORT THẮNG lớn (move ≥ 100/lev %)
// thay vì lệnh thua — SHORT ×5 thắng 20% giá bị ghi −100 liều mạng.
check("[0.2.88] SHORT thắng 20% giá ×5 (100→80) = +99.5, KHÔNG phải −100", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 80, leverage: 5, exitKind: "tp" }) === 99.5);
check("[0.2.88] SHORT thắng 10% giá ×10 (100→90) = +99, KHÔNG phải −100", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 90, leverage: 10, exitKind: "tp" }) === 99);
check("[0.2.88] SHORT thắng 25% giá ×5 = +124.5 (thắng quá 100% ROI là hợp lệ)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 75, leverage: 5, exitKind: "tp" }) === 124.5);
check("[0.2.88] LONG thắng 20% giá ×5 = +99.5 (đối xứng giữ nguyên)", expectedPnlPctOf({ side: "LONG", entryPrice: 100, exitPrice: 120, leverage: 5, exitKind: "tp" }) === 99.5);
check("[0.2.88] SHORT thua 20% giá ×5 (100→120) → −100 (đúng ranh giới thanh lý)", expectedPnlPctOf({ side: "SHORT", entryPrice: 100, exitPrice: 120, leverage: 5, exitKind: "liq" }) === -100);
check("[0.2.88] LONG thua 20% giá ×5 (100→80) → −100 (đúng ranh giới thanh lý)", expectedPnlPctOf({ side: "LONG", entryPrice: 100, exitPrice: 80, leverage: 5, exitKind: "liq" }) === -100);

// ─── 2 · auditBook — bắt dòng lệch + thống kê theo phía (single ledger) ──────
// Sổ mô phỏng lịch sử thật: stakePct nằm trong envelope [0.5..RISK_MAX_STAKE]
// cho hàng "sạch"; lệch ROI do công thức cũ (thiếu phí / thanh lý chưa ép −100).
// stakeAmt là margin khoá lúc mở — nguồn delta vốn duy nhất sau single ledger.
const rows: AuditTradeRow[] = [
  { id: "l1", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 103, leverage: 10, stakePct: 10, exitKind: "tp", pnlPct: 29, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-01T00:00:00Z", entryTime: "2026-01-01T00:00:00Z", exitTime: "2026-01-01T04:00:00Z" },
  { id: "s1", side: "SHORT", status: "closed", entryPrice: 100, exitPrice: 97, leverage: 10, stakePct: 10, exitKind: "tp", pnlPct: 30, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-02T00:00:00Z", entryTime: "2026-01-02T00:00:00Z", exitTime: "2026-01-02T04:00:00Z" }, // gross cũ — thiếu phí
  { id: "s2", side: "SHORT", status: "closed", entryPrice: 100, exitPrice: 111, leverage: 10, stakePct: 10, exitKind: "sl", pnlPct: -110, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-03T00:00:00Z", entryTime: "2026-01-03T00:00:00Z", exitTime: "2026-01-03T04:00:00Z" }, // thanh lý không ép −100
  { id: "o1", side: "LONG", status: "open", entryPrice: 100, exitPrice: null, leverage: 10, stakePct: 10, exitKind: null, pnlPct: null, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-04T00:00:00Z", entryTime: "2026-01-04T00:00:00Z" }, // lệnh mở — repair không đụng (≤1 lệnh mở)
];
const rep = auditBook(rows);
check("audit: 2 dòng lệch / 3 lệnh closed", rep.issues.length === 2 && rep.closed === 3, JSON.stringify(rep.issues));
check("audit: 1 lệnh sạch (l1)", rep.ok === 1);
check("audit: cả 2 lệch thuộc SHORT", rep.issues.every((x) => x.side === "SHORT"));
check("audit: net trước −51 (29+30−110)", rep.netBefore === -51, `got ${rep.netBefore}`);
check("audit: net sau −42 (29+29−100)", rep.netAfter === -42, `got ${rep.netAfter}`);
check("audit: trước chuẩn hoá SHORT WR 50%", rep.sides.before.find((s) => s.side === "SHORT")?.winRate === 50);
check("audit: sau chuẩn hoá SHORT WR 50%", rep.sides.after.find((s) => s.side === "SHORT")?.winRate === 50);
check("audit: SHORT mismatched = 2", rep.sides.after.find((s) => s.side === "SHORT")?.mismatched === 2);
check("audit: LONG mismatched = 0", rep.sides.after.find((s) => s.side === "LONG")?.mismatched === 0);

// ─── 2b · stake-envelope — stakePct ngoài envelope bị bắt riêng kind "stake" ─
const stakeRows: AuditTradeRow[] = [
  { id: "x1", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 103, leverage: 10, stakePct: 100, exitKind: "tp", pnlPct: 29, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-05T00:00:00Z", entryTime: "2026-01-05T00:00:00Z", exitTime: "2026-01-05T04:00:00Z" },
];
const repStake = auditBook(stakeRows);
check("stake-envelope: đúng 1 issue, kind = stake", repStake.issues.length === 1 && repStake.issues[0]?.kind === "stake", JSON.stringify(repStake.issues));
check("stake-envelope: stakePct 100 → envelope 50 (RISK_MAX_STAKE)", repStake.issues[0]?.stored === 100 && repStake.issues[0]?.expected === 50, JSON.stringify(repStake.issues[0]));

// ─── 3 · repairBook M7 — single ledger: chỉ sửa ROI + stakePct, KHÔNG đụng vốn
// delta vốn báo cáo = stakeAmt × pnl% (margin khoá lúc mở), anchor = base ví.
const plan = repairBook(rows);
const byId = Object.fromEntries(plan.updates.map((u) => [u.id, u]));
check("repair: s1 ROI 30 → 29", byId.s1?.pnlPct === 29);
check("repair: s2 ROI −110 → −100 (thanh lý)", byId.s2?.pnlPct === -100);
check("repair: pnlFixed = 2", plan.pnlFixed === 2);
check("repair: KHÔNG viết capitalBefore/After (M7)", byId.s1?.capitalAfter === undefined && byId.s2?.capitalBefore === undefined && byId.o1 === undefined, JSON.stringify(plan.updates));
check("repair: capitalRefixed = 0 luôn (chuỗi vốn đã chết)", plan.capitalRefixed === 0, `got ${plan.capitalRefixed}`);
// anchor 1000 (capitalBefore null → fallback) + Σ stakeAmt×pnl% = 100×29 + 100×29 + 100×(−100) /100
check("repair: vốn cuối = 958 (1000 + Σ stakeAmt×pnl%)", plan.finalCapital === 958, `got ${plan.finalCapital}`);
check("repair: ≤1 lệnh mở → opensSkipped = 0", plan.opensSkipped === 0, `got ${plan.opensSkipped}`);

// ─── 3b · IDEMPOTENT — chạy repair hai lần: lần hai phải 0 cập nhật ──────────
const repaired = rows.map((r) => {
  const u = byId[r.id];
  return u ? { ...r, pnlPct: u.pnlPct ?? r.pnlPct, stakePct: u.stakePct ?? r.stakePct } : r;
});
const plan2 = repairBook(repaired);
check("idempotent: lần 2 — 0 cập nhật", plan2.updates.length === 0, JSON.stringify(plan2.updates));
check("idempotent: lần 2 — 0 ROI sửa, 0 mốc dán lại", plan2.pnlFixed === 0 && plan2.capitalRefixed === 0);
check("idempotent: lần 2 — vốn cuối giữ 958", plan2.finalCapital === 958, `got ${plan2.finalCapital}`);
check("idempotent: lần 2 — opensSkipped = 0", plan2.opensSkipped === 0, `got ${plan2.opensSkipped}`);

// ─── 3c · SỔ CHỒNG VỊ THẾ ĐÚNG LUẬT — repair chỉ sửa lệch, vốn là wallet ────
// stored ROI khớp công thức + stakePct trong envelope → 0 cập nhật. Vốn cuối
// = anchor + Σ stakeAmt×pnl% theo thời điểm đóng (không nối chuỗi cb/ca).
const Th = (h: number): string => `2026-02-01T0${h}:00:00Z`;
const overlap: AuditTradeRow[] = [
  { id: "oa", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 101.1, leverage: 10, stakePct: 10, exitKind: "tp", pnlPct: 10, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: Th(0), entryTime: Th(0), exitTime: Th(4) },
  { id: "ob", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 100.6, leverage: 10, stakePct: 20, exitKind: "tp", pnlPct: 5, stakeAmt: 200, capitalBefore: null, capitalAfter: null, createdAt: Th(1), entryTime: Th(1), exitTime: Th(6) },
  { id: "oc", side: "SHORT", status: "closed", entryPrice: 100, exitPrice: 100.4, leverage: 10, stakePct: 10, exitKind: "sl", pnlPct: -5, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: Th(5), entryTime: Th(5), exitTime: Th(8) },
  { id: "od", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 99.6, leverage: 10, stakePct: 20, exitKind: "sl", pnlPct: -5, stakeAmt: 200, capitalBefore: null, capitalAfter: null, createdAt: Th(7), entryTime: Th(7), exitTime: Th(9) },
];
const planOv = repairBook(overlap);
check("overlap đúng luật: 0 cập nhật (ROI ↔ giá khớp công thức)", planOv.updates.length === 0, JSON.stringify(planOv.updates));
check("overlap đúng luật: pnlFixed = 0", planOv.pnlFixed === 0);
// 1000 + (100×10 + 200×5 + 100×(−5) + 200×(−5))/100 = 1000 + (10+10−5−10) = 1005
check("overlap đúng luật: vốn cuối = 1005 (Σ stakeAmt×pnl%)", planOv.finalCapital === 1005, `got ${planOv.finalCapital}`);
check("overlap đúng luật: opensSkipped = 0 (không có lệnh mở)", planOv.opensSkipped === 0, `got ${planOv.opensSkipped}`);

// ─── 3d · Guard V3 — ≥2 lệnh mở: lệnh MỞ bị bỏ qua hoàn toàn ─────────────────
// Hai lệnh mở cùng lúc: repair không đụng lệnh mở (stake đang chạy, margin đã
// khoá); lệnh closed sạch cũng không sinh update → plan rỗng.
const multiRows: AuditTradeRow[] = [
  { id: "c1", side: "LONG", status: "closed", entryPrice: 100, exitPrice: 103, leverage: 10, stakePct: 10, exitKind: "tp", pnlPct: 29, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-01T00:00:00Z", entryTime: "2026-01-01T00:00:00Z", exitTime: "2026-01-01T04:00:00Z" },
  { id: "o1", side: "LONG", status: "open", entryPrice: 100, exitPrice: null, leverage: 10, stakePct: 10, exitKind: null, pnlPct: null, stakeAmt: 100, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-02T00:00:00Z", entryTime: "2026-01-02T00:00:00Z" },
  { id: "o2", side: "SHORT", status: "open", entryPrice: 50, exitPrice: null, leverage: 5, stakePct: 10, exitKind: null, pnlPct: null, stakeAmt: 50, capitalBefore: null, capitalAfter: null, createdAt: "2026-01-03T00:00:00Z", entryTime: "2026-01-03T00:00:00Z" },
];
const planMulti = repairBook(multiRows);
const byIdMulti = Object.fromEntries(planMulti.updates.map((u) => [u.id, u]));
check("guard V3: 2 lệnh mở → opensSkipped = 2", planMulti.opensSkipped === 2, `got ${planMulti.opensSkipped}`);
check("guard V3: lệnh mở KHÔNG có update nào", byIdMulti.o1 === undefined && byIdMulti.o2 === undefined, JSON.stringify(planMulti.updates));
check("guard V3: lệnh closed sạch → plan rỗng", planMulti.updates.length === 0, JSON.stringify(planMulti.updates));
check("guard V3: vốn cuối 1029 (chỉ settle chốt 100×29%)", planMulti.finalCapital === 1029, `got ${planMulti.finalCapital}`);

// ─── 3e · repair sửa stakePct lệch envelope, KHÔNG đụng ROI đúng sẵn ─────────
const planS = repairBook(stakeRows);
const byIdS = Object.fromEntries(planS.updates.map((u) => [u.id, u]));
check("repair stake: stakePct 100 → 50 (envelope)", byIdS.x1?.stakePct === 50, JSON.stringify(planS.updates));
check("repair stake: ROI đúng sẵn → pnlFixed = 0", planS.pnlFixed === 0);
check("repair stake: vốn cuối 1029 (100×29%)", planS.finalCapital === 1029, `got ${planS.finalCapital}`);

// ─── 4 · gate SHORT chọn lọc trong bestTradeableAvoid ────────────────────────
const mkRow = (o: Partial<ScanRow>): ScanRow => ({
  symbol: "TESTUSDT", interval: "15m", acc: 72, auc: 0.68, prob: 0.5, confidence: 0.2,
  bias: "LONG", slPct: 1, tpPct: 1.4, atrCoef: 1, score: 60, samples: 500, valSamples: 100,
  horizon: 5, trainedAt: Date.now(), whale: { tag: "clean", sigma: 0, z: 0, dir: 0 },
  champAuc: 0, champAcc: 0, regressed: false, ...o,
});
const noTrades: AutoTradeRow[] = [];
// SHORT prob 0.42 → toward 0.58 < 0.60 — bị chặn (trước 0.2.87 được vào)
const weakShort = mkRow({ symbol: "WSUSDT", prob: 0.42, bias: "SHORT", confidence: 0.08, score: 60 });
// SHORT prob 0.39 → toward 0.61 ≥ 0.60 — được vào
const strongShort = mkRow({ symbol: "SSUSDT", prob: 0.39, bias: "SHORT", confidence: 0.11, score: 60 });
// LONG prob 0.57 — chỉ cần vượt noise band (0.06) — giữ nguyên
const normalLong = mkRow({ symbol: "NLUSDT", prob: 0.57, bias: "LONG", confidence: 0.07, score: 60 });
const gate = bestTradeableAvoid([weakShort, strongShort, normalLong], 0.6, 70, noTrades, 0, false, 0.06, 0);
check("gate: SHORT yếu (toward 58%) bị chặn", !gate.cands.some((r) => r.symbol === "WSUSDT"));
check("gate: SHORT mạnh (toward 61%) được vào", gate.cands.some((r) => r.symbol === "SSUSDT"));
check("gate: LONG 57% vẫn được vào (noise band như cũ)", gate.cands.some((r) => r.symbol === "NLUSDT"));

console.log(`\n${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
