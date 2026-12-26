export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export type Interval = "1h" | "15m";
export interface Query {
  symbol: string;
  exchanges?: readonly Exchange[];
  interval?: Interval;
  days?: number;
  fixture?: boolean;
}
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
}
export type Level = [price: number, size: number];
export interface Book {
  bids: Level[];
  asks: Level[];
}
export interface Market {
  exchange: Exchange;
  symbol: string;
  book: Book;
  candles: Candle[];
}
export const DAY = 86400000;
export const HOUR = 3600000;
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}
export class InputError extends Error {}
export function validate(q: Query): Required<Query> {
  const {
    days = 7,
    interval = "1h",
    exchanges: list = exchanges,
    fixture = false,
  } = q;
  check(
    typeof q.symbol === "string" &&
      /^[A-Z0-9]{2,15}\/(USDT|USD|USDC)$/.test(q.symbol),
    "Expected BASE/USDT, BASE/USDC or BASE/USD",
  );
  check(Number.isInteger(days) && days >= 1 && days <= 30, "Days must be 1–30");
  check(interval === "1h" || interval === "15m", "Use 1h or 15m");
  check(
    Array.isArray(list) &&
      list.length > 0 &&
      list.every((v) => exchanges.includes(v)) &&
      new Set(list).size === list.length,
    "Unknown or duplicate exchange",
  );
  check(typeof fixture === "boolean", "Invalid fixture flag");
  return { symbol: q.symbol, days, interval, exchanges: [...list], fixture };
}
export function instrument(exchange: Exchange, pair: string) {
  const [base, quote] = pair.split("/");
  switch (exchange) {
    case "gateio":
      return base + "_" + quote;
    case "kucoin":
    case "okx":
      return base + "-" + quote;
    case "coinbase":
      return base + "-USD";
    case "kraken":
      return (base === "BTC" ? "XBT" : base) + quote;
    case "htx":
      return (base + quote).toLowerCase();
    case "hyperliquid":
      return (["BTC", "ETH", "SOL"].includes(base) ? "U" : "") + base + "/USDC";
    default:
      return base + quote;
  }
}
