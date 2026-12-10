import assert from "node:assert/strict";
import test from "node:test";
import type { InvestmentValidatedCapture } from "../ledger/canonical/investment-financial-admission.ts";
import { createTestPGlite } from "../ledger/pglite/baseline-test-template.ts";
import { commitPGliteCanonicalInvestmentCapture } from "../ledger/pglite/investment.ts";
import { createPGliteCanonicalOverviewQuery } from "../ledger/pglite/overview.ts";
import { PGliteStore } from "../ledger/pglite/transaction.ts";
import type { PGliteWorkflowRunItem } from "../ledger/pglite/workflow-run.ts";
import { formatPositionReturn, positionReturnTenths } from "../lib/shared-accounts/position-summary.ts";
import { mapCanonicalProduct } from "../lib/shared-ledger/server/canonical-product.ts";
import { yuantaCollectionContext, yuantaStagingHandle } from "./yuanta-collection.fixtures.ts";
import {
  parseReportPage,
  stageYuantaTrade,
  type YuantaTradeCollectionInput,
  type YuantaTradeReportPage,
} from "./yuanta-trade-statements.ts";

const ACCOUNT = "984C-0123457";
const dateRange = { startDate: "2026/08/01", endDate: "2026/08/31" };

type Column = readonly [field: string, title: string];
type Grid = Readonly<{ gridId: string; columns: readonly Column[]; rows: readonly Record<string, string>[] }>;

const FOREIGN_SECURITY: readonly Column[] = [
  ["TargetStockID_C1", "商品代號"], ["MarketPriceDate_C7", "市價日期"], ["ReferenceMarketPrice_C8", "參考市價"],
  ["PresentValue_C45", "原幣現值"], ["PresentValueTWD_C6", "台幣現值"], ["UnrealizedGainTWD_C10", "未實現損益 (約當台幣)"],
  ["BrkAccount_C50", "交易帳號"], ["TargetStockName_C2", "商品名稱"], ["Currency_C3", "交易幣別"],
  ["TransactionCost_C17", "成本價格"], ["TransactionCost_C9", "買入成本"], ["Amount_C4", "面額/股數"],
  ["UnrealizedGain_C11", "未實現損益 (原幣)"], ["ReferenceRateOfReturn_C12", "參考報酬率"], ["ExchangeRate_C5", "參考匯率 (原幣)"],
];
const UNRECORDED_ACCOUNT_COLUMN: Column = ["BrkAccount_C50", "交易帳號"];
const UNRECORDED_PRODUCT_CODE_COLUMN: Column = ["ProductID", "商品代號"];
const WEALTH_FUND: readonly Column[] = [
  ["StockID_C1", "基金名稱"], ["PresentValueOriginal_C7", "參考現值 (原幣)"], ["NetValue_C8", "參考淨值"],
  ["UnrealizedGainTWD_C9", "未實現損益 (台幣)"], ["PresentValueTWD_C6", "參考現值 (約當台幣)"], ["Currency_C3", "計價幣別"],
  ["NetValueDate_C5", "淨值日"], ["Lots_C4", "單位數"], ["CostOfInvestmentOriginal_C11", "投資成本"],
  ["UnrealizedGainOriginal_C12", "未實現損益"], ["Dividend_C13", "累計配息"], ["DividendRateOfReturn_C14", "含息報酬率"],
  ["RateOfReturnOriginal_C15", "不含息報酬率"], ["EstimateFee_C16", "手續費"], ["ExchangeRate_C17", "參考匯率"],
  UNRECORDED_ACCOUNT_COLUMN, UNRECORDED_PRODUCT_CODE_COLUMN,
];
const DOMESTIC_STOCK: readonly Column[] = [
  ["StockID_C1", "證券代號"], ["StockName", "證券名稱"], ["RefMarket_B1", "交易類別"], ["DealPrice", "參考市價"],
  ["Lots_C5", "股數"], ["Assets", "市值"], ["UnrealizedGain", "損益"], ["Financing", "融資金額"],
  ["ShortMargin", "融券保證金"], ["ShortCollateral", "融券擔保品"], UNRECORDED_ACCOUNT_COLUMN,
];

function foreignRow(code: string, figures: Readonly<{ value: string; cost: string; gain: string }>): Record<string, string> {
  return {
    TargetStockID_C1: code, MarketPriceDate_C7: "2026/08/31", ReferenceMarketPrice_C8: "125.05",
    PresentValue_C45: figures.value, PresentValueTWD_C6: "40,016", UnrealizedGainTWD_C10: "8,008",
    BrkAccount_C50: ACCOUNT, TargetStockName_C2: `SYNTHETIC ${code}`, Currency_C3: "USD",
    TransactionCost_C17: "100.025", TransactionCost_C9: figures.cost, Amount_C4: "10",
    UnrealizedGain_C11: figures.gain, ReferenceRateOfReturn_C12: "25.02%", ExchangeRate_C5: "32.0",
  };
}

const columnObject = ([field, title]: Column) => `{ field: '${field}', title: '${title}' }`;

function holdingPage(assetType: string, grids: readonly Grid[], columnText = columnObject, endDate = dateRange.endDate): YuantaTradeReportPage {
  const html = `<script>
var currAssetType = '${assetType}';
var startDate = '${dateRange.startDate}';
var endDate = '${endDate}';
${grids.map((grid) => `$('#${grid.gridId}').kendoGrid({
  dataSource: { data: ${JSON.stringify(grid.rows)} },
  columns: [${grid.columns.map(columnText).join(", ")}]
});`).join("\n")}
</script>`;
  return parseReportPage(html, `https://global.yuanta.com.tw/NexusWebTrade/AssetReport/${assetType}`, assetType);
}

const sentOverChildRpc = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const tradePage = parseReportPage(`<script>
var currTradeType = 'StockTrade';
var queryDateType = '6';
var startDate = '${dateRange.startDate}';
var endDate = '${dateRange.endDate}';
$('#gridStock').kendoGrid({ columns: [], dataSource: { data: [] } });
</script>`, "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade", "StockTrade");

async function capture(holdings: readonly YuantaTradeReportPage[], now = "2026-09-01T00:00:00.000Z"): Promise<InvestmentValidatedCapture> {
  const input: YuantaTradeCollectionInput = {
    credentials: {
      yuanta_trade_user_id: "synthetic-login",
      yuanta_trade_password: "synthetic-password",
      yuanta_trade_ca_path: "/synthetic/certificate.p12",
      yuanta_trade_ca_password: "synthetic-certificate-password",
    },
    accountIndex: -1,
    holdingTypes: holdings.map((page) => page.reportType) as YuantaTradeCollectionInput["holdingTypes"],
    tradeTypes: ["StockTrade"],
    dateRange,
  };
  const staged: PGliteWorkflowRunItem[] = [];
  await stageYuantaTrade({ holdings, trades: [tradePage] }, input, yuantaCollectionContext({ now }), yuantaStagingHandle(staged));
  assert.equal(staged.length, 1);
  return sentOverChildRpc((staged[0]!.command.request as { capture: InvestmentValidatedCapture }).capture);
}

const holdingOf = (captured: InvestmentValidatedCapture, code: string) => {
  const holding = captured.holdings.find((candidate) => candidate.securityKey === `yuanta-trade:${code}`);
  assert.ok(holding, `${code} is held`);
  return holding;
};

const consistent = { value: "1,250.50", cost: "1,000.25", gain: "250.25" };

test("an Oversea stock whose value minus cost is its original-currency gain carries 買入成本 in its 交易幣別", async () => {
  const held = async (gain: string) => holdingOf(await capture([holdingPage("Oversea", [{
    gridId: "gridStock", columns: FOREIGN_SECURITY, rows: [foreignRow("SYN1", { ...consistent, gain })],
  }])]), "SYN1");
  const holding = await held(consistent.gain);
  assert.deepEqual(holding.valuation, { coefficient: "125050", scale: 2, currency: "USD" });
  assert.deepEqual(holding.cost, { coefficient: "100025", scale: 2, currency: "USD" });
  const uncosted = await held("0");
  assert.equal(uncosted.cost, undefined);
  assert.equal(uncosted.sourceRecordKey, holding.sourceRecordKey, "cost never feeds the record key, so it can never re-key a holding (ADR 0055, 0175)");
});

test("a row carries cost only when the identity holds within 1.5 units of the coarsest decimal place shown", async () => {
  const captured = await capture([holdingPage("Oversea", [{ gridId: "gridStock", columns: FOREIGN_SECURITY, rows: [
    foreignRow("ONE-UNIT", { value: "1,250.50", cost: "1,000.25", gain: "250.24" }),
    foreignRow("MIXED-SCALES", { value: "1,250.5", cost: "1,000", gain: "250.49" }),
    foreignRow("ONE-AND-A-HALF-UNITS", { value: "1,251.50", cost: "1,000", gain: "250.00" }),
    foreignRow("ONE-POINT-SIX-UNITS", { value: "1,251.60", cost: "1,000", gain: "250.00" }),
    foreignRow("LOSS", { value: "900.00", cost: "1,000.25", gain: "-100.25" }),
    foreignRow("TWO-UNITS", { value: "1,250.50", cost: "1,000.25", gain: "250.23" }),
    foreignRow("FEES-NETTED", { value: "1,250.50", cost: "1,000.25", gain: "240.25" }),
    foreignRow("GAIN-IN-TWD", { value: "1,250.50", cost: "1,000.25", gain: "8,008" }),
    foreignRow("NO-COST", { value: "1,250.50", cost: "--", gain: "250.25" }),
    foreignRow("NO-VALUE", { value: "", cost: "1,000.25", gain: "250.25" }),
    { ...foreignRow("NO-CURRENCY", consistent), Currency_C3: "" },
  ] }])]);
  assert.deepEqual(holdingOf(captured, "ONE-UNIT").cost, { coefficient: "100025", scale: 2, currency: "USD" });
  assert.deepEqual(holdingOf(captured, "MIXED-SCALES").cost, { coefficient: "1000", scale: 0, currency: "USD" });
  assert.deepEqual(holdingOf(captured, "ONE-AND-A-HALF-UNITS").cost, { coefficient: "1000", scale: 0, currency: "USD" },
    "a cost shown in whole units may be 1.5 off the value and gain shown in cents");
  assert.deepEqual(holdingOf(captured, "LOSS").cost, { coefficient: "100025", scale: 2, currency: "USD" });
  for (const code of ["TWO-UNITS", "ONE-POINT-SIX-UNITS", "FEES-NETTED", "GAIN-IN-TWD", "NO-COST"]) {
    const holding = holdingOf(captured, code);
    assert.equal(holding.cost, undefined, `${code} carries no cost`);
    assert.equal(holding.valuation?.currency, "USD", `${code} keeps its value`);
  }
  const twdValued = holdingOf(captured, "NO-VALUE");
  assert.deepEqual(twdValued.valuation, { coefficient: "40016", scale: 0, currency: "TWD" });
  assert.equal(twdValued.cost, undefined, "a holding valued in TWD carries no original-currency cost");
  assert.equal(holdingOf(captured, "NO-CURRENCY").cost, undefined, "a row without 交易幣別 carries no cost");
});

test("every Oversea and InternationalSecurities stock, bond and structured product grid carries its cost", async () => {
  for (const reportType of ["Oversea", "InternationalSecurities"]) {
    const captured = await capture([holdingPage(reportType, ["gridStock", "gridBond", "gridStructuredProducts"].map((gridId) => ({
      gridId, columns: FOREIGN_SECURITY, rows: [foreignRow(`${reportType}-${gridId}`, consistent)],
    })))]);
    for (const gridId of ["gridStock", "gridBond", "gridStructuredProducts"])
      assert.deepEqual(holdingOf(captured, `${reportType}-${gridId}`).cost, { coefficient: "100025", scale: 2, currency: "USD" }, `${reportType} / ${gridId}`);
  }
});

test("an Oversea bond's 買入成本 written title first in double quotes is read and carried", async () => {
  const titleFirst = ([field, title]: Column) => field === "TransactionCost_C9"
    ? `{ title: "${title}", format: "{0:n2}", field: "${field}" }`
    : columnObject([field, title]);
  const page = holdingPage("Oversea", [{ gridId: "gridBond", columns: FOREIGN_SECURITY, rows: [foreignRow("SYN-BOND", consistent)] }], titleFirst);
  assert.ok(page.grids[0]?.columns.some((column) => column.field === "TransactionCost_C9"), "the parser reads 買入成本");
  assert.deepEqual(holdingOf(await capture([page]), "SYN-BOND").cost, { coefficient: "100025", scale: 2, currency: "USD" });
});

const fund = (code: string, gain: string): Record<string, string> => ({
  StockID_C1: code, PresentValueOriginal_C7: "10,512.3456", NetValue_C8: "10.5123", UnrealizedGainTWD_C9: "16,394",
  PresentValueTWD_C6: "336,395", Currency_C3: "USD", NetValueDate_C5: "2026/08/29", Lots_C4: "1,000.0000",
  CostOfInvestmentOriginal_C11: "10,000.00", UnrealizedGainOriginal_C12: gain, Dividend_C13: "0",
  DividendRateOfReturn_C14: "5.12%", RateOfReturnOriginal_C15: "5.12%", EstimateFee_C16: "0", ExchangeRate_C17: "32.0",
  BrkAccount_C50: ACCOUNT, ProductID: code,
});

test("a Wealth fund carries 投資成本 in its 計價幣別", async () => {
  const captured = await capture([holdingPage("Wealth", [
    { gridId: "gridFund", columns: WEALTH_FUND, rows: [fund("SYN-FUND", "512.3456")] },
    { gridId: "gridStructured", columns: WEALTH_FUND, rows: [fund("SYN-NOTE", "500.00")] },
  ])]);
  const funded = holdingOf(captured, "SYN-FUND");
  assert.deepEqual(funded.valuation, { coefficient: "105123456", scale: 4, currency: "USD" });
  assert.deepEqual(funded.cost, { coefficient: "1000000", scale: 2, currency: "USD" });
  assert.equal(holdingOf(captured, "SYN-NOTE").cost, undefined, "a structured note whose gain misses the identity carries no cost");
});

test("a row whose kept currency or value is not the cost grid's carries no cost, though its own figures agree", async () => {
  const columns: readonly Column[] = [...WEALTH_FUND, ["TradeCurrency", "交易幣別"], ["PresentValue_C45", "原幣現值"]];
  const row = (code: string, cells: Record<string, string>) => ({ ...fund(code, "512.3456"), TradeCurrency: "", PresentValue_C45: "", ...cells });
  const captured = await capture([holdingPage("Wealth", [{ gridId: "gridFund", columns, rows: [
    row("AGREES", {}),
    row("TWD-KEPT", { TradeCurrency: "TWD" }),
    row("OTHER-VALUE-KEPT", { PresentValue_C45: "10,512.3456", PresentValueOriginal_C7: "10,600.0000" }),
  ] }])]);
  assert.deepEqual(holdingOf(captured, "AGREES").cost, { coefficient: "1000000", scale: 2, currency: "USD" });
  assert.equal(holdingOf(captured, "TWD-KEPT").cost, undefined, "the holding keeps 交易幣別 TWD, not the 計價幣別 the cost is in");
  assert.equal(holdingOf(captured, "OTHER-VALUE-KEPT").cost, undefined, "the holding keeps 原幣現值, not the 參考現值 (原幣) the cost was checked against");
});

test("a grid outside the cost grids carries no cost, even with every cost title and agreeing figures", async () => {
  const captured = await capture([holdingPage("Bond", [{ gridId: "gridBond", columns: FOREIGN_SECURITY, rows: [foreignRow("SYN-DOMESTIC-BOND", consistent)] }])]);
  const holding = holdingOf(captured, "SYN-DOMESTIC-BOND");
  assert.deepEqual(holding.valuation, { coefficient: "125050", scale: 2, currency: "USD" });
  assert.equal(holding.cost, undefined);
});

test("a domestic stock carries no cost, even when 市值 minus 損益 would give one", async () => {
  const captured = await capture([holdingPage("Stock", [{ gridId: "gridStock", columns: DOMESTIC_STOCK, rows: [{
    StockID_C1: "2330", StockName: "SYNTHETIC STOCK", RefMarket_B1: "現股", DealPrice: "100", Lots_C5: "1,000",
    Assets: "100,000", UnrealizedGain: "10,000", Financing: "0", ShortMargin: "0", ShortCollateral: "0", BrkAccount_C50: ACCOUNT,
  }] }])]);
  const holding = holdingOf(captured, "2330");
  assert.deepEqual(holding.valuation, { coefficient: "100000", scale: 0, currency: "TWD" });
  assert.equal(holding.cost, undefined);
});

const overseaPage = (figures = consistent, endDate = dateRange.endDate) =>
  holdingPage("Oversea", [{ gridId: "gridStock", columns: FOREIGN_SECURITY, rows: [foreignRow("SYN1", figures)] }], columnObject, endDate);

test("the overview reads a Yuanta Trade holding's cost from the observation that carries its value, and the page shows its return", async () => {
  const database = await createTestPGlite("ledger");
  try {
    const store = new PGliteStore(database);
    await commitPGliteCanonicalInvestmentCapture(store, { capture: await capture([overseaPage()]) });
    const projection = (await createPGliteCanonicalOverviewQuery(store).current()).projection;
    const [position] = projection.positions;
    assert.deepEqual(position?.cost?.exact, { coefficient: "100025", scale: 2 });
    assert.equal(position?.cost?.currency, "USD");
    const [row] = Object.values(mapCanonicalProduct(projection, "assets").positionsByAccount).flat();
    assert.ok(row);
    assert.equal(positionReturnTenths(row), 250, "(1,250.50 − 1,000.25) / 1,000.25 is 25.0%");
    assert.equal(formatPositionReturn(row, "en"), "+25.0%");
  } finally {
    await database.close();
  }
});

test("a later observation without a cost reads no cost, never the earlier observation's", async () => {
  const database = await createTestPGlite("ledger");
  try {
    const store = new PGliteStore(database);
    await commitPGliteCanonicalInvestmentCapture(store, { capture: await capture([overseaPage(consistent, "2026/08/30")], "2026-08-30T12:00:00.000Z") });
    const later = { value: "1,300.00", cost: "1,000.25", gain: "250.25" };
    await commitPGliteCanonicalInvestmentCapture(store, { capture: await capture([overseaPage(later, "2026/08/31")], "2026-08-31T12:00:00.000Z") });
    const [position] = (await createPGliteCanonicalOverviewQuery(store).current()).projection.positions;
    assert.deepEqual(position?.amount?.exact, { coefficient: "130000", scale: 2 }, "the value is the later observation's");
    assert.equal(position?.cost, null, "the later observation reports no confirmed cost");
  } finally {
    await database.close();
  }
});

test("a Yuanta Trade holding admitted before its cost was read accepts a same-day recapture that carries the cost", async () => {
  const database = await createTestPGlite("ledger");
  try {
    const store = new PGliteStore(database);
    const legacy = await capture([overseaPage()], "2026-09-01T00:00:00.000Z");
    await commitPGliteCanonicalInvestmentCapture(store, {
      capture: { ...legacy, holdings: legacy.holdings.map(({ cost: _cost, ...holding }) => holding) },
    });
    const recapture = await capture([overseaPage()], "2026-09-01T01:00:00.000Z");
    assert.equal(recapture.holdings[0]?.sourceRecordKey, legacy.holdings[0]?.sourceRecordKey, "the recapture repeats the admitted record");
    await commitPGliteCanonicalInvestmentCapture(store, { capture: recapture });
    const [position] = (await createPGliteCanonicalOverviewQuery(store).current()).projection.positions;
    assert.deepEqual(position?.cost?.exact, { coefficient: "100025", scale: 2 });
  } finally {
    await database.close();
  }
});
