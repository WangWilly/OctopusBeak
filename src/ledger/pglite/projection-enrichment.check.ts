import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
import { createTestPGlite } from "./baseline-test-template.ts";
import { PGliteStore } from "./transaction.ts";
import {
  commitPGliteCanonicalDepositCapture,
  type PGliteCanonicalDepositCommitRequest,
} from "./deposit.ts";
import {
  commitPGliteCanonicalCreditCardCapture,
  type PGliteCanonicalCreditCardCaptureRequest,
} from "./credit-card.ts";
import { refreshPGliteCurrentProjectionInTransaction } from "./projection.ts";
import {
  createForeignCurrencyDepositCapture,
} from "../canonical/foreign-currency-deposit-admission.ts";
import { YUANTA_FOREIGN_CURRENCY_DEPOSIT_FIXTURE_V1 } from "../canonical/foreign-currency-deposit.fixtures.ts";
import { encodeCreditCardQueryBucket } from "../canonical/credit-card-query-inventory.ts";
import {
  FUBON_DOMESTIC_DEPOSIT_ABSENCE_AUTHORITY,
  FUBON_DOMESTIC_DEPOSIT_CAPTURE_FIXTURE_V2,
  FUBON_DOMESTIC_DEPOSIT_COMPLETENESS_BASIS,
  FUBON_DOMESTIC_DEPOSIT_EFFECTIVE_TIME_BASIS,
  FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY,
  FUBON_DOMESTIC_DEPOSIT_FINANCIAL_CURRENCY,
  FUBON_DOMESTIC_DEPOSIT_FINANCIAL_EVIDENCE_VERSION,
  FUBON_DOMESTIC_DEPOSIT_OCCURRENCE_RULE_VERSION,
  FUBON_DOMESTIC_DEPOSIT_POSTING_BASIS,
  FUBON_DOMESTIC_DEPOSIT_POSTING_ORIGIN,
  FUBON_DOMESTIC_DEPOSIT_TIME_ZONE,
  admitFubonDomesticDepositCaptureEvidence,
  admitFubonDomesticDepositFinancialCapture,
  deriveFubonDomesticDepositAccountIdentity,
} from "../canonical/fubon-domestic-deposit-admission.ts";
import { FUBON_HUMAN_ATTESTED_V1_MANIFEST } from "../canonical/fubon-human-attestation-contract.ts";
import { classifyCathayDescription } from "../canonical/cathay-description-classifier.ts";
import { deriveSourceConnectionIdentityKey } from "../canonical/source-connection-identity.ts";
import { createSpendingCategoryFixture } from "./spending-test-fixture.ts";
import { readPGliteCashFlow } from "./cash-flow.ts";
import { applyPgliteCashFlowTransferSchema } from "./cash-flow-transfer.ts";
import { applyPgliteManualAssetsSchema } from "./manual-assets.ts";
import { queryCurrentSpending } from "./purchase-report.ts";
import {
  applyPGlitePreviewVisibility,
  applyPglitePreviewFinancialDataSchema,
  createPGlitePreviewFinancialData,
  NO_PREVIEW_VISIBILITY,
  type PreviewVisibility,
} from "./preview-financial-data.ts";
import { previewCreditAccountId, type PreviewStatement } from "./preview-credit.ts";

const token = (value: string): string => `sha256:${createHash("sha256").update(value).digest("base64url")}`;

function fubonCapture(captureId = "pglite-projection-fubon") {
  const structural = admitFubonDomesticDepositCaptureEvidence(FUBON_DOMESTIC_DEPOSIT_CAPTURE_FIXTURE_V2);
  if (structural.status !== "admissible" || !structural.capture) throw new Error("Fubon fixture is not admissible.");
  const sourceConnectionScope = "PGLITE-PROJECTION-FUBON-USER\u0000PGLITE-PROJECTION-FUBON-LOGIN";
  const sourceConnectionKey = deriveSourceConnectionIdentityKey("fubon", sourceConnectionScope);
  const identity = deriveFubonDomesticDepositAccountIdentity(
    structural.capture.account,
    FUBON_HUMAN_ATTESTED_V1_MANIFEST,
    sourceConnectionKey,
  );
  const financial = admitFubonDomesticDepositFinancialCapture({
    capture: structural.capture,
    captureId,
    sourceCaptureId: `${captureId}-source`,
    sourceConnectionScope,
    sourceConnectionKey,
    humanAttestation: FUBON_HUMAN_ATTESTED_V1_MANIFEST,
    semantics: {
      evidenceVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_EVIDENCE_VERSION,
      account: { ...identity, accountType: "depository", currency: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_CURRENCY },
      authority: { route: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY, scope: "personal-owned-accounts", membershipEffectiveDate: null },
      posting: { status: "posted", origin: FUBON_DOMESTIC_DEPOSIT_POSTING_ORIGIN, basis: FUBON_DOMESTIC_DEPOSIT_POSTING_BASIS, ruleVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY },
      direction: { outflowCellIndex: 3, inflowCellIndex: 4, ruleVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY },
      effectiveTime: { basis: FUBON_DOMESTIC_DEPOSIT_EFFECTIVE_TIME_BASIS, timeZone: FUBON_DOMESTIC_DEPOSIT_TIME_ZONE, ruleVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY },
      cancellation: { rule: "explicit-none-only", ruleVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY },
      completeness: { basis: FUBON_DOMESTIC_DEPOSIT_COMPLETENESS_BASIS, ruleVersion: FUBON_DOMESTIC_DEPOSIT_FINANCIAL_AUTHORITY, absenceAuthority: FUBON_DOMESTIC_DEPOSIT_ABSENCE_AUTHORITY },
      occurrence: { ruleVersion: FUBON_DOMESTIC_DEPOSIT_OCCURRENCE_RULE_VERSION, providerGuaranteed: false },
    },
  });
  if (!financial.capture) throw new Error("Fubon financial fixture is not admitted.");
  return financial.capture;
}

function cathayDepositCapture(
  captureId: string,
  includeTransaction = true,
  accountNo = "900001",
  /** False admits the account without the provider's account number, as a source that shows none does. */
  showsAccountNumber = true,
): PGliteCanonicalDepositCommitRequest {
  const occurrenceKey = token("projection-cathay-transaction");
  const records = includeTransaction
    ? [{
        occurrenceKey,
        collisionKey: token("projection-cathay-collision"),
        providerKey: token("projection-cathay-provider"),
        contentHash: token("projection-cathay-content"),
        sequenceLexeme: "1",
        compactJson: JSON.stringify({ amount: { coefficient: "100", scale: 0 } }),
        amount: { coefficient: "100", scale: 0 },
        balanceAfter: null,
        currency: "TWD",
        direction: "inflow",
        sourceTime: {
          localDate: "2026-09-22",
          localTime: "12:00:00",
          timeZone: "Asia/Taipei",
          epochMilliseconds: Date.parse("2026-09-22T12:00:00+08:00"),
          precision: "second" as const,
          timeOrigin: "source_reported" as const,
        },
        effectiveOn: "2026-09-22",
        transactionDateTimeLocal: "2026-09-22T12:00:00",
        description: "projection-check deposit",
      }]
    : [];
  return {
    capture: {
      captureId,
      authorityRoute: "cathay/domestic-deposit/v1",
      contractVersion: "v1",
      identity: {
        integrationNamespace: "cathay",
        sourceConnectionKey: token("projection-cathay-connection"),
        identityEpochKey: token("projection-cathay-epoch"),
        stream: "domestic-deposit",
        recordKind: "projection-check-deposit",
        subjectDigest: token("projection-cathay-subject"),
        accountNo,
        sourceAccountKey: accountNo,
        ...(showsAccountNumber ? {
          accountNumber: {
            value: accountNo,
            kind: "depository-account" as const,
            evidenceVersion: "synthetic-v1",
            sourceField: "accountNumber",
          },
        } : {}),
        accountType: "depository",
        currency: "TWD",
      },
      observedAt: "2026-09-22T13:00:00.000Z",
      scope: {
        startDate: "2026-09-22",
        endDate: "2026-09-22",
        scopeKind: "bounded-range",
        completeness: "complete-range",
        completenessBasis: "projection-check-complete-range",
        completenessRuleVersion: "cathay/domestic-deposit/v1",
        absenceAuthority: "comparable-complete-range",
        contractFingerprint: token("projection-cathay-contract"),
        preflightFingerprint: token("projection-cathay-preflight"),
        pageCount: 1,
        withdrawalPolicy: "allow-inference",
      },
      semantics: {
        postingStatus: "posted",
        postingOrigin: "provider_booked_history",
        postingBasis: "query-status-success-with-accounting-date",
        postingRuleVersion: "cathay/domestic-deposit/v1",
        economicStatus: "normal",
        administrativeState: "active",
        semanticRuleVersion: "cathay/domestic-deposit/v1",
        effectiveTimeBasis: "accounting",
        effectiveTimeRuleVersion: "cathay/domestic-deposit/v1",
        timeZone: "Asia/Taipei",
        timePrecision: "second",
        timeOrigin: "source_reported",
        requireBalance: false,
      },
      pages: [{
        pageOrdinal: 0,
        responseCode: "200",
        terminal: true,
        rowCount: records.length,
        responseDigest: token(`${captureId}:page`),
        proofKind: "synthetic",
        contractFingerprint: token("projection-cathay-contract"),
        preflightFingerprint: token("projection-cathay-preflight"),
        metadataJson: JSON.stringify({ fixture: "projection-enrichment-check" }),
      }],
      records,
    },
  };
}

function cardCapture(captureId: string, direction: "inflow" | "outflow" = "outflow", description = "Card purchase"): PGliteCanonicalCreditCardCaptureRequest {
  const instrumentOccurrence = token(`${captureId}:instrument`);
  const transactionOccurrence = token(`${captureId}:transaction`);
  const route = "fubon/credit-card/human-attested-v2";
  const groupScope = token(`${captureId}:occurrence-scope`);
  const groupFingerprint = token(`${captureId}:transaction-group`);
  const statementBucket = encodeCreditCardQueryBucket({ kind: "statement", period: "2026/09" });
  const records = [
    { occurrenceKey: instrumentOccurrence, providerKey: token(`${captureId}:instrument-provider`), contentHash: token(`${captureId}:instrument-content`), compact: { instrumentKey: "projection-card-instrument" }, description: "Card instrument" },
    { occurrenceKey: transactionOccurrence, occurrenceGroup: { scopeKey: groupScope, fingerprint: groupFingerprint, partitionDate: "2026-09-22", ordinal: 1 }, occurrenceGroupBucketKey: statementBucket, providerKey: token(`${captureId}:provider`), contentHash: token(`${captureId}:content`), compact: { sourceSequence: "card-1", direction }, description },
  ];
  return {
    capture: {
      captureId,
      integrationNamespace: "fubon",
      sourceConnectionKey: token("projection-card-connection"),
      identityEpoch: token("projection-card-epoch"),
      stream: "credit-card",
      recordKind: "credit-card-capture",
      routeKey: route,
      contractVersion: route,
      subjectDigest: token("projection-card-subject"),
      observedAt: "2026-09-22T01:00:00.000Z",
      scope: { startDate: "2026-09-22", endDate: "2026-09-22", dateFormat: "YYYY-MM-DD", kind: "bounded-range", completeness: "complete-range", ruleVersion: route, completenessBasis: "projection-check", sourceAccountKey: "projection-card-account", absenceAuthority: "comparable-complete-range" },
      pages: [{ pageOrdinal: 0, responseCode: "200", rowCount: records.length, terminal: true, metadata: { fixture: "projection-check" } }],
      records,
      occurrenceGroupCoverage: [{
        scopeKey: groupScope,
        startDate: "2026-09-22",
        endDate: "2026-09-22",
        contractVersion: route,
        bucketKeys: [statementBucket],
      }],
    },
    account: { sourceAccountKey: "projection-card-account", accountType: "credit", currency: "TWD" },
    identity: { accountNaturalKey: token("projection-card-identity"), identityMethod: "opaque-provider-account" },
    instruments: [{ instrumentKey: "projection-card-instrument", cardMask: "****4281", role: "primary", lifecycle: "active", evidenceSourceOccurrenceKey: instrumentOccurrence }],
    transactions: [{
      sourceOccurrenceKey: transactionOccurrence,
      sourceSequence: "card-1",
      amount: { coefficient: "1000", scale: 0 },
      currency: "TWD",
      direction,
      postingStatus: "posted",
      postingOrigin: "provider_booked_history",
      postingBasis: "statement-posted-history",
      postingRuleVersion: route,
      description,
      economicStatus: "normal",
      administrativeState: "active",
      semanticRuleVersion: route,
      effectiveOn: "2026-09-22",
      transactionDateTimeLocal: "2026-09-22T10:00:00",
      timeZone: "Asia/Taipei",
      timePrecision: "minute",
      timeOrigin: "source_reported",
      effectiveTimeBasis: "source-reported",
      effectiveTimeRuleVersion: route,
      utcInstantUtcUs: Date.parse("2026-09-22T02:00:00Z") * 1000,
      instrumentKey: "projection-card-instrument",
      billingStatus: "billed",
      consumeDate: "2026-09-22",
      postingDate: "2026-09-22",
      effectiveDateBasis: "consume-date",
    }],
    statements: [],
  };
}

test("Cathay worker classification preserves transfer and unsupported outcomes", () => {
  assert.deepEqual(classifyCathayDescription("transfer", "outflow").candidates, [
    { value: "transfer.internal", confidenceBasisPoints: 8_600 },
  ]);
  assert.deepEqual(classifyCathayDescription("opaque provider note", "outflow").candidates, []);
});

test("PGlite provider deposits maintain current transaction and derived bank kind", async () => {
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    const capture = createForeignCurrencyDepositCapture(YUANTA_FOREIGN_CURRENCY_DEPOSIT_FIXTURE_V1);
    await commitPGliteCanonicalDepositCapture(store, capture);
    const rows = await store.query<{ transaction_id: Uint8Array; value_text: string; route_id: string }>(
      `SELECT current_row.transaction_id, enrichment.value_text, enrichment.route_id
         FROM current_transactions current_row
         JOIN current_transaction_enrichment enrichment
           ON enrichment.transaction_id = current_row.transaction_id
          AND enrichment.field_name = 'kind'`,
    );
    assert.equal(rows.rows.length, 1);
    // The payload's `feeAmount` key is a field name, not a word (ADR 0140), so
    // an inflow whose text names nothing falls back to receipt.
    assert.equal(rows.rows[0]?.value_text, "receipt");
    assert.equal(rows.rows[0]?.route_id, "yuanta/foreign-currency-deposit/kind-enrichment/v4/kind");
    const commits = await store.query<{ commit_sequence: number; commit_kind: string }>(
      "SELECT commit_sequence, commit_kind FROM canonical_commits ORDER BY commit_sequence",
    );
    assert.deepEqual(commits.rows.map((row) => row.commit_kind), ["source_capture", "derived_import"]);
    const sourceSequence = commits.rows[0]?.commit_sequence;
    const derivedSequence = commits.rows[1]?.commit_sequence;
    assert.ok(sourceSequence !== undefined && derivedSequence !== undefined);
    assert.equal(
      Number((await store.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM enrichment_run_outputs output
           JOIN canonical_commits commit_row ON commit_row.commit_id = output.commit_id
          WHERE commit_row.commit_sequence <= $1`,
        [sourceSequence],
      )).rows[0]?.count),
      0,
    );
    assert.equal(
      Number((await store.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM enrichment_run_outputs output
           JOIN canonical_commits commit_row ON commit_row.commit_id = output.commit_id
          WHERE commit_row.commit_sequence <= $1`,
        [derivedSequence],
      )).rows[0]?.count),
      1,
    );
    const generation = (await store.query<{
      generation_id: number;
      build_cutoff_commit_sequence: number;
    }>(
      `SELECT generation_id, build_cutoff_commit_sequence
         FROM projection_generations
        WHERE status = 'active'`,
    )).rows[0];
    assert.ok(generation);
    assert.ok(Number(generation.build_cutoff_commit_sequence) >= Number(derivedSequence));
    assert.equal(
      Number((await store.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM projection_generation_transactions`,
      )).rows[0]?.count),
      1,
    );
    assert.equal(
      Number((await store.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM projection_generation_transaction_selection`,
      )).rows[0]?.count),
      1,
    );
    assert.ok(
      Number((await store.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM projection_generation_provenance`,
      )).rows[0]?.count) >= 4,
    );
  } finally {
    await store.close();
  }
});

test("PGlite source revision recurrence and complete-range withdrawal update current rows", async () => {
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    const first = cathayDepositCapture("projection-first");
    const recurrent = cathayDepositCapture("projection-recurrent");
    await commitPGliteCanonicalDepositCapture(store, first);
    await commitPGliteCanonicalDepositCapture(store, recurrent);
    assert.equal(Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM current_transactions")).rows[0]?.count), 1);
    const empty = cathayDepositCapture("projection-empty", false);
    await commitPGliteCanonicalDepositCapture(store, empty);
    assert.equal(Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM current_transactions")).rows[0]?.count), 0);
    assert.equal(
      Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM source_records")).rows[0]?.count),
      1,
      "the recurrent capture reuses the stored record (ADR 0152)",
    );
  } finally {
    await store.close();
  }
});

test("a card bill payment credit gets payment.credit_card from its label, not refund from its direction", async () => {
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    await commitPGliteCanonicalCreditCardCapture(store, cardCapture("projection-card-payment", "inflow", "網路繳款"));
    const kinds = await store.query<{ value_text: string }>("SELECT value_text FROM current_transaction_enrichment WHERE route_id = 'fubon/credit-card/direction-enrichment/v1/kind'");
    assert.deepEqual(kinds.rows.map((row) => row.value_text), ["payment.credit_card"]);
  } finally {
    await store.close();
  }
});

test("PGlite Fubon deposit and card commands refresh kind rows and rollback a failed projection", async () => {
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    await commitPGliteCanonicalDepositCapture(store, fubonCapture());
    assert.equal(Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM current_transactions")).rows[0]?.count), 1);
    const card = cardCapture("projection-card-capture");
    const cardResult = await commitPGliteCanonicalCreditCardCapture(store, card);
    assert.equal(cardResult.transactionCount, 1);
    assert.equal((await store.query<{ value_text: string }>("SELECT value_text FROM current_transaction_enrichment WHERE route_id = 'fubon/credit-card/direction-enrichment/v1/kind'")).rows[0]?.value_text, "purchase");
    const before = Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM source_captures")).rows[0]?.count);
    const cancelled = new AbortController();
    await assert.rejects(
      commitPGliteCanonicalDepositCapture(store, fubonCapture("projection-cancelled"), {
        signal: cancelled.signal,
        projection: async (transaction, context) => {
          await refreshPGliteCurrentProjectionInTransaction(transaction, context);
          cancelled.abort();
        },
      }),
      (error: unknown) => error instanceof Error && "reason" in error && (error as { reason?: unknown }).reason === "cancelled",
    );
    assert.equal(Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM source_captures")).rows[0]?.count), before);
    await assert.rejects(
      commitPGliteCanonicalDepositCapture(store, fubonCapture(), {
        projection: async (transaction, context) => {
          await refreshPGliteCurrentProjectionInTransaction(transaction, context);
          throw new Error("projection regression injection");
        },
      }),
    );
    assert.equal(Number((await store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM source_captures")).rows[0]?.count), before);
  } finally {
    await store.close();
  }
});

type StatementFixture = Awaited<ReturnType<typeof createSpendingCategoryFixture>>;

/** Store a card Statement on the fixture's card; returns its revision ID as hex. */
async function addCardStatement(
  fixture: StatementFixture,
  statement: Readonly<{ key: string; issueDate: string; dueDate: string; total: string; minimum: string | null }>,
): Promise<string> {
  const [card] = (await fixture.store.query<{ account_id: Uint8Array; capture_id: Uint8Array }>(
    `SELECT account.account_id, capture.capture_id
       FROM financial_accounts account, source_captures capture
      WHERE account.stream = 'credit-card' AND capture.capture_key = 'fixture-bank'`,
  )).rows;
  const statementId = randomBytes(16);
  const revisionId = randomBytes(16);
  await fixture.store.query(
    "INSERT INTO canonical_credit_card_statements(statement_id, integration_namespace, account_id, statement_key) VALUES ($1, 'fubon', $2, $3)",
    [statementId, card!.account_id, statement.key],
  );
  await fixture.store.query(
    `INSERT INTO canonical_credit_card_statement_revisions(
       statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
       cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
       minimum_coefficient, minimum_scale, evidence_source_record_key
     ) VALUES ($1, $2, $3, 1, $4, '2026-08-21', '2026-09-20', $5, $6, 'TWD', $7, 0, $8, $9, 'fixture-statement')`,
    [revisionId, statementId, `${statement.key}:1`, card!.capture_id, statement.issueDate, statement.dueDate,
      statement.total, statement.minimum, statement.minimum === null ? null : 0],
  );
  return revisionId.toString("hex");
}

const cathayDeposit = { namespace: "cathay", stream: "domestic-deposit", accountType: "depository", institutionKey: "cathay" } as const;
const cathayRoute = "cathay/domestic-deposit/automatic-enrichment/v1/kind";

/** A transaction's current Kind, its route, and the statement field and revision its evidence names. */
async function kindEvidence(fixture: StatementFixture, id: string) {
  const row = (await fixture.store.query<{ value_text: string; route_id: string; source_field: string; source_value_text: string }>(
    `SELECT current.value_text, current.route_id, output.source_field, output.source_value_text
       FROM current_transaction_enrichment current
       JOIN enrichment_run_outputs output ON output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.transaction_id = $1`,
    [Buffer.from(id.replaceAll("-", ""), "hex")],
  )).rows[0];
  return { kind: [row?.value_text, row?.route_id], sourceField: row?.source_field, revision: row?.source_value_text.replaceAll("-", "") };
}

test("a Cathay deposit outflow equal to a card statement's total inside its issue-to-due window is a card bill payment (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    const pay = (amount: string, date: string) => fixture.addTransaction({
      amount, direction: "outflow", date, description: "網銀轉帳", account: "cathay-twd", accountStream: cathayDeposit,
    });
    const paid = await pay("12345", "2026-10-03");
    const afterDue = await pay("12345", "2026-10-11");
    const otherAmount = await pay("12346", "2026-10-03");
    const kindOf = async (id: string) => (await kindEvidence(fixture, id)).kind;
    assert.deepEqual(await kindOf(paid), ["payment.credit_card", cathayRoute], "the statement total inside the window");
    assert.deepEqual(await kindOf(afterDue), ["transfer", cathayRoute], "after the due date, the passbook label's Kind");
    assert.deepEqual(await kindOf(otherAmount), ["transfer", cathayRoute], "another amount, the passbook label's Kind");
  } finally {
    await fixture.close();
  }
});

test("a deposit outflow equal to exactly one statement figure, a total or a minimum payment, inside its window is a card bill payment (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const statementA = await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    const statementB = await addCardStatement(fixture, { key: "2026-09-b", issueDate: "2026-09-28", dueDate: "2026-10-15", total: "1235", minimum: null });
    const statementC = await addCardStatement(fixture, { key: "2026-09-c", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "777", minimum: "777" });
    const pay = (amount: string, date: string) => fixture.addTransaction({
      amount, direction: "outflow", date, description: "網銀轉帳", account: "cathay-twd", accountStream: cathayDeposit,
    });
    const minimumInWindow = await kindEvidence(fixture, await pay("1235", "2026-09-26"));
    assert.deepEqual(
      minimumInWindow,
      { kind: ["payment.credit_card", cathayRoute], sourceField: "canonical_credit_card_statement_revision.minimum", revision: statementA },
      "statement A's minimum, before statement B is issued",
    );
    const bothFigures = await kindEvidence(fixture, await pay("1235", "2026-10-03"));
    assert.deepEqual(bothFigures.kind, ["transfer", cathayRoute], "statement A's minimum and statement B's total both match, so neither does");
    const nullMinimum = await kindEvidence(fixture, await pay("1235", "2026-10-12"));
    assert.deepEqual(
      nullMinimum,
      { kind: ["payment.credit_card", cathayRoute], sourceField: "canonical_credit_card_statement_revision", revision: statementB },
      "statement B, with no minimum, matches by its total once statement A is due",
    );
    const afterDue = await kindEvidence(fixture, await pay("1235", "2026-10-16"));
    assert.deepEqual(afterDue.kind, ["transfer", cathayRoute], "a minimum after every due date");
    const between = await kindEvidence(fixture, await pay("5000", "2026-10-03"));
    assert.deepEqual(between.kind, ["transfer", cathayRoute], "an amount between the minimum and the total");
    const totalIsMinimum = await kindEvidence(fixture, await pay("777", "2026-10-03"));
    assert.deepEqual(
      totalIsMinimum,
      { kind: ["payment.credit_card", cathayRoute], sourceField: "canonical_credit_card_statement_revision", revision: statementC },
      "a minimum equal to its own total is one figure",
    );
  } finally {
    await fixture.close();
  }
});

/** Store the next revision of a card Statement stored by `addCardStatement`; returns its revision ID as hex. */
async function reviseCardStatement(
  fixture: StatementFixture,
  key: string,
  revision: Readonly<{ issueDate: string; dueDate: string; total: string; minimum: string }>,
): Promise<string> {
  const [statement] = (await fixture.store.query<{ statement_id: Uint8Array; created_capture_id: Uint8Array; next: number }>(
    `SELECT statement.statement_id, MAX(revision.created_capture_id) AS created_capture_id, MAX(revision.revision_number) + 1 AS next
       FROM canonical_credit_card_statements statement
       JOIN canonical_credit_card_statement_revisions revision ON revision.statement_id = statement.statement_id
      WHERE statement.statement_key = $1
      GROUP BY statement.statement_id`,
    [key],
  )).rows;
  const revisionId = randomBytes(16);
  await fixture.store.query(
    `INSERT INTO canonical_credit_card_statement_revisions(
       statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
       cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
       minimum_coefficient, minimum_scale, evidence_source_record_key
     ) VALUES ($1, $2, $3, $4, $5, '2026-08-21', '2026-09-20', $6, $7, 'TWD', $8, 0, $9, 0, 'fixture-statement')`,
    [revisionId, statement!.statement_id, `${key}:${statement!.next}`, statement!.next, statement!.created_capture_id,
      revision.issueDate, revision.dueDate, revision.total, revision.minimum],
  );
  return revisionId.toString("hex");
}

/** Commit an unrelated card row, whose refresh re-derives every fixture row, as a later capture would. */
const refreshEveryRow = (fixture: StatementFixture) => fixture.addTransaction({ amount: "1", description: "unrelated card purchase" });

test("a card bill payment whose Statement is revised so that its amount is now the minimum records the new figure and revision (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const first = await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    const paid = await fixture.addTransaction({
      amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", account: "cathay-twd", accountStream: cathayDeposit,
    });
    assert.deepEqual(await kindEvidence(fixture, paid), {
      kind: ["payment.credit_card", cathayRoute], sourceField: "canonical_credit_card_statement_revision", revision: first,
    });
    const revised = await reviseCardStatement(fixture, "2026-09", { issueDate: "2026-09-25", dueDate: "2026-10-10", total: "123450", minimum: "12345" });
    await refreshEveryRow(fixture);
    assert.deepEqual(await kindEvidence(fixture, paid), {
      kind: ["payment.credit_card", cathayRoute], sourceField: "canonical_credit_card_statement_revision.minimum", revision: revised,
    }, "the same Kind, now proven by the revised Statement's minimum");
  } finally {
    await fixture.close();
  }
});

test("a card Statement admitted after a deposit row was projected turns that row into its card bill payment (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const paid = await fixture.addTransaction({
      amount: "1000", direction: "outflow", date: "2026-10-05", description: "網銀支出 · 備註", account: "12345678901234", accountStream: FUBON_DEPOSIT,
    });
    assert.equal((await kindEvidence(fixture, paid)).kind[0], "purchase");

    const card = cardCapture("projection-card-statement");
    const transactionOccurrence = token("projection-card-statement:transaction");
    const statementOccurrence = token("projection-card-statement:statement");
    const records = [...card.capture.records, {
      occurrenceKey: statementOccurrence, providerKey: token("projection-card-statement:statement-provider"),
      contentHash: token("projection-card-statement:statement-content"), compact: { statementKey: "2026-09" }, description: "Statement",
    }];
    await commitPGliteCanonicalCreditCardCapture(fixture.store, {
      ...card,
      capture: { ...card.capture, records, pages: card.capture.pages.map((page) => ({ ...page, rowCount: records.length })) },
      transactions: card.transactions.map((transaction) => ({ ...transaction, statementKey: "2026-09" })),
      statements: [{
        statementKey: "2026-09", revisionKey: "2026-09:1", cycleStart: "2026-09-01", cycleEnd: "2026-09-30",
        issueDate: "2026-10-01", dueDate: "2026-10-20", currency: "TWD",
        balance: { coefficient: "1000", scale: 0 }, minimumPayment: { coefficient: "100", scale: 0 },
        transactionSourceOccurrenceKeys: [transactionOccurrence], evidenceSourceOccurrenceKey: statementOccurrence,
      }],
    });
    const evidence = await kindEvidence(fixture, paid);
    assert.deepEqual([evidence.kind[0], evidence.sourceField], ["payment.credit_card", "canonical_credit_card_statement_revision"]);
  } finally {
    await fixture.close();
  }
});

const FUBON_DEPOSIT = { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" } as const;
const SINOPAC_DEPOSIT = { namespace: "sinopac", stream: "domestic-deposit", accountType: "depository", institutionKey: "sinopac" } as const;
// Synthetic account numbers; the fixture stores an account's key as its number.
const FUBON_ACCOUNT = "12345678901234";
const SINOPAC_ACCOUNT = "98765432109876";

type FixtureRow = Partial<Parameters<StatementFixture["addTransaction"]>[0]>;

const fubonOutflow = (fixture: StatementFixture, description: string, extra: FixtureRow = {}) =>
  fixture.addTransaction({ amount: "5000", direction: "outflow", date: "2026-09-10", description, account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT, ...extra });
const sinopacInflow = (fixture: StatementFixture, date: string, extra: FixtureRow = {}) =>
  fixture.addTransaction({ amount: "5000", direction: "inflow", date, description: "網銀存入", account: SINOPAC_ACCOUNT, accountStream: SINOPAC_DEPOSIT, ...extra });

/** A transaction's current Kind and the evidence its enrichment recorded. */
async function kindWithEvidence(fixture: StatementFixture, id: string) {
  const row = (await fixture.store.query<{ value_text: string; source_field: string; source_value_text: string; provenance_json: string }>(
    `SELECT current.value_text, output.source_field, output.source_value_text, output.provenance_json
       FROM current_transaction_enrichment current
       JOIN enrichment_run_outputs output ON output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.transaction_id = $1`,
    [Buffer.from(id.replaceAll("-", ""), "hex")],
  )).rows[0];
  return row && { kind: row.value_text, evidence: JSON.parse(row.provenance_json).evidenceKind, sourceField: row.source_field, sourceValue: row.source_value_text };
}

async function accountOf(fixture: StatementFixture, transactionId: string): Promise<string> {
  const row = (await fixture.store.query<{ account_id: Uint8Array }>(
    "SELECT account_id FROM financial_transactions WHERE transaction_id = $1", [Buffer.from(transactionId.replaceAll("-", ""), "hex")])).rows[0]!;
  const hex = Buffer.from(row.account_id).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

test("a Fubon outflow whose note names another of the person's accounts, and that account's one matching inflow, are own-account transfers (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const inflow = await sinopacInflow(fixture, "2026-09-12");
    const tooLate = await sinopacInflow(fixture, "2026-09-14");
    const outflow = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}台北分行`);
    assert.deepEqual(await kindWithEvidence(fixture, outflow), {
      kind: "transfer.internal", evidence: "own-account-number", sourceField: "named_account_id", sourceValue: await accountOf(fixture, inflow),
    });
    assert.deepEqual(await kindWithEvidence(fixture, inflow), {
      kind: "transfer.internal", evidence: "own-account-number-counterpart", sourceField: "naming_transaction_id", sourceValue: outflow,
    }, "the one inflow 2 days away");
    assert.equal((await kindWithEvidence(fixture, tooLate))?.kind, "receipt", "an inflow 4 days away is no candidate");
  } finally {
    await fixture.close();
  }
});

test("a sixteen-digit padded Fubon note names the account it pads, and the counterpart follows whichever side is refreshed (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const firstInflow = await sinopacInflow(fixture, "2026-09-11");
    const firstOutflow = await fubonOutflow(fixture, `網銀支出 · 00${SINOPAC_ACCOUNT}`, { refreshAlone: true });
    assert.equal((await kindWithEvidence(fixture, firstOutflow))?.kind, "transfer.internal");
    assert.equal((await kindWithEvidence(fixture, firstInflow))?.kind, "transfer.internal", "refreshing the naming row re-derives its counterpart");

    const secondOutflow = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`, { date: "2026-10-10" });
    const secondInflow = await sinopacInflow(fixture, "2026-10-09", { refreshAlone: true });
    assert.equal((await kindWithEvidence(fixture, secondOutflow))?.kind, "transfer.internal");
    assert.equal((await kindWithEvidence(fixture, secondInflow))?.kind, "transfer.internal", "a counterpart refreshed alone finds its naming row in the store");

    const rival = await sinopacInflow(fixture, "2026-10-11", { refreshAlone: true });
    assert.deepEqual(
      [(await kindWithEvidence(fixture, secondInflow))?.kind, (await kindWithEvidence(fixture, rival))?.kind],
      ["receipt", "receipt"],
      "a second candidate refreshed alone takes the first one's match away",
    );
    assert.equal((await kindWithEvidence(fixture, secondOutflow))?.kind, "transfer.internal", "the naming row needs no counterpart");
  } finally {
    await fixture.close();
  }
});

test("a naming row revised to name no account takes its counterpart's match away (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const inflow = await sinopacInflow(fixture, "2026-09-11");
    const outflow = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`);
    assert.equal((await kindWithEvidence(fixture, inflow))?.kind, "transfer.internal");
    await fixture.reviseTransaction(outflow, {
      amount: "5000", direction: "outflow", date: "2026-09-10", description: "網銀支出 · 備註", accountStream: FUBON_DEPOSIT, refreshAlone: true,
    });
    assert.deepEqual([(await kindWithEvidence(fixture, outflow))?.kind, (await kindWithEvidence(fixture, inflow))?.kind], ["purchase", "receipt"]);
  } finally {
    await fixture.close();
  }
});

test("a counterpart whose naming row changes records the new naming row, and loses its match once that row stops naming the account (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const firstNaming = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`, { date: "2026-09-08" });
    const secondNaming = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`, { date: "2026-09-16" });
    const inflow = await sinopacInflow(fixture, "2026-09-09");
    assert.deepEqual(await kindWithEvidence(fixture, inflow), {
      kind: "transfer.internal", evidence: "own-account-number-counterpart", sourceField: "naming_transaction_id", sourceValue: firstNaming,
    });
    await fixture.reviseTransaction(inflow, { amount: "5000", direction: "inflow", date: "2026-09-15", description: "網銀存入", accountStream: SINOPAC_DEPOSIT, refreshAlone: true });
    assert.deepEqual(await kindWithEvidence(fixture, inflow), {
      kind: "transfer.internal", evidence: "own-account-number-counterpart", sourceField: "naming_transaction_id", sourceValue: secondNaming,
    }, "moved next to the second naming row, it is that row's counterpart");
    await fixture.reviseTransaction(secondNaming, {
      amount: "5000", direction: "outflow", date: "2026-09-16", description: "網銀支出 · 備註", accountStream: FUBON_DEPOSIT, refreshAlone: true,
    });
    assert.equal((await kindWithEvidence(fixture, inflow))?.kind, "receipt", "the second naming row names no account now");
  } finally {
    await fixture.close();
  }
});

test("a Fubon card-payment label proven later by a Statement records the Statement as its evidence (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const paid = await fubonOutflow(fixture, "繳費 · 富邦信用卡款", { amount: "12345", date: "2026-10-03" });
    assert.deepEqual(
      [(await kindWithEvidence(fixture, paid))?.kind, (await kindWithEvidence(fixture, paid))?.evidence],
      ["payment.credit_card", "bank-rule"],
    );
    const revision = await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    await refreshEveryRow(fixture);
    const proven = await kindWithEvidence(fixture, paid);
    assert.deepEqual(
      [proven?.kind, proven?.evidence, proven?.sourceField, proven?.sourceValue.replaceAll("-", "")],
      ["payment.credit_card", "credit-card-statement-relation", "canonical_credit_card_statement_revision", revision],
    );
  } finally {
    await fixture.close();
  }
});

const kindsOf = (fixture: StatementFixture, ids: readonly string[]) =>
  Promise.all(ids.map(async (id) => (await kindWithEvidence(fixture, id))?.kind));

test("admitting an account that earlier notes name, with its first rows months later, makes those notes own-account transfers (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const naming = [
      await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`, { date: "2026-03-10" }),
      await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`, { date: "2026-06-10" }),
    ];
    assert.deepEqual(await kindsOf(fixture, naming), ["purchase", "purchase"], "the named account is not the person's yet");
    await sinopacInflow(fixture, "2026-12-20", { refreshAlone: true });
    assert.deepEqual(await kindsOf(fixture, naming), ["transfer.internal", "transfer.internal"]);
  } finally {
    await fixture.close();
  }
});

test("admitting an account that an earlier note names, from a first capture with no rows, makes that note an own-account transfer (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const cathayAccount = "11122233344455";
    const naming = await fubonOutflow(fixture, `網銀支出 · ${cathayAccount}`, { date: "2026-04-10" });
    assert.deepEqual(await kindsOf(fixture, [naming]), ["purchase"], "the named account is not the person's yet");
    await commitPGliteCanonicalDepositCapture(fixture.store, cathayDepositCapture("projection-empty-named-account", false, cathayAccount));
    assert.deepEqual(await kindsOf(fixture, [naming]), ["transfer.internal"]);
  } finally {
    await fixture.close();
  }
});

test("an account that gains its account number in a later capture makes the earlier notes naming it own-account transfers (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const cathayAccount = "11122233344455";
    await commitPGliteCanonicalDepositCapture(fixture.store, cathayDepositCapture("projection-unnumbered-account", false, cathayAccount, false));
    const naming = await fubonOutflow(fixture, `網銀支出 · ${cathayAccount}`, { date: "2026-04-10" });
    assert.deepEqual(await kindsOf(fixture, [naming]), ["purchase"], "the person's account shows no number yet");
    await commitPGliteCanonicalDepositCapture(fixture.store, cathayDepositCapture("projection-numbered-account", false, cathayAccount));
    assert.deepEqual(await kindsOf(fixture, [naming]), ["transfer.internal"]);
  } finally {
    await fixture.close();
  }
});

test("an intermediary account a direct source stops covering makes the earlier notes naming it own-account transfers (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const tdccAccount = "22233344455566";
    const tdccDeposit = { namespace: "tdcc", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" } as const;
    await fubonOutflow(fixture, "網銀支出 · 備註", { amount: "1", date: "2026-01-05" });
    const tdccRow = await fixture.addTransaction({ amount: "1", direction: "inflow", date: "2026-01-05", account: tdccAccount, accountStream: tdccDeposit });
    await fixture.store.query(
      "UPDATE financial_accounts SET currency = NULL WHERE account_id = (SELECT account_id FROM financial_transactions WHERE transaction_id = $1)",
      [Buffer.from(tdccRow.replaceAll("-", ""), "hex")],
    );
    const naming = await fubonOutflow(fixture, `網銀支出 · ${tdccAccount}`, { date: "2026-04-10" });
    assert.deepEqual(await kindsOf(fixture, [naming]), ["purchase"], "Fubon's own TWD account covers the TDCC account");
    await fixture.addTransaction({
      amount: "100", currency: "USD", direction: "inflow", date: "2026-12-20", account: tdccAccount, accountStream: tdccDeposit, refreshAlone: true,
    });
    assert.deepEqual(await kindsOf(fixture, [naming]), ["transfer.internal"], "a USD row no Fubon account holds uncovers it");
  } finally {
    await fixture.close();
  }
});

test("two same-amount inflows on the named account leave both as they were (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const first = await sinopacInflow(fixture, "2026-09-11");
    const second = await sinopacInflow(fixture, "2026-09-12");
    const outflow = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`);
    assert.equal((await kindWithEvidence(fixture, outflow))?.kind, "transfer.internal");
    assert.deepEqual([(await kindWithEvidence(fixture, first))?.kind, (await kindWithEvidence(fixture, second))?.kind], ["receipt", "receipt"]);
  } finally {
    await fixture.close();
  }
});

test("a note naming the row's own account, a loan account or a masked number is no evidence (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const loanAccount = "55555555555555";
    await fixture.addTransaction({ amount: "100", direction: "inflow", date: "2026-09-01", account: loanAccount, accountStream: { namespace: "fubon", stream: "loan", accountType: "loan" }, event: { loan: "payment" } });
    const inflow = await sinopacInflow(fixture, "2026-09-11");
    const cases = [
      [await fubonOutflow(fixture, `網銀支出 · ${FUBON_ACCOUNT}`), "the row's own account"],
      [await fubonOutflow(fixture, `網銀支出 · ${loanAccount}`), "a loan account"],
      [await fubonOutflow(fixture, "網銀支出 · 9876****109876"), "a masked number"],
    ] as const;
    for (const [id, reason] of cases) {
      const evidence = await kindWithEvidence(fixture, id);
      assert.deepEqual([evidence?.kind, evidence?.evidence], ["purchase", "bank-rule"], reason);
    }
    assert.equal((await kindWithEvidence(fixture, inflow))?.kind, "receipt");
  } finally {
    await fixture.close();
  }
});

test("a label that decides a Kind keeps it, and its row chooses no counterpart (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const inflow = await sinopacInflow(fixture, "2026-09-11");
    const loanPayment = await fubonOutflow(fixture, `放款繳款 · ${SINOPAC_ACCOUNT}`);
    const fee = await fubonOutflow(fixture, `跨行手續費 · ${SINOPAC_ACCOUNT}`, { amount: "15" });
    const weakTransfer = await fubonOutflow(fixture, `跨行轉出 · ${SINOPAC_ACCOUNT}`, { date: "2026-10-10" });
    assert.equal((await kindWithEvidence(fixture, loanPayment))?.kind, "payment.loan");
    assert.equal((await kindWithEvidence(fixture, fee))?.kind, "fee.bank");
    assert.equal((await kindWithEvidence(fixture, inflow))?.kind, "receipt", "the payment.loan row's only candidate stays a receipt");
    assert.deepEqual(
      [(await kindWithEvidence(fixture, weakTransfer))?.kind, (await kindWithEvidence(fixture, weakTransfer))?.evidence],
      ["transfer.internal", "own-account-number"],
      "a weak transfer label gives way to the match",
    );
  } finally {
    await fixture.close();
  }
});

test("an own-account transfer leaves Spending's purchases and Cash flow's outflows (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    await applyPgliteManualAssetsSchema(fixture.store);
    await applyPgliteCashFlowTransferSchema(fixture.store);
    const inflow = await sinopacInflow(fixture, "2026-09-12");
    const outflow = await fubonOutflow(fixture, `網銀支出 · ${SINOPAC_ACCOUNT}`);
    const unrelated = await fubonOutflow(fixture, "網銀支出 · 備註", { amount: "800" });

    const { purchaseReport } = await queryCurrentSpending(fixture.store);
    const purchases = purchaseReport.records.map((record) => record.transaction?.transactionId);
    assert.ok(purchases.includes(unrelated), "an opaque outflow stays a Spending purchase");
    assert.ok(!purchases.includes(outflow), "the own-account transfer is no purchase");

    const cashFlow = await readPGliteCashFlow(fixture.store, { startDate: "2026-09-01", endDate: "2026-09-30" });
    const classOf = (id: string) => cashFlow.transactions.find((row) => row.transactionId === id)?.cashFlow;
    assert.equal(classOf(unrelated)?.class, "outflow");
    assert.deepEqual(classOf(outflow), { class: "not_counted", reason: "transfer" });
    assert.deepEqual(classOf(inflow), { class: "not_counted", reason: "transfer" });
  } finally {
    await fixture.close();
  }
});

const PREVIEW_CARD = { sourceId: "hncb", institution: "hncb" } as const;
const PREVIEW_CARD_VISIBLE: PreviewVisibility = { visible: [{ sourceId: "hncb", product: "credit_card" }] };
const PREVIEW_CARD_STATEMENT = (key: string) => `${previewCreditAccountId("hncb", "card")}/${key}`;

/** The Spending fixture's ledger with the Preview tables the app installs beside it. */
async function createPreviewFixture() {
  const fixture = await createSpendingCategoryFixture();
  await applyPglitePreviewFinancialDataSchema(fixture.store);
  return fixture;
}

type PreviewStatementInput = Pick<PreviewStatement, "statementKey" | "dueDate" | "amount"> & Partial<PreviewStatement>;

/** Write Preview card statements on one synthetic HNCB card account through the preview port. */
function writePreviewStatements(fixture: StatementFixture, ...statements: PreviewStatementInput[]) {
  return writePreviewCardStatements(fixture, PREVIEW_CARD, ...statements);
}

/** A Preview card that the fixture's canonical card Statements also cover: the same institution, Fubon. */
const FUBON_PREVIEW_CARD = { sourceId: "fubon-preview", institution: "fubon" } as const;

async function writePreviewCardStatements(
  fixture: StatementFixture,
  card: Readonly<{ sourceId: string; institution: "hncb" | "fubon" }>,
  ...statements: PreviewStatementInput[]
) {
  await createPGlitePreviewFinancialData(fixture.store).write({
    ...card,
    product: "credit_card",
    collection: {
      collectedAt: "2026-10-01T00:00:00.000Z",
      accounts: [{
        sourceAccountKey: "card", displayLabel: "Preview card", currency: "TWD", creditLimit: null,
        cards: [], balances: [], purchases: [],
        statements: statements.map((statement) => ({
          cycleStart: null, cycleEnd: null, closingDate: null, currency: "TWD", minimumPayment: null,
          billingPeriod: "2026-09", paidAmount: null, paid: null, noPaymentNeeded: null, ...statement,
        })),
      }],
    },
  });
}

const fubonPayment = (fixture: StatementFixture, amount: string, date: string) =>
  fixture.addTransaction({ amount, direction: "outflow", date, description: "網銀支出 · 備註", account: FUBON_ACCOUNT, accountStream: FUBON_DEPOSIT });

test("a deposit outflow equal to a visible Preview statement's amount or minimum, from its closing date or cycle end through its due date, is a card bill payment from Preview evidence (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
    await writePreviewStatements(
      fixture,
      { statementKey: "2026-09", closingDate: "2026-09-25", dueDate: "2026-10-10", amount: "12345.00", minimumPayment: "1235", paidAmount: "5000" },
      { statementKey: "2026-08", cycleEnd: "2026-08-20", dueDate: "2026-09-05", amount: "4321" },
      { statementKey: "2026-07", billingPeriod: "2026-07", dueDate: "2026-08-15", amount: "777" },
      { statementKey: "2026-06", closingDate: "2026-06-25", dueDate: "2026-07-10", amount: "0" },
    );
    const kind = async (amount: string, date: string) => kindWithEvidence(fixture, await fubonPayment(fixture, amount, date));
    assert.deepEqual(await kind("12345", "2026-09-25"), {
      kind: "payment.credit_card", evidence: "preview-credit-card-statement-relation",
      sourceField: "preview_credit_statement.amount", sourceValue: PREVIEW_CARD_STATEMENT("2026-09"),
    }, "the amount, exactly, on the closing date");
    assert.deepEqual(await kind("1235", "2026-10-10"), {
      kind: "payment.credit_card", evidence: "preview-credit-card-statement-relation",
      sourceField: "preview_credit_statement.minimum", sourceValue: PREVIEW_CARD_STATEMENT("2026-09"),
    }, "the minimum payment on the due date");
    assert.deepEqual(await kind("4321", "2026-08-25"), {
      kind: "payment.credit_card", evidence: "preview-credit-card-statement-relation",
      sourceField: "preview_credit_statement.amount", sourceValue: PREVIEW_CARD_STATEMENT("2026-08"),
    }, "a statement with only a cycle end matches from it");
    assert.equal((await kind("5000", "2026-10-01"))?.kind, "purchase", "the paid amount is never evidence");
    assert.equal((await kind("12345", "2026-10-11"))?.kind, "purchase", "after the due date");
    assert.equal((await kind("12345", "2026-09-24"))?.kind, "purchase", "before the closing date");
    assert.equal((await kind("777", "2026-08-01"))?.kind, "purchase", "a statement with no closing date or cycle end is never evidence");
    assert.equal((await kind("0", "2026-07-01"))?.kind, "purchase", "a statement with nothing to pay is no figure");
  } finally {
    await fixture.close();
  }
});

test("a debit equal to a canonical Statement figure and a Preview statement figure in their windows matches neither (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
    await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "2000", minimum: "300" });
    await writePreviewStatements(fixture, { statementKey: "2026-09", closingDate: "2026-09-26", dueDate: "2026-10-12", amount: "8000", minimumPayment: "2000" });
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "2000", "2026-10-01")))?.kind, "purchase", "a canonical total and a Preview minimum");
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "300", "2026-10-01")))?.evidence, "credit-card-statement-relation", "the canonical minimum alone");
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "8000", "2026-10-01")))?.evidence, "preview-credit-card-statement-relation", "the Preview amount alone");
  } finally {
    await fixture.close();
  }
});

test("a visible Preview statement of the same institution with a canonical Statement's amount and due date is that Statement, not a second candidate (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await applyPGlitePreviewVisibility(fixture.store, { visible: [{ sourceId: FUBON_PREVIEW_CARD.sourceId, product: "credit_card" }] });
    const revision = await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1235" });
    await writePreviewCardStatements(fixture, FUBON_PREVIEW_CARD, { statementKey: "2026-09", closingDate: "2026-09-20", dueDate: "2026-10-10", amount: "12345", minimumPayment: "1235" });
    for (const [amount, sourceField] of [["12345", "canonical_credit_card_statement_revision"], ["1235", "canonical_credit_card_statement_revision.minimum"]] as const) {
      const evidence = await kindWithEvidence(fixture, await fubonPayment(fixture, amount, "2026-10-01"));
      assert.deepEqual(
        [evidence?.kind, evidence?.evidence, evidence?.sourceField, evidence?.sourceValue.replaceAll("-", "")],
        ["payment.credit_card", "credit-card-statement-relation", sourceField, revision],
        `the canonical figure ${amount} proves the payment`,
      );
    }
  } finally {
    await fixture.close();
  }
});

/** A Fubon canonical Statement and an HNCB Preview statement asking for the same amounts by the same due date. */
async function twoBanksSameBill(fixture: StatementFixture) {
  await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
  await addCardStatement(fixture, { key: "2026-09", issueDate: "2026-09-25", dueDate: "2026-10-10", total: "12345", minimum: "1000" });
  await writePreviewStatements(fixture, { statementKey: "2026-09", closingDate: "2026-09-20", dueDate: "2026-10-10", amount: "12345", minimumPayment: "1000" });
}

test("another institution's Preview statement with a canonical Statement's amount and due date is a second candidate, so neither matches (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await twoBanksSameBill(fixture);
    for (const amount of ["12345", "1000"])
      assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, amount, "2026-10-01")))?.kind, "purchase", `both bills ask for ${amount}`);
  } finally {
    await fixture.close();
  }
});

test("another institution's Preview statement matches alone before the canonical Statement's issue date (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await twoBanksSameBill(fixture);
    assert.equal(
      (await kindWithEvidence(fixture, await fubonPayment(fixture, "12345", "2026-09-22")))?.evidence,
      "preview-credit-card-statement-relation",
    );
  } finally {
    await fixture.close();
  }
});

test("a ledger holding only some of the Preview tables reads no Preview statement (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    await fixture.store.exec(`
      CREATE TABLE preview_visibility (source_id TEXT NOT NULL, product TEXT NOT NULL);
      CREATE TABLE preview_credit_statements (preview_account_id TEXT NOT NULL);
    `);
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "12345", "2026-10-01")))?.kind, "purchase");
  } finally {
    await fixture.close();
  }
});

test("a Preview statement decides no Kind while Preview Features are off or its product is hidden (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await writePreviewStatements(fixture, { statementKey: "2026-09", closingDate: "2026-09-25", dueDate: "2026-10-10", amount: "12345" });
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "12345", "2026-10-01")))?.kind, "purchase", "Preview Features off");
    await applyPGlitePreviewVisibility(fixture.store, { visible: [{ sourceId: "hncb", product: "loan" }, { sourceId: "cathay", product: "credit_card" }] });
    assert.equal((await kindWithEvidence(fixture, await fubonPayment(fixture, "12345", "2026-10-02")))?.kind, "purchase", "only another source's cards and this source's loans are visible");
  } finally {
    await fixture.close();
  }
});

test("writing, changing or deleting a Preview statement, or turning Preview Features off, re-derives an existing deposit outflow's Kind (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
    const paid = await fubonPayment(fixture, "12345", "2026-10-01");
    const unrelated = await fubonPayment(fixture, "999", "2026-10-01");
    const captures = async () => Number((await fixture.store.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM source_captures")).rows[0]!.count);
    const capturesBefore = await captures();
    const kindOf = async () => (await kindWithEvidence(fixture, paid))?.kind;
    assert.equal(await kindOf(), "purchase");

    const statement = { statementKey: "2026-09", closingDate: "2026-09-25", dueDate: "2026-10-10", amount: "12345" };
    await writePreviewStatements(fixture, statement);
    assert.equal(await kindOf(), "payment.credit_card", "a written statement");
    assert.equal(await captures(), capturesBefore, "without any canonical capture");
    assert.equal((await kindWithEvidence(fixture, unrelated))?.kind, "purchase");

    await writePreviewStatements(fixture, { ...statement, amount: "12346" });
    assert.equal(await kindOf(), "purchase", "a statement whose amount changed");
    await writePreviewStatements(fixture, statement);
    assert.equal(await kindOf(), "payment.credit_card");

    await applyPGlitePreviewVisibility(fixture.store, NO_PREVIEW_VISIBILITY);
    assert.equal(await kindOf(), "purchase", "Preview Features turned off");
    await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
    assert.equal(await kindOf(), "payment.credit_card", "Preview Features turned on");

    await createPGlitePreviewFinancialData(fixture.store).deleteAll();
    assert.equal(await kindOf(), "purchase", "Preview data deleted");
  } finally {
    await fixture.close();
  }
});

test("a deposit outflow a Preview statement pays leaves Spending's purchases and Cash flow's outflows (ADR 0171)", async () => {
  const fixture = await createPreviewFixture();
  try {
    await applyPgliteManualAssetsSchema(fixture.store);
    await applyPgliteCashFlowTransferSchema(fixture.store);
    await applyPGlitePreviewVisibility(fixture.store, PREVIEW_CARD_VISIBLE);
    await writePreviewStatements(fixture, { statementKey: "2026-09", closingDate: "2026-09-25", dueDate: "2026-10-10", amount: "12345" });
    const paid = await fubonPayment(fixture, "12345", "2026-09-28");
    const unrelated = await fubonPayment(fixture, "800", "2026-09-28");

    const { purchaseReport } = await queryCurrentSpending(fixture.store);
    const purchases = purchaseReport.records.map((record) => record.transaction?.transactionId);
    assert.ok(purchases.includes(unrelated), "an opaque outflow stays a Spending purchase");
    assert.ok(!purchases.includes(paid), "the card bill payment is no purchase");

    const cashFlow = await readPGliteCashFlow(fixture.store, { startDate: "2026-09-01", endDate: "2026-09-30" });
    const classOf = (id: string) => cashFlow.transactions.find((row) => row.transactionId === id)?.cashFlow;
    assert.equal(classOf(unrelated)?.class, "outflow");
    assert.deepEqual(classOf(paid), { class: "not_counted", reason: "card_payment" });
  } finally {
    await fixture.close();
  }
});
