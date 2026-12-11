<script lang="ts">
  import { locale, t } from "$lib/i18n/i18n.ts";
  import ManualMarker from "$lib/manual-assets/ManualMarker.svelte";
  import { exactFromManualAmount } from "$lib/manual-assets/manual-assets.ts";
  import type { ManualSpendingPurchase } from "$lib/spending/manual-spending.ts";
  import { spendingCategoryGroup } from "../category-groups.ts";
  import { SPENDING_GROUP_COLORS, dayHeadingText } from "../spending-display.ts";
  import { moneyText } from "./money-text.ts";

  /** The manual purchases the record list shows; the page picks them by its month, day, group, and search. */
  export let purchases: readonly ManualSpendingPurchase[] = [];
  /** Set when the list spans every month, so a date in another year shows its year, as the day headings do. */
  export let currentYear: string | undefined = undefined;
</script>

{#if purchases.length > 0}
  <section class="manual-spending" aria-labelledby="manual-spending-title" data-manual-spending>
    <div class="head">
      <h3 id="manual-spending-title">{$t.manualAssets.spendingTitle}</h3>
      <ManualMarker align="end" />
    </div>
    <p class="note">{$t.manualAssets.spendingNote}</p>
    <ul>
      {#each purchases as purchase (purchase.transactionId)}
        <li data-manual-purchase={purchase.personalCategory ?? "unclassified"}>
          <span class="category-dot" style:background={SPENDING_GROUP_COLORS[purchase.personalCategory ? spendingCategoryGroup(purchase.personalCategory) : "unclassified"]} aria-hidden="true"></span>
          <span class="what">
            <strong>{purchase.note ?? purchase.accountName}</strong>
            <small><span data-manual-date>{dayHeadingText(purchase.occurredOn, $locale, currentYear)}</span> · {purchase.accountName} · {purchase.personalCategory ? $t.spending.personalCategories[purchase.personalCategory] : $t.manualAssets.unclassified}</small>
          </span>
          <span class="money" data-sensitive>{moneyText({ ...exactFromManualAmount(purchase.amount), currency: purchase.currency }, $locale)}</span>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  /* The head lines up with the records header and each row's text with a record's, past its category dot. */
  .manual-spending {
    padding-top: var(--space-4);
    border-top: 1px solid var(--border);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: 0 var(--space-5);
  }

  h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
  }

  .note {
    margin: var(--space-1) 0 var(--space-2);
    padding: 0 var(--space-5);
    color: var(--muted);
    font-size: 12px;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  /* The right inset leaves the record rows' chevron gutter, so the amounts share one column. */
  li {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 56px;
    padding: 10px calc(var(--space-5) + 16px + var(--space-3)) 10px var(--space-5);
  }

  li + li {
    border-top: 1px solid color-mix(in oklch, var(--border) 70%, transparent);
  }

  .category-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 999px;
  }

  .what {
    display: grid;
    flex: 1;
    gap: 2px;
    min-width: 0;
  }

  .what strong {
    overflow: hidden;
    font-size: 14px;
    font-weight: 650;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .what small {
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .money {
    flex: none;
    min-width: 110px;
    font-size: 14px;
    font-weight: 750;
    text-align: right;
    white-space: nowrap;
  }

  @media (max-width: 680px) {
    .money {
      min-width: 0;
    }
  }
</style>
