<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import { taipeiDate } from "$lib/settings/system-timezone-store.ts";
  import { ArrowRight, Calendar, ChartColumn, ChartLine, ChevronLeft, ChevronRight, CircleDashed, GitMerge, Info, Link, ListChecks, ReceiptText, RefreshCw, Search, TrendingUp } from "@lucide/svelte";
  import { locale, t } from "$lib/i18n/i18n.ts";
  import InstitutionLogo from "$lib/institutions/InstitutionLogo.svelte";
  import DashboardShell from "$lib/shared-shell/components/DashboardShell.svelte";
  import {
    type SpendingPurchaseRecordView as PurchaseRecord,
  } from "../purchase-matching.ts";
  import {
    type SpendingCandidatePairRef,
    type SpendingPageDto,
    type SpendingPairingCandidateView,
  } from "../model.ts";
  import {
    createDesktopPurchaseSpendingTransport,
    createPurchaseSpendingSession,
    type PurchaseSpendingFeedback,
    type PurchaseSpendingReport,
    type SpendingSearchScope,
  } from "../purchase-spending-session.ts";
  import {
    countedForDisplay,
    highlightRuns,
    manualPurchasesShown,
    matchedItemLines,
    matchedLineAmount,
    parsePurchaseSearch,
    searchSummaryWithManual,
    unitPriceRange,
  } from "../purchase-search-view.ts";
  import {
    createDesktopSpendingReviewTransport,
    createSpendingReviewStore,
  } from "../spending-review-store.ts";
  import {
    projectMonthEnd,
    readCategoryBreakdown,
    readSpendingCards,
    readSpendingMonth,
    readSpendingTrend,
    readTrendStats,
    type CategoryBreakdownKey,
    type CurrencyCode,
    type MonthReading,
  } from "../spending-insights.ts";
  import {
    SPENDING_GROUP_COLORS,
    dayHeadingText,
    groupLabel,
    monthDayText,
    monthText,
    pairingAmountsDiffer,
    paymentLogo,
    paymentMethodText,
    plainDecimalText,
    recordCategoryText,
    recordGroups,
    recordMerchant,
    recordTotals,
    shareText,
    shortMonthText,
  } from "../spending-display.ts";
  import MonthPaceChart from "./MonthPaceChart.svelte";
  import MonthTrendChart from "./MonthTrendChart.svelte";
  import SpendingMergeModal from "./SpendingMergeModal.svelte";
  import SpendingClassifyModal from "./SpendingClassifyModal.svelte";
  import { createClassifyQueueStore, loadDesktopClassifyQueue } from "../classify-queue-store.ts";
  import SpendingPurchaseModal from "./SpendingPurchaseModal.svelte";
  import ManualSpendingList from "./ManualSpendingList.svelte";
  import type { ManualSpendingPurchase } from "$lib/spending/manual-spending.ts";
  import { moneyRangeText, moneyText, type ExactMoney } from "./money-text.ts";

  type PurchaseReport = PurchaseSpendingReport;

  export let purchaseReport: PurchaseReport;
  export let fallbackCanonical: SpendingPageDto["canonical"];
  export let refreshSummary: () => Promise<void> = async () => {};
  /** Manual Account purchases, already counted in the summary totals. */
  export let manualPurchases: readonly ManualSpendingPurchase[] = [];
  /** Another page asked for the classification inbox; it opens once and the request is handed back. */
  export let openClassifyRequested = false;
  export let classifyRequestHandled: () => void = () => {};
  let today = get(taipeiDate);
  const spendingSession = createPurchaseSpendingSession({
    report: purchaseReport,
    canonical: fallbackCanonical,
    refreshSummary: () => refreshSummary(),
    transport: createDesktopPurchaseSpendingTransport(),
    today,
  });
  const spendingState = spendingSession.state;
  const review = createSpendingReviewStore({
    transport: createDesktopSpendingReviewTransport(),
    refreshSummary: () => refreshSummary(),
    applyPageAction: (intent) => spendingSession.applyPageAction(intent),
  });
  const reviewState = review.state;
  const classifyQueue = createClassifyQueueStore({
    load: loadDesktopClassifyQueue,
    refreshSummary: () => refreshSummary(),
  });
  const classifyState = classifyQueue.state;
  let classifyOpen = false;

  let report = purchaseReport;
  let isUpdating = false;
  let canonical = fallbackCanonical;
  let previousReport = purchaseReport;
  let previousCanonical = fallbackCanonical;
  let chartReady = false;
  let selectedCurrency = "";
  let selectedDay: string | null = null;
  let busyAction: string | null = null;
  let actionError: PurchaseSpendingFeedback | null = null;
  let pairingFeedback: "selectionUnavailable" | "" = "";
  let pairingInvoice: PurchaseRecord | null = null;
  let selectedPaymentId = "";
  let paymentVisibleCount = 10;
  let monthCandidateCount: number | null = null;
  let hasMoreRecords = false;
  let pairingCandidates: readonly SpendingPairingCandidateView[] | null = null;
  let validatedSelectedCandidate: SpendingPairingCandidateView | null = null;
  let pairingCandidateTotal = 0;
  let pairingCandidatesLoading = false;
  let candidatePageError = "";
  let searchText = "";
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let mergeTab: "pending" | "merged" | null = null;
  let detailRecord: PurchaseRecord | null = null;
  let basisOpen = false;
  const currenciesCache = new WeakMap<object, readonly string[]>();

  // The session publishes a new state for every pairing step. An object
  // reassignment counts as a change here even when it is the same report, and
  // every month reading and chart below derives from the report.
  $: if ($spendingState.report !== report) report = $spendingState.report;
  $: isUpdating = $spendingState.isUpdating;
  $: canonical = $spendingState.canonical;
  $: activeMonth = $spendingState.activeMonth;
  $: months = $spendingState.months;
  $: selectedDay = $spendingState.selectedDay;
  $: recordFilter = $spendingState.recordFilter;
  $: recordSearchSummary = $spendingState.recordSearchSummary;
  $: busyAction = $spendingState.busyAction;
  $: actionError = $spendingState.actionError;
  $: candidatePageError = $spendingState.candidatePageError;
  $: pairingFeedback = $spendingState.pairingFeedback;
  $: pairingInvoice = $spendingState.pairingInvoice;
  $: selectedPaymentId = $spendingState.selectedPaymentId;
  $: paymentVisibleCount = $spendingState.paymentVisibleCount;
  $: monthCandidateCount = $spendingState.monthCandidateCount;
  $: recordPage = $spendingState.recordPage;
  // A refresh of the list keeps what it shows and marks the card; a next page marks its own button.
  $: refreshingRecords = recordPage.status === "loading" && recordPage.read === "page";
  $: recordReadFailed = recordPage.status === "failed" ? recordPage.read : null;
  $: hasMoreRecords = $spendingState.hasMoreRecords;
  $: pairingCandidates = $spendingState.pairingCandidates;
  $: validatedSelectedCandidate = $spendingState.validatedSelectedCandidate;
  $: pairingCandidateTotal = $spendingState.pairingCandidateTotal;
  $: pairingCandidatesLoading = $spendingState.pairingCandidatesLoading;

  onMount(() => {
    spendingSession.start();
    let firstFrame = 0;
    let chartFrame = 0;
    firstFrame = requestAnimationFrame(() => {
      chartFrame = requestAnimationFrame(() => {
        chartReady = true;
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(chartFrame);
      if (searchTimer !== null) clearTimeout(searchTimer);
      spendingSession.dispose();
      review.dispose();
    };
  });

  function currenciesFor(sourceReport: PurchaseReport) {
    const cached = currenciesCache.get(sourceReport);
    if (cached) return cached;
    const currencies = sourceReport.summary?.currencies
      ?? [...new Set(sourceReport.records.flatMap((record) => record.amount ? [record.amount.currency] : []))].sort();
    currenciesCache.set(sourceReport, currencies);
    return currencies;
  }

  $: if (purchaseReport !== previousReport || fallbackCanonical !== previousCanonical) {
    previousReport = purchaseReport;
    previousCanonical = fallbackCanonical;
    spendingSession.receiveLive(purchaseReport, fallbackCanonical);
  }
  $: today = $taipeiDate;
  $: followToday(today);
  $: actionErrorText = actionError
    ? actionError.kind === "error"
      ? actionError.message
      : actionError.key === "pairingSelectionUnavailable"
        ? $t.purchaseSpending.pairingSelectionUnavailable
        : actionError.key === "pairingDataChanged"
          ? $t.purchaseSpending.pairingDataChanged
          : $t.purchaseSpending.pairingInvoiceUnavailable
    : "";
  $: pairingFeedbackText = pairingFeedback === "selectionUnavailable"
    ? $t.purchaseSpending.pairingSelectionUnavailable
    : "";
  $: if (report.summary) review.sync(report.knowledgeAt, activeMonth);
  $: availableCurrencies = currenciesFor(report);
  $: if (!selectedCurrency || !availableCurrencies.includes(selectedCurrency)) selectedCurrency = availableCurrencies[0] ?? "TWD";
  $: visibleEligiblePayments = [
    ...(validatedSelectedCandidate && selectedPaymentId === validatedSelectedCandidate.transactionId &&
      !(pairingCandidates ?? []).slice(0, paymentVisibleCount).some((candidate) => candidate.transactionId === selectedPaymentId)
      ? [validatedSelectedCandidate] : []),
    ...(pairingCandidates ?? []).slice(0, paymentVisibleCount),
  ];
  $: selectedPayment = pairingCandidates?.find((candidate) => candidate.transactionId === selectedPaymentId)
    ?? (validatedSelectedCandidate?.transactionId === selectedPaymentId ? validatedSelectedCandidate : null);
  $: visibleTotals = totalsForMonth(report, activeMonth);
  $: allMonths = recordFilter.scope === "all";
  $: listMonth = allMonths ? null : activeMonth;
  $: search = parsePurchaseSearch(recordFilter.query);
  $: manualShown = manualPurchasesShown(manualPurchases, { month: listMonth, day: selectedDay, group: recordFilter.group, search });
  $: searchSummary = search && recordSearchSummary && recordReadFailed !== "page" ? searchSummaryWithManual(recordSearchSummary, manualShown) : null;
  $: searchAnnouncement = searchSummary === null ? ""
    : searchSummary.count === 0 ? $t.spendingReview.noMatches
    : $t.spendingReview.searchAnnounce(searchSummary.count);
  // The box mirrors a search the session cleared, such as with Clear filter, unless an edit waits to apply.
  $: if (recordFilter.query === "" && searchTimer === null) searchText = "";
  $: detailsMonthRecords = report.records.filter((record) => listMonth === null || record.occurrence.value.startsWith(`${listMonth}-`));
  $: detailsVisibleRecords = detailsMonthRecords
    .filter((record) => selectedDay === null || record.occurrence.value.startsWith(selectedDay))
    .slice()
    .sort((left, right) => right.occurrence.value.localeCompare(left.occurrence.value) || left.purchaseId.localeCompare(right.purchaseId));
  $: detailsRecordGroups = groupRecordsByDate(detailsVisibleRecords);
  $: monthSummary = report.summary?.monthTotals.find((summary) => summary.month === activeMonth) ?? null;
  $: periodRecordCount = report.summary
    ? selectedDay
      ? report.summary.dayTotals.find((summary) => summary.date === selectedDay)?.recordCount ?? 0
      : monthSummary?.recordCount ?? 0
    : 0;
  $: listPeriod = allMonths ? $t.spendingReview.searchAllMonths : selectedDay ? dateText(selectedDay) : monthText(activeMonth, $locale);
  // A search counts what it found, the number its summary gives, and nothing until that arrives.
  $: listCount = search ? searchSummary?.count ?? null : report.summary ? periodRecordCount : detailsVisibleRecords.length;
  $: cards = report.summary ? readSpendingCards(report.summary, { month: activeMonth, today }) : null;
  $: monthEmpty = cards?.monthPanel === "empty";
  $: reading = report.summary ? readSpendingMonth(report.summary, { month: activeMonth, today }) : null;
  $: current = reading?.byCurrency.get(selectedCurrency as CurrencyCode) ?? null;
  $: monthFigure = current?.total ?? visibleTotals.find((amount) => amount.currency === selectedCurrency) ?? null;
  $: trend = reading && report.summary
    ? readSpendingTrend(report.summary, { currency: selectedCurrency, selectedMonth: reading.month, today })
    : [];
  $: trendStats = readTrendStats(trend);
  $: projection = reading && current && !monthEmpty ? projectMonthEnd(current, reading.span) : null;
  $: breakdown = reading && report.summary
    ? readCategoryBreakdown(report.summary.categoryTotalsByMonth, { month: reading.month, currency: selectedCurrency })
    : [];
  $: largest = $reviewState.monthInsight?.month === reading?.month
    ? $reviewState.monthInsight?.largestByCurrency.find((entry) => entry.amount.currency === selectedCurrency) ?? null
    : undefined;
  $: pendingOverviewCount = $reviewState.overview?.pendingCount ?? null;
  $: if (report.summary) classifyQueue.sync(report.knowledgeAt, today);
  $: classifyCount = $classifyState.items?.length ?? null;
  $: if (openClassifyRequested) {
    openClassify();
    classifyRequestHandled();
  }
  $: selectedDayReading = current?.days.find((day) => day.date === selectedDay) ?? null;
  $: activeMonthIndex = months.indexOf(activeMonth);
  $: previousMonthKey = activeMonthIndex > 0 ? months[activeMonthIndex - 1] : null;
  $: nextMonthKey = activeMonthIndex >= 0 ? months[activeMonthIndex + 1] ?? null : null;
  $: pendingAffectsTotal = reading
    ? reading.caveat.kind === "may-include-duplicates"
    : report.totalStatus === "includes-pending-confirmation";
  $: filterActive = recordFilter.group !== null || recordFilter.query !== "";
  $: liveRecords = visibleRecordsOf(report, listMonth, selectedDay);
  $: detailShown = detailRecord ? currentRecordFor(liveRecords, detailRecord) : null;
  $: detailIndex = detailShown ? liveRecords.findIndex((record) => record.purchaseId === detailShown.purchaseId) : -1;
  $: detailPendingItem = detailShown ? pendingItemFor(detailShown) : null;

  function amountText(amount: ExactMoney | null, signed = false) {
    if (!amount) return $t.purchaseSpending.amountUnavailable;
    return moneyText(amount, $locale, signed);
  }

  function absolute(amount: ExactMoney): ExactMoney {
    return { ...amount, coefficient: amount.coefficient.replace(/^-/u, "") };
  }

  function dayTotalsFor(sourceReading: MonthReading | null, date: string, loaded: readonly ExactMoney[]) {
    if (filterActive || !sourceReading || !date.startsWith(`${sourceReading.month}-`)) return loaded;
    const index = Number(date.slice(8, 10)) - 1;
    const exact = sourceReading.currencies.flatMap((currency) => {
      const day = sourceReading.byCurrency.get(currency)?.days[index];
      return day && day.tone !== "quiet" && day.tone !== "future" ? [day.net] : [];
    });
    return exact.length > 0 ? exact : loaded;
  }

  function chooseDay(key: string) {
    spendingSession.chooseDay(selectedDay === key ? null : key);
  }

  function dateText(value: string) {
    const date = value.slice(0, 10);
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isNaN(parsed.getTime())
      ? date
      : new Intl.DateTimeFormat($locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(parsed);
  }

  function occurrenceBasisLabel(record: PurchaseRecord) {
    return record.occurrence.basis === "posting-date-fallback" ? $t.purchaseSpending.postingDateFallback : null;
  }

  function recordLabel(record: PurchaseRecord) {
    return recordMerchant($t, record);
  }

  /** The id a row's parts take, so the row names itself by merchant and amount and describes the rest. */
  function rowId(record: PurchaseRecord) {
    return `purchase-${encodeURIComponent(record.purchaseId)}`;
  }

  /** One id per line, so a screen reader hears each Matched item line apart. */
  function rowDescription(record: PurchaseRecord, matched: Readonly<{ lines: readonly unknown[]; more: number }> | null) {
    const id = rowId(record);
    return [
      `${id}-meta`,
      ...(matched?.lines.map((_, index) => `${id}-item-${index}`) ?? []),
      ...(matched && matched.more > 0 ? [`${id}-more`] : []),
      ...(record.basis === "linked" || record.possibleDuplicate ? [`${id}-status`] : []),
    ].join(" ");
  }

  function pairingRecordLabel(candidate: SpendingPairingCandidateView) {
    return candidate.description ?? $t.purchaseSpending.merchantUnavailable;
  }

  function pairingBasisLabel(candidate: SpendingPairingCandidateView) {
    return candidate.stream === "credit-card" ? $t.purchaseSpending.creditCardPurchase : $t.purchaseSpending.bankTransaction;
  }

  function totalsForMonth(sourceReport: PurchaseReport, month: string) {
    if (sourceReport.summary) return sourceReport.summary.monthTotals.find((row) => row.month === month)?.totalsByCurrency ?? [];
    return recordTotals(sourceReport.records.filter((record) => record.occurrence.value.startsWith(`${month}-`)));
  }

  function visibleRecordsOf(sourceReport: PurchaseReport, month: string | null, day: string | null) {
    return sourceReport.records
      .filter((record) => (month === null || record.occurrence.value.startsWith(`${month}-`)) && (day === null || record.occurrence.value.startsWith(day)))
      .slice()
      .sort((left, right) => right.occurrence.value.localeCompare(left.occurrence.value) || left.purchaseId.localeCompare(right.purchaseId));
  }

  function currentRecordFor(records: readonly PurchaseRecord[], previous: PurchaseRecord) {
    return records.find((record) => record.purchaseId === previous.purchaseId)
      ?? records.find((record) => (previous.invoice && record.invoice?.invoiceId === previous.invoice.invoiceId)
        || (previous.transaction && record.transaction?.transactionId === previous.transaction.transactionId))
      ?? previous;
  }

  function pendingItemFor(record: PurchaseRecord) {
    const items = $spendingState.candidateItems.filter((item) => record.candidateIds.includes(item.candidate.candidateId));
    return items.find((item) => item.candidate.strength === "strong") ?? items[0] ?? null;
  }

  function stepPurchase(offset: -1 | 1) {
    const next = liveRecords[detailIndex + offset];
    if (next) detailRecord = next;
  }

  function groupRecordsByDate(records: readonly PurchaseRecord[]) {
    const groups = new Map<string, PurchaseRecord[]>();
    for (const record of records) {
      const date = record.occurrence.value.slice(0, 10);
      const group = groups.get(date) ?? [];
      group.push(record);
      groups.set(date, group);
    }
    return [...groups.entries()].map(([date, entries]) => ({
      date,
      records: entries,
      totals: recordTotals(entries),
    }));
  }

  function followToday(date: string) {
    spendingSession.setToday(date);
  }

  /** Apply what the box holds now rather than after the typing pause. */
  function applySearch(scope: SpendingSearchScope = recordFilter.scope) {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    spendingSession.setRecordFilter({ ...recordFilter, query: searchText, scope });
  }

  /** Words still waiting out the typing pause go with the change, so the new month reads them once. */
  function chooseMonth(month: string) {
    const heldWords = searchTimer === null ? undefined : searchText;
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    spendingSession.chooseMonth(month, heldWords);
  }

  function chooseGroup(group: CategoryBreakdownKey | null) {
    spendingSession.setRecordFilter({ ...recordFilter, group });
  }

  function searchRecords(value: string) {
    searchText = value;
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(), 250);
  }

  function clearRecordFilter() {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    spendingSession.setRecordFilter({ group: null, query: "", scope: "month" });
  }

  function openPurchase(record: PurchaseRecord) {
    detailRecord = record;
  }

  function openPairing(record: PurchaseRecord) {
    spendingSession.openPairing(record);
  }

  function openMerge(tab: "pending" | "merged" = "pending") {
    detailRecord = null;
    mergeTab = tab;
  }

  /** A queue whose last read failed reads again as the inbox opens, which shows the outcome. */
  function openClassify() {
    detailRecord = null;
    if ($classifyState.error) classifyQueue.reload();
    classifyOpen = true;
  }

  function applyClassification(purchaseIds: readonly string[], categoryCode: string | null) {
    return spendingSession.applyPageAction({ kind: "category_many", purchaseIds, categoryCode });
  }

  // A pairing action shows its own failure on the page, so these need not read the outcome.
  async function decidePair(pair: SpendingCandidatePairRef, decision: "confirm" | "deny") {
    await spendingSession.applyPageAction({ kind: "decide", pair, decision });
  }

  async function revokeLink(record: PurchaseRecord) {
    await spendingSession.applyPageAction({ kind: "revoke", record });
  }

  function closePairing() {
    spendingSession.closePairing();
  }

  function showMorePayments() {
    return spendingSession.showMorePayments();
  }

  function loadMoreRecords() {
    return spendingSession.loadMoreRecords();
  }

  async function confirmDirectPair() {
    await spendingSession.applyPageAction({ kind: "direct" });
  }
</script>

{#snippet countText(parts: Readonly<{ before: string; after: string }>, count: number)}{parts.before}<span class="num">{count}</span>{parts.after}{/snippet}

{#snippet recordsError(read: "page" | "more")}
  <div class="records-error" role="alert" data-records-error={read}>
    <span>{$t.spendingReview.recordsLoadFailed}</span>
    <button type="button" class="button secondary" data-records-retry onclick={() => spendingSession.retryRecordPage()}>{$t.common.retry}</button>
  </div>
{/snippet}

<DashboardShell
  active="spending"
  eyebrow={$t.spending.eyebrow}
  title={$t.spending.title}
  sideLabel={$t.purchaseSpending.monthlyTotal}
  sideValue={visibleTotals.length > 0 ? visibleTotals.map((amount) => amountText(amount)).join(" / ") : "—"}
  sideSub={monthEmpty ? $t.purchaseSpending.noSpendingData : pendingAffectsTotal ? $t.purchaseSpending.includesPending : $t.purchaseSpending.purchaseBasisTotal}
>
  <svelte:fragment slot="topbar-leading">
    {#if report.summary}
      <button
        type="button"
        class="merge-trigger"
        data-open-merge
        aria-label={pendingOverviewCount === null ? $t.spendingReview.mergeButton : $t.spendingReview.mergeButtonAria(pendingOverviewCount)}
        onclick={() => openMerge()}
      >
        <GitMerge size={15} strokeWidth={2} aria-hidden="true" />
        <span>{$t.spendingReview.mergeButton}</span>
        {#if pendingOverviewCount !== null && pendingOverviewCount > 0}<span class="merge-count num" data-pending-overview-count>{pendingOverviewCount}</span>{/if}
      </button>
      {#if classifyCount !== null || $classifyState.error}
        <button
          type="button"
          class="merge-trigger"
          data-open-classify
          disabled={classifyCount === 0}
          title={classifyCount === 0 ? $t.classifyInbox.triggerDone : null}
          aria-label={classifyCount === null ? $t.classifyInbox.trigger : classifyCount === 0 ? $t.classifyInbox.triggerDone : $t.classifyInbox.triggerAria(classifyCount)}
          onclick={openClassify}
        >
          <ListChecks size={15} strokeWidth={2} aria-hidden="true" />
          <span>{$t.classifyInbox.trigger}</span>
          {#if classifyCount !== null && classifyCount > 0}<span class="merge-count num" data-classify-count>{classifyCount}</span>{/if}
        </button>
      {/if}
    {/if}
  </svelte:fragment>

  <div class="content spending-dashboard purchase-spending" data-spending-canonical data-purchase-report>
    {#if recordPage.status === "loading" || isUpdating}
      <p class="visually-hidden" role="status" data-spending-updating>{$t.common.loading}</p>
    {/if}
    <p class="visually-hidden" role="status" data-search-announcement>{searchAnnouncement}</p>
    {#if actionErrorText || candidatePageError}
      <section class="card purchase-action-error" role="alert">{actionErrorText || candidatePageError}</section>
    {/if}

    <div class="block-frame">
      <section class="card month-overview" data-month-panel data-month={activeMonth} aria-labelledby="spending-month-title">
        <div class="month-summary">
          <header class="month-head">
            <div class="month-nav">
              <button type="button" class="icon-button" aria-label={$t.spendingInsight.previousMonth} disabled={!previousMonthKey} onclick={() => previousMonthKey && chooseMonth(previousMonthKey)}>
                <ChevronLeft size={16} strokeWidth={2.2} aria-hidden="true" />
              </button>
              <h2 id="spending-month-title">{monthText(activeMonth, $locale)}</h2>
              <button type="button" class="icon-button" aria-label={$t.spendingInsight.nextMonth} disabled={!nextMonthKey} onclick={() => nextMonthKey && chooseMonth(nextMonthKey)}>
                <ChevronRight size={16} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
            <div class="month-meta">
              {#if availableCurrencies.length > 1}
                <div class="filters currency-switch" role="group" aria-label={$t.purchaseSpending.chartCurrency}>
                  {#each availableCurrencies as currency}
                    <button type="button" class="filter-btn" aria-pressed={currency === selectedCurrency} onclick={() => selectedCurrency = currency}>{currency}</button>
                  {/each}
                </div>
              {/if}
              {#if monthEmpty}
                <span class="data-through" data-month-empty><Calendar size={13} strokeWidth={2} aria-hidden="true" />{$t.spendingReview.noData}</span>
              {:else if reading}
                <span class="data-through">
                  {#if reading.latestRecordDate}
                    {reading.span.kind === "in-progress"
                      ? $t.spendingReview.dataThroughInProgress(monthDayText(reading.latestRecordDate), reading.span.throughDay, reading.span.daysInMonth)
                      : $t.spendingReview.dataThrough(monthDayText(reading.latestRecordDate))}
                  {:else if reading.span.kind === "in-progress"}
                    {$t.spendingInsight.throughDay(reading.span.throughDay, reading.span.daysInMonth)}
                  {/if}
                </span>
              {/if}
            </div>
          </header>

          <div class="month-figure">
            <span class="figure-label">{(cards?.span ?? reading?.span)?.kind === "in-progress" ? $t.spendingReview.monthSpendingInProgress : $t.spendingReview.monthSpending}</span>
            {#if monthEmpty}
              <strong class="figure-placeholder" aria-label={$t.spendingReview.noData}>—</strong>
              <p class="month-standing" data-standing="no-data">
                <span class="standing-chip"><CircleDashed size={13} strokeWidth={2.2} aria-hidden="true" />{$t.spendingReview.noData}</span>
                <span class="muted">{$t.spendingReview.compareAfterImport}</span>
              </p>
            {:else}
              <strong class="money" data-sensitive>{amountText(monthFigure)}</strong>
            {/if}
            {#if reading && current && !monthEmpty}
              {#if current.standing.kind === "no-usual"}
                <p class="month-standing muted">{$t.spendingInsight.usualNotYet(3 - (current.usual.kind === "unavailable" ? current.usual.fullMonthsAvailable : 0))}</p>
              {:else}
                {@const difference = current.standing.differenceFromMean}
                {@const direction = difference.coefficient.startsWith("-") ? $t.spendingReview.lessThanUsual : $t.spendingReview.moreThanUsual}
                <p class="month-standing" data-standing={current.standing.kind}>
                  <span class="standing-chip">
                    {#if current.standing.kind === "above"}<TrendingUp size={13} strokeWidth={2.2} aria-hidden="true" />{/if}
                    {reading.span.kind === "in-progress" ? $t.spendingInsight.standingToDate[current.standing.kind] : $t.spendingInsight.standing[current.standing.kind]}
                  </span>
                  {#if difference.coefficient !== "0"}
                    <span class="standing-difference">{direction.before} <span class="money" data-sensitive>{amountText(absolute(difference))}</span> {direction.after}</span>
                  {/if}
                  {#if current.usual.kind === "available"}
                    <span class="month-usual-range">
                      {reading.span.kind === "in-progress" ? $t.spendingReview.usualRangeToDate(reading.span.throughDay) : $t.spendingReview.usualRange}
                      <span class="money" data-sensitive>{amountText(current.usual.low)}</span>–<span class="money" data-sensitive>{amountText(current.usual.high)}</span>
                    </span>
                  {/if}
                </p>
              {/if}
            {/if}
          </div>

          {#if monthEmpty}
            <dl class="month-facts" data-month-facts-empty>
              <div>
                <dt>{$t.spendingReview.dailyMean}</dt>
                <dd class="fact-placeholder">—</dd>
                <dd class="fact-sub">{$t.spendingReview.usualPrefix} —</dd>
              </div>
              <div>
                <dt>{$t.spendingReview.largestPurchase}</dt>
                <dd class="fact-placeholder">—</dd>
                <dd class="fact-sub">—</dd>
              </div>
              <div class="pending-fact" data-total-status="complete">
                <dt>{$t.spendingReview.pendingPairs}</dt>
                <dd class="num fact-placeholder">{$t.spendingReview.pairsCount(0)}</dd>
                <dd class="fact-sub">{$t.spendingReview.noPendingPairs}</dd>
              </div>
            </dl>
          {:else if reading && current}
            <dl class="month-facts">
              <div>
                <dt>{$t.spendingReview.dailyMean}</dt>
                <dd><span class="money" data-sensitive>{amountText(current.dailyMean)}</span></dd>
                {#if current.usual.kind === "available"}<dd class="fact-sub">{$t.spendingReview.usualPrefix} <span class="money" data-sensitive>{amountText(current.usual.dailyMean)}</span></dd>{/if}
              </div>
              <div data-largest-purchase>
                <dt>{$t.spendingReview.largestPurchase}</dt>
                {#if largest}
                  <dd><span class="money" data-sensitive>{amountText(largest.amount)}</span></dd>
                  <dd class="fact-sub">{monthDayText(largest.occurrence)} · {largest.merchantLabel ?? $t.purchaseSpending.merchantUnavailable}</dd>
                {:else if largest === null}
                  <dd class="fact-empty">{$t.spendingReview.noPurchaseYet}</dd>
                {:else}
                  <dd class="fact-empty" aria-busy="true">—</dd>
                {/if}
              </div>
              <div
                class="pending-fact"
                data-pending-total={reading.caveat.kind === "may-include-duplicates" ? "" : undefined}
                data-total-status={reading.caveat.kind === "checking" ? "month-pending-unloaded" : reading.caveat.kind === "may-include-duplicates" ? "includes-pending-confirmation" : "complete"}
              >
                <dt>{$t.spendingReview.pendingPairs}</dt>
                {#if monthCandidateCount === null}
                  <dd class="fact-empty" role="status">{$t.spendingInsight.checkingDuplicates}</dd>
                {:else}
                  <dd class="num" class:accent={monthCandidateCount > 0}>{$t.spendingReview.pairsCount(monthCandidateCount)}</dd>
                  {#if monthCandidateCount > 0 || (pendingOverviewCount ?? 0) > 0}
                    <dd class="fact-sub"><button type="button" class="text-link" onclick={() => openMerge()}>{$t.spendingReview.openMerge}<ArrowRight size={13} strokeWidth={2.2} aria-hidden="true" /></button></dd>
                  {/if}
                {/if}
              </div>
            </dl>
          {:else if reading}
            <p class="month-empty">{$t.spendingInsight.noCurrencyThisMonth(selectedCurrency)}</p>
          {:else if report.totalStatus === "includes-pending-confirmation"}
            <p class="month-caveat" data-pending-total data-total-status="includes-pending-confirmation">{$t.purchaseSpending.pendingTotalNote}</p>
          {/if}
        </div>

        {#if reading || monthEmpty}
          <section class="category-breakdown" aria-labelledby="spending-category-title" data-category-breakdown>
            <header>
              <h2 id="spending-category-title">{$t.spendingReview.categoryTitle}</h2>
              <span>{$t.spendingReview.categoryShare}</span>
            </header>
            {#if monthEmpty}
              <div class="category-bar" aria-hidden="true"></div>
              <p class="category-empty">{$t.spendingReview.categoryNoData}</p>
            {:else if breakdown.length > 0}
              <div class="category-bar" aria-hidden="true">
                {#each breakdown.filter((row) => row.share > 0) as row (row.key)}
                  <span style:flex-grow={row.share} style:background={SPENDING_GROUP_COLORS[row.key]}></span>
                {/each}
              </div>
              <ul class="category-list">
                {#each breakdown as row (row.key)}
                  <li data-category-group={row.key}>
                    <span class="category-dot" style:background={SPENDING_GROUP_COLORS[row.key]} aria-hidden="true"></span>
                    <span class="category-name">{groupLabel($t, row.key)}</span>
                    <span class="category-share num" data-sensitive>{shareText(row.share, $locale)}</span>
                    <span class="money" data-sensitive>{amountText(row.amount)}</span>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="category-empty">{$t.spendingReview.categoryEmpty}</p>
            {/if}
          </section>
        {/if}
      </section>
    </div>

    {#if cards}
      <div class="block-frame">
        <div class="charts-row">
          <section class="card pace-card" aria-labelledby="spending-pace-title">
            <header class="card-head">
              <div>
                <h2 id="spending-pace-title">{$t.spendingReview.paceTitle}</h2>
                <p>{$t.spendingReview.paceMeta}</p>
              </div>
              {#if !monthEmpty}<ul class="pace-legend">
                <li><span class="legend-line" aria-hidden="true"></span>{$t.spendingInsight.seriesThisMonth}</li>
                {#if current?.usual.kind === "available"}
                  <li><span class="legend-dash" aria-hidden="true"></span>{$t.spendingInsight.seriesUsual}</li>
                  <li><span class="legend-band" aria-hidden="true"></span>{$t.spendingReview.seriesUsualRange}</li>
                {/if}
              </ul>{/if}
            </header>
            {#if monthEmpty}
              <div class="card-placeholder pace-placeholder" data-pace-empty>
                <span class="placeholder-icon" aria-hidden="true"><ChartLine size={18} strokeWidth={2} /></span>
                <strong>{$t.spendingReview.paceEmptyTitle}</strong>
                <p>{$t.spendingReview.paceEmptyBody}</p>
              </div>
            {:else if current && reading}
              {#if chartReady}
                <MonthPaceChart reading={current} span={reading.span} {selectedDay} onSelectDay={chooseDay} />
              {:else}
                <div class="month-chart-pending" aria-hidden="true"></div>
              {/if}
              {#if selectedDayReading}
                <div class="day-detail" data-day-detail>
                  <strong>{dateText(selectedDayReading.date)}</strong>
                  <span class="money" data-sensitive>{amountText(selectedDayReading.net)}</span>
                  <span>{$t.purchaseSpending.dayPurchasesCount(selectedDayReading.recordCount)}</span>
                  <button type="button" class="button secondary" onclick={() => spendingSession.chooseDay(null)}>{$t.purchaseSpending.showFullMonth}</button>
                </div>
              {/if}
              <div class="chart-footer">
                <label class="chart-period-picker">
                  <span>{$t.purchaseSpending.chooseDay}</span>
                  <select
                    aria-label={$t.purchaseSpending.chooseDayAria}
                    value={selectedDay ?? ""}
                    onchange={(event) => spendingSession.chooseDay(event.currentTarget.value || null)}
                  >
                    <option value="">{$t.purchaseSpending.showFullMonth}</option>
                    {#each current.days.filter((day) => day.tone !== "future") as day (day.date)}
                      <option value={day.date}>{monthDayText(day.date)}</option>
                    {/each}
                  </select>
                </label>
                {#if current.usual.kind === "available"}
                  <p class="chart-hint">{reading.span.kind === "in-progress"
                    ? $t.spendingInsight.usualBasisToDate(shortMonthText(current.usual.months[0], $locale), shortMonthText(current.usual.months[2], $locale), reading.span.throughDay)
                    : $t.spendingInsight.usualBasis(shortMonthText(current.usual.months[0], $locale), shortMonthText(current.usual.months[2], $locale))}</p>
                {/if}
              </div>
            {:else}
              <p class="month-empty">{$t.spendingInsight.noCurrencyThisMonth(selectedCurrency)}</p>
            {/if}
          </section>

          <section class="card trend-card" aria-labelledby="spending-trend-title">
            <header class="card-head">
              <div>
                <h2 id="spending-trend-title">{$t.spendingInsight.trendTitle}</h2>
                <p>{selectedCurrency}</p>
              </div>
            </header>
            {#if cards.trend === "empty" || !reading}
              <div class="card-placeholder trend-placeholder" data-trend-empty>
                <span class="placeholder-icon" aria-hidden="true"><ChartColumn size={18} strokeWidth={2} /></span>
                <strong>{$t.spendingReview.trendEmptyTitle}</strong>
                <p>{$t.spendingReview.trendEmptyBody}</p>
              </div>
              <dl class="trend-stats" data-trend-stats>
                {#each [$t.spendingReview.projection, $t.spendingReview.usualMean, $t.spendingReview.twelveMonthMean, $t.spendingReview.highestMonth] as label (label)}
                  <div><dt>{label}</dt><dd class="muted">—</dd></div>
                {/each}
              </dl>
            {:else}
              {#if chartReady}
                <MonthTrendChart months={trend} selectedMonth={reading.month} onSelectMonth={chooseMonth} />
              {:else}
                <div class="trend-chart-pending" aria-hidden="true"></div>
              {/if}
              <dl class="trend-stats" data-trend-stats>
                {#if projection?.kind === "projected"}
                  <div data-month-end-projection>
                    <dt>{$t.spendingReview.projection}<small>{$t.spendingReview.projectionBasis(projection.basisDays)}</small></dt>
                    <dd class="accent"><span aria-hidden="true">≈ </span><span class="money" data-sensitive>{amountText(projection.amount)}</span></dd>
                  </div>
                {/if}
                {#if current?.usual.kind === "available"}
                  <div>
                    <dt>{$t.spendingReview.usualMean}</dt>
                    <dd><span class="money" data-sensitive>{amountText(current.usual.fullMonthMean)}</span></dd>
                  </div>
                {/if}
                <div>
                  <dt>{$t.spendingReview.twelveMonthMean}</dt>
                  <dd>{#if trendStats.monthlyMean}<span class="money" data-sensitive>{amountText(trendStats.monthlyMean)}</span>{:else}<span class="muted">{$t.spendingReview.notEnoughMonths}</span>{/if}</dd>
                </div>
                {#if trendStats.highest}
                  <div>
                    <dt>{$t.spendingReview.highestMonth}<small>{monthText(trendStats.highest.month, $locale)}</small></dt>
                    <dd><span class="money" data-sensitive>{amountText(trendStats.highest.total)}</span></dd>
                  </div>
                {/if}
              </dl>
            {/if}
          </section>
        </div>
      </div>
    {/if}

    <div class="block-frame">
    <section class="card purchase-records-card" aria-labelledby="spending-records-title" aria-busy={refreshingRecords}>
      {#if refreshingRecords}<span class="records-spinner" aria-hidden="true" data-records-refreshing></span>{/if}
      <header class="records-head">
        <div class="records-title">
          <div>
            <h2 id="spending-records-title">{$t.purchaseSpending.purchases}</h2>
            <p>{$t.spendingReview.purchasesMeta(listPeriod, listCount)}</p>
          </div>
          {#if selectedDay}<button type="button" class="button secondary" onclick={() => spendingSession.chooseDay(null)}>{$t.purchaseSpending.showFullMonth}</button>{/if}
          {#if report.summary}
            <label class="record-search">
              <Search size={15} strokeWidth={2} aria-hidden="true" />
              <input
                type="search"
                value={searchText}
                placeholder={$t.spendingReview.searchPlaceholder}
                aria-label={$t.spendingReview.searchAria}
                data-record-search
                oninput={(event) => searchRecords(event.currentTarget.value)}
              />
            </label>
            {#if searchText.trim() !== ""}
              <div class="filters search-scope" role="group" aria-label={$t.spendingReview.searchScopeAria} data-search-scope>
                <button type="button" class="filter-btn" aria-pressed={!allMonths} onclick={() => applySearch("month")}>{$t.spendingReview.searchThisMonth}</button>
                <button type="button" class="filter-btn" aria-pressed={allMonths} data-search-all-months onclick={() => applySearch("all")}>{$t.spendingReview.searchAllMonths}</button>
              </div>
            {/if}
          {/if}
        </div>
        {#if searchSummary && searchSummary.count > 0}
          {@const found = $t.spendingReview.searchFound(searchSummary.count)}
          {@const paren = $t.spendingReview.parenthetical}
          <div class="search-summary" data-search-summary>
            <p data-search-found>{found.beforeCount}<span class="num">{searchSummary.count}</span>{found.afterCount}{#each countedForDisplay(searchSummary.counted) as total, index (total.currency)}{#if index > 0}<span data-sensitive>{" / "}</span>{/if}<span class="money" data-sensitive>{amountText(total)}</span>{/each}{found.afterAmounts}{#if searchSummary.possibleDuplicate}<span class="search-caveat" data-search-pending>{paren.before}{$t.purchaseSpending.includesPending}{paren.after}</span>{/if}</p>
            {#if searchSummary.items}
              {@const items = searchSummary.items}
              <p data-search-items>
                {@render countText($t.spendingReview.searchItemsFound(items.purchaseCount), items.purchaseCount)}
                {#if items.amount}{" · "}{$t.spendingReview.searchItemAmount} <span class="money" data-sensitive>{amountText(items.amount)}</span>{/if}
                {#if items.quantity}{" · "}<span data-search-quantity>{$t.spendingReview.searchQuantity} <span class="num">{plainDecimalText(items.quantity)}</span></span>{/if}
                {#if items.excludesSeparateDiscounts}{" · "}<span data-search-excludes-discounts>{$t.spendingReview.searchExcludesDiscounts}</span>{/if}
              </p>
              {#if items.unitPrices.length > 0}
                <div class="unit-prices" data-search-unit-prices>
                  <span class="unit-prices-label" id="search-unit-prices-label">{$t.spendingReview.searchUnitPrices}</span>
                  <ul aria-labelledby="search-unit-prices-label">
                    {#each items.unitPrices.slice(0, 3) as price (price.name)}
                      {@const range = unitPriceRange(price)}
                      <li data-search-unit-price>
                        <span class="unit-name">{price.name}</span>
                        <span class="unit-figures">{$t.spendingReview.searchLatestPrice} <span class="money" data-sensitive>{amountText(price.latest)}</span>{#if range}<span class="unit-range" data-sensitive>{paren.before}<span class="num">{moneyRangeText(range.lowest, range.highest, $locale)}</span>{paren.after}</span>{/if}</span>
                      </li>
                    {/each}
                    {#if items.unitPrices.length > 3}
                      <li class="unit-more" data-search-unit-prices-more>{@render countText($t.spendingReview.searchUnitPricesMore(items.unitPrices.length - 3), items.unitPrices.length - 3)}</li>
                    {/if}
                  </ul>
                </div>
              {/if}
            {/if}
          </div>
        {/if}
        {#if report.summary && breakdown.length > 0 && !allMonths}
          <div class="filters category-filter" role="group" aria-label={$t.spendingReview.categoryFilterAria}>
            <button type="button" class="filter-btn" aria-pressed={recordFilter.group === null} onclick={() => chooseGroup(null)}>
              {$t.spendingReview.allCategories}{#if !search}<span class="chip-count num">{monthSummary?.recordCount ?? 0}</span>{/if}
            </button>
            {#each breakdown.filter((row) => row.count > 0) as row (row.key)}
              <button type="button" class="filter-btn" aria-pressed={recordFilter.group === row.key} data-category-filter={row.key} onclick={() => chooseGroup(row.key)}>
                <span class="category-dot" style:background={SPENDING_GROUP_COLORS[row.key]} aria-hidden="true"></span>{groupLabel($t, row.key)}{#if !search}<span class="chip-count num">{row.count}</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </header>
      <div class="purchase-record-list">
        {#if recordReadFailed === "page"}
          <div class="records-failed">
            {@render recordsError("page")}
          </div>
        {:else}
          {#each detailsRecordGroups as group (group.date)}
            <section class="purchase-day-group" data-purchase-day={group.date}>
              <header class="purchase-day-heading">
                <strong>{dayHeadingText(group.date, $locale, allMonths ? today.slice(0, 4) : undefined)}</strong>
                <span>{$t.purchaseSpending.recordsCount(group.records.length)}</span>
                <div class="day-totals">{#each dayTotalsFor(reading, group.date, group.totals) as total (total.currency)}<span class="money" data-sensitive>{amountText(total)}</span>{/each}</div>
              </header>
              {#each group.records as record (record.purchaseId)}
                {@const groups = recordGroups(record)}
                {@const matched = search ? matchedItemLines(record, search) : null}
                {@const id = rowId(record)}
                <button
                  type="button"
                  class="purchase-record"
                  data-purchase-record
                  data-purchase-id={record.purchaseId}
                  data-basis={record.basis}
                  data-transaction-id={record.transaction?.transactionId ?? ""}
                  data-possible-duplicate={record.possibleDuplicate}
                  aria-labelledby="{id}-name {id}-amount"
                  aria-describedby={rowDescription(record, matched)}
                  onclick={() => openPurchase(record)}
                >
                  <span class="category-dot" style:background={SPENDING_GROUP_COLORS[groups[0] ?? "unclassified"]} aria-hidden="true"></span>
                  <span class="record-texts">
                    <strong id="{id}-name">{recordLabel(record)}</strong>
                    <span id="{id}-meta">{recordCategoryText($t, record)} · <span class="payment">{#if paymentLogo(record)}<InstitutionLogo institution={paymentLogo(record)} size={14} />{/if}{paymentMethodText($t, record)}</span>{#if occurrenceBasisLabel(record)}{" · "}<span class="fallback-date" data-date-basis="posting-date-fallback">{occurrenceBasisLabel(record)}</span>{/if}</span>
                    {#if search && matched && matched.lines.length > 0}
                      <span class="matched-items" data-matched-items>
                        {#each matched.lines as item, line (item.itemId)}
                          {@const lineAmount = matchedLineAmount(item)}
                          <span class="matched-item" id="{id}-item-{line}" data-matched-item>
                            <span class="matched-name">{#each highlightRuns(item.name ?? "", search) as run, index (index)}{#if run.hit}<mark>{run.text}</mark>{:else}{run.text}{/if}{/each}</span>
                            <span class="matched-figures">{#if item.quantity && item.unitPrice}{" · "}<span class="num">{plainDecimalText(item.quantity)}</span> × <span class="money" data-sensitive>{amountText(item.unitPrice)}</span>{/if}{#if lineAmount}{" · "}<span class="money" data-sensitive>{amountText(lineAmount)}</span>{/if}</span>
                          </span>
                        {/each}
                        {#if matched.more > 0}<span class="matched-item matched-more" id="{id}-more" data-matched-more>{@render countText($t.spendingReview.matchedItemsMore(matched.more), matched.more)}</span>{/if}
                      </span>
                    {/if}
                  </span>
                  {#if record.basis === "linked"}
                    <span class="status-tag merged" id="{id}-status" data-status="merged"><Link size={12} strokeWidth={2.2} aria-hidden="true" />{$t.spendingReview.statusMerged}</span>
                  {:else if record.possibleDuplicate}
                    <span class="status-tag pending" id="{id}-status" data-status="pending"><GitMerge size={12} strokeWidth={2.2} aria-hidden="true" />{$t.spendingReview.statusPending}</span>
                  {/if}
                  <strong class="record-amount money" id="{id}-amount" data-sensitive>{amountText(record.amount, record.basis === "refund")}</strong>
                  <span class="record-chevron" aria-hidden="true"><ChevronRight size={16} strokeWidth={2} /></span>
                </button>
              {/each}
            </section>
          {:else}
            <div class="purchase-empty" data-records-pending={refreshingRecords ? "" : undefined}>
              {#if refreshingRecords}
                <!-- A first page on its way is no answer yet, so no empty state shows. -->
              {:else if filterActive}
                <strong>{$t.spendingReview.noMatches}</strong>
                <button type="button" class="button" onclick={clearRecordFilter}>{$t.spendingReview.clearFilter}</button>
              {:else if monthEmpty}
                <div class="records-empty" data-records-empty>
                  <span class="records-empty-icon" aria-hidden="true"><ReceiptText size={24} strokeWidth={1.8} /></span>
                  <strong>{$t.spendingReview.recordsEmptyTitle}</strong>
                  <p>{$t.spendingReview.recordsEmptyBody}</p>
                  <div class="records-empty-actions">
                    <a class="button primary" href="#/automation" data-go-automation><RefreshCw size={15} strokeWidth={2} aria-hidden="true" />{$t.spendingReview.goToAutomation}</a>
                    <button type="button" class="button" aria-expanded={basisOpen} aria-controls="spending-basis" data-learn-basis onclick={() => basisOpen = !basisOpen}><Info size={15} strokeWidth={2} aria-hidden="true" />{$t.spendingReview.learnBasis}</button>
                  </div>
                  {#if basisOpen}
                    <section class="spending-basis" id="spending-basis" aria-labelledby="spending-basis-title" data-spending-basis>
                      <h3 id="spending-basis-title">{$t.purchaseSpending.basisTitle}</h3>
                      <p>{$t.purchaseSpending.basisDescription}</p>
                      <p>{$t.purchaseSpending.refundPeriod}</p>
                    </section>
                  {/if}
                </div>
              {:else}
                <strong>{$t.purchaseSpending.noPurchases}</strong><span>{$t.purchaseSpending.chooseOtherPeriod}</span>
              {/if}
            </div>
          {/each}
        {/if}
      </div>
      {#if hasMoreRecords}
        <div class="records-more">
          {#if recordReadFailed === "more"}
            {@render recordsError("more")}
          {:else}
            <button type="button" class="button" disabled={recordPage.status === "loading"} data-load-more-records onclick={() => void loadMoreRecords()}>
              {recordPage.status === "loading" && recordPage.read === "more" ? $t.common.loading : $t.purchaseSpending.showMore}
            </button>
          {/if}
        </div>
      {/if}
      <ManualSpendingList purchases={manualShown} currentYear={allMonths ? today.slice(0, 4) : undefined} />
    </section>
    </div>

    {#if pairingInvoice?.invoice}
      <section class="pairing-dialog-backdrop" data-pairing-dialog data-pairing-feedback="open-dialog">
        <div class="card pairing-dialog" role="dialog" aria-modal="true" aria-labelledby="pairing-title" aria-busy={busyAction !== null}>
          <div class="panel-title">
            <div><p class="eyebrow">{$t.purchaseSpending.manualMatch}</p><h2 id="pairing-title">{$t.purchaseSpending.choosePayment}</h2></div>
            <button type="button" class="modal-close" aria-label={$t.common.close} onclick={() => closePairing()}>&times;</button>
          </div>
          <p class="panel-meta">{$t.purchaseSpending.pairingHelp}</p>
          {#if pairingFeedbackText}<p class="panel-meta pairing-feedback" role="status">{pairingFeedbackText}</p>{/if}
          <div class="pairing-invoice-summary">
            <strong>{recordLabel(pairingInvoice)}</strong>
            <span>{dateText(pairingInvoice.occurrence.value)} · <span class="money" data-sensitive>{amountText(pairingInvoice.amount)}</span></span>
          </div>
          <fieldset class="payment-options" data-total-candidate-count={pairingCandidateTotal} data-loaded-candidate-count={pairingCandidates?.length ?? 0}>
            <legend>{$t.purchaseSpending.eligiblePayments}</legend>
            {#if pairingCandidatesLoading}
              <span class="panel-meta pairing-loading" role="status"><span class="pairing-spinner" aria-hidden="true"></span>{$t.purchaseSpending.preparingCandidates}</span>
            {:else}
              {#each visibleEligiblePayments as payment (payment.purchaseId)}
                <label class="payment-option">
                  <input type="radio" name="spending-payment" value={payment.transactionId} checked={selectedPaymentId === payment.transactionId} onchange={() => spendingSession.selectPayment(payment.transactionId)} />
                  <span><strong>{pairingBasisLabel(payment)}</strong><span>{pairingRecordLabel(payment)}</span><small>{dateText(payment.occurrence.value)} · <span class="money" data-sensitive>{amountText(payment.amount)}</span></small></span>
                </label>
              {:else}
                <span class="panel-meta">{$t.purchaseSpending.noEligiblePayments}</span>
              {/each}
            {/if}
            {#if pairingCandidateTotal > paymentVisibleCount}
              <button type="button" class="button secondary show-more-payments" disabled={pairingCandidatesLoading} data-show-more-payments onclick={() => void showMorePayments()}>{$t.purchaseSpending.showMore}</button>
            {/if}
          </fieldset>
          {#if selectedPayment}
            <div class="pairing-effect" data-direct-pair-effect>
              <strong>{$t.purchaseSpending.recognitionAfterMatch}</strong>
              <span>{$t.purchaseSpending.amountCurrencyFromBank}: <span class="money" data-sensitive>{amountText(selectedPayment.amount)}</span></span>
              <span>{$t.purchaseSpending.dateFromInvoice}: {dateText(pairingInvoice.occurrence.value)}</span>
              {#if pairingAmountsDiffer(pairingInvoice.amount, selectedPayment.amount)}
                <span>{$t.purchaseSpending.sourceDifferenceNotInferred}</span>
              {/if}
            </div>
          {/if}
          {#if busyAction !== null}
            <span class="panel-meta pairing-loading" role="status" data-pairing-feedback="confirm-busy"><span class="pairing-spinner" aria-hidden="true"></span>{$t.purchaseSpending.savingPair}</span>
          {/if}
          <button type="button" class="button primary" disabled={!selectedPayment || pairingCandidatesLoading || busyAction !== null || isUpdating} data-confirm-direct-pair onclick={() => void confirmDirectPair()}>{$t.purchaseSpending.confirmMatch}</button>
        </div>
      </section>
    {/if}

    {#if detailShown && !mergeTab}
      <SpendingPurchaseModal
        record={detailShown}
        pendingItem={detailPendingItem}
        pendingTotal={pendingOverviewCount}
        position={{ index: detailIndex, total: liveRecords.length }}
        {review}
        busy={busyAction !== null || isUpdating}
        onStep={stepPurchase}
        onDecide={(pair, action) => void decidePair(pair, action)}
        onRevoke={(record) => void revokeLink(record)}
        onOpenPairing={openPairing}
        onOpenMerge={openMerge}
        onClose={() => detailRecord = null}
      />
    {/if}

    {#if mergeTab}
      <SpendingMergeModal
        {review}
        initialTab={mergeTab}
        busy={busyAction !== null || isUpdating}
        onDecide={(pair, action) => void decidePair(pair, action)}
        onRevoke={(record) => void revokeLink(record)}
        onClose={() => mergeTab = null}
      />
    {/if}

    {#if classifyOpen}
      <SpendingClassifyModal
        queue={classifyQueue}
        busy={busyAction !== null || isUpdating}
        onApply={applyClassification}
        onClose={() => classifyOpen = false}
      />
    {/if}

    {#if canonical.availability === "unavailable"}
      <p class="panel-meta purchase-canonical-note">{$t.purchaseSpending.missingCanonical}</p>
    {/if}
  </div>
</DashboardShell>

<style>
  .block-frame { position: relative; min-width: 0; }
  .purchase-spending { display: grid; gap: var(--space-6); }
  .purchase-spending :global(button) { transition: background 160ms ease, border-color 160ms ease, color 160ms ease; }
  .purchase-action-error { padding: var(--space-4) var(--space-5); border-color: color-mix(in oklch, var(--danger) 35%, var(--border)); background: color-mix(in oklch, var(--danger) 8%, white); color: var(--danger); }
  .muted { color: var(--muted); }
  .accent { color: var(--accent); }
  h2 { margin: 0; font-size: 16px; font-weight: 700; line-height: 1.3; }

  .merge-trigger { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--fg); font-size: 13px; font-weight: 680; white-space: nowrap; cursor: pointer; }
  .merge-trigger:hover:not(:disabled) { background: var(--surface-soft); }
  .merge-trigger:disabled { color: var(--muted); cursor: default; }
  .merge-count { min-width: 20px; padding: 1px 6px; border-radius: 999px; background: var(--accent); color: white; font-size: 11px; font-weight: 750; text-align: center; }

  .icon-button { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--fg); cursor: pointer; }
  .icon-button:hover:not(:disabled) { background: var(--surface-soft); }
  .icon-button:disabled { opacity: 0.48; cursor: not-allowed; }
  .icon-button:focus-visible, .text-link:focus-visible, .merge-trigger:focus-visible { outline: none; box-shadow: 0 0 0 3px color-mix(in oklch, var(--accent) 18%, transparent); }
  .text-link { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 650; cursor: pointer; }
  .text-link:hover { text-decoration: underline; text-underline-offset: 3px; }

  .month-overview { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); gap: var(--space-8); padding: var(--space-6); }
  .month-summary { display: grid; align-content: start; gap: var(--space-4); min-width: 0; }
  .month-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-4); }
  .month-nav { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
  .month-nav h2 { font-size: 20px; white-space: nowrap; }
  .month-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--space-2); }
  .data-through { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: var(--surface-soft); color: var(--muted); font-size: 12px; font-weight: 560; white-space: nowrap; }
  .month-figure { display: grid; gap: 6px; min-width: 0; }
  .figure-label, .month-facts dt { color: var(--muted); font-size: 11px; font-weight: 720; letter-spacing: 0.06em; }
  .figure-placeholder { color: var(--muted); font-size: clamp(32px, 3.4vw, 44px); font-weight: 750; line-height: 1.1; }
  .month-facts .fact-placeholder { color: var(--muted); }
  .month-figure > .money { font-size: clamp(32px, 3.4vw, 44px); font-weight: 750; line-height: 1.1; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .month-standing { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0; font-size: 14px; line-height: 1.5; }
  .month-standing.muted { font-size: 13px; }
  .standing-chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: var(--radius-sm); background: var(--surface-soft); color: var(--muted); font-size: 12px; font-weight: 720; }
  .month-standing[data-standing="above"] .standing-chip { background: color-mix(in oklch, var(--warn) 10%, white); color: color-mix(in oklch, var(--warn) 82%, var(--fg)); }
  .standing-difference { font-weight: 560; }
  .month-usual-range { color: var(--muted); font-size: 13px; }
  .month-usual-range .money, .standing-difference .money { white-space: nowrap; }
  .month-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; border: 1px solid var(--border); border-radius: 12px; }
  .month-facts > div { display: grid; align-content: start; gap: 4px; min-width: 0; padding: var(--space-3) var(--space-4); }
  .month-facts > div + div { border-left: 1px solid var(--border); }
  .month-facts dd { margin: 0; min-width: 0; font-size: 20px; font-weight: 750; line-height: 1.25; overflow-wrap: anywhere; }
  .month-facts .fact-sub { color: var(--muted); font-size: 12px; font-weight: 400; }
  .month-facts .fact-sub .money { white-space: nowrap; }
  .month-facts .fact-empty { color: var(--muted); font-size: 13px; font-weight: 500; }
  .pending-fact .text-link { font-size: 12px; }
  .month-caveat { margin: 0; color: var(--warn); font-size: 13px; }
  .month-empty { margin: 0; padding: var(--space-8) 0; color: var(--muted); text-align: center; }

  .category-breakdown { display: grid; align-content: start; gap: 14px; min-width: 0; padding-left: var(--space-8); border-left: 1px solid var(--border); }
  .category-breakdown header { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
  .category-breakdown header span { color: var(--muted); font-size: 12px; }
  .category-bar { display: flex; gap: 2px; height: 10px; overflow: hidden; border-radius: 999px; background: var(--surface-soft); }
  .category-bar span { flex-basis: 0; min-width: 2px; }
  .category-list { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
  .category-list li { display: flex; align-items: center; gap: 10px; padding: 7px 0; font-size: 14px; }
  .category-name { flex: 1; min-width: 0; font-weight: 560; }
  .category-share { color: var(--muted); font-size: 13px; font-weight: 700; }
  .category-list .money { min-width: 104px; font-weight: 750; text-align: right; white-space: nowrap; }
  .category-dot { flex: none; width: 8px; height: 8px; border-radius: 999px; }
  .category-empty { margin: 0; color: var(--muted); font-size: 13px; }

  .charts-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 346px); gap: var(--space-6); align-items: stretch; }
  .pace-card, .trend-card { display: grid; align-content: start; gap: var(--space-3); min-width: 0; padding: var(--space-5); }
  .trend-card { grid-template-rows: auto auto 1fr; }
  .card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-3); }
  .card-head p, .records-title p { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
  .pace-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0; padding: 0; color: var(--muted); font-size: 12px; font-weight: 560; list-style: none; }
  .pace-legend li { display: inline-flex; align-items: center; gap: 6px; }
  .legend-line { width: 14px; height: 3px; border-radius: 2px; background: var(--accent); }
  .legend-dash { width: 14px; height: 0; border-top: 2px dashed var(--muted); }
  .legend-band { width: 14px; height: 10px; border-radius: 2px; background: color-mix(in oklch, var(--muted) 12%, transparent); }
  .month-chart-pending { min-height: 340px; border-radius: 12px; background: var(--surface-soft); }
  .card-placeholder { display: grid; place-content: center; justify-items: center; gap: var(--space-2); padding: var(--space-6); border-radius: 12px; background: var(--surface-soft); text-align: center; }
  .card-placeholder strong { font-size: 14px; font-weight: 650; }
  .card-placeholder p { max-width: 300px; margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .placeholder-icon { display: grid; place-items: center; width: 40px; height: 40px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--muted); }
  .pace-placeholder { min-height: 380px; }
  .trend-placeholder { min-height: 226px; }
  .trend-chart-pending { min-height: 240px; border-radius: 12px; background: var(--surface-soft); }
  .day-detail { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-4); padding: var(--space-2) var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); font-size: 13px; }
  .day-detail > span { color: var(--muted); }
  .day-detail > .money { color: var(--fg); font-weight: 750; }
  .day-detail .button { min-height: 32px; margin-left: auto; }
  .chart-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-4); }
  .chart-period-picker { display: flex; align-items: center; gap: var(--space-2); color: var(--muted); font-size: 12px; }
  .chart-period-picker select { min-height: 32px; max-width: 210px; padding: 0 var(--space-3); border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--fg); font: inherit; }
  .chart-hint { margin: 0; color: var(--muted); font-size: 12px; }
  .trend-stats { display: grid; align-content: end; gap: 10px; margin: 0; padding-top: var(--space-3); border-top: 1px solid var(--border); }
  .trend-stats > div { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
  .trend-stats dt { display: grid; gap: 1px; color: var(--muted); font-size: 12px; font-weight: 560; }
  .trend-stats dt small { font-size: 11px; font-weight: 400; }
  .trend-stats dd { margin: 0; font-size: 14px; font-weight: 750; text-align: right; white-space: nowrap; }
  .trend-stats dd .muted { font-size: 12px; font-weight: 400; white-space: normal; }

  .purchase-records-card { position: relative; min-width: 0; overflow: hidden; }
  /* In the corner gutter, clear of the search box and scope toggle at the header's edge. */
  .records-spinner { position: absolute; top: 8px; right: 8px; width: 14px; height: 14px; border: 2px solid var(--border); border-top-color: var(--accent); border-radius: 50%; animation: pairing-spin 700ms linear infinite; }
  .records-head { display: grid; gap: 14px; padding: var(--space-5) var(--space-5) var(--space-4); }
  .records-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
  .records-title > div { flex: 1; min-width: 0; }
  .record-search { display: flex; align-items: center; gap: var(--space-2); width: min(240px, 100%); height: 36px; padding: 0 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--muted); }
  .record-search:focus-within { border-color: var(--fg); box-shadow: 0 0 0 3px var(--surface-soft); }
  .record-search input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: none; background: transparent; color: var(--fg); font: inherit; font-size: 13px; }
  .record-search input::placeholder { color: var(--muted); }
  /* The field's border draws its focus, so the input inside draws none. */
  .record-search input:focus-visible { box-shadow: none; }
  .records-title > .search-scope { display: flex; flex: none; gap: 2px; padding: 3px; border-radius: 10px; background: var(--surface-soft); }
  .search-scope .filter-btn { font-weight: 560; }
  .search-scope .filter-btn[aria-pressed="true"] { border-color: var(--border); background: var(--surface); color: var(--fg); font-weight: 700; box-shadow: 0 1px 2px rgb(15 23 42 / 0.08); }
  .search-summary { display: grid; gap: 2px; }
  .search-summary p { margin: 0; font-size: 13px; line-height: 1.5; }
  .search-summary [data-search-found] { font-weight: 650; }
  .search-summary [data-search-items] { color: var(--muted); font-size: 12px; }
  .search-summary .money { white-space: nowrap; }
  .search-caveat { color: var(--warn); font-weight: 560; }
  .unit-prices { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: var(--space-3); color: var(--muted); font-size: 12px; line-height: 1.5; }
  .unit-prices ul { display: grid; grid-template-columns: minmax(0, max-content) max-content; column-gap: var(--space-3); justify-content: start; margin: 0; padding: 0; list-style: none; }
  .unit-prices li { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; }
  .unit-prices .unit-more { display: block; }
  .unit-name { overflow: hidden; color: var(--fg); text-overflow: ellipsis; white-space: nowrap; }
  .unit-figures { white-space: nowrap; }
  .category-filter { display: flex; flex-wrap: wrap; justify-self: start; gap: 2px; padding: 4px; border-radius: 12px; background: var(--surface-soft); }
  .category-filter .filter-btn { gap: 6px; font-weight: 560; }
  .category-filter .filter-btn[aria-pressed="true"] { border-color: var(--border); background: var(--surface); color: var(--fg); font-weight: 700; box-shadow: 0 1px 2px rgb(15 23 42 / 0.08); }
  .category-filter .category-dot { width: 7px; height: 7px; }
  .chip-count { color: var(--muted); font-size: 12px; font-weight: 700; }
  .purchase-day-group { border-top: 1px solid var(--border); }
  .purchase-day-heading { display: flex; align-items: center; gap: 10px; padding: 9px var(--space-5); border-bottom: 1px solid var(--border); background: var(--surface-soft); }
  .purchase-day-heading strong { font-size: 13px; }
  .purchase-day-heading > span { color: var(--muted); font-size: 12px; }
  .day-totals { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-3); margin-left: auto; padding-right: 28px; }
  .day-totals .money { font-size: 13px; font-weight: 750; }
  .purchase-record { display: flex; align-items: center; gap: var(--space-3); width: 100%; min-height: 62px; padding: 12px var(--space-5); border: 0; border-bottom: 1px solid color-mix(in oklch, var(--border) 70%, transparent); background: var(--surface); color: var(--fg); font: inherit; text-align: left; }
  .purchase-day-group .purchase-record:last-child { border-bottom: 0; }
  .purchase-record { cursor: pointer; }
  .purchase-record:hover { background: color-mix(in oklch, var(--accent) 4%, white); }
  /* Inset: the card clips an outer ring on a full-width row. */
  .purchase-record:focus-visible { outline: none; background: color-mix(in oklch, var(--accent) 4%, white); box-shadow: inset 0 0 0 2px var(--accent); }
  .record-texts { display: grid; flex: 1; gap: 2px; min-width: 0; }
  .record-texts strong { overflow: hidden; font-size: 14px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
  .record-texts > span { overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  .record-texts > .matched-items { display: grid; gap: 1px; margin-top: 3px; overflow: visible; white-space: normal; }
  /* A long name gives way first; the quantity, unit price, and amount stay whole. */
  .matched-item { display: flex; min-width: 0; color: var(--muted); font-size: 12px; white-space: nowrap; }
  .matched-name { overflow: hidden; min-width: 0; color: var(--fg); text-overflow: ellipsis; }
  .matched-figures { flex: none; white-space: pre; }
  .matched-item.matched-more { display: block; }
  .matched-item mark { border-radius: 2px; background: var(--accent-soft); color: var(--accent); font-weight: 650; }
  /* The paying Institution's logo leads its name, as in the classify inbox. */
  .payment :global(.institution-logo) { margin-right: 4px; vertical-align: -2px; }
  /* A note on where the date came from, not a warning: it stays in the line's muted voice. */
  .fallback-date { color: inherit; }
  .status-tag { display: inline-flex; flex: none; align-items: center; gap: 4px; padding: 3px 8px; border-radius: var(--radius-sm); background: var(--surface-soft); color: var(--muted); font-size: 11px; font-weight: 720; white-space: nowrap; }
  .status-tag.pending { background: var(--accent-soft); color: var(--accent); }
  .record-amount { flex: none; min-width: 110px; font-size: 14px; font-weight: 750; text-align: right; white-space: nowrap; }
  .record-chevron { display: grid; flex: none; place-items: center; width: 16px; color: var(--muted); }
  .records-more { padding: var(--space-4) var(--space-5); border-top: 1px solid var(--border); }
  .records-more > .button { width: 100%; }
  .records-failed { padding: var(--space-4) var(--space-5); border-top: 1px solid var(--border); }
  .records-error { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border)); border-radius: var(--radius); color: var(--danger); font-size: 13px; }
  .records-error .button { min-height: 32px; margin-left: auto; }
  .purchase-empty { display: grid; justify-items: center; gap: var(--space-2); padding: var(--space-8) var(--space-5); border-top: 1px solid var(--border); color: var(--muted); text-align: center; }
  .purchase-empty strong { color: var(--fg); }
  .records-empty { display: grid; justify-items: center; gap: 12px; padding: 32px 0 40px; }
  .records-empty-icon { display: grid; place-items: center; width: 56px; height: 56px; border-radius: var(--radius-lg); background: var(--accent-soft); color: var(--accent); }
  .records-empty strong { font-size: 18px; font-weight: 700; }
  .records-empty p { max-width: 440px; margin: 0; font-size: 13px; line-height: 21px; }
  .records-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); padding-top: var(--space-2); }
  .records-empty-actions .button { text-decoration: none; }
  .records-empty-actions .button.primary:hover { background: color-mix(in oklch, var(--fg) 86%, white); }
  .records-empty-actions .button:not(.primary):hover { background: var(--surface-soft); }
  .records-empty-actions .button:focus-visible { outline: none; box-shadow: 0 0 0 3px color-mix(in oklch, var(--accent) 18%, transparent); }
  .spending-basis { display: grid; gap: 6px; max-width: 440px; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-soft); text-align: left; }
  .spending-basis h3 { margin: 0; color: var(--fg); font-size: 13px; font-weight: 700; }
  .spending-basis p { font-size: 12px; line-height: 1.6; }
  .purchase-canonical-note { margin: 0; color: var(--muted); font-size: 12px; }

  .pairing-dialog-backdrop { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: var(--space-5); background: rgba(14, 18, 28, 0.44); -webkit-backdrop-filter: blur(10px) saturate(0.84); backdrop-filter: blur(10px) saturate(0.84); }
  .pairing-dialog { width: min(680px, 100%); max-height: 85vh; overflow: auto; padding: var(--space-5); }
  .pairing-invoice-summary, .pairing-effect { display: grid; gap: 4px; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); }
  .pairing-invoice-summary span, .pairing-effect span { color: var(--muted); font-size: 12px; }
  .payment-options { display: grid; gap: var(--space-2); margin: var(--space-4) 0; padding: 0; border: 0; }
  .payment-options legend { margin-bottom: var(--space-2); font-weight: 700; }
  .payment-option { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer; }
  .payment-option:hover { border-color: color-mix(in oklch, var(--accent) 35%, var(--border)); background: var(--accent-soft); }
  .payment-option > span { display: grid; gap: 3px; }
  .payment-option small { color: var(--muted); }
  .pairing-effect { margin-bottom: var(--space-4); }
  .pairing-loading { display: inline-flex; align-items: center; gap: 7px; }
  .pairing-spinner { width: 12px; height: 12px; border: 2px solid color-mix(in oklch, var(--accent) 25%, transparent); border-top-color: var(--accent); border-radius: 50%; animation: pairing-spin 700ms linear infinite; }
  @keyframes pairing-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .pairing-spinner, .records-spinner { animation: none; }
  }

  @media (max-width: 1100px) {
    .month-overview { grid-template-columns: 1fr; gap: var(--space-6); }
    .category-breakdown { padding: var(--space-6) 0 0; border-top: 1px solid var(--border); border-left: 0; }
    .charts-row { grid-template-columns: 1fr; }
  }
  @media (max-width: 680px) {
    .month-overview { padding: var(--space-5); }
    .month-facts { grid-template-columns: 1fr; }
    .month-facts > div + div { border-top: 1px solid var(--border); border-left: 0; }
    .record-search { width: 100%; }
    .day-detail .button { margin-left: 0; }
    .purchase-record { flex-wrap: wrap; }
    .record-amount { min-width: 0; }
    .status-tag { order: 4; }
    .day-totals { padding-right: 0; }
  }
</style>
