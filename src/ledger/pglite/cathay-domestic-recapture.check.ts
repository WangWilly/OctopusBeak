import assert from "node:assert/strict";
import test from "node:test";
import {
  admitCathayDomesticDepositCapture,
  CATHAY_DOMESTIC_DEPOSIT_AUTHORITY,
  CATHAY_DOMESTIC_DEPOSIT_STREAM,
  cathayOpaqueIdentity,
} from "../canonical/cathay-domestic-deposit-admission.ts";
import type { CanonicalFinancialDepositCapture } from "../canonical/canonical-financial-deposit-admission.ts";
import { createTestPGlite, type TestBaseline } from "./baseline-test-template.ts";
import { insertPGliteCanonicalCommit } from "./canonical-commit.ts";
import { applyPgliteCashFlowTransferSchema } from "./cash-flow-transfer.ts";
import { commitPGliteCanonicalDepositCapture } from "./deposit.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { applyPgliteManualAssetsSchema } from "./manual-assets.ts";
import { applyPGliteFinancialPageAction } from "./spending-command.ts";
import { createSpendingCategoryFixture } from "./spending-test-fixture.ts";
import { PGliteStore } from "./transaction.ts";

type Row = Readonly<{
  txnDateTime: string;
  accountDate: string;
  description: string;
  expendAmt: number | null;
  incomeAmt: number | null;
  balance: number;
}>;

const ACCOUNT = "1".repeat(12);
const OTHER_ACCOUNT = "2".repeat(12);
const income: Row = { txnDateTime: "2026-07-01T09:00:00", accountDate: "2026-07-01", description: "SYNTHETIC INCOME", expendAmt: null, incomeAmt: 500, balance: 500 };
const lunch: Row = { txnDateTime: "2026-07-02T12:15:30", accountDate: "2026-07-02", description: "SYNTHETIC LUNCH", expendAmt: 30, incomeAmt: null, balance: 470 };
const refund: Row = { txnDateTime: "2026-08-18T11:45:00", accountDate: "2026-08-18", description: "SYNTHETIC REFUND", expendAmt: null, incomeAmt: 8, balance: 478 };

const INCOME = "2026-07-01 inflow 500";
const LUNCH = "2026-07-02 outflow 30";
const REFUND = "2026-08-18 inflow 8";

/** One day's sync over a year that ends that day. Cathay numbers the rows by their place in the list. */
function capture(endDate: string, rows: readonly Row[], startDate = `2025${endDate.slice(4)}`, account = ACCOUNT): CanonicalFinancialDepositCapture {
  const scope = { startDate, endDate };
  return admitCathayDomesticDepositCapture({
    sourceConnectionId: "synthetic-connection",
    identityEpoch: "synthetic-epoch",
    authorityRoute: CATHAY_DOMESTIC_DEPOSIT_AUTHORITY,
    stream: CATHAY_DOMESTIC_DEPOSIT_STREAM,
    observedAt: `${endDate}T12:00:00+08:00`,
    syncState: { cursor: null },
    pages: [{
      accountNo: account,
      accountNumber: { kind: "depository-account", value: account, evidenceVersion: "cathay/domestic-deposit/account-number/v1", sourceField: "accountNumber" },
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
            accountNumber: account,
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

/**
 * The same sync as a version before ADR 0181 admitted it: each row identified by
 * its place in the list. Before ADR 0126 the payload held the provider's
 * `accountDate` instead of `accountingDate`, see {@link commitBeforeAdr0126}.
 */
function captureByPlace(sync: Readonly<Parameters<typeof capture>>, beforeAdr0126 = false): CanonicalFinancialDepositCapture {
  const admitted = capture(...sync);
  return {
    ...admitted,
    records: admitted.records.map((record, index) => {
      const place = String(index + 1);
      const { accountingDate, ...payload } = JSON.parse(record.compactJson) as Record<string, string>;
      const date = beforeAdr0126 ? { accountDate: `${accountingDate}T00:00:00` } : { accountingDate };
      const compactJson = JSON.stringify({ sequenceNumber: place, ...date, ...payload });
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

async function withLedger(run: (store: PGliteStore) => Promise<void>, baseline: TestBaseline = "ledger"): Promise<void> {
  const store = new PGliteStore(await createTestPGlite(baseline));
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
  await commitUnseen(store, syncs.map((sync) => captureByPlace(sync)));
}

async function commitUnseen(store: PGliteStore, captures: readonly CanonicalFinancialDepositCapture[]): Promise<void> {
  for (const admitted of captures) {
    await store.query("UPDATE source_records SET record_kind = 'out-of-sight' WHERE record_kind = 'cathay-domestic-deposit'");
    await commit(store, admitted);
  }
  await store.query("UPDATE source_records SET record_kind = 'cathay-domestic-deposit' WHERE record_kind = 'out-of-sight'");
}

/** Commit a sync as a version before ADR 0126 did: the place in the list is also the identity of the transaction. */
async function commitBeforeAdr0126(store: PGliteStore, ...sync: Parameters<typeof capture>): Promise<void> {
  const admitted = captureByPlace(sync, true);
  for (const record of admitted.records)
    await store.query("UPDATE financial_transactions SET source_sequence = $1 WHERE source_sequence = $2", [record.occurrenceKey, record.sequenceLexeme]);
  await commitUnseen(store, [admitted]);
  await store.query(
    `UPDATE financial_transactions financial SET source_sequence = record.sequence_lexeme
       FROM source_records record WHERE record.occurrence_key = financial.source_sequence`,
  );
}

const commit = (store: PGliteStore, admitted: CanonicalFinancialDepositCapture) => commitPGliteCanonicalDepositCapture(store, { capture: admitted });

/** Do what a person does on a page, at the current data version. */
const act = async (store: PGliteStore, action: Readonly<Record<string, unknown>>) =>
  applyPGliteFinancialPageAction(store, { ...action, dataVersion: await readKnowledgePoint(store) } as Parameters<typeof applyPGliteFinancialPageAction>[1]);

/** Write a note on a transaction, or clear it. */
const note = (store: PGliteStore, transactionId: string, text: string | null = "SYNTHETIC NOTE") =>
  act(store, { action: "annotate", kind: "note", transactionId, note: text });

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

const LATER_SYNCS: readonly (readonly [where: string, sync: Readonly<Parameters<typeof capture>>])[] = [
  ["inside", ["2026-08-19", [refund, lunch, income]]],
  ["before", ["2026-08-19", [refund], "2026-08-11"]],
];

for (const [where, sync] of LATER_SYNCS)
  test(`copies stored before ADR 0126 are withdrawn too, ${where} the range of the sync`, () => withLedger(async (store) => {
    await commitBeforeAdr0126(store, "2026-07-02", [lunch, income]);
    await commitByPlace(store, ["2026-08-10", [lunch, income]], ["2026-08-18", [refund, lunch, income]]);
    const copies = await shown(store);
    assert.deepEqual(texts(copies), [INCOME, INCOME, INCOME, LUNCH, LUNCH, LUNCH, REFUND]);
    for (let run = 0; run < 2; run += 1) {
      await commit(store, capture(...sync));
      assert.deepEqual(ids(await shown(store)), [copies[0]!.id, copies[3]!.id, copies[6]!.id]);
    }
  }));

test("two rows that differ only in their balance stay two after a version before ADR 0126 renumbered them", () => withLedger(async (store) => {
  const next = { ...lunch, balance: 440 };
  await commitBeforeAdr0126(store, "2026-07-02", [next, lunch]);
  await commitBeforeAdr0126(store, "2026-08-10", [{ ...refund, txnDateTime: "2026-08-09T10:00:00", accountDate: "2026-08-09" }, next, lunch]);
  const before = await shown(store);
  assert.deepEqual(texts(before), [LUNCH, LUNCH, "2026-08-09 inflow 8"]);
  await commit(store, capture("2026-08-19", [refund], "2026-08-11"));
  assert.deepEqual(ids(await shown(store)).slice(0, 3), ids(before));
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

test("rows alike in one list stay after a person edits a later copy of one", () => withLedger(async (store) => {
  await commitByPlace(store, ["2026-08-10", [lunch, lunch, income]], ["2026-08-18", [refund, income, lunch, lunch]]);
  const lunches = (await shown(store)).filter((row) => row.text === LUNCH);
  assert.equal(lunches.length, 4);
  await note(store, lunches[3]!.id);
  for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
    await commit(store, capture(day, [], `2026-11-${day.slice(8)}`));
    const after = (await shown(store)).filter((row) => row.text === LUNCH);
    assert.equal(after.length, 2);
    assert.ok(ids(after).includes(lunches[3]!.id));
  }
}));

test("the copy a person edited is the one that stays", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await note(store, copies[1]!.id);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("a note stays with its description where two rows differ only in that", () => withLedger(async (store) => {
  const supper = { ...lunch, description: "SYNTHETIC SUPPER" };
  await commitByPlace(store, ["2026-08-18", [lunch, supper]]);
  const noted = (await shown(store)).find((row) => row.description === supper.description)!;
  await note(store, noted.id);
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, [lunch, supper]));
    const after = await shown(store);
    assert.equal(after.length, 2);
    assert.equal(after.find((row) => row.id === noted.id)?.description, supper.description);
  }
}));

test("copies a person edited differently all stay", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  await note(store, copies[1]!.id, "SYNTHETIC NOTE A");
  await note(store, copies[2]!.id, "SYNTHETIC NOTE B");
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, [refund, lunch, income]));
    assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[2]!.id, copies[3]!.id, copies[5]!.id]);
  }
}));

test("one of the copies a person edited alike stays, with the edit", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  for (const copy of copies.slice(1, 3)) await note(store, copy.id);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[3]!.id, copies[5]!.id]);
  // Taking the edits back on the one that stayed does not bring back another copy that still has them.
  await note(store, copies[1]!.id, null);
  await commit(store, capture("2026-08-20", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[3]!.id, copies[5]!.id]);
}));

test("a copy a person edited comes back when a second sync on the same day had withdrawn it", () => withLedger(async (store) => {
  await commitByPlace(store, ["2026-08-18", [lunch]]);
  const [edited] = await shown(store);
  await note(store, edited!.id);
  await commitByPlace(store, ["2026-08-18", [refund, lunch]]);
  assert.ok(!ids(await shown(store)).includes(edited!.id));
  await commit(store, capture("2026-08-19", [refund, lunch]));
  const after = await shown(store);
  assert.deepEqual(texts(after), [LUNCH, REFUND]);
  assert.equal(after[0]!.id, edited!.id);
}));

test("copies a person split differently both stay", () => withLedger(async (store) => {
  const fee: Row = { ...lunch, description: "跨行費用" };
  await commitByPlace(store, ["2026-07-02", [fee]], ["2026-08-18", [refund, fee]]);
  const copies = await shown(store);
  for (const [index, amounts] of [["10", "20"], ["20", "10"]].entries())
    await act(store, {
      action: "allocate", kind: "allocation", purchaseId: `transaction:${copies[index]!.id}`,
      components: ["dining", "food_and_groceries"].map((categoryCode, part) => ({ categoryCode, amount: { coefficient: amounts[part], scale: 0, currency: "TWD" } })),
    });
  await commit(store, capture("2026-08-19", [refund, fee]));
  assert.deepEqual(ids(await shown(store)), ids(copies));
}, "full"));

test("a copy whose edit a person took back is withdrawn beside one that still has an edit", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  for (const text of ["SYNTHETIC NOTE", null]) await note(store, copies[1]!.id, text);
  await note(store, copies[2]!.id);
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[2]!.id, copies[3]!.id, copies[5]!.id]);
}));

for (const [decision, kind] of [["pair", "transfer_pair"], ["deny", "transfer_deny"]] as const)
  test(`the copy with a transfer decision (${decision}) is the one that stays`, () => withLedger(async (store) => {
    const transferOut: Row = { ...lunch, description: "網銀轉帳", expendAmt: 300, balance: 200 };
    const transferIn: Row = { ...lunch, expendAmt: null, incomeAmt: 300, balance: 300 };
    await commitByPlace(store, ["2026-07-02", [transferOut]], ["2026-08-18", [refund, transferOut]]);
    await commit(store, capture("2026-08-18", [transferIn], undefined, OTHER_ACCOUNT));
    const [received, , laterCopy] = await shown(store);
    await act(store, { action: decision, kind, outflowTransactionId: laterCopy!.id, inflowTransactionId: received!.id });
    await commit(store, capture("2026-08-19", [refund, transferOut]));
    assert.deepEqual(ids(await shown(store)).slice(0, 2), [received!.id, laterCopy!.id]);
    assert.equal((await shown(store)).length, 3);
  }, "full"));

test("the copy with a rejected match is the one that stays, unless the rejection was taken back", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  const decide = (copy: Shown, event: "rejected" | "withdrawn") => store.transaction(async (transaction) => {
    const { id } = await insertPGliteCanonicalCommit(transaction, { kind: "user_assertion", authorityRoute: "user/local", time: { kind: "after-latest" } });
    await transaction.query(
      `INSERT INTO kind_evidence_rejection_events(event_id, transaction_id, match_kind, event_kind, user_id, commit_id)
       VALUES (decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), decode(replace($1, '-', ''), 'hex'), 'account-number', $2, 'local-user', $3)`,
      [copy.id, event, id],
    );
  });
  await decide(copies[0]!, "rejected");
  await decide(copies[0]!, "withdrawn");
  await decide(copies[1]!, "rejected");
  await commit(store, capture("2026-08-19", [refund, lunch, income]));
  assert.deepEqual(ids(await shown(store)), [copies[1]!.id, copies[3]!.id, copies[5]!.id]);
}, "full"));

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

test("an accounting date the bank changed revises the transaction instead of adding it again", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, [refund, { ...lunch, accountDate: "2026-07-03" }, income]));
    const after = await shown(store);
    assert.deepEqual(texts(after), [INCOME, "2026-07-03 outflow 30", REFUND]);
    assert.deepEqual(ids(after), [copies[0]!.id, copies[3]!.id, copies[5]!.id]);
  }
}));

test("descriptions the bank rewrote on several rows at once revise each transaction", () => withLedger(async (store) => {
  const copies = await commitCopies(store);
  const rewritten = [refund, lunch, income].map((row) => ({ ...row, description: `${row.description}, REWRITTEN` }));
  for (const day of ["2026-08-19", "2026-08-20"]) {
    await commit(store, capture(day, rewritten));
    const after = await shown(store);
    assert.deepEqual(ids(after), [copies[0]!.id, copies[3]!.id, copies[5]!.id]);
    assert.deepEqual(after.map((row) => row.description), [income, lunch, refund].map((row) => `${row.description}, REWRITTEN`));
  }
}));

test("the copy a person edited stays even where another copy has the description the bank gives now", () => withLedger(async (store) => {
  const rewritten = { ...lunch, description: "SYNTHETIC LUNCH, REWRITTEN" };
  await commitByPlace(store, ["2026-08-17", [lunch]], ["2026-08-18", [refund, rewritten]]);
  const [edited] = await shown(store);
  await note(store, edited!.id);
  await commit(store, capture("2026-08-19", [refund, rewritten]));
  const after = await shown(store);
  assert.deepEqual(texts(after), [LUNCH, REFUND]);
  assert.deepEqual([after[0]!.id, after[0]!.description], [edited!.id, rewritten.description]);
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

for (const listed of [true, false])
  test(`the copy that stays is matched again with its other account, ${listed ? "inside" : "before"} the range of the sync`, async () => {
    const fixture = await createSpendingCategoryFixture();
    const { store } = fixture;
    try {
      await applyPgliteManualAssetsSchema(store);
      await applyPgliteCashFlowTransferSchema(store);
      const received: Row = { ...lunch, description: "網銀轉帳", expendAmt: null, incomeAmt: 5000, balance: 7000 };
      await commitByPlace(store, ["2026-07-02", [received]], ["2026-08-18", [refund, received]]);
      await fixture.addTransaction({
        amount: "5000", direction: "outflow", date: received.accountDate, description: `跨行轉出 · 00${ACCOUNT}`,
        account: "3".repeat(14), accountStream: { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" },
      });
      const kinds = async () => (await store.query<{ kind: string }>(
        `SELECT enrichment.value_text AS kind
           FROM current_transaction_enrichment enrichment
           JOIN current_transactions current ON current.transaction_id = enrichment.transaction_id
          WHERE enrichment.field_name = 'kind' AND EXISTS (
                SELECT 1 FROM financial_transactions financial
                  JOIN source_records record ON record.occurrence_key = financial.source_sequence
                 WHERE financial.transaction_id = enrichment.transaction_id AND record.description = $1)`,
        [received.description],
      )).rows.map((row) => row.kind);
      assert.equal((await kinds()).length, 2);
      assert.ok(!(await kinds()).includes("transfer.internal"), "two copies leave the counterpart ambiguous");
      await commit(store, listed ? capture("2026-08-19", [refund, received]) : capture("2026-08-19", [refund], "2026-08-11"));
      assert.deepEqual(await kinds(), ["transfer.internal"]);
    } finally {
      await fixture.close();
    }
  });
