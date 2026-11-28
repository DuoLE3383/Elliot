# Elliott Trading Workbench

Elliott is a simulation-first cryptocurrency trading workbench. It combines market charts, technical analysis, an XGBoost scan engine, paper-trading books, trade analytics, and optional Binance Futures execution. The application interface and user-facing status messages are English-only.

Public market data is read from Binance without trading credentials. API credentials are only needed for the optional LIVE mode.

## Features

- **Market dashboard** — interactive candles, UT Bot signals, SMA gates, watchlists, live market data, and open-position summaries.
- **Technical analysis** — Deep Analysis metrics, Wyckoff phases and events, market breadth, session statistics, and signal history.
- **XGBoost scan engine** — evaluates watched symbol/timeframe combinations, ranks candidates, and applies shared quality thresholds and risk filters.
- **Scan-to-entry flow** — a completed full scan requests an entry cycle immediately. Candidates pass through the engine's filters before a position is opened. When a valid scan price is available, the engine enters at the current market price if it is within 1% of the scan price; otherwise, it waits for price to return to that range. If scan price is unavailable, the engine uses the current market price.
- **Position management** — paper positions support stop-loss/take-profit levels, trailing stops, partial exits, DCA rules, reversals, cooldowns, and margin checks.
- **Paper-trading books** — Book A uses the Vulcan breakout strategy, Book B uses the Elliott/XGBoost engine, and Book C uses the Wyckoff strategy. The Arena page compares book performance.
- **Optional LIVE mode** — Book B paper entries and exits can be mirrored to Binance Futures after the live account and trading permissions are configured and confirmed.
- **Research and risk tools** — statistics, trade journal, Strategy Lab, parameter tuning, evolution monitoring, autopsy insights, and optional LLM risk review.
- **Telegram notifications** — trade alerts, status updates, and periodic summaries.
- **Cycle visibility** — the Auto page shows recent opened positions, blocked candidates, and engine status history.

### Entry filters

Passing the scan quality gate is not by itself an entry approval. The engine can also reject or defer a candidate based on model regression, noise, whale activity, cooldowns, chase protection, combo performance memory, strategy gates, risk review, duplicate-position checks, or available margin. The Auto page's cycle status and recent-block list show the latest recorded outcome.

## Application areas

- `/` — market dashboard, charts, signals, and watchlist.
- `/auto` — paper-trading controls, positions, recent activity, and book analytics.
- `/arena` — strategy-book comparison.
- `/stats` — performance statistics, equity and trade-journal analysis.
- `/ai` — engine controls, Strategy Lab, tuning, evolution, and risk-tool status.

## Architecture

| Area | Responsibility |
|---|---|
| `src/app/` | Next.js pages and API routes |
| `src/components/` | Dashboard, trading panels, charts, and reusable UI |
| `src/lib/engine.ts` | Server-side scanning, filtering, cycle scheduling, and position management |
| `src/lib/autotrade.ts` | Scan-row types, scoring, ranking, and shared trading decisions |
| `src/lib/entry-funnel.ts` | Market-entry versus scan-price waiting decision |
| `src/lib/cycle-coordinator.ts` | Single-flight coordination for entry cycles |
| `src/lib/locales/` | English UI dictionary, grouped by feature |
| `src/workers/` | XGBoost worker implementations |
| `tests/` | Focused entry-flow and cycle-coordination tests |

The application uses Next.js, React, TypeScript, Tailwind CSS, Prisma, and SQLite. XGBoost inference is implemented in TypeScript and can run through workers.

## Validation

```bash
npx tsc --noEmit
npm run lint
npx tsx tests/entry-funnel.test.mts
npx tsx tests/cycle-coordinator.test.mts
```

## License

See [LICENSE](LICENSE).
