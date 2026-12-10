import assert from "node:assert/strict";
import test from "node:test";
import type { CanonicalSpendingTransaction } from "../canonical/canonical-spending-contracts.ts";
import { setPGliteSpendingPurchaseAllocationInTransaction, setPGliteSpendingPurchaseCategory } from "./purchase-category-command.ts";
import { querySpendingReport } from "./spending-facts.ts";
import { createSpendingCategoryFixture, type SpendingCategoryFixture } from "./spending-test-fixture.ts";
import { addPGliteTransactionTag, removePGliteTransactionTag } from "./transaction-detail-command.ts";

const SEPTEMBER = { startDate: "2026-09-01", endDate: "2026-09-30" } as const;

async function withFixture(run: (fixture: SpendingCategoryFixture) => Promise<void>) {
  const fixture = await createSpendingCategoryFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.close();
  }
}

async function setCategory(fixture: SpendingCategoryFixture, transactionId: string, categoryCode: string | null) {
  await setPGliteSpendingPurchaseCategory(fixture.store, { purchaseId: `transaction:${transactionId}`, knowledgeAt: await fixture.knowledgeAt(), categoryCode });
}

async function allocate(fixture: SpendingCategoryFixture, transactionId: string, parts: readonly (readonly [string, string])[]) {
  const knowledgeAt = await fixture.knowledgeAt();
  await fixture.store.transaction((transaction) => setPGliteSpendingPurchaseAllocationInTransaction(transaction, {
    purchaseId: `transaction:${transactionId}`,
    knowledgeAt,
    components: parts.map(([categoryCode, coefficient]) => ({ categoryCode, amount: { coefficient, scale: 0, currency: "TWD" } })),
  }));
}

async function tag(fixture: SpendingCategoryFixture, transactionId: string, label: string): Promise<string> {
  return (await fixture.store.transaction((transaction) => addPGliteTransactionTag(transaction, { transactionId, label }))).tagId;
}

async function untag(fixture: SpendingCategoryFixture, transactionId: string, tagId: string) {
  await fixture.store.transaction((transaction) => removePGliteTransactionTag(transaction, { transactionId, tagId }));
}

async function read(fixture: SpendingCategoryFixture, kind: "current" | "historical", knowledgeAt?: number): Promise<ReadonlyMap<string, CanonicalSpendingTransaction>> {
  const report = await querySpendingReport(fixture.store, kind, knowledgeAt ?? await fixture.knowledgeAt(), null, SEPTEMBER);
  return new Map(report.transactions.map((row) => [row.transactionId, row]));
}

function userCategory(rows: ReadonlyMap<string, CanonicalSpendingTransaction>, transactionId: string): string | null {
  const row = rows.get(transactionId);
  assert.ok(row, "the transaction is read");
  const categorization = row.categorization;
  if (categorization.mode === "absent" || categorization.origin !== "user") return null;
  return categorization.mode === "single"
    ? categorization.categoryCode ?? null
    : `allocated:${(categorization.components ?? []).map((component) => `${component.categoryCode}=${component.coefficient}`).join(",")}`;
}

function tagLabels(rows: ReadonlyMap<string, CanonicalSpendingTransaction>, transactionId: string): readonly string[] {
  const row = rows.get(transactionId);
  assert.ok(row, "the transaction is read");
  return row.tags.map((entry) => entry.label);
}

test("historical Spending reads each user category as the person had set it at the knowledge point", async () => {
  await withFixture(async (fixture) => {
    const changed = await fixture.addTransaction({ amount: "500", date: "2026-09-03" });
    const cleared = await fixture.addTransaction({ amount: "600", date: "2026-09-04" });
    const later = await fixture.addTransaction({ amount: "700", date: "2026-09-05" });
    await setCategory(fixture, changed, "dining");
    await setCategory(fixture, cleared, "dining");
    const first = await fixture.knowledgeAt();

    await setCategory(fixture, changed, "healthcare");
    await setCategory(fixture, cleared, null);
    await setCategory(fixture, later, "education");

    const atFirst = await read(fixture, "historical", first);
    assert.equal(userCategory(atFirst, changed), "dining", "a category changed after the knowledge point reads as it was");
    assert.equal(userCategory(atFirst, cleared), "dining", "a category cleared after the knowledge point still reads");
    assert.equal(userCategory(atFirst, later), null, "a category set after the knowledge point is absent");

    const current = await read(fixture, "current");
    assert.deepEqual([changed, cleared, later].map((id) => userCategory(current, id)), ["healthcare", null, "education"]);
  });
});

test("historical Spending reads a category allocation as it stood at the knowledge point, against the revision read there", async () => {
  await withFixture(async (fixture) => {
    const replaced = await fixture.addTransaction({ amount: "700", date: "2026-09-06" });
    const revised = await fixture.addTransaction({ amount: "500", date: "2026-09-07" });
    await allocate(fixture, replaced, [["dining", "300"], ["healthcare", "400"]]);
    await allocate(fixture, revised, [["dining", "300"], ["healthcare", "200"]]);
    const first = await fixture.knowledgeAt();

    await setCategory(fixture, replaced, "dining");
    await fixture.reviseTransaction(revised, { amount: "510", date: "2026-09-07" });

    const atFirst = await read(fixture, "historical", first);
    assert.equal(userCategory(atFirst, replaced), "allocated:dining=300,healthcare=400", "an allocation replaced later reads as it was");
    assert.equal(userCategory(atFirst, revised), "allocated:dining=300,healthcare=200", "an allocation fits the revision read at its knowledge point");

    const current = await read(fixture, "current");
    assert.equal(userCategory(current, replaced), "dining");
    assert.equal(userCategory(current, revised), null, "an allocation no longer fits the revised amount");
    assert.equal(userCategory(await read(fixture, "historical"), revised), null, "nor does it fit the revision a later historical read selects");
  });
});

test("historical Spending reads the Transaction Tags a transaction had at the knowledge point", async () => {
  await withFixture(async (fixture) => {
    const tagged = await fixture.addTransaction({ amount: "800", date: "2026-09-08" });
    const other = await fixture.addTransaction({ amount: "850", date: "2026-09-09" });
    const trip = await tag(fixture, tagged, "Trip");
    await tag(fixture, other, "Work");
    const first = await fixture.knowledgeAt();

    await tag(fixture, tagged, "Work");
    await tag(fixture, tagged, "Home");
    await untag(fixture, tagged, trip);

    const atFirst = await read(fixture, "historical", first);
    assert.deepEqual(tagLabels(atFirst, tagged), ["Trip"],
      "a Tag removed after the knowledge point is present, and Tags put on after it are absent");
    assert.deepEqual(tagLabels(atFirst, other), ["Work"]);
    assert.deepEqual(tagLabels(await read(fixture, "current"), tagged), ["Home", "Work"]);
  });
});

test("a historical read at the current knowledge point selects the same user categories and Tags as the current read", async () => {
  await withFixture(async (fixture) => {
    const single = await fixture.addTransaction({ amount: "500", date: "2026-09-03" });
    const allocated = await fixture.addTransaction({ amount: "700", date: "2026-09-05" });
    const revised = await fixture.addTransaction({ amount: "800", date: "2026-09-06" });
    const plain = await fixture.addTransaction({ amount: "900", date: "2026-09-07" });
    await setCategory(fixture, single, "dining");
    await setCategory(fixture, single, "healthcare");
    await allocate(fixture, allocated, [["dining", "300"], ["healthcare", "400"]]);
    await allocate(fixture, revised, [["dining", "500"], ["healthcare", "300"]]);
    await fixture.reviseTransaction(revised, { amount: "810", date: "2026-09-06" });
    const trip = await tag(fixture, single, "Trip");
    await tag(fixture, allocated, "trip");
    await tag(fixture, allocated, "Work");
    await untag(fixture, single, trip);
    await tag(fixture, single, "Trip");

    const current = await read(fixture, "current");
    const historical = await read(fixture, "historical");
    for (const id of [single, allocated, revised, plain]) {
      assert.deepEqual(historical.get(id)?.categorization, current.get(id)?.categorization);
      assert.deepEqual(historical.get(id)?.tags, current.get(id)?.tags);
    }
    assert.deepEqual([single, allocated, revised, plain].map((id) => userCategory(current, id)),
      ["healthcare", "allocated:dining=300,healthcare=400", null, null]);
    assert.deepEqual([single, allocated, revised, plain].map((id) => tagLabels(current, id)),
      [["Trip"], ["Trip", "Work"], [], []]);
  });
});
