import assert from "node:assert/strict";
import test from "node:test";
import { createTestPGlite } from "./baseline-test-template.ts";
import { commitPGliteCanonicalDepositCapture } from "./deposit.ts";
import { PGliteStore } from "./transaction.ts";
import { deriveSourceConnectionIdentityKey } from "../canonical/source-connection-identity.ts";
import {
  YUANTA_DOMESTIC_DEPOSIT_COLUMN_NAMES,
  YUANTA_DOMESTIC_DEPOSIT_EVIDENCE_VERSION,
  YUANTA_DOMESTIC_DEPOSIT_TELEMETRY_VERSION,
  admitYuantaDomesticDepositCaptureEvidence,
  admitYuantaDomesticDepositFinancialCapture,
} from "../canonical/yuanta-domestic-deposit-admission.ts";
import { YUANTA_HUMAN_ATTESTED_V2_MANIFEST } from "../canonical/yuanta-human-attestation-contract.ts";

const sourceConnectionScope = "YUANTA-USER-001\u0000YUANTA-ACCOUNT-001";
const sourceConnectionKey = deriveSourceConnectionIdentityKey("yuanta", sourceConnectionScope);
const accountValue = "0012345678901234";

// Made on Sunday 2026-09-06, booked on Monday 2026-09-07.
const sundayRow = ["臺幣活期存款", accountValue, "20260907", "20260906", "13:20:00", "轉帳", "", "100", "1100", "", ""];
const laterRow = ["臺幣活期存款", accountValue, "20260918", "20260918", "09:10:00", "薪資", "", "200", "1300", "", ""];
const coveredRow = ["臺幣活期存款", accountValue, "20261015", "20261015", "11:30:00", "轉帳", "", "300", "1600", "", ""];

function yuantaCapture(startDate: string, endDate: string, rows: readonly string[][]) {
  const evidence = admitYuantaDomesticDepositCaptureEvidence({
    evidenceVersion: YUANTA_DOMESTIC_DEPOSIT_EVIDENCE_VERSION,
    source: "yuanta",
    observedAt: `${endDate}T16:00:00+08:00`,
    account: { value: accountValue, label: `臺幣活期存款 ${accountValue}` },
    queryRange: { dateRange: "three_months", startDate, endDate },
    downloads: [{
      filename: "synthetic-yuanta.csv",
      byteLength: 0,
      contentDigest: `sha256:${"b".repeat(64)}`,
      columnNames: [...YUANTA_DOMESTIC_DEPOSIT_COLUMN_NAMES],
      rows: rows.map((values, rowOrdinal) => ({ rowOrdinal, values: [...values] })),
      terminal: true,
    }],
    provenance: {
      source: "yuanta-ebank-domestic-deposit-csv",
      encoding: "big5",
      responseBodyRetained: false,
      semantics: "unresolved",
      querySelector: "#acctno",
      submitSelector: "#submitbutton",
      downloadSelector: "a.order_2.m_color_check",
      telemetryVersion: YUANTA_DOMESTIC_DEPOSIT_TELEMETRY_VERSION,
    },
  });
  assert.equal(evidence.status, "admissible", evidence.diagnostics.join(","));
  const financial = admitYuantaDomesticDepositFinancialCapture({
    capture: evidence.capture!,
    captureId: `yuanta-query-start-${endDate}`,
    sourceCaptureId: `yuanta-query-start-source-${endDate}`,
    humanAttestation: YUANTA_HUMAN_ATTESTED_V2_MANIFEST,
    sourceConnectionScope,
    sourceConnectionKey,
  });
  assert.ok(financial.capture);
  return financial.capture;
}

async function currentAmounts(store: PGliteStore): Promise<string[]> {
  const rows = await store.query<{ amount: string }>(
    `SELECT revision.amount_coefficient AS amount
       FROM current_transactions current
       JOIN transaction_revisions revision ON revision.revision_id = current.revision_id
      ORDER BY revision.amount_coefficient`,
  );
  return rows.rows.map((row) => row.amount);
}

test("a Yuanta query starting on the booking day of a weekend transaction still commits", async () => {
  const store = new PGliteStore(await createTestPGlite("ledger"));
  try {
    await commitPGliteCanonicalDepositCapture(
      store, yuantaCapture("2026-06-25", "2026-09-25", [sundayRow, laterRow]));
    assert.deepEqual(await currentAmounts(store), ["100", "200"], "an earlier sync admits the weekend transaction");

    await commitPGliteCanonicalDepositCapture(
      store, yuantaCapture("2026-09-06", "2026-12-06", [sundayRow, laterRow, coveredRow]));
    // The range now starts after the Sunday transaction date, so the bank
    // leaves the row out although its booking date is the first query day.
    await commitPGliteCanonicalDepositCapture(
      store, yuantaCapture("2026-09-07", "2026-12-07", [laterRow, coveredRow]));
    assert.deepEqual(await currentAmounts(store), ["100", "200", "300"], "the weekend transaction stays in the ledger beside the covered one");
  } finally {
    await store.close();
  }
});
