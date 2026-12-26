import { test } from "node:test";
import assert from "node:assert/strict";
import {
  session,
  profile,
  rankWindows,
  csv,
  analyze,
  exchanges,
} from "../dist/index.js";

const hour = 3600000;
const candle = (h, volume = 10, high = 101) => ({
  time: h * hour,
  open: 100,
  high,
  low: 99,
  close: 100,
  volume,
  turnover: volume * 100,
});
const book = {
  bids: [
    [99, 10],
    [98, 20],
  ],
  asks: [
    [101, 10],
    [102, 20],
  ],
};
const market = {
  exchange: "binance",
  symbol: "BTCUSDT",
  book,
  candles: [
    candle(0),
    candle(8, 50),
    candle(13, 0),
    candle(16, 50, 105),
    candle(21),
  ],
};
test("half-open UTC session boundaries", () => {
  assert.deepEqual([0, 7, 8, 12, 13, 15, 16, 20, 21, 23].map(session), [
    "Asia",
    "Asia",
    "Europe",
    "Europe",
    "US-Europe Overlap",
    "US-Europe Overlap",
    "US",
    "US",
    "Off-Peak / Pacific",
    "Off-Peak / Pacific",
  ]);
  assert.throws(() => session(24));
});
test("profiles keep empty hours and distinguish share, activity and cost", () => {
  const p = profile(market, 1);
  assert.equal(p.hours.length, 24);
  assert.equal(p.sessions.length, 5);
  assert.equal(p.hours[0].rangeBps, 200);
  assert.equal(p.hours[8].turnoverUsd, 5000);
  assert.equal(p.hours[8].liquidityScore, 5000 / 201);
  assert.equal(p.hours[2].rangeBps, null);
  assert.equal(p.sessions[2].volumeSharePct, 0);
  assert.equal(p.spreadBps, 200);
  assert.equal(p.bidDepthUsd, 2950);
  const w = rankWindows([p], 100);
  assert.equal(w.length, 4);
  assert.equal(w[0].hour, 8);
  assert.equal(w[0].participationPct, 2);
  assert.ok(w[0].slippageBps < w[1].slippageBps);
  assert.ok(rankWindows([p], 5000)[0].exceedsDepth);
});
test("15m bars aggregate per hour per day, sparse samples count against capacity", () => {
  const p = profile(
    { ...market, candles: [candle(0), candle(0.25), candle(24)] },
    2,
  );
  assert.equal(p.hours[0].bars, 3);
  assert.equal(rankWindows([p], 150)[0].participationPct, 10);
});
test("invalid books, duplicate samples and malformed data fail closed", () => {
  for (const extra of [
    { book: { ...book, bids: [[101, 1]] } },
    { candles: [candle(1), candle(1)] },
    { candles: [candle(2, -1)] },
  ])
    assert.throws(() => profile({ ...market, ...extra }, 1));
});
test("fixture data covers all venues, hours and intervals", async () => {
  const { profiles, errors } = await analyze({
    symbol: "BTC/USDT",
    fixture: true,
    days: 2,
    interval: "15m",
  });
  assert.equal(profiles.length, exchanges.length);
  assert.equal(errors.length, 0);
  for (const p of profiles) {
    assert.equal(p.hours[23].bars, 8);
    assert.ok(
      Math.abs(p.sessions.reduce((n, s) => n + s.volumeSharePct, 0) - 100) <
        1e-8,
    );
  }
});
test("CSV quotes fields and neutralizes spreadsheet formulas after whitespace", () => {
  assert.equal(
    csv([{ a: "=3", b: " -4", c: "@x", d: "+y", e: 'a,"b"\nc', f: "\tcmd" }]),
    '"a","b","c","d","e","f"\n"\'=3","\' -4","\'@x","\'+y","a,""b""\nc","\'\tcmd"',
  );
});
test("spread proxy requires adjacent samples and is independent of the current quote", () => {
  const candles = [99, 101, 99, 101, 99].map((close, i) => ({
    ...candle(i),
    close,
  }));
  const p = profile({ ...market, candles }, 1);
  assert.ok(p.sessions[0].spreadProxyBps > 0);
  assert.equal(p.hours[0].spreadProxyBps, null);
  assert.equal(p.spreadBps, 200);
  candles[2].time = 10 * hour;
  assert.equal(
    profile({ ...market, candles }, 1).sessions[0].spreadProxyBps,
    null,
  );
});
test("thin venues rank behind sufficient books, even when they quote tighter spreads", () => {
  const thin = profile(
    {
      ...market,
      exchange: "okx",
      book: { bids: [[99.99, 0.1]], asks: [[100.01, 0.1]] },
    },
    1,
  );
  const liquid = profile(market, 1);
  const ranked = rankWindows([thin, liquid], 100);
  assert.equal(ranked[0].exchange, "binance");
  assert.equal(ranked.at(-1).exchange, "okx");
  assert.equal(rankWindows([thin, liquid], 5)[0].exchange, "okx");
});
