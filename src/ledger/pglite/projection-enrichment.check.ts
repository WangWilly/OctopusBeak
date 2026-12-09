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
        accountNo: "900001",
        sourceAccountKey: "900001",
        accountNumber: {
          value: "900001",
          kind: "depository-account",
          evidenceVersion: "synthetic-v1",
          sourceField: "accountNumber",
        },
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
