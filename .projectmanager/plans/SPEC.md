# Elliott Technical Specification

## Command Brief

### Goal

Give Elliott users a concise operational summary that answers:

1. Is the engine running, waiting, or stopped?
2. Which mode is active: LIVE or DRY-RUN?
3. Is any position currently open?
4. When is the next cycle?
5. What did the latest candidate gate accept or reject?
6. What is the most useful next action?

### Data Sources

- `/api/engine`: engine synchronization, cycle timing/status, live state, books,
  breadth, latest LLM decision, and worker/job state.
- `/api/autotrade?part=open`: open Book B position summary.
- Existing page state: dry-run configuration and open Book counts.

### UI Contract

The brief is a read-only card near the top of `/auto`.

Fields:

- `mode`: `"LIVE"` or `"DRY-RUN"`
- `engine`: `"Running"`, `"Stopped"`, or `"Not synced"`
- `openPosition`: open-position symbol/side or `null`
- `nextCycleAt`: epoch milliseconds or `null`
- `latestOutcome`: pass/block status, symbol, timeframe, side, reason, and age
- `attention`: short human-readable next action

The card must show stale or unavailable data honestly. It must not infer a live
connection solely from configuration.

### Behavior

- Poll engine and open-position endpoints every 15 seconds.
- Preserve the last valid snapshot while a request is briefly unavailable.
- Provide a single refresh action for manual updates.
- Never mutate engine, wallet, book, or LIVE state.
- Use English-only labels consistent with the repository.

### Acceptance Criteria

- The card renders in desktop and mobile layouts.
- Missing engine data produces a clear unavailable state.
- Stopped engines do not appear as healthy.
- Open-risk status distinguishes a live open position from no open position.
- Existing `npm test`, type-check, lint, and build behavior is preserved.

### Recent Changes
- The Command Brief implementation is actively being developed, with recent changes in `src/lib/command-brief.ts` indicating successful integration and testing.

---