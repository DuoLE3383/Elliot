# Elliott Project Vision

## Overview

Elliott is a simulation-first cryptocurrency trading workbench that helps users
research market behavior, compare strategy books, manage paper positions, and
optionally mirror approved Book B activity to Binance Futures.

The product should feel like a calm, trustworthy trading control room: every
important decision is explainable, every live action is guarded, and users can
move from market context to risk to outcome without interpreting a wall of
technical panels.

## Key Features

- Live Binance market dashboard with charts, signals, watchlists, and sessions.
- Server-side XGBoost scanning, ranking, training, and trade-cycle coordination.
- Four comparable strategy books: Vulcan, Elliott, Wyckoff, and Liquid.
- Paper execution with DCA, trailing stops, partial exits, reversals, and risk
  controls.
- Optional confirmed Binance Futures mirroring for Book B.
- Telegram alerts, analytics, journal, autopsy, and strategy evolution tools.

## Success Criteria

Users can understand the current engine state within seconds, explain why a
trade was accepted or blocked, inspect strategy performance without scattered
workflows, and enable live execution only after clear safety confirmation.

The system remains reliable across restarts, uses one backend source of truth,
preserves paper/live separation, and passes focused tests plus type and lint
validation.

## Future Enhancements

1. **Command Brief** (High impact)  
   A one-screen mission summary combining engine status, next cycle, open risk,
   latest gate outcome, and the most useful next action.

2. **Trade Story Timeline** (High impact)  
   Show each position as a chronological story: entry rationale, gate checks,
   DCA/trailing decisions, alerts, exit reason, and lessons learned.

3. **Personalized Market Morning Brief** (High impact)  
   Generate a scheduled digest of session state, breadth, strongest confluence,
   blocked candidates, open positions, and risk exposure.

4. **Strategy Regime Navigator** (High impact)  
   Recommend which strategy book is statistically appropriate for the current
   trend, volatility, and market regime instead of asking users to infer it.

5. **Risk Before/After Simulator** (Medium impact)  
   Preview proposed position size, liquidation distance, portfolio heat, and
   drawdown impact before manual or automated entry.

6. **Cross-Session Learning Cards** (Medium impact)  
   Convert repeated autopsy findings into concise, dismissible learning cards
   with evidence and confidence.

7. **Mobile Focus Mode** (Medium impact)  
   A compact watchlist with only open risk, latest signal, and one-tap navigation
   to the relevant detailed page.

8. **Engine Health SLOs** (Medium impact)  
   Surface scan freshness, API failures, worker availability, Telegram delivery,
   database health, and stale-price risk as service indicators.

9. **Scenario Replay** (Medium impact)  
   Replay a historical market window through a selected strategy configuration
   and compare counterfactual outcomes.

10. **Explainable Signal Cards** (Medium impact)  
   Replace score-only displays with weighted signal factors, confidence, invalidation
   level, and the conditions that would cancel the setup.
