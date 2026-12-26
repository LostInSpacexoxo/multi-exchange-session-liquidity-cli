import * as sdk from "./sdk.js";
import {
  DAY,
  HOUR,
  check,
  exchanges,
  instrument,
  validate,
  type Query,
  type Book,
  type Candle,
  type Level,
  type Exchange,
  type Interval,
  type Market,
} from "./model.js";
import { profile, type Profile } from "./engine.js";

type Value = number | string;
function candle(
  t: Value,
  o: Value,
  h: Value,
  l: Value,
  c: Value,
  v: Value,
  q?: Value,
): Candle {
  return {
    time: +t,
    open: +o,
    high: +h,
    low: +l,
    close: +c,
    volume: +v,
    turnover: q === undefined ? +c * +v : +q,
  };
}
function book({ bids, asks }: { bids: Value[][]; asks: Value[][] }): Book {
  const side = (rows: Value[][]) =>
    rows.slice(0, 20).map(([p, s]): Level => [+p, +s]);
  return { bids: side(bids), asks: side(asks) };
}
interface Source {
  candles: (start: number, endInclusive: number) => Promise<Candle[]>;
  book: () => Promise<Book>;
  limit?: number;
}
function source(
  exchange: Exchange,
  symbol: string,
  interval: Interval,
): Source {
  const hourly = interval === "1h";
  const { network } = sdk;
  switch (exchange) {
    case "gateio": {
      const client = new sdk.Gate({}, network);
      const currency_pair = symbol;
      return {
        candles: async (a, b) =>
          (
            await client.getSpotCandles({
              currency_pair,
              interval,
              from: a / 1000,
              to: Math.floor(b / 1000),
            })
          ).map(([t, q, c, h, l, o, v]) => candle(+t * 1000, o, h, l, c, v, q)),
        book: async () =>
          book(await client.getSpotOrderBook({ currency_pair, limit: 20 })),
      };
    }
    case "kucoin": {
      const client = new sdk.Kucoin({}, network);
      return {
        candles: async (a, b) =>
          (
            await client.getKlines({
              symbol,
              type: hourly ? "1hour" : "15min",
              startAt: a / 1000,
              endAt: Math.floor(b / 1000),
            })
          ).data.map(([t, o, c, h, l, v, q]) =>
            candle(+t * 1000, o, h, l, c, v, q),
          ),
        book: async () =>
          book((await client.getOrderBookLevel20({ symbol })).data),
      };
    }
    case "coinbase": {
      const client = new sdk.Coinbase({}, network);
      const product_id = symbol;
      return {
        limit: 300,
        candles: async (a, b) =>
          (
            await client.getPublicProductCandles({
              product_id,
              start: String(a / 1000),
              end: String(Math.floor(b / 1000)),
              granularity: hourly ? "ONE_HOUR" : "FIFTEEN_MINUTE",
              limit: 300,
            })
          ).candles.map((r) =>
            candle(+r.start * 1000, r.open, r.high, r.low, r.close, r.volume),
          ),
        book: async () => {
          const { pricebook } = await client.getPublicProductBook({
            product_id,
            limit: 20,
          });
          const level = (r: { price: string; size: string }) => [
            r.price,
            r.size,
          ];
          return book({
            bids: pricebook.bids.map(level),
            asks: pricebook.asks.map(level),
          });
        },
      };
    }
    case "hyperliquid": {
      const client = new sdk.Hyperliquid({}, network);
      const coin = symbol;
      return {
        limit: 5000,
        candles: async (startTime, endTime) =>
          (await client.getCandles({ coin, interval, startTime, endTime })).map(
            (r) => candle(r.t, r.o, r.h, r.l, r.c, r.v),
          ),
        book: async () => {
          const {
            levels: [bids, asks],
          } = await client.getOrderBook({ coin });
          const level = (r: { px: string; sz: string }) => [r.px, r.sz];
          return book({ bids: bids.map(level), asks: asks.map(level) });
        },
      };
    }
    case "kraken": {
      const client = new sdk.Kraken({}, network);
      const pair = symbol;
      return {
        limit: Infinity,
        candles: async (a) => {
          const { result } = await client.getCandles({
            pair,
            interval: hourly ? 60 : 15,
            since: a / 1000,
          });
          const rows = Object.values(result).find((r) => typeof r !== "number");
          if (!rows) throw Error();
          return rows.map(([t, o, h, l, c, vwap, v]) =>
            candle(t * 1000, o, h, l, c, v, +vwap * +v),
          );
        },
        book: async () =>
          book(
            Object.values(
              (await client.getOrderBook({ pair, count: 20 })).result,
            )[0],
          ),
      };
    }
    case "htx": {
      const client = new sdk.Htx({}, network);
      return {
        limit: Infinity,
        candles: async (a) =>
          (
            await client.getKlines({
              symbol,
              period: hourly ? "60min" : "15min",
              size: Math.min(
                2000,
                Math.ceil((Date.now() - a) / (hourly ? HOUR : HOUR / 4)) + 1,
              ),
            })
          ).data.map((r) =>
            candle(
              r.id * 1000,
              r.open,
              r.high,
              r.low,
              r.close,
              r.amount,
              r.vol,
            ),
          ),
        book: async () =>
          book(
            (await client.getMarketDepth({ symbol, type: "step0", depth: 20 }))
              .tick,
          ),
      };
    }
    case "binance": {
      const client = new sdk.Binance({ disableTimeSync: true }, network);
      return {
        candles: async (startTime, endTime) =>
          (
            await client.getKlines({
              symbol,
              interval,
              startTime,
              endTime,
              limit: 1000,
            })
          ).map(([t, o, h, l, c, v, , q]) => candle(t, o, h, l, c, v, q)),
        book: async () =>
          book(await client.getOrderBook({ symbol, limit: 20 })),
      };
    }
    case "bybit": {
      const client = new sdk.Bybit({}, network);
      const category = "spot";
      return {
        candles: async (start, end) =>
          (
            await client.getKline({
              category,
              symbol,
              interval: hourly ? "60" : "15",
              start,
              end,
              limit: 1000,
            })
          ).result.list.map(([t, o, h, l, c, v, q]) =>
            candle(t, o, h, l, c, v, q),
          ),
        book: async () => {
          const { result } = await client.getOrderbook({
            category,
            symbol,
            limit: 20,
          });
          return book({ bids: result.b, asks: result.a });
        },
      };
    }
    case "okx": {
      const client = new sdk.Okx({}, network);
      const instId = symbol;
      return {
        limit: 100,
        candles: async (a, b) =>
          (
            await client.getHistoricCandles({
              instId,
              bar: hourly ? "1H" : "15m",
              after: String(b + 1),
              before: String(a - 1),
              limit: "100",
            })
          ).map(([t, o, h, l, c, v, , q]) => candle(t, o, h, l, c, v, q)),
        book: async () =>
          book((await client.getOrderBook({ instId, sz: "20" }))[0]),
      };
    }
    case "bitget": {
      const client = new sdk.Bitget({}, network);
      return {
        candles: async (a, b) =>
          (
            await client.getSpotCandles({
              symbol,
              granularity: hourly ? "1h" : "15min",
              startTime: String(a),
              endTime: String(b),
              limit: "1000",
            })
          ).data.map(([t, o, h, l, c, v, , q]) => candle(t, o, h, l, c, v, q)),
        book: async () =>
          book(
            (
              await client.getSpotOrderBookDepth({
                symbol,
                limit: "20",
                type: "step0",
              })
            ).data,
          ),
      };
    }
  }
}

function synthetic(
  exchange: Exchange,
  symbol: string,
  start: number,
  end: number,
  step: number,
): Market {
  const venue = exchanges.indexOf(exchange);
  const candles: Candle[] = [];
  for (let t = start; t < end; t += step) {
    const h = new Date(t).getUTCHours();
    const peak =
      h === 14 ? 6 : h >= 13 && h < 17 ? 4 : h >= 8 && h < 21 ? 2 : 1;
    const v = ((venue + 5) * peak * step) / HOUR;
    const price = 50000 + (candles.length % 2 ? 5 : -5);
    candles.push(
      candle(
        t,
        50000,
        50000 + 100 / peak,
        50000 - 100 / peak,
        price,
        v,
        50000 * v,
      ),
    );
  }
  const side = (sign: number) =>
    Array.from({ length: 20 }, (_, i): Level => [
      50000 + sign * (15 - venue + i),
      i + 1,
    ]);
  return { exchange, symbol, candles, book: { bids: side(-1), asks: side(1) } };
}
export async function analyze(query: Query) {
  const q = validate(query);
  const end = q.fixture
    ? Date.UTC(2026, 0, 1)
    : Math.floor(Date.now() / DAY) * DAY;
  const start = end - q.days * DAY,
    step = q.interval === "1h" ? HOUR : HOUR / 4;
  const responses = await Promise.allSettled(
    q.exchanges.map(async (exchange) => {
      const symbol = instrument(exchange, q.symbol);
      if (q.fixture)
        return profile(
          synthetic(exchange, symbol, start, end, step),
          q.days,
          step,
        );
      const feed = source(exchange, symbol, q.interval);
      const candles: Candle[] = [];
      const page = (feed.limit ?? 1000) * step;
      for (let a = start; a < end; a += page) {
        const until = Math.min(a + page, end);
        const rows = await feed.candles(a, until - 1);
        candles.push(...rows.filter((r) => r.time >= a && r.time < until));
      }
      check(
        candles.every((c) => c.time % step === 0),
        "Unaligned candle",
      );
      return profile(
        { exchange, symbol, candles, book: await feed.book() },
        q.days,
        step,
      );
    }),
  );
  const profiles: Profile[] = [],
    errors: Exchange[] = [];
  responses.forEach((r, i) =>
    r.status === "fulfilled"
      ? profiles.push(r.value)
      : errors.push(q.exchanges[i]),
  );
  return {
    fixture: q.fixture,
    start,
    end,
    interval: q.interval,
    expectedBars: (end - start) / step,
    profiles,
    errors,
  };
}
