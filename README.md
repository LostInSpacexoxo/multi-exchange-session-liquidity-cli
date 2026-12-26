# multi-exchange-session-liquidity-cli

Compare spot liquidity by UTC hour and session on ten exchanges. The CLI and typed ESM library fetch public candles and order books without keys. Order templates default to a dry run.

> **Hyperliquid referral and 0.1% builder fee**
> On live orders or cancellations the Hyperliquid SDK can attempt to set the **SIEBLY** referral. It checks builder approval and may request approval in the background when given a main-wallet key. An approved builder can add **0.1%** to applicable trades. Agent wallets cannot grant this approval. Review the [SDK's referral and builder behavior](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) before using live mode.

## Install

Use Node.js 22.18 or newer. From npm, once v0.1.0 is published:

```sh
npm install multi-exchange-session-liquidity-cli
npx multi-exchange-session-liquidity-cli --help
npx multi-exchange-session-liquidity-cli windows --symbol BTC/USDT --top 3 --fixture
```

From GitHub, with Git installed:

```sh
npm install github:LostInSpacexoxo/multi-exchange-session-liquidity-cli
npx multi-exchange-session-liquidity-cli --help
```

## Compare markets

```sh
npx multi-exchange-session-liquidity-cli sessions --symbol BTC/USDT --days 7 --interval 1h --table
npx multi-exchange-session-liquidity-cli sessions --symbol BTC/USDT --interval 15m --exchanges binance,kraken --csv
npx multi-exchange-session-liquidity-cli sessions --symbol BTC/USDT --json --fixture
npx multi-exchange-session-liquidity-cli windows --symbol BTC/USDT --notional-usd 25000 --top 5 --json
npx multi-exchange-session-liquidity-cli windows --symbol BTC/USDT --top 3 --fixture
```

**Fixture output** from the last command, with synthetic prices and volumes:

```text
Fixture data
exchange  symbol    UTC    session            participationPct  spreadBps  slippageBps  exceedsDepth
bitget    BTCUSDT   14:00  US-Europe Overlap  0.59524           2.4        1.71434      false
okx       BTC-USDT  14:00  US-Europe Overlap  0.64103           2.8        1.93376      false
bitget    BTCUSDT   13:00  US-Europe Overlap  0.89286           2.4        2.14491      false
```

Both commands accept 1–30 completed UTC days (default 7), `1h` or `15m` bars, and a comma-separated subset of exchanges (default all). Use `--fixture` for offline data ending at 2026-01-01 00:00 UTC. Windows default to a $25,000 target and five results. Tables are the default. Session CSV quotes fields and guards against spreadsheet formulas.

Session JSON includes the raw normalized book, hourly profiles for 00–23 UTC, and five session summaries per venue. Window JSON includes the ranked hours and live best bid and ask. Both report failed venues in `errors`. Failures and partial coverage also go to stderr. A run with no usable venues exits nonzero. Check observed bar counts against `expectedBars`, especially for longer requests where Kraken or HTX may return shorter histories.

| Session | UTC start inclusive | UTC end exclusive |
| --- | --- | --- |
| Asia | 00:00 | 08:00 |
| Europe | 08:00 | 13:00 |
| US-Europe Overlap | 13:00 | 16:00 |
| US | 16:00 | 21:00 |
| Off-Peak / Pacific | 21:00 | 00:00 next day |

### Reading the numbers

- Symbols accept a USD, USDT or USDC quote. Results show the instrument used. Coinbase uses USD and Hyperliquid uses USDC spot, mapping BTC, ETH and SOL to UBTC, UETH and USOL. Kraken uses XBT for BTC. Other venues use the requested quote. The analysis assumes quote parity with USD. Wrapped assets, stablecoin price differences and fees can affect comparisons.
- Volume and turnover shares are percentages of each venue's own observed totals. Turnover uses the venue's quote volume, Kraken VWAP times volume, or close times volume when quote volume is absent. Range is the mean of `10,000 × (high − low) / open`. Each bar contributes `turnover / (1 + range in bps)` to the liquidity score, summed and divided by requested days.
- `spreadBps` measures the current bid–ask gap relative to midpoint. Depth sums price times size over up to 20 levels per side. One snapshot supplies context for every hour. For historical spread seasonality, `spreadProxyBps` estimates bid–ask bounce using twice the square root of the negative covariance of consecutive close returns in basis points. Each adjacent pair counts in its ending bucket. Nonnegative covariance or fewer than three pairs gives null. This proxy can reflect other price dynamics. Historical quoted spreads would require historical book data.
- Participation is target USD divided by that hour's turnover per requested day. Missing bars contribute zero turnover. Hours with no turnover are excluded. Estimated slippage in bps combines half the current spread, the larger average book impact across buy and sell, and mean range times the square root of the participation fraction. The book walk uses visible levels only. Windows exceeding depth on either side rank last, then lower slippage wins, with higher liquidity score and turnover share breaking ties. These are relative estimates. Execution prices and fills can differ.

## Plan limit orders

```sh
npx multi-exchange-session-liquidity-cli plan-schedule --exchange binance --symbol BTC/USDT --side buy --notional-usd 50 --slices 3 --fixture --table
```

**Fixture output** from that command:

```text
dry-run fixture
startUtc                  budgetUsd  method          payload
2026-01-01T13:00:00.000Z  16.67      submitNewOrder  {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","timeInForce":"GTC","quantity":"0.00033","price":"49991"}
2026-01-01T14:00:00.000Z  16.67      submitNewOrder  {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","timeInForce":"GTC","quantity":"0.00033","price":"49991"}
2026-01-01T15:00:00.000Z  16.66      submitNewOrder  {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","timeInForce":"GTC","quantity":"0.00033","price":"49991"}
```

Omit `--fixture` for public market data. The default JSON preview shows native SDK methods and arguments. Prices use the current bid for buys and ask for sells. Each slice rounds down to the venue's size increment (0.00001 in fixtures). The SDK adds signing, client IDs where applicable and attribution at submission. KuCoin requests include a fresh client ID outside fixtures. JSON previews include observed and expected candle counts. HTX previews use a placeholder for the account ID. Venue minimums, account restrictions or market movement may prevent execution.

The plan covers the next occurrence of each selected UTC hour, including the current hour. The default is three slices. **Each invocation recomputes the plan and exits.** With `--live` it submits at most one due slice. It prints `no-slice-due` outside the selected hours. To execute a schedule, invoke the command at the planned hours and inspect the new plan each time. It does not queue future work. Limit orders can remain open past the scheduled hour.

### Live safeguards

Only add `--live` to an order or cancellation command when you intend to trade. Fixtures reject live mode. Supply credentials through the process environment using a restricted trading account. Never put them in command arguments. No telemetry or postinstall scripts are used.

| Venue | Required environment variables |
| --- | --- |
| gateio, kraken, binance, bybit | Uppercase venue plus `_API_KEY` and `_API_SECRET`, for example `BINANCE_API_KEY` and `BINANCE_API_SECRET` |
| kucoin, okx, bitget | Same two variables plus the uppercase venue's `_API_PASSPHRASE` |
| coinbase | `COINBASE_API_KEY` (CDP key name), `COINBASE_API_SECRET` (private key PEM) |
| htx | `HTX_API_KEY`, `HTX_API_SECRET`, `HTX_ACCOUNT_ID` |
| hyperliquid | `HYPERLIQUID_PRIVATE_KEY` (see fee notice above) |

The fixed limits are **$100 per order, $200 per plan and UTC session, $300 per UTC day and five open orders**. Budgets cover order notional before fees. The CLI counts reservations across all venues sharing the local journal, including canceled orders for notional limits. It allows one reservation per venue and instrument per UTC hour. It rejects insufficient visible depth and live runs whose market-data preparation took 30 seconds or crossed an hour boundary.

The private local journal at `~/.session-liquidity/orders.json` is locked during mutations. Use one journal and OS account. Caps cannot account for activity on other machines or outside this tool. A live submission reserves exposure before the SDK call and returns a local `ref` on confirmation. Keep that reference. Uncertain submissions retain the reservation. Reconcile any ambiguous result or interrupted run with the exchange before attempting recovery. A stale lock requires manual review.

To preview cancellation, set `ORDER_REF` to the returned local reference and run:

```sh
npx multi-exchange-session-liquidity-cli cancel-owned --ref "$ORDER_REF"
```

Add `--live` to request cancellation. Only journaled orders with matching credentials and an intact ownership proof qualify. The command checks order status first. A confirmed terminal state releases the open slot, including for previously filled orders. An unconfirmed cancellation keeps its slot. Repeat the command to check again. Raw exchange order IDs are never accepted as cancellation targets.

## Typed ESM library

```ts
import {
  analyze, rankWindows, planSchedule, type Exchange,
} from "multi-exchange-session-liquidity-cli";

const exchange: Exchange = "gateio";
const { profiles, errors } = await analyze({
  symbol: "BTC/USDT", days: 7, interval: "15m", fixture: true,
});
console.log(rankWindows(profiles, 25_000).slice(0, 5), errors);
const preview = await planSchedule({
  exchange, symbol: "BTC/USDT", side: "sell", notionalUsd: 50, fixture: true,
});
console.log(preview.schedule);
```

For custom data, `profile(market, days, intervalMs)` accepts normalized candles with UTC epoch milliseconds, base volume and quote turnover, and a best-first book of price/size tuples. The library's order functions require `live: true` in the plan options or `cancelOwned(ref, true)` to act.

## SDKs

The Siebly SDKs are easy to use because they provide typed REST requests, handle exchange-specific signing and add broker attribution. Their WebSocket clients also provide reconnect handling for streaming applications. This CLI uses REST snapshots.

| Exchange | npm | GitHub |
| --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |
| binance | [binance](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |

## Development and verification

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests mock SDK traffic and generate temporary signing material in memory. Package verification uses npm and tar to inspect the archive and install it in a temporary project. For a separate, opt-in public network check, run `RUN_LIVE_TESTS=1 npm run test:live`. It prints candle and quote results for every exchange, exits nonzero on any failure and never loads credentials or places orders. Without the opt-in it exits nonzero before making requests.

[MIT license](LICENSE)
