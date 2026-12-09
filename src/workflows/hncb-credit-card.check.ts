import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Page } from "playwright";
import type { PreviewCreditCollection, PreviewWrite } from "../ledger/pglite/preview-financial-data.ts";
import { parsePreviewCreditCollection } from "../ledger/pglite/preview-credit.ts";
import { ProductCollectionInterruptedError } from "../lib/automation/product-collection.ts";
import type { WorkflowContext, WorkflowFinancialCommitPort, WorkflowContextWith } from "../lib/automation/workflow-executor.ts";
import { ATTACHED_PREVIEW_PRODUCTS, collectAttachedPreviewProducts } from "../lib/preview-sources/attached-products.ts";
import { previewReceipt } from "../lib/preview-sources/preview-source-harness.ts";
import type { PreviewProductCollectors } from "../lib/preview-sources/product-collection.ts";
import { PreviewDataRejected } from "../lib/preview-sources/source-id.ts";
import { withBoundProducts } from "../lib/automation/product-collection.fixtures.ts";
import { HNCB_SOURCE } from "../lib/automation/server/sources/hncb.ts";
import { runVerifiedEntry } from "../lib/automation/server/verified-entry.ts";
import { FailureCodeError } from "../lib/automation/workflow-failures.ts";
import type { PreviewResponseObservation } from "../lib/preview-sources/workflow.ts";
import {
  collectHncbCreditCards,
  type HncbCardPage,
  type HncbCardRange,
} from "./hncb-credit-card.ts";
import { strictSourceText } from "../lib/automation/source-text.ts";
import { ProviderResponseCheckError } from "../lib/automation/provider-response-check.ts";
import { HNCB_NETBANK_ORIGIN, HNCB_TRX_DISPATCHER_PATH } from "./hncb-netbank-site.ts";
import type { ProviderResponse } from "./provider-response.ts";
import { sourceReader } from "./provider-response-reader.ts";
import {
  readHncbDepositSource,
  hncbWorkflow,
  runHncbStatements,
  stageHncbDeposit,
} from "./hncb-statements.ts";
import { hncbCurrentDepositDetailTable, hncbCurrentDepositUnavailableRow } from "./hncb-current-deposit-balances.fixtures.ts";

const NOW = "2026-10-15T02:00:00.000Z";
const DATE = "Thu, 15 Oct 2026 02:00:00 GMT";
const READER = sourceReader({ now: () => NOW, text: strictSourceText });

const currentHeader = "<tr><th>No.</th><th>消費日</th><th>入帳日</th><th>說明</th><th>國別</th><th>幣別</th><th>外幣金額</th><th>台幣金額</th><th>卡號</th></tr>";
const currentRow = (no: number, consume: string, post: string, description: string, amount: string, card: string) =>
  `<tr><td>${no}</td><td>${consume}</td><td>${post}</td><td>${description}</td><td>TW</td><td>TWD</td><td>-</td><td>${amount}</td><td>${card}</td></tr>`;

const CURRENT = `<html><body><p>信用額度：100,000</p><p>本期未出帳金額：1,530</p><table>${currentHeader}${
  currentRow(1, "10/12", "", "合成超商", "230", "正卡/1234")
}${currentRow(2, "10/10", "10/11", "合成餐廳", "1,500", "正卡/1234")
}${currentRow(3, "10/09", "10/10", "合成退款", "-200", "附卡/5678")}</table></body></html>`;

const bill = (period: string, closing: string, due: string, amount: string, paid: string | null, rows: string) =>
  `<html><body><p>帳單年月：${period}</p><p>帳單結帳日：${closing}</p><p>繳款截止日：${due}</p><p>本期應繳總額：${amount}</p>${
    paid === null ? "" : `<p>本期已繳金額：${paid}</p>`
  }<p>最低應繳金額：300</p><p>信用額度：100,000</p><table><tr><th>消費日</th><th>入帳日</th><th>說明</th><th>新臺幣金額</th></tr>${rows}<tr><td></td><td></td><td>消費小計</td><td>${amount}</td></tr></table></body></html>`;
const billRow = (consume: string, post: string, description: string, amount: string) =>
  `<tr><td>${consume}</td><td>${post}</td><td>${description}</td><td>${amount}</td></tr>`;

const BILL_SEP = bill("115/09", "2026/09/25", "2026/10/10", "3,000", "1,000",
  `<tr><td colspan="4">卡號：****1234</td></tr>${billRow("09/01", "09/02", "合成書店", "2,000")}${billRow("09/01", "09/02", "合成書店", "500")}${billRow("09/01", "09/02", "合成書店", "500")}`);
const BILL_AUG = bill("115/08", "2026/08/25", "2026/09/10", "1,000", "1,000",
  `<tr><td colspan="4">卡號：****5678</td></tr>${billRow("08/20", "08/21", "合成藥局", "1,000")}`);
const NO_BILL = "<html><body><p>查無資料</p></body></html>";

type Pages = Record<HncbCardRange, string>;
const PAGES: Pages = { 0: CURRENT, 1: BILL_SEP, 2: BILL_AUG, 3: NO_BILL };

/** Changes to the dispatcher reply of a range, such as a redirected URL or another status. */
type Replies = Partial<Record<HncbCardRange, Partial<ProviderResponse>>>;

const dispatcherReply = (overrides: Partial<ProviderResponse> = {}): ProviderResponse => ({
  url: `${HNCB_NETBANK_ORIGIN}${HNCB_TRX_DISPATCHER_PATH}`,
  status: 200,
  method: "POST",
  headers: { "content-type": "text/html", date: DATE },
  ...overrides,
});

function reader(pages: Pages, dialog: string | null = null, replies: Replies = {}) {
  const reads: HncbCardRange[] = [];
  const read = async (range: HncbCardRange): Promise<HncbCardPage> => {
    reads.push(range);
    if (range === "0" && dialog !== null) return { range, dialog, status: 200 };
    return { range, dialog: null, response: dispatcherReply(replies[range]), html: pages[range] };
  };
  return { read, reads };
}

async function attachedRun(
  pages: Pages,
  dialog: string | null = null,
  selected: readonly ("credit_card")[] = ["credit_card"],
  replies: Replies = {},
) {
  const writes: PreviewWrite[] = [];
  const observations: PreviewResponseObservation[] = [];
  const { read, reads } = reader(pages, dialog, replies);
  const run = await collectAttachedPreviewProducts({
    context: {
      previewWrite: { write: async (input) => { writes.push(input); return previewReceipt(input); } },
      signal: new AbortController().signal,
      now: () => NOW,
      text: strictSourceText,
      event: async () => undefined,
    },
    source: ATTACHED_PREVIEW_PRODUCTS.hncb,
    selected,
    collectors: {
      credit_card: () => collectHncbCreditCards(read, { now: NOW, reader: READER, observe: (response) => observations.push(response) }),
    },
  });
  return { run, writes, observations, reads };
}

const creditCollection = (write: PreviewWrite | undefined): PreviewCreditCollection => {
  assert.equal(write?.product, "credit_card");
  return (write as Extract<PreviewWrite, { product: "credit_card" }>).collection;
};


test("HNCB card collection writes the portfolio through the HNCB-bound preview writer", async () => {
  const { run, writes, observations } = await attachedRun(PAGES);
  assert.deepEqual(run.products, [{ typeId: "credit_card", status: "success", itemCount: 1, committedCount: 1 }]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.sourceId, "hncb", "attached rows read back as the verified source");
  assert.equal(writes[0]!.institution, "hncb");
  const [account] = creditCollection(writes[0]).accounts;
  assert.ok(account);
  assert.equal(account.sourceAccountKey, "credit-card:TWD");
  assert.equal(account.currency, "TWD");
  assert.equal(account.creditLimit, "100000");
  assert.deepEqual(account.cards.map((card) => [card.sourceCardKey, card.cardMask]), [["card-1234", "****1234"], ["card-5678", "****5678"]]);
  assert.deepEqual(account.balances, [{
    amount: "3530",
    currency: "TWD",
    observedAt: { at: "2026-10-15T02:00:00.000Z", source: "reported" },
    basis: { kind: "statement-minus-paid-plus-unbilled", statementAmount: "3000", paidAmount: "1000", unbilledAmount: "1530" },
  }]);
  const purchases = account.purchases.map((purchase) => ({
    key: purchase.sourceRowKey.replace(/:[0-9a-f]{12}#/u, "#"),
    amount: purchase.amount,
    direction: purchase.direction,
    posting: purchase.posting,
    consumedAt: purchase.consumedAt.value,
    card: purchase.sourceCardKey,
    statementKey: purchase.statementKey,
  }));
  assert.deepEqual(purchases, [
    { key: "pending:1234:2026-10-12:-:230#0", amount: "230", direction: "outflow", posting: { status: "pending" }, consumedAt: "2026-10-12", card: "card-1234", statementKey: null },
    { key: "posted:1234:2026-10-10:2026-10-11:1500#0", amount: "1500", direction: "outflow", posting: { status: "posted", billing: "unbilled", postingDate: "2026-10-11" }, consumedAt: "2026-10-10", card: "card-1234", statementKey: null },
    { key: "posted:5678:2026-10-09:2026-10-10:-200#0", amount: "-200", direction: "inflow", posting: { status: "posted", billing: "unbilled", postingDate: "2026-10-10" }, consumedAt: "2026-10-09", card: "card-5678", statementKey: null },
    { key: "posted:1234:2026-09-01:2026-09-02:2000#0", amount: "2000", direction: "outflow", posting: { status: "posted", billing: "billed", postingDate: "2026-09-02" }, consumedAt: "2026-09-01", card: "card-1234", statementKey: "2026-09" },
    { key: "posted:1234:2026-09-01:2026-09-02:500#0", amount: "500", direction: "outflow", posting: { status: "posted", billing: "billed", postingDate: "2026-09-02" }, consumedAt: "2026-09-01", card: "card-1234", statementKey: "2026-09" },
    { key: "posted:1234:2026-09-01:2026-09-02:500#1", amount: "500", direction: "outflow", posting: { status: "posted", billing: "billed", postingDate: "2026-09-02" }, consumedAt: "2026-09-01", card: "card-1234", statementKey: "2026-09" },
    { key: "posted:5678:2026-08-20:2026-08-21:1000#0", amount: "1000", direction: "outflow", posting: { status: "posted", billing: "billed", postingDate: "2026-08-21" }, consumedAt: "2026-08-20", card: "card-5678", statementKey: "2026-08" },
  ]);
  assert.deepEqual(account.statements, [{
    statementKey: "2026-09",
    cycleStart: "2026-08-26",
    cycleEnd: "2026-09-25",
    closingDate: "2026-09-25",
    dueDate: "2026-10-10",
    amount: "3000",
    currency: "TWD",
    minimumPayment: "300",
    billingPeriod: "2026-09",
    paidAmount: "1000",
    paid: null,
    noPaymentNeeded: null,
  }], "the oldest statement has no previous closing date, so it is not written");
  assert.deepEqual(observations.map((observation) => [observation.endpoint, observation.status]), [
    ["CrdDetailInq RANGE=0", 200], ["CrdDetailInq RANGE=1", 200], ["CrdDetailInq RANGE=2", 200], ["CrdDetailInq RANGE=3", 200],
  ]);
});

test("row keys are stable across collections", async () => {
  const first = await attachedRun(PAGES);
  const second = await attachedRun(PAGES);
  const keys = (writes: PreviewWrite[]) => creditCollection(writes[0]).accounts[0]!.purchases.map((purchase) => purchase.sourceRowKey);
  assert.deepEqual(keys(first.writes), keys(second.writes));
});

test("a layout table around the card table reads the same rows", async () => {
  const nested = CURRENT.replace("<table>", "<table><tr><td>華南銀行信用卡消費明細<table>").replace("</table>", "</table></td></tr><tr><td>注意事項</td></tr></table>");
  const plain = await attachedRun(PAGES);
  const wrapped = await attachedRun({ ...PAGES, 0: nested });
  assert.deepEqual(creditCollection(wrapped.writes[0]), creditCollection(plain.writes[0]));
});

test("direction stays unknown when the collection holds one sign only", async () => {
  const { writes } = await attachedRun({ ...PAGES, 0: CURRENT.replace("-200", "200") });
  assert.ok(creditCollection(writes[0]).accounts[0]!.purchases.every((purchase) => purchase.direction === "unknown"));
});

const failsBeforeWrite = async (pages: Pages, errorCode: string, reason: RegExp) => {
  const { run, writes } = await attachedRun(pages);
  assert.equal(writes.length, 0, `${reason}: nothing written`);
  assert.deepEqual(run.products, [{ typeId: "credit_card", status: "failed", itemCount: 0, committedCount: 0, errorCode }], String(reason));
  assert.match((run.firstFailure as Error).message, reason);
};

test("a missing currency fails before write", async () => {
  await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("新臺幣金額", "金額") }, "source-validation-failed", /missing-currency.*names no currency/u);
});

test("a malformed amount fails before write", async () => {
  await failsBeforeWrite({ ...PAGES, 0: CURRENT.replace(">230<", ">23O<") }, "source-validation-failed", /malformed-amount.*card row amount/u);
  await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("本期已繳金額：1,000", "本期已繳金額：1,0,00") }, "source-validation-failed", /malformed-amount.*本期已繳金額/u);
});

const withCurrentRow = (page: string, row: string) => page.replace("</table>", `${row}</table>`);

test("a zero-value card row is left out and the other rows keep their direction", async () => {
  const plain = await attachedRun(PAGES);
  const withZero = await attachedRun({
    ...PAGES,
    0: withCurrentRow(CURRENT, currentRow(4, "10/08", "10/09", "合成驗證", "0", "附卡/9999")),
    1: BILL_SEP.replace("<tr><td></td><td></td><td>消費小計", `${billRow("09/03", "09/04", "合成調整", "0.00")}<tr><td></td><td></td><td>消費小計`),
  });
  assert.deepEqual(withZero.run.products, plain.run.products);
  const collection = creditCollection(withZero.writes[0]);
  parsePreviewCreditCollection(collection);
  assert.deepEqual(collection, creditCollection(plain.writes[0]), "same purchases, directions, cards, and balance as without the zero rows");

  const oneSign = await attachedRun({ ...PAGES, 0: withCurrentRow(CURRENT.replace("-200", "200"), currentRow(4, "10/08", "10/09", "合成驗證", "-0", "正卡/1234")) });
  assert.ok(
    creditCollection(oneSign.writes[0]).accounts[0]!.purchases.every((purchase) => purchase.direction === "unknown"),
    "a negative zero is not a second sign",
  );
});

test("a zero-value card row with an unsupported cell still fails before write", async () => {
  const plainAmount = CURRENT.replace("<th>台幣金額</th>", "<th>金額</th>");
  const usdZero = "<tr><td>4</td><td>10/08</td><td>10/09</td><td>合成驗證</td><td>US</td><td>USD</td><td>0.01</td><td>0</td><td>正卡/1234</td></tr>";
  await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(plainAmount, usdZero) }, "source-validation-failed", /unexpected-response.*billed in USD/u);
  await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(CURRENT, currentRow(4, "10/08", "1O/09", "合成驗證", "0", "正卡/1234")) }, "source-validation-failed", /unexpected-response.*入帳日 is not a date/u);
  await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(CURRENT, currentRow(4, "1O/08", "10/09", "合成驗證", "0", "正卡/1234")) }, "source-validation-failed", /unexpected-response.*no consume date/u);
  const zeroOnlyBill = bill("115/08", "2026/08/25", "2026/09/10", "0", "0", billRow("08/20", "08/21", "合成調整", "0"));
  await failsBeforeWrite({ ...PAGES, 2: zeroOnlyBill.replace("新臺幣金額", "金額") }, "source-validation-failed", /missing-currency.*names no currency/u);
});

test("a date that is not on the calendar fails before write", async () => {
  for (const consume of ["13/05", "115/13/05", "02/30"]) {
    await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(CURRENT, currentRow(4, consume, "", "合成超商", "100", "正卡/1234")) }, "source-validation-failed", /unexpected-response.*consume date is not a date/u);
  }
  // A card header or subtotal row has no date in its consume cell, so a bad date is never skipped as one.
  await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(CURRENT, currentRow(4, "13/05", "", "本期合成", "100", "****1234")) }, "source-validation-failed", /unexpected-response.*consume date is not a date/u);
  await failsBeforeWrite({ ...PAGES, 0: withCurrentRow(CURRENT, currentRow(4, "10/08", "13/09", "合成超商", "100", "正卡/1234")) }, "source-validation-failed", /unexpected-response.*入帳日 is not a date/u);
  for (const closing of ["2026/13/25", "2026/02/30"]) {
    await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("2026/09/25", closing) }, "source-validation-failed", /unexpected-response.*帳單結帳日 is not a date/u);
  }
  await failsBeforeWrite({ ...PAGES, 2: BILL_AUG.replace("2026/09/10", "115/13/10") }, "source-validation-failed", /unexpected-response.*繳款截止日 is not a date/u);
});

test("a statement page without a closing or due date label writes no statement and keeps its rows", async () => {
  const plain = creditCollection((await attachedRun(PAGES)).writes[0]).accounts[0]!;
  for (const label of ["<p>帳單結帳日：2026/09/25</p>", "<p>繳款截止日：2026/10/10</p>"]) {
    const { run, writes } = await attachedRun({ ...PAGES, 1: BILL_SEP.replace(label, "") });
    assert.deepEqual(run.products, [{ typeId: "credit_card", status: "success", itemCount: 1, committedCount: 1 }], label);
    const account = creditCollection(writes[0]).accounts[0]!;
    assert.deepEqual(account.statements, [], label);
    assert.deepEqual(account.purchases, plain.purchases, label);
  }
});

test("a malformed zero-like card amount still fails before write", async () => {
  for (const amount of ["0e0", "0.0.0", "0,0"]) {
    await failsBeforeWrite({ ...PAGES, 0: CURRENT.replace(">230<", `>${amount}<`) }, "source-validation-failed", /malformed-amount.*card row amount/u);
  }
});

test("a missing balance operand fails before write", async () => {
  await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("<p>本期已繳金額：1,000</p>", "") }, "source-validation-failed", /no paid amount/u);
  await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("<p>本期已繳金額：1,000</p>", "<p>已繳款金額：1,000</p>") }, "source-validation-failed", /no paid amount/u);
  await failsBeforeWrite({ ...PAGES, 0: CURRENT.replace("<p>本期未出帳金額：1,530</p>", "") }, "source-validation-failed", /no 未出帳金額/u);
  await failsBeforeWrite({ ...PAGES, 1: BILL_SEP.replace("本期應繳總額：3,000", "應繳：3,000") }, "source-validation-failed", /no 本期應繳總額/u);
  await failsBeforeWrite({ ...PAGES, 1: NO_BILL, 2: NO_BILL }, "source-validation-failed", /no statement page/u);
});

test("an incomplete list fails before write", async () => {
  await failsBeforeWrite({ ...PAGES, 0: CURRENT.replace("</table>", "</table><a href=\"#\">下一頁</a>") }, "source-collection-failed", /incomplete-data.*RANGE=0/u);
  await failsBeforeWrite({ ...PAGES, 2: BILL_AUG.replace("</table>", "</table><a href=\"#\">下一頁</a>") }, "source-collection-failed", /incomplete-data.*RANGE=2/u);
});

test("a statement reply from an undeclared endpoint or with status 500 fails the card as a validation failure", async () => {
  const refused = async (replies: Replies, check: string) => {
    const { run, writes } = await attachedRun(PAGES, null, ["credit_card"], replies);
    assert.equal(writes.length, 0, `${check}: nothing written`);
    assert.deepEqual(run.products, [
      { typeId: "credit_card", status: "failed", itemCount: 0, committedCount: 0, errorCode: "source-validation-failed" },
    ], check);
    assert.ok(run.firstFailure instanceof ProviderResponseCheckError && run.firstFailure.check === check, check);
  };
  await refused({ 2: { url: `${HNCB_NETBANK_ORIGIN}/netbank/servlet/Logout` } }, "response-endpoint");
  await refused({ 2: { url: `https://example.test${HNCB_TRX_DISPATCHER_PATH}` } }, "response-endpoint");
  await refused({ 1: { status: 500 } }, "response-status");
});

test("not_held only on an explicit no-card signal", async () => {
  const message = await attachedRun({ ...PAGES, 0: "<html><body><div>您目前沒有本行信用卡。</div></body></html>" });
  assert.equal(message.run.products[0]?.status, "not_held");
  assert.equal(message.writes.length, 0);
  assert.deepEqual(message.reads, ["0"], "no statement page is read after a no-card notice");

  const dialog = await attachedRun(PAGES, "9001：您尚未持有本行信用卡。");
  assert.equal(dialog.run.products[0]?.status, "not_held");
  assert.equal(dialog.writes.length, 0);

  const offer = await attachedRun({ ...PAGES, 0: "<html><body><div>如您尚未持有本行信用卡，歡迎申辦。</div></body></html>" });
  assert.equal(offer.run.products[0]?.status, "failed", "an application offer is not a no-card notice");

  const empty = await attachedRun({ ...PAGES, 0: NO_BILL });
  assert.equal(empty.run.products[0]?.status, "failed", "an empty current page is not a no-card notice");

  const otherDialog = await attachedRun(PAGES, "系統忙碌中");
  assert.equal(otherDialog.run.products[0]?.status, "failed");
});

test("attachedPreviewProducts [] collects nothing", async () => {
  const { run, writes, reads } = await attachedRun(PAGES, null, []);
  assert.deepEqual(reads, []);
  assert.equal(writes.length, 0);
  assert.deepEqual(run.products, [{ typeId: "credit_card", status: "skipped", itemCount: 0, committedCount: 0, skipReason: "not_selected" }]);
});

/** Attached card collectors whose card page changed, and the outcome the run reports for them. */
const failedCard: PreviewProductCollectors = { credit_card: async () => { throw new PreviewDataRejected("card page changed"); } };
const failedCardOutcome = { typeId: "credit_card", status: "failed", itemCount: 0, committedCount: 0, errorCode: "source-validation-failed" };
/** Attached card collectors over the full card pages: one account written. */
const succeededCard: PreviewProductCollectors = {
  credit_card: () => collectHncbCreditCards(reader(PAGES).read, { now: NOW, reader: READER }),
};
const succeededCardOutcome = { typeId: "credit_card", status: "success", itemCount: 1, committedCount: 1 };

const depositAccount = "123456";
const exportBytes = Buffer.from("synthetic HNCB export", "utf8");
const committedResult = async (items: Parameters<WorkflowFinancialCommitPort["execute"]>[0]) => {
  const received = [];
  for await (const item of items) received.push(item);
  return {
    status: "completed" as const,
    items: received.map((item) => ({
      itemKey: item.itemKey, provider: item.provider, product: item.product, status: "committed" as const,
      admissionSummaries: [], value: null, relationWarnings: [],
    })),
    diagnostics: [], committedCount: received.length, failedCount: 0,
  };
};

/**
 * One HNCB run over a fake deposit source, its Product collection run bound to
 * HNCB_SOURCE as the executor binds it. `cards` selects the attached card
 * product and supplies its collectors; `cardSession` is the attached session check.
 */
function depositRun(options: Readonly<{
  statementTypes?: "deposit"[];
  cards?: () => PreviewProductCollectors;
  cardSession?: () => Promise<void>;
  financialCommit?: WorkflowFinancialCommitPort;
  signal?: AbortSignal;
  downloadFails?: boolean;
}> = {}) {
  const context = {
    signal: options.signal ?? new AbortController().signal,
    now: () => "2026-09-01T04:00:00.000Z",
    text: strictSourceText,
    event: async () => undefined,
    financialCommit: options.financialCommit ?? { execute: committedResult },
    previewWrite: { write: async (input: PreviewWrite) => previewReceipt(input) },
  } as Pick<WorkflowContext, "signal" | "now" | "text" | "event"> as WorkflowContextWith<"financialCommit", "previewWrite">;
  const input = {
    statementTypes: options.statementTypes ?? ["deposit"],
    attachedPreviewProducts: options.cards ? ["credit_card"] : [],
  };
  return runHncbStatements({} as Page, { accountFilters: [] }, withBoundProducts(context, HNCB_SOURCE, input), {
    ...(options.cards
      ? { attached: { collectors: options.cards, ...(options.cardSession ? { assertSession: options.cardSession } : {}) } }
      : {}),
    collectDeposit: async (_page, input, context, product) => await stageHncbDeposit(
      await readHncbDepositSource({
        accounts: async () => [{ value: depositAccount, label: `HNCB ${depositAccount}` }],
        query: async () => ({
          download: async () => {
            if (options.downloadFails) throw new Error("export page changed");
            return {
              account: depositAccount,
              accountId: depositAccount,
              queryPeriod: "2026/08/01-2026/08/31",
              currency: "TWD",
              rows: [["2026/08/02", "09:10:11", "2026/08/03", "TWD", "100", "", "900", "fixture", "", "", ""]],
              filename: "hncb-domestic-deposit-export.xls",
              byteLength: exportBytes.byteLength,
              contentDigest: `sha256:${createHash("sha256").update(exportBytes).digest("base64url")}`,
            };
          },
        }),
      }, input, context, product),
      product,
      async () => hncbCurrentDepositDetailTable([hncbCurrentDepositUnavailableRow(depositAccount)]),
    ),
  });
}

test("an attached card failure leaves the deposit outcome intact", async () => {
  const output = await depositRun({ cards: () => failedCard });
  assert.deepEqual(output.products, [
    { typeId: "deposit", status: "success", itemCount: 1, committedCount: 1 },
    failedCardOutcome,
  ]);
  assert.equal(output.status, "partial");
  assert.deepEqual(output.counts, { sourceCaptureCount: 1, rowCount: 1, itemCount: 1, committedCount: 1, accountCount: 1 });
});

test("a session loss in the card product ends the run and keeps the deposit outcome", async () => {
  await assert.rejects(depositRun({
    cards: () => succeededCard,
    cardSession: async () => { throw new FailureCodeError("authentication-failed"); },
  }), (error: unknown) => {
    assert.ok(error instanceof ProductCollectionInterruptedError);
    assert.equal(error.errorCode, "authentication-failed");
    assert.deepEqual(error.summary.products[0], { typeId: "deposit", status: "success", itemCount: 1, committedCount: 1 });
    assert.equal(error.summary.status, "partial");
    return true;
  });
});

test("a card-only selection fails when the card fails and succeeds without a deposit", async () => {
  await assert.rejects(depositRun({ statementTypes: [], cards: () => failedCard }), /card page changed/u);
  const output = await depositRun({ statementTypes: [], cards: () => succeededCard });
  assert.deepEqual(output.products?.[0], { typeId: "deposit", status: "skipped", itemCount: 0, committedCount: 0, skipReason: "not_selected" });
  assert.equal(output.status, "completed");
  assert.equal(output.counts.accountCount, 1);
});

test("a refused HNCB verified commit names the run collection-scope-changed and skips the attached cards", async () => {
  let attachedRuns = 0;
  await assert.rejects(depositRun({
    cards: () => { attachedRuns += 1; return succeededCard; },
    financialCommit: {
      async execute(items) {
        const result = await committedResult(items);
        return {
          ...result,
          status: "failed",
          items: result.items.map((item) => ({
            itemKey: item.itemKey, provider: item.provider, product: item.product,
            status: "failed" as const, failureKind: "refused" as const, diagnostics: [],
          })),
          committedCount: 0,
          failedCount: result.items.length,
        };
      },
    },
  }), (error: unknown) => {
    assert.ok(error instanceof ProductCollectionInterruptedError);
    assert.equal(error.errorCode, "collection-scope-changed");
    assert.deepEqual(error.summary.products, [
      { typeId: "deposit", status: "failed", itemCount: 1, committedCount: 0, errorCode: "collection-scope-changed" },
    ]);
    return true;
  });
  assert.equal(attachedRuns, 0);
});

test("a recoverable HNCB verified failure still collects the attached cards", async () => {
  let commits = 0;
  const output = await depositRun({
    downloadFails: true,
    cards: () => succeededCard,
    financialCommit: { execute: async (items) => { commits += 1; return await committedResult(items); } },
  });
  assert.equal(commits, 0);
  assert.equal(output.status, "partial");
  const cardRows = previewReceipt((await attachedRun(PAGES)).writes[0]!).transactions;
  assert.equal(output.counts.rowCount, cardRows, "only the attached card's transactions count; the failed deposit adds none");
  assert.deepEqual(output.products, [
    // ADR 0106: the export read throws outside any check of its reply, so it is a collection failure.
    { typeId: "deposit", status: "failed", itemCount: 0, committedCount: 0, errorCode: "source-collection-failed" },
    succeededCardOutcome,
  ]);
});

test("the input accepts a card-only selection and refuses an empty one", async () => {
  const context = {
    signal: new AbortController().signal,
    financialCommit: { execute: async () => { throw new Error("no commit"); } },
    event: async () => undefined,
    browser: { withPage: async () => { throw new Error("page opened"); } },
  } as unknown as WorkflowContextWith<"financialCommit">;
  const credentials = { hncb_user_id: "synthetic-user", hncb_account: "synthetic-account", hncb_password: "synthetic-password" };
  const run = (input: unknown) => runVerifiedEntry(HNCB_SOURCE, hncbWorkflow, withBoundProducts(context, HNCB_SOURCE, input), input);
  await assert.rejects(run({ credentials, statementTypes: [], attachedPreviewProducts: ["credit_card"] }), /page opened/u);
  await assert.rejects(
    run({ credentials, statementTypes: [], attachedPreviewProducts: [] }),
    (error: unknown) => error instanceof FailureCodeError && error.errorCode === "collection-scope-changed",
  );
});

test("HNCB cancellation after verified collection keeps actual commit-item counts", async () => {
  const controller = new AbortController();
  await assert.rejects(depositRun({
    signal: controller.signal,
    // Cancelled as the attached products start, before the card is attempted.
    cards: () => {
      controller.abort();
      return succeededCard;
    },
  }), (error: unknown) => {
    assert.ok(error instanceof ProductCollectionInterruptedError);
    assert.equal(error.errorCode, "cancelled");
    assert.equal(error.summary.sourceCaptureCount, 1);
    assert.equal(error.summary.rowCount, 1);
    assert.equal(error.summary.committedCount, 1);
    assert.equal(error.summary.products[1]?.skipReason, "not_attempted");
    return true;
  });
});
