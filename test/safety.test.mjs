import { test, after } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import assert from "node:assert/strict";
import nock from "nock";
import { planSchedule, cancelOwned, exchanges } from "../dist/index.js";
import { budget } from "../dist/journal.js";

const root = mkdtempSync(join(tmpdir(), "liquidity-test-"));
process.env.HOME = root;
delete process.env.BINANCE_API_KEY;
nock.disableNetConnect();
after(() => {
  nock.cleanAll();
  nock.enableNetConnect();
  rmSync(root, { recursive: true, force: true });
});
const base = {
  symbol: "BTC/USDT",
  side: "buy",
  exchange: "binance",
  notionalUsd: 50,
};
test("offline plans on all venues are dry by default and round down to the lot", async () => {
  for (const exchange of exchanges) {
    const result = await planSchedule({ ...base, exchange, fixture: true });
    assert.equal(result.mode, "dry-run");
    assert.deepEqual(
      result,
      await planSchedule({ ...base, exchange, fixture: true }),
    );
    assert.equal(result.observedBars, result.expectedBars);
    assert.equal(result.schedule.length, 3);
    assert.equal(
      result.schedule.reduce((sum, o) => sum + o.budgetUsd, 0),
      50,
    );
    assert.deepEqual(
      result.schedule.map((o) => new Date(o.startUtc).getUTCHours()),
      [13, 14, 15],
    );
    for (const o of result.schedule)
      assert.ok(o.limitNotionalUsd <= o.budgetUsd && o.payload);
  }
});
test("caps, required credentials, and fixture exclusion precede market calls", async () => {
  for (const invalid of [
    { notionalUsd: 201 },
    { notionalUsd: 101, slices: 1 },
    { slices: 0 },
    { slices: 6 },
    { live: true, fixture: true },
    { live: "false" },
    { side: "hold" },
    { exchange: "other" },
    { notionalUsd: 1.111 },
  ]) {
    await assert.rejects(
      planSchedule({ ...base, ...invalid }),
      /cap|Slices|fixture|Side|exchange|cents/,
    );
  }
  await assert.rejects(planSchedule({ ...base, live: true }), /credentials/);
  await assert.rejects(cancelOwned(randomUUID(), true), /owned/);
});
test("session, daily and open exposure include reservations, even across UTC dates", () => {
  const e = (hour, cents = 10000, state = "reserved") => ({
    at: hour * 3600000,
    cents,
    state,
  });
  assert.doesNotThrow(() => budget([e(0)], e(1)));
  assert.throws(() => budget([e(0), e(1)], e(2, 1)), /Session/);
  assert.throws(
    () => budget([e(0), e(1), e(8, 10000, "closed")], e(9, 1)),
    /Daily/,
  );
  assert.doesNotThrow(() => budget([e(0), e(1), e(8)], e(24)));
  assert.throws(
    () =>
      budget(
        [0, 1, 2, 3, 4].map((h) => e(h, 1)),
        e(24),
      ),
    /Open-order/,
  );
  assert.throws(() => budget([], e(1, 10001)), /Per-order/);
});
test("HTX precision lookup omits symbols entirely", async () => {
  const { sizeStep } = await import("../dist/orders.js");
  const scope = nock(/.*/)
    .get("/v1/settings/common/market-symbols")
    .reply(200, { status: "ok", data: [{ symbol: "btcusdt", ap: 5 }] });
  assert.equal(await sizeStep("htx", "btcusdt"), "0.00001");
  scope.done();
});
test("mock live run reserves before signing, rejects replays, binds cancellation to owner and native ID", async () => {
  const key = randomBytes(32).toString("hex");
  process.env.BINANCE_API_KEY = key;
  process.env.BINANCE_API_SECRET = randomBytes(32).toString("hex");
  const path = join(root, ".session-liquidity", "orders.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const now = Date.now(),
    hour = 3600000;
  const t = Math.floor(now / hour) * hour - 24 * hour;
  const common = nock(/.*/).persist();
  const bar = (time) => [time, 100, 102, 98, 100, 100, 0, 10000];
  let timestamp = t + hour * (new Date(now).getUTCHours() === 23 ? -1 : 1);
  common
    .get("/api/v3/klines")
    .query(true)
    .reply(200, () => [bar(timestamp)]);
  common
    .get("/api/v3/depth")
    .query(true)
    .reply(200, { bids: [[99, 5]], asks: [[101, 5]] });
  common
    .get("/api/v3/exchangeInfo")
    .query(true)
    .reply(200, {
      symbols: ["BTCUSDT", "ETHUSDT"].map((symbol) => ({
        symbol,
        filters: [{ filterType: "LOT_SIZE", stepSize: "0.01" }],
      })),
    });
  const request = { ...base, days: 1, live: true, slices: 1 };
  assert.equal((await planSchedule(request)).mode, "no-slice-due");
  timestamp = t;
  let submissions = 0;
  common
    .post("/api/v3/order")
    .query(true)
    .reply(() => {
      submissions++;
      assert.equal(read().at(-1).state, "reserved");
      return submissions === 1 ? [200, { orderId: 123 }] : [500, {}];
    });
  const result = await planSchedule(request);
  assert.equal(result.mode, "submitted");
  assert.equal(result.schedule[0].payload.quantity, "0.5");
  assert.equal(read()[0].orderId, "123");
  assert.ok(!readFileSync(path, "utf8").includes(key));
  await assert.rejects(planSchedule(request), /Already/);
  assert.equal((await cancelOwned(result.ref)).status, "dry-run");
  process.env.BINANCE_API_KEY = randomUUID();
  await assert.rejects(cancelOwned(result.ref, true), /ownership/);
  process.env.BINANCE_API_KEY = key;
  const entries = read();
  writeFileSync(path, JSON.stringify([{ ...entries[0], orderId: "999" }]));
  await assert.rejects(cancelOwned(result.ref, true), /ownership/);
  writeFileSync(path, JSON.stringify(entries));
  writeFileSync(path + ".lock", "");
  await assert.rejects(cancelOwned(result.ref, true), /locked/);
  unlinkSync(path + ".lock");
  let done = false;
  common
    .get("/api/v3/order")
    .query((q) => q.orderId === "123")
    .reply(200, () => ({ status: done ? "CANCELED" : "NEW" }));
  const cancel = nock(/.*/)
    .delete("/api/v3/order")
    .query((q) => q.orderId === "123" && q.symbol === "BTCUSDT")
    .reply(200, { orderId: 123 });
  assert.equal((await cancelOwned(result.ref, true)).status, "unconfirmed");
  cancel.done();
  assert.equal(read()[0].state, "open");
  done = true;
  assert.equal((await cancelOwned(result.ref, true)).status, "closed");
  await assert.rejects(cancelOwned(result.ref, true), /owned/);
  assert.equal(submissions, 1);

  await assert.rejects(planSchedule({ ...request, side: "sell" }), /Already/);
  const failed = { ...request, symbol: "ETH/USDT" };
  await assert.rejects(planSchedule(failed), /Reservation retained/);
  assert.equal(read().at(-1).state, "reserved");
  await assert.rejects(planSchedule(failed), /Already/);
  assert.equal(submissions, 2);
  writeFileSync(path, "{}");
  await assert.rejects(planSchedule(request), /Invalid order journal/);
});
