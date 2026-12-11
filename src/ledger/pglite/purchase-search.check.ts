import assert from "node:assert/strict";
import test from "node:test";
import { BANK_ROUTE, createSpendingCategoryFixture, freshPage, type SpendingCategoryFixture } from "./spending-test-fixture.ts";
import { commitPGliteSpendingRefundRevision } from "./spending-command.ts";
import { createPGliteSpendingQuery } from "./spending-query.ts";
import { matchPurchase, parsePurchaseSearch, purchaseSearchSubject } from "../canonical/purchase-search.ts";
import type { PurchaseRecord } from "../canonical/spending-purchase-report-core.ts";
import type { SpendingRecordPageDto, SpendingRecordPageRequest } from "../../lib/spending/model.ts";

/**
 * The record page search against its oracle: the complete Purchase report
 * filtered by the same matcher. Every page of a search, in order, must be
 * the oracle's list, and the first page's summary must be what the oracle's
 * records add up to.
 */

type Seeded = Readonly<{ fixture: SpendingCategoryFixture; ids: Readonly<Record<string, string>> }>;

async function seed(): Promise<Seeded> {
  const fixture = await createSpendingCategoryFixture();
  const louisa = await fixture.commitInvoice({
    stableKey: "PS00000001:2026-09-03", date: "2026-09-03", sellerName: "Louisa Coffee",
    items: [
      { sequence: 1, name: "拿鐵 大杯", amount: "130", quantity: "2", unitPrice: "65" },
      { sequence: 2, name: "拿鐵 折扣", amount: "-10" },
      { sequence: 3, name: "會員折扣", amount: "-5" },
      { sequence: 4, name: "司康", amount: "45" },
    ],
  });
  const family = await fixture.commitInvoice({
    stableKey: "PS00000002:2026-09-10", date: "2026-09-10", sellerName: "全家便利商店",
    items: [{ sequence: 1, name: "拿鐵 中杯", amount: "55" }, { sequence: 2, name: "飯糰", amount: "35" }],
  });
  const familyPayment = await fixture.addTransaction({ amount: "90", date: "2026-09-10", description: "全家 信義店", card: { consumeDate: "2026-09-10" } });
  await fixture.link(family, familyPayment);
  const market = await fixture.commitInvoice({
    stableKey: "PS00000003:2026-10-15", date: "2026-10-15", sellerName: "Market",
    items: [
      { sequence: 1, name: "拿鐵咖啡豆", amount: "300", quantity: "0.25", unitPrice: "1200" },
      { sequence: 2, name: "拿鐵 招待", amount: "0" },
      { sequence: 3, name: "鮮奶", amount: "90", quantity: "2", unitPrice: "45" },
    ],
  });
  const refunded = await fixture.addTransaction({ amount: "200", date: "2026-10-02", description: "LOUISA COFFEE TAIPEI", card: { consumeDate: "2026-10-02" } });
  await fixture.store.transaction((transaction) => commitPGliteSpendingRefundRevision(transaction, {
    stableRefundKey: "purchase-search/refund",
    transactionId: refunded,
    sourceRevisionKey: "refund-v1",
    revisionNumber: 1,
    revisionKind: "asserted",
    amount: { coefficient: "-100", scale: 0, currency: "TWD" },
    occurrence: { value: "2026-10-05", precision: "date", timeZone: "Asia/Taipei", basis: "source-occurrence" },
    authorityRoute: BANK_ROUTE,
    provenanceReference: "fixture/purchase-search/refund",
    evidence: { sourceProvesRefund: true },
  }));
  const starbucks = await fixture.commitInvoice({
    stableKey: "PS00000004:2026-11-20", date: "2026-11-20", sellerName: "Starbucks",
    items: [{ sequence: 1, name: "拿鐵 大杯", amount: "150" }],
  });
  const starbucksPayment = await fixture.addTransaction({ amount: "150", date: "2026-11-21", description: "STARBUCKS", card: { consumeDate: "2026-11-21" } });
  const taxi = await fixture.addTransaction({ amount: "1444", date: "2026-11-05", description: "Taxi" });
  const lastYear = await fixture.addTransaction({ amount: "80", date: "2025-12-28", description: "LOUISA COFFEE" });
  const sameDay = await fixture.addTransaction({ amount: "60", date: "2025-12-28", description: "Louisa Coffee 外帶" });
  return { fixture, ids: { louisa, family, familyPayment, market, refunded, starbucks, starbucksPayment, taxi, lastYear, sameDay } };
}

const byListOrder = (left: PurchaseRecord, right: PurchaseRecord) =>
  right.occurrence.value.localeCompare(left.occurrence.value) || left.purchaseId.localeCompare(right.purchaseId);

/** The oracle: every complete-report record the matcher finds, in record list order, with its Matched items. */
function oracle(records: readonly PurchaseRecord[], query: string, keep: (record: PurchaseRecord) => boolean = () => true) {
  const search = parsePurchaseSearch(query)!;
  return records
    .filter(keep)
    .flatMap((record) => {
      const matchedItems = matchPurchase(search, purchaseSearchSubject(record));
      return matchedItems === null ? [] : [{ record, matchedItems }];
    })
    .sort((left, right) => byListOrder(left.record, right.record));
}

type Page = SpendingRecordPageDto;

async function walk(read: (request: Omit<SpendingRecordPageRequest, "knowledgeAt">) => Promise<Page>, request: Omit<SpendingRecordPageRequest, "knowledgeAt">) {
  const pages: Page[] = [await read({ ...request, limit: 2 })];
  while (pages.at(-1)!.nextCursor) {
    assert.ok(pages.length < 20, "the keyset ends");
    pages.push(await read({ ...request, limit: 2, cursor: pages.at(-1)!.nextCursor }));
  }
  assert.ok(pages.slice(1).every((page) => page.summary === null), "only the first page carries the summary");
  return { summary: pages[0]!.summary, records: pages.flatMap((page) => page.records) };
}

const total = (amounts: readonly ({ coefficient: string; scale: number } | null)[]) =>
  amounts.reduce((sum, amount) => {
    if (!amount) return sum;
    assert.equal(amount.scale, 0, "the fixture lists whole TWD amounts");
    return sum + BigInt(amount.coefficient);
  }, 0n);

/** The summary the oracle's records add up to, computed without the summarizer. */
function expectedSummary(found: ReturnType<typeof oracle>) {
  const holding = found.filter((entry) => entry.matchedItems.length > 0);
  const matched = holding.flatMap((entry) => entry.matchedItems);
  const positive = matched.filter((item) => item.amount !== null && BigInt(item.amount.coefficient) > 0n);
  const whole = positive.every((item) => item.quantity !== null && item.quantity.scale === 0);
  const prices = new Map<string, { name: string; prices: bigint[] }>();
  for (const item of matched) {
    if (item.name === null || !item.unitPrice || BigInt(item.unitPrice.coefficient) <= 0n) continue;
    const key = item.name.normalize("NFKC").toLowerCase().trim().split(/\s+/u).join(" ");
    const entry = prices.get(key) ?? { name: item.name, prices: [] };
    entry.prices.push(BigInt(item.unitPrice.coefficient));
    prices.set(key, entry);
  }
  return {
    count: found.length,
    counted: total(found.map((entry) => entry.record.amount)),
    possibleDuplicate: found.some((entry) => entry.record.possibleDuplicate),
    items: holding.length === 0 ? null : {
      purchaseCount: holding.length,
      amount: total(matched.map((item) => item.amount)),
      quantity: positive.length > 0 && whole ? total(positive.map((item) => item.quantity)) : null,
      unitPrices: [...prices.values()].map(({ name, prices: [latest, ...rest] }) => ({
        name,
        latest,
        lowest: rest.reduce((low, price) => price < low ? price : low, latest!),
        highest: rest.reduce((high, price) => price > high ? price : high, latest!),
      })),
      excludesSeparateDiscounts: holding.some((entry) => entry.record.items.some((item) =>
        !entry.matchedItems.includes(item) && item.amount !== null && BigInt(item.amount.coefficient) < 0n)),
    },
  };
}

function summaryValues(summary: Page["summary"]) {
  assert.ok(summary, "a search's first page carries its summary");
  assert.ok(summary.counted.every((amount) => amount.currency === "TWD"));
  const items = summary.items;
  return {
    count: summary.count,
    counted: total(summary.counted),
    possibleDuplicate: summary.possibleDuplicate,
    items: items === null ? null : {
      purchaseCount: items.purchaseCount,
      amount: total([items.amount]),
      quantity: items.quantity === null ? null : total([items.quantity]),
      unitPrices: items.unitPrices.map((price) => ({
        name: price.name,
        latest: total([price.latest]),
        lowest: total([price.lowest]),
        highest: total([price.highest]),
      })),
      excludesSeparateDiscounts: items.excludesSeparateDiscounts,
    },
  };
}

test("every page of a month search and an all-months search follows the complete report, and the summary sums it", async () => {
  const { fixture, ids } = await seed();
  try {
    const query = createPGliteSpendingQuery(fixture.store);
    const knowledgeAt = await fixture.knowledgeAt();
    const read = (request: Omit<SpendingRecordPageRequest, "knowledgeAt">) => query.recordPage({ knowledgeAt, ...request }).then(freshPage);
    const complete = (await query.current()).purchaseReport.records;
    const inMonth = (month: string) => (record: PurchaseRecord) => record.occurrence.value.startsWith(`${month}-`);
    const unclassified = new Set((await walk(read, { month: "2026-09", categoryCodes: ["unclassified"] })).records.map((record) => record.purchaseId));
    const cases: readonly [string, Omit<SpendingRecordPageRequest, "knowledgeAt">, (record: PurchaseRecord) => boolean][] = [
      ["month", { month: "2026-09", query: "拿鐵" }, inMonth("2026-09")],
      ["all months", { month: null, query: "拿鐵" }, () => true],
      ["refund and last year", { month: null, query: "louisa" }, () => true],
      ["two words in one item", { month: null, query: "拿鐵 大杯" }, () => true],
      ["merchant and item", { month: null, query: "全家 拿鐵" }, () => true],
      ["amount", { month: null, query: "1,444" }, () => true],
      ["day", { month: "2026-09", day: "2026-09-10", query: "拿鐵" }, (record) => record.occurrence.value.startsWith("2026-09-10")],
      ["linked", { month: null, basis: "linked", query: "拿鐵" }, (record) => record.basis === "linked"],
      ["category", { month: "2026-09", categoryCodes: ["unclassified"], query: "拿鐵" }, (record) => unclassified.has(record.purchaseId)],
    ];
    for (const [label, request, keep] of cases) {
      const found = oracle(complete, request.query!, keep);
      const walked = await walk(read, request);
      assert.deepEqual(walked.records.map((record) => record.purchaseId), found.map((entry) => entry.record.purchaseId), `${label}: ids in list order`);
      assert.deepEqual(summaryValues(walked.summary), expectedSummary(found), `${label}: summary`);
    }

    const latte = summaryValues((await read({ month: null, query: "拿鐵" })).summary);
    assert.deepEqual(latte, {
      count: 4,
      counted: 790n,
      possibleDuplicate: true,
      items: {
        purchaseCount: 4,
        amount: 625n,
        quantity: null,
        unitPrices: [
          { name: "拿鐵 大杯", latest: 150n, lowest: 65n, highest: 150n },
          { name: "拿鐵咖啡豆", latest: 1200n, lowest: 1200n, highest: 1200n },
          { name: "拿鐵 中杯", latest: 55n, lowest: 55n, highest: 55n },
        ],
        excludesSeparateDiscounts: true,
      },
    }, "the matched discount subtracts, the fractional quantity leaves the quantity out, each name keeps its own unit prices, and the zero price is no unit price");
    assert.deepEqual(summaryValues((await read({ month: null, query: "拿鐵 大杯" })).summary).items, {
      purchaseCount: 2, amount: 280n, quantity: 3n, unitPrices: [{ name: "拿鐵 大杯", latest: 150n, lowest: 65n, highest: 150n }], excludesSeparateDiscounts: true,
    });
    const louisa = await read({ month: null, query: "louisa", limit: 100 });
    assert.deepEqual(louisa.records.map((record) => record.basis), ["refund", "invoice", "bank-transaction", "bank-transaction"]);
    assert.deepEqual(louisa.records.slice(2).map((record) => record.transaction?.transactionId).sort(), [ids.lastYear, ids.sameDay].sort());
    assert.deepEqual(summaryValues(louisa.summary).counted, 200n, "the counted refund reduces the total");
    assert.equal(summaryValues((await read({ month: "2026-09", query: "拿鐵" })).summary).possibleDuplicate, false);
    assert.deepEqual((await read({ month: null, query: "拿鐵 鮮奶" })).records, [], "the leftover words never spread over two items");
    assert.equal((await read({ month: "2026-09" })).summary, null, "a page without a search has no summary");

    const bar = await fixture.addTransaction({ amount: "70", date: "2026-12-01", description: "拿鐵 Bar" });
    const next = await fixture.knowledgeAt();
    const after = freshPage(await query.recordPage({ knowledgeAt: next, month: null, query: "拿鐵", limit: 1 }));
    assert.deepEqual([after.records[0]?.transaction?.transactionId, after.summary?.count], [bar, 5], "a new version searches its own rows");
  } finally {
    await fixture.close();
  }
});
