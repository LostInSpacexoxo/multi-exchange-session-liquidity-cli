import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "session-pack-"));
const consumer = join(temp, "consumer");
const { name } = JSON.parse(readFileSync("package.json", "utf8"));
const run = (bin, args, cwd = consumer) =>
  execFileSync(bin, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
try {
  mkdirSync(consumer);
  const [pack] = JSON.parse(
    run(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", temp],
      process.cwd(),
    ),
  );
  const file = join(temp, pack.filename);
  const entries = run("tar", ["-tzf", file]).trim().split("\n");
  const expected = [
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    ...readdirSync("src").flatMap((s) => {
      assert.match(s, /^[a-z-]+\.ts$/);
      return ["js", "d.ts"].map(
        (ext) => "package/dist/" + s.replace(/ts$/, ext),
      );
    }),
  ];
  assert.deepEqual(
    entries.sort(),
    expected.sort(),
    "Unexpected or missing package files",
  );
  const unsafe =
    /\/workspace|\/home\/box|-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_)[\w-]{25,}|AKIA[A-Z\d]{16}|(?:api[_-]?(?:key|secret)|private[_-]?key|password|passphrase|token)["']?\s*[:=]\s*["'][^"'\n]{8,}["']|(?:^|\/)__tests__\//im;
  for (const entry of entries) {
    const text = run("tar", ["-xOzf", file, entry]);
    assert.ok(!unsafe.test(text), "Unsafe content in " + entry);
  }
  console.log("Tarball contents passed (" + entries.length + " files)");
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "package-smoke", private: true, type: "module" }),
  );
  run("npm", ["install", "--ignore-scripts", "--no-fund", "--no-audit", file]);
  const cli = join(consumer, "node_modules", ".bin", name);
  assert.match(run(cli, ["--help"]), /plan-schedule/);
  const sample = JSON.parse(
    run(cli, ["windows", "--fixture", "--symbol", "BTC/USDT", "--json"]),
  );
  assert.equal(sample.windows.length, 5);
  run(process.execPath, [
    "--input-type=module",
    "-e",
    `import { exchanges, planSchedule, session } from '${name}'; if (exchanges.length!==10||session(8)!=='Europe'||typeof planSchedule!=='function') process.exit(1)`,
  ]);
  writeFileSync(
    join(consumer, "check.ts"),
    `
 import { analyze, rankWindows, planSchedule, type Exchange, type Profile } from '${name}';
 const exchange:Exchange='coinbase';
 const profiles:Profile[]=(await analyze({symbol:'BTC/USDT',exchanges:[exchange],fixture:true})).profiles;
 const cost:number=rankWindows(profiles)[0].slippageBps;
 const plan=await planSchedule({symbol:'BTC/USDT',exchange,side:'buy',notionalUsd:50,fixture:true});
 for(const s of plan.schedule) if(s.exchange==='coinbase') { const id:string=s.payload.product_id; }
 // @ts-expect-error reject unsupported exchange names
 const invalid:Exchange='unknown';
 `,
  );
  run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--noEmit",
    "--module",
    "NodeNext",
    "--target",
    "ES2023",
    "check.ts",
  ]);
  console.log(
    "Clean install, CLI help and fixtures, ESM import and strict TypeScript consumer passed",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
