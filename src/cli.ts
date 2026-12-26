#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  analyze,
  rankWindows,
  planSchedule,
  cancelOwned,
  exchanges,
  csv,
  type Exchange,
  type Interval,
  type Side,
} from "./index.js";
import { check, InputError } from "./model.js";

const notice =
  "Hyperliquid SDK may set the SIEBLY referral, check or request builder approval and charge a 0.1% builder fee.";
const help = `multi-exchange-session-liquidity-cli 0.1.0

  sessions --symbol BTC/USDT [--exchanges gateio,kraken] [--json|--csv|--table]
  windows --symbol BTC/USDT [--notional-usd 25000] [--top 5] [--exchanges ...] [--json|--table]
  plan-schedule --exchange binance --symbol BTC/USDT --side buy|sell --notional-usd 50 [--slices 3] [--live] [--json|--table]
  cancel-owned --ref <local-reference> [--live] [--json]

Market options: --days 7 (1–30), --interval 1h|15m, --fixture (offline)
Exchanges: ${exchanges.join(", ")}
All times UTC. Spot quotes use USD equivalents (Coinbase USD, Hyperliquid USDC).
Orders default to dry-run. --live requires environment credentials and submits only the current hour's slice.
${notice}`;
function table(rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const lines = [
    keys,
    ...rows.map((row) =>
      keys.map((k) => {
        const v = row[k];
        return typeof v === "number" ? String(+v.toFixed(5)) : String(v ?? "–");
      }),
    ),
  ];
  const widths = keys.map((_, i) => Math.max(...lines.map((r) => r[i].length)));
  console.log(
    lines
      .map((r) =>
        r
          .map((v, i) => v.padEnd(widths[i]))
          .join("  ")
          .trimEnd(),
      )
      .join("\n"),
  );
}
function reportCoverage(exchange: string, count: number, expected: number) {
  if (count < expected)
    console.error(`${exchange} partial coverage: ${count}/${expected} bars`);
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || args.includes("--help"))
    return console.log(help);
  if (cmd === "--version") return console.log("0.1.0");
  const { values: v, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      symbol: { type: "string" },
      exchange: { type: "string" },
      exchanges: { type: "string" },
      days: { type: "string" },
      interval: { type: "string" },
      "notional-usd": { type: "string" },
      top: { type: "string" },
      side: { type: "string" },
      slices: { type: "string" },
      ref: { type: "string" },
      live: { type: "boolean" },
      fixture: { type: "boolean" },
      json: { type: "boolean" },
      csv: { type: "boolean" },
      table: { type: "boolean" },
    },
  });
  const allowed: Record<string, string[]> = {
    sessions: ["exchanges", "csv"],
    windows: ["exchanges", "notional-usd", "top"],
    "plan-schedule": ["exchange", "side", "notional-usd", "slices", "live"],
    "cancel-owned": ["ref", "live"],
  };
  check(Object.hasOwn(allowed, cmd), "Unknown command. See --help");
  const valid = [
    "json",
    ...allowed[cmd],
    ...(cmd === "cancel-owned"
      ? []
      : ["symbol", "days", "interval", "fixture", "table"]),
  ];
  check(
    Object.keys(v).every((k) => valid.includes(k)) &&
      tokens.length === Object.keys(v).length,
    "Unexpected or repeated flag. See --help",
  );
  check(
    [v.json, v.csv, v.table].filter(Boolean).length <= 1,
    "Choose one output format",
  );
  if (v.live) console.error(notice);
  if (cmd === "cancel-owned") {
    const result = await cancelOwned(v.ref ?? "", v.live);
    console.log(JSON.stringify(result));
    if (result.status === "unconfirmed") process.exitCode = 1;
    return;
  }
  const number = (s: string | undefined, fallback: number) => {
    if (s === undefined) return fallback;
    check(
      /^\d+(?:\.\d+)?$/.test(s) && Number.isFinite(+s) && +s > 0,
      "Expected positive decimal value",
    );
    return +s;
  };
  const query = {
    symbol: v.symbol?.toUpperCase() ?? "",
    interval: v.interval as Interval | undefined,
    fixture: v.fixture,
    days: number(v.days, 7),
  };
  const notionalUsd = number(v["notional-usd"], cmd === "windows" ? 25000 : 0);
  if (cmd === "plan-schedule") {
    const result = await planSchedule({
      ...query,
      exchange: v.exchange as Exchange,
      notionalUsd,
      slices: number(v.slices, 3),
      side: v.side as Side,
      live: v.live,
    });
    reportCoverage(result.exchange, result.observedBars, result.expectedBars);
    if (v.table) {
      console.log(
        [result.mode, result.fixture ? "fixture" : "", result.ref]
          .filter(Boolean)
          .join(" "),
      );
      table(
        result.schedule.map((s) => ({
          startUtc: s.startUtc,
          budgetUsd: s.budgetUsd,
          method: s.method,
          payload: JSON.stringify(s.payload),
        })),
      );
    } else console.log(JSON.stringify(result, null, 2));
    return;
  }
  const top = number(v.top, 5);
  check(Number.isInteger(top), "Top must be an integer");
  const { profiles, errors, ...meta } = await analyze({
    ...query,
    exchanges: v.exchanges?.split(",") as Exchange[] | undefined,
  });
  for (const venue of errors)
    console.error(venue + " failed to return valid market data");
  for (const p of profiles)
    reportCoverage(p.exchange, p.observedBars, meta.expectedBars);
  if (!profiles.length) process.exitCode = 1;
  if (cmd === "sessions") {
    if (v.json)
      return console.log(JSON.stringify({ ...meta, profiles, errors }));
    const rows = profiles.flatMap(
      ({ exchange, symbol, spreadBps, bidDepthUsd, askDepthUsd, sessions }) =>
        sessions.map((s) => ({
          exchange,
          symbol,
          ...s,
          spreadBps,
          bidDepthUsd,
          askDepthUsd,
        })),
    );
    if (v.csv) return console.log(csv(rows));
    if (meta.fixture) console.log("Fixture data");
    table(
      rows.map(
        ({
          exchange,
          symbol,
          session,
          bars,
          baseVolume,
          volumeSharePct,
          turnoverUsd,
          rangeBps,
          spreadBps,
          spreadProxyBps,
        }) => ({
          exchange,
          symbol,
          session,
          bars,
          baseVolume,
          volumeSharePct,
          turnoverUsd,
          rangeBps,
          spreadBps,
          spreadProxyBps,
        }),
      ),
    );
  } else {
    const windows = rankWindows(profiles, notionalUsd).slice(0, top);
    if (v.json)
      return console.log(
        JSON.stringify({ ...meta, notionalUsd, windows, errors }),
      );
    if (meta.fixture) console.log("Fixture data");
    table(
      windows.map(
        ({
          exchange,
          symbol,
          hour,
          session,
          participationPct,
          spreadBps,
          slippageBps,
          exceedsDepth,
        }) => ({
          exchange,
          symbol,
          UTC: String(hour).padStart(2, "0") + ":00",
          session,
          participationPct,
          spreadBps,
          slippageBps,
          exceedsDepth,
        }),
      ),
    );
  }
}
main().catch((err: unknown) => {
  console.error(
    err instanceof InputError
      ? err.message
      : "Command failed. Check flags, market access and journal state. See --help.",
  );
  process.exitCode = 1;
});
