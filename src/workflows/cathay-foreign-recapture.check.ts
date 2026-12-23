import assert from "node:assert/strict";
import test from "node:test";
import { createTestPGlite } from "../ledger/pglite/baseline-test-template.ts";
import { commitPGliteCanonicalDepositCapture } from "../ledger/pglite/deposit.ts";
import { PGliteStore } from "../ledger/pglite/transaction.ts";
import { PGliteCanonicalSourceAdmissionError } from "../ledger/pglite/source-admission-validation.ts";
import { admitForeignCurrencyDepositCapture } from "../ledger/canonical/foreign-currency-deposit-admission.ts";
import {
  buildCathayForeignCurrencyCaptureInput,
  type CathayForeignTransferResult,
} from "./cathay-foreign-statements.ts";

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

/** What one sync collects. Cathay numbers the rows by their place in the list it returns. */
function collect(rows: readonly Row[], currency = "USD", range = RANGE) {
  runs += 1;
  return buildCathayForeignCurrencyCaptureInput(
    { account: ACCOUNT },
    currency,
    range,
    { currencyCode: currency, transferInfos: rows.map((row, index) => ({ sequenceNumber: String(index + 1), ...row })) },
    `2026-08-24T12:00:${String(runs).padStart(2, "0")}+08:00`,
    `synthetic-run-${runs}`,
  );
}

const capture = (...rows: readonly Row[]) => admitForeignCurrencyDepositCapture(collect(rows));

/** The same sync as a version before ADR 0180 admitted it: each row identified by its sequence number. */
function captureBySequenceNumber(...rows: readonly Row[]) {
  const input = collect(rows);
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

async function storedRows(store: PGliteStore): Promise<number> {
  const rows = await store.query<{ count: number }>("SELECT count(*)::int AS count FROM source_records");
  return rows.rows[0]!.count;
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

const REWRITES = [
  ["a text", { ...fee, memo: "REWRITTEN" }, ["sourcePayload.memo"]],
  ["a balance", { ...fee, balance: "101.00" }, ["balanceAfter.coefficient"]],
  ["a date", { ...fee, transferDate: "2026-08-22" }, ["sourceTime.sourceTime.epochMilliseconds", "sourceTime.sourceTime.localDate", "sourceTime.transactionDateTimeLocal"]],
] as const;

for (const [admitted, commitAdmitted] of ADMITTED_BY) {
  for (const [what, rewritten, conflictFields] of REWRITES) {
    test(`${what} the provider rewrote on a row admitted ${admitted} is refused and named, not added again`, () => withLedger(async (store) => {
      await commitPGliteCanonicalDepositCapture(store, commitAdmitted(fee, salary));
      const error = await refusal(commitPGliteCanonicalDepositCapture(store, capture(rewritten, salary)));
      assert.deepEqual(error.conflictFields, conflictFields);
      assert.deepEqual(await shownTransactions(store), [SALARY, FEE]);
    }));
  }

  test(`a new row of another amount or direction is not taken for one admitted ${admitted} that the list no longer has`, () => withLedger(async (store) => {
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(fee, salary));
    const otherFee: Row = { ...fee, amount: "5.00", balance: "105.00" };
    await commitPGliteCanonicalDepositCapture(store, capture(refund, otherFee, salary));
    assert.deepEqual(await shownTransactions(store), [SALARY, FEE, "2026-08-21 outflow 5", REFUND]);
  }));

  test(`syncing the same rows again stores no more of a row admitted ${admitted}`, () => withLedger(async (store) => {
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(fee, salary));
    await commitPGliteCanonicalDepositCapture(store, capture(refund, fee, salary));
    // The first sync stores a row once more where its sequence was its place.
    const stored = admitted === "by content" ? 3 : 5;
    for (let run = 0; run < 2; run += 1) {
      assert.equal(await storedRows(store), stored);
      await commitPGliteCanonicalDepositCapture(store, capture(refund, fee, salary));
    }
    assert.equal(await storedRows(store), stored);
  }));

  test(`a later range that no longer covers a row admitted ${admitted} adds a new one like it`, () => withLedger(async (store) => {
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(fee, salary));
    const nextFee: Row = { ...fee, transferDate: "2026-08-25", balance: "102.00" };
    const later = { startDate: "2026-08-22", endDate: "2026-08-26" };
    await commitPGliteCanonicalDepositCapture(store, admitForeignCurrencyDepositCapture(collect([nextFee], "USD", later)));
    assert.deepEqual(await shownTransactions(store), [SALARY, FEE, "2026-08-25 outflow 4"]);
  }));

  test(`a row in another currency is not taken for one admitted ${admitted}`, () => withLedger(async (store) => {
    await commitPGliteCanonicalDepositCapture(store, commitAdmitted(salary));
    await commitPGliteCanonicalDepositCapture(store, admitForeignCurrencyDepositCapture(collect([{ ...salary, exRate: "36.10" }], "EUR")));
    assert.deepEqual(await shownTransactions(store), [SALARY, SALARY]);
  }));
}

test("a response that repeats a row is refused", () => {
  assert.throws(() => collect([salary, fee, { ...fee, sequenceNumber: "2" }]), /repeats a row/u);
});
