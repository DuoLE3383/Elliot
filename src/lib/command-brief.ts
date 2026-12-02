export interface CommandBriefInput {
  synced: boolean;
  engineOn: boolean;
  liveOn: boolean;
  openCount: number;
  openSymbol: string | null;
  openSide: string | null;
  nextCycleAt: number | null;
  cycleStatus: string;
  llmVerdict: string | null;
  llmReason: string | null;
  llmAt: number | null;
  workerCount: number;
  activeJobs: number;
}

export function buildCommandBrief(input: CommandBriefInput): {
  state: "running" | "stopped" | "waiting" | "unavailable";
  attention: string;
} {
  if (!input.synced) {
    return { state: "unavailable", attention: "Wait for the engine to sync before enabling or trusting automation." };
  }
  if (!input.engineOn && !input.liveOn) {
    return { state: "stopped", attention: "The engine is stopped. Start ALL to begin dry-run cycles." };
  }
  if (input.openCount > 0) {
    const position = [input.openSymbol, input.openSide].filter(Boolean).join(" ");
    return {
      state: "running",
      attention: `Monitor ${position || "the open position"}. Risk management and exit rules remain active.`,
    };
  }
  if (input.llmVerdict === "skip") {
    return {
      state: "waiting",
      attention: `Latest gate veto: ${input.llmReason || "risk review skipped the setup"}. Stand by for the next cycle.`,
    };
  }
  if (input.activeJobs > 0) {
    return { state: "running", attention: "A backend job is active. Wait for it to finish before comparing stale results." };
  }
  if (input.nextCycleAt && input.nextCycleAt > Date.now()) {
    return { state: "running", attention: "No open position. The engine is watching its next eligible cycle." };
  }
  return { state: "waiting", attention: "The engine is enabled but no position and no recent cycle are available." };
}
