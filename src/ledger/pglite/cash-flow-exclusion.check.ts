import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { readPGliteCashFlow, type CashFlowAccount, type CashFlowExclusion, type CashFlowReport } from "./cash-flow.ts";
import { applyManual, createManualAsset } from "./financial-pages.fixtures.ts";
import { refreshPGliteCurrentProjectionInTransaction } from "./projection.ts";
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

test("a Kind that leaves a row out names its own evidence on a confirmed link, and the counted side it pairs with names the link (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const exchange = await fixture.addTransaction({ amount: "3000", direction: "outflow", date: "2026-10-06", description: "手機換匯 · USD", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const received = await fixture.addTransaction({ amount: "3000", direction: "inflow", date: "2026-10-07", description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT });
    await confirmTransfer(fixture, exchange, received);
    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const exclusionOf = (id: string) => withoutAccountIds(report.transactions.find((row) => row.transactionId === id)?.details.exclusion);
    assert.deepEqual(exclusionOf(exchange), { cause: "kind", evidence: { basis: "bank-label", label: "手機換匯" } }, "the Kind decided first");
    assert.deepEqual(exclusionOf(received), { cause: "transfer-link", origin: "confirmed", counterpart: deposit("fubon", "1234") });
  });
});

test("an unresolved row says whether its Kind decides neither direction or contradicts its own (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const noKind = await fixture.addTransaction({ amount: "600", direction: "inflow", date: "2026-10-08", description: "跨行提款", account: "cathay-twd", accountStream: CATHAY_DEPOSIT });
    const inboundFee = await fixture.addTransaction({ amount: "15", direction: "inflow", date: "2026-10-08", description: "跨行手續費", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const rowOf = (id: string) => report.transactions.find((row) => row.transactionId === id);
    assert.deepEqual([rowOf(noKind)?.kind, rowOf(noKind)?.details.exclusion], [null, { cause: "kind-undecided" }],
      "a Cathay withdrawal label on an inflow gives no Kind");
    assert.deepEqual([rowOf(inboundFee)?.kind?.code, rowOf(inboundFee)?.details.exclusion], ["fee.bank", { cause: "kind-against-direction" }],
      "a fee counts only as an outflow");
  });
});

/** Point a row's stored Kind evidence at something the ledger does not hold. */
async function rewriteEvidenceValue(fixture: SpendingCategoryFixture, transactionId: string, sourceValue: string) {
  await fixture.store.query(
    `UPDATE enrichment_run_outputs output SET source_value_text = $2
       FROM current_transaction_enrichment enrichment
      WHERE enrichment.transaction_id = $1 AND enrichment.field_name = 'kind' AND output.assertion_id = enrichment.assertion_id`,
    [idBytes(transactionId), sourceValue],
  );
}

const idBytes = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex");

test("evidence naming a Statement, a Preview statement or an account the ledger no longer holds reads as unrecorded (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    await addCardStatement(fixture, { issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    await addPreviewStatement(fixture);
    const statement = await fixture.addTransaction({ amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", account: "cathay-twd", accountStream: CATHAY_DEPOSIT });
    const preview = await fixture.addTransaction({ amount: "432", direction: "outflow", date: "2026-10-05", description: "網銀支出 · 備註", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const counterpart = await fixture.addTransaction({ amount: "5000", direction: "inflow", date: "2026-10-12", description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT });
    const naming = await fixture.addTransaction({ amount: "5000", direction: "outflow", date: "2026-10-10", description: `網銀支出 · ${SINOPAC_ACCOUNT}`, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const before = await readPGliteCashFlow(fixture.store, OCTOBER);
    const previewValue = (await fixture.store.query<{ source_value_text: string }>(
      `SELECT output.source_value_text FROM enrichment_run_outputs output
         JOIN current_transaction_enrichment enrichment ON output.assertion_id = enrichment.assertion_id
        WHERE enrichment.transaction_id = $1 AND enrichment.field_name = 'kind'`, [idBytes(preview)])).rows[0]!.source_value_text;
    await rewriteEvidenceValue(fixture, statement, randomUUID());
    await rewriteEvidenceValue(fixture, preview, `${previewValue.split("/")[0]}/1999-01`);
    await rewriteEvidenceValue(fixture, naming, randomUUID());
    await rewriteEvidenceValue(fixture, counterpart, randomUUID());
    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const basisOf = (read: CashFlowReport, id: string) => {
      const exclusion = read.transactions.find((row) => row.transactionId === id)?.details.exclusion;
      return exclusion?.cause === "kind" ? exclusion.evidence.basis : exclusion?.cause;
    };
    const ids = [statement, preview, naming, counterpart];
    assert.deepEqual(ids.map((id) => basisOf(before, id)), ["statement-figure", "statement-figure", "account-number", "account-number-counterpart"]);
    assert.deepEqual(ids.map((id) => basisOf(report, id)), ["unrecorded", "unrecorded", "unrecorded", "unrecorded"]);
  });
});

const FUBON_LOAN = { namespace: "fubon", stream: "loan", accountType: "loan" } as const;

/** A loan repayment relation that names a deposit debit and a loan row, refreshed as its resolver commits it. */
async function relateLoanRepayment(fixture: SpendingCategoryFixture, depositId: string, loanId: string) {
  await fixture.store.transaction(async (transaction) => {
    const latest = (await transaction.query<{ commit_id: Uint8Array; commit_sequence: number }>(
      "SELECT commit_id, commit_sequence FROM canonical_commits ORDER BY commit_sequence DESC LIMIT 1")).rows[0]!;
    const [relationId, resolutionId] = [idBytes(randomUUID()), idBytes(randomUUID())];
    await transaction.query(
      `INSERT INTO loan_repayment_resolution_runs(resolution_id, resolution_key, source_connection_id, resolver_version, coverage_state, outcome, observed_at, commit_id)
       SELECT $1, 'fixture-resolution', account.source_connection_id, 'fixture', 'complete', 'changed', '2026-10-22T00:00:00Z', $2
         FROM financial_transactions financial JOIN financial_accounts account ON account.account_id = financial.account_id
        WHERE financial.transaction_id = $3`,
      [resolutionId, latest.commit_id, idBytes(depositId)]);
    await transaction.query(
      `INSERT INTO transaction_relations(relation_id, account_id, source_connection_id, identity_epoch_id, commit_id, relation_key, relation_kind,
         from_account_id, to_account_id, from_source_record_key, to_source_record_key, from_transaction_id, to_transaction_id,
         from_direction, to_direction, evidence_source_record_key, evidence_relation_id, evidence_contract_version)
       SELECT $1, deposit.account_id, account.source_connection_id, account.identity_epoch_id, $2, 'fixture-relation', 'transfer_counterpart',
              deposit.account_id, loan.account_id, 'deposit', 'loan', deposit.transaction_id, loan.transaction_id,
              'outflow', 'inflow', 'deposit', 'fixture', 'fixture'
         FROM financial_transactions deposit
         JOIN financial_accounts account ON account.account_id = deposit.account_id
         JOIN financial_transactions loan ON loan.transaction_id = $4
        WHERE deposit.transaction_id = $3`,
      [relationId, latest.commit_id, idBytes(depositId), idBytes(loanId)]);
    await transaction.query(
      `INSERT INTO loan_repayment_relation_events(event_id, resolution_id, relation_id, event_kind, support_kind, support_key, evidence_json, commit_id)
       VALUES ($1, $2, $3, 'observed', 'verified-repayment-destination', 'fixture', '{}', $4)`,
      [idBytes(randomUUID()), resolutionId, relationId, latest.commit_id]);
    await refreshPGliteCurrentProjectionInTransaction(transaction, {
      commitId: latest.commit_id, cutoffSequence: Number(latest.commit_sequence), transactionIds: [idBytes(depositId)],
    });
  });
}

/** An investment funding relation that names a deposit outflow as the cash an investment account received. */
async function relateInvestmentFunding(fixture: SpendingCategoryFixture, depositId: string, investmentRowId: string) {
  await fixture.store.transaction(async (transaction) => {
    const latest = (await transaction.query<{ commit_id: Uint8Array; commit_sequence: number }>(
      "SELECT commit_id, commit_sequence FROM canonical_commits ORDER BY commit_sequence DESC LIMIT 1")).rows[0]!;
    const relationId = idBytes(randomUUID());
    await transaction.query(
      `INSERT INTO investment_funding_relations(relation_id, relation_key, settlement_group_key, investment_account_id, funding_account_id,
         funding_transaction_id, funding_source_record_id, settlement_effective_on, settlement_model, coefficient, scale, currency, direction,
         source_linkage_key, evidence_contract_version, created_commit_id)
       SELECT $1, 'fixture-funding', 'fixture-group', investment.account_id, deposit.account_id, deposit.transaction_id, revision.source_record_id,
              revision.effective_on, 'single-transaction', revision.amount_coefficient, revision.amount_scale, revision.currency, 'outflow',
              'fixture', 'fixture', $2
         FROM financial_transactions deposit
         JOIN current_transactions current_row ON current_row.transaction_id = deposit.transaction_id
         JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
         JOIN financial_transactions investment ON investment.transaction_id = $4
        WHERE deposit.transaction_id = $3`,
      [relationId, latest.commit_id, idBytes(depositId), idBytes(investmentRowId)]);
    await transaction.query(
      `INSERT INTO investment_funding_relation_events(event_id, relation_id, event_kind, reason, commit_id, recorded_at_utc_us)
       VALUES ($1, $2, 'observed', 'fixture', $3, 1)`,
      [idBytes(randomUUID()), relationId, latest.commit_id]);
    await refreshPGliteCurrentProjectionInTransaction(transaction, {
      commitId: latest.commit_id, cutoffSequence: Number(latest.commit_sequence), transactionIds: [idBytes(depositId)],
    });
  });
}

test("a Manual Account transfer, unvalued MAX income, a loan event and loan and investment relations each name why (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const loanInterest = await fixture.addTransaction({ amount: "800", direction: "inflow", date: "2026-10-21", account: "mortgage", accountStream: FUBON_LOAN, event: { loan: "interest" } });
    const loanPayment = await fixture.addTransaction({ amount: "9000", direction: "inflow", date: "2026-10-21", account: "mortgage", accountStream: FUBON_LOAN, event: { loan: "payment" } });
    const repayment = await fixture.addTransaction({ amount: "800", direction: "outflow", date: "2026-10-21", description: "扣繳利息", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const buy = await fixture.addTransaction({ amount: "4000", direction: "outflow", date: "2026-10-22", account: "exchange", accountStream: MAICOIN, event: { investment: "buy" } });
    const funding = await fixture.addTransaction({ amount: "4000", direction: "outflow", date: "2026-10-22", description: "網銀支出 · 備註", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
    const reward = await fixture.addTransaction({
      amount: "0", direction: "inflow", date: "2026-10-23", account: "max", accountStream: MAICOIN,
      event: { investment: "corporate_action_in", coin: "USDT", quantity: "3", rowType: "reward", valueTwd: null },
    });
    await relateLoanRepayment(fixture, repayment, loanInterest);
    await relateInvestmentFunding(fixture, funding, buy);
    const { assetId: wallet } = await applyManual(fixture.store, createManualAsset("cash", "Wallet", "TWD", "2026-10-01", "500", "counted"));
    const { assetId: jar } = await applyManual(fixture.store, createManualAsset("cash", "Jar", "TWD", "2026-10-01", "100", "counted"));
    await applyManual(fixture.store, { kind: "addTransaction", accountId: wallet!, transaction: {
      kind: "transfer", direction: "out", counterpartAccountId: jar, occurredOn: "2026-10-08", amount: "1000", note: null,
    } });

    const report = await readPGliteCashFlow(fixture.store, OCTOBER);
    const exclusionOf = (id: string) => report.transactions.find((row) => row.transactionId === id)?.details.exclusion;
    assert.deepEqual(exclusionOf(loanPayment), { cause: "kind", evidence: { basis: "loan-event" } });
    assert.deepEqual(exclusionOf(repayment), { cause: "kind", evidence: { basis: "loan-repayment" } });
    assert.deepEqual(exclusionOf(funding), { cause: "kind", evidence: { basis: "investment-funding", direction: "outflow" } });
    assert.deepEqual(exclusionOf(reward), { cause: "income-unvalued" });
    const manual = report.transactions.filter((row) => row.source === "manual");
    assert.ok(manual.length > 0, "the manual transfer is read");
    assert.deepEqual(manual.map((row) => row.details.exclusion), manual.map(() => ({ cause: "manual-transfer" })));
  });
});
