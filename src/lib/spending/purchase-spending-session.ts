import { writable, type Readable, type Writable } from "svelte/store";
import type { OctopusBeakApi } from "$lib/desktop/api.ts";
import type { SpendingPurchaseRecordView, SpendingPurchaseReportView } from "./purchase-matching.ts";
import { spendingCategoryCodesForGroup } from "./category-groups.ts";
import type { CategoryBreakdownKey } from "./spending-insights.ts";
import {
  inFinancialPageActionSubject,
  type FinancialPageActionReply,
  type FinancialPageActionRequest,
  type FinancialPageActionResult,
} from "../financial/page-actions.ts";
import {
  reconcileSpendingPageActionSummary,
  spendingCanonicalAt,
  SPENDING_UNCLASSIFIED_CATEGORY_SELECTOR,
  type SpendingCandidatePageDto,
  type SpendingCandidatePageItem,
  type SpendingCandidatePairRef,
  type SpendingPageDto,
  type SpendingPairingCandidateView,
  type SpendingPurchaseReportSummaryDto,
  preserveSpendingMonthSelection,
  spendingMonths,
} from "./model.ts";
import { createSpendingPageReader } from "./page-reader.ts";
import type { PurchaseSearchSummary } from "../../ledger/canonical/purchase-search.ts";

export type PurchaseSpendingReport = SpendingPurchaseReportView & Readonly<{
  summary?: SpendingPurchaseReportSummaryDto;
}>;

type PurchaseRecord = SpendingPurchaseRecordView;
type SpendingApi = OctopusBeakApi["spending"];

export type PurchaseSpendingTransport = Pick<SpendingApi,
  | "loadRecordPage"
  | "loadCandidatePage"
  | "cancelCandidatePage"
  | "applyPageAction"
  | "rankPairingCandidates"
  | "prewarmPairingCandidates"
>;

export type PurchaseSpendingTimer = ReturnType<typeof setTimeout>;
export interface PurchaseSpendingClock {
  setTimeout(callback: () => void, delayMs: number): PurchaseSpendingTimer;
  clearTimeout(timer: PurchaseSpendingTimer): void;
}

export type PurchaseSpendingFeedback = Readonly<{
  kind: "localized";
  key: "pairingSelectionUnavailable" | "pairingDataChanged" | "pairingInvoiceUnavailable";
}> | Readonly<{
  kind: "error";
  message: string;
}>;

/**
 * What the page asks a Financial page action to do. The session builds the
 * request at the data version it shows, so callers never name a version or
 * an identity it can derive itself.
 */
export type SpendingPageIntent =
  | Readonly<{ kind: "decide"; pair: SpendingCandidatePairRef; decision: "confirm" | "deny" }>
  /** Confirm the pairing modal's invoice with its selected payment. */
  | Readonly<{ kind: "direct" }>
  | Readonly<{ kind: "revoke"; record: PurchaseRecord }>
  /** Set or, with a null code, clear the user's category on one purchase (ADR 0038). */
  | Readonly<{ kind: "category"; purchaseId: string; categoryCode: string | null }>
  /** Set or, with a null code, clear the user's category on every named purchase, in one commit or none. */
  | Readonly<{ kind: "category_many"; purchaseIds: readonly string[]; categoryCode: string | null }>
  /** Confirm the strong pairs the user was shown, in one commit or none. */
  | Readonly<{
    kind: "strong";
    shownKnowledgeAt: number;
    month: string | null;
    pairs: readonly SpendingCandidatePairRef[];
  }>;

/**
 * How a page action ended. It never rejects: `refused` ran nothing because
 * another action runs, a newer page waits, or the intent no longer applies;
 * `failed` carries the error for a caller that shows its own.
 */
export type SpendingPageActionOutcome =
  | FinancialPageActionReply
  | Readonly<{ status: "refused" }>
  | Readonly<{ status: "failed"; message: string }>;

/** Where a record search looks: the shown month, or every month. */
export type SpendingSearchScope = "month" | "all";

/**
 * The 購買明細 filter: a display group (or Unclassified) and a Purchase
 * search. Every month applies only while the search has words, and lists
 * no group: recordFilter() keeps every filter to those rules.
 */
export type SpendingRecordFilter = Readonly<{
  group: CategoryBreakdownKey | null;
  query: string;
  scope: SpendingSearchScope;
}>;

const noRecordFilter: SpendingRecordFilter = Object.freeze({ group: null, query: "", scope: "month" });

/** A read of the record list: the view's first page, or the next page of the view the list holds. */
export type RecordPageRead = "page" | "more";

/** The record list's read: none running, one running, or one that failed and waits for a retry. */
export type RecordPageStatus =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "loading" | "failed"; read: RecordPageRead }>;

const RECORD_PAGE_IDLE: RecordPageStatus = Object.freeze({ status: "idle" });
const recordPageStatus = (status: "loading" | "failed", read: RecordPageRead): RecordPageStatus => Object.freeze({ status, read });

function recordFilter(filter: SpendingRecordFilter): SpendingRecordFilter {
  const query = filter.query.trim();
  const scope = query === "" ? "month" : filter.scope;
  return Object.freeze({ group: scope === "all" ? null : filter.group, query, scope });
}

export type PurchaseSpendingSnapshot = Readonly<{
  report: PurchaseSpendingReport;
  isUpdating: boolean;
  canonical: SpendingPageDto["canonical"];
  /** The user's explicit month; null follows today's month. */
  selectedMonth: string | null;
  activeMonth: string;
  /** Every month the page can open, oldest first. */
  months: readonly string[];
  selectedDay: string | null;
  recordFilter: SpendingRecordFilter;
  /** The summary of everything the search lists, from its first page; null without a search. */
  recordSearchSummary: PurchaseSearchSummary | null;
  busyAction: string | null;
  actionError: PurchaseSpendingFeedback | null;
  /** Why the month's pending pairs could not be read; a record read's failure is recordPage's. */
  candidatePageError: string;
  pairingFeedback: "selectionUnavailable" | "";
  pairingInvoice: PurchaseRecord | null;
  selectedPaymentId: string;
  paymentVisibleCount: number;
  monthCandidateCount: number | null;
  /** The active month's pending pairs with their strength and reasons, as loaded. */
  candidateItems: readonly SpendingCandidatePageItem[];
  monthCandidateLoading: boolean;
  recordPage: RecordPageStatus;
  hasMoreRecords: boolean;
  pairingCandidates: readonly SpendingPairingCandidateView[] | null;
  validatedSelectedCandidate: SpendingPairingCandidateView | null;
  pairingCandidateTotal: number;
  pairingCandidatesLoading: boolean;
}>;

type MutablePatch<T> = { -readonly [K in keyof T]?: T[K] };

export interface PurchaseSpendingSessionOptions {
  report: PurchaseSpendingReport;
  canonical: SpendingPageDto["canonical"];
  refreshSummary: () => Promise<void>;
  transport: PurchaseSpendingTransport;
  /** `YYYY-MM-DD` in the ledger's calendar; its month is the default month. */
  today: string;
  clock?: PurchaseSpendingClock;
}

export interface PurchaseSpendingSession {
  readonly state: Readable<PurchaseSpendingSnapshot>;
  start(): void;
  receiveLive(report: PurchaseSpendingReport, canonical: SpendingPageDto["canonical"]): void;
  /**
   * Show another month. A month search reads its words again in it, and
   * `query` stands for words the page holds that the filter has not taken.
   */
  chooseMonth(month: string, query?: string): void;
  /** Moves the default month forward when the date crosses into a new month. */
  setToday(today: string): void;
  /** A day of the shown month; it brings an every-month search back to the month. */
  chooseDay(day: string | null): void;
  setRecordFilter(filter: SpendingRecordFilter): void;
  selectPayment(transactionId: string): void;
  showMorePayments(): Promise<void>;
  loadMoreRecords(): Promise<void>;
  /** Read again the record page whose read failed: the view's first page, or its next page. */
  retryRecordPage(): void;
  openPairing(record: PurchaseRecord): void;
  closePairing(): void;
  /**
   * Run one Financial page action (ADR 0105, ADR 0111) and take its result
   * when it wrote a commit on a version the page has reached; otherwise the
   * live view brings the page forward. A pairing action's failure shows on
   * the page; a category or strong-batch failure is the caller's to show.
   */
  applyPageAction(intent: SpendingPageIntent): Promise<SpendingPageActionOutcome>;
  dispose(): void;
}

const defaultClock: PurchaseSpendingClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
};

let nextSessionId = 1;
/** How long the page waits after an action before it re-reads the month's records. */
const RECORD_REFRESH_DELAY_MS = 1_200;
const REFUSED = Object.freeze({ status: "refused" as const });

type PageActionPlan = Readonly<{
  busyAction: string;
  request: FinancialPageActionRequest;
  /** "page" shows a failure as the page's action error; "caller" leaves it to the caller. */
  errors: "page" | "caller";
  /** Runs once the action committed, before the page takes it. */
  committed?: () => void;
}>;
const initialPairingCandidateCount = 50;

/**
 * Owns the asynchronous lifetime of one mounted purchase-spending page.
 * Callers observe a read-only snapshot and send user intents through methods;
 * versions, requests, eligibility, deferred work, and disposal stay private.
 */
export function createPurchaseSpendingSession(options: PurchaseSpendingSessionOptions): PurchaseSpendingSession {
  const clock = options.clock ?? defaultClock;
  const sessionId = nextSessionId++;
  const session = new PurchaseSpendingSessionImplementation(options, clock, sessionId);
  return session;
}

/** Desktop adapter. Resolve the bridge lazily so server rendering stays inert. */
export function createDesktopPurchaseSpendingTransport(): PurchaseSpendingTransport {
  const api = () => window.octopusBeak.spending;
  return {
    loadRecordPage: (input) => api().loadRecordPage(input),
    loadCandidatePage: (input, requestId) => api().loadCandidatePage(input, requestId),
    cancelCandidatePage: (requestId) => api().cancelCandidatePage(requestId),
    applyPageAction: (input) => api().applyPageAction(input),
    rankPairingCandidates: (input) => api().rankPairingCandidates(input),
    prewarmPairingCandidates: (input) => api().prewarmPairingCandidates(input),
  };
}

class PurchaseSpendingSessionImplementation implements PurchaseSpendingSession {
  private readonly store: Writable<PurchaseSpendingSnapshot>;
  readonly state: Readable<PurchaseSpendingSnapshot>;
  private value: PurchaseSpendingSnapshot;
  private readonly reader;
  private readonly options: PurchaseSpendingSessionOptions;
  private readonly clock: PurchaseSpendingClock;
  private readonly sessionId: number;
  private todayMonth: string;
  private started = false;
  private disposed = false;
  private previousIncomingReport: PurchaseSpendingReport;
  private pendingReport: PurchaseSpendingReport | null = null;
  private recordPageNextCursor: string | null = null;
  private recordPageRecords: readonly PurchaseRecord[] = [];
  private candidatePageItems: readonly SpendingCandidatePageDto["items"][number][] = [];
  private candidatePageNextOffset: number | null = null;
  private pairingNextOffset: number | null = null;
  private requestedMonthDataKey = "";
  private loadedMonthDataKey = "";
  /** The record view the published search summary was read for. */
  private searchSummaryViewKey = "";
  private candidatePageMonthKey = "";
  private candidatePageRequestId: string | null = null;
  private candidatePageTimer: PurchaseSpendingTimer | null = null;
  private recordRefreshTimer: PurchaseSpendingTimer | null = null;
  private pendingRecordRefresh: Readonly<{
    knowledgeAt: number;
    month: string | null;
    day: string | null;
    key: string;
    requestToken: number;
  }> | null = null;
  private monthDataRequestToken = 0;
  private candidatePageRequestToken = 0;
  private pairingRequestToken = 0;
  private actionRequestToken = 0;
  private nextCandidateRequestId = 1;
  private pairingDataVersion: number | null = null;
  private pairingPrewarmVersion: number | null = null;
  private monthsCache = new WeakMap<object, readonly string[]>();

  constructor(options: PurchaseSpendingSessionOptions, clock: PurchaseSpendingClock, sessionId: number) {
    this.options = options;
    this.clock = clock;
    this.sessionId = sessionId;
    this.todayMonth = options.today.slice(0, 7);
    this.previousIncomingReport = options.report;
    this.value = this.derive({
      report: options.report,
      isUpdating: false,
      canonical: options.canonical,
      selectedMonth: null,
      selectedDay: null,
      recordFilter: noRecordFilter,
      recordSearchSummary: null,
      busyAction: null,
      actionError: null,
      candidatePageError: "",
      pairingFeedback: "",
      pairingInvoice: null,
      selectedPaymentId: "",
      paymentVisibleCount: initialPairingCandidateCount,
      monthCandidateCount: null,
      candidateItems: [],
      monthCandidateLoading: false,
      recordPage: RECORD_PAGE_IDLE,
      hasMoreRecords: false,
      pairingCandidates: null,
      validatedSelectedCandidate: null,
      pairingCandidateTotal: 0,
      pairingCandidatesLoading: false,
    });
    const stateStore = this.store = writable(this.value);
    this.state = { subscribe: stateStore.subscribe };
    this.reader = createSpendingPageReader(() => this.disposed ? Promise.resolve() : this.options.refreshSummary());
  }

  private publish(patch: Partial<PurchaseSpendingSnapshot>) {
    if (this.disposed) return;
    this.value = this.derive({ ...this.value, ...patch });
    this.store.set(this.value);
  }

  private derive(snapshot: Omit<PurchaseSpendingSnapshot, "activeMonth" | "months">): PurchaseSpendingSnapshot {
    return { ...snapshot, activeMonth: snapshot.selectedMonth ?? this.todayMonth, months: this.monthsFor(snapshot.report) };
  }

  private currentVersion() {
    return (this.pendingReport ?? this.value.report).knowledgeAt;
  }

  start() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.observeLiveVersion();
    this.prewarmPairingCandidates(this.value.report.knowledgeAt);
    this.ensureMonthData();
  }

  receiveLive(report: PurchaseSpendingReport, canonical: SpendingPageDto["canonical"]) {
    if (this.disposed) return;
    if (report === this.previousIncomingReport) {
      if (canonical !== this.value.canonical) this.publish({ canonical });
      return;
    }
    const previousIncoming = this.previousIncomingReport;
    this.previousIncomingReport = report;
    const current = this.value;
    const sameVersionUpdate = Boolean(previousIncoming && current.report.summary && report.summary
      && current.report.knowledgeAt === report.knowledgeAt);
    const selection = preserveSpendingMonthSelection(
      previousIncoming.summary,
      report.summary,
      current.selectedMonth,
      current.selectedDay,
      this.todayMonth,
    );
    let nextReport = current.report;
    let pendingReport = this.pendingReport;
    const patch: MutablePatch<PurchaseSpendingSnapshot> = {
      canonical,
      selectedMonth: selection.selectedMonth,
      selectedDay: selection.selectedDay,
      actionError: null,
    };
    if (sameVersionUpdate) {
      // Compact action results already patched affected rows. A confirming
      // same-version live publication must retain those rows and candidate
      // data while still allowing an explicit summary refresh to retry a page.
      nextReport = Object.freeze({
        ...report,
        records: current.report.records,
        candidates: current.report.candidates,
      });
      if (current.candidatePageError || current.recordPage.status === "failed") this.resetMonthPageState(true);
    } else {
      const retainSnapshot = Boolean(current.report.summary && current.report.records.length > 0 && report.summary);
      pendingReport = retainSnapshot ? report : null;
      if (!retainSnapshot) nextReport = report;
      this.resetMonthPageState(retainSnapshot);
    }
    this.pendingReport = pendingReport;
    patch.report = nextReport;
    patch.isUpdating = pendingReport !== null;
    this.publish(patch);
    this.observeLiveVersion();
    if (this.started) {
      this.prewarmPairingCandidates(this.value.report.knowledgeAt);
      this.syncPairingForCurrentVersion();
      this.ensureMonthData();
    }
  }

  /**
   * The filter a change of month keeps: the search words and their scope. A
   * month search reads them again in the new month, an every-month search
   * lists the same records whatever month shows, and the group resets.
   */
  private filterAcrossMonths(query = this.value.recordFilter.query) {
    return recordFilter({ group: null, query, scope: this.value.recordFilter.scope });
  }

  chooseMonth(month: string, query?: string) {
    if (this.disposed) return;
    this.publish({ selectedMonth: month, selectedDay: null, recordFilter: this.filterAcrossMonths(query) });
    this.ensureMonthData();
  }

  setToday(today: string) {
    const month = today.slice(0, 7);
    if (this.disposed || month === this.todayMonth) return;
    this.todayMonth = month;
    this.monthsCache = new WeakMap();
    if (this.value.selectedMonth !== null) {
      this.publish({});
      return;
    }
    this.publish({ selectedDay: null, recordFilter: this.filterAcrossMonths() });
    this.ensureMonthData();
  }

  chooseDay(day: string | null) {
    if (this.disposed) return;
    const filter = this.value.recordFilter;
    this.publish({ selectedDay: day, ...(day !== null && filter.scope === "all" ? { recordFilter: recordFilter({ ...filter, scope: "month" }) } : {}) });
    this.ensureMonthData();
  }

  setRecordFilter(filter: SpendingRecordFilter) {
    if (this.disposed) return;
    const next = recordFilter(filter);
    const current = this.value.recordFilter;
    if (next.group === current.group && next.query === current.query && next.scope === current.scope) return;
    this.publish({ recordFilter: next, ...(next.scope === "all" ? { selectedDay: null } : {}) });
    this.ensureMonthData();
  }

  /** What the record list shows: the shown month and day, or every month; its key names the page it needs. */
  private recordView(): Readonly<{ month: string | null; day: string | null; key: string }> {
    const filter = this.value.recordFilter;
    const month = filter.scope === "all" ? null : this.value.activeMonth;
    const day = month !== null && this.value.selectedDay?.startsWith(`${month}-`) ? this.value.selectedDay : null;
    return { month, day, key: `${month ?? "all"}:${day ?? ""}:${filter.group ?? ""}\u0000${filter.query}` };
  }

  private recordPageRequest(knowledgeAt: number, month: string | null, day: string | null, cursor: string | null = null) {
    const filter = this.value.recordFilter;
    return {
      knowledgeAt,
      month,
      day: month !== null && day?.startsWith(`${month}-`) ? day : null,
      ...(cursor ? { cursor } : {}),
      limit: 50,
      ...(filter.group === null ? {} : {
        categoryCodes: filter.group === "unclassified"
          ? [SPENDING_UNCLASSIFIED_CATEGORY_SELECTOR]
          : spendingCategoryCodesForGroup(filter.group),
      }),
      ...(filter.query ? { query: filter.query } : {}),
    };
  }

  selectPayment(transactionId: string) {
    this.publish({ selectedPaymentId: transactionId, pairingFeedback: "" });
  }

  private observeLiveVersion() {
    this.reader.observe(this.currentVersion());
  }

  private prewarmPairingCandidates(dataVersion: number) {
    if (dataVersion === this.pairingPrewarmVersion || this.disposed) return;
    this.pairingPrewarmVersion = dataVersion;
    void this.options.transport.prewarmPairingCandidates({ dataVersion }).catch(() => {});
  }

  private candidateRequestId() {
    return `spending-candidates-${this.sessionId}-${this.nextCandidateRequestId++}`;
  }

  private cancelPendingCandidatePage(): Promise<void> {
    if (this.candidatePageTimer !== null) this.clock.clearTimeout(this.candidatePageTimer);
    this.candidatePageTimer = null;
    this.candidatePageRequestToken += 1;
    const requestId = this.candidatePageRequestId;
    this.candidatePageRequestId = null;
    if (!this.disposed) this.publish({ monthCandidateLoading: false });
    if (requestId) {
      return this.options.transport.cancelCandidatePage(requestId).then(() => undefined, () => undefined);
    }
    return Promise.resolve();
  }

  /**
   * Point the month panel's pending pairs at the shown month. An every-month
   * list does not reload when the month changes, so the panel follows here.
   */
  private followCandidateMonth(knowledgeAt: number) {
    const month = this.value.activeMonth;
    const key = `${knowledgeAt}:${month}`;
    if (this.candidatePageMonthKey === key) return;
    void this.cancelPendingCandidatePage();
    this.candidatePageMonthKey = key;
    this.candidatePageItems = [];
    this.candidatePageNextOffset = null;
    this.publish({ monthCandidateCount: null, candidateItems: [] });
    this.publishMonthPageRecords();
    this.scheduleCandidatePageLoad(knowledgeAt, month, key);
  }

  private resetMonthPageState(retainSnapshot = false) {
    this.cancelPendingRecordRefresh();
    this.monthDataRequestToken += 1;
    void this.cancelPendingCandidatePage();
    this.requestedMonthDataKey = "";
    this.loadedMonthDataKey = "";
    this.candidatePageMonthKey = "";
    this.recordPageNextCursor = null;
    this.candidatePageNextOffset = null;
    if (!retainSnapshot) {
      this.recordPageRecords = [];
      this.candidatePageItems = [];
    }
    this.publish({
      recordPage: RECORD_PAGE_IDLE,
      hasMoreRecords: false,
      monthCandidateCount: null,
      ...(retainSnapshot ? {} : { candidateItems: [], recordSearchSummary: null }),
      candidatePageError: "",
    });
  }

  private ensureMonthData() {
    if (!this.started || this.disposed) return;
    const report = this.pendingReport ?? this.value.report;
    if (!report.summary) return;
    const view = this.recordView();
    const key = `${report.knowledgeAt}:${view.key}`;
    if (key !== this.requestedMonthDataKey && key !== this.loadedMonthDataKey)
      void this.loadMonthData(report.knowledgeAt, view.month, key, view.day);
    else if (key === this.loadedMonthDataKey) this.followCandidateMonth(report.knowledgeAt);
  }

  private async loadMonthData(knowledgeAt: number, month: string | null, key: string, day: string | null) {
    if (this.requestedMonthDataKey === key || this.loadedMonthDataKey === key || this.disposed) return;
    this.requestedMonthDataKey = key;
    // The list stops standing for the view it holds: going back to it reads it
    // again, so this read's late page never lands under it.
    this.loadedMonthDataKey = "";
    const requestToken = ++this.monthDataRequestToken;
    const candidateMonth = this.value.activeMonth;
    const candidateKeyForMonth = `${knowledgeAt}:${candidateMonth}`;
    const replaceCandidates = this.candidatePageMonthKey !== candidateKeyForMonth;
    if (replaceCandidates) {
      await this.cancelPendingCandidatePage();
      if (!this.isCurrentMonthRequest(requestToken)) return;
      this.candidatePageMonthKey = candidateKeyForMonth;
      this.candidatePageNextOffset = null;
      this.publish({ monthCandidateCount: null });
    }
    // A summary read for another search must not sit beside this one's manual
    // matches while it loads; a newer read of the same search keeps it.
    const viewKey = this.recordView().key;
    this.publish({ recordPage: recordPageStatus("loading", "page"), candidatePageError: "", ...(viewKey === this.searchSummaryViewKey ? {} : { recordSearchSummary: null }) });
    let settled = RECORD_PAGE_IDLE;
    try {
      const page = await this.reader.read(knowledgeAt, () => this.options.transport.loadRecordPage(this.recordPageRequest(knowledgeAt, month, day)));
      if (!page || !this.isCurrentMonthRequest(requestToken) || this.recordView().month !== month) return;
      let report = this.value.report;
      let pendingReport = this.pendingReport;
      if (pendingReport) {
        report = pendingReport;
        pendingReport = null;
      }
      const promotedPendingReport = report !== this.value.report;
      this.pendingReport = pendingReport;
      if (replaceCandidates) {
        this.candidatePageItems = [];
        this.publish({ candidateItems: [] });
      }
      this.recordPageRecords = page.records;
      this.recordPageNextCursor = page.nextCursor;
      if (promotedPendingReport) this.prewarmPairingCandidates(report.knowledgeAt);
      this.publish({
        report,
        isUpdating: pendingReport !== null,
        hasMoreRecords: page.nextCursor !== null,
        recordSearchSummary: page.summary ?? null,
      });
      this.searchSummaryViewKey = viewKey;
      this.loadedMonthDataKey = key;
      this.publishMonthPageRecords();
      this.scheduleCandidatePageLoad(knowledgeAt, candidateMonth, candidateKeyForMonth);
      this.followCandidateMonth(knowledgeAt);
      this.syncPairingForCurrentVersion();
    } catch (error) {
      if (this.isCurrentMonthRequest(requestToken)) settled = this.failFirstRecordPage(key, error);
    } finally {
      if (this.isCurrentMonthRequest(requestToken)) this.publish({ recordPage: settled });
    }
  }

  /**
   * A failed first page is neither loaded nor on its way, so the next
   * ensureMonthData reads it again. The page shows plain words; the console
   * keeps the cause.
   */
  private failFirstRecordPage(key: string, error: unknown): RecordPageStatus {
    console.error("spending-record-page-read-failed", error);
    if (this.requestedMonthDataKey === key) this.requestedMonthDataKey = "";
    if (this.loadedMonthDataKey === key) this.loadedMonthDataKey = "";
    this.recordPageNextCursor = null;
    this.publish({ hasMoreRecords: false });
    return recordPageStatus("failed", "page");
  }

  retryRecordPage() {
    const page = this.value.recordPage;
    if (this.disposed || page.status !== "failed") return;
    if (page.read === "more") void this.loadMoreRecords();
    else this.ensureMonthData();
  }

  private isCurrentMonthRequest(token: number) {
    return !this.disposed && token === this.monthDataRequestToken;
  }

  private scheduleCandidatePageLoad(knowledgeAt: number, month: string, key: string) {
    if (this.value.pairingInvoice || this.value.monthCandidateCount !== null
      || this.candidatePageTimer !== null || this.candidatePageRequestId !== null || this.disposed) return;
    this.candidatePageTimer = this.clock.setTimeout(() => {
      this.candidatePageTimer = null;
      void this.fetchCandidatePage(knowledgeAt, month, key, 0);
    }, 1_200);
  }

  private async fetchCandidatePage(knowledgeAt: number, month: string, key: string, offset: number) {
    if (this.value.pairingInvoice || this.candidatePageMonthKey !== key
      || this.value.report.knowledgeAt !== knowledgeAt || this.disposed) return;
    const requestToken = ++this.candidatePageRequestToken;
    const requestId = this.candidateRequestId();
    this.candidatePageRequestId = requestId;
    this.publish({ monthCandidateLoading: true });
    try {
      const page = await this.reader.read(knowledgeAt, () => this.options.transport.loadCandidatePage({
        knowledgeAt,
        month,
        offset,
        limit: 50,
      }, requestId));
      if (!page || !this.isCurrentCandidateRequest(requestToken) || this.value.pairingInvoice
        || this.value.report.knowledgeAt !== knowledgeAt || this.value.activeMonth !== month) return;
      const items = offset === 0 ? page.items : Object.freeze([...this.candidatePageItems, ...page.items]);
      this.candidatePageItems = items;
      this.candidatePageNextOffset = page.nextOffset;
      this.publish({
        monthCandidateCount: page.totalCandidateCount,
        candidateItems: items,
      });
      this.publishMonthPageRecords();
    } catch (error) {
      if (this.isCurrentCandidateRequest(requestToken)) this.publish({ candidatePageError: errorMessage(error) });
    } finally {
      if (this.candidatePageRequestId === requestId) this.candidatePageRequestId = null;
      if (this.isCurrentCandidateRequest(requestToken)) this.publish({ monthCandidateLoading: false });
    }
  }

  private isCurrentCandidateRequest(token: number) {
    return !this.disposed && token === this.candidatePageRequestToken;
  }

  private publishMonthPageRecords() {
    const currentReport = this.value.report;
    if (!currentReport.summary) return;
    const byId = new Map<string, PurchaseRecord>(this.recordPageRecords.map((record) => [record.purchaseId, record]));
    // A pending pair's records join an unfiltered month; a filtered list only marks the ones it already shows.
    const filtered = this.value.recordFilter.group !== null || this.value.recordFilter.query !== "";
    for (const record of this.candidatePageItems.flatMap((item) => [item.invoiceRecord, item.paymentRecord].filter((value): value is PurchaseRecord => value !== null))) {
      const prior = byId.get(record.purchaseId);
      if (!prior) {
        if (!filtered) byId.set(record.purchaseId, record);
        continue;
      }
      byId.set(record.purchaseId, Object.freeze({
        ...prior,
        candidateIds: Object.freeze([...new Set([...prior.candidateIds, ...record.candidateIds])]),
        possibleDuplicate: prior.possibleDuplicate || record.possibleDuplicate,
      }));
    }
    const records = [...byId.values()].sort((left, right) =>
      right.occurrence.value.localeCompare(left.occurrence.value) || left.purchaseId.localeCompare(right.purchaseId));
    const candidates = this.candidatePageItems.map((item) => item.candidate);
    const activeMonth = this.value.activeMonth;
    const summary = Object.freeze({
      ...currentReport.summary,
      monthTotals: Object.freeze(currentReport.summary.monthTotals.map((month) => month.month === activeMonth && this.value.monthCandidateCount !== null
        ? Object.freeze({ ...month, pendingCandidateCount: this.value.monthCandidateCount })
        : month)),
    });
    this.publish({
      report: Object.freeze({
        ...currentReport,
        records: Object.freeze(records),
        candidates: Object.freeze(candidates),
        summary,
      }),
    });
  }

  async loadMoreRecords() {
    const cursor = this.recordPageNextCursor;
    const { month, day } = this.recordView();
    if (!cursor || !this.value.report.summary || this.value.recordPage.status === "loading" || this.disposed) return;
    const knowledgeAt = this.value.report.knowledgeAt;
    const requestToken = this.monthDataRequestToken;
    this.publish({ recordPage: recordPageStatus("loading", "more") });
    let settled = RECORD_PAGE_IDLE;
    try {
      const page = await this.reader.read(knowledgeAt, () => this.options.transport.loadRecordPage(this.recordPageRequest(knowledgeAt, month, day, cursor)));
      if (!page || !this.isCurrentMonthRequest(requestToken) || this.value.report.knowledgeAt !== knowledgeAt || this.recordView().month !== month) return;
      this.recordPageRecords = this.recordPageRecords.concat(page.records);
      this.recordPageNextCursor = page.nextCursor;
      this.publish({ hasMoreRecords: page.nextCursor !== null });
      this.publishMonthPageRecords();
    } catch (error) {
      // The loaded records stay; the cursor still names the page that failed.
      if (this.isCurrentMonthRequest(requestToken) && this.value.report.knowledgeAt === knowledgeAt && this.recordView().month === month) {
        console.error("spending-record-page-read-failed", error);
        settled = recordPageStatus("failed", "more");
      }
    } finally {
      if (this.isCurrentMonthRequest(requestToken)) this.publish({ recordPage: settled });
    }
  }

  private async acceptCompactPageAction(result: FinancialPageActionResult) {
    const report = this.value.report;
    const pendingReport = this.pendingReport;
    if ((pendingReport ?? report).knowledgeAt > result.knowledgeAt) return;
    if (!report.summary) {
      if (report.knowledgeAt >= result.knowledgeAt) return;
      throw new Error("Spending changed while applying the action result. Reload the selected month.");
    }
    const reconciliation = reconcileSpendingPageActionSummary(report.summary, report.knowledgeAt, result);
    if (reconciliation.state === "newer-live-version") return;
    const liveAlreadyPublishedAction = reconciliation.state === "already-current";
    const view = this.recordView();
    const { month, day } = view;
    const summary = reconciliation.summary;
    const unfiltered = this.value.recordFilter.group === null && this.value.recordFilter.query === "";
    const matchesView = (record: PurchaseRecord) => unfiltered
      && (month === null || record.occurrence.value.startsWith(`${month}-`))
      && (day === null || record.occurrence.value.startsWith(day));
    const nextRecords = Object.freeze([
      ...this.recordPageRecords.filter((record) => !inFinancialPageActionSubject(result.subject, record)),
      ...result.affectedRecords.filter((record) => matchesView(record as PurchaseRecord)),
    ].sort((left, right) => right.occurrence.value.localeCompare(left.occurrence.value) || left.purchaseId.localeCompare(right.purchaseId)));
    const nextReport = Object.freeze({
      ...report,
      knowledgeAt: result.knowledgeAt,
      totalsByCurrency: summary.totalsByCurrency,
      summary,
      records: nextRecords,
      candidates: Object.freeze([]),
    }) as PurchaseSpendingReport;
    const monthKey = `${result.knowledgeAt}:${view.key}`;
    const currentPageRequestPending = liveAlreadyPublishedAction
      && this.requestedMonthDataKey === monthKey
      && this.loadedMonthDataKey !== monthKey;
    if (!liveAlreadyPublishedAction) this.monthDataRequestToken += 1;
    const requestToken = this.monthDataRequestToken;
    void this.cancelPendingCandidatePage();
    this.candidatePageMonthKey = `${result.knowledgeAt}:${this.value.activeMonth}`;
    this.candidatePageItems = [];
    this.candidatePageNextOffset = null;
    this.recordPageRecords = nextRecords;
    this.recordPageNextCursor = null;
    this.pendingReport = null;
    this.publish({
      monthCandidateCount: null,
      candidateItems: [],
      hasMoreRecords: false,
      ...(liveAlreadyPublishedAction ? {} : { recordPage: recordPageStatus("loading", "page") }),
      candidatePageError: "",
      isUpdating: false,
      report: nextReport,
      canonical: spendingCanonicalAt(this.value.canonical, summary, result.knowledgeAt),
    });
    // Request keys are implementation state, deliberately kept off the public
    // snapshot while compact reports retain their incremental update path.
    if (!liveAlreadyPublishedAction) {
      this.requestedMonthDataKey = monthKey;
      this.loadedMonthDataKey = "";
    }
    this.reader.observe(result.knowledgeAt);
    this.prewarmPairingCandidates(result.knowledgeAt);
    if (liveAlreadyPublishedAction && !currentPageRequestPending) {
      this.publish({ recordPage: recordPageStatus("loading", "page") });
      this.scheduleRecordRefreshAfterAction(result.knowledgeAt, month, day, monthKey, requestToken);
    } else if (!liveAlreadyPublishedAction) {
      this.scheduleRecordRefreshAfterAction(result.knowledgeAt, month, day, monthKey, requestToken);
    }
  }

  private scheduleRecordRefreshAfterAction(
    knowledgeAt: number,
    month: string | null,
    day: string | null,
    key: string,
    requestToken: number,
  ) {
    this.pendingRecordRefresh = { knowledgeAt, month, day, key, requestToken };
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.recordRefreshTimer = this.clock.setTimeout(() => {
      this.recordRefreshTimer = null;
      this.flushRecordRefreshAfterAction();
    }, RECORD_REFRESH_DELAY_MS);
  }

  private cancelPendingRecordRefresh() {
    const hadPending = this.pendingRecordRefresh !== null;
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.recordRefreshTimer = null;
    this.pendingRecordRefresh = null;
    if (hadPending) this.publish({ recordPage: RECORD_PAGE_IDLE });
  }

  /** Stop the record refresh timer while a page action writes; the refresh stays pending. */
  private holdRecordRefresh() {
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.recordRefreshTimer = null;
  }

  /** Restart a held record refresh that the action did not replace, after the same delay. */
  private resumeRecordRefresh() {
    if (this.disposed || !this.pendingRecordRefresh || this.recordRefreshTimer !== null) return;
    this.recordRefreshTimer = this.clock.setTimeout(() => {
      this.recordRefreshTimer = null;
      this.flushRecordRefreshAfterAction();
    }, RECORD_REFRESH_DELAY_MS);
  }

  private flushRecordRefreshAfterAction() {
    if (this.value.pairingInvoice || !this.pendingRecordRefresh || this.disposed) return;
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.recordRefreshTimer = null;
    const request = this.pendingRecordRefresh;
    this.pendingRecordRefresh = null;
    void this.refreshRecordsAfterAction(request.knowledgeAt, request.month, request.day, request.key, request.requestToken);
  }

  private async refreshRecordsAfterAction(knowledgeAt: number, month: string | null, day: string | null, key: string, requestToken: number) {
    let settled = RECORD_PAGE_IDLE;
    try {
      const page = await this.reader.read(knowledgeAt, () => this.options.transport.loadRecordPage(this.recordPageRequest(knowledgeAt, month, day)));
      if (!page || !this.isCurrentMonthRequest(requestToken) || this.value.report.knowledgeAt !== knowledgeAt || this.recordView().month !== month) return;
      this.recordPageRecords = page.records;
      this.recordPageNextCursor = page.nextCursor;
      this.publish({ hasMoreRecords: page.nextCursor !== null, recordSearchSummary: page.summary ?? null });
      this.searchSummaryViewKey = this.recordView().key;
      this.loadedMonthDataKey = key;
      this.publishMonthPageRecords();
      this.scheduleCandidatePageLoad(knowledgeAt, this.value.activeMonth, `${knowledgeAt}:${this.value.activeMonth}`);
      this.syncPairingForCurrentVersion();
    } catch (error) {
      if (this.isCurrentMonthRequest(requestToken) && this.value.report.knowledgeAt === knowledgeAt && this.recordView().month === month)
        settled = this.failFirstRecordPage(key, error);
    } finally {
      if (this.isCurrentMonthRequest(requestToken)) this.publish({ recordPage: settled });
    }
  }

  async applyPageAction(intent: SpendingPageIntent): Promise<SpendingPageActionOutcome> {
    const plan = this.disposed || this.value.busyAction !== null || this.pendingReport !== null ? null : this.pageActionPlan(intent);
    if (!plan) return REFUSED;
    const requestToken = ++this.actionRequestToken;
    // An earlier action's record refresh waits out this write: a refresh
    // during it reads a page the write is about to replace.
    this.holdRecordRefresh();
    this.publish({ busyAction: plan.busyAction, actionError: null });
    let taken = false;
    try {
      const reply = await this.options.transport.applyPageAction(plan.request);
      if (!this.isCurrentAction(requestToken)) return reply;
      if (reply.status !== "committed") {
        // Only a strong batch can conflict; the review store re-offers its set.
        if (plan.errors === "page") this.publish({ actionError: errorFeedback(new Error("Spending action was rejected; reload Spending.")) });
        return reply;
      }
      plan.committed?.();
      // A write that changed nothing has nothing to take. A strong batch
      // accepts pairs shown at an older version, so it may commit on a base
      // the page has not reached; the live view then brings the page forward.
      if (reply.knowledgeAt !== reply.baseKnowledgeAt && this.value.report.knowledgeAt >= reply.baseKnowledgeAt) {
        taken = true;
        this.cancelPendingRecordRefresh();
        await this.acceptCompactPageAction(reply);
      }
      return reply;
    } catch (error) {
      if (plan.errors === "page" && this.isCurrentAction(requestToken)) this.publish({ actionError: errorFeedback(error) });
      return { status: "failed", message: errorMessage(error) };
    } finally {
      if (!taken) this.resumeRecordRefresh();
      if (this.isCurrentAction(requestToken)) this.publish({ busyAction: null });
    }
  }

  /**
   * One intent's request, the busy key the page shows while it runs, where its
   * failure shows, and what a commit does before the page takes it. Null when
   * the intent no longer applies.
   */
  private pageActionPlan(intent: SpendingPageIntent): PageActionPlan | null {
    const dataVersion = this.value.report.knowledgeAt;
    switch (intent.kind) {
      case "decide": {
        const { pair, decision } = intent;
        return {
          busyAction: `${decision === "confirm" ? "confirmCandidate" : "denyCandidate"}:${pair.candidateId}`,
          request: {
            action: decision,
            kind: "candidate",
            candidateId: pair.candidateId,
            invoiceIdentityId: pair.invoiceIdentityId,
            transactionIdentityId: pair.transactionIdentityId,
            dataVersion,
          },
          errors: "page",
        };
      }
      case "direct": {
        const invoiceIdentityId = this.value.pairingInvoice?.invoice?.invoiceId;
        const selectedPaymentId = this.value.selectedPaymentId;
        if (!invoiceIdentityId || !this.selectedPayment() || this.value.pairingCandidatesLoading) return null;
        return {
          busyAction: `direct:${invoiceIdentityId}/${selectedPaymentId}`,
          request: { action: "confirm", kind: "direct", invoiceIdentityId, transactionIdentityId: selectedPaymentId, dataVersion },
          errors: "page",
          committed: () => this.dismissPairing(false),
        };
      }
      case "revoke": {
        const link = intent.record.link;
        if (!link) return null;
        return {
          busyAction: `revokeLink:${link.invoiceId}/${link.transactionId}`,
          request: {
            action: "revoke",
            kind: "revoke",
            invoiceIdentityId: link.invoiceId,
            transactionIdentityId: link.transactionId,
            dataVersion,
          },
          errors: "page",
        };
      }
      case "category":
        return {
          busyAction: `category:${intent.purchaseId}`,
          request: { action: "categorize", kind: "category", purchaseId: intent.purchaseId, categoryCode: intent.categoryCode, dataVersion },
          errors: "caller",
        };
      case "category_many":
        if (intent.purchaseIds.length === 0) return null;
        return {
          busyAction: "category_many",
          request: { action: "categorize", kind: "category_many", purchaseIds: intent.purchaseIds, categoryCode: intent.categoryCode, dataVersion },
          errors: "caller",
        };
      case "strong":
        return {
          busyAction: "strong",
          request: {
            action: "confirm",
            kind: "strong",
            shownKnowledgeAt: intent.shownKnowledgeAt,
            month: intent.month,
            pairs: intent.pairs,
          },
          errors: "caller",
        };
    }
  }

  private isCurrentAction(token: number) { return !this.disposed && token === this.actionRequestToken; }

  openPairing(record: PurchaseRecord) {
    if (this.disposed || this.value.busyAction !== null || this.pendingReport !== null) return;
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.recordRefreshTimer = null;
    this.pairingDataVersion = this.value.report.knowledgeAt;
    this.publish({
      pairingInvoice: record,
      selectedPaymentId: "",
      pairingFeedback: "",
      validatedSelectedCandidate: null,
      paymentVisibleCount: initialPairingCandidateCount,
      pairingCandidates: null,
      pairingCandidateTotal: 0,
      pairingCandidatesLoading: true,
      actionError: null,
    });
    this.pairingNextOffset = null;
    const requestToken = ++this.pairingRequestToken;
    void this.cancelPendingCandidatePage().then(() => {
      if (this.isCurrentPairingRequest(requestToken)
        && this.value.pairingInvoice?.invoice?.invoiceId === record.invoice?.invoiceId)
        void this.loadPairingCandidates(record, requestToken);
    });
  }

  closePairing() {
    this.dismissPairing(true);
  }

  private dismissPairing(reloadMonthCandidates: boolean) {
    if (this.disposed) return;
    this.pairingRequestToken += 1;
    this.pairingDataVersion = null;
    this.publish({
      pairingInvoice: null,
      selectedPaymentId: "",
      pairingFeedback: "",
      validatedSelectedCandidate: null,
      pairingCandidates: null,
      pairingCandidateTotal: 0,
      pairingCandidatesLoading: false,
    });
    this.pairingNextOffset = null;
    if (this.value.busyAction === null) this.flushRecordRefreshAfterAction();
    const month = this.value.activeMonth;
    if (reloadMonthCandidates && this.value.report.summary)
      this.scheduleCandidatePageLoad(this.value.report.knowledgeAt, month, this.candidatePageMonthKey);
  }

  private syncPairingForCurrentVersion() {
    const record = this.value.pairingInvoice;
    if (!record?.invoice) return;
    const latestVersion = this.currentVersion();
    const currentInvoice = this.pendingReport ? record : this.value.report.records.find((candidate) =>
      candidate.basis === "invoice" && candidate.invoice?.invoiceId === record.invoice?.invoiceId);
    if (!currentInvoice) {
      this.closePairing();
      this.publish({ actionError: localizedFeedback("pairingInvoiceUnavailable") });
      return;
    }
    if (currentInvoice !== record) this.publish({ pairingInvoice: currentInvoice });
    if (this.pairingDataVersion !== latestVersion) {
      this.pairingDataVersion = latestVersion;
      this.pairingRequestToken += 1;
      const requestToken = this.pairingRequestToken;
      this.publish({
        pairingCandidates: null,
        validatedSelectedCandidate: null,
        pairingCandidateTotal: 0,
        paymentVisibleCount: initialPairingCandidateCount,
        pairingCandidatesLoading: true,
      });
      this.pairingNextOffset = null;
      void this.loadPairingCandidates(currentInvoice, requestToken);
    }
  }

  private async loadPairingCandidates(record: PurchaseRecord, requestToken: number) {
    const invoiceIdentityId = record.invoice?.invoiceId;
    if (!invoiceIdentityId || this.disposed) return;
    const expectedDataVersion = this.currentVersion();
    const selectedAtRequest = this.value.selectedPaymentId;
    try {
      const result = await this.options.transport.rankPairingCandidates({
        invoiceIdentityId,
        dataVersion: expectedDataVersion,
        selectedTransactionId: selectedAtRequest || undefined,
        limit: initialPairingCandidateCount,
      });
      if (!this.isCurrentPairingRequest(requestToken)
        || this.value.pairingInvoice?.invoice?.invoiceId !== invoiceIdentityId) return;
      if (result.dataVersion !== expectedDataVersion || result.dataVersion !== this.currentVersion()) {
        this.publish({ actionError: localizedFeedback("pairingDataChanged"), pairingCandidates: [] });
        return;
      }
      const patch: MutablePatch<PurchaseSpendingSnapshot> = {
        pairingCandidates: result.candidates,
        pairingCandidateTotal: result.totalCandidateCount,
        validatedSelectedCandidate: result.selectedCandidate ?? null,
      };
      this.pairingNextOffset = result.nextOffset;
      if (selectedAtRequest && selectedAtRequest === this.value.selectedPaymentId && !result.selectedCandidate) {
        patch.selectedPaymentId = "";
        patch.pairingFeedback = "selectionUnavailable";
      }
      this.publish(patch);
    } catch (error) {
      if (!this.isCurrentPairingRequest(requestToken)) return;
      this.publish({ pairingCandidates: [], actionError: errorFeedback(error) });
    } finally {
      if (this.isCurrentPairingRequest(requestToken)) this.publish({ pairingCandidatesLoading: false });
    }
  }

  private isCurrentPairingRequest(token: number) { return !this.disposed && token === this.pairingRequestToken; }

  async showMorePayments() {
    const nextVisibleCount = this.value.paymentVisibleCount + 10;
    const record = this.value.pairingInvoice;
    const offset = this.pairingNextOffset;
    const requestToken = this.pairingRequestToken;
    const invoiceIdentityId = record?.invoice?.invoiceId;
    if (invoiceIdentityId && record?.invoice && offset !== null && nextVisibleCount > (this.value.pairingCandidates?.length ?? 0)) {
      const expectedDataVersion = this.currentVersion();
      this.publish({ pairingCandidatesLoading: true });
      try {
        const result = await this.options.transport.rankPairingCandidates({
          invoiceIdentityId: record.invoice.invoiceId,
          dataVersion: expectedDataVersion,
          offset,
          limit: 50,
        });
        if (!this.isCurrentPairingRequest(requestToken) || this.value.pairingInvoice?.invoice?.invoiceId !== invoiceIdentityId) return;
        if (result.dataVersion !== expectedDataVersion || result.dataVersion !== this.currentVersion()) {
          this.pairingDataVersion = null;
          this.syncPairingForCurrentVersion();
          return;
        }
        this.publish({
          pairingCandidates: Object.freeze([...(this.value.pairingCandidates ?? []), ...result.candidates]),
          pairingCandidateTotal: result.totalCandidateCount,
        });
        this.pairingNextOffset = result.nextOffset;
      } catch (error) {
        if (!this.isCurrentPairingRequest(requestToken) || this.value.pairingInvoice?.invoice?.invoiceId !== invoiceIdentityId) return;
        this.publish({ actionError: errorFeedback(error) });
      } finally {
        if (this.isCurrentPairingRequest(requestToken)) this.publish({ pairingCandidatesLoading: false });
      }
      if (!this.isCurrentPairingRequest(requestToken) || this.value.pairingInvoice?.invoice?.invoiceId !== invoiceIdentityId) return;
    }
    if (!this.disposed) this.publish({ paymentVisibleCount: Math.min(nextVisibleCount, this.value.pairingCandidateTotal) });
  }

  private selectedPayment() {
    const selectedId = this.value.selectedPaymentId;
    return this.value.pairingCandidates?.find((candidate) => candidate.transactionId === selectedId)
      ?? (this.value.validatedSelectedCandidate?.transactionId === selectedId ? this.value.validatedSelectedCandidate : null);
  }

  private monthsFor(report: PurchaseSpendingReport) {
    const cached = this.monthsCache.get(report);
    if (cached) return cached;
    const months = spendingMonths(report.summary?.monthTotals.map((month) => month.month)
      ?? report.records.map((record) => record.occurrence.value.slice(0, 7)), this.todayMonth);
    this.monthsCache.set(report, months);
    return months;
  }

  dispose() {
    if (this.disposed) return;
    if (this.candidatePageTimer !== null) this.clock.clearTimeout(this.candidatePageTimer);
    if (this.recordRefreshTimer !== null) this.clock.clearTimeout(this.recordRefreshTimer);
    this.candidatePageTimer = null;
    this.recordRefreshTimer = null;
    this.pendingRecordRefresh = null;
    this.disposed = true;
    this.started = false;
    this.monthDataRequestToken += 1;
    this.candidatePageRequestToken += 1;
    this.pairingRequestToken += 1;
    this.actionRequestToken += 1;
    const requestId = this.candidatePageRequestId;
    this.candidatePageRequestId = null;
    if (requestId) void this.options.transport.cancelCandidatePage(requestId).catch(() => {});
  }
}

function localizedFeedback(key: Extract<PurchaseSpendingFeedback, { kind: "localized" }>["key"]): PurchaseSpendingFeedback {
  return { kind: "localized", key };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function errorFeedback(error: unknown): PurchaseSpendingFeedback {
  return { kind: "error", message: errorMessage(error) };
}
