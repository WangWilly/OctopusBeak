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

const row: Row = {
  sequenceNumber: "1",
  transferDate: "2026-08-20",
  debitCreditType: "C",
  custName: "SYNTHETIC PAYER",
  amount: "10.00",
  balance: "110.00",
  exRate: "31.50",
  memo: "SYNTHETIC MEMO",
};

function capture(run: string, info: Row) {
  return admitForeignCurrencyDepositCapture(buildCathayForeignCurrencyCaptureInput(
    { account: "SYNTHETIC-FOREIGN-ACCOUNT" },
    "USD",
    { startDate: "2026-08-01", endDate: "2026-08-24" },
    { currencyCode: "USD", transferInfos: [info] },
    `2026-08-24T1${run}:00:00+08:00`,
    `synthetic-run-${run}`,
  ));
}

/** The fields the ledger names when it refuses `changed` over the admitted `row`. */
async function conflictFields(changed: Row): Promise<readonly string[] | undefined> {
  const store = new PGliteStore(await createTestPGlite("ledger"));
  try {
    await commitPGliteCanonicalDepositCapture(store, capture("0", row));
    await commitPGliteCanonicalDepositCapture(store, capture("1", row));
    let refusal: unknown;
    await commitPGliteCanonicalDepositCapture(store, capture("2", changed)).catch((error: unknown) => { refusal = error; });
    assert.ok(refusal instanceof PGliteCanonicalSourceAdmissionError, "the changed row is refused");
    assert.equal(refusal.reason, "occurrence-conflict");
    return refusal.conflictFields;
  } finally {
    await store.close();
  }
}

test("a refused recapture names the one field the provider rewrote", async () => {
  assert.deepEqual(await conflictFields({ ...row, memo: "SYNTHETIC  MEMO" }), ["sourcePayload.memo"]);
});

test("a sequence number that now belongs to another row names every field that differs", async () => {
  assert.deepEqual(
    await conflictFields({ ...row, transferDate: "2026-08-21", debitCreditType: "D", amount: "4.00", balance: "106.00" }),
    [
      "amount.coefficient",
      "balanceAfter.coefficient",
      "description",
      "direction",
      "originalAmount.amount",
      "sourceReportedRate.observedOn",
      "sourceTime.sourceTime.epochMilliseconds",
      "sourceTime.sourceTime.localDate",
      "sourceTime.transactionDateTimeLocal",
    ],
  );
});
