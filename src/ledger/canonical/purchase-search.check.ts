import assert from "node:assert/strict";
import test from "node:test";
import {
  matchPurchase,
  parsePurchaseSearch,
  purchaseSearchSubject,
  summarizePurchaseSearch,
  type PurchaseSearchFound,
  type PurchaseSearchItem,
  type PurchaseSearchSubject,
} from "./purchase-search.ts";

const twd = (coefficient: string, scale = 0) => ({ coefficient, scale, currency: "TWD" });

function item(name: string | null, amount = "65", quantity = "1", unitPrice = amount): PurchaseSearchItem {
  const [whole = "0", fraction = ""] = quantity.split(".");
  return { name, quantity: { coefficient: `${whole}${fraction}`, scale: fraction.length }, unitPrice: twd(unitPrice), amount: twd(amount) };
}

function subject(texts: readonly string[], items: readonly PurchaseSearchItem[] = [], amount = "130"): PurchaseSearchSubject {
  return { texts, amount: twd(amount), items };
}

function match(query: string, target: PurchaseSearchSubject) {
  const search = parsePurchaseSearch(query);
  assert.ok(search, `"${query}" has words`);
  const matched = matchPurchase(search, target);
  return matched === null ? null : matched.map((entry) => entry.name);
}

test("a query without words is no search", () => {
  assert.equal(parsePurchaseSearch("  　 "), null);
  assert.equal(parsePurchaseSearch(null), null);
});

test("full-width and half-width forms and letter case compare equal on both sides", () => {
  assert.deepEqual(match("coke", subject(["ＣＯＫＥ Ｚｅｒｏ 販賣機"])), []);
  assert.deepEqual(match("ＣＯＫＥ", subject(["Coke Zero"])), []);
  assert.deepEqual(match("可樂", subject(["自動販賣機"], [item("ＣＯＫＥ 可樂")])), ["ＣＯＫＥ 可樂"]);
  assert.deepEqual(match("全家　拿鐵", subject(["全家便利商店"], [item("拿鐵 大杯")])), ["拿鐵 大杯"], "an ideographic space splits words");
  assert.deepEqual(match("１，４４４", subject(["Books"], [], "1444")), [], "full-width digits and comma denote the amount");
});

test("each word may hit a different field, so the whole query need not appear anywhere", () => {
  assert.deepEqual(match("全家 拿鐵", subject(["全家便利商店"], [item("拿鐵 大杯"), item("飯糰")])), ["拿鐵 大杯"]);
  assert.deepEqual(match("拿鐵 130", subject(["Cafe"], [item("拿鐵 大杯")])), ["拿鐵 大杯"], "the amount word hits the counted amount");
  assert.equal(match("全家 拿鐵", subject(["7-ELEVEN"], [item("拿鐵 大杯")])), null, "a word that hits nothing fails the record");
});

test("the words left over must all appear in one item", () => {
  const order = subject(["Cafe"], [item("拿鐵 中杯"), item("美式 大杯")]);
  assert.equal(match("拿鐵 大杯", order), null);
  assert.deepEqual(match("拿鐵 中杯", order), ["拿鐵 中杯"]);
  assert.deepEqual(match("大杯", subject(["Cafe"], [item("拿鐵 大杯"), item("美式 大杯"), item("司康")])), ["拿鐵 大杯", "美式 大杯"]);
});

test("an amount word matches only the counted amount, never an item's unit price or amount", () => {
  const order = subject(["Cafe"], [item("拿鐵", "130", "2", "65")], "130");
  assert.equal(match("65", order), null);
  assert.deepEqual(match("130", order), [], "the counted amount alone finds the record");
  assert.equal(match("130", subject(["Cafe"], [item("拿鐵", "130")], "131")), null);
});

test("an item without a name never matches", () => {
  assert.equal(match("null", subject(["Cafe"], [item(null)])), null);
  assert.equal(match("拿鐵", subject(["Cafe"], [item(null)])), null);
  assert.deepEqual(match("拿鐵", subject(["拿鐵咖啡"], [item(null), item("拿鐵")])), ["拿鐵"]);
});

test("when the record's own fields cover every word, the items holding any word are the Matched items", () => {
  assert.deepEqual(match("拿鐵", subject(["拿鐵咖啡"], [item("拿鐵 大杯"), item("司康")])), ["拿鐵 大杯"]);
  assert.deepEqual(match("拿鐵 司康", subject(["拿鐵司康屋"], [item("拿鐵 大杯"), item("司康"), item("可頌")])), ["拿鐵 大杯", "司康"]);
  assert.deepEqual(match("咖啡", subject(["拿鐵咖啡"], [item("司康")])), [], "a match need not hold an item");
});

test("a record maps to its seller name, bank description, counted amount, and items", () => {
  const items = [item("拿鐵")];
  assert.deepEqual(purchaseSearchSubject({
    amount: twd("65"),
    invoice: { revision: { seller: { name: "Cafe" } } },
    transaction: { description: "CAFE TAIPEI" },
    items,
  }), { texts: ["Cafe", "CAFE TAIPEI"], amount: twd("65"), items });
  assert.deepEqual(purchaseSearchSubject({ amount: null, invoice: { revision: { seller: { name: null } } }, transaction: null, items: [] }).texts, []);
});

function found(purchaseId: string, occurrence: string, items: readonly PurchaseSearchItem[], matchedItems: readonly PurchaseSearchItem[], amount: string | null = "100", possibleDuplicate = false): PurchaseSearchFound {
  return { purchaseId, occurrence, amount: amount === null ? null : twd(amount), possibleDuplicate, items, matchedItems };
}

test("the summary sums counted amounts and Matched items as the invoices list them", () => {
  const large = item("拿鐵 大杯", "130", "2", "65");
  const discount = item("拿鐵 折扣", "-10", "1", "-10");
  const otherDiscount = item("會員折扣", "-5", "1", "-5");
  const free = item("拿鐵 招待", "0", "1", "0");
  const older = item("拿鐵", "45", "1", "45");
  const summary = summarizePurchaseSearch([
    found("invoice:b", "2026-09-01", [older], [older], "45"),
    found("link:a", "2026-10-02", [large, discount, otherDiscount, free], [large, discount, free], "115", true),
    found("refund:c", "2026-10-03", [], [], "-50"),
  ]);
  assert.deepEqual(summary, {
    count: 3,
    counted: [{ currency: "TWD", coefficient: "110", scale: 0, count: 3 }],
    possibleDuplicate: true,
    items: {
      purchaseCount: 2,
      amount: twd("165"),
      quantity: { coefficient: "3", scale: 0 },
      unitPrices: [
        { name: "拿鐵 大杯", latest: twd("65"), lowest: twd("65"), highest: twd("65") },
        { name: "拿鐵", latest: twd("45"), lowest: twd("45"), highest: twd("45") },
      ],
      excludesSeparateDiscounts: true,
    },
  });
});

test("a name's latest unit price is its newest purchase's, and only a purchase holding Matched items notes a left-out discount", () => {
  const dearer = item("拿鐵", "80", "1", "80");
  const cheaper = item("拿鐵", "65", "1", "65");
  const summary = summarizePurchaseSearch([
    found("invoice:old", "2026-09-01", [dearer], [dearer], "80"),
    found("invoice:new", "2026-10-01", [cheaper], [cheaper], "65"),
    found("invoice:seller", "2026-10-05", [item("會員折扣", "-5", "1", "-5")], [], "95"),
  ]);
  assert.deepEqual(summary.items?.unitPrices, [{ name: "拿鐵", latest: twd("65"), lowest: twd("65"), highest: twd("80") }]);
  assert.equal(summary.items?.excludesSeparateDiscounts, false, "a seller match's discount is no Matched item's");
});

test("unit prices are given per distinct Matched item name, newest first, with the name as its newest line prints it", () => {
  const older = [item("ＬＡＴＴＥ  大杯", "70"), item("拿鐵 中杯", "55"), item("燕麥拿鐵", "100")];
  const newer = [item("latte 大杯", "65"), item("拿鐵 招待", "0"), item("冰拿鐵", "60"), item("latte 大杯", "60")];
  const summary = summarizePurchaseSearch([
    found("invoice:old", "2026-09-01", older, older),
    found("invoice:new", "2026-10-01", newer, newer),
  ]);
  assert.deepEqual(summary.items?.unitPrices, [
    { name: "latte 大杯", latest: twd("65"), lowest: twd("60"), highest: twd("70") },
    { name: "冰拿鐵", latest: twd("60"), lowest: twd("60"), highest: twd("60") },
    { name: "拿鐵 中杯", latest: twd("55"), lowest: twd("55"), highest: twd("55") },
    { name: "燕麥拿鐵", latest: twd("100"), lowest: twd("100"), highest: twd("100") },
  ], "width, case, and a run of spaces fold together; within a purchase the invoice line order decides; a zero price names no entry");
  const free = item("拿鐵 招待", "0");
  assert.deepEqual(summarizePurchaseSearch([found("invoice:a", "2026-10-01", [free], [free])]).items?.unitPrices, [], "no unit price above zero gives no entry");
});

test("a fractional quantity leaves the quantity out, and no Matched item leaves the item line out", () => {
  const loose = item("香蕉", "35", "0.35", "100");
  const bunch = item("香蕉", "60", "2", "30");
  const summary = summarizePurchaseSearch([found("invoice:a", "2026-10-01", [loose, bunch], [loose, bunch])]);
  assert.equal(summary.items?.quantity, null);
  assert.equal(summary.items?.excludesSeparateDiscounts, false);
  assert.equal(summarizePurchaseSearch([found("transaction:a", "2026-10-01", [], [])]).items, null);
});
