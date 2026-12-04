// ─── /api/telegram/webhook — nhan Telegram update (callback_query inline keyboard) ──
// tgMainKeyboard() ban 4 nut callback_data (tg_train/tg_balance/tg_roi/tg_audit) —
// before 0.3.54 CHUA CO handler nao (bot only gui di, not nhan ve). Route this hoan
// chinh mach: Telegram POST update up here → answerCallbackQuery (tat spinner) +
// gui lai so lieu tuong ung nut.
//
// Dang ky webhook above VPS (domain public already has Caddy/cloudflared):
//   SECRET=$(openssl rand -hex 16)   # luu enter TELEGRAM_WEBHOOK_SECRET roi restart app
//   curl -s "https://api.telegram.org/bot<TOKEN>/setWebhook" \
//     -d "url=https://<domain>/api/telegram/webhook" \
//     -d "secret_token=$SECRET"
//
// Safe: (1) if dat TELEGRAM_WEBHOOK_SECRET then header
// X-Telegram-Bot-Api-Secret-Token must khop; (2) CHI tra loi callback tu chat DA
// LINK (effectiveChatId) — chat la only is tat spinner; (3) toan bo reply is
// DOC-THONG-KE, not has action nang (not train LLM, not goi Binance).

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { effectiveChatId, effectiveToken, tgApi } from "@/lib/telegram-store";
import { readUnifiedSettled } from "@/lib/unified-balance";
import { getLocked } from "@/lib/staking";

export const dynamic = "force-dynamic";

const BOOKS: Array<{ k: string; model: string; col: string }> = [
  { k: "A", model: "vulcanBook", col: "roePct" },
  { k: "B", model: "autoTrade", col: "pnlPct" },
  { k: "C", model: "wyckoffBook", col: "pnlPct" },
  { k: "D", model: "liquidBook", col: "pnlPct" },
];

const fmtU = (n: number): string => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sgn = (n: number): string => `${n >= 0 ? "+" : ""}${n.toFixed(2)}`;

/** Σ closed per book theo chuan single ledger: S × pct/100 (pct = pnlPct/roePct) */
async function bookAgg(): Promise<Array<{ k: string; closed: number; wins: number; roi: number; usd: number }>> {
  const out: Array<{ k: string; closed: number; wins: number; roi: number; usd: number }> = [];
  for (const b of BOOKS) {
    try {
      const rows: any[] = await (db as any)[b.model].findMany({ where: { status: "closed" }, select: { stakeAmt: true, [b.col]: true } });
      let closed = 0, wins = 0, roi = 0, usd = 0;
      for (const r of rows) {
        const pct = Number(r[b.col]);
        if (!Number.isFinite(pct)) continue;
        closed++;
        if (pct > 0) wins++;
        roi += pct;
        const s = Number(r.stakeAmt);
        if (Number.isFinite(s) && s > 0) usd += (s * pct) / 100; // row co thieu stakeAmt → gop 0, not bia
      }
      out.push({ k: b.k, closed, wins, roi: Math.round(roi * 100) / 100, usd: Math.round(usd * 100) / 100 });
    } catch {
      out.push({ k: b.k, closed: 0, wins: 0, roi: 0, usd: 0 });
    }
  }
  return out;
}

async function buildReply(data: string): Promise<string> {
  if (data === "tg_balance" || data === "tg_audit") {
    const u = await readUnifiedSettled().catch(() => null);
    if (!u) return "💰 Could not read wallet — try again later.";
    const locked = await getLocked().catch(() => 0);
    const equity = Math.round((u.balance + locked) * 100) / 100;
    const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } }).catch(() => null);
    const start = wallet?.capital ?? 1000;
    if (data === "tg_balance") {
      // Net ROI trên EQUITY thật (Free + Locked) — không dùng u.netPnlPct vì số
      // đó = (free-cash − start)/start: margin đang lock bị đếm thành "lỗ" giả
      // khi có lệnh mở (free đã bị staking.lockStake trừ đi).
      const netRoiEquity = start > 0 ? ((equity - start) / start) * 100 : 0;
      return [
        "💰 <b>Balance — paper ledger ABCD</b>",
        `Equity: <b>${fmtU(equity)} USDT</b> · Free: ${fmtU(u.balance)} · Locked: ${fmtU(locked)}`,
        `Closed: ${u.closed} · WR: ${u.closed ? `${u.winRate.toFixed(2)}%` : "—"} · Net ROI: ${sgn(Math.round(netRoiEquity * 100) / 100)}%`,
      ].join("\n");
    }
    // tg_audit — bat bien B = Free + Locked, drift = Free − (start + realized − Locked)
    const agg = await bookAgg();
    const realized = Math.round(agg.reduce((a, b) => a + b.usd, 0) * 100) / 100;
    const expectedFree = Math.round((start + realized - locked) * 100) / 100;
    const drift = Math.round((u.balance - expectedFree) * 100) / 100;
    const lines = [
      "🔍 <b>Audit ledger</b>",
      `Start: ${fmtU(start)} · Realized: ${sgn(realized)} · Locked: ${fmtU(locked)}`,
      `Free: ${fmtU(u.balance)} (expected ${fmtU(expectedFree)}) → <b>${Math.abs(drift) <= 0.05 ? "✅ OK" : `⚠️ drift ${sgn(drift)}`}</b>`,
      "",
      ...agg.map((b) => `${b.k}: ${b.closed} closed · WR ${b.closed ? `${((b.wins / b.closed) * 100).toFixed(1)}%` : "—"} · ${sgn(b.usd)} USDT`),
    ];
    return lines.join("\n");
  }
  if (data === "tg_roi") {
    const agg = await bookAgg();
    const totU = agg.reduce((a, b) => a + b.usd, 0);
    const totC = agg.reduce((a, b) => a + b.closed, 0);
    const totW = agg.reduce((a, b) => a + b.wins, 0);
    return [
      "📈 <b>Ledger ROI (closed, all-time)</b>",
      ...agg.map((b) => `${b.k}: ${b.closed} trades · ΣROI ${sgn(b.roi)}% · ${sgn(b.usd)} USDT`),
      "",
      `Total: ${totC} closed · WR ${totC ? `${((totW / totC) * 100).toFixed(2)}%` : "—"} · <b>${sgn(Math.round(totU * 100) / 100)} USDT</b>`,
    ].join("\n");
  }
  if (data === "tg_train") {
    return [
      "🧠 <b>Train</b> runs on web to avoid clobbering the LLM job from Telegram:",
      "open <b>/auto → AI panel</b> and press Train (progress + logs).",
    ].join("\n");
  }
  return `❓ Button not supported: ${data.slice(0, 32)}`;
}

export async function POST(req: NextRequest) {
  // Telegram only need 200 fast — moi xu ly goi in try, error not vang exit
  try {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
    if (secret) {
      const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
      if (got !== secret) return NextResponse.json({ ok: false }, { status: 401 });
    }
    let up: any = null;
    try { up = await req.json(); } catch {}
    const cb = up?.callback_query;
    if (!cb?.id) return NextResponse.json({ ok: true }); // message/other update — skip
    const tok = effectiveToken().token;
    const bound = effectiveChatId().id;
    const chatId = String(cb?.message?.chat?.id ?? "");
    const data = String(cb?.data ?? "");
    if (!tok) return NextResponse.json({ ok: true });
    if (!bound || chatId !== String(bound)) {
      // chat la: only tat spinner, not lo so lieu
      await tgApi("answerCallbackQuery", { callback_query_id: String(cb.id), text: "This chat is not linked to the bot" });
      return NextResponse.json({ ok: true });
    }
    let text: string;
    try { text = await buildReply(data); } catch { text = "⚠️ Data read error — try again later."; }
    await Promise.allSettled([
      tgApi("answerCallbackQuery", { callback_query_id: String(cb.id) }),
      tgApi("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
    ]);
  } catch {}
  return NextResponse.json({ ok: true });
}
