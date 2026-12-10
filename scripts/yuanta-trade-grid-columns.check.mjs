import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteOperationalStore } from "../src/ledger/pglite/operational.ts";
import { installFinancialStore } from "../src/ledger/pglite/store-layout.ts";

const run = promisify(execFile);
const SCRIPT = new URL("./yuanta-trade-grid-columns.mjs", import.meta.url).pathname;

const grid = (reportType, columns, declaredColumns, fieldDeclarations, costRows = null) => ({
  reportType, gridId: `grid${reportType}`, columns, declaredColumns, fieldDeclarations, costRows,
});
const noRefusals = { "no-currency": 0, "currency-mismatch": 0, "value-mismatch": 0, "not-decimal": 0, negative: 0, identity: 0 };

async function seededStore() {
  const dataDir = await mkdtemp(join(tmpdir(), "grid-columns-store-"));
  const store = await installFinancialStore(await PGlite.create(dataDir));
  const operational = createPgliteOperationalStore(store);
  const older = [grid("Stock", [{ field: "Code", title: "舊欄位" }], [], 1)];
  const newer = [
    grid("Stock", [{ field: "Code", title: "股票代號" }, { field: "CostAmt", title: "買入成本" }], [
      { field: "Code", title: "股票代號", group: null },
      { field: "CostAmt", title: "買入成本", group: null },
    ], 2),
    grid("Oversea", [{ field: "Code", title: "商品代號" }], [
      { field: "Code", title: "商品代號", group: null },
      { field: "CostAmt", title: "投資成本", group: null },
      { field: null, title: "未實現損益", group: null },
      { field: "PnlOrig", title: "原幣", group: "未實現損益" },
    ], 3, { considered: 4, carried: 1, refused: { ...noRefusals, "value-mismatch": 1, identity: 2 } }),
    grid("Wealth", [], [], 0, { considered: 2, carried: 2, refused: noRefusals }),
  ];
  const { costRows: _costRows, ...tradeColumns } = grid("StockTrade", [{ field: "Net", title: "應收付" }], [
    { field: "Net", title: "應收付", group: null },
  ], 1);
  const trades = [{ ...tradeColumns, signRows: { considered: 6, byDirection: {
    outflow: { rows: 3, negativeQuantity: 0, negativeCash: 3 },
    inflow: { rows: 2, negativeQuantity: 1, negativeCash: 0 },
    unsupported: { rows: 1, negativeQuantity: 0, negativeCash: 0 },
  } } }];
  for (const [startedAt, recorded] of [["2026-12-01T00:00:00.000Z", [older]], ["2026-12-08T00:00:00.000Z", [newer, trades]]]) {
    const { taskRunId } = await operational.createTaskRun({
      taskId: "yuanta-trade", kind: "sync", status: "running", attempt: 1, maxAttempts: 1, startedAt,
    });
    for (const [index, grids] of recorded.entries()) {
      await operational.appendRunEvent({
        runId: taskRunId, stage: "collection", outcome: "advanced", code: "source-structure-recorded",
        occurredAt: new Date(Date.parse(startedAt) + index * 1000).toISOString(), sourceStructure: { source: "yuanta-trade", grids },
      });
    }
  }
  await store.close();
  return dataDir;
}

/** Every file under `folder` with its size and modification time. */
async function snapshot(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    const { size, mtimeMs } = await stat(path);
    return `${path} ${size} ${mtimeMs}`;
  }));
  return files.sort();
}

/** Runs the script with its own temporary folder, so a copy it leaves behind shows. */
async function runScript(dataDir) {
  const scratch = await mkdtemp(join(tmpdir(), "grid-columns-tmp-"));
  try {
    return await run(process.execPath, ["--no-warnings", SCRIPT, dataDir], { env: { ...process.env, TMPDIR: scratch } })
      .finally(async () => assert.deepEqual(await readdir(scratch), [], "the script removes its copy"));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

test("the read script prints the latest Yuanta Trade run's grid columns from a copy, leaving the store as it was", async () => {
  const dataDir = await seededStore();
  try {
    const before = await snapshot(dataDir);
    const { stdout } = await runScript(dataDir);
    assert.deepEqual(await snapshot(dataDir), before, "the store folder is only read");
    assert.equal(stdout, [
      "Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:00.000Z.",
      "Stock (gridStock): the parser matched 2 columns; the column block declares 2 column objects and 2 fields.",
      "  Parser columns:",
      "    1. 股票代號 [Code]",
      "    2. 買入成本 [CostAmt]",
      "  Declared columns:",
      "    1. 股票代號 [Code]",
      "    2. 買入成本 [CostAmt]",
      "Oversea (gridOversea): the parser matched 1 columns; the column block declares 4 column objects and 3 fields.",
      "  Parser columns:",
      "    1. 商品代號 [Code]",
      "  Declared columns:",
      "    1. 商品代號 [Code]",
      "    2. 投資成本 [CostAmt]",
      "    3. 未實現損益 [no field]",
      "    4. 未實現損益 / 原幣 [PnlOrig]",
      "  Cost rows: 4 considered, 1 carried a cost; refused: value-mismatch 1, identity 2.",
      "Wealth (gridWealth): the parser matched 0 columns; the column block declares 0 column objects and 0 fields.",
      "  Parser columns:",
      "  Declared columns:",
      "  Cost rows: 2 considered, 2 carried a cost; refused: none.",
      "Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:01.000Z.",
      "StockTrade (gridStockTrade): the parser matched 1 columns; the column block declares 1 column objects and 1 fields.",
      "  Parser columns:",
      "    1. 應收付 [Net]",
      "  Declared columns:",
      "    1. 應收付 [Net]",
      "  Sign rows: 6 considered; outflow 3 (negative quantity 0, negative cash 3); "
        + "inflow 2 (negative quantity 1, negative cash 0); unsupported 1 (negative quantity 0, negative cash 0).",
      "",
    ].join("\n"));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("the read script refuses a store a running app holds", async () => {
  const dataDir = await seededStore();
  try {
    await writeFile(join(dataDir, "postmaster.pid"), "1\n");
    await assert.rejects(
      runScript(dataDir),
      (error) => error.code === 1 && /held by a running store/u.test(error.stderr),
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
