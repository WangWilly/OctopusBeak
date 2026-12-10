import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Page, Response } from "playwright";
import type { WorkflowContextWith, WorkflowFinancialCommitPort } from "./workflow-executor.ts";
import { YUANTA_TRADE_SOURCE } from "./server/sources/yuanta-trade.ts";
import { runVerifiedEntry } from "./server/verified-entry.ts";
import { withBoundProducts } from "./product-collection.fixtures.ts";
import { signalRunEvent, type WorkflowRunEvent } from "./run-event.ts";
import { ProviderResponseCheckError } from "./provider-response-check.ts";
import { frameScope } from "../../workflows/frame-scope.ts";
import { fakeProviderReply } from "../../workflows/provider-response-reader.fixtures.ts";
import { SourceTextIntegrityError, strictSourceText } from "./source-text.ts";
import { resolveVerificationStage } from "./verification-stage.ts";
import {
  assertProductFailure,
  assertStoppedRun,
  STOPPED_COMMITS,
  stoppedCommitPort,
} from "./single-product-run.fixtures.ts";
import {
  decodeYuantaTradeReportResponse,
  parseReportPage,
  readYuantaTradeSource,
  yuantaTradeWorkflow,
  stageYuantaTrade,
  type YuantaTradeProductRunner,
  yuantaTradeCaptchaCheckboxAssistanceStage,
  yuantaTradeImageAssistanceStage,
  yuantaTradeAudioAssistanceStage,
  type YuantaTradeReportPage,
} from "../../workflows/yuanta-trade-statements.ts";
import { yuantaStagingHandle } from "../../workflows/yuanta-collection.fixtures.ts";

const credentials = {
  yuanta_trade_user_id: "synthetic-user",
  yuanta_trade_password: "synthetic-password",
  yuanta_trade_ca_path: "/synthetic/certificate.p12",
  yuanta_trade_ca_password: "synthetic-certificate-password",
};

// The harness clock reads 2026-09-25T12:00Z, 20:00 in Taipei; the run
// queries that day and the 90 days before it, and the reports echo it.
const dateRange = { startDate: "2026/06/27", endDate: "2026/09/25" };

function report(
  reportType: string,
  options: Partial<YuantaTradeReportPage> = {},
): YuantaTradeReportPage {
  const trade = reportType.endsWith("Trade");
  const assetType = trade ? reportType.slice(0, -"Trade".length) : reportType;
  return {
    reportType,
    url: `https://global.yuanta.com.tw/NexusWebTrade/AssetReport/${reportType}`,
    title: "Synthetic statement",
    currentAssetType: assetType,
    currentTradeType: trade ? reportType : null,
    currentFinanceType: null,
    queryDateType: trade ? "6" : null,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
    subCategory: null,
    accountOptions: [],
    summaryRows: [],
    grids: [{
      gridId: `grid${assetType}`,
      category: assetType,
      columns: [],
      sourceRowsComplete: true,
      declaredColumns: [],
      fieldDeclarations: 0,
      rows: trade ? [] : [{
        "交易帳號": "984C-0123457",
        "股票代號": "2330",
        "股票名稱": "Synthetic holding",
        "幣別": "TWD",
        "股數": "10",
        "市值": "1000",
      }],
    }],
    ...options,
  };
}

function createHarness(options: {
  pages?: YuantaTradeReportPage[];
  signal?: AbortSignal;
  financialCommit?: WorkflowFinancialCommitPort;
  now?: string;
} = {}) {
  const events: WorkflowRunEvent[] = [];
  const committed: unknown[][] = [];
  const page = {
    url: () => "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock",
    context: () => ({ grantPermissions: async () => undefined }),
    on: () => undefined,
    locator: (selector: string) => ({
      first() { return this; },
      isVisible: async () => selector === "#btnLogout",
    }),
  } as unknown as Page;
  const context: WorkflowContextWith<"financialCommit"> = {
    runId: "run-yuanta-trade-check",
    signal: options.signal ?? new AbortController().signal,
    now: () => options.now ?? "2026-09-25T12:00:00.000Z",
    browser: { async withPage(run) { return run(page); } },
    text: strictSourceText,
    verification: { complete: async () => undefined },
    financialCommit: options.financialCommit ?? {
      async execute(items) {
        const materialized: unknown[] = [];
        for await (const item of items) materialized.push(item);
        committed.push(materialized);
        return {
          status: "completed",
          items: materialized.map((item) => ({ ...(item as object), status: "committed" })),
          diagnostics: [],
          committedCount: materialized.length,
          failedCount: 0,
        } as never;
      },
    },
    async event(stage, outcome, code, counts) {
      events.push({
        runId: "run-yuanta-trade-check",
        stage,
        outcome,
        code,
        occurredAt: "2026-09-25T12:00:00.000Z",
        ...counts,
      });
    },
    async signalEvent(signal) {
      events.push(signalRunEvent(signal, { runId: "run-yuanta-trade-check", occurredAt: "2026-09-25T12:00:00.000Z" }));
    },
  };
  return { context: withBoundProducts(context, YUANTA_TRADE_SOURCE, selectedInput), events, committed, page };
}

/** The real read and build halves over a fake report source. */
function readingReports(
  captureReport: (reportType: string) => Promise<YuantaTradeReportPage>,
): YuantaTradeProductRunner {
  return async (_page, input, context, product) => {
    const snapshot = await readYuantaTradeSource({ captureReport }, input, context, product);
    return stageYuantaTrade(snapshot, input, context, product);
  };
}

/** Runs Yuanta Trade as the registry does, behind the shared input checks. */
function runYuantaTrade(
  context: WorkflowContextWith<"financialCommit" | "products">,
  input: unknown,
  collectSecurities: YuantaTradeProductRunner,
) {
  return runVerifiedEntry(YUANTA_TRADE_SOURCE, yuantaTradeWorkflow(collectSecurities), context, input);
}

const selectedInput = {
  credentials,
  statementTypes: ["securities"],
  includeHoldings: true,
  includeTrades: true,
  holdingTypes: ["Stock"],
  tradeTypes: ["StockTrade"],
};

test("Yuanta Trade typed provider admits complete in-memory sources before injected commit", async () => {
  const harness = createHarness({ pages: [report("Stock"), report("StockTrade")] });
  const collected: string[] = [];
  const temp = await mkdtemp(join(tmpdir(), "yuanta-trade-"));
  const originalCwd = process.cwd();
  try {
    process.chdir(temp);
    const output = await runYuantaTrade(
      harness.context,
      selectedInput,
      readingReports(async (reportType) => {
        collected.push(reportType);
        return harness.context.signal.aborted
          ? Promise.reject(new Error("unexpected abort"))
          : reportType === "Stock" ? report("Stock") : report("StockTrade");
      }),
    );
    assert.deepEqual(collected, ["Stock", "StockTrade"]);
    assert.equal(harness.committed.length, 1);
    assert.equal(harness.committed[0]?.length, 1);
    assert.equal((harness.committed[0]?.[0] as { provider?: string }).provider, "yuanta-trade");
    assert.deepEqual(output, {
      status: "financial-admitted",
      counts: {
        sourceCaptureCount: 2, rowCount: 1, itemCount: 1, committedCount: 1,
        holdingPageCount: 1, holdingGridCount: 1, holdingRowCount: 1,
        tradePageCount: 1, tradeGridCount: 1, tradeRowCount: 0,
        canonicalCaptureCount: 1,
      },
      products: [{ typeId: "securities", status: "success", itemCount: 1, committedCount: 1 }],
    });
    assert.deepEqual(await readdir(temp), []);
    assert.ok(harness.events.some((event) => event.stage === "validation" && event.code === "securities-source-validation-completed"));
  } finally {
    process.chdir(originalCwd);
    await rm(temp, { recursive: true, force: true });
  }
});

const STOCK_COLUMNS = ["交易帳號", "股票代號", "股票名稱", "幣別", "股數", "市值", "成本價格", "買入成本", "未實現損益", "參考報酬率"];
const STOCK_FIELDS = STOCK_COLUMNS.map((_title, index) => `F${String.fromCharCode(65 + index)}`);
const SYNTHETIC_CELLS = ["984C-0123457", "S9X1", "SYN-HOLDING-NAME", "TWD", "37", "73519.25", "88.5", "61022.5", "12496.75", "20.48%"];
// The parser reads only `field: '…', title: '…'`; these are the other ways a Kendo column can be written.
const OVERSEA_COLUMN_BLOCK = `[
    { field: 'Code', title: '商品代號' },
    { field: 'CostAmt', format: '{0:n2}', title: '投資成本' },
    { title: '參考現值 (原幣)', field: 'MarketValue' },
    { field: "CostTwd", title: "期初投入 (約當台幣)" },
    { title: '未實現損益', headerAttributes: { title: 'tooltip' }, columns: [
      { field: 'PnlOrig', title: '原幣' },
      { field: 'PnlTwd', title: '帳號 98765432' }
    ] }
  ]`;

function holdingReportHtml(assetType: string, columnBlock: string, rows: readonly Record<string, string>[]): string {
  return `<script>
var currAssetType = '${assetType}';
var startDate = '${dateRange.startDate}';
var endDate = '${dateRange.endDate}';
$('#grid${assetType}').kendoGrid({
  dataSource: { data: ${JSON.stringify(rows)}, serverPaging: false },
  columns: ${columnBlock}
});
</script>`;
}

const stockPage = () => parseReportPage(
  holdingReportHtml(
    "Stock",
    `[${STOCK_COLUMNS.map((title, index) => `{ field: '${STOCK_FIELDS[index]}', title: '${title}' }`).join(", ")}]`,
    [Object.fromEntries(STOCK_FIELDS.map((field, index) => [field, SYNTHETIC_CELLS[index]!]))],
  ),
  "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock",
  "Stock",
);

const recordedStructures = (events: readonly WorkflowRunEvent[]) =>
  events.filter((event) => event.code === "source-structure-recorded");

test("Yuanta Trade records every holding grid's columns, those the parser misses too, and none of its cells", async () => {
  const harness = createHarness();
  const pages: Record<string, () => YuantaTradeReportPage> = {
    Stock: stockPage,
    Oversea: () => parseReportPage(
      holdingReportHtml("Oversea", OVERSEA_COLUMN_BLOCK, [{ Code: "S9X1", CostAmt: "61022.5", MarketValue: "73519.25" }]),
      "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Oversea",
      "Oversea",
    ),
    StockTrade: () => report("StockTrade"),
  };
  const output = await runYuantaTrade(
    harness.context,
    { ...selectedInput, holdingTypes: ["Stock", "Oversea"] },
    readingReports(async (reportType) => pages[reportType]!()),
  );
  assert.equal(output.status, "financial-admitted");

  const recorded = recordedStructures(harness.events);
  assert.deepEqual(recorded.map((event) => event.sourceStructure?.grids.map((grid) => grid.reportType)), [["Stock", "Oversea"], ["StockTrade"]],
    "one record of the holding grids, then one of the trade grids");
  assert.equal(recorded[0]?.outcome, "advanced");
  const stockColumns = STOCK_COLUMNS.map((title, index) => ({ field: STOCK_FIELDS[index]!, title }));
  assert.deepEqual(recorded[0]?.sourceStructure, {
    source: "yuanta-trade",
    grids: [
      {
        reportType: "Stock",
        gridId: "gridStock",
        columns: stockColumns,
        declaredColumns: stockColumns.map((column) => ({ ...column, group: null })),
        fieldDeclarations: 10,
        costRows: null,
      },
      {
        reportType: "Oversea",
        gridId: "gridOversea",
        columns: [
          { field: "Code", title: "商品代號" },
          { field: "PnlOrig", title: "原幣" },
          { field: "PnlTwd", title: "帳號 [已遮蔽]" },
        ],
        declaredColumns: [
          { field: "Code", title: "商品代號", group: null },
          { field: "CostAmt", title: "投資成本", group: null },
          { field: "MarketValue", title: "參考現值 (原幣)", group: null },
          { field: "CostTwd", title: "期初投入 (約當台幣)", group: null },
          { field: null, title: "未實現損益", group: null },
          { field: "PnlOrig", title: "原幣", group: "未實現損益" },
          { field: "PnlTwd", title: "帳號 [已遮蔽]", group: "未實現損益" },
        ],
        fieldDeclarations: 6,
        costRows: null,
      },
    ],
  });
  const serialized = JSON.stringify(recorded[0]?.sourceStructure);
  for (const cell of SYNTHETIC_CELLS) assert.ok(!serialized.includes(cell), `cell ${cell} is not recorded`);
  assert.doesNotMatch(serialized, /\d(?:[\s.,\/-]*\d){3,}/u);
});

const COST_GRID_TITLES = [
  ["TargetStockID_C1", "商品代號"], ["BrkAccount_C50", "交易帳號"], ["Currency_C3", "交易幣別"], ["ProductCurrency", "商品幣別"],
  ["PresentValue_C45", "原幣現值"], ["NetAssetValue", "資產淨值"], ["TransactionCost_C9", "買入成本"],
  ["UnrealizedGain_C11", "未實現損益 (原幣)"], ["Amount_C4", "面額/股數"],
] as const;
const costRow = (code: string, cells: Partial<Record<(typeof COST_GRID_TITLES)[number][0], string>>) => ({
  TargetStockID_C1: code, BrkAccount_C50: "984C-0123457", Currency_C3: "USD", ProductCurrency: "", PresentValue_C45: "7,351.92",
  NetAssetValue: "", TransactionCost_C9: "6,102.25", UnrealizedGain_C11: "1,249.67", Amount_C4: "37", ...cells,
});
const COST_ROWS = [
  costRow("CARRIED", {}),
  costRow("NO-CURRENCY", { Currency_C3: "" }),
  costRow("CURRENCY-MISMATCH", { Currency_C3: "", ProductCurrency: "USD" }),
  costRow("VALUE-MISMATCH", { PresentValue_C45: "", NetAssetValue: "7,351.92" }),
  costRow("NOT-DECIMAL", { TransactionCost_C9: "--" }),
  costRow("NEGATIVE", { TransactionCost_C9: "-6,102.25" }),
  costRow("IDENTITY", { UnrealizedGain_C11: "1,149.67" }),
  costRow("ALSO-CARRIED", { PresentValue_C45: "7,351.93" }),
  { BrkAccount_C50: "984C-0123457" },
];

test("Yuanta Trade records how many of a cost grid's rows carried a cost and why the rest did not, without a value", async () => {
  const harness = createHarness();
  const columnBlock = `[${COST_GRID_TITLES.map(([field, title]) => `{ field: '${field}', title: '${title}' }`).join(", ")}]`;
  const html = holdingReportHtml("Oversea", columnBlock, COST_ROWS).replace("#gridOversea", "#gridStock");
  const pages: Record<string, () => YuantaTradeReportPage> = {
    Stock: stockPage,
    Oversea: () => parseReportPage(html, "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Oversea", "Oversea"),
    StockTrade: () => report("StockTrade"),
  };
  await runYuantaTrade(harness.context, { ...selectedInput, holdingTypes: ["Stock", "Oversea"] },
    readingReports(async (reportType) => pages[reportType]!()));

  const grids = recordedStructures(harness.events)[0]?.sourceStructure?.grids;
  assert.deepEqual(grids?.map((grid) => [grid.reportType, grid.gridId, grid.costRows]), [
    ["Stock", "gridStock", null],
    ["Oversea", "gridStock", {
      considered: 8,
      carried: 2,
      refused: { "no-currency": 1, "currency-mismatch": 1, "value-mismatch": 1, "not-decimal": 1, negative: 1, identity: 1 },
    }],
  ]);
  const serialized = JSON.stringify(grids);
  for (const cell of COST_ROWS.flatMap((row) => Object.values(row))) {
    if (cell.length > 2) assert.ok(!serialized.includes(cell), `cell ${cell} is not recorded`);
  }
});

const TRADE_GRID_TITLES = [
  ["TradeDate", "交易日期"], ["Account", "交易帳號"], ["Code", "股票代號"], ["Currency", "幣別"],
  ["Action", "交易類別"], ["Shares", "股數"], ["Net", "應收付"], ["Gross", "交易價金"],
] as const;
const tradeRow = (action: string, shares: string, net: string, cells: Record<string, string> = {}) => ({
  TradeDate: "2026/07/01", Account: "984C-0123457", Code: "SYN-TRADE", Currency: "TWD", Action: action,
  Shares: shares, Net: net, Gross: "", ...cells,
});
const SUPPORTED_TRADE_ROWS = [
  tradeRow("買進", "1,000", "-100,142", { Gross: "100,000" }),
  tradeRow("買進", "500", "-50,071", { TradeDate: "2026/07/02" }),
  tradeRow("買進", "10", "", { Gross: "-1,500" }),
  tradeRow("賣出", "-1,000", "99,700"),
  tradeRow("配息", "0", "", { Gross: "1,500.50" }),
  tradeRow("公司活動-移出", "-200", "-0.00"),
  Object.fromEntries(TRADE_GRID_TITLES.map(([field]) => [field, ""])),
];

function tradeReportHtml(rows: readonly Record<string, string>[]): string {
  return `<script>
var currAssetType = 'Stock';
var currTradeType = 'StockTrade';
var queryDateType = '6';
var startDate = '${dateRange.startDate}';
var endDate = '${dateRange.endDate}';
$('#gridStock').kendoGrid({
  dataSource: { data: ${JSON.stringify(rows)}, serverPaging: false },
  columns: [${TRADE_GRID_TITLES.map(([field, title]) => `{ field: '${field}', title: '${title}' }`).join(", ")}]
});
</script>`;
}

const tradeReport = (rows: readonly Record<string, string>[]) => parseReportPage(
  tradeReportHtml(rows), "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade", "StockTrade",
);

const tradeStructureOf = (events: readonly WorkflowRunEvent[]) => recordedStructures(events)
  .flatMap((event) => event.sourceStructure?.grids ?? []).filter((grid) => grid.signRows !== undefined);

test("Yuanta Trade records how many trade rows carry a negative quantity or cash amount, by direction, without a value", async () => {
  const harness = createHarness();
  const output = await runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) =>
    reportType === "Stock" ? stockPage() : tradeReport(SUPPORTED_TRADE_ROWS)));
  assert.equal(output.status, "financial-admitted", "recording the trade grids changes no run outcome");

  const columns = TRADE_GRID_TITLES.map(([field, title]) => ({ field, title }));
  assert.deepEqual(tradeStructureOf(harness.events), [{
    reportType: "StockTrade",
    gridId: "gridStock",
    columns,
    declaredColumns: columns.map((column) => ({ ...column, group: null })),
    fieldDeclarations: TRADE_GRID_TITLES.length,
    signRows: {
      considered: 6,
      byDirection: {
        outflow: { rows: 4, negativeQuantity: 1, negativeCash: 3 },
        inflow: { rows: 2, negativeQuantity: 1, negativeCash: 0 },
        unsupported: { rows: 0, negativeQuantity: 0, negativeCash: 0 },
      },
    },
  }], "the cash cell is the settlement amount, or the gross amount without one; a minus zero is not negative; a row without a trade date is not considered");
  const serialized = JSON.stringify(recordedStructures(harness.events).map((event) => event.sourceStructure));
  for (const cell of SUPPORTED_TRADE_ROWS.flatMap((row) => Object.values(row))) {
    if (cell.length > 2) assert.ok(!serialized.includes(cell), `cell ${cell} is not recorded`);
  }
  assert.doesNotMatch(serialized, /\d(?:[\s.,\/-]*\d){3,}/u);
});

test("Yuanta Trade counts a trade row whose action it does not admit, then fails the run as before", async () => {
  const harness = createHarness();
  const unsupported = [tradeRow("未知事件", "-10", "20", { TradeDate: "2026/07/03" }), tradeRow("", "--", "-10")];
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) =>
      reportType === "Stock" ? stockPage() : tradeReport([...SUPPORTED_TRADE_ROWS, ...unsupported]))),
    assertProductFailure("source-validation-failed", /explicit supported provider event/u),
  );
  assert.deepEqual(tradeStructureOf(harness.events).map((grid) => grid.signRows?.byDirection.unsupported),
    [{ rows: 2, negativeQuantity: 1, negativeCash: 1 }], "a quantity of -- is not a decimal, so it is not negative");
  assert.equal(harness.committed.length, 0);
});

test("Yuanta Trade names a sell's negative cash a validation failure and commits nothing", async () => {
  const harness = createHarness();
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) =>
      reportType === "Stock" ? stockPage() : tradeReport([tradeRow("賣出", "1,000", "-99,700")]))),
    assertProductFailure("source-validation-failed", /Yuanta Trade trade cash is negative for a sell\./u),
  );
  assert.equal(harness.committed.length, 0);
});

test("Yuanta Trade records the holding columns before its first trade report and keeps them when it fails", async () => {
  const harness = createHarness();
  const requests: string[] = [];
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) => {
      requests.push(`${reportType} after ${recordedStructures(harness.events).length} records`);
      if (reportType === "StockTrade") {
        throw Object.assign(new Error("page.waitForNavigation: Timeout 60000ms exceeded."), { name: "TimeoutError" });
      }
      return stockPage();
    })),
    assertProductFailure("source-collection-failed", /Timeout/u),
  );
  assert.deepEqual(requests, ["Stock after 0 records", "StockTrade after 1 records"]);
  assert.deepEqual(recordedStructures(harness.events).map((event) => event.sourceStructure?.grids.map((grid) => grid.reportType)), [["Stock"]]);
});

test("Yuanta Trade queries the run's Taipei date and the 90 days before it", async () => {
  // 16:30Z on Sep 24 is 00:30 on Sep 25 in Taipei; the machine's local date used to decide.
  const harness = createHarness({ now: "2026-09-24T16:30:00.000Z" });
  const queried: unknown[] = [];
  await assert.rejects(runYuantaTrade(harness.context, selectedInput, async (_page, input) => {
    queried.push(input.dateRange);
    throw new Error("stop after reading the query range");
  }));
  assert.deepEqual(queried, [{ startDate: "2026/06/27", endDate: "2026/09/25" }]);
});

test("Yuanta Trade typed provider rejects incomplete selected pages before first commit", async () => {
  const harness = createHarness();
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) =>
      reportType === "Stock" ? report("Stock") : report("OtherTrade"),
    )),
    assertProductFailure("source-validation-failed", /source is incomplete/i),
  );
  assert.equal(harness.committed.length, 0);
  assert.ok(harness.events.some((event) => event.stage === "validation" && event.code === "source-validation-rejected"));
});

test("Yuanta Trade names a negative holding quantity a validation failure and commits nothing", async () => {
  const harness = createHarness();
  const holding = report("Stock");
  const negative = { ...holding, grids: [{ ...holding.grids[0]!, rows: [{ ...holding.grids[0]!.rows[0]!, "股數": "-10" }] }] };
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async (reportType) =>
      reportType === "Stock" ? negative : report("StockTrade"))),
    assertProductFailure("source-validation-failed", /Yuanta Trade holding quantity is negative\./u),
  );
  assert.equal(harness.committed.length, 0);
});

for (const { stop, errorCode } of STOPPED_COMMITS) {
  test(`Yuanta Trade names a ${stop} commit ${errorCode}`, async () => {
    const harness = createHarness({ financialCommit: stoppedCommitPort(stop) });
    await assert.rejects(
      runYuantaTrade(
        harness.context,
        selectedInput,
        readingReports(async (reportType) => reportType === "Stock" ? report("Stock") : report("StockTrade")),
      ),
      assertStoppedRun("securities", 1, errorCode),
    );
  });
}

function response(
  bytes: Uint8Array,
  headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" },
  status = 200,
): Response {
  return fakeProviderReply({
    url: "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock",
    method: "POST",
    status,
    headers,
    body: bytes,
  });
}

const reportScope = (signal: AbortSignal) => frameScope({} as Page, signal);

test("Yuanta Trade names a report page that does not parse a validation failure", async () => {
  const harness = createHarness();
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, async (_page, input, context, product) => {
      const malformed = new TextEncoder().encode("<script>var accountData = [{\"index\":];</script>");
      const snapshot = await readYuantaTradeSource({
        captureReport: () => decodeYuantaTradeReportResponse(
          reportScope(context.signal),
          response(malformed),
          product,
          "Stock",
        ),
      }, input, context, product);
      return stageYuantaTrade(snapshot, input, context, product);
    }),
    assertProductFailure("source-validation-failed", /JSON/u),
  );
  assert.equal(harness.committed.length, 0);
  assert.ok(harness.events.some((event) => event.code === "source-validation-rejected"));
  assert.ok(!harness.events.some((event) => event.code === "source-structure-recorded"));
});

test("Yuanta Trade names a timed-out report read a collection failure", async () => {
  const harness = createHarness();
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, readingReports(async () => {
      throw Object.assign(new Error("page.waitForNavigation: Timeout 60000ms exceeded."), { name: "TimeoutError" });
    })),
    assertProductFailure("source-collection-failed", /Timeout/u),
  );
  assert.equal(harness.committed.length, 0);
  assert.ok(!harness.events.some((event) => event.code === "source-validation-rejected"));
});

test("Yuanta Trade names a refused report reply a validation failure", async () => {
  const harness = createHarness();
  await assert.rejects(
    runYuantaTrade(harness.context, selectedInput, async (_page, input, context, product) => {
      const html = new TextEncoder().encode("<script>var currAssetType = 'Stock';</script>");
      const snapshot = await readYuantaTradeSource({
        captureReport: () => decodeYuantaTradeReportResponse(
          reportScope(context.signal),
          response(html, undefined, 500),
          product,
          "Stock",
        ),
      }, input, context, product);
      return stageYuantaTrade(snapshot, input, context, product);
    }),
    (error: unknown) => {
      assertProductFailure("source-validation-failed", ProviderResponseCheckError)(error);
      assert.equal(((error as Error).cause as ProviderResponseCheckError).check, "response-status");
      return true;
    },
  );
  assert.equal(harness.committed.length, 0);
});

test("Yuanta Trade source decoding rejects malformed response bytes", async () => {
  const reader = yuantaStagingHandle([]);
  await assert.rejects(
    decodeYuantaTradeReportResponse(reportScope(new AbortController().signal), response(Uint8Array.from([0xc3, 0x28])), reader, "Stock"),
    (error: unknown) => error instanceof SourceTextIntegrityError && /invalid-encoding/u.test(error.message),
  );
  await assert.rejects(
    decodeYuantaTradeReportResponse(
      reportScope(new AbortController().signal),
      response(Uint8Array.from([0x3c, 0x70, 0x3e]), { "content-type": "text/html" }),
      reader,
      "Stock",
    ),
    (error: unknown) => error instanceof ProviderResponseCheckError && error.check === "response-charset",
  );
});

test("Yuanta Trade human assistance keeps audio, checkbox and image stages routable", async () => {
  const makeLocator = (selector: string) => ({
    first() { return this; },
    locator(nested: string) { return makeLocator(nested); },
    count: async () => selector === ".y-captcha-image:visible" ? 3 : 1,
    nth() { return this; },
    boundingBox: async () => ({ x: 1, y: 1, width: 20, height: 20 }),
  });
  const page = {
    locator: makeLocator,
  } as unknown as Page;
  const contracts = await Promise.all([
    resolveVerificationStage(yuantaTradeAudioAssistanceStage(page)),
    resolveVerificationStage(yuantaTradeCaptchaCheckboxAssistanceStage(page)),
    resolveVerificationStage(await yuantaTradeImageAssistanceStage(page)),
  ]);
  assert.deepEqual(contracts.map((contract) => [contract.stageId, contract.challengeKind]), [
    ["yuanta-trade-audio-verification", "audio-captcha"],
    ["yuanta-trade-captcha-checkbox", "checkbox"],
    ["yuanta-trade-challenge", "image-selection"],
  ]);
  assert.ok(contracts.every((contract) => contract.targets.every((target) => target.rect !== undefined)));
});
