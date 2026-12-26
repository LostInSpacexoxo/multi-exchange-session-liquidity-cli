import { execFileSync } from "node:child_process";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Public live tests require RUN_LIVE_TESTS=1");
  process.exit(1);
}
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const { analyze, exchanges } = await import("../dist/index.js");
const { profiles } = await analyze({ symbol: "BTC/USDT", days: 1 });
for (const exchange of exchanges) {
  const p = profiles.find((r) => r.exchange === exchange);
  if (p)
    console.log(
      `PASS ${exchange} ${p.symbol} ${p.hours.reduce((n, h) => n + h.bars, 0)} bars, bid ${p.bid}, ask ${p.ask}`,
    );
  else {
    console.error(`FAIL ${exchange} missing valid candles or book`);
    process.exitCode = 1;
  }
}
console.log(`${profiles.length}/${exchanges.length} public venues passed`);
