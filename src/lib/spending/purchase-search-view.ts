import {
  foldSearchText,
  matchPurchase,
  parsePurchaseSearch,
  purchaseSearchSubject,
  type PurchaseSearch,
  type PurchaseSearchSummary,
  type PurchaseSearchUnitPrice,
} from "../../ledger/canonical/purchase-search.ts";
import { exactFromManualAmount } from "../manual-assets/manual-assets.ts";
import { compareExact, equalMoney, mergeMoneyTotals, moneyTotals, type ExactMoney, type MoneyTotal } from "../shared-money/exact-money.ts";
import { spendingCategoryGroup } from "./category-groups.ts";
import type { ManualSpendingPurchase } from "./manual-spending.ts";
import type { SpendingPurchaseItemView, SpendingPurchaseRecordView } from "./purchase-matching.ts";
import type { CategoryBreakdownKey } from "./spending-insights.ts";

/**
 * Purchase search on the Spending page: the record list's Matched item
 * lines, and the manual purchases the list shows beside the ledger's
 * records, read with the same matcher the ledger searches with.
 */

export { parsePurchaseSearch, type PurchaseSearch, type PurchaseSearchSummary };

/** What the record list covers: one month and maybe a day, or every month (null). */
export type RecordListScope = Readonly<{
  month: string | null;
  day: string | null;
  group: CategoryBreakdownKey | null;
  search: PurchaseSearch | null;
}>;

function manualAmount(purchase: ManualSpendingPurchase): ExactMoney {
  return { ...exactFromManualAmount(purchase.amount), currency: purchase.currency };
}

/** The manual purchases the list shows; a search reads the account name and note, and the amount. */
export function manualPurchasesShown(purchases: readonly ManualSpendingPurchase[], scope: RecordListScope): readonly ManualSpendingPurchase[] {
  const { month, day, group, search } = scope;
  return purchases.filter((purchase) =>
    (month === null || purchase.occurredOn.startsWith(`${month}-`))
    && (day === null || purchase.occurredOn === day)
    && (group === null || (purchase.personalCategory === null ? group === "unclassified" : spendingCategoryGroup(purchase.personalCategory) === group))
    && (search === null || matchPurchase(search, {
      texts: [purchase.accountName, purchase.note].filter((text): text is string => text !== null),
      amount: manualAmount(purchase),
      items: [],
    }) !== null));
}

/**
 * The search summary with the listed manual purchases counted in line 1.
 * The ledger's summary never holds one: a manual purchase is no Purchase record.
 */
export function searchSummaryWithManual(summary: PurchaseSearchSummary, manual: readonly ManualSpendingPurchase[]): PurchaseSearchSummary {
  if (manual.length === 0) return summary;
  return Object.freeze({
    ...summary,
    count: summary.count + manual.length,
    counted: mergeMoneyTotals(summary.counted, moneyTotals(manual.map(manualAmount))),
  });
}

/** The counted totals as the summary lists them: TWD first, then the others in the order they came. */
export function countedForDisplay(counted: readonly MoneyTotal[]): readonly MoneyTotal[] {
  return [...counted.filter((total) => total.currency === "TWD"), ...counted.filter((total) => total.currency !== "TWD")];
}

/** A name's lowest–highest unit price, or null when every price was the same and the range would only repeat it. */
export function unitPriceRange(price: PurchaseSearchUnitPrice): Readonly<{ lowest: ExactMoney; highest: ExactMoney }> | null {
  return equalMoney(price.lowest, price.highest) ? null : { lowest: price.lowest, highest: price.highest };
}

const ONE = { coefficient: "1", scale: 0 };

/** The amount a Matched item line ends with; null when one at its unit price would only repeat that price. */
export function matchedLineAmount(item: Pick<SpendingPurchaseItemView, "quantity" | "unitPrice" | "amount">): ExactMoney | null {
  const { quantity, unitPrice, amount } = item;
  if (amount && unitPrice && quantity && compareExact(quantity, ONE) === 0 && equalMoney(amount, unitPrice)) return null;
  return amount;
}

/** A record's Matched items under the search: the first `limit` lines, and how many more. */
export function matchedItemLines(
  record: SpendingPurchaseRecordView,
  search: PurchaseSearch,
  limit = 3,
): Readonly<{ lines: readonly SpendingPurchaseItemView[]; more: number }> {
  const matched = matchPurchase(search, purchaseSearchSubject(record)) ?? [];
  return Object.freeze({ lines: matched.slice(0, limit), more: Math.max(0, matched.length - limit) });
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** An item name in runs, each run holding a search word marked as a hit. */
export function highlightRuns(name: string, search: PurchaseSearch): readonly Readonly<{ text: string; hit: boolean }>[] {
  // Fold one grapheme at a time so a hit in the folded text maps back to what is shown. A whole
  // grapheme folds as the matcher folds the name: ｶﾞ becomes ガ and a combining accent joins its letter.
  const chars = Array.from(GRAPHEMES.segment(name), (part) => part.segment);
  const owner = chars.flatMap((char, index) => [...foldSearchText(char)].map(() => index));
  const folded = chars.map(foldSearchText).join("");
  const foldedChars = [...folded];
  const hit = chars.map(() => false);
  for (const word of search.words) {
    const length = [...word.text].length;
    for (let start = 0; start + length <= foldedChars.length; start += 1) {
      if (foldedChars.slice(start, start + length).join("") !== word.text) continue;
      for (let at = start; at < start + length; at += 1) hit[owner[at]!] = true;
    }
  }
  const runs: { text: string; hit: boolean }[] = [];
  chars.forEach((char, index) => {
    const last = runs.at(-1);
    if (last && last.hit === hit[index]) last.text += char;
    else runs.push({ text: char, hit: hit[index]! });
  });
  return runs;
}
