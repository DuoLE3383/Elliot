// ─── /api/telegram/webhook — nhận Telegram update (callback_query inline keyboard) ──
// tgMainKeyboard() bắn 4 nút callback_data (tg_train/tg_balance/tg_roi/tg_audit) —
// trước 0.3.54 CHƯA CÓ handler nào (bot chỉ gửi đi, không nhận về). Route này hoàn
// chỉnh mạch: Telegram POST update lên đây → answerCallbackQuery (tắt spinner) +
// gửi lại số liệu tương ứng nút.
//
// Đăng ký webhook trên VPS (domain public đã có Caddy/cloudflared):
//   SECRET=$(openssl rand -hex 16)   # lưu vào TELEGRAM_WEBHOOK_SECRET rồi restart app
//   curl -s "https://api.telegram.org/bot<TOKEN>/setWebhook" \
//     -d "url=https://<domain>/api/telegram/webhook" \
//     -d "secret_token=$SECRET"
//
// An toàn: (1) nếu đặt TELEGRAM_WEBHOOK_SECRET thì header
// X-Telegram-Bot-Api-Secret-Token phải khớp; (2) CHỈ trả lời callback từ chat ĐÃ
// LINK (effectiveChatId) — chat lạ chỉ được tắt spinner; (3) toàn bộ reply là
// ĐỌC-THÔNG-KÊ, không có action nặng (không train LLM, không gọi Binance).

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

/** Σ closed per book theo chuẩn single ledger: S × pct/100 (pct = pnlPct/roePct) */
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
        if (Number.isFinite(s) && s > 0) usd += (s * pct) / 100; // row cổ thiếu stakeAmt → góp 0, không bịa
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
    if (!u) return "💰 Chưa đọc được ví — thử lại sau.";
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
        "💰 <b>Balance — sổ giấy ABCD</b>",
        `Equity: <b>${fmtU(equity)} USDT</b> · Free: ${fmtU(u.balance)} · Locked: ${fmtU(locked)}`,
        `Closed: ${u.closed} · WR: ${u.closed ? `${u.winRate.toFixed(2)}%` : "—"} · Net ROI: ${sgn(Math.round(netRoiEquity * 100) / 100)}%`,
      ].join("\n");
    }
    // tg_audit — bất biến B = Free + Locked, drift = Free − (start + realized − Locked)
    const agg = await bookAgg();
    const realized = Math.round(agg.reduce((a, b) => a + b.usd, 0) * 100) / 100;
    const expectedFree = Math.round((start + realized - locked) * 100) / 100;
    const drift = Math.round((u.balance - expectedFree) * 100) / 100;
    const lines = [
      "🔍 <b>Audit ledger</b>",
      `Start: ${fmtU(start)} · Realized: ${sgn(realized)} · Locked: ${fmtU(locked)}`,
      `Free: ${fmtU(u.balance)} (kỳ vọng ${fmtU(expectedFree)}) → <b>${Math.abs(drift) <= 0.05 ? "✅ OK" : `⚠️ lệch ${sgn(drift)}`}</b>`,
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
      "📈 <b>ROI theo sổ (closed, all-time)</b>",
      ...agg.map((b) => `${b.k}: ${b.closed} lệnh · ΣROI ${sgn(b.roi)}% · ${sgn(b.usd)} USDT`),
      "",
      `Tổng: ${totC} closed · WR ${totC ? `${((totW / totC) * 100).toFixed(2)}%` : "—"} · <b>${sgn(Math.round(totU * 100) / 100)} USDT</b>`,
    ].join("\n");
  }
  if (data === "tg_train") {
    return [
      "🧠 <b>Train</b> chạy trên web để tránh đè job LLM từ Telegram:",
      "mở <b>/auto → panel AI</b> và bấm Train (chạy có tiến độ, có log).",
    ].join("\n");
  }
  return `❓ Nút chưa hỗ trợ: ${data.slice(0, 32)}`;
}

export async function POST(req: NextRequest) {
  // Telegram chỉ cần 200 nhanh — mọi xử lý gói trong try, lỗi không văng ra
  try {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
    if (secret) {
      const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
      if (got !== secret) return NextResponse.json({ ok: false }, { status: 401 });
    }
    let up: any = null;
    try { up = await req.json(); } catch {}
    const cb = up?.callback_query;
    if (!cb?.id) return NextResponse.json({ ok: true }); // message/other update — bỏ qua
    const tok = effectiveToken().token;
    const bound = effectiveChatId().id;
    const chatId = String(cb?.message?.chat?.id ?? "");
    const data = String(cb?.data ?? "");
    if (!tok) return NextResponse.json({ ok: true });
    if (!bound || chatId !== String(bound)) {
      // chat lạ: chỉ tắt spinner, không lộ số liệu
      await tgApi("answerCallbackQuery", { callback_query_id: String(cb.id), text: "Chat này chưa liên kết với bot" });
      return NextResponse.json({ ok: true });
    }
    let text: string;
    try { text = await buildReply(data); } catch { text = "⚠️ Lỗi đọc dữ liệu — thử lại sau."; }
    await Promise.allSettled([
      tgApi("answerCallbackQuery", { callback_query_id: String(cb.id) }),
      tgApi("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
    ]);
  } catch {}
  return NextResponse.json({ ok: true });
}
