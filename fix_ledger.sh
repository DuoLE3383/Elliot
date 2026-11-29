#!/bin/bash
# KHÔNG dùng set -e. Kiểm tra thủ công.

echo "=== BƯỚC 1: Sửa API để tính toán chuẩn Freqtrade ==="
python3 - <<'PY'
import re
path = "src/app/api/capital/route.ts"
with open(path) as f:
    src = f.read()

# Ghi đè hoàn toàn hàm dryStats
pattern = re.compile(r'async function dryStats\(\): Promise<Body> \{.*?\n\}', re.DOTALL)
match = pattern.search(src)

new_dry_stats = '''async function dryStats(): Promise<Body> {
  const wallet = await db.dryRunState.findUnique({ where: { id: "wallet" } });
  const start = wallet?.capital ?? 1000;
  
  const settledRow = await db.dryRunState.findUnique({ where: { id: "wallet-settled" } });
  const available = settledRow?.capital ?? start;

  // 1. Tính Locked (Open Trade Value)
  let locked = 0;
  const models = ["autoTrade", "vulcanBook", "wyckoffBook", "liquidBook"] as const;
  for (const model of models) {
    const rows: any[] = await (db as any)[model].findMany({ where: { status: "open" }, select: { stakeAmt: true } });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      if (Number.isFinite(s) && s > 0) locked += s;
    }
  }
  locked = Math.round(locked * 100) / 100;

  // 2. Total Balance = Available + Locked
  const equity = Math.round((available + locked) * 100) / 100;
  
  // 3. PnL = Equity - Start
  const pnl = Math.round((equity - start) * 100) / 100;
  const roi = start > 0 ? (pnl / start) * 100 : null;

  // 4. Tính winrate và PnL từng sổ từ Database
  let totalClosed = 0;
  let totalWins = 0;
  const books = { A: { pnl: 0, closed: 0, wins: 0 }, B: { pnl: 0, closed: 0, wins: 0 }, C: { pnl: 0, closed: 0, wins: 0 }, D: { pnl: 0, closed: 0, wins: 0 } };
  
  const bookMap: Record<string, keyof typeof books> = {
    "vulcanBook": "A", "autoTrade": "B", "wyckoffBook": "C", "liquidBook": "D"
  };
  const pnlCols: Record<string, string> = {
    "vulcanBook": "roePct", "autoTrade": "pnlPct", "wyckoffBook": "pnlPct", "liquidBook": "pnlPct"
  };

  for (const model of models) {
    const col = pnlCols[model];
    const key = bookMap[model];
    const rows: any[] = await (db as any)[model].findMany({ where: { status: "closed" }, select: { stakeAmt: true, [col]: true } });
    for (const r of rows) {
      const s = Number(r.stakeAmt ?? 0);
      const pct = Number(r[col] ?? 0);
      if (s > 0) {
        const pnlVal = (s * pct) / 100;
        books[key].pnl += pnlVal;
        books[key].closed++;
        totalClosed++;
        if (pct > 0) {
          books[key].wins++;
          totalWins++;
        }
      }
    }
  }

  const formatBook = (k: keyof typeof books): Book => {
    const b = books[k];
    return { 
      pnlUsd: Math.round(b.pnl * 100) / 100, 
      closed: b.closed, 
      wr: b.closed > 0 ? (b.wins / b.closed) * 100 : null 
    };
  };

  return {
    mode: "dry",
    equity: equity,
    startEquity: start,
    pnlUsd: pnl,
    realizedPnl: Math.round((equity - start) * 100) / 100, // Tạm tính
    unrealizedPnl: 0, 
    roiPct: roi,
    winRate: totalClosed > 0 ? (totalWins / totalClosed) * 100 : null,
    closed: totalClosed,
    books: { A: formatBook("A"), B: formatBook("B"), C: formatBook("C"), D: formatBook("D") },
  };
}'''

if match:
    src = src[:match.start()] + new_dry_stats + src[match.end():]
    with open(path, "w") as f:
        f.write(src)
    print("✅ Đã ghi đè API để tính toán theo chuẩn Freqtrade.")
else:
    print("⚠️ Không tìm thấy hàm dryStats.")
PY

echo -e "\n=== BƯỚC 2: Cập nhật lại DB về đúng chuẩn ==="
python3 - <<'PY'
import sqlite3

DB_PATH = "/opt/elliott/data/custom.db"
con = sqlite3.connect(DB_PATH)
cursor = con.cursor()

wallet = cursor.execute("SELECT capital FROM DryRunState WHERE id='wallet'").fetchone()[0]

# Tính PnL đã đóng
realized_pnl = 0
for b, col in [('AutoTrade', 'pnlPct'), ('VulcanBook', 'roePct'), ('WyckoffBook', 'pnlPct'), ('LiquidBook', 'pnlPct')]:
    try:
        val = cursor.execute(f"SELECT COALESCE(SUM(stakeAmt*{col}/100),0) FROM {b} WHERE status='closed'").fetchone()[0]
        realized_pnl += val or 0
    except: pass

# Tính Locked
locked = 0
for b in ['AutoTrade', 'VulcanBook', 'WyckoffBook', 'LiquidBook']:
    try:
        val = cursor.execute(f"SELECT COALESCE(SUM(stakeAmt),0) FROM {b} WHERE status='open'").fetchone()[0]
        locked += val or 0
    except: pass

# Available = Start + Realized - Locked
correct_available = wallet + realized_pnl - locked

cursor.execute("UPDATE DryRunState SET capital = ? WHERE id = 'wallet-settled'", (correct_available,))
con.commit()
con.close()

print(f"✅ Đã cập nhật lại ví (Wallet-settled):")
print(f"   - Wallet gốc:     ${wallet:.2f}")
print(f"   - PnL thực tế:    ${realized_pnl:.2f}")
print(f"   - Locked (Margin):${locked:.2f}")
print(f"   - Available mới:  ${correct_available:.2f}")
print(f"   - Equity (Tổng):  ${correct_available + locked:.2f}")
PY

echo -e "\n=== BƯỚC 3: Kiểm tra TypeScript ==="
npx tsc --noEmit

echo -e "\n=== BƯỚC 4: Build và Restart ==="
npm run build && pm2 restart elliott && pm2 flush
