import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { readPGliteCashFlow } from "./cash-flow.ts";
import { applyPgliteCashFlowTransferSchema } from "./cash-flow-transfer.ts";
import { resetPGliteCanonicalStore } from "./canonical-reset.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { applyPgliteManualAssetsSchema } from "./manual-assets.ts";
import { applyPgliteMatchEvidenceRejectionSchema, type MatchKind } from "./match-evidence-rejection.ts";
import { applyPGlitePreviewVisibility, applyPglitePreviewFinancialDataSchema, createPGlitePreviewFinancialData } from "./preview-financial-data.ts";
import { refreshPGliteCurrentProjectionInTransaction } from "./projection.ts";
import { queryCurrentSpending } from "./purchase-report.ts";
import { applyPGliteFinancialPageAction } from "./spending-command.ts";
import { createSpendingCategoryFixture, type SpendingCategoryFixture } from "./spending-test-fixture.ts";
import type { FinancialPageActionResult } from "../../lib/financial/page-actions.ts";

const OCTOBER = { startDate: "2026-10-01", endDate: "2026-10-31" } as const;
// Synthetic account numbers; the fixture stores an account's key as its number.
const FUBON_ACCOUNT = "12345678901234";
const SINOPAC_ACCOUNT = "98765432109876";
const FUBON_DEPOSIT = { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" } as const;
const SINOPAC_DEPOSIT = { namespace: "sinopac", stream: "domestic-deposit", accountType: "depository", institutionKey: "sinopac" } as const;

async function withFixture(run: (fixture: SpendingCategoryFixture) => Promise<void>) {
  const fixture = await createSpendingCategoryFixture();
  try {
    await applyPgliteManualAssetsSchema(fixture.store);
    await applyPgliteCashFlowTransferSchema(fixture.store);
    await applyPglitePreviewFinancialDataSchema(fixture.store);
    await applyPgliteMatchEvidenceRejectionSchema(fixture.store);
    await run(fixture);
  } finally {
    await fixture.close();
  }
}

/** A Credit Card Billing Statement on the fixture's Fubon card: 12345 due, 1235 minimum, issued 2026-09-25, due 2026-10-10. */
async function addCardStatement(fixture: SpendingCategoryFixture) {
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
     ) VALUES ($1, $2, '2026-09:1', 1, $3, '2026-08-21', '2026-09-20', '2026-09-25', '2026-10-10', 'TWD', '12345', 0, '1235', 0, 'fixture-statement')`,
    [randomBytes(16), statementId, card!.capture_id],
  );
}

/** A visible Preview statement on a synthetic Hua Nan card: 4321 due, closing 2026-09-25, due 2026-10-10. */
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

const fubonOutflow = (fixture: SpendingCategoryFixture, amount: string, date: string, description: string) =>
  fixture.addTransaction({ amount, direction: "outflow", date, description, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });
const sinopacInflow = (fixture: SpendingCategoryFixture, date: string) =>
  fixture.addTransaction({ amount: "5000", direction: "inflow", date, description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT });

/** Reject or withdraw one match at the current data version, as the transaction detail does. */
async function decide(fixture: SpendingCategoryFixture, decision: "reject" | "withdraw", transactionId: string, matchKind: MatchKind): Promise<FinancialPageActionResult> {
  const dataVersion = await readKnowledgePoint(fixture.store);
  return applyPGliteFinancialPageAction(fixture.store, decision === "reject"
    ? { action: "reject", kind: "match_reject", transactionId, matchKind, dataVersion }
    : { action: "withdraw", kind: "match_withdraw", transactionId, matchKind, dataVersion });
}

/** Each row's current Kind and the evidence kind its enrichment recorded. */
async function kindOf(fixture: SpendingCategoryFixture, id: string): Promise<readonly [string | undefined, string | undefined]> {
  const row = (await fixture.store.query<{ value_text: string; provenance_json: string }>(
    `SELECT current.value_text, output.provenance_json
       FROM current_transaction_enrichment current
       JOIN enrichment_run_outputs output ON output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.transaction_id = $1`,
    [Buffer.from(id.replaceAll("-", ""), "hex")],
  )).rows[0];
  return [row?.value_text, row && JSON.parse(row.provenance_json).evidenceKind];
}

async function rowOf(fixture: SpendingCategoryFixture, id: string) {
  const row = (await readPGliteCashFlow(fixture.store, OCTOBER)).transactions.find((entry) => entry.transactionId === id);
  assert.ok(row, "the row is in October");
  return row;
}

async function purchases(fixture: SpendingCategoryFixture): Promise<readonly (string | undefined)[]> {
  return (await queryCurrentSpending(fixture.store)).purchaseReport.records.map((record) => record.transaction?.transactionId);
}

test("a rejected Statement match counts its deposit outflow again, through a re-sync, until the rejection is withdrawn (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    await addCardStatement(fixture);
    await addPreviewStatement(fixture);
    const rent = await fubonOutflow(fixture, "12345", "2026-10-03", "網銀支出 · 備註");
    const previewPaid = await fubonOutflow(fixture, "4321", "2026-10-04", "網銀支出 · 備註");

    const before = await rowOf(fixture, rent);
    assert.deepEqual(await kindOf(fixture, rent), ["payment.credit_card", "credit-card-statement-relation"]);
    assert.deepEqual(before.cashFlow, { class: "not_counted", reason: "card_payment" });
    assert.equal(before.details.exclusion?.cause === "kind" && before.details.exclusion.evidence.basis, "statement-figure");
    assert.deepEqual(before.details.edit?.rejections, []);
    assert.ok(!(await purchases(fixture)).includes(rent), "a card bill payment is no Spending purchase");

    const rejected = await decide(fixture, "reject", rent, "statement-figure");
    assert.deepEqual(await kindOf(fixture, rent), ["purchase", "bank-rule"], "the direction fallback, as if no Statement matched");
    assert.deepEqual(rejected.subject, { invoiceIds: [], transactionIds: [rent] });
    assert.deepEqual(rejected.summaryDelta.before, [], "Spending listed nothing for it before");
    assert.deepEqual(rejected.summaryDelta.after.map((line) => [line.date, line.amount]),
      [["2026-10-03", { currency: "TWD", coefficient: "12345", scale: 0 }]], "Spending's summary gains the outflow");
    assert.deepEqual(rejected.affectedRecords.map((record) => record.transaction?.transactionId), [rent]);
    const counted = await rowOf(fixture, rent);
    assert.equal(counted.cashFlow.class, "outflow", "Cash flow counts it");
    assert.equal(counted.details.exclusion, null);
    assert.deepEqual(counted.details.edit?.rejections, ["statement-figure"], "a counted row still offers the withdrawal");
    assert.ok((await purchases(fixture)).includes(rent), "Spending lists it");
    assert.deepEqual(await kindOf(fixture, previewPaid), ["payment.credit_card", "preview-credit-card-statement-relation"],
      "a rejection holds for its own transaction only");

    await fixture.reviseTransaction(rent, { amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀支出 · 備註", accountStream: FUBON_DEPOSIT });
    assert.deepEqual(await kindOf(fixture, rent), ["purchase", "bank-rule"], "a re-sync of the same transaction keeps the rejection");
    await fixture.store.transaction(async (transaction) => {
      const latest = await readKnowledgePoint(transaction);
      const commit = (await transaction.query<{ commit_id: Uint8Array }>("SELECT commit_id FROM canonical_commits WHERE commit_sequence = $1", [latest])).rows[0]!;
      await refreshPGliteCurrentProjectionInTransaction(transaction, { commitId: commit.commit_id, cutoffSequence: latest, refreshEnrichmentAll: true });
    });
    assert.deepEqual(await kindOf(fixture, rent), ["purchase", "bank-rule"], "so does re-deriving every Kind");

    await decide(fixture, "withdraw", rent, "statement-figure");
    assert.deepEqual(await kindOf(fixture, rent), ["payment.credit_card", "credit-card-statement-relation"]);
    const restored = await rowOf(fixture, rent);
    assert.deepEqual(restored.cashFlow, { class: "not_counted", reason: "card_payment" }, "withdrawn, the match applies again");
    assert.deepEqual(restored.details.edit?.rejections, []);
    assert.ok(!(await purchases(fixture)).includes(rent));

    await decide(fixture, "reject", previewPaid, "statement-figure");
    assert.deepEqual(await kindOf(fixture, previewPaid), ["purchase", "bank-rule"], "a Preview statement match is rejected the same way");

    await resetPGliteCanonicalStore(fixture.store);
    assert.equal((await fixture.store.query("SELECT 1 FROM kind_evidence_rejection_events")).rows.length, 0,
      "a Canonical Reset empties the rejections with the transactions they name");
  });
});

test("rejecting an own-account number match on the naming row returns both rows to their own Kinds (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const inflow = await sinopacInflow(fixture, "2026-10-12");
    const outflow = await fubonOutflow(fixture, "5000", "2026-10-10", `網銀支出 · ${SINOPAC_ACCOUNT}`);
    assert.deepEqual(await kindOf(fixture, outflow), ["transfer.internal", "own-account-number"]);
    assert.deepEqual(await kindOf(fixture, inflow), ["transfer.internal", "own-account-number-counterpart"]);

    await decide(fixture, "reject", outflow, "account-number");
    assert.deepEqual([await kindOf(fixture, outflow), await kindOf(fixture, inflow)],
      [["purchase", "bank-rule"], ["receipt", "bank-rule"]], "the naming row and the counterpart it chose");
    assert.deepEqual([(await rowOf(fixture, outflow)).cashFlow.class, (await rowOf(fixture, inflow)).cashFlow.class], ["outflow", "inflow"]);
    assert.deepEqual((await rowOf(fixture, inflow)).details.edit?.rejections, [], "only the naming row carries the rejection");

    await decide(fixture, "withdraw", outflow, "account-number");
    assert.deepEqual([await kindOf(fixture, outflow), await kindOf(fixture, inflow)],
      [["transfer.internal", "own-account-number"], ["transfer.internal", "own-account-number-counterpart"]]);
  });
});

test("rejecting the counterpart a number match chose returns that row alone, and no later refresh chooses it again (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const inflow = await sinopacInflow(fixture, "2026-10-12");
    const outflow = await fubonOutflow(fixture, "5000", "2026-10-10", `網銀支出 · ${SINOPAC_ACCOUNT}`);

    await decide(fixture, "reject", inflow, "account-number-counterpart");
    assert.deepEqual([await kindOf(fixture, outflow), await kindOf(fixture, inflow)],
      [["transfer.internal", "own-account-number"], ["receipt", "bank-rule"]], "the row carrying the number stays as it is");
    assert.deepEqual((await rowOf(fixture, inflow)).cashFlow.class, "inflow");

    await fixture.reviseTransaction(outflow, {
      amount: "5000", direction: "outflow", date: "2026-10-10", description: `網銀支出 · ${SINOPAC_ACCOUNT}`, accountStream: FUBON_DEPOSIT, refreshAlone: true,
    });
    assert.deepEqual(await kindOf(fixture, inflow), ["receipt", "bank-rule"], "re-deriving the naming row does not choose the rejected row");

    await decide(fixture, "withdraw", inflow, "account-number-counterpart");
    assert.deepEqual(await kindOf(fixture, inflow), ["transfer.internal", "own-account-number-counterpart"]);
  });
});

/** The dates and amounts of Spending summary lines, sorted. */
const lines = (delta: FinancialPageActionResult["summaryDelta"]["before"]) =>
  delta.map((line) => `${line.date} ${line.amount?.coefficient}`).sort();

test("Spending's delta carries every row an own-account rejection or withdrawal moves, not only the one acted on (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    const sinopacOutflow = (date: string) => fixture.addTransaction({
      amount: "5000", direction: "outflow", date, description: "網銀支出 · 備註", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT,
    });
    const counterpart = await sinopacOutflow("2026-10-09");
    const naming = await fixture.addTransaction({
      amount: "5000", direction: "inflow", date: "2026-10-10", description: `網銀存入 · ${SINOPAC_ACCOUNT}`, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT,
    });
    assert.deepEqual([(await kindOf(fixture, naming))[0], (await kindOf(fixture, counterpart))[0]], ["transfer.internal", "transfer.internal"],
      "an inflow names the account whose outflow it received");

    const rejected = await decide(fixture, "reject", naming, "account-number");
    assert.deepEqual((await kindOf(fixture, counterpart))[0], "purchase");
    assert.deepEqual([lines(rejected.summaryDelta.before), lines(rejected.summaryDelta.after)], [[], ["2026-10-09 5000"]],
      "the counterpart outflow the naming row released enters Spending");
    const withdrawn = await decide(fixture, "withdraw", naming, "account-number");
    assert.deepEqual([lines(withdrawn.summaryDelta.before), lines(withdrawn.summaryDelta.after)], [["2026-10-09 5000"], []]);

    await decide(fixture, "reject", counterpart, "account-number-counterpart");
    const later = await sinopacOutflow("2026-10-11");
    assert.deepEqual((await kindOf(fixture, later))[0], "transfer.internal", "a later outflow is the naming row's one candidate now");
    const restored = await decide(fixture, "withdraw", counterpart, "account-number-counterpart");
    assert.deepEqual([(await kindOf(fixture, counterpart))[0], (await kindOf(fixture, later))[0]], ["purchase", "purchase"],
      "with two candidates again, the naming row chooses neither");
    assert.deepEqual([lines(restored.summaryDelta.before), lines(restored.summaryDelta.after)], [[], ["2026-10-11 5000"]],
      "the row the withdrawal released enters Spending though the withdrawal named another row");
  });
});

test("a rejection needs the match that proves the current Kind, and a withdrawal needs a rejection (ADR 0172)", async () => {
  await withFixture(async (fixture) => {
    await addCardStatement(fixture);
    const exchange = await fubonOutflow(fixture, "3000", "2026-10-05", "手機換匯 · USD");
    const rent = await fubonOutflow(fixture, "12345", "2026-10-03", "網銀支出 · 備註");
    const exclusion = (await rowOf(fixture, exchange)).details.exclusion;
    assert.deepEqual(exclusion?.cause === "kind" && exclusion.evidence, { basis: "bank-label", label: "手機換匯" });
    const base = await readKnowledgePoint(fixture.store);

    await assert.rejects(decide(fixture, "reject", exchange, "statement-figure"), /Only the match that proves/u, "a bank label is no match");
    await assert.rejects(decide(fixture, "reject", rent, "account-number"), /Only the match that proves/u, "another match than the one that applies");
    await assert.rejects(decide(fixture, "withdraw", rent, "statement-figure"), /Only a current Match evidence rejection/u);
    assert.equal(await readKnowledgePoint(fixture.store), base, "a refused decision commits nothing");
    await decide(fixture, "reject", rent, "statement-figure");
    await assert.rejects(decide(fixture, "reject", rent, "statement-figure"), /Only the match that proves/u, "a rejected match no longer applies");
    const events = await fixture.store.query<{ event_kind: string }>("SELECT event_kind FROM kind_evidence_rejection_events");
    assert.deepEqual(events.rows.map((row) => row.event_kind), ["rejected"], "only the admitted rejection is recorded");
    assert.deepEqual((await kindOf(fixture, exchange))[1], "bank-rule");
  });
});
