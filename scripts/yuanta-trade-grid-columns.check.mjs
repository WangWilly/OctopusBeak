import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { createPgliteOperationalStore } from "../src/ledger/pglite/operational.ts";
import { installFinancialStore } from "../src/ledger/pglite/store-layout.ts";

const run = promisify(execFile);
const SCRIPT = new URL("./yuanta-trade-grid-columns.mjs", import.meta.url).pathname;

async function seededStore() {
  const dataDir = await mkdtemp(join(tmpdir(), "grid-columns-store-"));
  const store = await installFinancialStore(await PGlite.create(dataDir));
  const operational = createPgliteOperationalStore(store);
  const structure = (columns) => ({
    source: "yuanta-trade",
    grids: [
      { reportType: "Stock", gridId: "gridStock", columns },
      { reportType: "Oversea", gridId: "gridOversea", columns: ["商品代號", "投資成本"] },
    ],
  });
  for (const [startedAt, columns] of [
    ["2026-12-01T00:00:00.000Z", ["股票代號", "舊欄位"]],
    ["2026-12-08T00:00:00.000Z", ["股票代號", "成本價格", "買入成本"]],
  ]) {
    const { taskRunId } = await operational.createTaskRun({
      taskId: "yuanta-trade", kind: "sync", status: "running", attempt: 1, maxAttempts: 1, startedAt,
    });
    await operational.appendRunEvent({
      runId: taskRunId, stage: "collection", outcome: "advanced", code: "source-structure-recorded",
      occurredAt: startedAt, sourceStructure: structure(columns),
    });
  }
  await store.close();
  return dataDir;
}

test("the read script prints the latest Yuanta Trade run's grid column titles", async () => {
  const dataDir = await seededStore();
  try {
    const { stdout } = await run(process.execPath, ["--no-warnings", SCRIPT, dataDir]);
    assert.equal(stdout, [
      "Yuanta Trade run of yuanta-trade, started 2026-12-08T00:00:00.000Z, recorded 2026-12-08T00:00:00.000Z.",
      "Stock (gridStock), 3 columns:",
      "  1. 股票代號",
      "  2. 成本價格",
      "  3. 買入成本",
      "Oversea (gridOversea), 2 columns:",
      "  1. 商品代號",
      "  2. 投資成本",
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
      run(process.execPath, ["--no-warnings", SCRIPT, dataDir]),
      (error) => error.code === 1 && /held by a running store/u.test(error.stderr),
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
