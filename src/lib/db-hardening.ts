// ─── DB HARDENING (0.2.92) — cac ham thuan, not dung Prisma ────────────────
// Boi canh 09/11: /opt/elliott/data/custom.db error SQLITE_CORRUPT 779
// ("database disk image is malformed") when reset_capital goi deleteMany —
// read still chay, write dung trang/index hong new no → HTTP 500 tran, UI only biet
// "failed". Ba lop phong o here + db.ts:
//   1) WAL + busy_timeout + synchronous=NORMAL luc boot.
//   2) PRAGMA integrity_check luc boot + backup VACUUM INTO each ngay (giu 7).
//   3) isCorruptDbError → route reset/reset_capital tra 503 + huong dan.

/** Nhan dien error SQLite hong file tu moi dang error Prisma nem exit. */
export function isCorruptDbError(e: unknown): boolean {
  const msg =
    e instanceof Error
      ? e.message
      : typeof e === "string"
        ? e
        : typeof e === "object" && e != null && "message" in e
          ? String((e as { message: unknown }).message)
          : "";
  return /disk image is malformed|malformed database|file is not a database|database file is corrupt|image is malformed/i.test(
    msg,
  );
}

/** Huong dan phuc hoi ngan gon tra ve cho UI/API when DB hong. */
export function corruptDbHint(dbPath = "/opt/elliott/data/custom.db"): string {
  return (
    `File SQLite is hong (database disk image is malformed). ` +
    `Edit: pm2 stop elliott && cp ${dbPath} ~/custom.db-CORRUPT.bak && ` +
    `sqlite3 ${dbPath} ".recover" | sqlite3 ${dbPath}.fixed && ` +
    `sqlite3 ${dbPath}.fixed "PRAGMA integrity_check" && ` +
    `mv ${dbPath} ${dbPath}.corrupt && mv ${dbPath}.fixed ${dbPath} && rm -f ${dbPath}-wal ${dbPath}-shm && pm2 start elliott`
  );
}

/** Ten file backup theo ngay — 1 file/ngay (VACUUM INTO not write de is). */
export function backupFileName(d: Date): string {
  return `elliott-${d.toISOString().slice(0, 10)}.db`;
}

/**
 * Chon danh sach file backup old need xoa, giu lai `keep` ban new most.
 * Ten file dang elliott-YYYY-MM-DD.db — sap chuoi decrease dan chinh is thu tu
 * thoi gian. Tra ve phan thua (old most before).
 */
export function selectBackupsToPrune(names: string[], keep: number): string[] {
  if (keep <= 0) return [...names];
  return [...names].sort().reverse().slice(keep);
}
