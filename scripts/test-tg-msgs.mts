/**
 * Test tg-msgs — prob trong tin Telegram phải hiển thị THEO PHÍA model
 * nghiêng về (PHE), không in thô P(giá đi lên) cạnh chữ SHORT.
 * Bối cảnh thật (31/10): tin "OPEN · SHORT 🔴 #LINKUSDT … 🧠 Prob 20.1%"
 * — prob thô P(up), người đọc tưởng model chỉ tin 20% trong khi thật ra
 * model tin 79.9% giá giảm (mở SHORT đúng phía).
 * Cập nhật 0.5.36 — template single ledger: header buildTradeHeader (event
 * "OPEN", dòng book ☯️ #SYM · B · TF · side 📈/📉), probTxt đổi emoji
 * 📈/📉, SL/TP in "Stop Loss/Take Profit" không còn prefix "SL:/TP:".
 * Chạy: bun scripts/test-tg-msgs.mts
 */
import { msgOpen, msgDca, msgLlmVeto } from "../src/lib/tg-msgs";
import type { AutoTradeRow } from "../src/lib/autotrade";
import type { ScanRow } from "../src/lib/autotrade";
import type { LlmVerdict } from "../src/lib/llm";

let failures = 0;
function check(cond: boolean, label: string, detail = "") {
  if (!cond) {
    failures++;
    console.log(`  FAIL ${label} ${detail}`);
  } else {
    console.log(`  ok   ${label}`);
  }
}

const row = (side: string, prob: number): AutoTradeRow =>
  ({
    id: "t1",
    symbol: "LINKUSDT",
    interval: "15m",
    side,
    entryPrice: 11.793,
    entryTime: new Date().toISOString(),
    slPct: 1.4,
    tpPct: 2.0,
    leverage: 20,
    stakePct: 10,
    status: "OPEN",
    exitPrice: null,
    exitTime: null,
    pnlPct: null,
    exitKind: null,
    prob,
    acc: 75.0,
    auc: 0.78,
    score: 61.7,
    stakeAmt: 7675.51,
    capitalBefore: null,
    capitalAfter: null,
    createdAt: new Date().toISOString(),
  }) as AutoTradeRow;

console.log("1. msgOpen — SHORT prob thô 0.201 → hiển thị 79.9% theo phía SHORT");
{
  const m = msgOpen(row("SHORT", 0.201), 76755.1);
  check(m.includes("Prob 79.90% toward SHORT 📉"), "flip theo phía (emoji 📉 mới)", m.split("\n").at(-1) ?? "");
  check(!m.includes("20.1%"), "không còn prob thô gây hiểu nhầm");
  // Header hiện hành: "📡 <b>OPEN</b>" + dòng book "☯️ <b>#LINKUSDT</b> · B · 15m · SHORT 📉"
  check(m.includes("📡 <b>OPEN</b>") && m.includes("#LINKUSDT") && m.includes("SHORT 📉"), "khung tin nguyên vẹn (header OPEN + dòng book)", m.split("\n")[1] ?? "");
  // SL phía SHORT phải TRÊN entry, TP phải DƯỚI entry (dòng "Stop Loss/Take Profit" mới)
  const sl = Number(m.match(/Stop Loss <b>([\d.]+)</)?.[1]);
  const tp = Number(m.match(/Take Profit <b>([\d.]+)</)?.[1]);
  check(sl > 11.793 && tp < 11.793, `SL/TP đúng phía SHORT (SL ${sl} > entry > TP ${tp})`);
}

console.log("2. msgOpen — LONG prob 0.857 → giữ nguyên 85.7% theo phía LONG");
{
  const m = msgOpen(row("LONG", 0.857), 76755.1);
  check(m.includes("Prob 85.70% toward LONG 📈"), "LONG không bị đảo (emoji 📈 mới)");
}

console.log("3. msgDca — SHORT model confirm prob 0.35 → hiển thị 65.0% theo phía");
{
  const m = msgDca(row("SHORT", 0.35), 11.9, 11.793, { prob: 0.35, auc: 0.78, acc: 75 }, 1, 2, "near");
  check(m.includes("Prob 65.00% toward SHORT 📉"), "confirm DCA theo phía (emoji 📉 mới)", m.split("\n").at(-1) ?? "");
  check(m.includes("Model still confirms ·"), "cú pháp dòng model mới");
}

console.log("4. msgLlmVeto — bias SHORT prob 0.2 → hiển thị 80.0% theo phía");
{
  const r = {
    symbol: "LINKUSDT",
    interval: "15m",
    bias: "SHORT",
    prob: 0.2,
    auc: 0.78,
    acc: 75.0,
    score: 61.7,
  } as unknown as ScanRow;
  const v = { reasons: ["rủi ro hơi cao"] } as unknown as LlmVerdict;
  const m = msgLlmVeto(r, v);
  check(m.includes("Prob 80.00% toward SHORT 📉"), "veto theo phía (emoji 📉 mới)", m.split("\n").find((l) => l.includes("Model:")) ?? "");
}

console.log("5. NEUTRAL — không có phía để đảo, giữ prob thô");
{
  const r = {
    symbol: "BTCUSDT",
    interval: "1h",
    bias: "NEUTRAL",
    prob: 0.5,
    auc: 0.7,
    acc: 60.0,
    score: 40.0,
  } as unknown as ScanRow;
  const v = { reasons: [] } as unknown as LlmVerdict;
  const m = msgLlmVeto(r, v);
  check(m.includes("Prob 50.00% ·") && !m.includes("toward"), "NEUTRAL prob thô", m.split("\n").find((l) => l.includes("Model:")) ?? "");
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
