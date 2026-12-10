import assert from "node:assert/strict";
import test from "node:test";

import type { AssetPositionDto, TransactionRowDto } from "../shared-ledger/types.ts";
import {
  formatPositionReturn, positionPrice, positionReturnTenths, positionShares, positionsCsv, recentDividends,
} from "./position-summary.ts";

const position = (symbol: string, units: string, value: number | null, currency = "USD"): AssetPositionDto => ({
  symbol,
  name: symbol,
  units,
  value,
  valueExact: value === null ? null : { coefficient: String(Math.round(value * 100)), scale: 2 },
  currency,
  cost: null,
});

const costed = (row: AssetPositionDto, cost: number, currency = row.currency): AssetPositionDto =>
  ({ ...row, cost: { currency, value: cost, exact: { coefficient: String(Math.round(cost * 100)), scale: 2 } } });

test("a holding's return is its value over its cost from the same observation", () => {
  const fund = costed(position("FUND", "1000", 10500, "TWD"), 10000);
  assert.equal(positionReturnTenths(fund), 50);
  assert.equal(formatPositionReturn(fund, "en"), "+5.0%");
  assert.equal(formatPositionReturn(fund, "zh-TW"), "+5.0%");
  assert.equal(formatPositionReturn(costed(position("LOSS", "10", 9760, "TWD"), 10000), "en"), "−2.4%");
});

test("a return is shown as — when the cost is missing, not positive, or in another currency", () => {
  assert.equal(positionReturnTenths(position("FUND", "1000", 10500, "TWD")), null);
  assert.equal(formatPositionReturn(position("FUND", "1000", 10500, "TWD"), "zh-TW"), "—");
  assert.equal(formatPositionReturn(costed(position("FREE", "1000", 10500, "TWD"), 0), "en"), "—");
  assert.equal(formatPositionReturn(costed(position("ODD", "1000", 10500, "TWD"), -100), "en"), "—");
  assert.equal(formatPositionReturn(costed(position("FX", "1000", 10500, "TWD"), 300, "USD"), "en"), "—", "no rate is applied");
  assert.equal(formatPositionReturn(costed(position("NEW", "1000", null, "TWD"), 10000), "en"), "—", "an awaited value has no return");
});

const inexact = (row: AssetPositionDto, cost: number): AssetPositionDto =>
  ({ ...row, valueExact: null, cost: { currency: row.currency, value: cost } });

test("a holding without exact figures computes its return from the presentation numbers", () => {
  assert.equal(formatPositionReturn(inexact(position("FUND", "1000", 10500, "TWD"), 10000), "en"), "+5.0%");
  assert.equal(formatPositionReturn(inexact(position("LOSS", "10", 9760, "TWD"), 10000), "en"), "−2.4%");
  assert.equal(formatPositionReturn(inexact(position("FREE", "1000", 10500, "TWD"), 0), "en"), "—");
  assert.equal(formatPositionReturn(inexact(position("ODD", "1000", 10500, "TWD"), -1), "en"), "—");
});

test("a return that rounds to zero is an unsigned, neutral 0.0% in the page and the CSV", () => {
  const flat = costed(position("FLAT", "1", 9999.9, "TWD"), 10000);
  assert.equal(positionReturnTenths(flat), 0, "a true −0.001% has no sign once shown");
  assert.equal(formatPositionReturn(flat, "en"), "0.0%");
  assert.equal(formatPositionReturn(inexact(flat, 10000), "zh-TW"), "0.0%");
  const cell = positionsCsv([flat], {
    symbol: "s", name: "n", units: "u", price: "p", value: "v", cost: "c", return: "r", currency: "cur", share: "sh",
  }).split("\r\n")[1]!.split(",")[6];
  assert.equal(cell, "0.0%");
});

test("the page and the CSV show the same rounded return, half away from zero", () => {
  const values = [10500, 10245, 9755, 10004.9, 10005, 9995, 9995.1, 9999.9, 7500];
  const rows = values.map((value, index) => costed(position(`P${index}`, "1", value, "TWD"), 10000));
  const header = { symbol: "s", name: "n", units: "u", price: "p", value: "v", cost: "c", return: "r", currency: "cur", share: "sh" };
  const cells = positionsCsv(rows, header).split("\r\n").slice(1, -1).map((line) => line.split(",")[6]);
  const shown = rows.map((row) => formatPositionReturn(row, "en").replace("+", "").replace("−", "-"));
  assert.deepEqual(cells, shown);
  assert.deepEqual(shown, ["5.0%", "2.5%", "-2.5%", "0.0%", "0.1%", "-0.1%", "0.0%", "0.0%", "-25.0%"]);
});

test("the current price is the position value per unit, when both are known", () => {
  assert.equal(positionPrice(position("GOOG", "43", 14784.69)), 14784.69 / 43);
  assert.equal(positionPrice(position("CBRG", "1,500", 4140)), 2.76);
  assert.equal(positionPrice(position("NEW", "10", null)), null);
  assert.equal(positionPrice(position("DUST", "0", 0)), null);
  assert.equal(positionPrice(position("ODD", "--", 12)), null);
});

test("each holding's share is of the account's valued positions in the same currency", () => {
  const shares = positionShares([position("GOOG", "43", 750), position("MU", "7", 250), position("NEW", "1", null), position("TW", "1", 900, "TWD")]);
  assert.equal(shares.get("GOOG"), 0.75);
  assert.equal(shares.get("MU"), 0.25);
  assert.equal(shares.has("NEW"), false);
  assert.equal(shares.has("TW"), false, "a currency other than the largest one has no comparable share");
});

test("dividends in the last 90 days add up per currency", () => {
  const dividend = (date: string, amount: number, currency = "USD"): TransactionRowDto => ({
    date, occurredAtUtc: null, label: "Dividend", type: "dividend", amount, currency, note: null,
    investment: { securityName: "GOOG", quantity: { coefficient: "0", scale: 0 } },
  });
  const rows = [dividend("2026-09-01", 4.21), dividend("2026-10-01", 3.5), dividend("2026-06-01", 9), { ...dividend("2026-10-02", -100), type: "buy" }];
  assert.deepEqual(recentDividends(rows, "2026-10-05", "Asia/Taipei"), { count: 2, totals: [{ currency: "USD", value: 7.71 }] });
  assert.deepEqual(recentDividends([], "2026-10-05", "Asia/Taipei"), { count: 0, totals: [] });
});

test("the CSV export lists each holding with its price, value, cost, return and share", () => {
  const rows = [costed(position("GOOG", "43", 750), 600), position("MU", "7", 250)];
  const csv = positionsCsv(rows, {
    symbol: "代號", name: "名稱", units: "股數", price: "現價", value: "市值", cost: "投資成本", return: "報酬率", currency: "幣別", share: "佔帳戶",
  });
  assert.equal(csv, "﻿代號,名稱,股數,現價,市值,投資成本,報酬率,幣別,佔帳戶\r\nGOOG,GOOG,43,17.44186,750.00,600.00,25.0%,USD,75.0%\r\nMU,MU,7,35.71429,250.00,,,USD,25.0%\r\n");
});
