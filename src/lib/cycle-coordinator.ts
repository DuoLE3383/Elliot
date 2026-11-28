export function createCycleCoordinator(runCycle: () => Promise<void>, getScanVersion: () => number) {
  let inFlight: Promise<void> | null = null;
  let queued = false;
  let forceQueued = false;
  let activeScanVersion = 0;

  const request = async (force = false): Promise<void> => {
    if (inFlight) {
      if (force) {
        queued = true;
        forceQueued = true;
      } else if (getScanVersion() !== activeScanVersion) {
        queued = true;
      }
      await inFlight;
      return;
    }

    const current = (async () => {
      do {
        queued = false;
        forceQueued = false;
        activeScanVersion = getScanVersion();
        await runCycle();
      } while (queued);
    })();
    inFlight = current;

    try {
      await current;
    } finally {
      const shouldRerun = queued;
      const rerunForced = forceQueued;
      inFlight = null;
      if (shouldRerun) await request(rerunForced);
    }
  };

  const markScanConsumed = (version?: number): void => {
    // N1 fix — caller truyền đúng PHIÊN BẢN SCAN nó đã tiêu thụ (v.scan.at lúc
    // đọc rows). Trước đây hàm đọc getScanVersion() MỚI NHẤT rồi xóa queued:
    // nếu scan mới lưu đúng giữa lúc cycle đọc rows và lúc mark, request của
    // scan mới bị nuốt trong khi cycle vừa chạy dùng scan cũ — lệnh mới chờ
    // tới nhịp định kỳ kế tiếp. Giờ chỉ xóa queued khi scan hiện hành chính là
    // scan vừa tiêu thụ; scan mới hơn thì giữ queued → do-while chạy lại.
    activeScanVersion = version ?? getScanVersion();
    if (!forceQueued && getScanVersion() === activeScanVersion) queued = false;
  };

  return { request, markScanConsumed };
}
