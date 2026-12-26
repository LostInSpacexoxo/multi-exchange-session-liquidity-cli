import { Decimal } from "decimal.js";
import { analyze } from "./market.js";
import { rankWindows } from "./engine.js";
import {
  check,
  validate,
  DAY,
  HOUR,
  type Query,
  type Exchange,
} from "./model.js";
import { caps, execute } from "./journal.js";
import {
  credentials,
  sizeStep,
  template,
  type Template,
  type Side,
} from "./orders.js";

export interface ScheduleQuery extends Omit<Query, "exchanges"> {
  exchange: Exchange;
  side: Side;
  notionalUsd: number;
  slices?: number;
  live?: boolean;
}
export type ScheduleSlice = Template & {
  startUtc: string;
  due: boolean;
  session: string;
  slippageBps: number;
  participationPct: number;
  budgetUsd: number;
  limitNotionalUsd: number;
};
export async function planSchedule(options: ScheduleQuery) {
  const { exchange, side, notionalUsd, slices = 3, live = false } = options;
  const query = validate({ ...options, exchanges: [exchange] });
  check(
    typeof live === "boolean" && !(live && query.fixture),
    "Live execution cannot use fixtures",
  );
  check(side === "buy" || side === "sell", "Side must be buy or sell");
  check(
    Number.isInteger(slices) && slices >= 1 && slices <= caps.openOrders,
    "Slices must be 1–5",
  );
  check(
    Number.isFinite(notionalUsd) &&
      notionalUsd > 0 &&
      notionalUsd <= caps.sessionUsd,
    "Schedule must be positive and within session cap",
  );
  const cents = new Decimal(notionalUsd).times(100);
  check(
    cents.isInteger() && cents.gte(slices),
    "Use whole cents with at least one per slice",
  );
  const perSlice = cents.div(slices).ceil().toNumber();
  check(perSlice <= caps.orderUsd * 100, "Per-order cap exceeded");
  const auth = live ? credentials(exchange) : undefined;
  const started = Date.now();
  const data = await analyze(query);
  const market = data.profiles[0];
  check(market, "Market data unavailable");
  const { symbol, bid, ask } = market;
  const step = new Decimal(
    query.fixture ? "0.00001" : await sizeStep(exchange, symbol),
  );
  check(step.isFinite() && step.gt(0), "Invalid quantity increment");
  const price = new Decimal(side === "buy" ? bid : ask);
  const windows = rankWindows([market], perSlice / 100)
    .filter((w) => !w.exceedsDepth)
    .slice(0, slices);
  check(windows.length === slices, "Insufficient liquid hours");
  const now = query.fixture ? data.end : started;
  const current = Math.floor(now / HOUR) * HOUR;
  const schedule: ScheduleSlice[] = windows
    .map(({ hour, session, slippageBps, participationPct }, i) => {
      const offset = (hour - new Date(now).getUTCHours() + 24) % 24;
      const at = current + offset * HOUR;
      const allocation =
        Math.floor(cents.toNumber() / slices) +
        Number(i < cents.toNumber() % slices);
      const usd = new Decimal(allocation).div(100);
      const size = usd.div(price).div(step).floor().times(step);
      check(
        size.gt(0) && size.times(price).lte(usd),
        "Slice too small for lot size",
      );
      return {
        startUtc: new Date(at).toISOString(),
        due: offset === 0,
        session,
        slippageBps,
        participationPct,
        budgetUsd: allocation / 100,
        limitNotionalUsd: size.times(price).toNumber(),
        ...template(
          exchange,
          symbol,
          side,
          price.toFixed(),
          size.toFixed(),
          query.fixture ? `fixture-${at}` : undefined,
        ),
      };
    })
    .sort((a, b) => a.startUtc.localeCompare(b.startUtc));
  const due = schedule.find((s) => s.due);
  let ref: string | undefined;
  if (auth && due) {
    check(data.end === Math.floor(Date.now() / DAY) * DAY, "Expired data");
    ref = await execute(
      structuredClone(due),
      symbol,
      Math.round(due.budgetUsd * 100),
      auth,
      started,
    );
  }
  const mode = live ? (ref ? "submitted" : "no-slice-due") : "dry-run";
  return {
    mode,
    fixture: query.fixture,
    observedBars: market.observedBars,
    expectedBars: data.expectedBars,
    exchange,
    symbol,
    side,
    notionalUsd,
    caps,
    ref,
    schedule,
  } as const;
}
