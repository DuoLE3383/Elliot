import assert from "node:assert/strict";
import { createCycleCoordinator } from "../src/lib/cycle-coordinator";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function testForceRequestQueuesAnotherCycle() {
  const gate = deferred();
  let runs = 0;
  const coordinator = createCycleCoordinator(async () => {
    runs += 1;
    if (runs === 1) await gate.promise;
  }, () => 1);

  const first = coordinator.request();
  await Promise.resolve();
  const queued = coordinator.request(true);
  gate.resolve();
  await Promise.all([first, queued]);
  assert.equal(runs, 2);
}

async function testConsumedScanDoesNotQueueRedundantCycle() {
  const gate = deferred();
  let scanVersion = 1;
  let runs = 0;
  const coordinator = createCycleCoordinator(async () => {
    runs += 1;
    if (runs === 1) await gate.promise;
  }, () => scanVersion);

  const first = coordinator.request();
  await Promise.resolve();
  scanVersion = 2;
  const scanRequest = coordinator.request();
  coordinator.markScanConsumed();
  gate.resolve();
  await Promise.all([first, scanRequest]);
  assert.equal(runs, 1);
}

async function testNewScanAfterConsumptionQueuesAnotherCycle() {
  const gate = deferred();
  let scanVersion = 1;
  let runs = 0;
  const coordinator = createCycleCoordinator(async () => {
    runs += 1;
    if (runs === 1) await gate.promise;
  }, () => scanVersion);

  const first = coordinator.request();
  await Promise.resolve();
  scanVersion = 2;
  void coordinator.request();
  coordinator.markScanConsumed();
  scanVersion = 3;
  const newScanRequest = coordinator.request();
  gate.resolve();
  await Promise.all([first, newScanRequest]);
  assert.equal(runs, 2);
}

await testForceRequestQueuesAnotherCycle();
console.log("PASS forced request queues another cycle");
await testConsumedScanDoesNotQueueRedundantCycle();
console.log("PASS consumed scan does not queue a redundant cycle");
await testNewScanAfterConsumptionQueuesAnotherCycle();
console.log("PASS a newer scan after consumption queues another cycle");
console.log("3 passed, 0 failed");


async function testStaleScanConsumptionKeepsQueue() {
  // N1 — cycle 1 consumed scan v1 while scan v2 landed mid-run and queued a
  // request: markScanConsumed(v1) must KEEP that queued request so the next
  // do-while round consumes v2 (the old markScanConsumed() swallowed it by
  // reading the newest version and clearing the queue unconditionally).
  let runs = 0;
  let scanVersion = 1;
  const coordinator = createCycleCoordinator(async () => {
    runs += 1;
    const consumed = scanVersion; // engine reads rows at cycle start
    if (runs === 1) {
      scanVersion = 2; // scan v2 lands DURING cycle 1
      await Promise.resolve(); // the queued request arrives mid-run
      const second = coordinator.request(); // v2 != activeScanVersion(1) → queued
      coordinator.markScanConsumed(consumed); // engine marks what it consumed
      void second;
    } else {
      coordinator.markScanConsumed(consumed);
    }
  }, () => scanVersion);

  await coordinator.request();
  // give the finally-restart microtask a chance to run the queued rerun
  for (let i = 0; i < 5; i++) await Promise.resolve();
  if (runs < 2) throw new Error(`expected rerun for scan v2, ran ${runs}`);
  console.log("PASS stale-scan consumption keeps the queue for a newer scan");
}

await testStaleScanConsumptionKeepsQueue();
