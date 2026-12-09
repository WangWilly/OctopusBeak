import { applyPGlitePreviewVisibility, NO_PREVIEW_VISIBILITY, type PreviewVisibility } from "../src/ledger/pglite/preview-financial-data.ts";
import {
  createPGliteSpendingQuery,
} from "../src/ledger/pglite/spending-query.ts";
import {
  createPGliteCanonicalSourceStore,
} from "../src/ledger/pglite/canonical-source-store.ts";
import {
  commitPGliteCanonicalDepositCapture,
} from "../src/ledger/pglite/deposit.ts";
import {
  commitPGliteCanonicalBalanceCapture,
} from "../src/ledger/pglite/balance.ts";
import {
  commitPGliteCanonicalEInvoiceCapture,
} from "../src/ledger/pglite/einvoice.ts";
import {
  commitPGliteCanonicalCreditCardBalanceCapture,
  commitPGliteCanonicalCreditCardCapture,
} from "../src/ledger/pglite/credit-card.ts";
import {
  commitPGliteCanonicalLoanCapture,
} from "../src/ledger/pglite/loan.ts";
import {
  commitPGliteCanonicalInvestmentCapture,
  listPGliteTdccFundAccounts,
} from "../src/ledger/pglite/investment.ts";
import {
  resolvePGliteAccountIdentityContinuity,
} from "../src/ledger/pglite/account-identity-continuity.ts";
import {
  canonicalResetRequiredNamespaces,
  resetPGliteCanonicalStore,
} from "../src/ledger/pglite/canonical-reset.ts";
import {
  resolvePGliteCanonicalLoanRepaymentRelations,
  resolvePGliteCanonicalInvestmentFundingRelations,
  queryPGliteCurrentLoanRepaymentRelations,
  queryPGliteCurrentLoanRepaymentSettlementGroups,
  queryPGliteCurrentInvestmentFundingRelations,
} from "../src/ledger/pglite/relations.ts";
import type { PGliteStore } from "../src/ledger/pglite/transaction.ts";
import { applyManualAssetCommand } from "../src/ledger/pglite/manual-assets.ts";
import { readSpendingPage, readSpendingPageVersion } from "../src/ledger/pglite/spending-page.ts";
import { readCashFlowPage } from "../src/ledger/pglite/cash-flow-page.ts";
import type { FinancialPageActions } from "../src/ledger/pglite/financial-page-actions.ts";
import { dateInTimeZone } from "../src/lib/shared-ledger/twd-valuation.ts";
import { DEFAULT_SYSTEM_TIMEZONE } from "../src/lib/time/timezone.ts";
import type { PGliteCanonicalCommitOptions } from "../src/ledger/pglite/canonical-source-store.ts";
import type { CardIdentitySecret } from "../src/lib/shared-identity/card-identity-secret.ts";
import { cardAccountNamespaces } from "../src/ledger/pglite/card-identity-secret.ts";
import { createLedgerCompactor, type LedgerCleanupBackupPort } from "../src/ledger/pglite/compaction-job.ts";
import { estimateLedgerCleanup } from "../src/ledger/pglite/cleanup-estimate.ts";
import type { LedgerBackupRoom, LedgerCleanupBackup } from "../src/ledger/pglite/data-dir-backup.ts";
import {
  readAssetsPage,
  readLiabilitiesPage,
  readOverviewPage,
  type FinancialPageScope,
} from "../src/ledger/pglite/financial-pages.ts";
import type { PGliteFinancialPort, PGliteFinancialRegistry } from "../src/lib/pglite-rpc/pglite-financial-contracts.ts";

export type PGliteFinancialPreviewEvents = Readonly<{
  onPreviewVisibilityChanged?(listener: () => void): () => void;
}>;

/** The Financial page actions a registry runs, which its live views watch (ADR 0105, ADR 0120). */
export type PGliteFinancialRegistryPageActions = Readonly<{
  financialPageActions: FinancialPageActions;
}>;

export type PGliteLedgerRegistry = PGliteFinancialRegistry
  & Required<PGliteFinancialPreviewEvents>
  & PGliteFinancialRegistryPageActions;

export type PGliteFinancialRegistryOptions = Readonly<{
  /** Which Preview data the pages show, read at each page read. */
  previewVisibility?: () => PreviewVisibility;
  /** The person's local date, which no manual row may be dated after, and which decides whether an ended asset still counts. */
  today?: () => string;
  /** The Card identity secret workflows derive card identities from, read at each card commit (ADR 0149). */
  cardIdentitySecret?: () => CardIdentitySecret | undefined;
  /**
   * Queues one step of a stepped operation on the background lane; by default
   * a step runs at once. It must not be called from inside a scheduled job,
   * where the step would wait behind that job: the worker passes
   * `scheduler.scheduleStep`, which refuses that call.
   */
  runBackgroundStep?: <T>(step: () => Promise<T>) => Promise<T>;
  /** Free bytes on the disk that holds the ledger, which a space reclaim checks first (ADR 0155). */
  freeDiskBytes?: () => Promise<number>;
  /** The ledger's folder: its size, and a flush of its files to the disk, which a reclaim uses. */
  ledgerFolder?: Readonly<{ bytes(): Promise<number>; sync(): Promise<void> }>;
  /** The Cleanup Backup (ADR 0154, ADR 0156); absent when the ledger has no folder of its own. */
  ledgerBackup?: LedgerBackupPort;
}>;

/**
 * The Cleanup Backup: how much room one needs and has, taking one (its
 * locked part runs as one background step), the newest one, and removing
 * one or all of them.
 */
export type LedgerBackupPort = Readonly<{
  /** `reserveBytes`: what the run needs free after the backup, which the room adds to the backup's own need. */
  room(reserveBytes: number): Promise<LedgerBackupRoom>;
  /** Refuses without room for the backup and `reserveBytes` on top (`cleanupBackupBytesNeeded`). */
  take(context: Parameters<LedgerCleanupBackupPort["take"]>[0] & Readonly<{ reserveBytes: number }>): Promise<string>;
  remove: LedgerCleanupBackupPort["remove"];
  newest(): Promise<LedgerCleanupBackup | null>;
  /** Every backup, partial ones included; a Canonical Reset leaves none. */
  removeAll(): Promise<void>;
}>;

export function createPGliteFinancialRegistry(
  store: PGliteStore,
  financialPageActions: FinancialPageActions,
  options: PGliteFinancialRegistryOptions = {},
): PGliteLedgerRegistry {
  const previewVisibility = options.previewVisibility ?? (() => NO_PREVIEW_VISIBILITY);
  const today = options.today ?? (() => dateInTimeZone(new Date(), DEFAULT_SYSTEM_TIMEZONE));
  const cardIdentity = (commit: PGliteCanonicalCommitOptions | undefined) =>
    ({ ...commit, cardIdentitySecret: options.cardIdentitySecret?.() });
  const manualClock = { now: () => new Date().toISOString(), today };
  const pageScope = (expectedSources: FinancialPageScope["expectedSources"]): FinancialPageScope =>
    ({ expectedSources, previewVisibility: previewVisibility(), today: today() });
  const spending = createPGliteSpendingQuery(store);
  const source = createPGliteCanonicalSourceStore(store);
  const previewVisibilityListeners = new Set<() => void>();
  const backup = options.ledgerBackup;
  const estimateCleanup = (runStep: typeof options.runBackgroundStep, signal: AbortSignal | undefined) => estimateLedgerCleanup(store, {
    runStep,
    signal,
    freeBytes: options.freeDiskBytes,
    backupRoom: backup?.room,
  });
  // Where the store's write-ahead log ends. Every commit that writes moves it; reads, the dry run
  // included, do not. So an equal position means the store is as an estimate read it.
  const walPosition = async (runStep: typeof options.runBackgroundStep) => {
    const read = () => store.query<{ lsn: string }>("SELECT pg_current_wal_lsn()::text AS lsn");
    return (await (runStep ? runStep(read) : read())).rows[0]!.lsn;
  };
  // What the run needs after the backup, as the last estimate read it, and where the log stood when it began.
  let estimated: Readonly<{ reserveBytes: number; wal: string }> | undefined;
  const compactor = createLedgerCompactor(store, {
    runStep: options.runBackgroundStep,
    reclaim: { freeBytes: options.freeDiskBytes, folderBytes: options.ledgerFolder?.bytes, syncToDisk: options.ledgerFolder?.sync },
    backup: backup && {
      // Reading the need again runs the dry run again, which can hold the ledger for seconds, so the
      // estimate's need is used while nothing has been written since it began. A sync, a cleanup or a
      // reset since, or a run with no estimate in this process such as Try again after a restart,
      // reads a new one.
      take: async (context) => {
        const last = estimated;
        const reserveBytes = last && last.wal === await walPosition(context.runStep)
          ? last.reserveBytes
          : (await estimateCleanup(context.runStep, context.signal)).reclaimNeededBytes;
        return backup.take({ ...context, reserveBytes });
      },
      remove: backup.remove,
    },
  });
  return Object.freeze({
    "financial.overview.current": ([expectedSources = []]) =>
      store.transaction((transaction) => readOverviewPage(transaction, pageScope(expectedSources))),
    "financial.assets.current": ([expectedSources = []]) =>
      store.transaction((transaction) => readAssetsPage(transaction, pageScope(expectedSources))),
    "financial.liabilities.current": ([expectedSources = []]) =>
      store.transaction((transaction) => readLiabilitiesPage(transaction, pageScope(expectedSources))),
    "financial.spending.current": ([input = {}]) =>
      store.transaction((transaction) => readSpendingPage(transaction, input)),
    "financial.cashFlow.current": ([request]) =>
      store.transaction((transaction) => readCashFlowPage(transaction, request)),
    "financial.spending.recordPage": ([request]) => spending.recordPage(request),
    "financial.spending.classifyQueue": ([request]) => spending.classifyQueue(request),
    "financial.spending.candidatePage": ([request]) => spending.candidatePage(request),
    "financial.spending.pendingOverview": ([request]) => spending.pendingOverview(request),
    "financial.spending.mergeLog": ([request]) => spending.mergeLog(request),
    "financial.spending.monthInsight": ([request]) => spending.monthInsight(request),
    "financial.spending.merchantStats": ([request]) => spending.merchantStats(request),
    "financial.spending.version": () =>
      store.transaction((transaction) => readSpendingPageVersion(transaction)),
    "financial.spending.prewarmPairing"([dataVersion]) {
      return spending.prewarmPairing(dataVersion);
    },
    "financial.spending.pairing"([input]) {
      return spending.pairingCandidates(input);
    },
    onPreviewVisibilityChanged(listener) {
      previewVisibilityListeners.add(listener);
      return () => previewVisibilityListeners.delete(listener);
    },
    // A visible Preview card statement can decide a canonical Kind (ADR 0171), so the Kinds follow before the views read again.
    async "financial.preview.visibilityChanged"() {
      await applyPGlitePreviewVisibility(store, previewVisibility());
      for (const listener of previewVisibilityListeners) listener();
    },
    financialPageActions,
    "financial.pageAction": ([request]) => financialPageActions.run(request),
    "financial.source.admit": ([request], options) => source.admit(request, options),
    "financial.source.commit": ([request], options) => source.commit(request, options),
    "financial.deposit.commit": ([request], options) => commitPGliteCanonicalDepositCapture(store, request, options),
    "financial.balance.capture": ([request], options) => commitPGliteCanonicalBalanceCapture(store, request, options),
    "financial.einvoice.commit": ([request], options) => commitPGliteCanonicalEInvoiceCapture(store, request, options),
    "financial.creditCard.commit": ([request], commit) =>
      commitPGliteCanonicalCreditCardCapture(store, request, cardIdentity(commit)),
    "financial.creditCard.balance": ([request], commit) =>
      commitPGliteCanonicalCreditCardBalanceCapture(store, request, cardIdentity(commit)),
    "financial.loan.commit": ([request], options) => commitPGliteCanonicalLoanCapture(store, request, options),
    "financial.investment.commit": ([request], options) => commitPGliteCanonicalInvestmentCapture(store, request, options),
    "financial.loanRelations.resolve": ([request], options) => resolvePGliteCanonicalLoanRepaymentRelations(store, request, options),
    "financial.investmentRelations.resolve": ([request = {}], options) => resolvePGliteCanonicalInvestmentFundingRelations(store, request, options),
    "financial.loanRelations.current": ([options]) => queryPGliteCurrentLoanRepaymentRelations(store, options),
    "financial.loanSettlementGroups.current": ([options]) => queryPGliteCurrentLoanRepaymentSettlementGroups(store, options),
    "financial.investmentRelations.current": ([sourceConnectionKey]) => queryPGliteCurrentInvestmentFundingRelations(store, sourceConnectionKey),
    "financial.tdccFundAccounts.list": ([connection]) => listPGliteTdccFundAccounts(store, connection),
    "financial.accountIdentity.continuity": ([request]) => resolvePGliteAccountIdentityContinuity(store, request),
    "financial.manualAssets.apply"([command]) {
      return applyManualAssetCommand(store, command, manualClock);
    },
    // A Cleanup Backup holds the financial data the reset deletes (ADR 0156), so it goes first: a
    // removal that fails leaves the store as it was, and the person can run the reset again.
    "financial.canonical.reset": async () => {
      await backup?.removeAll();
      await resetPGliteCanonicalStore(store);
    },
    "financial.canonical.resetRequired": () =>
      canonicalResetRequiredNamespaces(store, options.cardIdentitySecret?.()),
    "financial.canonical.cardAccountNamespaces": () => cardAccountNamespaces(store),
    // One large subject's dry-run step can hold the ledger for seconds (see planLedgerCompaction).
    async "financial.ledger.cleanupEstimate"(_args, request) {
      estimated = undefined;
      // Read before the estimate: a commit while it runs leaves the position behind, and the run reads a new one.
      const wal = await walPosition(options.runBackgroundStep);
      const estimate = await estimateCleanup(options.runBackgroundStep, request?.signal);
      estimated = { reserveBytes: estimate.reclaimNeededBytes, wal };
      return estimate;
    },
    "financial.ledger.cleanupBackup": async () => (backup ? backup.newest() : null),
    "financial.canonical.compact": ([compaction], request) => compactor.compact(request?.signal, compaction),
    "financial.canonical.compactionStatus": () => compactor.status(),
    "financial.canonical.compactionStop": async () => compactor.stop(),
  });
}

/** Serve a worker-owned registry through the same port interface the RPC client offers. */
export function createPGliteFinancialLocalPort(registry: PGliteFinancialRegistry): PGliteFinancialPort {
  return Object.freeze({
    request: (operation, args, options) => (registry[operation] as (
      args: unknown,
      options?: PGliteCanonicalCommitOptions,
    ) => Promise<never>)(args, options),
  });
}
