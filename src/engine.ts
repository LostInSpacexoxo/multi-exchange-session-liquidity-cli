import { check, HOUR, type Candle, type Market, type Level } from "./model.js";
const sessions = [
  "Asia",
  "Europe",
  "US-Europe Overlap",
  "US",
  "Off-Peak / Pacific",
] as const;
export function session(hour: number) {
  check(Number.isInteger(hour) && hour >= 0 && hour < 24, "Invalid UTC hour");
  return sessions[
    hour < 8 ? 0 : hour < 13 ? 1 : hour < 16 ? 2 : hour < 21 ? 3 : 4
  ];
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => sum(values) / values.length;
const range = (c: Candle) => ((c.high - c.low) / c.open) * 10000;
function depth(levels: Level[], direction: number) {
  check(
    levels.length > 0 &&
      levels.every(
        ([p, s], i) =>
          Number.isFinite(p * s) &&
          p > 0 &&
          s > 0 &&
          (!i || direction * (p - levels[i - 1][0]) > 0),
      ),
    "Invalid book",
  );
  return sum(levels.map(([p, s]) => p * s));
}
// Roll-style proxy from pairs of adjacent close returns ending in this bucket.
function spreadProxy(pairs: number[][]) {
  if (pairs.length < 3) return null;
  const x = mean(pairs.map((p) => p[0])),
    y = mean(pairs.map((p) => p[1]));
  const covariance = mean(pairs.map(([a, b]) => (a - x) * (b - y)));
  return covariance < 0 ? 2 * Math.sqrt(-covariance) : null;
}
export function profile(market: Market, days: number, intervalMs = HOUR) {
  const { exchange, symbol, book } = market;
  const candles = [...market.candles].sort((a, b) => a.time - b.time);
  check(
    days > 0 &&
      Number.isInteger(days) &&
      candles.length > 0 &&
      [HOUR, HOUR / 4].includes(intervalMs),
    "Invalid history or missing candles",
  );
  const bidDepthUsd = depth(book.bids, -1),
    askDepthUsd = depth(book.asks, 1);
  const bid = book.bids[0][0],
    ask = book.asks[0][0];
  check(ask > bid, "Crossed book");
  const returns = new Map<Candle, number[]>();
  const ret = (i: number) =>
    (candles[i].close / candles[i - 1].close - 1) * 10000;
  candles.forEach((c, i) => {
    check(
      Number.isSafeInteger(c.time) &&
        c.time >= 0 &&
        c.time <= 8640000000000000 &&
        (!i || c.time > candles[i - 1].time) &&
        [c.open, c.low, c.high, c.close, c.volume, c.turnover].every(
          Number.isFinite,
        ) &&
        c.low > 0 &&
        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close) &&
        c.volume >= 0 &&
        c.turnover >= 0,
      "Invalid candle",
    );
    if (
      i >= 2 &&
      c.time - candles[i - 1].time === intervalMs &&
      candles[i - 1].time - candles[i - 2].time === intervalMs
    )
      returns.set(c, [ret(i - 1), ret(i)]);
  });
  const volume = sum(candles.map((c) => c.volume)),
    turnover = sum(candles.map((c) => c.turnover));
  check(volume > 0 && turnover > 0, "No turnover");
  function metrics(bars: Candle[]) {
    const baseVolume = sum(bars.map((c) => c.volume)),
      turnoverUsd = sum(bars.map((c) => c.turnover));
    return {
      bars: bars.length,
      baseVolume,
      turnoverUsd,
      volumeSharePct: (baseVolume / volume) * 100,
      turnoverSharePct: (turnoverUsd / turnover) * 100,
      rangeBps: bars.length ? mean(bars.map(range)) : null,
      liquidityScore: sum(bars.map((c) => c.turnover / (1 + range(c)))) / days,
      spreadProxyBps: spreadProxy(
        bars.flatMap((c) => (returns.has(c) ? [returns.get(c)!] : [])),
      ),
    };
  }
  const utc = (c: Candle) => new Date(c.time).getUTCHours();
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    session: session(hour),
    ...metrics(candles.filter((c) => utc(c) === hour)),
  }));
  return {
    exchange,
    symbol,
    days,
    observedBars: candles.length,
    book,
    bid,
    ask,
    bidDepthUsd,
    askDepthUsd,
    spreadBps: ((ask - bid) / ((bid + ask) / 2)) * 10000,
    hours,
    sessions: sessions.map((name) => ({
      session: name,
      ...metrics(candles.filter((c) => session(utc(c)) === name)),
    })),
  };
}
export type Profile = ReturnType<typeof profile>;
// Walk the visible book. Beyond the last level this is a lower bound.
function impact(levels: Level[], usd: number) {
  let remaining = usd,
    consumed = 0,
    units = 0;
  for (const [p, size] of levels) {
    const used = Math.min(remaining, p * size);
    consumed += used;
    units += used / p;
    remaining -= used;
    if (!remaining) break;
  }
  return Math.abs(consumed / units / levels[0][0] - 1) * 10000;
}
export function rankWindows(profiles: Profile[], notionalUsd = 25000) {
  check(
    Number.isFinite(notionalUsd) && notionalUsd > 0,
    "Expected positive USD notional",
  );
  return profiles
    .flatMap((p) => {
      const bookImpactBps = Math.max(
        impact(p.book.bids, notionalUsd),
        impact(p.book.asks, notionalUsd),
      );
      const exceedsDepth = notionalUsd > Math.min(p.askDepthUsd, p.bidDepthUsd);
      return p.hours
        .filter((h) => h.turnoverUsd > 0)
        .map((h) => {
          const participation = notionalUsd / (h.turnoverUsd / p.days);
          const slippageBps =
            p.spreadBps / 2 +
            bookImpactBps +
            (h.rangeBps ?? 0) * Math.sqrt(participation);
          return {
            exchange: p.exchange,
            symbol: p.symbol,
            observedBars: p.observedBars,
            ...h,
            bid: p.bid,
            ask: p.ask,
            spreadBps: p.spreadBps,
            bookImpactBps,
            exceedsDepth,
            participationPct: participation * 100,
            slippageBps,
          };
        });
    })
    .sort(
      (a, b) =>
        Number(a.exceedsDepth) - Number(b.exceedsDepth) ||
        a.slippageBps - b.slippageBps ||
        b.liquidityScore - a.liquidityScore ||
        b.turnoverSharePct - a.turnoverSharePct ||
        a.hour - b.hour,
    );
}
