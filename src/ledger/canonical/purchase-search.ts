import {
  addExact,
  addMoney,
  compareExact,
  compareMoney,
  moneyTotals,
  normalizeExact,
  type ExactAmount,
  type ExactMoney,
  type MoneyTotal,
} from "../../lib/shared-money/exact-money.ts";

/**
 * Purchase search (CONTEXT.md): the one matcher the ledger and the renderer
 * share. The ledger decides which records a search finds and sums them; the
 * renderer recomputes each listed record's Matched items from the record it
 * already holds. Browser-safe: it imports nothing but exact money.
 */

/** One word of a search: its folded text, and the exact amount it may also denote. */
export type PurchaseSearchWord = Readonly<{ text: string; amount: ExactAmount | null }>;

export type PurchaseSearch = Readonly<{ words: readonly PurchaseSearchWord[] }>;

/** An invoice item as a search reads it, with the facts a Matched item shows. */
export type PurchaseSearchItem = Readonly<{
  name: string | null;
  quantity: ExactAmount | null;
  unitPrice: ExactMoney | null;
  amount: ExactMoney | null;
}>;

/** What one purchase shows a search: its texts, its counted amount, and its invoice items. */
export type PurchaseSearchSubject<Item extends PurchaseSearchItem = PurchaseSearchItem> = Readonly<{
  texts: readonly string[];
  amount: ExactAmount | null;
  items: readonly Item[];
}>;

/** The parts of a Purchase record a search reads; a ledger row maps into the same shape. */
export type PurchaseSearchRecord<Item extends PurchaseSearchItem = PurchaseSearchItem> = Readonly<{
  amount: ExactMoney | null;
  invoice: Readonly<{ revision: Readonly<{ seller: Readonly<{ name: string | null }> }> }> | null;
  transaction: Readonly<{ description: string | null }> | null;
  items: readonly Item[];
}>;

const SEARCH_AMOUNT = /^(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d+)?$/u;

/** Both sides of a comparison fold the same way: full-width forms to half-width, then lower case. */
export function foldSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function searchAmount(word: string): ExactAmount | null {
  if (!SEARCH_AMOUNT.test(word)) return null;
  const [whole = "0", fraction = ""] = word.replaceAll(",", "").split(".");
  return normalizeExact({ coefficient: BigInt(`${whole}${fraction}`).toString(), scale: fraction.length });
}

/** The words of a query, split on any space after folding; null when it has none. */
export function parsePurchaseSearch(query: string | null | undefined): PurchaseSearch | null {
  const words = foldSearchText(query ?? "").split(/\s+/u).filter((word) => word !== "");
  if (words.length === 0) return null;
  return Object.freeze({
    words: Object.freeze(words.map((text) => Object.freeze({ text, amount: searchAmount(text) }))),
  });
}

/** The record's invoice seller name and bank description, its counted amount, and its invoice items. */
export function purchaseSearchSubject<Item extends PurchaseSearchItem>(record: PurchaseSearchRecord<Item>): PurchaseSearchSubject<Item> {
  return Object.freeze({
    texts: Object.freeze([record.invoice?.revision.seller.name, record.transaction?.description]
      .filter((text): text is string => typeof text === "string")),
    amount: record.amount,
    items: record.items,
  });
}

/**
 * Null when the subject does not match; otherwise its Matched items. A word
 * matches the subject when it appears in one of its texts or, shaped like an
 * amount, equals its counted amount. The words left over must all appear in
 * one item's name, and the items holding them are the Matched items. When no
 * word is left over, every item holding any word is a Matched item. An
 * amount never matches an item's unit price or amount.
 */
export function matchPurchase<Item extends PurchaseSearchItem>(
  search: PurchaseSearch,
  subject: PurchaseSearchSubject<Item>,
): readonly Item[] | null {
  const texts = subject.texts.map(foldSearchText);
  const amount = subject.amount;
  const leftOver = search.words.filter((word) =>
    !texts.some((text) => text.includes(word.text))
    && !(word.amount !== null && amount !== null && compareExact(word.amount, amount) === 0));
  const named = subject.items.map((item) => ({ item, name: item.name === null ? null : foldSearchText(item.name) }));
  const holding = (test: (name: string) => boolean) =>
    Object.freeze(named.flatMap(({ item, name }) => name !== null && test(name) ? [item] : []));
  if (leftOver.length === 0) return holding((name) => search.words.some((word) => name.includes(word.text)));
  const matched = holding((name) => leftOver.every((word) => name.includes(word.text)));
  return matched.length > 0 ? matched : null;
}

/** Where a purchase sits in a record list: newest first, then by purchase id. */
export type PurchaseListPosition = Readonly<{ occurrence: string; purchaseId: string }>;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The record list order the record page keyset follows. */
export function comparePurchaseListOrder(left: PurchaseListPosition, right: PurchaseListPosition): number {
  return compareText(right.occurrence, left.occurrence) || compareText(left.purchaseId, right.purchaseId);
}

/** One purchase a search found, with what its summary needs. */
export type PurchaseSearchFound<Item extends PurchaseSearchItem = PurchaseSearchItem> = PurchaseListPosition & Readonly<{
  amount: ExactMoney | null;
  possibleDuplicate: boolean;
  items: readonly Item[];
  matchedItems: readonly Item[];
}>;

/**
 * The unit prices above zero of the Matched items sharing one name. Names
 * compare as a search folds them, trimmed, with runs of spaces read as one.
 */
export type PurchaseSearchUnitPrice = Readonly<{
  /** The name as the newest of these items prints it. */
  name: string;
  /** The newest item's unit price, in record list order and then invoice line order. */
  latest: ExactMoney;
  lowest: ExactMoney;
  highest: ExactMoney;
}>;

/** What the Matched items of a search add up to. Item amounts are what invoices list, never the counted amount. */
export type PurchaseSearchItemStats = Readonly<{
  /** Purchases holding at least one Matched item. */
  purchaseCount: number;
  /** Matched item amounts summed as listed, a matched discount line subtracting; null when none lists an amount. */
  amount: ExactMoney | null;
  /** Summed only when every Matched item with a positive amount has a whole quantity. */
  quantity: ExactAmount | null;
  /** One entry per distinct Matched item name with a unit price above zero, newest first; empty when none has one. */
  unitPrices: readonly PurchaseSearchUnitPrice[];
  /** Whether a purchase holding a Matched item lists a discount line the search words left out. */
  excludesSeparateDiscounts: boolean;
}>;

/** The Purchase search summary: every record the search found, not only a loaded page. */
export type PurchaseSearchSummary = Readonly<{
  count: number;
  /** Counted amounts per currency, as Spending totals sum them: a counted refund reduces. */
  counted: readonly MoneyTotal[];
  possibleDuplicate: boolean;
  items: PurchaseSearchItemStats | null;
}>;

const isNegative = (value: ExactAmount) => BigInt(value.coefficient) < 0n;
const isPositive = (value: ExactAmount) => BigInt(value.coefficient) > 0n;

const itemNameKey = (name: string) => foldSearchText(name).trim().replace(/\s+/gu, " ");

/** Matched items arrive newest first, so each name's first item is its latest. */
function unitPrices(matched: readonly PurchaseSearchItem[]): readonly PurchaseSearchUnitPrice[] {
  const byName = new Map<string, { name: string; latest: ExactMoney; lowest: ExactMoney; highest: ExactMoney }>();
  for (const { name, unitPrice: price } of matched) {
    if (name === null || price === null || !isPositive(price)) continue;
    const key = itemNameKey(name);
    const entry = byName.get(key);
    if (!entry) {
      byName.set(key, { name, latest: price, lowest: price, highest: price });
      continue;
    }
    if (compareMoney(price, entry.lowest) < 0) entry.lowest = price;
    if (compareMoney(price, entry.highest) > 0) entry.highest = price;
  }
  return Object.freeze([...byName.values()].map((entry) => Object.freeze(entry)));
}

function itemStats(found: readonly PurchaseSearchFound[]): PurchaseSearchItemStats | null {
  const holding = found.filter((purchase) => purchase.matchedItems.length > 0);
  if (holding.length === 0) return null;
  const matched = holding.flatMap((purchase) => purchase.matchedItems);
  const amounts = matched.flatMap((item) => item.amount ? [item.amount] : []);
  const quantities = matched.filter((item) => item.amount !== null && isPositive(item.amount)).map((item) => item.quantity);
  return Object.freeze({
    purchaseCount: holding.length,
    amount: amounts.length === 0 ? null : amounts.reduce(addMoney),
    quantity: quantities.length > 0 && quantities.every((quantity): quantity is ExactAmount => quantity !== null && normalizeExact(quantity).scale === 0)
      ? quantities.reduce(addExact)
      : null,
    unitPrices: unitPrices(matched),
    excludesSeparateDiscounts: holding.some((purchase) => purchase.items.some((item) =>
      !purchase.matchedItems.includes(item) && item.amount !== null && isNegative(item.amount))),
  });
}

/** Sum what a search found, in record list order whatever order it arrives in. */
export function summarizePurchaseSearch(found: readonly PurchaseSearchFound[]): PurchaseSearchSummary {
  const ordered = [...found].sort(comparePurchaseListOrder);
  return Object.freeze({
    count: ordered.length,
    counted: moneyTotals(ordered.flatMap((purchase) => purchase.amount ? [purchase.amount] : [])),
    possibleDuplicate: ordered.some((purchase) => purchase.possibleDuplicate),
    items: itemStats(ordered),
  });
}
