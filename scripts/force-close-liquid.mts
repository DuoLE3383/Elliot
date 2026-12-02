import { db } from "../src/lib/db";
import { settle as settleToWallet } from "../src/lib/staking";
import { liquidationClampPnl } from "../src/lib/liquidation";
const id = process.argv[2];
if (!id) { console.error("usage: npx tsx scripts/force-close-liquid.mts <liquidId>"); process.exit(1); }
const row: any = await db.liquidBook.findUnique({ where: { id } });
if (!row) { console.error("not found", id); process.exit(1); }
if (row.status !== "open") { console.error("already", row.status, id); process.exit(1); }
const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${row.symbol}`);
const j: any = await r.json();
const mark = Number(j.price);
if (!mark) { console.error("no mark", j); process.exit(1); }
const movePct = ((mark - row.entryPrice) / row.entryPrice) * 100;
const rawPnl = -movePct * 3 - 0.3;
const liq = liquidationClampPnl("SHORT", -movePct, 3);
const pnlPct = liq !== null ? liq : Math.max(-100, rawPnl);
const marginD = Number(row.stakeAmt ?? 0);
const claim = await db.liquidBook.updateMany({ where: { id, status: "open" }, data: { status: "closed", exitPrice: mark, exitTime: new Date(), exitKind: "manual", exitReason: "Manual force close from UI ghost", movePct, pnlPct, stakeAmt: marginD } });
if (claim.count === 0) { console.error("already closed by another path"); process.exit(1); }
const capAfter = await settleToWallet(marginD, pnlPct);
console.log(`[liquid] FORCE CLOSE manual ${row.symbol} @ ${mark} · move ${movePct.toFixed(2)}% · pnl ${pnlPct.toFixed(2)}% · S=${marginD.toFixed(2)} -> B=${capAfter.toFixed(2)}`);
