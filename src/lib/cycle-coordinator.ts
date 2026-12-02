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
    // N1 fix — caller truyen correct PHIEN BAN SCAN no already tieu thu (v.scan.at luc
    // read rows). Previous here ham read getScanVersion() MOI NHAT roi xoa queued:
    // if scan new luu correct between luc cycle read rows and luc mark, request of
    // scan new is nuot in when cycle vua chay dung scan old — trade new cho
    // toi nhip dinh ky ke tiep. Gio only xoa queued when scan current hanh chinh is
    // scan vua tieu thu; scan new hon then giu queued → do-while chay lai.
    activeScanVersion = version ?? getScanVersion();
    if (!forceQueued && getScanVersion() === activeScanVersion) queued = false;
  };

  return { request, markScanConsumed };
}
