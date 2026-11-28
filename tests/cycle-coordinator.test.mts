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
