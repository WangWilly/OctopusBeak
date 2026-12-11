import assert from "node:assert/strict";
import test from "node:test";
import {
  countedForDisplay,
  highlightRuns,
  manualPurchasesShown,
  matchedItemLines,
  matchedLineAmount,
  parsePurchaseSearch,
  searchSummaryWithManual,
  unitPriceRange,
  type PurchaseSearchSummary,
} from "./purchase-search-view.ts";
import type { ManualSpendingPurchase } from "./manual-spending.ts";
import type { SpendingPurchaseItemView, SpendingPurchaseRecordView } from "./purchase-matching.ts";

const twd = (coefficient: string) => ({ coefficient, scale: 0, currency: "TWD" });
const search = (query: string) => parsePurchaseSearch(query)!;

function item(itemId: string, name: string | null): SpendingPurchaseItemView {
  return { itemId, name, quantity: { coefficient: "1", scale: 0 }, unitPrice: twd("65"), amount: twd("65"), sourceFacts: {} };
}

function invoiceRecord(sellerName: string, items: readonly SpendingPurchaseItemView[]): SpendingPurchaseRecordView {
  return {
    purchaseId: "invoice:i1",
    basis: "invoice",
    amount: twd("325"),
    occurrence: { value: "2026-10-03T12:00", precision: "minute", timeZone: "Asia/Taipei", basis: "purchase-date" },
    description: sellerName,
    invoice: { invoiceId: "i1", revision: { invoiceNumber: "AB12345678", seller: { name: sellerName }, occurrence: { value: "2026-10-03T12:00" }, total: twd("325"), items } },
    transaction: null,
    items,
    possibleDuplicate: false,
    candidateIds: [],
    link: null,
    difference: null,
    refund: null,
    category: { mode: "absent" },
    itemCategorizations: [],
    paymentSource: null,
  };
}

test("a record lists at most three Matched items and counts the rest", () => {
  const lattes = ["拿鐵 大杯", "拿鐵 中杯", "冰拿鐵", "燕麥拿鐵", "拿鐵 小杯"].map((name, index) => item(`i${index}`, name));
  const matched = matchedItemLines(invoiceRecord("Cafe", [...lattes, item("scone", "司康")]), search("拿鐵"));
  assert.deepEqual(matched.lines.map((line) => line.name), ["拿鐵 大杯", "拿鐵 中杯", "冰拿鐵"]);
  assert.equal(matched.more, 2);
  assert.deepEqual(matchedItemLines(invoiceRecord("Cafe", lattes.slice(0, 3)), search("拿鐵")).more, 0);
  assert.deepEqual(matchedItemLines(invoiceRecord("Cafe", [item("scone", "司康")]), search("cafe")).lines, [], "a seller match holds no item line");
});

test("the words a name holds are marked where the name shows them, full-width forms included", () => {
  assert.deepEqual(highlightRuns("ＣＯＫＥ 可樂", search("coke")), [{ text: "ＣＯＫＥ", hit: true }, { text: " 可樂", hit: false }]);
  assert.deepEqual(highlightRuns("拿鐵 大杯", search("拿鐵 杯")), [{ text: "拿鐵", hit: true }, { text: " 大", hit: false }, { text: "杯", hit: true }]);
  assert.deepEqual(highlightRuns("司康", search("拿鐵")), [{ text: "司康", hit: false }]);
  assert.deepEqual(highlightRuns("ｶﾞﾑ 1個", search("ガム")), [{ text: "ｶﾞﾑ", hit: true }, { text: " 1個", hit: false }]);
  assert.deepEqual(highlightRuns("cafe\u0301 latte", search("café")), [{ text: "cafe\u0301", hit: true }, { text: " latte", hit: false }]);
});

function manual(occurredOn: string, note: string | null, amount = "65", personalCategory: ManualSpendingPurchase["personalCategory"] = "dining", currency = "TWD"): ManualSpendingPurchase {
  return { transactionId: `${occurredOn}-${note}`, accountId: "wallet", accountName: "Wallet", occurredOn, amount, currency, personalCategory, note };
}

test("manual purchases follow the list's month or every month, day, group, and search", () => {
  const purchases = [
    manual("2026-10-02", "ＬＡＴＴＥ 外帶"),
    manual("2026-10-05", "早餐", "1444", null),
    manual("2025-12-28", "Latte"),
  ];
  const shown = (scope: Partial<Parameters<typeof manualPurchasesShown>[1]>) =>
    manualPurchasesShown(purchases, { month: "2026-10", day: null, group: null, search: null, ...scope }).map((purchase) => purchase.occurredOn);
  assert.deepEqual(shown({}), ["2026-10-02", "2026-10-05"]);
  assert.deepEqual(shown({ search: search("latte") }), ["2026-10-02"], "the note folds like any other text");
  assert.deepEqual(shown({ month: null, search: search("latte") }), ["2026-10-02", "2025-12-28"]);
  assert.deepEqual(shown({ search: search("wallet 早餐") }), ["2026-10-05"], "the account name and the note each take a word");
  assert.deepEqual(shown({ search: search("1,444") }), ["2026-10-05"], "an amount word matches the amount");
  assert.deepEqual(shown({ day: "2026-10-05" }), ["2026-10-05"]);
  assert.deepEqual(shown({ group: "unclassified" }), ["2026-10-05"]);
});

test("the listed manual purchases join the summary's count and counted total, never its item figures", () => {
  const summary: PurchaseSearchSummary = {
    count: 4,
    counted: [{ currency: "TWD", coefficient: "790", scale: 0, count: 4 }],
    possibleDuplicate: true,
    items: { purchaseCount: 4, amount: twd("625"), quantity: null, unitPrices: [], excludesSeparateDiscounts: false },
  };
  assert.deepEqual(searchSummaryWithManual(summary, [manual("2026-10-02", "拿鐵"), manual("2026-10-03", "Latte", "3.5", "dining", "USD")]), {
    ...summary,
    count: 6,
    counted: [
      { currency: "TWD", coefficient: "855", scale: 0, count: 5 },
      { currency: "USD", coefficient: "35", scale: 1, count: 1 },
    ],
  });
  assert.equal(searchSummaryWithManual(summary, []), summary);
});

test("a name's unit price range shows only when its prices differ", () => {
  assert.deepEqual(unitPriceRange({ name: "拿鐵", latest: twd("65"), lowest: twd("55"), highest: twd("100") }), { lowest: twd("55"), highest: twd("100") });
  assert.equal(unitPriceRange({ name: "拿鐵", latest: twd("65"), lowest: twd("65"), highest: { coefficient: "6500", scale: 2, currency: "TWD" } }), null);
});

test("the counted totals list TWD first and keep the others in their order", () => {
  const total = (currency: string) => ({ currency, coefficient: "1", scale: 0, count: 1 });
  assert.deepEqual(countedForDisplay([total("JPY"), total("TWD"), total("USD")]).map((entry) => entry.currency), ["TWD", "JPY", "USD"]);
  assert.deepEqual(countedForDisplay([total("USD"), total("JPY")]).map((entry) => entry.currency), ["USD", "JPY"]);
});

test("a Matched item line drops its amount only where one item at its unit price would repeat it", () => {
  const line = (quantity: string, scale: number, unitPrice: string, amount: string) =>
    ({ quantity: { coefficient: quantity, scale }, unitPrice: twd(unitPrice), amount: twd(amount) });
  assert.equal(matchedLineAmount(line("1", 0, "150", "150")), null);
  assert.equal(matchedLineAmount(line("100", 2, "150", "150")), null, "1.00 is one");
  assert.deepEqual(matchedLineAmount(line("2", 0, "65", "130")), twd("130"));
  assert.deepEqual(matchedLineAmount(line("1", 0, "150", "140")), twd("140"), "a line discounted below its unit price keeps its amount");
  assert.deepEqual(matchedLineAmount({ quantity: null, unitPrice: null, amount: twd("55") }), twd("55"));
});
