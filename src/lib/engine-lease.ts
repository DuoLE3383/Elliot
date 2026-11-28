// ─── Engine lease (M1) — khoá cross-process cho scheduler ────────────────────
// instrumentation.ts chạy startEngineScheduler trong MỌI process Node: pm2
// cluster hoặc 2 deployment = 2 engine mở lệnh trùng nhau (leader.ts chỉ elect
// giữa các TAB trình duyệt, không chặn được server-side). Lease dùng một dòng
// DryRunState id "engine-lease" với heartbeat resetAt:
//   • claim khi row thiếu hoặc heartbeat hết hạn (> TTL)
//   • renew mỗi tick (UPDATE ... WHERE note = holder — atomic trong SQLite)
// Fail-open: lỗi DB (không đọc được lease) không được phép giết engine của một
// deployment đơn lẻ — chỉ log. Chỉ deployment ĐA instance mới cần nó.
import { db } from "./db";

const LEASE_ID = "engine-lease";
const LEASE_TTL_MS = 90_000;
const holder = `pid${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

/** Claim nếu trống/hết hạn; renew nếu đã là chủ. Trả true khi ta đang giữ lease. */
export async function holdEngineLease(): Promise<boolean> {
  const now = Date.now();
  const cutoff = new Date(now - LEASE_TTL_MS).toISOString();
  // 1) bảo đảm row tồn tại (heartbeat 1970 = claims được ngay)
  await db.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "DryRunState" ("id","capital","resetAt","note") VALUES (${JSON.stringify(LEASE_ID)}, 0, '1970-01-01 00:00:00.000 +00:00', 'lease')`,
  );
  // 2) CAS nguyên tử: claim khi heartbeat hết hạn, renew khi note là của ta
  const changed = await db.$executeRawUnsafe(
    `UPDATE "DryRunState" SET "resetAt" = ${JSON.stringify(new Date(now).toISOString())}, "note" = ${JSON.stringify(holder)} WHERE "id" = ${JSON.stringify(LEASE_ID)} AND ("resetAt" <= ${JSON.stringify(cutoff)} OR "note" = ${JSON.stringify(holder)})`,
  );
  return changed > 0;
}

export function engineLeaseHolder(): string {
  return holder;
}
