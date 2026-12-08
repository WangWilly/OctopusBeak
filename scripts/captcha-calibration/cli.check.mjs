import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseArguments } from "./arguments.ts";
import { temporaryCorpus } from "./check-fixtures.mjs";

const CLI = fileURLToPath(new URL("../captcha-calibration.ts", import.meta.url));

async function runCli(args) {
  const home = await mkdtemp(join(tmpdir(), "captcha-cli-home-"));
  const result = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", CLI, ...args], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { ...result, corpusCreated: existsSync(join(home, "OctopusBeakCalibration")) };
}

for (const args of [
  ["collect", "mega"],
  ["collect", "taishin", "--count", "201", "--allow-live-source"],
  ["collect", "rakuten", "--delay-ms", "1999", "--allow-live-source"],
]) {
  test(`${args.join(" ")} exits 2 before creating a browser or corpus directory`, async () => {
    const result = await runCli(args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /npm run calibrate:captcha -- collect <bank> --allow-live-source/u);
    assert.equal(result.corpusCreated, false);
  });
}

test("evaluate on an empty corpus says so and creates nothing", async () => {
  const result = await runCli(["evaluate", "rakuten"]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /No captures in .*OctopusBeakCalibration\/rakuten/u);
  assert.equal(result.corpusCreated, false);
});

test("evaluate --engine searches only that engine's strategies", async () => {
  const ids = Array.from({ length: 30 }, (_, index) => `engine-${index}`);
  const candidates = [
    { strategy: "pre=none|psm=single-line", answer: "12345", confidence: 0.99 },
    { strategy: "rec=ddddocr-common", answer: "12345", confidence: 0.9 },
    { strategy: "rec=ddddocr-common-old", answer: "54321", confidence: 0.99 },
  ];
  const corpus = await temporaryCorpus(ids, { version: 1, bank: "mega", entries: Object.fromEntries(ids.map((id) => [id, {
    confirmed: { answer: "12345", at: "user" },
    suggested: { at: "ocr", answer: "12345", agreementCount: 2, candidates },
  }])) });
  const result = await runCli(["evaluate", "mega", "--corpus", corpus, "--engine", "ddddocr-common", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const evaluation = JSON.parse(result.stdout);
  assert.deepEqual(evaluation.singleStrategyAccuracy.map(({ strategy, correct }) => [strategy, correct]), [["rec=ddddocr-common", 30]]);
  assert.ok(evaluation.results.every(({ configuration }) => configuration.strategies.join() === "rec=ddddocr-common"));
  assert.deepEqual(evaluation.recommendation.result.configuration, { policy: "confidence-only", strategies: ["rec=ddddocr-common"], threshold: 0.9 });
});

test("collect needs --allow-live-source and keeps the count and delay within the politeness limits", () => {
  assert.equal(parseArguments(["collect", "mega"]).kind, "usage-error");
  assert.deepEqual(parseArguments(["collect", "mega", "--allow-live-source"]), {
    kind: "collect", bank: "mega", count: 60, delayMs: 3000, headless: false,
  });
  assert.deepEqual(parseArguments(["collect", "rakuten", "--allow-live-source", "--count", "200", "--delay-ms", "2000", "--headless", "--corpus", "/tmp/x"]), {
    kind: "collect", bank: "rakuten", corpus: "/tmp/x", count: 200, delayMs: 2000, headless: true,
  });
  for (const args of [["--count", "201"], ["--count", "0"], ["--count", "1.5"], ["--delay-ms", "1999"], ["--delay-ms", "fast"], ["--count"]]) {
    assert.equal(parseArguments(["collect", "mega", "--allow-live-source", ...args]).kind, "usage-error", args.join(" "));
  }
});

test("other subcommands parse their own options only", () => {
  assert.deepEqual(parseArguments(["evaluate", "rakuten", "--json"]), { kind: "evaluate", bank: "rakuten", json: true });
  assert.deepEqual(parseArguments(["evaluate", "rakuten", "--engine", "ddddocr-common-old"]), { kind: "evaluate", bank: "rakuten", json: false, engine: "ddddocr-common-old" });
  assert.equal(parseArguments(["evaluate", "rakuten", "--engine", "ddddocr"]).kind, "usage-error");
  assert.equal(parseArguments(["evaluate", "rakuten", "--engine"]).kind, "usage-error");
  assert.equal(parseArguments(["prelabel", "rakuten", "--engine", "tesseract"]).kind, "usage-error");
  assert.deepEqual(parseArguments(["label", "taishin", "--corpus", "/tmp/c"]), { kind: "label", bank: "taishin", corpus: "/tmp/c" });
  assert.deepEqual(parseArguments(["prelabel", "mega"]), { kind: "prelabel", bank: "mega" });
  assert.equal(parseArguments(["label", "mega", "--allow-live-source"]).kind, "usage-error");
  assert.equal(parseArguments(["collect", "esun", "--allow-live-source"]).kind, "usage-error");
  assert.equal(parseArguments(["solve", "mega"]).kind, "usage-error");
  assert.equal(parseArguments([]).kind, "help");
});

test("label listens only on loopback or a Tailscale address", () => {
  assert.deepEqual(parseArguments(["label", "feib", "--listen", "100.64.0.1"]), { kind: "label", bank: "feib", listen: "100.64.0.1" });
  assert.deepEqual(parseArguments(["label", "feib", "--listen", "127.0.0.1"]), { kind: "label", bank: "feib", listen: "127.0.0.1" });
  for (const address of ["0.0.0.0", "192.168.1.10", "100.63.255.1", "100.128.0.1", "100.300.0.1", "::"]) {
    assert.equal(parseArguments(["label", "feib", "--listen", address]).kind, "usage-error", address);
  }
  assert.equal(parseArguments(["prelabel", "feib", "--listen", "100.64.0.1"]).kind, "usage-error");
});
