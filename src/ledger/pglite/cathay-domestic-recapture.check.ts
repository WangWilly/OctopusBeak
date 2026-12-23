import assert from "node:assert/strict";
import test from "node:test";
import {
  admitCathayDomesticDepositCapture,
  CATHAY_DOMESTIC_DEPOSIT_AUTHORITY,
  CATHAY_DOMESTIC_DEPOSIT_STREAM,
  cathayOpaqueIdentity,
} from "../canonical/cathay-domestic-deposit-admission.ts";
import type { CanonicalFinancialDepositCapture } from "../canonical/canonical-financial-deposit-admission.ts";
import { createTestPGlite } from "./baseline-test-template.ts";
import { commitPGliteCanonicalDepositCapture } from "./deposit.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { applyPGliteFinancialPageAction } from "./spending-command.ts";
import { PGliteStore } from "./transaction.ts";

type Row = Readonly<{
  txnDateTime: string;
  accountDate: string;
  description: string;
  expendAmt: number | null;
  incomeAmt: number | null;
  balance: number;
}>;

const ACCOUNT = "SYNTHETIC-ACCOUNT-001";
const income: Row = { txnDateTime: "2026-07-01T09:00:00", accountDate: "2026-07-01", description: "SYNTHETIC INCOME", expendAmt: null, incomeAmt: 500, balance: 500 };
const lunch: Row = { txnDateTime: "2026-07-02T12:15:30", accountDate: "2026-07-02", description: "SYNTHETIC LUNCH", expendAmt: 30, incomeAmt: null, balance: 470 };
const refund: Row = { txnDateTime: "2026-08-18T11:45:00", accountDate: "2026-08-18", description: "SYNTHETIC REFUND", expendAmt: null, incomeAmt: 8, balance: 478 };

const INCOME = "2026-07-01 inflow 500";
const LUNCH = "2026-07-02 outflow 30";
const REFUND = "2026-08-18 inflow 8";

/** One day's sync over a year that ends that day. Cathay numbers the rows by their place in the list. */
function capture(endDate: string, rows: readonly Row[], startDate = `2025${endDate.slice(4)}`): CanonicalFinancialDepositCapture {
  const scope = { startDate, endDate };
  return admitCathayDomesticDepositCapture({
    sourceConnectionId: "synthetic-connection",
    identityEpoch: "synthetic-epoch",
    authorityRoute: CATHAY_DOMESTIC_DEPOSIT_AUTHORITY,
    stream: CATHAY_DOMESTIC_DEPOSIT_STREAM,
    observedAt: `${endDate}T12:00:00+08:00`,
    syncState: { cursor: null },
    pages: [{
      accountNo: ACCOUNT,
      currency: "TWD",
      scope,
      pageOrdinal: 0,
      requestPageToken: null,
      nextPageToken: null,
      rawResponse: JSON.stringify({
        success: true,
        returnCode: "0000",
        content: {
          datas: [{
            queryStatus: "Success",
            accountNumber: ACCOUNT,
            count: rows.length,
            ...scope,
            details: rows.map((row, index) => ({ sequenceNumber: index + 1, ...row })),
          }],
        },
      }),
      contractFingerprint: CATHAY_DOMESTIC_DEPOSIT_AUTHORITY,
      preflightFingerprint: "synthetic-preflight-v1",
      absenceAuthority: "comparable-complete-range",
    }],
  });
}

/** The same sync as a version before ADR 0181 admitted it: each row identified by its place in the list. */
function captureByPlace(...sync: Parameters<typeof capture>): CanonicalFinancialDepositCapture {
  const admitted = capture(...sync);
  return {
    ...admitted,
    records: admitted.records.map((record, index) => {
      const place = String(index + 1);
      const { sequenceNumber: _place, ...payload } = JSON.parse(record.compactJson) as Record<string, string>;
      const compactJson = JSON.stringify({ sequenceNumber: place, ...payload });
      const identity = (kind: string, value: string) => cathayOpaqueIdentity(`cathay/domestic-deposit/${kind}/v1|${ACCOUNT}|${value}`);
      return {
        ...record,
        occurrenceKey: identity("occurrence", `${place}|${compactJson}`),
        collisionKey: identity("collision", `${place}|${compactJson}`),
        providerKey: identity("provider", place),
        contentHash: identity("content", compactJson),
        sequenceLexeme: place,
        compactJson,
      };
    }),
  };
}

async function withLedger(run: (store: PGliteStore) => Promise<void>): Promise<void> {
  const store = new PGliteStore(await createTestPGlite("ledger"));
  try {
    await run(store);
  } finally {
    await store.close();
  }
}

type Shown = Readonly<{ id: string; text: string; description: string | null }>;

/** The transactions the App shows, oldest first, and among alike ones the first admitted first. */
async function shown(store: PGliteStore): Promise<Shown[]> {
  const rows = await store.query<Shown>(
    `SELECT encode(financial.transaction_id, 'hex')::uuid::text AS id,
            revision.effective_on::text || ' ' || revision.direction || ' ' || revision.amount_coefficient AS text,
            revision.description
       FROM current_transactions current
       JOIN transaction_revisions revision ON revision.revision_id = current.revision_id
       JOIN financial_transactions financial ON financial.transaction_id = current.transaction_id
       JOIN canonical_commits created ON created.commit_id = financial.created_commit_id
      ORDER BY revision.effective_on, revision.direction, created.commit_sequence, financial.transaction_id`,
  );
  return rows.rows;
}

const texts = (rows: readonly Shown[]) => rows.map((row) => row.text);
const ids = (rows: readonly Shown[]) => rows.map((row) => row.id);

/**
 * Commit syncs as a version before ADR 0181 did. That version recognized no
 * earlier row under a new place, so the earlier rows are out of its sight here.
 */
async function commitByPlace(store: PGliteStore, ...syncs: readonly Readonly<Parameters<typeof capture>>[]): Promise<void> {
  for (const sync of syncs) {
    await store.query("UPDATE source_records SET record_kind = 'out-of-sight'");
    await commit(store, captureByPlace(...sync));
  }
  await store.query("UPDATE source_records SET record_kind = 'cathay-domestic-deposit'");
}

const commit = (store: PGliteStore, admitted: CanonicalFinancialDepositCapture) => commitPGliteCanonicalDepositCapture(store, { capture: admitted });

/** Write a note on a transaction, as a person does on its detail page. */
async function note(store: PGliteStore, transactionId: string): Promise<void> {
  await applyPGliteFinancialPageAction(store, {
    action: "annotate", kind: "note", transactionId, note: "SYNTHETIC NOTE", dataVersion: await readKnowledgePoint(store),
  });
}

test("a new transaction that renumbers the list on a later day is added and the others stay as they are", () => withLedger(async (store) => {
  await commit(store, capture("2026-08-17", [lunch, income]));
  const before = await shown(store);
  await commit(store, capture("2026-08-18", [refund, lunch, income]));
  const after = await shown(store);
  assert.deepEqual(texts(after), [INCOME, LUNCH, REFUND]);
  assert.deepEqual(ids(after).slice(0, 2), ids(before));
}));

/** Three syncs on three days, each renumbering the list, leave three copies of the income and two of the lunch. */
async function commitCopies(store: PGliteStore): Promise<Shown[]> {
  await commitByPlace(store,
    ["2026-07-01", [income]],
    ["2026-07-02", [lunch, income]],
    ["2026-08-18", [refund, lunch, income]],
  );
  const copies = await shown(store);
  assert.deepEqual(texts(copies), [INCOME, INCOME, INCOME, LUNCH, LUNCH, REFUND]);
  return copies;
}

test("the next sync leaves the first admitted copy of each transaction", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  const firstOfEach = [copies[0]!.id, copies[3]!.id, copies[5]!.id];
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, [refund, lunch, income]));
    const after = await shown(store);
    assert.deepEqual(texts(after), [INCOME, LUNCH, REFUND]);
    assert.deepEqual(ids(after), firstOfEach);
  }
}));

test("copies dated before the range of the next sync are withdrawn too", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await commit(store, capture("2026-08-19", [refund], "2026-08-11"));
  const after = await shown(store);
  assert.deepEqual(texts(after), [INCOME, LUNCH, REFUND]);
  assert.deepEqual(ids(after), [copies[0]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("a copy a second sync on the same day already withdrew is not the one that stays", () => withLedger(async (store) => {
  const late: Row = { ...lunch, txnDateTime: "2026-08-17T10:00:00", accountDate: "2026-08-17", balance: 440 };
  await commitByPlace(store,
    ["2026-08-17", [lunch, income]],
    ["2026-08-17", [late, lunch, income]],
    ["2026-08-18", [refund, late, lunch, income]],
  );
  const LATE = "2026-08-17 outflow 30";
  assert.deepEqual(texts(await shown(store)), [INCOME, INCOME, LUNCH, LUNCH, LATE, LATE, REFUND]);
  await commit(store, capture("2026-08-19", [refund], "2026-08-18"));
  assert.deepEqual(texts(await shown(store)), [INCOME, LUNCH, LATE, REFUND]);
}));

test("a withdrawn copy stays in the history and is not deleted", () => withLedger(async (store) => {
  await commitCopies(store);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  const stored = await store.query<{ count: number }>("SELECT count(*)::int AS count FROM financial_transactions");
  assert.equal(stored.rows[0]!.count, 6);
}));

test("rows alike in one list stay as many transactions as the list has", () => withLedger(async (store) => {
  const twins = [refund, lunch, lunch, income];
  await commitByPlace(store, ["2026-08-17", [lunch, lunch, income]], ["2026-08-18", twins]);
  // One lunch keeps its place from one list to the next, so three are stored.
  assert.deepEqual(texts(await shown(store)), [INCOME, INCOME, LUNCH, LUNCH, LUNCH, REFUND]);
  for (const [day, start] of [["2026-08-19", undefined], ["2026-08-20", undefined], ["2026-08-21", "2026-08-14"]] as const) {
    await commit(store, start ? capture(day, [refund], start) : capture(day, twins));
    assert.deepEqual(texts(await shown(store)), [INCOME, LUNCH, LUNCH, REFUND]);
  }
}));

test("the copy a person edited is the one that stays", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await note(store, copies[1]!.id);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("no copy a person edited is withdrawn", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await note(store, copies[1]!.id);
  await note(store, copies[2]!.id);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[2]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("a description the bank rewrote revises the transaction instead of adding it again", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  const rewritten = { ...lunch, description: "SYNTHETIC LUNCH, REWRITTEN" };
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, [refund, rewritten, income]));
    const after = await shown(store);
    assert.deepEqual(ids(after), [copies[0]!.id, copies[3]!.id, copies[5]!.id]);
    assert.equal(after[1]!.description, rewritten.description);
  }
}));

test("a transaction the bank lists again after its copies were withdrawn is not doubled", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await commit(store, capture("2026-08-19", [refund, income]));
  await commit(store, capture("2026-08-20", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[0]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("rows that differ in time, amount, direction or balance are not taken for copies", () => withLedger(async (store) => {
  const others: Row[] = [
    { ...lunch, txnDateTime: "2026-07-02T12:15:31" },
    { ...lunch, expendAmt: 31 },
    { ...lunch, expendAmt: null, incomeAmt: 30 },
    { ...lunch, balance: 440 },
  ];
  await commitByPlace(store, ["2026-08-17", [lunch]], ...others.map((other, index) => [`2026-08-${18 + index}`, [other]] as const));
  assert.equal((await shown(store)).length, 5);
  await commit(store, capture("2026-08-30", [refund], "2026-08-22"));
  assert.equal((await shown(store)).length, 6);
}));
