import { URLSearchParams } from "node:url";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import nock from "nock";
import { template, submit, credentials } from "../dist/orders.js";
import { exchanges, instrument } from "../dist/model.js";

nock.disableNetConnect();
after(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});
function generated(exchange) {
  const name = exchange.toUpperCase();
  for (const suffix of [
    "API_KEY",
    "API_SECRET",
    "API_PASSPHRASE",
    "ACCOUNT_ID",
  ])
    process.env[name + "_" + suffix] = randomBytes(32).toString("base64");
  if (exchange === "coinbase")
    process.env.COINBASE_API_SECRET = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    }).privateKey.export({ format: "pem", type: "sec1" });
  if (exchange === "hyperliquid")
    process.env.HYPERLIQUID_PRIVATE_KEY =
      "0x" + randomBytes(32).toString("hex");
  return credentials(exchange);
}
const id = "123";
const responses = {
  gateio: { id },
  kucoin: { code: "200000", data: { orderId: id } },
  coinbase: { success: true, success_response: { order_id: id } },
  hyperliquid: {
    status: "ok",
    response: {
      type: "order",
      data: { statuses: [{ resting: { oid: 123 } }] },
    },
  },
  kraken: { error: [], result: { txid: [id] } },
  htx: { status: "ok", data: id },
  binance: { orderId: 123 },
  bybit: { retCode: 0, result: { orderId: id } },
  okx: { code: "0", msg: "", data: [{ sCode: "0", ordId: id }] },
  bitget: { code: "00000", data: { orderId: id } },
};
const checks = {
  gateio: ({ h }) => h.sign && h["x-gate-channel-id"] === "gateapinode",
  kucoin: ({ h }) =>
    h["kc-api-sign"] &&
    h["kc-api-partner-sign"] &&
    h["kc-api-partner"] === "NODESDK",
  coinbase: ({ h, b }) =>
    h.authorization?.startsWith("Bearer ") &&
    b.client_order_id?.startsWith("cbnode") &&
    h["user-agent"].includes("cbnode"),
  kraken: ({ h, b }) => h["api-sign"] && b.broker === "AA56 N84G TOOP ELJQ",
  htx: ({ q, b }) =>
    q.Signature && b["client-order-id"]?.startsWith("AA8568bd0c"),
  binance: ({ q, b }) =>
    (q.signature || b.signature) &&
    (q.newClientOrderId || b.newClientOrderId)?.startsWith("x-C5MUFJUJ"),
  bybit: ({ h }) => h["x-bapi-sign"] && h["x-referer"] === "bybitapinode",
  okx: ({ h, b }) => h["ok-access-sign"] && b.tag === "159881cb7207BCDE",
  bitget: ({ h }) => h["access-sign"] && h["x-channel-api-code"] === "hbnni",
};
for (const exchange of exchanges)
  test(exchange + " signs and keeps native attribution", async () => {
    const calls = [];
    nock(/.*/)
      .persist()
      .post(/.*/)
      .reply(function (path, body) {
        const h = this.req.headers;
        const q = Object.fromEntries(
          new URL("https://localhost" + path).searchParams,
        );
        const b =
          typeof body === "string"
            ? Object.fromEntries(new URLSearchParams(body))
            : body;
        if (exchange === "hyperliquid" && b.type) {
          const info = {
            userRole: { role: "user" },
            maxBuilderFee: 100,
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
          return [200, info[b.type]];
        }
        calls.push({ h, q, b });
        return [200, responses[exchange]];
      });
    try {
      const order = template(
        exchange,
        instrument(exchange, "BTC/USDT"),
        "buy",
        "50000",
        "0.001",
      );
      const result = await submit(order, generated(exchange)).catch(
        () => undefined,
      );
      assert.equal(String(result), id);
      if (exchange === "hyperliquid") {
        const actions = calls.map((c) => c.b.action);
        assert.ok(calls.every((c) => c.b.signature?.r && c.b.signature.s));
        assert.equal(
          actions.find((a) => a.type === "setReferrer")?.code,
          "SIEBLY",
        );
        const action = actions.find((a) => a.type === "order");
        assert.equal(action.orders[0].a, 10042);
        assert.deepEqual(action.builder, {
          b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
          f: 100,
        });
      } else {
        assert.equal(calls.length, 1);
        const { h, q, b } = calls[0];
        assert.ok(
          checks[exchange](calls[0]),
          JSON.stringify([Object.keys(h), Object.keys(q), Object.keys(b)]),
        );
      }
    } finally {
      nock.cleanAll();
    }
  });
