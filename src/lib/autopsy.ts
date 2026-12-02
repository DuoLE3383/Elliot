// ─── autopsy — giải phẫu lệnh ĐÃ ĐÓNG (cả thắng lẫn thua) ────────────────────
//
// Vòng học khép kín mà user đặt ra: "cái tôi cần là những lệnh vào thắng thua
// và hiểu tại sao thua tại sao thắng từ đó đưa ra phán đoán tốt hơn". Mỗi lệnh
// paper đóng (tp/sl/manual) sẽ:
//   1. Code tính SẴN bằng chứng từ nến thật (klines Binance) trong thời gian
//      giữ lệnh — MFE/MAE (giá từng đi thuận/bất lợi bao xa), R-multiple,
//      thời gian giữ, độ nhiễu mỗi nến so với SL. Đây là khối "path" — chuẩn
//      như checks block ở prompt duyệt lệnh: LLM KHÔNG được mâu thuẫn/bịa số.
//   2. LLM (cùng llama-server với Risk Officer) đọc entry snapshot + outcome +
//      khối path, trả về {"tag","why[]","lesson"} — tag là nhãn chế độ
//      thắng/thua (sl_too_tight, good_entry, whipsaw…), why trích field=value,
//      lesson là MỘT câu hành động cho các lệnh sau.
//   3. Kết quả lưu JSON vào cột AutoTrade.autopsy + đẩy tin Telegram.
//   4. Khi engine chuẩn bị vào lệnh mới, recentAutopsyLessons() nạp tối đa 5
//      bài gần nhất của CHÍNH cặp đó vào prompt duyệt (LlmSetup.lessons) →
//      Risk Officer phán trên hậu quả thật, không chỉ metrics train.
//
// Fail-safe: autopsy chạy fire-and-forget (không chặn cycle/watcher), lỗi
// fetch/DB/parse chỉ log, không bao giờ ảnh hưởng lệnh hay vốn.

import { db } from "./db";
import { fetchKlinesDirect } from "./klines-direct";
import { msgAutopsy } from "./tg-msgs";
import { effectiveChatId, effectiveToken, tgSendMessage } from "./telegram-store";
import { tgMuted } from "./tg-alerts";
import type { Kline } from "./types";
import {
  AUTOPSY_ON,
  LLM_MODEL_DEFAULT,
  LLM_TIMEOUT_MS,
  LLM_URL_DEFAULT,
  pval,
} from "./params";
import {
  llmEnvEndpoint,
  llmMaxTokens,
  poolPrimary,
  resolveLlmModel,
  stripThink,
  TF_MINUTES,
} from "./llm";
import { chatWithPool } from "./llm-pool";

/** telegram sẵn sàng chưa — cùng công thức engine.ts (token + chat-id effective). */
const tgReady = (): boolean => Boolean(effectiveToken().token && effectiveChatId().id);

// ─── types ────────────────────────────────────────────────────────────────────

/** Bằng chứng đường giá tính bằng code — ground truth cho LLM. */
export interface AutopsyEvidence {
  /** max favorable excursion % giá theo phía lệnh — giá từng đi thuận xa nhất */
  mfePct: number;
  /** max adverse excursion % giá theo phía lệnh — giá từng đi ngược sâu nhất */
  maePct: number;
  /** pnl ROI % / (sl% × leverage) — thắng/thua bao nhiêu lần R đã risking */
  rMultiple: number;
  /** số phút giữ lệnh */
  durMin: number;
  /** biên độ nến trung bình % giá trong thời gian giữ (đo nhiễu vs SL) */
  noisePct: number;
  /** số nến trong cửa book giữ lệnh */
  candles: number;
  /** cửa book nến có phủ tới lúc vào lệnh không (false = dữ liệu thiếu — LLM
   *  phải phán trên entry/outcome thôi) */
  covered: boolean;
  regime: string;
  /** SL price from entry +/- slPct */
  slPrice: number;
  /** adverse extreme price (min low LONG / max high SHORT) */
  maePrice: number;
  /** how far price went beyond SL in price (0 if SL never touched) */
  slOvershootPrice: number;
  /** how far price went beyond SL in % price (maePct - slPct) */
  slOvershootPct: number;
  /** overshoot as % of SL distance */
  slOvershootOfSl: number;
  /** minutes entry -> first candle touching SL (-1 if never) */
  timeToSlMin: number;
  /** MFE in first 3 candles after entry */
  earlyMfePct: number;
  /** minutes entry -> first reach 0.3x SL favorable (-1 if never) */
  timeToFavorableMin: number;
  /** forward SL tag */
  slTag: string;
  /** forward candles after exit */
  forwardCandles: number;
  /** minutes exit -> price back to entry (-1 if never) */
  timeToReversalMin: number;
  /** minutes exit -> price to TP (-1 if never) */
  timeToTpAfterSlMin: number;
}

/** JSON lưu vào AutoTrade.autopsy. */
export interface AutopsyJson {
  outcome: "win" | "loss";
  exitKind: string;
  /** nhãn 1-3 từ snake_case — chế độ thắng/thua (sl_too_tight, good_entry…) */
  tag: string;
  /** tối đa 3 lý do, mỗi lý do trích field=value */
  why: string[];
  /** MỘT câu hành động cho các lệnh sau */
  lesson: string;
  ev: AutopsyEvidence;
  ms: number;
  at: number;
  model: string;
}

/** Dữ liệu lệnh cần mổ — copy từ prisma row (Date → epoch ms) tại caller. */
export interface AutopsyTradeInput {
  id: string;
  symbol: string;
  interval: string;
  side: string; // LONG | SHORT
  entryPrice: number;
  entryTime: number; // epoch ms
  exitPrice: number;
  exitTime: number; // epoch ms
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  methodId?: string | null;
}

// ─── evidence — tính từ nến thật, không cho LLM đụng vào ─────────────────────

/**
 * MFE/MAE/nhiễu/R từ mảng nến (đã lọc cửa book giữ lệnh ở caller). Nến nạp
 * limited nên `covered` do caller quyết định (nến đầu có phủ trước entry?).
 * Giá trị % luôn kẹp dương [0, 999] — nến h/l lệch entry theo phía thuận/ngược.
 */
export function computeRegime(klines: Array<Kline>): string {
  if (klines.length < 10) return "unknown";
  const closes = klines.map((k) => k.c).filter((c) => c > 0);
  if (closes.length < 10) return "unknown";
  const avg = (a: Array<number>): number => a.reduce((s, v) => s + v, 0) / a.length;
  const last10 = closes.slice(-10);
  const prev10 = closes.slice(-20, -10);
  const sma10 = avg(last10);
  const sma20 = closes.length >= 20 ? avg(closes.slice(-20)) : avg(closes);
  const prevSma = prev10.length >= 10 ? avg(prev10) : sma10;
  const slope = prevSma > 0 ? ((sma10 - prevSma) / prevSma) * 100 : 0;
  const last = closes.at(-1) ?? 0;
  let hi = 0;
  let lo = Number.POSITIVE_INFINITY;
  for (const k of klines.slice(-20)) {
    if (k.h > hi) hi = k.h;
    if (k.l < lo) lo = k.l;
  }
  const rangePct = last > 0 ? ((hi - lo) / last) * 100 : 0;
  if (sma10 > sma20 * 1.001 && slope > 0.15) return "trend_up";
  if (sma10 < sma20 * 0.999 && slope < -0.15) return "trend_down";
  if (rangePct < 1.0) return "chop";
  return "range";
}

export function computeEvidence(klines: Kline[], input: AutopsyTradeInput): AutopsyEvidence {
  const long = input.side !== "SHORT";
  const entry = input.entryPrice > 0 ? input.entryPrice : klines[0]?.o ?? 0;
  let mfe = 0;
  let mae = 0;
  let noiseSum = 0;
  let n = 0;
  const slPctVal = input.slPct ?? 0;
  const slPrice = entry > 0 ? (long ? entry * (1 - slPctVal / 100) : entry * (1 + slPctVal / 100)) : 0;
  let maePrice = entry;
  let timeToSlMin = -1;
  let earlyMfe = 0;
  let timeToFavorableMin = -1;
  const favThreshold = slPctVal * 0.3;
  let kIdx = 0;
  for (const k of klines) {
    if (entry <= 0) break;
    // thuận = giá đi THEO PHÍA lệnh (LONG lên / SHORT xuống); bất lợi = ngược lại.
    // Lưu ý SIGN: SHORT adverse là giá VƯỢT entry lên trên → (h−entry), không
    // phải (entry−h) — bản đầu viết ngược làm MAE SHORT luôn 0 (test bắt được).
    const fav = long ? ((k.h - entry) / entry) * 100 : ((entry - k.l) / entry) * 100;
    const adv = long ? ((entry - k.l) / entry) * 100 : ((k.h - entry) / entry) * 100;
    if (fav > mfe) mfe = fav;
    if (kIdx < 3 && fav > earlyMfe) earlyMfe = fav;
    if (timeToFavorableMin < 0 && favThreshold > 0 && fav >= favThreshold) {
      timeToFavorableMin = Math.max(0, Math.round(((k.t - input.entryTime) / 60_000) * 10) / 10);
    }
    if (adv > mae) {
      mae = adv;
      maePrice = long ? k.l : k.h;
    }
    if (timeToSlMin < 0 && slPctVal > 0 && adv >= slPctVal) {
      timeToSlMin = Math.max(0, Math.round(((k.t - input.entryTime) / 60_000) * 10) / 10);
    }
    if (k.c > 0) {
      noiseSum += ((k.h - k.l) / k.c) * 100;
      n += 1;
    }
    kIdx += 1;
  }
  const clamp = (x: number): number => Math.min(999, Math.max(0, Math.round(x * 100) / 100));
  const slRoi = Math.abs(input.slPct) * input.leverage;
  const slOvershootPctRaw = Math.max(0, mae - slPctVal);
  const slOvershootPriceRaw = entry > 0 ? (long ? Math.max(0, slPrice - maePrice) : Math.max(0, maePrice - slPrice)) : 0;
  const slOvershootOfSlRaw = slPctVal > 0 ? (slOvershootPctRaw / slPctVal) * 100 : 0;
  const pnl = input.pnlPct ?? 0;
  return {
    mfePct: clamp(mfe),
    maePct: clamp(mae),
    rMultiple: slRoi > 0 ? Math.round((pnl / slRoi) * 100) / 100 : 0,
    durMin: Math.max(0, Math.round(((input.exitTime - input.entryTime) / 60_000) * 10) / 10),
    noisePct: n > 0 ? clamp(noiseSum / n) : 0,
    candles: klines.length,
    covered: false, // caller set,
    regime: computeRegime(klines),
    slPrice: Math.round(slPrice * 1000000) / 1000000,
    maePrice: Math.round(maePrice * 1000000) / 1000000,
    slOvershootPrice: Math.round(slOvershootPriceRaw * 1000000) / 1000000,
    slOvershootPct: clamp(slOvershootPctRaw),
    slOvershootOfSl: clamp(slOvershootOfSlRaw),
    timeToSlMin,
    earlyMfePct: clamp(earlyMfe),
    timeToFavorableMin,
    slTag: "NOT_SL",
    forwardCandles: 0,
    timeToReversalMin: -1,
    timeToTpAfterSlMin: -1
  };
}

/** Lọc nến cửa book giữ lệnh (bao cả nến chứa entry) + tự chấm `covered`. */
export function klinesInWindow(klines: Kline[], input: AutopsyTradeInput): { ks: Kline[]; covered: boolean } {
  const tfMin = TF_MINUTES[input.interval] ?? 15;
  const from = input.entryTime - tfMin * 60_000; // nến chứa entry
  const to = input.exitTime;
  const ks = klines.filter((k) => k.t >= from && k.t <= to);
  const covered = ks.length > 0 && ks[0].t <= input.entryTime;
  return { ks, covered };
}

/** Forward 10 candles after SL — REVERSED / CONTINUED / UNKNOWN / NOT_SL. */
export function computeForwardTag(fwdKs: Kline[], input: AutopsyTradeInput, ev: AutopsyEvidence): { slTag: string; forwardCandles: number; timeToReversalMin: number; timeToTpAfterSlMin: number } {
  const long = input.side !== "SHORT";
  const entry = input.entryPrice > 0 ? input.entryPrice : 0;
  const slPctVal2 = input.slPct ?? 0;
  const tpPctVal = input.tpPct ?? 0;
  if (!entry || input.exitKind !== "sl" || ev.timeToSlMin < 0) return { slTag: "NOT_SL", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  if (fwdKs.length < 3) return { slTag: "UNKNOWN", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  let timeToReversalMin = -1;
  let timeToTpAfterSlMin = -1;
  let continued = false;
  for (const k of fwdKs) {
    const backToEntry = long ? k.l <= entry : k.h >= entry;
    if (backToEntry && timeToReversalMin < 0) timeToReversalMin = Math.max(0, Math.round(((k.t - input.exitTime) / 60_000) * 10) / 10);
    const toTp = long ? k.h >= entry * (1 + tpPctVal / 100) : k.l <= entry * (1 - tpPctVal / 100);
    if (toTp && timeToTpAfterSlMin < 0) timeToTpAfterSlMin = Math.max(0, Math.round(((k.t - input.exitTime) / 60_000) * 10) / 10);
    const fwdAdv = long ? ((entry - k.l) / entry) * 100 : ((k.h - entry) / entry) * 100;
    if (fwdAdv >= slPctVal2 * 2) continued = true;
  }
  if (timeToReversalMin >= 0) return { slTag: timeToTpAfterSlMin >= 0 ? "REVERSED_TO_TP" : "REVERSED", forwardCandles: fwdKs.length, timeToReversalMin, timeToTpAfterSlMin };
  if (continued) return { slTag: "CONTINUED", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
  return { slTag: "UNKNOWN", forwardCandles: fwdKs.length, timeToReversalMin: -1, timeToTpAfterSlMin: -1 };
}

// ─── prompt — evidence block chèn sẵn, LLM chỉ diễn giải ─────────────────────

const AUTOPSY_SYSTEM_PROMPT = [
  "HARD RULES - CODE WILL REJECT VIOLATIONS: (1) If outcome is WIN, lesson MUST be winners_watch: \"What worked: ... / Watch: ...\" and MUST NOT contain sl/stop/tp/take-profit/tighten/adjust. (2) NEVER propose a specific SL/TP number. (3) NEVER repeat evidence lines verbatim. (4) Tag MUST be one of: good_entry / winners_watch / wrong_dir / noise_stop / normal_sl / trail_early / manual / unknown. WIN -> good_entry or winners_watch. LOSS + MAE hits SL within first 1 candle (dur <=1.5x TF, candles<=2) + MFE <20% TP -> wrong_dir. LOSS + hit SL then reversed -> noise_stop. LOSS + hit SL after >2 candles, MFE <50% TP, no immediate reversal -> normal_sl (normal SL hit, NOT wrong_dir).\nYou are the post-mortem analyst of a crypto futures paper-trading bot. A trade just closed (win or loss) and you dissect it so future entries get better.",
  'The "path" block is computed by code from real candles: treat it as ground truth — never contradict it, never invent numbers absent from it.',
  "Reply with ONLY one JSON object:",
  '{"tag":"...","why":["..."],"lesson":"..."}',
  "tag MUST be one of: good_entry, winners_watch, wrong_dir, noise_stop, normal_sl, trail_early, manual, unknown.",
  "why = max 3 bullets, each under 120 characters, each quoting the exact field=value it relies on (entry/outcome/path blocks). No markdown.",
  "lesson = ONE actionable sentence under 160 characters about what to do differently for FUTURE entries on similar setups (SL placement, timing, side, model quality, noise) — concrete, not generic advice.",
  "Do not propose changing the bot's code, do not mention being an AI, English only.",
].join(" ");

const AUTOPSY_SCHEMA = {
  type: "object",
  properties: {
    tag: { type: "string" },
    why: { type: "array", items: { type: "string" } },
    lesson: { type: "string" },
  },
  required: ["tag", "why", "lesson"],
};

/** prompt giải phẫu — export cho test kiểm evidence block mà không cần server. */
export function autopsyPrompt(input: AutopsyTradeInput, ev: AutopsyEvidence): { system: string; user: string } {
  const rr = input.slPct > 0 ? input.tpPct / input.slPct : 0;
  const pnl = input.pnlPct ?? 0;
  const outcome = pnl > 0 ? "WIN" : "LOSS";
  const modelLine =
    input.prob != null
      ? `model: prob=${input.prob.toFixed(2)} (P up) val_acc=${(input.acc ?? 0).toFixed(2)}% val_auc=${(input.auc ?? 0).toFixed(2)} score=${(input.score ?? 0).toFixed(2)}`
      : "model: not recorded (manual/legacy entry)";
  const officer =
    input.llmVerdict != null
      ? `risk_officer: verdict=${input.llmVerdict}${input.llmReason ? ` reason="${input.llmReason.slice(0, 120)}"` : ""}`
      : "risk_officer: not reviewed";
  const isForce = input.methodId === "force";
  const isPlaceholder = isForce && input.prob === 0.5 && (input.acc ?? 0) === 0 && input.auc === 0.5;
  const forceLine = isForce
    ? "entry_type=FORCE — user force-opened because engine MISSED this setup. Engine non-entry was WRONG. Lesson must state: when the same confluence reappears, engine should ENTER, do not wait/block."
    : "";
  const modelLineEff = isPlaceholder
    ? "model: placeholder (force) — real scan prob/acc/auc were not passed at force time, do not trust prob 0.5 / acc 0 / auc 0.5"
    : modelLine;
  const pathLines: string[] =
    ev.candles > 0
      ? [
          `mfe_check: max favorable ${ev.mfePct.toFixed(2)}% vs tp ${input.tpPct.toFixed(2)}% — price ${ev.mfePct >= input.tpPct ? "DID reach the TP zone" : "NEVER reached the TP zone"}`,
          `mae_check: max adverse ${ev.maePct.toFixed(2)}% vs sl ${input.slPct.toFixed(2)}% — the SL zone was ${ev.maePct >= input.slPct ? "touched" : "never touched"}`,
          `sl_check: slPrice=${ev.slPrice} slDist=${input.slPct.toFixed(2)}%price mae=${ev.maePct.toFixed(2)}%price overshoot=${ev.slOvershootPct.toFixed(2)}%price (${ev.slOvershootOfSl.toFixed(0)}% of SL) slErrorPrice=${ev.slOvershootPrice} timeToSl=${ev.timeToSlMin >= 0 ? ev.timeToSlMin.toFixed(1) + "min" : "never"}` ,
          `early_check: earlyMFE=${ev.earlyMfePct.toFixed(2)}%price in first 3 candles, timeToFavorable=${ev.timeToFavorableMin >= 0 ? ev.timeToFavorableMin.toFixed(1) + "min" : "never"} (need ${(input.slPct * 0.3).toFixed(2)}%price = 0.3x SL) — entry ${ev.timeToFavorableMin >= 0 ? "DID go favorable immediately" : "did NOT go favorable immediately"}` ,
          `sl_forward: slTag=${ev.slTag} forward=${ev.forwardCandles} candles reversed=${ev.timeToReversalMin >= 0 ? ev.timeToReversalMin.toFixed(1) + "min to entry" : "never"} toTP=${ev.timeToTpAfterSlMin >= 0 ? ev.timeToTpAfterSlMin.toFixed(1) + "min" : "never"}` ,
          `noise_check: avg candle range ${ev.noisePct.toFixed(2)}% vs sl ${input.slPct.toFixed(2)}% — per-candle noise is ${input.slPct > 0 ? (ev.noisePct / input.slPct).toFixed(2) : "0"}x the stop`,
          `path_check: ${ev.candles} candles over ${ev.durMin.toFixed(2)}min${ev.covered ? ", window fully covered" : ", window PARTIALLY covered (data missing near entry)"}`,
        ]
      : ["path_check: candle data unavailable — rely on entry/outcome only"];
  const user = [
    `POST-MORTEM of a CLOSED paper trade — outcome ${outcome}. Explain why and give one lesson.`,
    `pair=${input.symbol} tf=${input.interval} side=${input.side}`,
    `entry: entry=${input.entryPrice} sl=${input.slPct.toFixed(2)}%price tp=${input.tpPct.toFixed(2)}%price lev=x${input.leverage} rr=1:${rr.toFixed(2)} stake=${input.stakePct ?? 100}%equity`,
    ...(forceLine ? [forceLine] : []),
    modelLineEff,
    officer,
    `outcome: exit=${input.exitPrice} kind=${input.exitKind ?? "manual"} pnl_roi=${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% r=${ev.rMultiple >= 0 ? "+" : ""}${ev.rMultiple.toFixed(2)}x held=${ev.durMin.toFixed(2)}min`,
    "path (computed by code from candles — ground truth, do NOT recompute or contradict):",
    ...pathLines,
    'Reply ONLY one JSON object: {"tag":"...","why":["..."],"lesson":"..."}',
  ].join("\n");
  return { system: AUTOPSY_SYSTEM_PROMPT, user };
}

// ─── sanitize — đầu ra model không được tin tưởng ─────────────────────────────

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

/** Ép đầu ra LLM về hình dạng an toàn; lesson rỗng → null (coi như hỏng). */
export function sanitizeAutopsy(raw: unknown, model: string, ms: number, input: AutopsyTradeInput, ev: AutopsyEvidence): AutopsyJson | null {
  const o = (raw ?? {}) as { tag?: unknown; why?: unknown; lesson?: unknown };
  const tag = typeof o.tag === "string" ? slugify(o.tag) : "";
  const why = Array.isArray(o.why)
    ? o.why
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, 10)
        .map((x) => x.trim().slice(0, 160))
    : [];
  let lesson = typeof o.lesson === "string" ? o.lesson.trim().slice(0, 240) : "";
  if (!lesson) return null;
  const outcome = (input.pnlPct ?? 0) > 0 ? "win" : "loss";
  let finalTag = tag || "unlabeled";
  // Code-enforce: WIN không được đề xuất SL/TP, LOSS noise_stop không được đổi SL/TP
  const isForceWin = input.methodId === "force" && outcome === "win";
  if (outcome === "win" && !isForceWin && /\bsl\b|stop|\btp\b|take-profit|tighten|increase.*stop|adjust.*sl/i.test(lesson)) {
    lesson = "winners_watch: keep SL/TP unchanged, winning setup, no config change";
  }
  if (isForceWin && !lesson.startsWith("FORCE_MISSED")) {
    lesson = `FORCE_MISSED: engine missed this setup, user had to force-open, next time with same confluence ENTER do not wait/block. ${lesson}`;
  }
  if (outcome === "win" && (finalTag === "noise_stop" || finalTag === "wrong_dir" || finalTag === "sl_too_tight")) finalTag = "good_entry";
  if (outcome === "loss" && finalTag === "noise_stop" && /tighten|increase|adjust|change.*sl|change.*tp/i.test(lesson)) {
    lesson = "noise_stop: price hit SL then reversed, noise, do not change SL/TP";
  }
  // EVIDENCE CHECK — XRP 30m LONG -21.18%: held 164min / 6 candles, MAE 2.02% = SL, MFE <50% TP
  // => normal SL hit, KHONG phai wrong_dir. wrong_dir chi khi chet trong nen 1 + MFE <20% TP.
  if (outcome === "loss" && finalTag === "wrong_dir") {
    const tfMin = TF_MINUTES[input.interval] ?? 15;
    const isImmediate = ev.candles <= 2 && ev.durMin <= tfMin * 1.5;
    const mfeRatio = input.tpPct > 0 ? ev.mfePct / input.tpPct : 0;
    if (!isImmediate || mfeRatio >= 0.2) {
      finalTag = "normal_sl";
      lesson = `normal_sl: hit SL after ${ev.durMin.toFixed(0)}min / ${ev.candles} candles, MFE ${ev.mfePct.toFixed(2)}% vs TP ${input.tpPct.toFixed(2)}% — normal SL hit, not wrong_dir, do not change SL/TP`;
    }
  }
  // TRAIL-EXIT: lệnh thoát bằng trailing stop không phải SL — không gắn normal_sl/wrong_dir
  if (input.exitKind === "trail") {
    finalTag = outcome === "win" ? "trail_win" : "trail_exit";
    lesson = `${finalTag}: closed by trailing stop, ROI ${(input.pnlPct ?? 0).toFixed(2)}% — trail exit, not a stop-loss hit`;
  }
  return {
    outcome,
    exitKind: input.exitKind ?? "manual",
    tag: finalTag,
    why,
    lesson,
    ev,
    ms,
    at: Date.now(),
    model: model.slice(0, 60),
  };
}

// ─── chạy giải phẫu — fetch nến → gọi LLM → lưu DB → Telegram ────────────────

/** gọi llama — cùng nhịp /v1/chat/completions với llm.ts (schema + retry 400).
 *  Export cho test (test-autopsy.mts gửi vào mock server, kiểm đúng payload). */
export async function autopsyLlmCall(url: string, model: string, system: string, user: string): Promise<{ text: string; ms: number } | null> {
  const started = Date.now();
  try {
    const modelId = await resolveLlmModel(url, model);
    const primary = poolPrimary(url, modelId);
    const pr = await chatWithPool(
      {
        system,
        user,
        temperature: 0,
        maxTokens: llmMaxTokens(),
        schema: AUTOPSY_SCHEMA,
        schemaName: "autopsy",
      },
      {
        primary,
        timeoutMs: pval("LLM_TIMEOUT_MS", LLM_TIMEOUT_MS),
        schemaRetry: true,
        schemaFirst: true,
      },
    );
    if (!pr.ok || !pr.res) return null;
    const j = (await pr.res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string; reasoning?: string } }[] };
    const msg = j.choices?.[0]?.message;
    const content = (msg?.content ?? "").trim();
    const reasoning = (msg?.reasoning_content ?? msg?.reasoning ?? "").trim();
    const text = content || (reasoning ? `[think-only — ${reasoning.length} chars of reasoning, no JSON; disable think: --jinja --reasoning-budget 0] ${reasoning.slice(0, 300)}` : "");
    return { text, ms: Date.now() - started };
  } catch {
    return null;
  }
}

/** Regex + JSON.parse + sanitize một phản hồi llama — export cho test.
 *  (0.2.90) strip <think> trước khi match — model think-mode nhét reasoning
 *  có dấu {} vào content khiến regex greedy bắt nhầm cặp ngoặc của think. */
export function parseAutopsyText(text: string, model: string, ms: number, input: AutopsyTradeInput, ev: AutopsyEvidence): AutopsyJson | null {
  const clean = stripThink(text);
  const candidates: string[] = [];
  const greedy = clean.match(/\{[\s\S]*\}/);
  if (greedy) candidates.push(greedy[0]);
  const lazy = clean.match(/\{[\s\S]*?\}/);
  if (lazy) candidates.push(lazy[0]);
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < clean.length; j++) {
      const c = clean[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) { candidates.push(clean.slice(i, j + 1)); break; }
        }
      }
    }
  }
  const sorted = [...new Set(candidates)].sort((a, b) => b.length - a.length);
  for (const cand of sorted) {
    try {
      const parsed = JSON.parse(cand);
      const out = sanitizeAutopsy(parsed, model, ms, input, ev);
      if (out) return out;
    } catch {}
  }
  const outcome = (input.pnlPct ?? 0) > 0 ? "win" : "loss";
  const fallbackLesson = outcome === "win" ? "winners_watch: keep SL/TP unchanged, winning setup, no config change" : "normal_sl: hit SL, evidence insufficient to call wrong_dir, do not change SL/TP";
  const fallbackTag = outcome === "win" ? "winners_watch" : "normal_sl";
  return sanitizeAutopsy({ tag: fallbackTag, why: [], lesson: fallbackLesson }, model, ms, input, ev);
}

const inflight = new Set<string>(); // chống chạy đôi cùng một lệnh (watcher + route)

/**
 * Giải phẫu một lệnh ĐÃ ĐÓNG (thắng lẫn thua) — fire-and-forget, KHÔNG ném.
 * Caller: engine.closeTradeDirect + PATCH /api/autotrade close. Idempotent:
 * lệnh đã có autopsy bị bỏ qua; tối đa AUTOPSY_TAKE nến 1000 được nạp.
 */
export async function autopsyClosedTrade(row: {
  id: string;
  symbol: string;
  interval: string;
  side: string;
  entryPrice: number;
  entryTime: Date;
  slPct: number;
  tpPct: number;
  leverage: number;
  stakePct: number | null;
  status: string;
  exitPrice: number | null;
  exitTime: Date | null;
  pnlPct: number | null;
  exitKind: string | null;
  prob: number | null;
  acc: number | null;
  auc: number | null;
  score: number | null;
  llmVerdict: string | null;
  llmReason: string | null;
  methodId?: string | null;
  autopsy: string | null;
}, opts?: { url?: string; model?: string; force?: boolean }): Promise<AutopsyJson | null> {
  if (!pval("AUTOPSY_ON", AUTOPSY_ON)) return null;
  if (row.status !== "closed" || !row.exitTime) return null;
  if (row.autopsy && !opts?.force) return null; // đã mổ rồi — không mổ lại (force thi mo lai)
  if (inflight.has(row.id)) return null;
  inflight.add(row.id);
  try {
    const input: AutopsyTradeInput = {
      ...row,
      entryTime: row.entryTime.getTime(),
      exitTime: row.exitTime.getTime(),
      exitPrice: row.exitPrice ?? 0,
    };
    // endpoint: ENV TRƯỚC (chuẩn chung cả app — llmEnvEndpoint đọc LLM_URL/
    // LLAMA_SERVER_URL) → opts (cfg engine lưu trong DB) → default.
    // 0.2.33 sửa lỗi thật 01/11: thứ tự cũ "opts → env" để cfg.llmUrl CŨ trong
    // DB (vd http://127.0.0.8:8888 — settting still từ setup đầu) thắng env, LLM
    // không trả lời → "bỏ lượt mổ này" — autopsy là write-once nên MỌI lệnh
    // đóng từ đó không bao giờ có bài học, /ai hiện "chưa có bài giải phẫu"
    // dù DB đầy lệnh. Env-first cũng là thứ tự tài liệu ở /api/ai-info
    // ("env thắng → cfg engine → default").
    const env = llmEnvEndpoint();
    const url = env.url || opts?.url?.trim() || LLM_URL_DEFAULT;
    const model = env.model || opts?.model?.trim() || LLM_MODEL_DEFAULT;
    // nến cửa book giữ lệnh — thiếu thì vẫn mổ nhưng path_check báo data thiếu
    let ks: Kline[] = [];
    let covered = false;
    const tfMin = TF_MINUTES[input.interval] ?? 15;
    const durMin = Math.max(1, (input.exitTime - input.entryTime) / 60_000);
    const needed = Math.ceil(durMin / tfMin) + 10;
    const limit = Math.min(1000, Math.max(60, needed));
    try {
      ks = await fetchKlinesDirect(input.symbol, input.interval, limit, { endTime: input.exitTime });
      ({ ks, covered } = klinesInWindow(ks, input));
    } catch {
      // không lấy được nến — mổ trên entry/outcome thôi
    }
    const baseEv = { ...computeEvidence(ks, input), covered };
    let fwdKs: Kline[] = [];
    try {
      const fwdEnd = input.exitTime + 10 * tfMin * 60_000;
      const allFwd = await fetchKlinesDirect(input.symbol, input.interval, 20, { endTime: fwdEnd });
      fwdKs = allFwd.filter((k) => k.t > input.exitTime);
    } catch {}
    const fwd = computeForwardTag(fwdKs, input, baseEv);
    const ev = { ...baseEv, ...fwd };
    const { system, user } = autopsyPrompt(input, ev);
    const call = await autopsyLlmCall(url, model, system, user);
    if (!call) {
      console.warn(`[autopsy] ${input.symbol} ${input.interval} — LLM no reply, rule-based fallback autopsy`);
      const pnl = (row as any)?.pnlPct ?? (input as any)?.pnlPct ?? 0;
      const fallback: any = { outcome: pnl >= 0 ? "win" : "loss", tag: "llm-unavailable-rule-based", lesson: `Rule-based fallback: ${input.side} ${input.symbol} ${input.interval} closed pnl ${Number(pnl).toFixed(2)}. No LLM reply, using outcome/evidence only.`, confidence: 0.4, source: "rule-based-fallback" };
      await db.autoTrade.update({ where: { id: input.id }, data: { autopsy: JSON.stringify(fallback) } });
      return fallback;
    }
    const json = parseAutopsyText(call.text, model, call.ms, input, ev);
    if (json && json.outcome === 'win' && /\bsl\b|\btp\b|stop loss|take profit/i.test(json.lesson || '')) { json.lesson = (json.lesson || '').split('.')[0] + '. (win — no SL/TP change proposed, monitoring only.)'; }
    if (!json) {
      console.warn(`[autopsy] ${input.symbol} ${input.interval} — JSON/lesson corrupt, skip autopsy (${call.text.slice(0, 120)})`);
      return null;
    }
    await db.autoTrade.update({ where: { id: input.id }, data: { autopsy: JSON.stringify(json) } });
    console.log(
      `[autopsy] ${input.symbol} ${input.interval} ${input.side} ${json.outcome.toUpperCase()} · tag=${json.tag} · ${call.ms}ms — lesson: ${json.lesson}`,
    );
    if (tgReady() && !tgMuted("autopsy")) {
      try {
        await tgSendMessage(msgAutopsy(input, json), "HTML");
      } catch {
        // telegram là phụ — không chặn
      }
    }
    return json;
  } catch (e) {
    console.error(`[autopsy] failed: ${e instanceof Error ? e.message : e}`);
    return null;
  } finally {
    inflight.delete(row.id);
  }
}

// ─── backfill — hồi đồng bộ autopsy cho lệnh đóng lúc LLM chết ───────────

/**
 * Mổ BỔ SUNG tối đa `max` lệnh ĐÓNG mà cột autopsy still TRỐNG (mới nhất trước).
 * Trước 0.2.33 autopsy là write-once: lệnh đóng đúng lúc LLM chết/tunnel đứt
 * bị bỏ lượt VĨNH VIỄN (không retry) → /ai hiện "chưa có bài giải phẫu" dù
 * DB đầy lệnh đóng — user hỏi "trong database đã có dữ liệu nhưng chưa đồng
 * bộ?" đúng bản chất. Backfill là vòng eventually-consistent: idempotent
 * (autopsyClosedTrade tự bỏ lệnh đã mổ + đang mổ), bound (tối đa `max` mỗi
 * lượt × LLM_TIMEOUT_MS), chạy định kỳ từ engine scheduler — không đụng lệnh
 * hay vốn, LLM chết chỉ là lượt này bỏ qua, lượt sau mổ tiếp.
 */
export async function autopsyBackfill(max = 3): Promise<number> {
  if (!pval("AUTOPSY_ON", AUTOPSY_ON)) return 0;
  const rows = await db.autoTrade.findMany({
    // exitTime not null: row "closed" dị dạng thiếu exitTime sẽ không bao giờ
    // mổ được (autopsyClosedTrade bỏ) — không loại thì nó chiếm chỗ take:max
    // và chặn các lệnh thật mới hơn tới vô hạn
    where: { status: "closed", autopsy: null, exitTime: { not: null } },
    orderBy: { exitTime: "desc" },
    take: max,
  });
  if (rows.length === 0) return 0;
  let done = 0;
  for (const r of rows) {
    const json = await autopsyClosedTrade(r).catch(() => null);
    if (json) done += 1;
  }
  const left = await db.autoTrade
    .count({ where: { status: "closed", autopsy: null, exitTime: { not: null } } })
    .catch(() => -1);
  console.log(
    `[autopsy] backfill — ${done}/${rows.length} trades autopsied (backfill)${left >= 0 ? ` · still ${left} trades waiting` : ""}`,
  );
  return done;
}

// ─── lessons — nạp bài học vào prompt duyệt lệnh mới ──────────────────────────

/**
 * Tối đa `take` bài học gần nhất của CHÍNH cặp này (mọi khung — khung khác
 * cùng cặp vẫn là cùng con đường giá), mới nhất trước. Mỗi bài ≤ 220 ký tự,
 * kèm kết quả thật để Risk Officer thấy hậu quả, không chỉ lời khuyên suông.
 * Lỗi DB trả [] — prompt duyệt vẫn chạy như 0.2.27.
 */
export async function recentAutopsyLessons(symbol: string, take = 5): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: { symbol: symbol.toUpperCase(), status: "closed", autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take,
      select: { interval: true, side: true, exitKind: true, pnlPct: true, autopsy: true, methodId: true },
    });
    const out: string[] = [];
    for (const r of rows) {
      if (!r.autopsy) continue;
      try {
        const a = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (!a.lesson) continue;
        const pnl = r.pnlPct ?? 0;
        const forceTag = (r as { methodId?: string | null }).methodId === "force" ? " [FORCE-MISSED]" : "";
        const head = `[${r.interval} ${r.side} ${r.exitKind ?? "manual"}${forceTag} ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% ROI · tag=${a.tag ?? "?"}]`;
        out.push(`${head} ${a.lesson}`.slice(0, 220));
      } catch {
        // JSON hỏng — bỏ bài này
      }
    }
    const evo = await spyEvolutionSummary().catch(() => [] as string[]);
    return [...evo, ...out];
  } catch {
    return [];
  }
}

/**
 * Tối đa `take` bài học giải phẫu của các lệnh ĐÃ ĐÓNG BẰNG FLIP (exitKind="flip")
 * của CHÍNH cặp này — vòng học RIÊNG cho flip gate. Bài học chung (recentAutopsy
 * Lessons) trộn mọi exitKind nên tín hiệu flip bị pha loãng bởi entry wins/losses;
 * hàm này chỉ giữ flip outcomes → Risk Officer phán flip trên bằng chứng flip.
 * Mới nhất trước, mỗi bài ≤ 220 ký tự kèm kết quả thật. Lỗi DB trả [].
 *
 * Pha 1 (LLM-side fix): tách nguồn bài học flip khỏi entry. Pha 2 sẽ thêm label
 * counterfactual cho XGBoost (xem TODO @ xgb.ts:tradeLessonsToSamples).
 */
export async function spyEvolutionSummary(): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: { status: "closed", autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take: 100,
      select: { autopsy: true },
    });
    let win = 0, lose = 0, wrong = 0, noise = 0, neverTp = 0, opposite = 0, winners = 0;
    for (const r of rows) {
      try {
        const a = JSON.parse(r.autopsy || "{}") as Partial<AutopsyJson>;
        const why = (a.why || []).join(" ");
        if (a.outcome === "win") win++; else if (a.outcome === "loss") lose++;
        if (a.tag === "wrong_dir") {
          wrong++;
          if (why.includes("noise")) noise++;
          if (why.includes("NEVER")) neverTp++;
          if (why.includes("opposite immediately")) opposite++;
        }
        if (a.tag === "winners_watch") winners++;
      } catch {}
    }
    // 24h that - de tien hoa tu 3 wrong tro len, khong doi 100 lenh
    let g24 = 0;
    try {
      const cutoff = new Date(Date.now() - 24*60*60*1000);
      const gRows = await db.autoTrade.findMany({ where: { status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } }, orderBy: { exitTime: "desc" }, take: 30, select: { autopsy: true, methodId: true } });
      for (const gr of gRows) { if ((gr as any).methodId === "force") continue; try { if ((JSON.parse(gr.autopsy || "{}") as Partial<AutopsyJson>).tag === "wrong_dir") g24++; } catch {} }
    } catch {}
    if (!rows.length) return [];
    const wrongRate = lose > 0 ? Math.round((wrong / lose) * 100) : 0;
    const evoLv = g24 >= 8 ? `EVOLUTION LV2 REQUIRE_CONFIRM - 24h wrong ${g24}>=8` : g24 >= 3 ? `EVOLUTION LV1 - 24h wrong ${g24}>=3 bat dau tien hoa` : `EVOLUTION LV0 - 24h wrong ${g24}<3 chua tien hoa`;
    return [`[SPY EVOLUTION - ${rows.length} lenh gan nhat: win ${win} / lose ${lose} - wrong_dir ${wrong} (${wrongRate}% so thua) - noise>SL ${noise} - NEVER TP ${neverTp} - opposite immediately ${opposite} - winners_watch ${winners} | 24h: wrong ${g24}/30 - ${evoLv}] Neu wrong_dir cao: doi 1 nen dong dung huong + trend 5m dong thuan, khong vao nguoc song, khong vao khi noise > SL`];
  } catch { return []; }
}

export async function recentFlipLessons(symbol: string, take = 5): Promise<string[]> {
  try {
    const rows = await db.autoTrade.findMany({
      where: {
        symbol: symbol.toUpperCase(),
        status: "closed",
        exitKind: "flip",
        autopsy: { not: null },
      },
      orderBy: { exitTime: "desc" },
      take,
      select: { interval: true, side: true, pnlPct: true, autopsy: true },
    });
    const out: string[] = [];
    for (const r of rows) {
      if (!r.autopsy) continue;
      try {
        const a = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (!a.lesson) continue;
        const pnl = r.pnlPct ?? 0;
        const head = `[${r.interval} ${r.side} FLIP ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}% ROI · tag=${a.tag ?? "?"}]`;
        out.push(`${head} ${a.lesson}`.slice(0, 220));
      } catch {
        // JSON hỏng — bỏ bài này
      }
    }
    return out;
  } catch {
    return [];
  }
}

// ─── autopsy gate — lesson thanh gate chan that ─────────────────────────────
// >=2 wrong_dir LIEN TIEP gan nhat (24h, cung symbol+interval) -> BLOCK
// ==1 wrong_dir -> REQUIRE_CONFIRM (log + nhet canh bao vao prompt LLM)
// Con lai -> PASS. Loi DB -> PASS (fail-open, khong chan het lenh vi DB loi).
// Bo methodId=force (lenh tay) — chi tinh lenh engine.
export type AutopsyGateDecision = "PASS" | "BLOCK" | "REQUIRE_CONFIRM";
export interface AutopsyGateResult { decision: AutopsyGateDecision; wrongCount: number; reason: string; lessons: string[]; stats?: { total100: number; wrong100: number; wrongRate100: number; g24: number; win100: number; lose100: number }; }
export async function autopsyGate(symbol: string, interval: string): Promise<AutopsyGateResult> {
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db.autoTrade.findMany({
      where: { symbol: symbol.toUpperCase(), interval, status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } },
      orderBy: { exitTime: "desc" },
      take: 5,
      select: { interval: true, side: true, exitKind: true, pnlPct: true, autopsy: true, exitTime: true, methodId: true },
    });
    const filtered = rows.filter((r: any) => r.methodId !== "force");
    let consecutive = 0;
    const lessons: string[] = [];
    for (const r of filtered) {
      if (!r.autopsy) break;
      try {
        const parsed = JSON.parse(r.autopsy) as Partial<AutopsyJson>;
        if (parsed.tag !== "wrong_dir") break;
        consecutive++;
        if (parsed.lesson) lessons.push(`[${r.interval} ${r.side} ${(r.pnlPct ?? 0).toFixed(2)}% tag=wrong_dir] ${parsed.lesson}`.slice(0, 220));
      } catch { break; }
    }
    if (consecutive >= 2) return { decision: "BLOCK", wrongCount: consecutive, reason: `${consecutive} wrong_dir lien tiep 24h ${symbol.toUpperCase()} ${interval} — ${lessons[0] ?? ""}`, lessons };
    if (consecutive === 1) return { decision: "REQUIRE_CONFIRM", wrongCount: 1, reason: `1 wrong_dir 24h ${symbol.toUpperCase()} ${interval} — ${lessons[0] ?? ""}`, lessons };
    // GLOBAL gate - wrong_dir revolution: thi truong dang sai huong thi chan ca loai, khong chi tung cap
    try {
      const gRows = await db.autoTrade.findMany({
        where: { status: "closed", exitTime: { gte: cutoff }, autopsy: { not: null } },
        orderBy: { exitTime: "desc" },
        take: 30,
        select: { autopsy: true, methodId: true },
      });
      let gWrong = 0;
      for (const gr of gRows) {
        if ((gr as any).methodId === "force") continue;
        try { if ((JSON.parse(gr.autopsy || "{}") as Partial<AutopsyJson>).tag === "wrong_dir") gWrong++; } catch {}
      }
      // Thong ke that 100 lenh gan nhat (khong force) - thay hardcode 38/97%
      let total100 = 0, wrong100 = 0, win100 = 0, lose100 = 0;
      try {
        const hRows = await db.autoTrade.findMany({ where: { status: "closed", autopsy: { not: null } }, orderBy: { exitTime: "desc" }, take: 100, select: { autopsy: true, methodId: true } });
        for (const hr of hRows) {
          if ((hr as any).methodId === "force") continue;
          total100++;
          try { const pa = JSON.parse(hr.autopsy || "{}") as Partial<AutopsyJson>; if (pa.outcome === "win") win100++; else if (pa.outcome === "loss") lose100++; if (pa.tag === "wrong_dir") wrong100++; } catch {}
        }
      } catch {}
      const wrongRate100 = lose100 > 0 ? Math.round((wrong100 / lose100) * 100) : 0;
      const stats = { total100, wrong100, wrongRate100, g24: gWrong, win100, lose100 };
      if (gWrong >= 8) return { decision: "REQUIRE_CONFIRM", wrongCount: gWrong, reason: `EVOLUTION LV2 - GLOBAL wrong_dir ${gWrong}/30 lenh 24h (>=8 | thong ke 100 lenh: wrong_dir ${wrong100}/${total100}, ${wrongRate100}% so thua) - thi truong dang nguoc song, dung vao`, lessons, stats };
      if (gWrong >= 3) return { decision: "REQUIRE_CONFIRM", wrongCount: gWrong, reason: `EVOLUTION LV1 - GLOBAL wrong_dir ${gWrong}/30 lenh 24h (>=3 bat dau tien hoa | 100 lenh: wrong_dir ${wrong100}/${total100}) - can 1 nen dong dung huong + trend 5m dong thuan moi cho qua, khong vao nguoc song`, lessons, stats };
    } catch {}
    return { decision: "PASS", wrongCount: 0, reason: "", lessons: [] };
  } catch { return { decision: "PASS", wrongCount: 0, reason: "", lessons: [] }; }
}
