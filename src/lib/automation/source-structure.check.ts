import assert from "node:assert/strict";
import test from "node:test";
import { isSourceStructure, sourceStructure, type SourceStructureHoldingGrid } from "./source-structure.ts";

const grid = (columns: readonly string[]): SourceStructureHoldingGrid => ({
  reportType: "Stock",
  gridId: "gridStock",
  columns: columns.map((title, index) => ({ field: `F${index}`, title })),
  declaredColumns: columns.map((title, index) => ({ field: `F${index}`, title, group: null })),
  fieldDeclarations: columns.length,
  costRows: null,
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

test("a cost grid's row counts are admitted only as counts that add up", () => {
  const refused = { "no-currency": 1, "currency-mismatch": 0, "value-mismatch": 0, "not-decimal": 2, negative: 0, identity: 1 };
  const costRows = { considered: 7, carried: 3, refused };
  const valid = sourceStructure("yuanta-trade", [{ ...grid(["買入成本"]), costRows }]);
  const only = valid.grids[0]!;
  assert.deepEqual(only.costRows, costRows);
  assert.equal(isSourceStructure(valid), true);
  for (const changed of [
    { considered: 8, carried: 3, refused },
    { considered: 7, carried: 3, refused: { ...refused, identity: 0, "not-decimal": 3, rounding: 0 } },
    { considered: 7, carried: 3, refused: { ...refused, negative: -1, identity: 2 } },
    { considered: 7, carried: "3", refused },
    { considered: 7, carried: 3, refused, cost: "6,102.25" },
    { considered: 7, carried: 3, refused: { ...refused, identity: 0.5, "not-decimal": 2.5 } },
  ]) assert.equal(isSourceStructure({ ...valid, grids: [{ ...only, costRows: changed }] }), false, JSON.stringify(changed));
  const { costRows: _costRows, ...withoutCostRows } = only;
  assert.equal(isSourceStructure({ ...valid, grids: [withoutCostRows] }), false, "every grid says whether it is a cost grid");
});

test("a trade grid's sign counts are admitted only as counts that add up, and never beside cost counts", () => {
  const byDirection = {
    outflow: { rows: 3, negativeQuantity: 0, negativeCash: 3 },
    inflow: { rows: 2, negativeQuantity: 1, negativeCash: 0 },
    unsupported: { rows: 1, negativeQuantity: 0, negativeCash: 0 },
  };
  const signRows = { considered: 6, byDirection };
  const { costRows: _costRows, ...columns } = grid(["應收付"]);
  const valid = sourceStructure("yuanta-trade", [{ ...columns, reportType: "StockTrade", signRows }]);
  const only = valid.grids[0]!;
  assert.deepEqual(only, { ...columns, reportType: "StockTrade", signRows });
  assert.equal(isSourceStructure(valid), true);
  for (const changed of [
    { considered: 7, byDirection },
    { considered: 6, byDirection: { ...byDirection, inflow: { rows: 2, negativeQuantity: 3, negativeCash: 0 } } },
    { considered: 2, byDirection: { ...byDirection, outflow: { rows: -1, negativeQuantity: 0, negativeCash: 0 } } },
    { considered: 6, byDirection: { ...byDirection, unsupported: { rows: 1, negativeQuantity: 0.5, negativeCash: 0 } } },
    { considered: 5, byDirection: { outflow: byDirection.outflow, inflow: byDirection.inflow } },
    { considered: 6, byDirection: { ...byDirection, none: { rows: 0, negativeQuantity: 0, negativeCash: 0 } } },
    { considered: 6, byDirection: { ...byDirection, unsupported: { ...byDirection.unsupported, cash: "-100,142" } } },
    { considered: "6", byDirection },
    { considered: 6, byDirection, quantity: "-1,000" },
  ]) assert.equal(isSourceStructure({ ...valid, grids: [{ ...only, signRows: changed }] }), false, JSON.stringify(changed));
  assert.equal(isSourceStructure({ ...valid, grids: [{ ...only, costRows: null }] }), false, "a grid carries cost counts or sign counts, not both");
});

test("a source structure stays far below the worker frame limit by dropping its last grids", () => {
  const widest = grid(Array.from({ length: 64 }, (_, index) => `${"欄".repeat(46)}${String.fromCharCode(65 + (index % 26))}`));
  const recorded = sourceStructure("yuanta-trade", Array.from({ length: 32 }, () => widest));
  assert.ok(recorded.grids.length > 0 && recorded.grids.length < 32);
  assert.ok(new TextEncoder().encode(JSON.stringify(recorded)).length <= 256 * 1024);
  assert.equal(isSourceStructure(recorded), true);
  assert.equal(isSourceStructure({ ...recorded, grids: [...recorded.grids, widest] }), false);
});
