import { randomUUID, createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import * as sdk from "./sdk.js";
import { check, type Exchange } from "./model.js";
const { network } = sdk;
export type Side = "buy" | "sell";
function precision(digits: unknown) {
  const n = Number(digits);
  check(Number.isInteger(n) && n >= 0 && n <= 18, "Invalid size precision");
  return new Decimal(10).pow(-n).toFixed();
}
export async function sizeStep(
  exchange: Exchange,
  symbol: string,
): Promise<string | number> {
  switch (exchange) {
    case "gateio":
      return precision(
        (
          await new sdk.Gate({}, network).getSpotCurrencyPair({
            currency_pair: symbol,
          })
        ).amount_precision,
      );
    case "kucoin":
      return (await new sdk.Kucoin({}, network).getSymbol({ symbol })).data
        .baseIncrement;
    case "coinbase":
      return (
        await new sdk.Coinbase({}, network).getPublicProduct({
          product_id: symbol,
        })
      ).base_increment;
    case "hyperliquid": {
      const asset = await new sdk.Hyperliquid({}, network).resolveAsset(symbol);
      check(asset.kind === "spot", "Expected spot asset");
      return precision(asset.szDecimals);
    }
    case "kraken":
      return precision(
        Object.values(
          (await new sdk.Kraken({}, network).getAssetPairs({ pair: symbol }))
            .result,
        )[0].lot_decimals,
      );
    case "htx":
      return precision(
        (await new sdk.Htx({}, network).getMarketSymbolsSettings()).data.find(
          (s) => s.symbol === symbol,
        )?.ap,
      );
    case "binance": {
      const info = await new sdk.Binance(
        { disableTimeSync: true },
        network,
      ).getExchangeInfo({ symbol });
      const filter = info.symbols
        .find((s) => s.symbol === symbol)
        ?.filters.find((f) => f.filterType === "LOT_SIZE");
      check(filter && "stepSize" in filter, "No lot size");
      return filter.stepSize;
    }
    case "bybit":
      return (
        await new sdk.Bybit({}, network).getInstrumentsInfo({
          category: "spot",
          symbol,
        })
      ).result.list[0].lotSizeFilter.basePrecision;
    case "okx":
      return (
        await new sdk.Okx({}, network).getInstruments({
          instId: symbol,
          instType: "SPOT",
        })
      )[0].lotSz;
    case "bitget":
      return precision(
        (
          await new sdk.Bitget({}, network).getSpotSymbolInfo({ symbol })
        ).data.find((s) => s.symbol === symbol)?.quantityPrecision,
      );
  }
}

function required(name: string) {
  const value = process.env[name];
  check(
    value && value.trim(),
    "Missing live credentials for selected exchange",
  );
  return value;
}
export function credentials(exchange: Exchange) {
  const env = (field: string) => required(exchange.toUpperCase() + "_" + field);
  const apiKey = exchange === "hyperliquid" ? "" : env("API_KEY");
  const apiSecret =
    exchange === "hyperliquid" ? env("PRIVATE_KEY") : env("API_SECRET");
  const apiPass = ["kucoin", "okx", "bitget"].includes(exchange)
    ? env("API_PASSPHRASE")
    : "";
  const account = exchange === "htx" ? env("ACCOUNT_ID") : "";
  const owner = createHash("sha256")
    .update(JSON.stringify([exchange, apiKey || apiSecret, account]))
    .digest("hex");
  return { apiKey, apiSecret, apiPass, account, owner };
}
type Auth = ReturnType<typeof credentials>;

// Pass SDK inputs unchanged. SDKs generate their own attribution and client IDs.
export function template(
  exchange: Exchange,
  symbol: string,
  side: Side,
  price: string,
  size: string,
  fixtureId?: string,
) {
  const upper = side === "buy" ? "BUY" : "SELL";
  switch (exchange) {
    case "gateio":
      return {
        exchange,
        method: "submitSpotOrder",
        payload: {
          currency_pair: symbol,
          type: "limit",
          account: "spot",
          side,
          amount: size,
          price,
          time_in_force: "gtc",
        },
      } as const;
    case "kucoin":
      return {
        exchange,
        method: "submitHFOrder",
        payload: {
          symbol,
          clientOid: fixtureId ?? randomUUID(),
          side,
          type: "limit",
          price,
          size,
          timeInForce: "GTC",
        },
      } as const;
    case "coinbase":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          product_id: symbol,
          side: upper,
          order_configuration: {
            limit_limit_gtc: {
              base_size: size,
              limit_price: price,
              post_only: false,
            },
          },
        },
      } as const;
    case "hyperliquid":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          orders: [
            {
              a: symbol,
              b: side === "buy",
              p: price,
              s: size,
              r: false,
              t: { limit: { tif: "Gtc" as const } },
            },
          ],
          grouping: "na" as const,
        },
      };
    case "kraken":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          pair: symbol,
          type: side,
          ordertype: "limit",
          price,
          volume: size,
        },
      } as const;
    case "htx":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          "account-id": "$HTX_ACCOUNT_ID",
          symbol,
          type: `${side}-limit`,
          price,
          amount: size,
        },
      } as const;
    case "binance":
      return {
        exchange,
        method: "submitNewOrder",
        payload: {
          symbol,
          side: upper,
          type: "LIMIT",
          timeInForce: "GTC",
          quantity: size,
          price,
        },
      } as const;
    case "bybit":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          category: "spot",
          symbol,
          side: side === "buy" ? "Buy" : "Sell",
          orderType: "Limit",
          qty: size,
          price,
          timeInForce: "GTC",
        },
      } as const;
    case "okx":
      return {
        exchange,
        method: "submitOrder",
        payload: {
          instId: symbol,
          tdMode: "cash",
          side,
          ordType: "limit",
          px: price,
          sz: size,
        },
      } as const;
    case "bitget":
      return {
        exchange,
        method: "spotSubmitOrder",
        payload: {
          symbol,
          side,
          orderType: "limit",
          force: "gtc",
          price,
          size,
        },
      } as const;
  }
}
export type Template = ReturnType<typeof template>;
const binance = ({ apiKey, apiSecret }: Auth) =>
  new sdk.Binance(
    { api_key: apiKey, api_secret: apiSecret, disableTimeSync: true },
    network,
  );
const kucoin = ({ apiKey, apiSecret, apiPass }: Auth) =>
  new sdk.Kucoin({ apiKey, apiSecret, apiPassphrase: apiPass }, network);
const bybit = ({ apiKey, apiSecret }: Auth) =>
  new sdk.Bybit({ key: apiKey, secret: apiSecret }, network);
const hyper = ({ apiSecret }: Auth) =>
  new sdk.Hyperliquid({ privateKey: apiSecret }, network);
const coinbase = ({ apiKey, apiSecret }: Auth) =>
  new sdk.Coinbase(
    { apiKey, apiSecret: apiSecret.replaceAll("\\n", "\n") },
    network,
  );
export async function submit(order: Template, auth: Auth) {
  const { apiKey, apiSecret, apiPass } = auth;
  const keys = { apiKey, apiSecret };
  switch (order.exchange) {
    case "gateio":
      return (await new sdk.Gate(keys, network).submitSpotOrder(order.payload))
        .id;
    case "kucoin":
      return (await kucoin(auth).submitHFOrder(order.payload)).data.orderId;
    case "coinbase": {
      const result = await coinbase(auth).submitOrder(order.payload);
      return result.success ? result.success_response?.order_id : undefined;
    }
    case "hyperliquid": {
      const res = await hyper(auth).submitOrder(order.payload);
      if (res.status === "ok") {
        const status = res.response.data.statuses[0];
        if (typeof status === "object") {
          if ("resting" in status) return status.resting.oid;
          if ("filled" in status) return status.filled.oid;
        }
      }
      return undefined;
    }
    case "kraken":
      return (await new sdk.Kraken(keys, network).submitOrder(order.payload))
        .result.txid?.[0];
    case "htx":
      return (
        await new sdk.Htx(keys, network).submitOrder({
          ...order.payload,
          "account-id": auth.account,
        })
      ).data;
    case "binance":
      return (await binance(auth).submitNewOrder(order.payload)).orderId;
    case "bybit": {
      const r = await bybit(auth).submitOrder(order.payload);
      return r.retCode === 0 ? r.result.orderId : undefined;
    }
    case "okx": {
      const [r] = await new sdk.Okx({ ...keys, apiPass }, network).submitOrder(
        order.payload,
      );
      return r.sCode === "0" ? r.ordId : undefined;
    }
    case "bitget":
      return (
        await new sdk.Bitget({ ...keys, apiPass }, network).spotSubmitOrder(
          order.payload,
        )
      ).data.orderId;
  }
}

export interface Owned {
  exchange: Exchange;
  symbol: string;
  orderId: string;
}
// Cancellation acknowledgements can precede matching engine updates.
// Keep the open slot until an order lookup confirms a terminal state.
export async function closed({ exchange, symbol, orderId }: Owned, auth: Auth) {
  const { apiKey, apiSecret, apiPass } = auth;
  const keys = { apiKey, apiSecret };
  switch (exchange) {
    case "gateio":
      return ["closed", "cancelled"].includes(
        (
          await new sdk.Gate(keys, network).getSpotOrder({
            order_id: orderId,
            currency_pair: symbol,
          })
        ).status ?? "",
      );
    case "kucoin":
      return (
        (await kucoin(auth).getHFOrderDetailsByOrderId({ symbol, orderId }))
          .data.active === false
      );
    case "coinbase":
      return ["FILLED", "CANCELLED", "EXPIRED", "FAILED"].includes(
        (await coinbase(auth).getOrder({ order_id: orderId })).order.status,
      );
    case "hyperliquid": {
      const r = await hyper(auth).getOrderStatus({ oid: orderId });
      return (
        r.status === "order" &&
        ["filled", "canceled", "rejected"].includes(r.order.status)
      );
    }
    case "kraken":
      return ["closed", "canceled", "expired"].includes(
        (await new sdk.Kraken(keys, network).getOrders({ txid: orderId }))
          .result[orderId].status,
      );
    case "htx":
      return ["filled", "partial-canceled", "canceled"].includes(
        (await new sdk.Htx(keys, network).getOrder({ orderId })).data.state,
      );
    case "binance":
      return ["CANCELED", "EXPIRED", "FILLED", "REJECTED"].includes(
        (await binance(auth).getOrder({ symbol, orderId: Number(orderId) }))
          .status,
      );
    case "bybit": {
      const r = await bybit(auth).getHistoricOrders({
        category: "spot",
        symbol,
        orderId,
      });
      return (
        r.retCode === 0 &&
        r.result.list.some(
          (o) =>
            o.orderId === orderId &&
            [
              "Cancelled",
              "Filled",
              "Rejected",
              "PartiallyFilledCanceled",
            ].includes(o.orderStatus),
        )
      );
    }
    case "okx":
      return ["filled", "canceled"].includes(
        (
          await new sdk.Okx({ ...keys, apiPass }, network).getOrderDetails({
            instId: symbol,
            ordId: orderId,
          })
        )[0].state,
      );
    case "bitget":
      return (
        await new sdk.Bitget({ ...keys, apiPass }, network).getSpotOrder({
          orderId,
        })
      ).data.some(
        (o) =>
          o.orderId === orderId && ["filled", "cancelled"].includes(o.status),
      );
  }
}
export async function cancel(
  { exchange, symbol, orderId }: Owned,
  auth: Auth,
): Promise<unknown> {
  const { apiKey, apiSecret, apiPass } = auth;
  const keys = { apiKey, apiSecret };
  switch (exchange) {
    case "gateio":
      return new sdk.Gate(keys, network).cancelSpotOrder({
        order_id: orderId,
        currency_pair: symbol,
      });
    case "kucoin":
      return kucoin(auth).cancelHFOrder({ orderId, symbol });
    case "coinbase":
      return coinbase(auth).cancelOrders({ order_ids: [orderId] });
    case "hyperliquid":
      return hyper(auth).cancelOrders({
        cancels: [{ a: symbol, o: Number(orderId) }],
      });
    case "kraken":
      return new sdk.Kraken(keys, network).cancelOrder({ txid: orderId });
    case "htx":
      return new sdk.Htx(keys, network).cancelOrderById({ orderId });
    case "binance":
      return binance(auth).cancelOrder({ symbol, orderId: Number(orderId) });
    case "bybit":
      return bybit(auth).cancelOrder({ category: "spot", symbol, orderId });
    case "okx":
      return new sdk.Okx({ ...keys, apiPass }, network).cancelOrder({
        instId: symbol,
        ordId: orderId,
      });
    case "bitget":
      return new sdk.Bitget({ ...keys, apiPass }, network).spotCancelOrder({
        symbol,
        orderId,
      });
  }
}
