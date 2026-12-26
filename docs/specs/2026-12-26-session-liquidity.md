# Session liquidity v0.1.0

## Goal
Compare hourly and session liquidity on ten venues from public Siebly SDK data and produce guarded limit order schedules as a typed ESM package and CLI.

## Decisions
- Use completed UTC days, normalized base volume and quote turnover, five half-open sessions, and a separate current book snapshot. Rank hours by typical turnover relative to range and current execution costs. Disclose quote substitutions, incomplete data and estimate limitations.
- Report historical spread seasonality as a Roll-style close-return proxy, leaving it unavailable for insufficient or nonnegative covariance. Show sample counts alongside estimates.
- Keep fixtures deterministic and offline. Isolate venue errors and sanitize CLI output. Use SDK-native signing and attribution throughout.
- Default to previews. Require explicit live intent, credentials, fresh data, bounded order count and USD exposure, and a locked local ownership journal. Reserve exposure before submission and fail closed on ambiguous outcomes. Submit only due slices and allow cancellation only by journal reference.
- Limit each run to the current hour’s due slice. Cap order budgets at $100, plans and sessions at $200, UTC days at $300 and outstanding orders at five. Keep reserved exposure on submission errors and require a terminal status to free a confirmed order’s slot.
- Ship compiled ESM, declarations, CLI, README and MIT license.

## Acceptance criteria
All venues support public candles and books, comparable session profiles, ranked windows and SDK order templates. Fixture commands need no credentials or network. Live mutations enforce caps and ownership. Package consumers can run the binary and import the library.

## Test plan
Cover time boundaries, metrics, ranking, input validation, CSV escaping, fixture CLI, partial failures, journal safety and all SDKs' signed order requests offline. Gate real public checks on RUN_LIVE_TESTS=1. Verify the closed gate without calling production. Run typecheck, build, lint, npm test and inspect, install and smoke-test the packed package.
