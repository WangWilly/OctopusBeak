import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { readPGliteCashFlow, type CashFlowAccount, type CashFlowExclusion } from "./cash-flow.ts";
import { readCashFlowSearchMatches } from "./cash-flow-search.ts";
import { applyPgliteCashFlowTransferSchema } from "./cash-flow-transfer.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { applyPgliteManualAssetsSchema } from "./manual-assets.ts";
import { applyPGlitePreviewVisibility, applyPglitePreviewFinancialDataSchema, createPGlitePreviewFinancialData } from "./preview-financial-data.ts";
import { applyPGliteFinancialPageAction } from "./spending-command.ts";
import { createSpendingCategoryFixture, type SpendingCategoryFixture } from "./spending-test-fixture.ts";
import type { FinancialPageActionRequest } from "../../lib/financial/page-actions.ts";

const OCTOBER = { startDate: "2026-10-01", endDate: "2026-10-31" } as const;
// Synthetic account numbers; the fixture stores an account's key as its number.
const FUBON_ACCOUNT = "12345678901234";
const SINOPAC_ACCOUNT = "98765432109876";
const FUBON_DEPOSIT = { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" } as const;
const SINOPAC_DEPOSIT = { namespace: "sinopac", stream: "domestic-deposit", accountType: "depository", institutionKey: "sinopac" } as const;
const CATHAY_DEPOSIT = { namespace: "cathay", stream: "domestic-deposit", accountType: "depository", institutionKey: "cathay" } as const;
const MAICOIN = { namespace: "maicoin", stream: "investment", accountType: "investment" } as const;

async function withFixture(run: (fixture: SpendingCategoryFixture) => Promise<void>) {
  const fixture = await createSpendingCategoryFixture();
  try {
    await applyPgliteManualAssetsSchema(fixture.store);
    await applyPgliteCashFlowTransferSchema(fixture.store);
    await applyPglitePreviewFinancialDataSchema(fixture.store);
    await run(fixture);
  } finally {
    await fixture.close();
  }
}

/** A Credit Card Billing Statement on the fixture's Fubon card, for the cycle ending 2026-09-20. */
async function addCardStatement(fixture: SpendingCategoryFixture, statement: Readonly<{ issueDate: string; dueDate: string; total: string; minimum: string }>) {
  const [card] = (await fixture.store.query<{ account_id: Uint8Array; capture_id: Uint8Array }>(
    `SELECT account.account_id, capture.capture_id
       FROM financial_accounts account, source_captures capture
      WHERE account.stream = 'credit-card' AND capture.capture_key = 'fixture-bank'`,
  )).rows;
  const statementId = randomBytes(16);
  await fixture.store.query(
    "INSERT INTO canonical_credit_card_statements(statement_id, integration_namespace, account_id, statement_key) VALUES ($1, 'fubon', $2, '2026-09')",
    [statementId, card!.account_id],
  );
  await fixture.store.query(
    `INSERT INTO canonical_credit_card_statement_revisions(
       statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
       cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
       minimum_coefficient, minimum_scale, evidence_source_record_key
     ) VALUES ($1, $2, '2026-09:1', 1, $3, '2026-08-21', '2026-09-20', $4, $5, 'TWD', $6, 0, $7, 0, 'fixture-statement')`,
    [randomBytes(16), statementId, card!.capture_id, statement.issueDate, statement.dueDate, statement.total, statement.minimum],
  );
}

/** A visible Preview statement on a synthetic Hua Nan card, closing 2026-09-25. */
async function addPreviewStatement(fixture: SpendingCategoryFixture) {
  await applyPGlitePreviewVisibility(fixture.store, { visible: [{ sourceId: "hncb", product: "credit_card" }] });
  await createPGlitePreviewFinancialData(fixture.store).write({
    sourceId: "hncb",
    institution: "hncb",
    product: "credit_card",
    collection: {
      collectedAt: "2026-10-01T00:00:00.000Z",
      accounts: [{
        sourceAccountKey: "card", displayLabel: "Preview card", currency: "TWD", creditLimit: null,
        cards: [], balances: [], purchases: [],
        statements: [{
          statementKey: "2026-09", billingPeriod: "2026-09", cycleStart: null, cycleEnd: null, closingDate: "2026-09-25",
          dueDate: "2026-10-10", currency: "TWD", amount: "4321", minimumPayment: "432", paidAmount: null, paid: null, noPaymentNeeded: null,
        }],
      }],
    },
  });
}

async function confirmTransfer(fixture: SpendingCategoryFixture, outflowTransactionId: string, inflowTransactionId: string) {
  const request = {
    action: "confirm", kind: "transfer_confirm", outflowTransactionId, inflowTransactionId, dataVersion: await readKnowledgePoint(fixture.store),
  } as FinancialPageActionRequest;
  const result = await applyPGliteFinancialPageAction(fixture.store, request as Exclude<FinancialPageActionRequest, Readonly<{ kind: "strong" }>>);
  assert.equal(result.status, "committed");
}

const deposit = (institutionKey: string, mask: string): Omit<CashFlowAccount, "id"> =>
  ({ source: "canonical", institutionKey, stream: "domestic-deposit", mask, name: null });

/** An exclusion with each named account's id left out, which the fixture assigns. */
function withoutAccountIds(exclusion: CashFlowExclusion | null | undefined): unknown {
  if (exclusion?.cause === "transfer-link") {
    const { id: _id, ...counterpart } = exclusion.counterpart;
    return { ...exclusion, counterpart };
  }
  if (exclusion?.cause === "kind" && (exclusion.evidence.basis === "account-number" || exclusion.evidence.basis === "account-number-counterpart")) {
    const { id: _id, ...account } = exclusion.evidence.account;
    return { ...exclusion, evidence: { ...exclusion.evidence, account } };
  }
  return exclusion;
}

test("the evidence line shows the bank text that proved the Kind (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const cathay = (description: string) =>
      fixture.addTransaction({ amount: "600", direction: "outflow", date: "2026-10-08", description, account: "cathay-twd", accountStream: CATHAY_DEPOSIT });
    const fubon = (description: string) =>
      fixture.addTransaction({ amount: "700", direction: "outflow", date: "2026-10-09", description, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const ledgerLabel = await cathay("跨行提款");
    const cathayWords = await cathay("CREDIT CARD AUTOPAY");
    const cardBill = await fubon("行動繳費·台新信用卡款");
    const loanLabel = await fubon("放款繳款 · 房貸");
    const subscription = await fixture.addTransaction({
      amount: "3000", direction: "outflow", date: "2026-10-10",
      description: "轉帳支取 · 1234567890123456 YT01 FS12345678 約定申購 12345 174 FISB",
      account: "yuanta-twd", accountStream: { namespace: "yuanta", stream: "domestic-deposit", accountType: "depository", institutionKey: "yuanta-bank" },
    });
    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const exclusionOf = (id: string) => report.transactions.find((row) => row.transactionId === id)?.details.exclusion;
    assert.deepEqual(exclusionOf(cardBill), { cause: "kind", evidence: { basis: "bank-description", description: "行動繳費·台新信用卡款" } },
      "Fubon's card-bill rule reads the whole line, not its 行動繳費 label");
    assert.deepEqual(exclusionOf(subscription), {
      cause: "kind", evidence: { basis: "bank-description", description: "轉帳支取 · ****3456 YT01 FS****5678 約定申購 12345 174 FISB" },
    }, "Yuanta's subscription rule reads the whole line, and no full account number is shown");
    assert.deepEqual(exclusionOf(loanLabel), { cause: "kind", evidence: { basis: "bank-label", label: "放款繳款" } },
      "a label rule shows its label alone");
    assert.deepEqual(exclusionOf(ledgerLabel), { cause: "kind", evidence: { basis: "bank-label", label: "跨行提款" } },
      "a Cathay passbook label is the bank's label");
    assert.deepEqual(exclusionOf(cathayWords), { cause: "kind", evidence: { basis: "description-words" } },
      "a Cathay keyword match is words, not a label");
  });
});

test("every row a total leaves out names why in its details, and a counted row names nothing (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    await addCardStatement(fixture, { issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    await addPreviewStatement(fixture);
    const add = fixture.addTransaction;
    const statementTotal = await add({ amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", account: "cathay-twd", accountStream: CATHAY_DEPOSIT });
    const statementMinimum = await add({ amount: "1235", direction: "outflow", date: "2026-10-04", description: "網銀轉帳", account: "cathay-twd", accountStream: CATHAY_DEPOSIT });
    const previewMinimum = await add({ amount: "432", direction: "outflow", date: "2026-10-05", description: "網銀支出 · 備註", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const exchange = await add({ amount: "3000", direction: "outflow", date: "2026-10-06", description: "手機換匯 · USD", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const ownWords = await add({ amount: "2500", direction: "outflow", date: "2026-10-07", description: "網銀轉出 · 本人帳戶", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const counterpart = await add({ amount: "5000", direction: "inflow", date: "2026-10-12", description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT });
    const naming = await add({ amount: "5000", direction: "outflow", date: "2026-10-10", description: `網銀支出 · ${SINOPAC_ACCOUNT}`, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const opaqueOut = await add({ amount: "7000", direction: "outflow", date: "2026-10-15", description: "網銀支出 · 備註", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const opaqueIn = await add({ amount: "7000", direction: "inflow", date: "2026-10-16", description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT });
    const investment = await add({ amount: "800", direction: "outflow", date: "2026-10-17", account: "exchange", accountStream: MAICOIN, event: { investment: "buy" } });
    const unprovenRefund = await add({ amount: "300", direction: "inflow", date: "2026-10-18" });
    const purchase = await add({ amount: "100", direction: "outflow", date: "2026-10-19" });
    await confirmTransfer(fixture, opaqueOut, opaqueIn);

    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const exclusionOf = (id: string) => withoutAccountIds(report.transactions.find((row) => row.transactionId === id)?.details.exclusion);
    const fubon = deposit("fubon", "1234");
    const sinopac = deposit("sinopac", "9876");
    assert.deepEqual(exclusionOf(statementTotal), {
      cause: "kind", evidence: { basis: "statement-figure", institutionKey: "fubon", month: "2026-09", figure: "total", preview: false },
    });
    assert.deepEqual(exclusionOf(statementMinimum), {
      cause: "kind", evidence: { basis: "statement-figure", institutionKey: "fubon", month: "2026-09", figure: "minimum", preview: false },
    });
    assert.deepEqual(exclusionOf(previewMinimum), {
      cause: "kind", evidence: { basis: "statement-figure", institutionKey: "hncb", month: "2026-09", figure: "minimum", preview: true },
    });
    assert.deepEqual(exclusionOf(exchange), { cause: "kind", evidence: { basis: "bank-label", label: "手機換匯" } });
    assert.deepEqual(exclusionOf(ownWords), { cause: "kind", evidence: { basis: "description-words" } },
      "a keyword rule names no label");
    assert.deepEqual(exclusionOf(naming), { cause: "kind", evidence: { basis: "account-number", account: sinopac } });
    assert.deepEqual(exclusionOf(counterpart), { cause: "kind", evidence: { basis: "account-number-counterpart", account: fubon } });
    assert.deepEqual(exclusionOf(opaqueOut), { cause: "transfer-link", origin: "confirmed", counterpart: deposit("sinopac", "9876") });
    assert.deepEqual(exclusionOf(opaqueIn), { cause: "transfer-link", origin: "confirmed", counterpart: fubon });
    assert.deepEqual(exclusionOf(investment), { cause: "investment-account" });
    assert.deepEqual(exclusionOf(unprovenRefund), { cause: "unproven-refund" });
    assert.equal(exclusionOf(purchase), null, "a counted row");

    const totalsOnly = await readPGliteCashFlow(fixture.store, OCTOBER, { details: false });
    assert.ok(totalsOnly.transactions.every((row) => row.details.exclusion === null), "a read without details names no exclusion");

    const found = await readCashFlowSearchMatches(fixture.store, await fixture.knowledgeAt(), "網銀");
    const searched = [statementTotal, statementMinimum, previewMinimum, naming, counterpart, opaqueOut, opaqueIn]
      .map((id) => withoutAccountIds(found.find((row) => row.transactionId === id)?.details.exclusion));
    assert.deepEqual(searched, [statementTotal, statementMinimum, previewMinimum, naming, counterpart, opaqueOut, opaqueIn].map(exclusionOf),
      "a search row names the same evidence as the period's row");
  });
});
