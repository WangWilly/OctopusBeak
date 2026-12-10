import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { frameScope } from "./frame-scope.ts";
import {
  YUANTA_TRADE_BROKERAGE_ACCOUNT_NUMBER_EVIDENCE_VERSION,
} from "../ledger/canonical/yuanta-investment-adapters.ts";
import {
  dismissPasswordChangeReminderIfPresent,
  assertYuantaTradeCanonicalOccurrenceIdentities,
  explicitAction,
  fillTradeLoginForm,
  isYuantaSecurityComponentMissing,
  assertYuantaTradeServiSignAvailable,
  isCompleteHoldingCapture,
  isCompleteTradeCapture,
  buildYuantaTradeFundingEvidence,
  captureTypedReport,
  buildYuantaTradeCanonicalCaptures,
  deriveYuantaTradeAccountNumberEvidence,
  mapYuantaTradeCanonicalInvestmentRow,
  normalizeYuantaSettlementMarket,
  normalizeRows,
  normalizeTradeRows,
  parseReportPage,
  readYuantaTradeSource,
  yuantaTradeWorkflow,
  stageYuantaTrade,
  type YuantaTradeCollectionInput,
  type YuantaTradeReportPage,
  yuantaTradeCaptchaCheckbox,
  yuantaTradeCaptchaImages,
  yuantaTradeCaptchaModal,
  yuantaTradeCaptchaSubmit,
  yuantaTradeCanonicalHoldingIdentity,
  yuantaTradeAudioAssistanceStage,
  YUANTA_TRADE_CAPTCHA_IMAGE_SELECTOR,
  YUANTA_TRADE_CAPTCHA_MODAL_SELECTOR,
  YUANTA_TRADE_CAPTCHA_SUBMIT_SELECTOR,
} from "./yuanta-trade-statements.ts";
import { fakeProviderReply } from "./provider-response-reader.fixtures.ts";
import { readFile } from "node:fs/promises";
import { resolveVerificationStage } from "../lib/automation/verification-stage.ts";
import type { WorkflowContextWith } from "../lib/automation/workflow-executor.ts";
import { RUN_EVENT_SIGNALS, signalRunEvent, type RunEventSignal, type WorkflowRunEvent } from "../lib/automation/run-event.ts";
import { ProviderResponseCheckError } from "../lib/automation/provider-response-check.ts";
import { strictSourceText } from "../lib/automation/source-text.ts";
import { assertProductFailure } from "../lib/automation/single-product-run.fixtures.ts";
import { withBoundProducts } from "../lib/automation/product-collection.fixtures.ts";
import { YUANTA_TRADE_SOURCE } from "../lib/automation/server/sources/yuanta-trade.ts";
import { runVerifiedEntry } from "../lib/automation/server/verified-entry.ts";
import { ExternalPrerequisiteUnavailableError } from "../lib/automation/external-prerequisite.ts";
import { productCollectionHandle, type ProductCollectionHandle } from "../lib/automation/product-collection.ts";
import {
  PGLITE_CANONICAL_INVESTMENT_COMMIT_COMMAND,
  PGLITE_CANONICAL_INVESTMENT_RELATIONS_RESOLVE_COMMAND,
} from "../ledger/pglite/workflow-client.ts";
import type { PGliteWorkflowRunItem } from "../ledger/pglite/workflow-run.ts";
import type { InvestmentValidatedCapture } from "../ledger/canonical/investment-financial-admission.ts";
import { yuantaCollectionContext, yuantaStagingHandle } from "./yuanta-collection.fixtures.ts";

const workflowSource = await readFile(
  new URL("./yuanta-trade-statements.ts", import.meta.url),
  "utf8",
);
assert.doesNotMatch(
  workflowSource,
  /from\s+["']libretto["']|export\s+default\s+workflow\s*\(|librettoAuthenticate|(?<!\.)\bpause\(|npx libretto/u,
);
assert.doesNotMatch(
  workflowSource,
  /node:fs\/promises|writeFile|outputDir|generatedTableFileSchema|writeResultsFiles|csvFilename|jsonFilename/u,
);
assert.doesNotMatch(
  workflowSource,
  /requirePGliteChildRpcClientFromEnv|executePGliteWorkflowRun|pglite-child-rpc-client|commitYuantaTradeCanonicalIfComplete/u,
);
assert.doesNotMatch(workflowSource, /createCanonicalInvestmentStore/);
assert.doesNotMatch(workflowSource, /commitCanonicalInvestmentCaptureBatch/);
assert.match(workflowSource, /page\.goto\(YUANTA_TRADE_LOGIN_URL/);
assert.match(workflowSource, /assertYuantaTradeServiSignAvailable/);
assert.doesNotMatch(workflowSource, /resolveCanonicalInvestmentFundingRelations/);

// The build half from read snapshots (ADR 0065).
const stageInput: YuantaTradeCollectionInput = {
  credentials: {
    yuanta_trade_user_id: "synthetic-login",
    yuanta_trade_password: "synthetic-password",
    yuanta_trade_ca_path: "/synthetic/certificate.p12",
    yuanta_trade_ca_password: "synthetic-certificate-password",
  },
  accountIndex: -1,
  holdingTypes: ["Stock"],
  tradeTypes: ["StockTrade"],
  dateRange: { startDate: "2026/08/01", endDate: "2026/08/31" },
};

function snapshotPage(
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
    startDate: stageInput.dateRange.startDate,
    endDate: stageInput.dateRange.endDate,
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

async function stageSnapshot(holding: YuantaTradeReportPage, trade: YuantaTradeReportPage) {
  const staged: PGliteWorkflowRunItem[] = [];
  const result = await stageYuantaTrade(
    { holdings: [holding], trades: [trade] },
    stageInput,
    yuantaCollectionContext({ now: "2026-09-25T03:04:05.000Z" }),
    yuantaStagingHandle(staged),
  );
  return { result, staged };
}

test("stages one canonical investment commit per account from a complete read", async () => {
  const { result, staged } = await stageSnapshot(
    snapshotPage("Stock", { endDate: "2026/08/20" }),
    snapshotPage("StockTrade"),
  );
  assert.deepEqual(result, {
    summary: { sourceCaptureCount: 2, rowCount: 1 },
    counts: {
      holdingPageCount: 1, holdingGridCount: 1, holdingRowCount: 1,
      tradePageCount: 1, tradeGridCount: 1, tradeRowCount: 0,
      canonicalCaptureCount: 1,
    },
  });
  assert.equal(staged.length, 1);
  const [item] = staged;
  assert.equal(item!.product, "investment");
  assert.equal(item!.command.kind, PGLITE_CANONICAL_INVESTMENT_COMMIT_COMMAND);
  const capture = (item!.command.request as { capture: InvestmentValidatedCapture }).capture;
  assert.equal(item!.itemKey, capture.captureId);
  assert.equal(capture.sourceId, "yuanta-trade");
  assert.equal(capture.observedAt, "2026-09-25T03:04:05.000Z", "the capture is observed at the run clock's instant");
  // A holding is as of its own page's end date, not the run's date range.
  assert.equal(capture.scope.effectiveOn, "2026-08-20");
  assert.deepEqual(
    item!.relationCommands?.(undefined).map((command) => command.kind),
    [PGLITE_CANONICAL_INVESTMENT_RELATIONS_RESOLVE_COMMAND],
  );
});

test("dates a holding page without an end date by its start date", async () => {
  const { staged } = await stageSnapshot(
    snapshotPage("Stock", { startDate: "2026/08/15", endDate: null }),
    snapshotPage("StockTrade"),
  );
  const capture = (staged[0]!.command.request as { capture: InvestmentValidatedCapture }).capture;
  assert.equal(capture.scope.effectiveOn, "2026-08-15");
});

test("stages nothing from an incomplete read", async () => {
  for (const [scope, holding, trade] of [
    ["a holding page from another route", snapshotPage("Stock", { url: "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Error" }), snapshotPage("StockTrade")],
    ["a trade page with remote rows", snapshotPage("Stock"), snapshotPage("StockTrade", { grids: [{ gridId: "gridStock", category: "Stock", columns: [], rows: [], sourceRowsComplete: false, declaredColumns: [], fieldDeclarations: 0 }] })],
    ["a trade page for another period", snapshotPage("Stock"), snapshotPage("StockTrade", { endDate: "2026/08/30" })],
  ] as const) {
    const staged: PGliteWorkflowRunItem[] = [];
    await assert.rejects(
      stageYuantaTrade({ holdings: [holding], trades: [trade] }, stageInput, yuantaCollectionContext(), yuantaStagingHandle(staged)),
      /source is incomplete/,
      scope,
    );
    assert.deepEqual(staged, [], `${scope} stages nothing`);
  }
});

const unbound = (page: Page) => frameScope(page, new AbortController().signal);

function fakePage(reminderVisible: boolean | Error) {
  let clicks = 0;
  let settles = 0;
  const page = {
    getByRole(role: string, options: { name: string; exact: boolean }) {
      assert.equal(role, "button");
      assert.deepEqual(options, { name: "暫不變更", exact: true });
      return {
        async isVisible() {
          if (reminderVisible instanceof Error) throw reminderVisible;
          return reminderVisible;
        },
        async click() {
          clicks += 1;
        },
      };
    },
    async waitForLoadState() {
      settles += 1;
    },
    async waitForTimeout() {
      settles += 1;
    },
  } as unknown as Page;

  return { page, clicks: () => clicks, settles: () => settles };
}

test("dismisses only a visible YuanTa password reminder", async () => {
  const visible = fakePage(true);
  await dismissPasswordChangeReminderIfPresent(unbound(visible.page));
  assert.equal(visible.clicks(), 1);
  assert.equal(visible.settles(), 2);

  const absent = fakePage(false);
  await dismissPasswordChangeReminderIfPresent(unbound(absent.page));
  assert.equal(absent.clicks(), 0);
  assert.equal(absent.settles(), 0);
});

test("propagates errors while checking the YuanTa password reminder", async () => {
  const closed = fakePage(new Error("page closed"));
  await assert.rejects(
    dismissPasswordChangeReminderIfPresent(unbound(closed.page)),
    /page closed/,
  );
});

test("ignores navigation races while checking the YuanTa password reminder", async () => {
  const navigating = fakePage(
    new Error(
      "page.evaluate: Execution context was destroyed, most likely because of a navigation",
    ),
  );
  await dismissPasswordChangeReminderIfPresent(unbound(navigating.page));
  assert.equal(navigating.clicks(), 0);
});

test("detects the YuanTa missing security component state", async () => {
  const page = {
    getByText(text: string, options: { exact: boolean }) {
      assert.equal(text, "系統找不到安控元件");
      assert.deepEqual(options, { exact: false });
      return {
        first() {
          return {
            async isVisible() {
              return true;
            },
          };
        },
      };
    },
  } as unknown as Page;

  assert.equal(await isYuantaSecurityComponentMissing(page), true);
});

test("a missing YuanTa security component stops the run with its external prerequisite", async () => {
  const page = {
    getByText: () => ({ first: () => ({ isVisible: async () => true }) }),
  } as unknown as Page;
  const events: string[] = [];
  const context = {
    event: async (stage: string, _outcome: string, code: string) => { events.push(`${stage}:${code}`); },
    signalEvent: async (signal: RunEventSignal) => { events.push(`${RUN_EVENT_SIGNALS[signal].stage}:${signal}`); },
  } as unknown as WorkflowContextWith<"financialCommit">;

  await assert.rejects(
    assertYuantaTradeServiSignAvailable(page, context),
    (error: unknown) => error instanceof ExternalPrerequisiteUnavailableError
      && error.prerequisiteId === "yuanta-servisign",
  );
  assert.deepEqual(events, ["authentication:servisign-unavailable"]);
});

test("removes focus from the YuanTa password field after filling credentials", async () => {
  const actions: string[] = [];
  const page = {
    goto: async () => actions.push("goto"),
    locator: (selector: string) => ({
      fill: async (value: string) => actions.push(`fill:${selector}:${value}`),
      blur: async () => actions.push(`blur:${selector}`),
    }),
  } as unknown as Page;

  await fillTradeLoginForm(page, {
    yuanta_trade_user_id: "user",
    yuanta_trade_password: "password",
  });

  assert.deepEqual(actions, [
    "goto",
    "fill:#loginid:user",
    "fill:#loginPWD:password",
    "blur:#loginPWD",
  ]);
});

test("targets the visible YuanTa CAPTCHA checkbox control", () => {
  const selectors: string[] = [];
  const page = {
    locator(selector: string) {
      selectors.push(selector);
      return {};
    },
  } as unknown as Page;

  yuantaTradeCaptchaCheckbox(page);

  assert.deepEqual(selectors, [".check-area"]);
});

test("targets the visible YuanTa challenge modal and image tiles", () => {
  const calls: string[] = [];
  const modal = {
    locator(selector: string) {
      calls.push(`modal:${selector}`);
      return {
        first() {
          calls.push(`first:${selector}`);
          return {};
        },
      };
    },
  };
  const page = {
    locator(selector: string) {
      calls.push(`page:${selector}`);
      return {
        first() {
          calls.push("first");
          return modal;
        },
      };
    },
  } as unknown as Page;

  assert.equal(
    YUANTA_TRADE_CAPTCHA_MODAL_SELECTOR,
    "#modalYCaptchaV2, #captchaModal, .captcha-modal",
  );
  assert.equal(YUANTA_TRADE_CAPTCHA_IMAGE_SELECTOR, ".y-captcha-image:visible");
  const challengeModal = yuantaTradeCaptchaModal(page);
  yuantaTradeCaptchaImages(challengeModal);
  yuantaTradeCaptchaSubmit(challengeModal);

  assert.deepEqual(calls, [
    "page:#modalYCaptchaV2, #captchaModal, .captcha-modal",
    "first",
    "modal:.y-captcha-image:visible",
    'modal:button:has-text("驗證"), input[value*="驗"], [role="button"]:has-text("驗證"), a:has-text("驗證"), [aria-label*="驗"]',
    'first:button:has-text("驗證"), input[value*="驗"], [role="button"]:has-text("驗證"), a:has-text("驗證"), [aria-label*="驗"]',
  ]);
  assert.equal(
    YUANTA_TRADE_CAPTCHA_SUBMIT_SELECTOR,
    'button:has-text("驗證"), input[value*="驗"], [role="button"]:has-text("驗證"), a:has-text("驗證"), [aria-label*="驗"]',
  );
});

test("declares the audio verification challenge with a six-digit answer", async () => {
  const page = {
    locator(selector: string) {
      const locator = {
        boundingBox: async () => ({ x: 120, y: 537, width: 150, height: 50 }),
        first: () => locator,
      };
      return locator;
    },
  } as unknown as Page;
  const contract = await resolveVerificationStage(yuantaTradeAudioAssistanceStage(page));

  assert.equal(contract.challengeKind, "audio-captcha");
  assert.equal(contract.charset, "digits");
  assert.equal(contract.expectedAnswerLength, 6);
  assert.deepEqual(contract.challengeAudioSource, {
    id: "audio-challenge",
    label: "Verification audio challenge",
    semanticId: "yuanta-trade.login.audio-challenge",
  });
  assert.equal(contract.targets[0]?.semanticId, "yuanta-trade.login.audio-code-input");
  assert.deepEqual(contract.targets[0]?.modes, ["type"]);
});

const completeHoldingPage = {
  reportType: "Stock",
  url: "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock",
  currentAssetType: "Stock",
  summaryRows: [],
  grids: [
    {
      gridId: "gridStock",
      category: "Stock",
      columns: [],
      rows: [],
      sourceRowsComplete: true,
      declaredColumns: [],
      fieldDeclarations: 0,
    },
  ],
};

test("accepts a verified empty YuanTa holdings page as authoritative", () => {
  assert.equal(
    isCompleteHoldingCapture([completeHoldingPage], ["Stock"]),
    true,
  );
});

test("rejects an empty YuanTa extraction without report structure", () => {
  assert.equal(
    isCompleteHoldingCapture(
      [{ ...completeHoldingPage, grids: [] }],
      ["Stock"],
    ),
    false,
  );
});

test("rejects a partial YuanTa holdings capture", () => {
  assert.equal(
    isCompleteHoldingCapture([completeHoldingPage], ["Stock", "Bond"]),
    false,
  );
});

const holdingGridHtml = (assetType: string, gridId: string, options: string) => `<script>
var currAssetType = '${assetType}';
var startDate = '2026/08/01';
var endDate = '2026/08/31';
$('#${gridId}').kendoGrid({ ${options} });
</script>`;
const holdingUrl = (assetType: string) => `https://global.yuanta.com.tw/NexusWebTrade/AssetReport/${assetType}`;

const bondGridOptions = `
    dataSource: { data: [{ "TargetStockID_C1": "SYN-BOND", "Amount_C4": "10", "TransactionCost_C9": "1,000.00", "PresentValue_C45": "1,012.50",
      "Currency_C3": "USD", "UnrealizedGain_C11": "12.50", "TransactionCost_C17": "100.00" }] },
    columns: [
      { field: 'TargetStockID_C1', title: '商品代號' },
      { title: '買入成本', format: '{0:n2}', field: 'TransactionCost_C9' },
      { field: "PresentValue_C45", width: 120, title: "原幣現值" },
      { title: '交易幣別', field: 'Currency_C3' },
      { field: "UnrealizedGain_C11", title: "未實現損益 (原幣)" },
      { title: '成本價格', field: 'TransactionCost_C17' },
      { field: 'Amount_C4', title: '面額/股數' }
    ]`;

test("a cost grid gains only the cost and gain columns the pattern missed, after every column it read", () => {
  const [grid] = parseReportPage(holdingGridHtml("Oversea", "gridBond", bondGridOptions), holdingUrl("Oversea"), "Oversea").grids;
  assert.deepEqual(grid?.columns, [
    { field: "TargetStockID_C1", title: "商品代號" },
    { field: "Amount_C4", title: "面額/股數" },
    { field: "TransactionCost_C9", title: "買入成本" },
    { field: "UnrealizedGain_C11", title: "未實現損益 (原幣)" },
  ], "the value, currency and every other missed column stay unread");
  assert.deepEqual(grid?.rows, [{ 商品代號: "SYN-BOND", "面額/股數": "10", 買入成本: "1,000.00", "未實現損益 (原幣)": "12.50" }]);

  const [other] = parseReportPage(holdingGridHtml("Bond", "gridBond", bondGridOptions), holdingUrl("Bond"), "Bond").grids;
  assert.deepEqual(other?.columns, [
    { field: "TargetStockID_C1", title: "商品代號" },
    { field: "Amount_C4", title: "面額/股數" },
  ], "a grid that reports no cost reads only what the pattern reads");
});

test("a trade grid reads only the columns the pattern reads, so its fingerprint fields do not change", () => {
  const page = parseReportPage(`<script>
var currAssetType = 'Oversea';
var currTradeType = 'OverseaTrade';
var queryDateType = '6';
var startDate = '2026/08/01';
var endDate = '2026/08/31';
$('#gridOversea').kendoGrid({
  dataSource: { data: [{ "TradeDate_T2": "2026/08/30", "StockID_T3": "SYN1", "TradeType_T5": "買進", "Fee": "15", "SettlementCurrency_T16": "USD" }] },
  columns: [
    { field: 'TradeDate_T2', title: '交易日期' },
    { field: 'StockID_T3', title: '股票代號' },
    { field: 'TradeType_T5', title: '交易類別' },
    { field: 'Fee', format: '{0:n0}', title: '手續費' },
    { title: '買入成本', field: 'Fee' },
    { field: 'SettlementCurrency_T16', title: '交割幣別' }
  ]
});
</script>`, "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/OverseaTrade", "OverseaTrade");
  assert.deepEqual(page.grids[0]?.columns.map((column) => column.field), ["TradeDate_T2", "StockID_T3", "TradeType_T5", "SettlementCurrency_T16"]);
  const [row] = normalizeTradeRows([page], { startDate: "2026/08/01", endDate: "2026/08/31" });
  assert.equal(row?.fee, "", "the fee written in another shape stays unread, as on main");
});

test("keeps reading the column pairs a grid writes outside its column block", () => {
  const page = parseReportPage(holdingGridHtml("SecuritiesLending", "gridBorrow", `
    dataSource: { data: [{ "StockID": "SYN1", "Lots": "1000", "Note": "synthetic" }] },
    columns: [{ field: 'StockID', title: '證券代號' }, { field: 'Lots', title: '股數' }],
    detailInit: function (e) {
      $('<div/>').appendTo(e.detailCell).kendoGrid({ columns: [{ field: 'Note', title: '備註' }] });
    }`), holdingUrl("SecuritiesLending"), "SecuritiesLending");
  const [grid] = page.grids;
  assert.deepEqual(grid?.columns, [
    { field: "StockID", title: "證券代號" },
    { field: "Lots", title: "股數" },
    { field: "Note", title: "備註" },
  ]);
  assert.equal(grid?.declaredColumns.length, 2);
  assert.deepEqual(grid?.rows, [{ 證券代號: "SYN1", 股數: "1000", 備註: "synthetic" }]);
});

test("requires inline, fully declared trade-grid rows before admitting query completeness", () => {
  const dateRange = { startDate: "2026/08/01", endDate: "2026/08/31" };
  const html = (gridOptions: string) => `
    <script>
      var currTradeType = 'StockTrade';
      var queryDateType = '6';
      var startDate = '2026/08/01';
      var endDate = '2026/08/31';
      $("#gridStock").kendoGrid({ columns: [], ${gridOptions} });
    </script>`;
  const complete = parseReportPage(
    html('schema: { total: 1 }, data: [{ "TradeDate_T2": "2026/08/30" }]'),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([complete], ["StockTrade"], dateRange), true);

  const remotelyPaged = parseReportPage(
    html("transport: { read: '/trades' }, serverPaging: true, data: []"),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([remotelyPaged], ["StockTrade"], dateRange), false);

  const missingTotalRows = parseReportPage(
    html('schema: { total: 2 }, data: [{ "TradeDate_T2": "2026/08/30" }]'),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([missingTotalRows], ["StockTrade"], dateRange), false);

  const unprovenTransport = parseReportPage(
    html("transport: readTrades, data: []"),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([unprovenTransport], ["StockTrade"], dateRange), false);

  const runtimePagingFlag = parseReportPage(
    html("serverPaging: pagingEnabled, data: []"),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([runtimePagingFlag], ["StockTrade"], dateRange), false);

  const computedTotal = parseReportPage(
    html('schema: { total: response.total }, data: [{ "TradeDate_T2": "2026/08/30" }]'),
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
    "StockTrade",
  );
  assert.equal(isCompleteTradeCapture([computedTotal], ["StockTrade"], dateRange), false);
});

test("leaves YuanTa funding evidence unresolved when the source omits market", () => {
  assert.equal(normalizeYuantaSettlementMarket(undefined), undefined);
  assert.deepEqual(
    buildYuantaTradeFundingEvidence({
      sourceRecordKey: "SANITIZED-SOURCE-RECORD",
      stableLoginIdentity: "SANITIZED-YUANTA-LOGIN",
      currency: "USD",
      market: undefined,
    }),
    {
      kind: "unresolved",
      sourceRecordKey: "SANITIZED-SOURCE-RECORD",
    },
  );
});

test("accepts only an unmasked numeric brokerage account from CSV account_number", () => {
  assert.deepEqual(
    deriveYuantaTradeAccountNumberEvidence("001234567890"),
    {
      value: "001234567890",
      kind: "brokerage-account",
      evidenceVersion: "yuanta/trade/account-number-v1",
      sourceField: "CSV account_number",
    },
  );
  assert.equal(deriveYuantaTradeAccountNumberEvidence("******7890"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("ACCOUNT-001"), null);
});

test("accepts the live YuanTa C-format brokerage account from BrkAccount_C50", () => {
  for (const accountNumber of ["123C-0000001", "984C-0123457", "984C-0123458"]) {
    assert.deepEqual(
      deriveYuantaTradeAccountNumberEvidence(accountNumber),
      {
        value: accountNumber,
        kind: "brokerage-account",
        evidenceVersion: YUANTA_TRADE_BROKERAGE_ACCOUNT_NUMBER_EVIDENCE_VERSION,
        sourceField: "BrkAccount_C50",
      },
    );
  }
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123c-0000001"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123C00000001"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123C-000001"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123C-00000001"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123C-******1"), null);
  assert.equal(deriveYuantaTradeAccountNumberEvidence("123C-00000HASH"), null);
});

test("normalizes both affected C-format accounts from source trade rows", () => {
  const rows = normalizeTradeRows(
    [
      {
        reportType: "StockTrade",
        url: "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/StockTrade",
        title: "",
        currentAssetType: "Stock",
        currentTradeType: "StockTrade",
        currentFinanceType: null,
        queryDateType: null,
        startDate: "2026/08/01",
        endDate: "2026/08/31",
        subCategory: null,
        accountOptions: [],
        summaryRows: [],
        grids: [
          {
            gridId: "gridStock",
            category: "Stock",
            columns: [],
            sourceRowsComplete: true,
            declaredColumns: [],
            fieldDeclarations: 0,
            rows: [
              {
                交易日期: "2026/08/29",
                交易帳號: "984C-0123457",
                股票代號: "2330",
                交易幣別: "TWD",
                交易類別: "買進",
                股數: "10",
                交割金額: "1000",
                交易備註: "memo-947",
              },
              {
                交易日期: "2026/08/28",
                交易帳號: "984C-0123458",
                股票代號: "2317",
                交易幣別: "TWD",
                交易類別: "賣出",
                股數: "20",
                交割金額: "2000",
              },
            ],
          },
        ],
      },
    ],
    { startDate: "2026/08/01", endDate: "2026/08/31" },
  );
  assert.deepEqual(rows.map((row) => row.account_number), [
    "984C-0123457",
    "984C-0123458",
  ]);
  assert.equal(rows[0]?.description, "memo-947");
  assert.equal(rows[1]?.description, "");
});

test("leaves YuanTa funding evidence unresolved for an unsupported market", () => {
  assert.equal(normalizeYuantaSettlementMarket("HK"), undefined);
  assert.deepEqual(
    buildYuantaTradeFundingEvidence({
      sourceRecordKey: "SANITIZED-SOURCE-RECORD-HK",
      stableLoginIdentity: "SANITIZED-YUANTA-LOGIN",
      currency: "USD",
      market: "HK",
    }),
    {
      kind: "unresolved",
      sourceRecordKey: "SANITIZED-SOURCE-RECORD-HK",
    },
  );
});

test("leaves legacy market labels unresolved without a source MarketNo", () => {
  const evidence = buildYuantaTradeFundingEvidence({
    sourceRecordKey: "SANITIZED-SOURCE-RECORD-US",
    stableLoginIdentity: "SANITIZED-YUANTA-LOGIN",
    currency: "USD",
    market: "US",
  });

  assert.deepEqual(evidence, {
    kind: "unresolved",
    sourceRecordKey: "SANITIZED-SOURCE-RECORD-US",
  });
  assert.equal(normalizeYuantaSettlementMarket("美股"), undefined);
});

test("maps live OverseaTrade MarketNo codes into settlement evidence", () => {
  const page = parseReportPage(
    `
      <script>
        var currAssetType = 'Oversea';
        var currTradeType = 'OverseaTrade';
        var startDate = '2026/08/01';
        var endDate = '2026/08/31';
        $("#gridOversea").kendoGrid({
          columns: [
            { field: 'TradeDate_T2', title: '交易日期' },
            { field: 'StockID_T3', title: '股票代號' },
            { field: 'TradeType_T5', title: '交易類別' },
            { field: 'Currency_T15', title: '交易幣別' },
            { field: 'AccountReceivableOrPayable_T17', title: '應收付' },
            { field: 'SettlementCurrency_T16', title: '交割幣別' }
          ],
          data: [
            { "TradeDate_T2": "2026/08/30", "StockID_T3": "NET", "TradeType_T5": "買進", "Currency_T15": "USD", "AccountReceivableOrPayable_T17": "100", "SettlementCurrency_T16": "USD", "MarketNo": 52 },
            { "TradeDate_T2": "2026/08/29", "StockID_T3": "SPY", "TradeType_T5": "買進", "Currency_T15": "USD", "AccountReceivableOrPayable_T17": "100", "SettlementCurrency_T16": "USD", "MarketNo": 53 },
            { "TradeDate_T2": "2026/08/28", "StockID_T3": "AAPL", "TradeType_T5": "買進", "Currency_T15": "USD", "AccountReceivableOrPayable_T17": "100", "SettlementCurrency_T16": "USD", "MarketNo": 54 }
          ]
        });
      </script>
    `,
    "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/OverseaTrade",
    "OverseaTrade",
  );
  const rows = normalizeTradeRows([page], {
    startDate: "2026/08/01",
    endDate: "2026/08/31",
  });
  assert.deepEqual(
    rows.map((row) => row.market),
    ["52", "53", "54"],
  );
  assert.deepEqual(
    rows.map((row) => [row.product_code, row.settlement_amount]),
    [
      ["NET", "100"],
      ["SPY", "100"],
      ["AAPL", "100"],
    ],
  );
  for (const [index, market] of rows.map((row) => row.market).entries()) {
    const evidence = buildYuantaTradeFundingEvidence({
      sourceRecordKey: `SANITIZED-LIVE-ROW-${index}`,
      stableLoginIdentity: "SANITIZED-YUANTA-LOGIN",
      currency: "USD",
      market,
    });
    assert.equal(evidence.kind, "source-settlement-contract");
    if (evidence.kind !== "source-settlement-contract") continue;
    assert.equal(evidence.settlementMarket, "us-equity");
    assert.equal(evidence.sourceMarketCode, market);
  }
});

test("does not treat missing or unsupported live MarketNo as US settlement evidence", () => {
  const columns = [{ field: "交易日期", title: "交易日期" }];
  const rows = normalizeTradeRows(
    [
      {
        reportType: "OverseaTrade",
        url: "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/OverseaTrade",
        title: "",
        currentAssetType: "Oversea",
        currentTradeType: "OverseaTrade",
        currentFinanceType: null,
        queryDateType: null,
        startDate: null,
        endDate: null,
        subCategory: "Stock",
        accountOptions: [],
        summaryRows: [],
        grids: [
          {
            gridId: "gridOversea",
            category: "Oversea",
            columns,
            sourceRowsComplete: true,
            declaredColumns: [],
            fieldDeclarations: 0,
            rows: normalizeRows(
              [
                { 交易日期: "2026/08/30", MarketNo: 0 },
                { 交易日期: "2026/08/29", MarketNo: 51 },
                { 交易日期: "2026/08/28" },
              ],
              columns,
            ),
          },
        ],
      },
    ],
    { startDate: "2026/08/01", endDate: "2026/08/31" },
  );
  assert.deepEqual(
    rows.map((row) => row.market),
    ["0", "51", ""],
  );
  for (const [index, market] of rows.map((row) => row.market).entries()) {
    assert.equal(
      buildYuantaTradeFundingEvidence({
        sourceRecordKey: `SANITIZED-UNSUPPORTED-LIVE-ROW-${index}`,
        stableLoginIdentity: "SANITIZED-YUANTA-LOGIN",
        currency: "USD",
        market,
      }).kind,
      "unresolved",
    );
  }
});

test("complete Yuanta Trade capture preserves duplicate fills and stable group slots", () => {
  const row = {
    account_number: "984C-0123457",
    trade_date: "2026-08-30",
    trade_type: "StockTrade",
    asset_type: "Stock",
    sub_category: "Stock",
    product_code: "SANITIZED",
    product_name: "SANITIZED SECURITY",
    currency: "TWD",
    action: "買進",
    quantity: "1000",
    settlement_amount: "500000",
    settlement_currency: "TWD",
    description: "",
  };
  const history = {
    dateRange: { startDate: "2026/08/01", endDate: "2026/08/31" },
    requestedTradeTypes: ["StockTrade", "BondTrade"],
  };
  const holding = {
    account_number: row.account_number,
    as_of_date: "2026/08/31",
    product_code: row.product_code,
    product_name: row.product_name,
    currency: row.currency,
    quantity: "2000",
    market_value_twd: "900000",
  };
  const credentials = { yuanta_trade_user_id: "synthetic-login" };
  const capture = (transactions: typeof row[]) =>
    buildYuantaTradeCanonicalCaptures(credentials, [holding], transactions, history, () => "2026-09-01T00:00:00.000Z")[0]!;
  const first = capture([row, { ...row }]);
  const firstKeys = first.transactions.map((transaction) => transaction.sourceRecordKey).sort();
  assert.equal(first.transactions.length, 2);
  assert.deepEqual(first.transactions.map((transaction) => transaction.occurrenceGroup?.ordinal), [1, 2]);
  assert.equal(first.scope.transactionHistory?.complete, true);
  assert.equal(first.occurrenceGroupCoverage?.length, 2);
  assert.equal(first.occurrenceGroupCoverage?.some((coverage) =>
    coverage.scopeKey === first.transactions[0]?.occurrenceGroup?.scopeKey), true);

  const unrelated = { ...row, trade_date: "2026-08-29", quantity: "400", settlement_amount: "200000" };
  const shifted = capture([{ ...row }, unrelated, row]);
  assert.deepEqual(
    shifted.transactions.filter((transaction) => transaction.effectiveOn === "2026-08-30")
      .map((transaction) => transaction.sourceRecordKey).sort(),
    firstKeys,
  );
  assert.equal(shifted.transactions.length, 3);
  assert.equal(shifted.occurrenceGroupCoverage?.length, 2);
});

const KEPT_ACCOUNT = "984C-0123457";
const keptTrade = (cells: Record<string, string>) => ({
  "交易帳號": KEPT_ACCOUNT, "股票代號": "SYN-TRADE", "股票名稱": "SYNTHETIC TRADE", "幣別": "TWD", "價格": "100",
  ...cells,
});

test("a capture that passes today keeps its record keys, occurrence keys and amounts, a buy's negative cash and a sell's negative quantity included", async () => {
  const staged: PGliteWorkflowRunItem[] = [];
  await stageYuantaTrade(
    {
      holdings: [
        snapshotPage("Stock"),
        snapshotPage("Oversea", { grids: [{
          gridId: "gridStock", category: "Stock", columns: [], sourceRowsComplete: true, declaredColumns: [], fieldDeclarations: 0,
          rows: [{
            "交易帳號": KEPT_ACCOUNT, "商品代號": "SYN-FOREIGN", "商品名稱": "SYNTHETIC FOREIGN", "交易幣別": "USD",
            "面額/股數": "10", "原幣現值": "1,250.50", "台幣現值": "40,016", "買入成本": "1,000.25", "未實現損益 (原幣)": "250.25",
          }],
        }] }),
      ],
      trades: [snapshotPage("StockTrade", { grids: [{
        gridId: "gridStock", category: "Stock", columns: [], sourceRowsComplete: true, declaredColumns: [], fieldDeclarations: 0,
        rows: [
          keptTrade({ "交易日期": "2026/08/10", "交易類別": "買進", "股數": "1,000", "應收付": "-100,142", "交易序號": "SYN-1" }),
          keptTrade({ "交易日期": "2026/08/11", "交易類別": "賣出", "股數": "-1,000", "應收付": "99,700", "交易序號": "SYN-2" }),
          keptTrade({ "交易日期": "2026/08/12", "交易類別": "配息", "股數": "0", "現金收入(元)": "1,500.50", "交易序號": "SYN-3" }),
        ],
      }] })],
    },
    { ...stageInput, holdingTypes: ["Stock", "Oversea"] },
    yuantaCollectionContext({ now: "2026-09-25T03:04:05.000Z" }),
    yuantaStagingHandle(staged),
  );
  const capture = (staged[0]!.command.request as { capture: InvestmentValidatedCapture }).capture;
  // Recorded before Yuanta Trade parsed an amount's sign. A later sync must repeat these keys, or it fails with
  // "A complete occurrence group cannot lose members".
  assert.deepEqual(capture.holdings.map(({ sourceRecordKey, quantity, valuation, cost }) => [sourceRecordKey, quantity, valuation, cost]), [
    ["sha256:XIa0LSde3u2N0ZBvSQK5KeFN9q3FQJ3rgXnmdX7EBdY", { coefficient: "10", scale: 0 }, { coefficient: "1000", scale: 0, currency: "TWD" }, undefined],
    ["sha256:EpYQl1mF8i_4t5xd2C0v4TkZ2cd7cTupBYAf76tfit8", { coefficient: "10", scale: 0 }, { coefficient: "125050", scale: 2, currency: "USD" },
      { coefficient: "100025", scale: 2, currency: "USD" }],
  ]);
  assert.deepEqual(capture.transactions.map((transaction) => [
    transaction.sourceRecordKey, transaction.occurrenceGroup?.fingerprint, transaction.action, transaction.quantity, transaction.cashEffect,
  ]), [
    ["sha256:flKkVsMERcuq-nHTcu_BX13kFQi9eu5YlWTMdG-bxAM", "sha256:cDYCs0uf8s_oF4ffHCPMLLzd_gJYe-ODFf7L5p4stes", "dividend",
      { coefficient: "0", scale: 0 }, { coefficient: "150050", scale: 2, currency: "TWD" }],
    ["sha256:8_qxjf_AproHv1OjMzCxdYpJ1BH-ERatvLCFiC3fvd8", "sha256:1aKSj3T9nvpRswGHeD2w0fq-qnGbudGAIwRUJuOe92I", "sell",
      { coefficient: "1000", scale: 0 }, { coefficient: "99700", scale: 0, currency: "TWD" }],
    ["sha256:hB6rrqoNF6110nEXbxWE2SuHmhweCcUjVPGmTtbr7Vw", "sha256:18FPL_vwd-gHspv6SrrTKEYA6U6mia-Mjjk7PePL3OM", "buy",
      { coefficient: "1000", scale: 0 }, { coefficient: "100142", scale: 0, currency: "TWD" }],
  ]);
});

test("a trade whose minus sign contradicts its action fails the capture naming the field and action, and stages nothing", async () => {
  for (const [cells, failure] of [
    [{ "交易類別": "賣出", "股數": "1,000", "應收付": "-99,700" }, /Yuanta Trade trade cash is negative for a sell\./u],
    [{ "交易類別": "賣出", "股數": "1,000", "交易價金": "-99,700" }, /Yuanta Trade trade cash is negative for a sell\./u],
    [{ "交易類別": "配息", "股數": "0", "應收付": "-1,500" }, /Yuanta Trade trade cash is negative for a dividend\./u],
    [{ "交易類別": "買進", "股數": "-1,000", "應收付": "-100,142" }, /Yuanta Trade trade quantity is negative for a buy\./u],
    [{ "交易類別": "配息", "股數": "-10", "應收付": "1,500" }, /Yuanta Trade trade quantity is negative for a dividend\./u],
    [{ "交易類別": "公司活動-移入", "股數": "100", "應收付": "-500" }, /Yuanta Trade trade cash is negative for a corporate action in\./u],
    [{ "交易類別": "公司活動-移入", "股數": "-100", "應收付": "0" }, /Yuanta Trade trade quantity is negative for a corporate action in\./u],
  ] as const) {
    const staged: PGliteWorkflowRunItem[] = [];
    const trade = snapshotPage("StockTrade", { grids: [{
      ...snapshotPage("StockTrade").grids[0]!, rows: [keptTrade({ "交易日期": "2026/08/10", ...cells })],
    }] });
    await assert.rejects(
      stageYuantaTrade({ holdings: [snapshotPage("Stock")], trades: [trade] }, stageInput, yuantaCollectionContext(), yuantaStagingHandle(staged)),
      failure,
    );
    assert.deepEqual(staged, [], `${failure} stages nothing`);
  }
});

test("holding occurrence identity does not require a buy or sell action", () => {
  const holding = {
    as_of_date: "2026-09-02",
    product_code: "SANITIZED",
    quantity: "1000",
    market_value_twd: "500000",
  };

  const first = yuantaTradeCanonicalHoldingIdentity("SANITIZED-ACCOUNT", holding, 0);
  assert.equal(
    first,
    yuantaTradeCanonicalHoldingIdentity("SANITIZED-ACCOUNT", { ...holding, action: "買進" }, 1),
  );
});

test("maps Yuanta holdings to their source-reported currency and value", () => {
  const mapped = mapYuantaTradeCanonicalInvestmentRow(
    "SANITIZED-ACCOUNT",
    {
      as_of_date: "2026-09-02",
      product_code: "AAPL",
      product_name: "SANITIZED SECURITY",
      currency: " USD ",
      quantity: "10",
      market_value_original: "1,234.56",
      market_value_twd: "40,000",
    },
    "holding",
    0,
  );

  assert.deepEqual(mapped.valuation, {
    coefficient: "123456",
    scale: 2,
    currency: "USD",
  });
  assert.equal(mapped.currency, "USD");
});

test("retains a Yuanta trade memo and leaves an absent memo empty", () => {
  const withMemo = mapYuantaTradeCanonicalInvestmentRow(
    "984C-0123457",
    {
      trade_date: "2026/08/29",
      trade_type: "StockTrade",
      product_code: "SPY",
      currency: "USD",
      action: "買進",
      quantity: "1",
      settlement_amount: "100",
      description: " source memo ",
    },
    "transaction",
    0,
  );
  const withoutMemo = mapYuantaTradeCanonicalInvestmentRow(
    "984C-0123458",
    {
      trade_date: "2026/08/29",
      trade_type: "StockTrade",
      product_code: "SPY",
      currency: "USD",
      action: "買進",
      quantity: "1",
      settlement_amount: "100",
    },
    "transaction",
    0,
  );
  assert.equal(withMemo.description, "source memo");
  assert.equal(withoutMemo.description, undefined);
});

test("falls back to TWD for Yuanta holdings without an original value", () => {
  const mapped = mapYuantaTradeCanonicalInvestmentRow(
    "SANITIZED-ACCOUNT",
    {
      as_of_date: "2026-09-02",
      product_code: "2330",
      quantity: "10",
      market_value_original: "",
      market_value_twd: "40,000",
      currency: "USD",
    },
    "holding",
    0,
  );

  assert.deepEqual(mapped.valuation, {
    coefficient: "40000",
    scale: 0,
    currency: "TWD",
  });
});

test("a holding with a negative quantity, original value or TWD value fails the capture and stages nothing", async () => {
  const held = { "交易帳號": "984C-0123457", "股票代號": "SYN-HELD", "股票名稱": "SYNTHETIC HOLDING", "幣別": "TWD", "股數": "10", "市值": "40,000" };
  for (const [row, failure] of [
    [{ ...held, "股數": "-10" }, /Yuanta Trade holding quantity is negative\./u],
    [{ ...held, "幣別": "USD", "原幣現值": "-1,234.56" }, /Yuanta Trade holding original value is negative\./u],
    [{ ...held, "市值": "-40,000" }, /Yuanta Trade holding TWD value is negative\./u],
  ] as const) {
    const staged: PGliteWorkflowRunItem[] = [];
    const holding = snapshotPage("Stock", { grids: [{ ...snapshotPage("Stock").grids[0]!, rows: [row] }] });
    await assert.rejects(
      stageYuantaTrade({ holdings: [holding], trades: [snapshotPage("StockTrade")] }, stageInput, yuantaCollectionContext(), yuantaStagingHandle(staged)),
      failure,
    );
    assert.deepEqual(staged, [], `${failure} stages nothing`);
  }
});

test("a holding row from a grid without 交易帳號 is left out as before, so its negative amounts fail nothing", async () => {
  const staged: PGliteWorkflowRunItem[] = [];
  const derivative = snapshotPage("Derivative", { grids: [{ ...snapshotPage("Derivative").grids[0]!, rows: [{
    "商品代號": "SYN-OPTION", "商品名稱": "SYNTHETIC OPTION", "幣別": "TWD", "未平倉口數": "-2", "市值": "-40,000",
  }] }] });
  const { counts } = await stageYuantaTrade(
    { holdings: [snapshotPage("Stock"), derivative], trades: [snapshotPage("StockTrade")] },
    { ...stageInput, holdingTypes: ["Stock", "Derivative"] },
    yuantaCollectionContext(),
    yuantaStagingHandle(staged),
  );
  assert.equal(counts.holdingRowCount, 2, "the row is read");
  const capture = (staged[0]!.command.request as { capture: InvestmentValidatedCapture }).capture;
  assert.deepEqual(capture.holdings.map((holding) => holding.securityKey), ["yuanta-trade:2330"], "only the account's holding is captured");
});

test("a holding refuses a negative cost and reads a minus zero as zero", () => {
  const holding = (cells: Record<string, string>) => mapYuantaTradeCanonicalInvestmentRow(
    "SANITIZED-ACCOUNT",
    { as_of_date: "2026-09-02", product_code: "SYN", currency: "USD", quantity: "10", market_value_original: "1,250.50", ...cells },
    "holding",
    0,
  );
  assert.throws(() => holding({ cost_original: "-1,000.25" }), /Yuanta Trade holding cost is negative\./u);
  const zero = holding({ quantity: "-0", market_value_original: "-0.00", cost_original: "-0.0" });
  assert.deepEqual([zero.quantity, zero.valuation, zero.cost], [
    { coefficient: "0", scale: 0 },
    { coefficient: "0", scale: 2, currency: "USD" },
    { coefficient: "0", scale: 1, currency: "USD" },
  ]);
});

test("normalizes the explicit provider event labels from live Yuanta trade rows", () => {
  for (const value of ["B", "buy", "買進", "買入", "普通買進"]) {
    assert.equal(explicitAction(value), "buy");
  }
  for (const value of ["S", "sell", "賣出", "普通賣出"]) {
    assert.equal(explicitAction(value), "sell");
  }
  assert.equal(explicitAction("公司活動-移入"), "corporate_action_in");
  assert.equal(explicitAction("公司活動-移出"), "corporate_action_out");
  assert.equal(explicitAction("配息"), "dividend");
  assert.throws(() => explicitAction("未知事件"), /supported provider event/);
});

test("records how many reports were collected when one report source fails", async () => {
  const requestedReportTypes: string[] = [];
  const events: WorkflowRunEvent[] = [];
  // Already signed in: the real sign-in step finds the logout button on a report page.
  const page = {
    on() {},
    url: () => "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock",
    context: () => ({ grantPermissions: async () => undefined }),
    locator: () => ({ isVisible: async () => true }),
  } as unknown as Page;
  const context: WorkflowContextWith<"financialCommit"> = {
    runId: "yuanta-trade-report-failure-fixture",
    signal: new AbortController().signal,
    now: () => "2026-10-06T00:16:19.000Z",
    browser: { withPage: (run) => run(page) },
    text: strictSourceText,
    verification: { complete: async () => { throw new Error("unexpected assistance"); } },
    financialCommit: { execute: async () => { throw new Error("unexpected commit"); } },
    event: async (stage, outcome, code, counts) => {
      events.push({ runId: "yuanta-trade-report-failure-fixture", stage, outcome, code, occurredAt: "2026-10-06T00:16:19.000Z", ...counts });
    },
    signalEvent: async (signal) => {
      events.push(signalRunEvent(signal, { runId: "yuanta-trade-report-failure-fixture", occurredAt: "2026-10-06T00:16:19.000Z" }));
    },
  };
  const failingReport = 16;
  const runInput = {
    credentials: {
      yuanta_trade_user_id: "fixture",
      yuanta_trade_password: "fixture",
      yuanta_trade_ca_path: "fixture",
      yuanta_trade_ca_password: "fixture",
    },
    statementTypes: ["securities"],
  };

  await assert.rejects(
    runVerifiedEntry(YUANTA_TRADE_SOURCE, yuantaTradeWorkflow(async (_page, input, runContext, product: ProductCollectionHandle) => {
      const snapshot = await readYuantaTradeSource({
        captureReport: async (reportType) => {
          requestedReportTypes.push(reportType);
          if (requestedReportTypes.length === failingReport) throw new Error("fixture: report source rejected");
          return { reportType, url: `https://fixture/NexusWebTrade/AssetReport/${reportType}`, grids: [], summaryRows: [] } as unknown as YuantaTradeReportPage;
        },
      }, input, runContext, product);
      return stageYuantaTrade(snapshot, input, runContext, product);
    }), withBoundProducts(context, YUANTA_TRADE_SOURCE, runInput), runInput),
    assertProductFailure("source-collection-failed", /fixture: report source rejected/),
  );

  assert.equal(requestedReportTypes.length, failingReport);
  assert.equal(requestedReportTypes[failingReport - 1], "OverseaTrade");
  const failure = events.find((event) => event.code === "source-collection-failed");
  assert.ok(failure, "collection failure event was recorded");
  assert.equal(failure.stage, "collection");
  assert.equal(failure.completed, failingReport - 1);
  assert.equal(failure.total, 20);
  assert.equal(events.filter((event) => event.code === "report-collected").length, failingReport - 1);
});

function fakeReportPage(landings: readonly ("report" | "error")[]) {
  let submissions = 0;
  const response = (landing: "report" | "error", reportType: string) => {
    const path = landing === "error" ? "Error" : reportType;
    const html = `<html><head><title>${path}</title></head><body><script>var currTradeType = '${reportType}';</script></body></html>`;
    return fakeProviderReply({
      url: `https://global.yuanta.com.tw/NexusWebTrade/AssetReport/${path}`,
      method: landing === "error" ? "GET" : "POST",
      headers: { "content-type": "text/html; charset=utf-8" },
      body: html,
    });
  };
  let pending: ((value: unknown) => void) | null = null;
  const page = {
    waitForNavigation: () => new Promise((resolve) => { pending = resolve; }),
    async evaluate(_run: unknown, args: { reportUrl: string }) {
      const reportType = new URL(args.reportUrl).pathname.split("/").at(-1) ?? "";
      const landing = landings[submissions] ?? "error";
      submissions += 1;
      pending?.(response(landing, reportType));
    },
    async waitForTimeout() {},
    context: () => ({ request: {} }),
    locator: () => ({
      isVisible: async () => false,
      waitFor: async () => {},
    }),
  } as unknown as Page;
  return { page, submissions: () => submissions };
}

function reportProduct(): ProductCollectionHandle {
  return productCollectionHandle({
    now: () => "2026-10-12T02:08:50.000Z",
    text: strictSourceText,
    signal: new AbortController().signal,
    event: async () => {},
    stage: () => {},
    reportActivity: async () => {},
    collectionPeriod: () => {
      throw new Error("unused");
    },
  });
}

test("resubmits a Yuanta report that the provider redirected to its error page", async () => {
  const fake = fakeReportPage(["error", "report"]);
  const page = await captureTypedReport(fake.page, "OverseaTrade", { index: -1 }, reportProduct());

  assert.equal(fake.submissions(), 2);
  assert.equal(page.url, "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/OverseaTrade");
  assert.equal(page.currentTradeType, "OverseaTrade");
});

test("fails a Yuanta report that keeps redirecting to the provider error page", async () => {
  const fake = fakeReportPage([]);
  await assert.rejects(
    captureTypedReport(fake.page, "OverseaTrade", { index: -1 }, reportProduct()),
    (error: unknown) => error instanceof ProviderResponseCheckError && error.check === "response-endpoint",
  );
  assert.equal(fake.submissions(), 3);
});
