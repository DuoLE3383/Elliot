// Engine lease - cross-process lock for scheduler
// instrumentation.ts runs startEngineScheduler in every Node process: pm2
// cluster or 2 deployments = 2 engines opening duplicate orders (leader.ts only elects
// between browser tabs, it does not block server-side). Lease uses one
// DryRunState row id "engine-lease" with heartbeat resetAt:
//   - claim when row missing or heartbeat expired (> TTL)
//   - renew every tick (UPDATE ... WHERE note = holder - atomic in SQLite)
// Fail-open: DB error (cannot read lease) must not kill engine of a
// single deployment - only log. Only multi-instance deployments need it.
import { db } from "./db";
const LEASE_ID = "engine-lease";
const LEASE_TTL_MS = 90_000;
const leaseGlobal = globalThis as { __elliottLeaseHolder?: string };
if (!leaseGlobal.__elliottLeaseHolder) {
  leaseGlobal.__elliottLeaseHolder = `pid${process.pid}`;
}
const holder = leaseGlobal.__elliottLeaseHolder;
/** Claim if empty/expired; renew if already owner. Return true when we hold lease. */
export async function holdEngineLease(): Promise<boolean> {
  const now = Date.now();
  const cutoff = new Date(now - LEASE_TTL_MS).toISOString();
  await db.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "DryRunState" ("id","capital","resetAt","note") VALUES (${JSON.stringify(LEASE_ID)}, 0, '1970-01-01 00:00:00.000 +00:00', 'lease')`,
  );
  const changed = await db.$executeRawUnsafe(
    `UPDATE "DryRunState" SET "resetAt" = ${JSON.stringify(new Date(now).toISOString())}, "note" = ${JSON.stringify(holder)} WHERE "id" = ${JSON.stringify(LEASE_ID)} AND ("resetAt" <= ${JSON.stringify(cutoff)} OR "note" = ${JSON.stringify(holder)})`,
  );
  return changed > 0;
}
export function engineLeaseHolder(): string {
  return holder;
}
