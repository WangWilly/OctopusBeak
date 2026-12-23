import assert from "node:assert/strict";
import test from "node:test";
import { createTestPGlite } from "./baseline-test-template.ts";
import { commitPGliteCanonicalDepositCapture } from "./deposit.ts";
import { PGliteStore } from "./transaction.ts";
import { PGliteCanonicalSourceAdmissionError } from "./source-admission-validation.ts";
import { admitForeignCurrencyDepositCapture } from "../canonical/foreign-currency-deposit-admission.ts";
import {
  buildCathayForeignCurrencyCaptureInput,
  type CathayForeignTransferResult,
} from "../../workflows/cathay-foreign-statements.ts";

type Row = NonNullable<CathayForeignTransferResult["transferInfos"]>[number];

const ACCOUNT = "SYNTHETIC-FOREIGN-ACCOUNT";
const RANGE = { startDate: "2026-08-01", endDate: "2026-08-24" };

const salary: Row = {
  transferDate: "2026-08-20", debitCreditType: "C", custName: "SYNTHETIC PAYER",
  amount: "10.00", balance: "110.00", exRate: "31.50", memo: "SYNTHETIC MEMO",
};
const fee: Row = { transferDate: "2026-08-21", debitCreditType: "D", custName: "FEE", amount: "4.00", balance: "106.00" };
const refund: Row = { transferDate: "2026-08-22", debitCreditType: "C", custName: "REFUND", amount: "4.00", balance: "110.00" };

let runs = 0;

/** One sync's capture. Cathay numbers the rows by their place in the list it returns. */
function capture(...rows: readonly Row[]) {
  runs += 1;
  return admitForeignCurrencyDepositCapture(buildCathayForeignCurrencyCaptureInput(
    { account: ACCOUNT },
    "USD",
    RANGE,
    { currencyCode: "USD", transferInfos: rows.map((row, index) => ({ ...row, sequenceNumber: String(index + 1) })) },
    `2026-08-24T12:00:${String(runs).padStart(2, "0")}+08:00`,
    `synthetic-run-${runs}`,
  ));
}

/** The same sync as a version before ADR 0180 admitted it: each row identified by its sequence number. */
function captureBySequenceNumber(...rows: readonly Row[]) {
  runs += 1;
  const input = buildCathayForeignCurrencyCaptureInput(
    { account: ACCOUNT },
    "USD",
    RANGE,
    { currencyCode: "USD", transferInfos: [...rows] },
    `2026-08-24T12:00:${String(runs).padStart(2, "0")}+08:00`,
    `synthetic-run-${runs}`,
  );
  return admitForeignCurrencyDepositCapture({
    ...input,
    records: input.records.map((record, index) => ({
      ...record,
      sourceKey: `${ACCOUNT}:USD:${index + 1}`,
      sequence: String(index + 1),
    })),
  });
}

async function withLedger(run: (store: PGliteStore) => Promise<void>): Promise<void> {
  const store = new PGliteStore(await createTestPGlite("ledger"));
  try {
    await run(store);
  } finally {
    await store.close();
  }
}

/** The transactions the App shows, as `date signed-amount`, oldest first. */
async function shownTransactions(store: PGliteStore): Promise<string[]> {
  const rows = await store.query<{ transaction: string }>(
    `SELECT revision.effective_on::text || ' ' || revision.direction || ' ' || revision.amount_coefficient AS transaction
       FROM current_transactions current
       JOIN transaction_revisions revision ON revision.revision_id = current.revision_id
      ORDER BY revision.effective_on, revision.direction`,
  );
  return rows.rows.map((row) => row.transaction);
}

async function transactionIds(store: PGliteStore): Promise<string[]> {
  const rows = await store.query<{ id: string }>("SELECT encode(transaction_id, 'hex') AS id FROM financial_transactions ORDER BY 1");
  return rows.rows.map((row) => row.id);
}

async function refusal(commit: Promise<unknown>): Promise<PGliteCanonicalSourceAdmissionError> {
  const error = await commit.then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof PGliteCanonicalSourceAdmissionError, `the ledger refuses the capture, not ${String(error)}`);
  assert.equal(error.reason, "occurrence-conflict");
  return error;
}

const SALARY = "2026-08-20 inflow 10";
const FEE = "2026-08-21 outflow 4";
const REFUND = "2026-08-22 inflow 4";

test("a new transaction that renumbers the list is added and the others stay as they are", () => withLedger(async (store) => {
  await commitPGliteCanonicalDepositCapture(store, capture(fee, salary));
  const before = await transactionIds(store);
  await commitPGliteCanonicalDepositCapture(store, capture(refund, fee, salary));
  assert.deepEqual(await shownTransactions(store), [SALARY, FEE, REFUND]);
  const after = await transactionIds(store);
  assert.equal(after.length, 3);
  assert.ok(before.every((id) => after.includes(id)), "the admitted transactions keep their identity");
}));

test("transactions admitted by sequence number keep their identity when the list is renumbered", () => withLedger(async (store) => {
  await commitPGliteCanonicalDepositCapture(store, captureBySequenceNumber(fee, salary));
  const before = await transactionIds(store);
  for (let run = 0; run < 2; run += 1) {
    await commitPGliteCanonicalDepositCapture(store, capture(refund, fee, salary));
    assert.deepEqual(await shownTransactions(store), [SALARY, FEE, REFUND], "no transaction is counted twice");
    const after = await transactionIds(store);
    assert.equal(after.length, 3);
    assert.ok(before.every((id) => after.includes(id)), "the admitted transactions keep their identity");
  }
}));

test("two rows alike in date, amount and balance stay two transactions", () => withLedger(async (store) => {
  const again = { ...salary };
  const back: Row = { ...salary, debitCreditType: "D", balance: "100.00" };
  await commitPGliteCanonicalDepositCapture(store, captureBySequenceNumber(again, back, salary));
  await commitPGliteCanonicalDepositCapture(store, capture(refund, again, back, salary));
  assert.deepEqual(await shownTransactions(store), [SALARY, SALARY, "2026-08-20 outflow 10", REFUND]);
}));

const ADMITTED_BY = [["by sequence number", captureBySequenceNumber], ["by content", capture]] as const;

for (const [admitted, commitAdmitted] of ADMITTED_BY) {
  test(`a second exchange like one admitted ${admitted} in all but its rate is added beside it`, () => withLedger(async (store) => {
    const spent: Row = { ...salary, debitCreditType: "D", balance: "100.00" };
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(salary));
    const before = await transactionIds(store);
    for (let run = 0; run < 2; run += 1) {
      await commitPGliteCanonicalDepositCapture(store, capture({ ...salary, exRate: "31.60" }, spent, salary));
      assert.deepEqual(await shownTransactions(store), [SALARY, SALARY, "2026-08-20 outflow 10"]);
      assert.ok((await transactionIds(store)).includes(before[0]!), "the admitted transaction keeps its identity");
    }
  }));
}

for (const [admitted, commitAdmitted] of ADMITTED_BY) {
  test(`a text the provider rewrote on a row admitted ${admitted} is refused and named, not added again`, () => withLedger(async (store) => {
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(salary));
    const error = await refusal(commitPGliteCanonicalDepositCapture(store, capture({ ...salary, memo: "SYNTHETIC  MEMO" })));
    assert.deepEqual(error.conflictFields, ["sourcePayload.memo"]);
    assert.deepEqual(await shownTransactions(store), [SALARY]);
  }));
}
