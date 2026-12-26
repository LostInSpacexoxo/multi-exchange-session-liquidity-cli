import { randomUUID, createHmac } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  openSync,
  closeSync,
  fsyncSync,
  writeFileSync,
  readFileSync,
  renameSync,
  mkdirSync,
  unlinkSync,
  existsSync,
  lstatSync,
} from "node:fs";
import {
  DAY,
  HOUR,
  check,
  exchanges,
  InputError,
  type Exchange,
} from "./model.js";
import { session } from "./engine.js";
import {
  cancel,
  closed,
  credentials,
  submit,
  type Template,
} from "./orders.js";

export const caps = Object.freeze({
  orderUsd: 100,
  sessionUsd: 200,
  dayUsd: 300,
  openOrders: 5,
});
type Auth = ReturnType<typeof credentials>;
interface Entry {
  ref: string;
  at: number;
  exchange: Exchange;
  symbol: string;
  cents: number;
  owner: string;
  state: "reserved" | "open" | "closed";
  orderId?: string;
  proof?: string;
}
function proof(e: Entry, auth: Auth) {
  return createHmac("sha256", auth.apiSecret)
    .update(
      JSON.stringify([
        "session-liquidity-v1",
        e.owner,
        e.ref,
        e.at,
        e.exchange,
        e.symbol,
        e.cents,
        e.orderId,
      ]),
    )
    .digest("hex");
}
function validId(id: unknown, exchange: Exchange): id is string {
  return (
    typeof id === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(id) &&
    (!["hyperliquid", "binance"].includes(exchange) ||
      (Number.isSafeInteger(+id) && +id > 0 && String(+id) === id))
  );
}
function read(path: string): Entry[] {
  if (!existsSync(path)) return [];
  check(lstatSync(path).isFile(), "Invalid order journal");
  const entries: Entry[] = JSON.parse(readFileSync(path, "utf8"));
  check(
    Array.isArray(entries) &&
      entries.every(
        (e) =>
          e &&
          exchanges.includes(e.exchange) &&
          Number.isSafeInteger(e.at) &&
          e.at > 0 &&
          Number.isSafeInteger(e.cents) &&
          e.cents > 0 &&
          e.cents <= caps.orderUsd * 100 &&
          typeof e.symbol === "string" &&
          typeof e.owner === "string" &&
          typeof e.ref === "string" &&
          (e.state === "reserved" ||
            (["open", "closed"].includes(e.state) &&
              validId(e.orderId, e.exchange) &&
              typeof e.proof === "string")),
      ),
    "Invalid order journal",
  );
  return entries;
}
async function locked<T>(
  action: (entries: Entry[], save: () => void) => Promise<T>,
) {
  const dir = join(homedir(), ".session-liquidity");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  check(
    stat.isDirectory() &&
      (process.platform === "win32" || (stat.mode & 0o077) === 0),
    "Order journal directory must be private",
  );
  const path = join(dir, "orders.json"),
    lock = path + ".lock";
  try {
    closeSync(openSync(lock, "wx", 0o600));
  } catch {
    throw new InputError("Order journal locked or inaccessible");
  }
  try {
    const entries = read(path);
    const save = () => {
      const tmp = join(dir, randomUUID());
      const fd = openSync(tmp, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(entries) + "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, path);
      if (process.platform !== "win32") {
        const directory = openSync(dir, "r");
        try {
          fsyncSync(directory);
        } finally {
          closeSync(directory);
        }
      }
    };
    return await action(entries, save);
  } finally {
    unlinkSync(lock);
  }
}

export function budget(entries: Entry[], candidate: Entry) {
  const day = (at: number) => Math.floor(at / DAY);
  const window = (at: number) => session(new Date(at).getUTCHours());
  const total = (list: Entry[]) =>
    list.reduce((sum, e) => sum + e.cents, candidate.cents);
  const today = entries.filter((e) => day(e.at) === day(candidate.at));
  check(
    candidate.cents > 0 && candidate.cents <= caps.orderUsd * 100,
    "Per-order cap exceeded",
  );
  check(
    entries.filter((e) => e.state !== "closed").length < caps.openOrders,
    "Open-order cap reached",
  );
  check(total(today) <= caps.dayUsd * 100, "Daily cap exceeded");
  check(
    total(today.filter((e) => window(e.at) === window(candidate.at))) <=
      caps.sessionUsd * 100,
    "Session cap exceeded",
  );
  check(
    !entries.some(
      (e) =>
        e.exchange === candidate.exchange &&
        e.symbol === candidate.symbol &&
        Math.floor(e.at / HOUR) === Math.floor(candidate.at / HOUR),
    ),
    "Already reserved this venue, symbol and UTC hour",
  );
}

export async function execute(
  order: Template,
  symbol: string,
  cents: number,
  auth: Auth,
  started: number,
) {
  return locked(async (entries, save) => {
    const at = Date.now();
    check(
      at >= started &&
        at - started < 30000 &&
        Math.floor(at / HOUR) === Math.floor(started / HOUR),
      "Expired execution window",
    );
    const entry: Entry = {
      ref: randomUUID(),
      exchange: order.exchange,
      symbol,
      cents,
      at,
      owner: auth.owner,
      state: "reserved",
    };
    budget(entries, entry);
    entries.push(entry);
    save();
    const id = await submit(order, auth).catch(() => undefined);
    check(
      typeof id === "string" ||
        (typeof id === "number" && Number.isSafeInteger(id)),
      "Submission unconfirmed. Reservation retained. Reconcile with exchange.",
    );
    check(
      validId(String(id), order.exchange),
      "Invalid order ID. Reservation retained.",
    );
    entry.orderId = String(id);
    entry.proof = proof(entry, auth);
    entry.state = "open";
    save();
    return entry.ref;
  });
}

export async function cancelOwned(ref: string, live = false) {
  check(typeof live === "boolean", "Invalid live flag");
  check(
    typeof ref === "string" && /^[a-f0-9-]{36}$/.test(ref),
    "Expected local journal reference",
  );
  return locked(async (entries, save) => {
    const entry = entries.find((e) => e.ref === ref);
    check(
      entry?.state === "open" && entry.orderId,
      "No open owned order for this reference",
    );
    const { exchange, symbol, orderId } = entry;
    const summary = { exchange, symbol, ref };
    if (!live) return { ...summary, status: "dry-run" as const };
    const auth = credentials(exchange);
    check(
      auth.owner === entry.owner && entry.proof === proof(entry, auth),
      "Order ownership mismatch",
    );
    const owned = { exchange, symbol, orderId };
    try {
      if (!(await closed(owned, auth))) {
        await cancel(owned, auth);
        if (!(await closed(owned, auth)))
          return { ...summary, status: "unconfirmed" as const };
      }
    } catch {
      throw new InputError("Cancellation unconfirmed. Open slot retained.");
    }
    entry.state = "closed";
    save();
    return { ...summary, status: "closed" as const };
  });
}
