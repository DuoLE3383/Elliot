# Elliott Requirements

## Purpose

Elliott is a simulation-first cryptocurrency trading workbench for researching
market behavior, evaluating trading strategies, and managing paper trades
before optionally mirroring Book B activity to Binance Futures.

## Initial requirements

### Market and analysis

- Display live Binance market data without requiring trading credentials.
- Provide interactive candles, watchlists, signals, and open-position summaries.
- Expose technical-analysis metrics, Wyckoff phases and events, market breadth,
  session statistics, and signal history.
- Support XGBoost scans across watched symbol/timeframe combinations.

### Trading simulation

- Maintain paper-trading books for the Vulcan, Elliott/XGBoost, and Wyckoff
  strategies.
- Apply shared quality, risk, cooldown, duplicate-position, margin, and chase
  protections before opening positions.
- Support stop-loss, take-profit, trailing-stop, partial-exit, DCA, reversal,
  and cooldown behavior.
- Show cycle status, opened positions, blocked candidates, and engine history.

### Optional execution and notifications

- Keep live execution disabled unless the account and permissions are
  explicitly configured and confirmed.
- When enabled, mirror supported Book B paper entries and exits to Binance
  Futures.
- Send trade alerts, status updates, and periodic summaries through Telegram.

### Reliability and maintainability

- Keep the existing Next.js, React, TypeScript, Tailwind, Prisma, and SQLite
  architecture as the application foundation.
- Keep server-side trading and scanning logic isolated from UI components.
- Preserve English-only user-facing status messages.
- Validate changes with the repository's TypeScript, lint, and focused test
  commands.

## Success criteria

Phase 1 is complete when the repository has a documented foundation, its
existing application structure remains intact, and focused validation can be
run using the commands documented in `README.md`.

The broader project succeeds when users can research market data, compare
strategy books, safely simulate entries and exits, inspect why candidates were
accepted or blocked, and explicitly opt into live mirroring only after the
paper workflow is understood.
