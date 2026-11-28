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

  const markScanConsumed = (): void => {
    activeScanVersion = getScanVersion();
    if (!forceQueued) queued = false;
  };

  return { request, markScanConsumed };
}
