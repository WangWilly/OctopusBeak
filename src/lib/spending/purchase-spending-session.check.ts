import assert from "node:assert/strict";
import test from "node:test";
import type { SpendingCandidatePairRef, SpendingPageDto } from "./model.ts";
import {
  createPurchaseSpendingSession,
  type PurchaseSpendingClock,
  type PurchaseSpendingReport,
  type PurchaseSpendingSnapshot,
  type PurchaseSpendingTimer,
  type PurchaseSpendingTransport,
  type SpendingPageIntent,
} from "./purchase-spending-session.ts";

const amount = { currency: "TWD", coefficient: "100", scale: 0 } as const;
const summaryAmount = { ...amount, count: 2 } as const;
const date = "2026-10-01";

function spendingRecord(
  basis: "invoice" | "bank-transaction" | "linked",
  description: string,
  candidateIds: readonly string[] = [],
) {
  const invoice = basis === "invoice" || basis === "linked" ? {
    invoiceId: "invoice-1",
    revision: { seller: { name: description }, occurrence: { value: date }, total: amount, items: [] },
  } : null;
  const transaction = basis === "bank-transaction" || basis === "linked" ? {
    transactionId: "payment-1",
    effectiveOn: date,
    consumeDate: null,
    postingDate: null,
    description,
    amount,
    stream: "checking",
    effectiveDateBasis: null,
  } : null;
  return {
    purchaseId: basis === "invoice" ? "invoice:invoice-1" : basis === "bank-transaction" ? "transaction:payment-1" : "linked:invoice-1/payment-1",
    basis,
    amount,
    occurrence: { value: date, precision: "date", timeZone: "Asia/Taipei", basis: "purchase-date" },
    description,
    invoice,
    transaction,
    items: [],
    possibleDuplicate: false,
    candidateIds,
    link: null,
    difference: null,
    refund: null,
    category: { mode: "absent" },
    itemCategorizations: [],
  } as const;
}

const invoiceRecord = (description = "Invoice", candidateIds: readonly string[] = []) => spendingRecord("invoice", description, candidateIds);
const paymentRecord = (description = "Payment", candidateIds: readonly string[] = []) => spendingRecord("bank-transaction", description, candidateIds);
const linkedRecord = (description = "Paired purchase") => spendingRecord("linked", description);

function candidate(candidateId = "candidate-1", transactionId = "payment-1") {
  return {
    candidateId,
    algorithm: "test",
    algorithmVersion: "1",
    status: "candidate",
    purchaseId: `transaction:${transactionId}`,
    transactionId,
    description: `Payment ${transactionId}`,
    amount,
    occurrence: { value: date, precision: "date", timeZone: "Asia/Taipei", basis: "purchase-date" },
    stream: "checking",
    effectiveDateBasis: null,
  } as const;
}

function compactSummary(recordCount = 2) {
  const total = { currency: "TWD", coefficient: String(recordCount * 100), scale: 0, count: recordCount };
  return {
    recordCount,
    candidateCount: null,
    pendingCandidateCount: null,
    candidateState: "unloaded" as const,
    currencies: ["TWD"],
    totalsByCurrency: recordCount ? [total] : [],
    monthTotals: recordCount ? [{ month: "2026-10", recordCount, activeDayCount: 1, pendingCandidateCount: null, totalsByCurrency: [total] }] : [],
    dayTotals: recordCount ? [{ month: "2026-10", date, recordCount, totalsByCurrency: [total] }] : [],
    categoryTotalsByMonth: [],
  };
}

function report(
  knowledgeAt: number,
  records: readonly ReturnType<typeof spendingRecord>[] = [],
  candidates: readonly ReturnType<typeof candidate>[] = [],
): PurchaseSpendingReport {
  return {
    status: "ok",
    kind: "current",
    knowledgeAt,
    financialAt: null,
    records,
    candidates,
    totalsByCurrency: [summaryAmount],
    totalStatus: "complete",
    summary: compactSummary(Math.max(records.length, 1)),
  } as unknown as PurchaseSpendingReport;
}

function reportWithTwoMonths(records: readonly ReturnType<typeof spendingRecord>[] = []): PurchaseSpendingReport {
  const base = report(1, records);
  const summary = base.summary!;
  const october = summary.monthTotals[0]!;
  const octoberDay = summary.dayTotals[0]!;
  return {
    ...base,
    summary: {
      ...summary,
      monthTotals: [
        { ...october, month: "2026-09" },
        october,
      ],
      dayTotals: [
        { ...octoberDay, month: "2026-09", date: "2026-09-01" },
        octoberDay,
      ],
    },
  } as PurchaseSpendingReport;
}

function reportForMonths(knowledgeAt: number, months: readonly string[]): PurchaseSpendingReport {
  const base = report(knowledgeAt);
  const summary = base.summary!;
  const row = summary.monthTotals[0]!;
  const day = summary.dayTotals[0]!;
  return {
    ...base,
    summary: {
      ...summary,
      recordCount: months.length,
      monthTotals: months.map((month) => ({ ...row, month })),
      dayTotals: months.map((month) => ({ ...day, month, date: `${month}-01` })),
    },
  } as PurchaseSpendingReport;
}

function candidatePageItem(index: number) {
  const candidateId = `candidate-${index}`;
  const baseInvoice = invoiceRecord(`Invoice ${index}`, [candidateId]);
  return {
    candidate: candidate(candidateId, `payment-${index}`),
    invoiceRecord: {
      ...baseInvoice,
      purchaseId: `invoice:invoice-${index}`,
      invoice: { ...baseInvoice.invoice!, invoiceId: `invoice-${index}` },
    },
    paymentRecord: null,
  };
}

function canonical(knowledgePoint = 1): SpendingPageDto["canonical"] {
  return {
    availability: "available",
    knowledgePoint,
    totalsByCurrency: [],
    totalStatus: "complete",
  } as unknown as SpendingPageDto["canonical"];
}

function recordPage(input: { knowledgeAt: number; month?: string | null; day?: string | null }, records: readonly ReturnType<typeof spendingRecord>[]) {
  return {
    schemaVersion: 1,
    knowledgeAt: input.knowledgeAt,
    month: input.month ?? null,
    day: input.day ?? null,
    records,
    nextCursor: null,
  };
}

function actionResult(knowledgeAt = 2, affectedRecords: readonly ReturnType<typeof spendingRecord>[] = []) {
  return {
    status: "committed",
    action: "confirm",
    kind: "direct",
    baseKnowledgeAt: knowledgeAt - 1,
    knowledgeAt,
    subject: { invoiceIds: ["invoice-1"], transactionIds: ["payment-1"] },
    summaryDelta: { before: [], after: [] },
    affectedRecords,
  };
}

const confirmIntent = (pair: SpendingCandidatePairRef): SpendingPageIntent => ({ kind: "decide", pair, decision: "confirm" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function waitFor(predicate: () => boolean) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await settle();
  }
  assert.fail("Expected state was not reached.");
}

class TestClock implements PurchaseSpendingClock {
  private now = 0;
  private nextId = 0;
  private timers = new Map<PurchaseSpendingTimer, { at: number; callback: () => void }>();

  setTimeout(callback: () => void, delayMs: number): PurchaseSpendingTimer {
    const timer = ++this.nextId as unknown as PurchaseSpendingTimer;
    this.timers.set(timer, { at: this.now + delayMs, callback });
    return timer;
  }

  clearTimeout(timer: PurchaseSpendingTimer) { this.timers.delete(timer); }

  async advanceBy(delayMs: number) {
    this.now += delayMs;
    while (true) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= this.now).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      due[1].callback();
      await settle();
    }
  }
}

function makeTransport(overrides: Record<string, (...args: any[]) => unknown> = {}) {
  const calls: { recordPages: unknown[]; candidatePages: { input: any; requestId: string }[]; canceled: string[]; ranks: any[]; actions: unknown[]; prewarms: number[] } = {
    recordPages: [], candidatePages: [], canceled: [], ranks: [], actions: [], prewarms: [],
  };
  const base = {
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, [invoiceRecord(`Page v${input.knowledgeAt}`)]);
    },
    loadCandidatePage: async (input: any, requestId: string) => {
      calls.candidatePages.push({ input, requestId });
      return { schemaVersion: 1, knowledgeAt: input.knowledgeAt, month: input.month, items: [], nextOffset: null, totalCandidateCount: 0 };
    },
    cancelCandidatePage: async (requestId: string) => { calls.canceled.push(requestId); return true; },
    applyPageAction: async (input: unknown) => { calls.actions.push(input); return actionResult(); },
    rankPairingCandidates: async (input: any) => {
      calls.ranks.push(input);
      return { dataVersion: input.dataVersion, candidates: [candidate()], totalCandidateCount: 1, nextOffset: null, selectedCandidate: input.selectedTransactionId ? candidate() : null };
    },
    prewarmPairingCandidates: async (input: any) => {
      calls.prewarms.push(input.dataVersion);
      return { status: "ready", dataVersion: input.dataVersion, reused: false };
    },
    ...overrides,
  };
  return { calls, transport: base as unknown as PurchaseSpendingTransport };
}

function createSession(
  reportValue: PurchaseSpendingReport,
  transport: PurchaseSpendingTransport,
  clock = new TestClock(),
  refreshSummary = async () => {},
  today = "2026-10-05",
) {
  const session = createPurchaseSpendingSession({ report: reportValue, canonical: canonical(reportValue.knowledgeAt), refreshSummary, transport, clock, today });
  let snapshot!: PurchaseSpendingSnapshot;
  session.state.subscribe((next) => { snapshot = next; });
  const current = () => snapshot;
  return { session, clock, current };
}

test("the page opens on today's month when the ledger has no purchases at all", async () => {
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, []);
    },
  });
  const { session, clock, current } = createSession(reportForMonths(1, []), transport, undefined, undefined, "2026-10-05");
  session.start();
  assert.equal(current().selectedMonth, null);
  assert.equal(current().activeMonth, "2026-10");
  assert.deepEqual(current().months, ["2026-10"]);
  await waitFor(() => calls.recordPages.length === 1 && current().recordPage.status === "idle");
  assert.equal((calls.recordPages[0] as any).month, "2026-10");
  await clock.advanceBy(1_200);
  await waitFor(() => current().monthCandidateCount === 0);
  assert.equal(calls.candidatePages[0]?.input.month, "2026-10");
  assert.deepEqual(current().report.records, []);
  assert.equal(current().recordPage.status, "idle");
  session.dispose();
});

test("today's month without purchases is the default and older history stays one step back", async () => {
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, input.month === "2026-09" ? [invoiceRecord("September purchase")] : []);
    },
  });
  const { session, current } = createSession(reportForMonths(1, ["2026-08", "2026-09"]), transport, undefined, undefined, "2026-10-05");
  session.start();
  assert.equal(current().activeMonth, "2026-10");
  assert.deepEqual(current().months, ["2026-08", "2026-09", "2026-10"], "today's month joins the data months and no later month is added");
  await waitFor(() => calls.recordPages.length === 1 && current().recordPage.status === "idle");
  assert.equal((calls.recordPages[0] as any).month, "2026-10");
  assert.deepEqual(current().report.records, []);
  assert.equal(current().recordPage.status, "idle");

  session.chooseMonth("2026-09");
  await waitFor(() => current().report.records.some((record) => record.description === "September purchase"));
  assert.equal(current().activeMonth, "2026-09");
  assert.equal((calls.recordPages.at(-1) as any).month, "2026-09");
  session.dispose();
});

test("an explicit month choice wins over today's month across a newer summary", async () => {
  const { calls, transport } = makeTransport();
  const { session, current } = createSession(reportForMonths(1, ["2026-09"]), transport, undefined, undefined, "2026-10-05");
  session.start();
  session.chooseMonth("2026-09");
  await waitFor(() => calls.recordPages.some((input: any) => input.month === "2026-09"));
  session.receiveLive(reportForMonths(2, ["2026-09", "2026-10"]), canonical(2));
  await waitFor(() => current().report.knowledgeAt === 2);
  assert.equal(current().selectedMonth, "2026-09");
  assert.equal(current().activeMonth, "2026-09");
  assert.equal((calls.recordPages.at(-1) as any).month, "2026-09");
  session.dispose();
});

test("crossing into a new month moves the default month and loads it, but keeps an explicit choice", async () => {
  const { calls, transport } = makeTransport();
  const following = createSession(reportForMonths(1, ["2026-10"]), transport, undefined, undefined, "2026-10-31");
  following.session.start();
  await waitFor(() => calls.recordPages.length === 1 && following.current().recordPage.status === "idle");
  following.session.setToday("2026-10-31");
  assert.equal(calls.recordPages.length, 1, "a date inside the same month reads nothing");
  following.session.setToday("2026-11-01");
  assert.equal(following.current().activeMonth, "2026-11");
  assert.deepEqual(following.current().months, ["2026-10", "2026-11"]);
  await waitFor(() => calls.recordPages.some((input: any) => input.month === "2026-11"));
  following.session.dispose();

  const chosen = createSession(reportForMonths(1, ["2026-09", "2026-10"]), makeTransport().transport, undefined, undefined, "2026-10-31");
  chosen.session.start();
  chosen.session.chooseMonth("2026-09");
  chosen.session.setToday("2026-11-01");
  assert.equal(chosen.current().activeMonth, "2026-09", "an explicit month stays chosen");
  assert.deepEqual(chosen.current().months, ["2026-09", "2026-10", "2026-11"], "the new month joins the month list");
  chosen.session.dispose();
});

test("a pairing action on today's month leaves the page following today", async () => {
  const invoice = invoiceRecord("Invoice", ["candidate-1"]);
  const payment = paymentRecord("Payment", ["candidate-1"]);
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: unknown) => { calls.actions.push(input); return actionResult(2, [linkedRecord()]); },
  });
  const { session, current } = createSession(report(1, [invoice, payment], [candidate("candidate-1")]), transport);
  session.start();
  await session.applyPageAction(confirmIntent({ candidateId: "candidate-1", invoiceIdentityId: "invoice-1", transactionIdentityId: "payment-1" }));
  assert.equal(calls.actions.length, 1);
  assert.equal(current().actionError, null);
  assert.equal(current().report.knowledgeAt, 2, "the action result was accepted");
  assert.equal(current().selectedMonth, null, "the action does not turn today's month into an explicit choice");
  session.setToday("2026-11-01");
  assert.equal(current().activeMonth, "2026-11");
  session.dispose();
});

test("a category change runs as a page action at the shown version and takes its result", async () => {
  const invoice = invoiceRecord("Invoice");
  const recategorized = invoiceRecord("Invoice, recategorized");
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: unknown) => {
      calls.actions.push(input);
      return { ...actionResult(2, [recategorized]), action: "categorize", kind: "category", subject: { invoiceIds: ["invoice-1"], transactionIds: [] } };
    },
  });
  let refreshes = 0;
  const { session, current } = createSession(report(1, [invoice]), transport, undefined, async () => { refreshes += 1; });
  session.start();
  assert.equal((await session.applyPageAction({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" })).status, "committed");
  assert.deepEqual(calls.actions, [{ action: "categorize", kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining", dataVersion: 1 }]);
  assert.equal(current().report.knowledgeAt, 2, "the action result was accepted");
  assert.equal(current().busyAction, null);
  assert.equal(refreshes, 0, "the page is not read again");
  session.dispose();
});

test("a category change on many purchases sends one action at the shown version, and none for an empty set", async () => {
  const invoice = invoiceRecord("Invoice");
  const recategorized = invoiceRecord("Invoice, recategorized");
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: unknown) => {
      calls.actions.push(input);
      return { ...actionResult(2, [recategorized]), action: "categorize", kind: "category_many", subject: { invoiceIds: ["invoice-1"], transactionIds: [] } };
    },
  });
  const { session, current } = createSession(report(1, [invoice]), transport);
  session.start();
  assert.deepEqual(await session.applyPageAction({ kind: "category_many", purchaseIds: [], categoryCode: "dining" }), { status: "refused" });
  assert.equal((await session.applyPageAction({ kind: "category_many", purchaseIds: ["invoice:invoice-1", "bank:payment-2"], categoryCode: "dining" })).status, "committed");
  assert.deepEqual(calls.actions, [{ action: "categorize", kind: "category_many", purchaseIds: ["invoice:invoice-1", "bank:payment-2"], categoryCode: "dining", dataVersion: 1 }]);
  assert.equal(current().report.knowledgeAt, 2, "the action result was accepted");
  session.dispose();
});

test("a category change that changed nothing leaves the page as shown", async () => {
  const invoice = invoiceRecord("Invoice");
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: unknown) => {
      calls.actions.push(input);
      return { ...actionResult(1), baseKnowledgeAt: 1, action: "categorize", kind: "category", subject: { invoiceIds: ["invoice-1"], transactionIds: [] } };
    },
  });
  const { session, current } = createSession(report(1, [invoice]), transport);
  session.start();
  await waitFor(() => current().report.records.some((record) => record.description === "Page v1"));
  await settle();
  const shown = current().report;
  const recordReads = calls.recordPages.length;
  assert.equal((await session.applyPageAction({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" })).status, "committed");
  assert.equal(current().report, shown, "a no-op result replaces no rows");
  assert.equal(calls.recordPages.length, recordReads, "and schedules no month reread");
  session.dispose();
});

test("a strong batch runs as one page action and takes its result, and a conflict leaves the page as shown", async () => {
  let conflict = true;
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: any) => {
      calls.actions.push(input);
      if (conflict) return { status: "conflict", action: "confirm", kind: "strong", knowledgeAt: 1, conflicts: [], strongPairs: [] };
      return { ...actionResult(2, [linkedRecord()]), kind: "strong" };
    },
  });
  let refreshes = 0;
  const { session, current } = createSession(report(1, [invoiceRecord("Invoice", ["candidate-1"]), paymentRecord("Payment", ["candidate-1"])], [candidate("candidate-1")]), transport, undefined, async () => { refreshes += 1; });
  session.start();
  const pairs = [{ candidateId: "candidate-1", invoiceIdentityId: "invoice-1", transactionIdentityId: "payment-1" }];
  const shown = current().report;
  assert.equal((await session.applyPageAction({ kind: "strong",  shownKnowledgeAt: 1, month: "2026-10", pairs })).status, "conflict");
  assert.equal(current().report, shown, "a conflict wrote nothing for the page to take");
  conflict = false;
  assert.equal((await session.applyPageAction({ kind: "strong",  shownKnowledgeAt: 1, month: "2026-10", pairs })).status, "committed");
  assert.deepEqual(calls.actions[1], { action: "confirm", kind: "strong", shownKnowledgeAt: 1, month: "2026-10", pairs });
  assert.equal(current().report.knowledgeAt, 2, "the batch result was accepted");
  assert.equal(current().busyAction, null);
  assert.equal(refreshes, 0, "the page is not read again");
  session.dispose();
});

test("a strong batch committed on a base the page has not reached waits for the live page", async () => {
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: any) => {
      calls.actions.push(input);
      return { ...actionResult(3, [linkedRecord()]), baseKnowledgeAt: 2, kind: "strong" };
    },
  });
  const { session, current } = createSession(report(1, [invoiceRecord("Invoice", ["candidate-1"]), paymentRecord("Payment", ["candidate-1"])], [candidate("candidate-1")]), transport);
  session.start();
  const shown = current().report;
  const pairs = [{ candidateId: "candidate-1", invoiceIdentityId: "invoice-1", transactionIdentityId: "payment-1" }];
  assert.equal((await session.applyPageAction({ kind: "strong",  shownKnowledgeAt: 1, month: "2026-10", pairs })).status, "committed", "the merge that succeeded is not an error");
  assert.equal(current().report, shown, "the page waits for the live publication");
  session.dispose();
});

// Every page action runs one protocol (ADR 0111): refused while another runs,
// an earlier action's record refresh held through the write and kept when
// this one takes nothing, and a failure shown where its kind shows it.
const pair = { candidateId: "candidate-1", invoiceIdentityId: "invoice-1", transactionIdentityId: "payment-1" };
const elsewhere = { candidateId: "candidate-9", invoiceIdentityId: "invoice-9", transactionIdentityId: "payment-9" };
const pageIntents: readonly Readonly<{
  kind: SpendingPageIntent["kind"];
  errors: "page" | "caller";
  prepare: (session: ReturnType<typeof createSession>["session"], current: () => PurchaseSpendingSnapshot) => Promise<SpendingPageIntent>;
}>[] = [
  { kind: "decide", errors: "page", prepare: async () => ({ kind: "decide", pair, decision: "deny" }) },
  {
    kind: "direct",
    errors: "page",
    prepare: async (session, current) => {
      session.openPairing(invoiceRecord() as never);
      await waitFor(() => current().pairingCandidates !== null && !current().pairingCandidatesLoading);
      session.selectPayment("payment-1");
      await waitFor(() => !current().pairingCandidatesLoading);
      return { kind: "direct" };
    },
  },
  {
    kind: "revoke",
    errors: "page",
    prepare: async () => ({ kind: "revoke", record: { ...linkedRecord(), link: { invoiceId: "invoice-1", transactionId: "payment-1" } } as never }),
  },
  { kind: "category", errors: "caller", prepare: async () => ({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" }) },
  { kind: "category_many", errors: "caller", prepare: async () => ({ kind: "category_many", purchaseIds: ["invoice:invoice-1"], categoryCode: "dining" }) },
  { kind: "strong", errors: "caller", prepare: async () => ({ kind: "strong", shownKnowledgeAt: 2, month: "2026-10", pairs: [pair] }) },
];

/** A committed pairing elsewhere, which the page takes and follows with a month record refresh. */
const earlierAction = () => ({ ...actionResult(2), subject: { invoiceIds: ["invoice-9"], transactionIds: ["payment-9"] } });
const pageWithCandidates = () =>
  report(1, [invoiceRecord("Invoice", ["candidate-1"]), paymentRecord("Payment", ["candidate-1"])], [candidate("candidate-1")]);

for (const intent of pageIntents) {
  test(`a ${intent.kind} page action is refused while another runs`, async () => {
    const running = deferred<any>();
    const { calls, transport } = makeTransport({
      applyPageAction: async (input: unknown) => { calls.actions.push(input); return calls.actions.length === 1 ? running.promise : actionResult(2); },
    });
    const { session, current } = createSession(pageWithCandidates(), transport);
    session.start();
    const prepared = await intent.prepare(session, current);
    const first = session.applyPageAction(confirmIntent(elsewhere));
    assert.deepEqual(await session.applyPageAction(prepared), { status: "refused" });
    assert.equal(calls.actions.length, 1, "only the running action reached the worker");
    running.resolve(earlierAction());
    await first;
    session.dispose();
  });

  for (const answer of ["fails", "takes nothing"] as const) {
    test(`a ${intent.kind} page action that ${answer} keeps an earlier action's record refresh`, async () => {
      const { calls, transport } = makeTransport({
        applyPageAction: async (input: any) => {
          calls.actions.push(input);
          if (calls.actions.length === 1) return earlierAction();
          if (answer === "fails") throw new Error("Synthetic action failure");
          return input.kind === "strong"
            ? { status: "conflict", action: "confirm", kind: "strong", knowledgeAt: 2, conflicts: [], strongPairs: [] }
            : { ...actionResult(2), baseKnowledgeAt: 2, action: input.action, kind: input.kind };
        },
      });
      const { session, clock, current } = createSession(pageWithCandidates(), transport);
      session.start();
      await session.applyPageAction(confirmIntent(elsewhere));
      assert.equal(current().report.knowledgeAt, 2, "the earlier action was taken");
      const reads = calls.recordPages.length;
      const outcome = await session.applyPageAction(await intent.prepare(session, current));
      assert.equal(calls.actions.length, 2);
      if (answer === "fails") {
        assert.deepEqual(outcome, { status: "failed", message: "Synthetic action failure" });
        assert.deepEqual(
          current().actionError,
          intent.errors === "page" ? { kind: "error", message: "Synthetic action failure" } : null,
          "a failure shows where its kind shows it",
        );
      } else {
        assert.notEqual(outcome.status, "failed");
      }
      assert.equal(current().report.knowledgeAt, 2, "nothing was taken");
      assert.equal(current().busyAction, null);
      // The pairing dialog holds the refresh until it closes; every other kind leaves it to its timer.
      if (intent.kind === "direct") session.closePairing();
      await clock.advanceBy(1_200);
      assert.ok(calls.recordPages.slice(reads).some((input: any) => input.knowledgeAt === 2), "the earlier month refresh still runs");
      session.dispose();
    });
  }
}

test("an earlier action's record refresh waits out a page action's write", async () => {
  const writing = deferred<any>();
  const { calls, transport } = makeTransport({
    applyPageAction: async (input: unknown) => { calls.actions.push(input); return calls.actions.length === 1 ? earlierAction() : writing.promise; },
  });
  const { session, clock, current } = createSession(pageWithCandidates(), transport);
  session.start();
  await session.applyPageAction(confirmIntent(elsewhere));
  const reads = calls.recordPages.length;
  const changing = session.applyPageAction({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" });
  await clock.advanceBy(1_200);
  assert.equal(calls.recordPages.length, reads, "no month read runs while the write is in flight");
  writing.reject(new Error("Synthetic action failure"));
  assert.equal((await changing).status, "failed");
  await clock.advanceBy(1_200);
  assert.ok(calls.recordPages.slice(reads).some((input: any) => input.knowledgeAt === 2), "the held refresh runs after the write");
  assert.equal(current().report.knowledgeAt, 2);
  session.dispose();
});

test("a pairing action the worker rejects says so on the page", async () => {
  const { transport } = makeTransport({
    applyPageAction: async () => ({ status: "conflict", action: "confirm", kind: "strong", knowledgeAt: 1, conflicts: [], strongPairs: [] }),
  });
  const { session, current } = createSession(pageWithCandidates(), transport);
  session.start();
  assert.equal((await session.applyPageAction(confirmIntent(pair))).status, "conflict");
  assert.deepEqual(current().actionError, { kind: "error", message: "Spending action was rejected; reload Spending." });
  assert.equal(current().report.knowledgeAt, 1);
  session.dispose();
});

test("month and day changes ignore late reads from earlier selections", async () => {
  const pending: ReturnType<typeof deferred<any>>[] = [];
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      const request = deferred<any>();
      pending.push(request);
      return request.promise;
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  await waitFor(() => pending.length === 1);
  session.chooseMonth("2026-09");
  await waitFor(() => pending.length === 2);
  session.chooseDay("2026-09-07");
  await waitFor(() => pending.length === 3);

  pending[2].resolve(recordPage(calls.recordPages[2] as any, [invoiceRecord("latest day")]));
  await waitFor(() => current().report.records.some((record) => record.description === "latest day"));
  pending[1].resolve(recordPage(calls.recordPages[1] as any, [invoiceRecord("old month")]));
  pending[0].resolve(recordPage(calls.recordPages[0] as any, [invoiceRecord("initial month")]));
  await settle();

  assert.equal(current().selectedMonth, "2026-09");
  assert.equal(current().selectedDay, "2026-09-07");
  assert.deepEqual(current().report.records.map((record) => record.description), ["latest day"]);
  session.dispose();
});

test("concurrent stale page results share one version recovery", async () => {
  const pending: ReturnType<typeof deferred<any>>[] = [];
  const recovery = deferred<void>();
  let refreshCalls = 0;
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      const request = deferred<any>();
      pending.push(request);
      return request.promise;
    },
  });
  const { session } = createSession(report(1), transport, new TestClock(), () => { refreshCalls += 1; return recovery.promise; });
  session.start();
  await waitFor(() => pending.length === 1);
  session.chooseDay(date);
  await waitFor(() => pending.length === 2);
  pending[0].resolve({ stale: true, knowledgeAt: 2 });
  pending[1].resolve({ stale: true, knowledgeAt: 2 });
  await waitFor(() => refreshCalls === 1);
  assert.equal(refreshCalls, 1);
  session.receiveLive(report(2), canonical(2));
  recovery.resolve();
  await waitFor(() => calls.recordPages.some((input: any) => input.knowledgeAt === 2));
  session.dispose();
});

test("a newer summary retains the complete snapshot until its page arrives", async () => {
  const pendingByVersion = new Map<number, ReturnType<typeof deferred<any>>>();
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      const request = deferred<any>();
      pendingByVersion.set(input.knowledgeAt, request);
      return request.promise;
    },
  });
  const { session, current } = createSession(report(1, [invoiceRecord("snapshot v1")]), transport);
  session.start();
  await waitFor(() => pendingByVersion.has(1));
  pendingByVersion.get(1)!.resolve(recordPage({ knowledgeAt: 1, month: "2026-10" }, [invoiceRecord("snapshot v1")]));
  await waitFor(() => current().report.records[0]?.description === "snapshot v1");

  session.receiveLive(report(2), canonical(2));
  await waitFor(() => pendingByVersion.has(2));
  assert.deepEqual(calls.prewarms, [1], "pending summaries do not prewarm before their page is promoted");
  assert.equal(current().isUpdating, true);
  assert.equal(current().report.knowledgeAt, 1);
  assert.equal(current().report.records[0]?.description, "snapshot v1");
  pendingByVersion.get(2)!.resolve(recordPage({ knowledgeAt: 2, month: "2026-10" }, [invoiceRecord("snapshot v2")]));
  await waitFor(() => current().report.knowledgeAt === 2);
  assert.deepEqual(calls.prewarms, [1, 2], "the promoted report version is prewarmed before pairing work resumes");
  assert.equal(current().isUpdating, false);
  assert.equal(current().report.records[0]?.description, "snapshot v2");
  session.dispose();
});

test("pairing refresh follows live eligibility and clears a selection that disappeared", async () => {
  const ranks = new Map<number, ReturnType<typeof deferred<any>>>();
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, [invoiceRecord(`Invoice v${input.knowledgeAt}`)]);
    },
    rankPairingCandidates: async (input: any) => {
      calls.ranks.push(input);
      const request = deferred<any>();
      ranks.set(input.dataVersion, request);
      return request.promise;
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  await waitFor(() => current().report.records.length === 1);
  session.openPairing(current().report.records[0] as any);
  await waitFor(() => ranks.has(1));
  ranks.get(1)!.resolve({ dataVersion: 1, candidates: [candidate()], totalCandidateCount: 1, nextOffset: null });
  await waitFor(() => current().pairingCandidates?.length === 1);
  session.selectPayment("payment-1");

  session.receiveLive(report(2), canonical(2));
  await waitFor(() => ranks.has(2));
  ranks.get(2)!.resolve({ dataVersion: 2, candidates: [], totalCandidateCount: 0, nextOffset: null, selectedCandidate: null });
  await waitFor(() => current().pairingFeedback === "selectionUnavailable");
  assert.equal(current().selectedPaymentId, "");
  assert.equal(calls.ranks.at(-1)?.dataVersion, 2);
  session.dispose();
});

test("pairing pagination loads full pages while keeping the visible count local", async () => {
  const paymentCandidates = Array.from({ length: 70 }, (_, index) => candidate(`candidate-${index}`, `payment-${index}`));
  const ranks: any[] = [];
  const { transport } = makeTransport({
    loadRecordPage: async (input: any) => recordPage(input, [invoiceRecord("Invoice")]),
    rankPairingCandidates: async (input: any) => {
      ranks.push(input);
      const page = input.offset === 50 ? paymentCandidates.slice(50) : paymentCandidates.slice(0, 50);
      return { dataVersion: input.dataVersion, candidates: page, totalCandidateCount: 70, nextOffset: input.offset === 50 ? null : 50 };
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  await waitFor(() => current().report.records.length === 1);
  session.openPairing(current().report.records[0] as any);
  await waitFor(() => current().pairingCandidates?.length === 50);
  await session.showMorePayments();
  assert.equal(ranks.at(-1).offset, 50);
  assert.equal(current().pairingCandidates?.length, 70);
  assert.equal(current().paymentVisibleCount, 60);
  session.dispose();
});

test("a rejected payment page from a closed pairing cannot mutate the next dialog", async () => {
  const oldPage = deferred<any>();
  const invoiceA = { ...invoiceRecord("Invoice A"), purchaseId: "invoice:invoice-a", invoice: { ...invoiceRecord("Invoice A").invoice!, invoiceId: "invoice-a" } };
  const invoiceB = { ...invoiceRecord("Invoice B"), purchaseId: "invoice:invoice-b", invoice: { ...invoiceRecord("Invoice B").invoice!, invoiceId: "invoice-b" } };
  const paymentPage = (prefix: string) => Array.from({ length: 50 }, (_, index) => candidate(`${prefix}-${index}`, `${prefix}-payment-${index}`));
  const { calls, transport } = makeTransport({
    rankPairingCandidates: async (input: any) => {
      calls.ranks.push(input);
      if (input.invoiceIdentityId === "invoice-a" && input.offset === 50) return oldPage.promise;
      return {
        dataVersion: input.dataVersion,
        candidates: paymentPage(input.invoiceIdentityId),
        totalCandidateCount: 80,
        nextOffset: 50,
        selectedCandidate: null,
      };
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.openPairing(invoiceA as any);
  await waitFor(() => current().pairingCandidates?.length === 50);
  const stalePagination = session.showMorePayments();
  await waitFor(() => calls.ranks.length === 2);

  session.closePairing();
  session.openPairing(invoiceB as any);
  await waitFor(() => current().pairingInvoice?.invoice?.invoiceId === "invoice-b"
    && current().pairingCandidates?.length === 50 && !current().pairingCandidatesLoading);
  oldPage.reject(new Error("old dialog page failed"));
  await stalePagination;

  assert.equal(current().pairingInvoice?.invoice?.invoiceId, "invoice-b");
  assert.equal(current().paymentVisibleCount, 50);
  assert.equal(current().actionError, null);
  assert.equal(current().pairingCandidates?.[0]?.transactionId, "invoice-b-payment-0");
  session.dispose();
});

test("the record filter reaches every record page read, and a month switch keeps its words and drops its group", async () => {
  const items = [candidatePageItem(1), candidatePageItem(2)];
  const { calls, transport } = makeTransport({
    loadCandidatePage: async (input: any, requestId: string) => {
      calls.candidatePages.push({ input, requestId });
      return { schemaVersion: 1, knowledgeAt: input.knowledgeAt, month: input.month, items, nextOffset: null, totalCandidateCount: 2, strongCandidateCount: 1 };
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(reportWithTwoMonths(), transport, clock);
  session.start();
  await waitFor(() => calls.recordPages.length === 1);
  await clock.advanceBy(1_200);
  await waitFor(() => current().candidateItems.length === 2);
  assert.equal(current().monthCandidateCount, 2);

  session.setRecordFilter({ group: "dining", query: "  1,444 ", scope: "month" });
  await waitFor(() => calls.recordPages.length === 2);
  const filtered = calls.recordPages[1] as any;
  assert.deepEqual([...filtered.categoryCodes].sort(), ["alcohol_and_tobacco", "dining"]);
  assert.equal(filtered.query, "1,444");
  assert.equal(filtered.month, "2026-10");
  session.setRecordFilter({ group: "dining", query: "1,444", scope: "month" });
  await settle();
  assert.equal(calls.recordPages.length, 2, "an unchanged filter does not reload");

  session.setRecordFilter({ group: "unclassified", query: "", scope: "month" });
  await waitFor(() => calls.recordPages.length === 3);
  assert.deepEqual((calls.recordPages[2] as any).categoryCodes, ["unclassified"]);
  assert.equal("query" in (calls.recordPages[2] as any), false);

  session.setRecordFilter({ group: "unclassified", query: "拿鐵", scope: "month" });
  await waitFor(() => calls.recordPages.length === 4);
  session.chooseMonth("2026-09");
  await waitFor(() => calls.recordPages.length === 5);
  assert.deepEqual(current().recordFilter, { group: null, query: "拿鐵", scope: "month" });
  assert.deepEqual([(calls.recordPages[4] as any).month, (calls.recordPages[4] as any).query], ["2026-09", "拿鐵"], "the words run again in the new month");
  assert.equal("categoryCodes" in (calls.recordPages[4] as any), false);
  assert.deepEqual(current().candidateItems, [], "the previous month's pairs never show under the next month");

  session.chooseMonth("2026-10", "  美式 ");
  await waitFor(() => calls.recordPages.length === 6);
  await settle();
  assert.equal(calls.recordPages.length, 6, "words the page held back reach the new month in its one read");
  assert.deepEqual([(calls.recordPages[5] as any).month, (calls.recordPages[5] as any).query], ["2026-10", "美式"]);
  session.chooseDay(date);
  await waitFor(() => calls.recordPages.length === 7);
  session.chooseMonth("2026-09", "");
  await waitFor(() => calls.recordPages.length === 8);
  assert.deepEqual([current().recordFilter, current().selectedDay], [{ group: null, query: "", scope: "month" }, null], "words cleared before the change leave no search, and the day resets");
  assert.equal("query" in (calls.recordPages[7] as any), false);
  session.dispose();
});

test("a failed first page waits for a retry, which reads the same view again", async () => {
  let fail = true;
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      if (fail) throw new Error("Synthetic read failure");
      return { ...recordPage(input, [invoiceRecord("Found")]), nextCursor: "cursor-1" };
    },
  });
  const { session, current } = createSession(report(1, [invoiceRecord("Earlier view")]), transport);
  session.start();
  session.setRecordFilter({ group: null, query: "拿鐵", scope: "month" });
  await waitFor(() => current().recordPage.status === "failed");
  assert.deepEqual(current().recordPage, { status: "failed", read: "page" });
  assert.equal(current().hasMoreRecords, false, "no next page of an earlier view is offered");
  assert.equal(current().candidatePageError, "", "a record read's failure is no pending-pair failure");
  await settle();
  const failedReads = calls.recordPages.length;

  fail = false;
  session.retryRecordPage();
  await waitFor(() => current().recordPage.status === "idle");
  assert.equal(calls.recordPages.length, failedReads + 1, "one read per retry");
  assert.deepEqual(calls.recordPages.at(-1), calls.recordPages.at(-2), "the retry reads the view that failed");
  assert.deepEqual(current().report.records.map((record) => record.description), ["Found"]);
  assert.equal(current().hasMoreRecords, true);
  session.retryRecordPage();
  await settle();
  assert.equal(calls.recordPages.length, failedReads + 1, "nothing failed, so nothing reads again");
  session.dispose();
});

test("a failed next page keeps the loaded records, and a retry reads that page again", async () => {
  let failMore = true;
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      if (input.cursor && failMore) throw new Error("Synthetic read failure");
      const record = (input.cursor ? { ...invoiceRecord("Second"), purchaseId: "invoice:second" } : invoiceRecord("First")) as ReturnType<typeof invoiceRecord>;
      return { ...recordPage(input, [record]), nextCursor: input.cursor ? null : "cursor-1" };
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  await waitFor(() => current().hasMoreRecords && current().recordPage.status === "idle");
  await session.loadMoreRecords();
  assert.deepEqual(current().recordPage, { status: "failed", read: "more" });
  assert.deepEqual(current().report.records.map((record) => record.description), ["First"]);
  assert.equal(current().hasMoreRecords, true);

  failMore = false;
  session.retryRecordPage();
  await waitFor(() => current().recordPage.status === "idle");
  assert.equal((calls.recordPages.at(-1) as any).cursor, "cursor-1");
  assert.deepEqual(current().report.records.map((record) => record.description).sort(), ["First", "Second"]);
  assert.equal(current().hasMoreRecords, false);
  session.dispose();
});

test("a failed record refresh after a page action reads again on retry", async () => {
  let failVersion2 = true;
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      if (input.knowledgeAt === 2 && failVersion2) throw new Error("Synthetic read failure");
      return recordPage(input, [invoiceRecord(`Page v${input.knowledgeAt}`)]);
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(report(1, [invoiceRecord("Invoice")]), transport, clock);
  session.start();
  await waitFor(() => calls.recordPages.length === 1 && current().recordPage.status === "idle");
  assert.equal((await session.applyPageAction({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" })).status, "committed");
  await clock.advanceBy(1_200);
  await waitFor(() => current().recordPage.status === "failed");

  failVersion2 = false;
  session.retryRecordPage();
  await waitFor(() => current().report.records.some((record) => record.description === "Page v2"));
  assert.equal(current().recordPage.status, "idle");
  assert.equal((calls.recordPages.at(-1) as any).knowledgeAt, 2);
  session.dispose();
});

test("going back to the shown view while another view's read runs reads it again", async () => {
  const pending: ReturnType<typeof deferred<any>>[] = [];
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      if (calls.recordPages.length === 1) return recordPage(input, [invoiceRecord("Whole month")]);
      const request = deferred<any>();
      pending.push(request);
      return request.promise;
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  await waitFor(() => current().report.records.some((record) => record.description === "Whole month"));
  session.chooseDay(date);
  await waitFor(() => pending.length === 1);
  session.chooseDay(null);
  await waitFor(() => pending.length === 2);
  assert.equal((calls.recordPages[2] as any).day, null);
  pending[0]!.resolve(recordPage(calls.recordPages[1] as any, [invoiceRecord("One day")]));
  pending[1]!.resolve(recordPage(calls.recordPages[2] as any, [invoiceRecord("Whole month again")]));
  await waitFor(() => current().report.records.some((record) => record.description === "Whole month again"));
  assert.deepEqual(current().report.records.map((record) => record.description), ["Whole month again"], "the day's late page never lands under the whole month");
  session.dispose();
});

function searchSummary(count: number) {
  return { count, counted: [{ currency: "TWD", coefficient: String(count * 100), scale: 0, count }], possibleDuplicate: false, items: null };
}

test("a search widens to every month and back: the scope drops the month, day, and group, and clearing the words returns to the shown month", async () => {
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return { ...recordPage(input, [invoiceRecord(`Page ${calls.recordPages.length}`)]), summary: input.query && !input.cursor ? searchSummary(1) : null };
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(reportWithTwoMonths(), transport, clock);
  const lastPage = () => calls.recordPages.at(-1) as any;
  session.start();
  await waitFor(() => calls.recordPages.length === 1);
  session.chooseDay("2026-10-01");
  session.setRecordFilter({ group: "dining", query: "拿鐵", scope: "month" });
  await waitFor(() => lastPage().query === "拿鐵");
  assert.deepEqual([lastPage().month, lastPage().day, lastPage().categoryCodes?.length > 0], ["2026-10", "2026-10-01", true]);

  session.setRecordFilter({ ...current().recordFilter, scope: "all" });
  await waitFor(() => lastPage().month === null);
  assert.equal(lastPage().day, null);
  assert.equal("categoryCodes" in lastPage(), false, "every month lists no category");
  assert.equal(lastPage().query, "拿鐵");
  assert.deepEqual(current().recordFilter, { group: null, query: "拿鐵", scope: "all" });
  assert.equal(current().selectedDay, null);
  await waitFor(() => current().recordSearchSummary?.count === 1);

  const reads = calls.recordPages.length;
  const candidateReads = calls.candidatePages.length;
  session.chooseMonth("2026-09");
  await clock.advanceBy(1_200);
  await waitFor(() => calls.candidatePages.length > candidateReads);
  assert.equal(calls.recordPages.length, reads, "the month panel moves without reloading the every-month list");
  assert.equal(calls.candidatePages.at(-1)?.input.month, "2026-09", "the panel's pending pairs follow the shown month");
  assert.deepEqual([current().activeMonth, current().recordFilter.scope, current().recordSearchSummary?.count], ["2026-09", "all", 1]);

  session.setRecordFilter({ ...current().recordFilter, query: "  " });
  await waitFor(() => calls.recordPages.length === reads + 1);
  await settle();
  assert.deepEqual(current().recordFilter, { group: null, query: "", scope: "month" });
  assert.equal(lastPage().month, "2026-09", "clearing the words returns to the shown month");
  assert.equal("query" in lastPage(), false);
  assert.equal(current().recordSearchSummary, null);

  session.setRecordFilter({ ...current().recordFilter, query: "拿鐵" });
  await waitFor(() => calls.recordPages.length === reads + 2);
  assert.equal(current().recordFilter.scope, "month", "the scope is not remembered");
  assert.equal(lastPage().month, "2026-09");
  session.dispose();
});

test("choosing a day brings an every-month search back to that day of the shown month", async () => {
  const { calls, transport } = makeTransport();
  const { session, current } = createSession(reportWithTwoMonths(), transport);
  session.start();
  session.setRecordFilter({ group: null, query: "拿鐵", scope: "all" });
  await waitFor(() => (calls.recordPages.at(-1) as any)?.month === null);
  session.chooseDay("2026-10-01");
  await waitFor(() => (calls.recordPages.at(-1) as any)?.day === "2026-10-01");
  assert.deepEqual(current().recordFilter, { group: null, query: "拿鐵", scope: "month" });
  assert.equal((calls.recordPages.at(-1) as any).month, "2026-10");
  session.dispose();
});

test("a search's summary comes from its first page and stays while later pages load", async () => {
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return {
        ...recordPage(input, [invoiceRecord(input.cursor ? "second" : "first")]),
        nextCursor: input.cursor ? null : "cursor-1",
        summary: input.cursor ? null : searchSummary(2),
      };
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  session.setRecordFilter({ group: null, query: "拿鐵", scope: "all" });
  await waitFor(() => current().recordSearchSummary?.count === 2 && current().hasMoreRecords);
  await session.loadMoreRecords();
  assert.equal((calls.recordPages.at(-1) as any).cursor, "cursor-1");
  assert.equal((calls.recordPages.at(-1) as any).month, null, "a later page reads every month too");
  assert.equal(current().recordSearchSummary?.count, 2);
  session.dispose();
});

test("widening a search drops the month's summary until the every-month page arrives", async () => {
  const everyMonth = deferred<any>();
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      if (input.month === null) return everyMonth.promise;
      return { ...recordPage(input, [invoiceRecord("Invoice")]), summary: input.query ? searchSummary(1) : null };
    },
  });
  const { session, current } = createSession(report(1), transport);
  session.start();
  session.setRecordFilter({ group: null, query: "拿鐵", scope: "month" });
  await waitFor(() => current().recordSearchSummary?.count === 1);

  session.setRecordFilter({ ...current().recordFilter, scope: "all" });
  await waitFor(() => (calls.recordPages.at(-1) as any)?.month === null);
  assert.deepEqual(current().recordPage, { status: "loading", read: "page" });
  assert.equal(current().recordSearchSummary, null, "the month's summary never stands for every month");

  everyMonth.resolve({ ...recordPage(calls.recordPages.at(-1) as any, [invoiceRecord("Invoice")]), summary: searchSummary(3) });
  await waitFor(() => current().recordSearchSummary?.count === 3);
  session.dispose();
});

test("a page action under an every-month search reads the every-month page and its summary again", async () => {
  let found = 1;
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return { ...recordPage(input, [invoiceRecord("Invoice")]), summary: input.query ? searchSummary(found) : null };
    },
    applyPageAction: async (input: unknown) => {
      calls.actions.push(input);
      found = 2;
      return { ...actionResult(2, [invoiceRecord("Invoice, recategorized")]), action: "categorize", kind: "category", subject: { invoiceIds: ["invoice-1"], transactionIds: [] } };
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(report(1, [invoiceRecord("Invoice")]), transport, clock);
  session.start();
  session.setRecordFilter({ group: null, query: "Invoice", scope: "all" });
  await waitFor(() => current().recordSearchSummary?.count === 1);
  assert.equal((await session.applyPageAction({ kind: "category", purchaseId: "invoice:invoice-1", categoryCode: "dining" })).status, "committed");
  await clock.advanceBy(1_200);
  await waitFor(() => current().recordSearchSummary?.count === 2);
  const last = calls.recordPages.at(-1) as any;
  assert.deepEqual([last.knowledgeAt, last.month, last.query], [2, null, "Invoice"]);
  session.dispose();
});

test("a filtered list marks the pending pairs' records it shows and never takes in others", async () => {
  const items = [candidatePageItem(1), candidatePageItem(2)].map((item) => ({ ...item, invoiceRecord: { ...item.invoiceRecord, possibleDuplicate: true } }));
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, input.query ? [invoiceRecord("Invoice 1")] : []);
    },
    loadCandidatePage: async (input: any, requestId: string) => {
      calls.candidatePages.push({ input, requestId });
      return { schemaVersion: 1, knowledgeAt: input.knowledgeAt, month: input.month, items, nextOffset: null, totalCandidateCount: 2, strongCandidateCount: 0 };
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(report(1), transport, clock);
  session.start();
  session.setRecordFilter({ group: null, query: "Invoice 1", scope: "month" });
  await waitFor(() => current().report.records.length === 1);
  await clock.advanceBy(1_200);
  await waitFor(() => current().candidateItems.length === 2);
  assert.deepEqual(current().report.records.map((record) => [record.purchaseId, record.possibleDuplicate, record.candidateIds]), [["invoice:invoice-1", true, ["candidate-1"]]]);
  session.dispose();
});

test("action-result refresh stays deferred while pairing is open and flushes on close", async () => {
  let finishAction!: (value: any) => void;
  const invoice = invoiceRecord("Invoice", ["candidate-1"]);
  const payment = paymentRecord("Payment", ["candidate-1"]);
  const pairCandidate = candidate("candidate-1");
  const { calls, transport } = makeTransport({
    loadRecordPage: async (input: any) => {
      calls.recordPages.push(input);
      return recordPage(input, input.knowledgeAt === 1 ? [invoice, payment] : [linkedRecord()]);
    },
    applyPageAction: async (input: unknown) => {
      calls.actions.push(input);
      return new Promise((resolve) => { finishAction = resolve; });
    },
  });
  const clock = new TestClock();
  const { session, current } = createSession(report(1, [invoice, payment], [pairCandidate]), transport, clock);
  session.start();
  await waitFor(() => current().report.records.length === 2);
  session.openPairing(invoice as any);
  await waitFor(() => current().pairingCandidates?.length === 1);
  session.selectPayment("payment-1");
  const action = session.applyPageAction({ kind: "direct" });
  await waitFor(() => calls.actions.length === 1);
  finishAction(actionResult(2, [linkedRecord()]));
  await action;
  assert.equal(current().pairingInvoice, null);
  assert.equal(calls.recordPages.length, 1);

  session.openPairing(linkedRecord() as any);
  await clock.advanceBy(1_200);
  assert.equal(calls.recordPages.length, 1, "timer is paused while the dialog is open");
  session.closePairing();
  await waitFor(() => calls.recordPages.length === 2);
  assert.equal(calls.recordPages[1] && (calls.recordPages[1] as any).knowledgeAt, 2);
  session.dispose();
});

test("dispose suppresses late read recovery and late financial action publication", async () => {
  const stale = deferred<any>();
  let refreshCalls = 0;
  const { transport } = makeTransport({ loadRecordPage: async () => stale.promise });
  const first = createSession(report(1), transport, new TestClock(), async () => { refreshCalls += 1; });
  let emissions = 0;
  first.session.state.subscribe(() => { emissions += 1; });
  first.session.start();
  await settle();
  const beforeDispose = emissions;
  first.session.dispose();
  stale.resolve({ stale: true, knowledgeAt: 2 });
  await settle();
  assert.equal(refreshCalls, 0);
  assert.equal(emissions, beforeDispose);

  const pendingAction = deferred<any>();
  const invoice = invoiceRecord("Invoice", ["candidate-1"]);
  const payment = paymentRecord("Payment", ["candidate-1"]);
  const pairCandidate = candidate("candidate-1");
  const { calls, transport: actionTransport } = makeTransport({ applyPageAction: async (input: unknown) => { calls.actions.push(input); return pendingAction.promise; } });
  const second = createSession(report(1, [invoice, payment], [pairCandidate]), actionTransport);
  let actionEmissions = 0;
  second.session.state.subscribe(() => { actionEmissions += 1; });
  const write = second.session.applyPageAction(confirmIntent({ candidateId: "candidate-1", invoiceIdentityId: "invoice-1", transactionIdentityId: "payment-1" }));
  await waitFor(() => calls.actions.length === 1);
  const beforeLateResult = actionEmissions;
  second.session.dispose();
  pendingAction.resolve(actionResult(2, [linkedRecord()]));
  await write;
  await settle();
  assert.equal(actionEmissions, beforeLateResult);
  assert.equal(second.current().report.knowledgeAt, 1);
});

test("old candidate cancellation cannot cancel a concurrently active new page instance", async () => {
  const candidateReads: ReturnType<typeof deferred<any>>[] = [];
  const cancelReplies: ReturnType<typeof deferred<boolean>>[] = [];
  const { calls, transport } = makeTransport({
    loadCandidatePage: async (input: any, requestId: string) => {
      calls.candidatePages.push({ input, requestId });
      const read = deferred<any>();
      candidateReads.push(read);
      return read.promise;
    },
    cancelCandidatePage: async (requestId: string) => {
      calls.canceled.push(requestId);
      const reply = deferred<boolean>();
      cancelReplies.push(reply);
      return reply.promise;
    },
  });
  const firstClock = new TestClock();
  const first = createSession(report(1), transport, firstClock);
  first.session.start();
  await waitFor(() => first.current().report.records.length === 1);
  await firstClock.advanceBy(1_200);
  await waitFor(() => calls.candidatePages.length === 1);
  const firstRequestId = calls.candidatePages[0]!.requestId;
  first.session.dispose();
  await waitFor(() => calls.canceled.includes(firstRequestId));

  const secondClock = new TestClock();
  const second = createSession(report(1), transport, secondClock);
  second.session.start();
  await waitFor(() => second.current().report.records.length === 1);
  await secondClock.advanceBy(1_200);
  await waitFor(() => calls.candidatePages.length === 2);
  const secondRequestId = calls.candidatePages[1]!.requestId;
  assert.notEqual(firstRequestId, secondRequestId);
  assert.deepEqual(calls.canceled, [firstRequestId]);

  candidateReads[1]!.resolve({ schemaVersion: 1, knowledgeAt: 1, month: "2026-10", items: [], nextOffset: null, totalCandidateCount: 0 });
  await waitFor(() => second.current().monthCandidateCount === 0);
  candidateReads[0]!.resolve({ schemaVersion: 1, knowledgeAt: 1, month: "2026-10", items: [], nextOffset: null, totalCandidateCount: 99 });
  cancelReplies[0]!.resolve(true);
  await settle();
  assert.equal(second.current().monthCandidateCount, 0);
  second.session.dispose();
});
