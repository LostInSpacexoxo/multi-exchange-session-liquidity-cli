import { test, after } from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { analyze, exchanges } from "../dist/index.js";

nock.disableNetConnect();
after(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});
const day = 86400000,
  t = Math.floor(Date.now() / day) * day - day,
  sec = t / 1000;
const book = { bids: [["99", "2"]], asks: [["101", "3"]] };
const bars = [[t, 100, 102, 98, 100, 2, 200, 200, "1"]];
const coinbase = {
  bids: [{ price: "99", size: "2" }],
  asks: [{ price: "101", size: "3" }],
};
const ok = (data) => ({ code: "0", msg: "", data });
const spot = (data) => ({ code: "00000", msg: "success", data });
const ku = (data) => ({ code: "200000", data });
const by = (result) => ({ retCode: 0, retMsg: "OK", result });
const paths = {
  "/spot/candlesticks": [[sec, 200, 100, 102, 98, 100, 2, true]],
  "/spot/order_book": book,
  "/market/candles": ku([[sec, 100, 100, 102, 98, 2, 200]]),
  "/market/orderbook/level2_20": ku(book),
  "/market/products/BTC-USD/candles": {
    candles: [
      { start: sec, open: 100, high: 102, low: 98, close: 100, volume: 2 },
    ],
  },
  "/market/product_book": { pricebook: coinbase },
  "/public/OHLC": {
    error: [],
    result: { XBTUSDT: [[sec, 100, 102, 98, 100, 100, 2, 5]], last: sec },
  },
  "/public/Depth": { error: [], result: { XBTUSDT: book } },
  "/market/history/kline": {
    status: "ok",
    data: [
      {
        id: sec,
        open: 100,
        high: 102,
        low: 98,
        close: 100,
        amount: 2,
        vol: 200,
      },
    ],
  },
  "/market/depth": { status: "ok", tick: book },
  "/v3/klines": bars,
  "/v3/depth": book,
  "/v5/market/kline": by({ list: bars }),
  "/v5/market/orderbook": by({ b: book.bids, a: book.asks }),
  "/v5/market/history-candles": ok(bars),
  "/v5/market/books": ok([book]),
  "/spot/market/candles": spot(bars),
  "/spot/market/orderbook": spot(book),
};
const metadata = {
  allPerpMetas: [{ universe: [] }],
  perpDexs: [],
  spotMeta: {
    universe: [{ name: "@42", index: 42, tokens: [1, 0] }],
    tokens: [
      { name: "UBTC", index: 1, szDecimals: 5 },
      { name: "USDC", index: 0, szDecimals: 6 },
    ],
  },
};
test("ten real SDKs normalize public spot candles and L2, one bad venue is isolated", async () => {
  const requested = [];
  nock(/.*/)
    .persist()
    .get(/.*/)
    .query(true)
    .reply(function (uri) {
      const path = uri.split("?")[0];
      requested.push(path);
      const key = Object.keys(paths)
        .sort((a, b) => b.length - a.length)
        .find((k) => path.endsWith(k));
      return key ? [200, paths[key]] : [404, {}];
    });
  nock(/.*/)
    .persist()
    .post("/info")
    .reply((_, body) => {
      if (typeof body === "string") body = JSON.parse(body);
      requested.push(body.type);
      const info = {
        ...metadata,
        candleSnapshot: [{ t, o: 100, h: 102, l: 98, c: 100, v: 2 }],
        l2Book: { levels: [[{ px: 99, sz: 2 }], [{ px: 101, sz: 3 }]] },
      };
      return [200, info[body.type]];
    });
  const result = await analyze({ symbol: "BTC/USDT", days: 1 });
  assert.deepEqual(result.errors, [], requested.join(","));
  assert.deepEqual(
    result.profiles.map((p) => p.exchange),
    exchanges,
  );
  for (const p of result.profiles) {
    assert.equal(p.bidDepthUsd, 198);
    assert.equal(p.hours[0].rangeBps, 400);
    assert.equal(p.hours[0].turnoverUsd, 200);
  }
  paths["/v3/klines"] = [];
  const partial = await analyze({
    symbol: "BTC/USDT",
    exchanges: ["binance", "bybit"],
    days: 1,
  });
  assert.deepEqual(partial.errors, ["binance"]);
  assert.equal(partial.profiles[0].exchange, "bybit");
  nock.cleanAll();
});
test("Coinbase paginates 15m candles and excludes duplicate page edges and the current UTC day", async () => {
  const step = 900000;
  const calls = [];
  nock(/.*/)
    .persist()
    .get("/api/v3/brokerage/market/products/BTC-USD/candles")
    .query(true)
    .reply((uri) => {
      const params = new URL(uri, "https://localhost").searchParams;
      const start = Number(params.get("start")) * 1000;
      const end = Number(params.get("end")) * 1000;
      calls.push([start, end, params.get("granularity")]);
      const candles = [];
      for (let time = start - step; time <= end + step; time += step) {
        candles.push({
          start: time / 1000,
          open: 100,
          high: 101,
          low: 99,
          close: 100,
          volume: 2,
        });
      }
      return [200, { candles }];
    });
  nock(/.*/)
    .get("/api/v3/brokerage/market/product_book")
    .query(true)
    .reply(200, { pricebook: coinbase });
  const data = await analyze({
    symbol: "BTC/USDT",
    days: 7,
    interval: "15m",
    exchanges: ["coinbase"],
  });
  assert.deepEqual(data.errors, []);
  assert.equal(calls.length, 3);
  assert.equal(calls[0][0], data.start);
  assert.equal(calls.at(-1)[1], data.end - 1000);
  assert.ok(calls.every((c) => c[2] === "FIFTEEN_MINUTE"));
  assert.equal(data.profiles[0].observedBars, 672);
  assert.ok(data.profiles[0].hours.every((h) => h.bars === 28));
});
