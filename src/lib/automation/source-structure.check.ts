import assert from "node:assert/strict";
import test from "node:test";
import { isSourceStructure, sourceStructure, type SourceStructureGrid } from "./source-structure.ts";

const grid = (columns: readonly string[]): SourceStructureGrid => ({
  reportType: "Stock",
  gridId: "gridStock",
  columns: columns.map((title, index) => ({ field: `F${index}`, title })),
  declaredColumns: columns.map((title, index) => ({ field: `F${index}`, title, group: null })),
  fieldDeclarations: columns.length,
});

test("a title loses account numbers and amounts however they are written, and keeps short numbers", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["合計 1,234,567", "合計 [已遮蔽]"],
    ["帳號 0123 4567 8901", "帳號 [已遮蔽]"],
    ["帳號 984C-0123457", "帳號 984C-[已遮蔽]"],
    ["成本 12,345", "成本 [已遮蔽]"],
    ["全形 １２３４", "全形 [已遮蔽]"],
    ["grid2024Stock", "grid[已遮蔽]Stock"],
    ["近 3 個月 (原幣)", "近 3 個月 (原幣)"],
    ["成本 123", "成本 123"],
  ];
  for (const [title, expected] of cases) {
    const recorded = sourceStructure("yuanta-trade", [grid([title])]).grids[0]!;
    assert.equal(recorded.columns[0]?.title, expected, title);
    assert.equal(recorded.declaredColumns[0]?.title, expected, title);
  }
  const long = sourceStructure("yuanta-trade", [grid(["長".repeat(60)])]);
  assert.equal(long.grids[0]?.columns[0]?.title, "長".repeat(48));
  assert.equal(isSourceStructure(long), true);
});

test("a source structure is admitted only in the shape the builder produces", () => {
  const valid = sourceStructure("yuanta-trade", [grid(["買入成本"])]);
  const only = valid.grids[0]!;
  assert.equal(isSourceStructure(valid), true);
  assert.equal(isSourceStructure({ ...valid, source: "yuanta-fund" }), false);
  assert.equal(isSourceStructure({ ...valid, rowCount: 1 }), false);
  for (const changed of [
    { ...only, columns: [{ field: "A", title: "帳號 98765432" }] },
    { ...only, columns: [{ field: "A", title: "合計 1,234,567" }] },
    { ...only, columns: [{ field: "A", title: "長".repeat(49) }] },
    { ...only, columns: [{ field: "A", title: "成本", value: "1" }] },
    { ...only, declaredColumns: [{ field: null, title: "成本" }] },
    { ...only, fieldDeclarations: -1 },
    { ...only, rows: [] },
  ]) assert.equal(isSourceStructure({ ...valid, grids: [changed] }), false, JSON.stringify(changed));
});

test("a source structure stays far below the worker frame limit by dropping its last grids", () => {
  const widest = grid(Array.from({ length: 64 }, (_, index) => `${"欄".repeat(46)}${String.fromCharCode(65 + (index % 26))}`));
  const recorded = sourceStructure("yuanta-trade", Array.from({ length: 32 }, () => widest));
  assert.ok(recorded.grids.length > 0 && recorded.grids.length < 32);
  assert.ok(new TextEncoder().encode(JSON.stringify(recorded)).length <= 256 * 1024);
  assert.equal(isSourceStructure(recorded), true);
  assert.equal(isSourceStructure({ ...recorded, grids: [...recorded.grids, widest] }), false);
});
