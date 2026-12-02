import assert from "node:assert/strict";
import { buildCommandBrief } from "../src/lib/command-brief";

const base = {
  synced: true,
  engineOn: true,
  liveOn: false,
  openCount: 0,
  openSymbol: null,
  openSide: null,
  nextCycleAt: Date.now() + 60_000,
  cycleStatus: "waiting",
  llmVerdict: null,
  llmReason: null,
  llmAt: null,
  workerCount: 2,
  activeJobs: 0,
};

assert.equal(buildCommandBrief({ ...base, synced: false }).state, "unavailable");
assert.equal(buildCommandBrief({ ...base, engineOn: false, liveOn: false }).state, "stopped");
assert.equal(buildCommandBrief({ ...base, openCount: 1, openSymbol: "BTCUSDT", openSide: "LONG" }).state, "running");
assert.equal(buildCommandBrief({ ...base, llmVerdict: "skip", llmReason: "risk review" }).state, "waiting");

console.log("4 passed, 0 failed");
