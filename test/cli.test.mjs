import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
const run = (args) =>
  spawnSync(process.execPath, ["dist/cli.js", ...args.split(" ")], {
    encoding: "utf8",
    env: { HOME: process.env.HOME },
  });
test("fixture CLI renders sessions as CSV, JSON hourly profiles and selected venues as a ranked table", () => {
  const q =
    "sessions --symbol BTC/USDT --fixture --days 1 --exchanges gateio,coinbase";
  const csv = run(q + " --csv");
  assert.equal(csv.status, 0);
  assert.equal(csv.stdout.trim().split("\n").length, 11);
  assert.match(csv.stdout, /BTC-USD/);
  const json = JSON.parse(run(q + " --json --interval 15m").stdout);
  assert.equal(json.profiles[0].hours[23].bars, 4);
  assert.equal(json.profiles.length, 2);
  const table = run("windows --symbol BTC/USDT --fixture --top 1 --table");
  assert.match(table.stdout, /Fixture data[\s\S]*bitget\s+BTCUSDT\s+14:00/);
  assert.equal(table.stdout.trim().split("\n").length, 3);
});
test("CLI rejects live fixtures, missing keys, bad flags, and invalid formats", () => {
  const plan =
    "plan-schedule --symbol BTC/USDT --exchange hyperliquid --side sell --notional-usd 50";
  assert.equal(JSON.parse(run(plan + " --fixture").stdout).mode, "dry-run");
  for (const args of [plan + " --live", plan + " --live --fixture"]) {
    const r = run(args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /SIEBLY.*0.1%/);
  }
  for (const flags of [
    "--json --csv",
    "--live",
    "--days 0",
    "--days 1 --days 2",
    "--exchanges binance,bad",
  ]) {
    assert.equal(
      run("sessions --symbol BTC/USDT --fixture " + flags).status,
      1,
    );
  }
});
