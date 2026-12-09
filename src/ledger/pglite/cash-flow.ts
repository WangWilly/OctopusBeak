import {
  CASH_FLOW_INCLUSION_POLICY,
  canonicalCashFlowKind,
  cashFlowClass,
  cashFlowRule,
  cashFlowTotals,
  categoryShare,
  INVESTMENT_ACCOUNT_STREAMS,
  type CashFlowCategoryShare,
  type CashFlowClass,
  type CashFlowCurrencyTotals,
  type CashFlowRule,
  type CashFlowTransaction,
} from "../canonical/cash-flow-inclusion.ts";
import {
  cashFlowTransferSuspension,
  linkedCashFlow,
  pairCashFlowTransfers,
  type CashFlowTransferLink,
  type CashFlowTransferPairing,
  type CashFlowTransferTime,
  type LinkedSide,
  type StoredCashFlowTransferLink,
} from "../canonical/cash-flow-transfer.ts";
import {
  CASH_FLOW_TRANSFER_WINDOW_DAYS,
  type CashFlowTransferPair,
  type CashFlowTransferPairHistory,
  transferLinkId,
} from "../canonical/cash-flow-transfer-rules.ts";
import type { CanonicalSpendingCategorization, CanonicalSpendingTransaction } from "../canonical/canonical-spending-contracts.ts";
import { isPersonalCategoryCode } from "../canonical/personal-category-codes.ts";
import { exactFromManualAmount } from "../../lib/manual-assets/manual-assets.ts";
import { absoluteExact, compareExact, normalizeExact, sameCurrency, type ExactAmount, type ExactMoney } from "../../lib/shared-money/exact-money.ts";
import {
  isCategoryApplicable,
  OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND,
  OWN_ACCOUNT_NUMBER_EVIDENCE_KIND,
} from "../canonical/transaction-taxonomy.ts";
import { carriesCurrencyExchangeLabel, WHOLE_DESCRIPTION_KINDS } from "../canonical/transaction-kind-classifier.ts";
import { isCathayLedgerLabel } from "../canonical/cathay-description-classifier.ts";
import { STATEMENT_FIGURE_EVIDENCE, type CreditCardStatementFigureMatch, type StatementFigureName } from "./enrichment.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { readMatchEvidenceRejections, type MatchKind } from "./match-evidence-rejection.ts";
import { readMaicoinCashFlowIncome } from "./maicoin-cash-flow-income.ts";
import { currentTransactionIdsByFinancialDate, querySpendingReport } from "./spending-facts.ts";
import { byChunk, idString, ISO_DATE, nullableString, pgliteQuery, UUID, type PGliteSpendingReader } from "./spending-sql.ts";

/**
 * The Cash flow inclusion query (PRD #456, issue #457): every canonical and
 * Manual Account transaction dated in a range, each with its cash-flow class.
 * Canonical rows come from the same fact reader as Spending, which already
 * leaves out accounts Direct source precedence covers; Preview Financial Data
 * lives in its own tables and never reaches it.
 */

export type CashFlowRequest = Readonly<{ startDate: string; endDate: string }>;

/** The account a transaction belongs to, as a list row names it. */
export type CashFlowAccount = Readonly<{
  id: string;
  source: "canonical" | "manual";
  institutionKey: string | null;
  stream: string | null;
  /** The account number's last four digits, when it has them. */
  mask: string | null;
  /** A Manual Account's own name. */
  name: string | null;
}>;

export type CashFlowTransactionDetails = Readonly<{
  description: string | null;
  counterparty: string | null;
  note: string | null;
  /** `HH:mm`, only when the source reported a minute or second on the transaction's own date. */
  time: string | null;
  account: CashFlowAccount;
  /** What the transaction detail may change; null for a Manual Account row, which its own page edits. */
  edit: CashFlowRowEdit | null;
  /** Why no total counts the row (ADR 0172); null for a counted row, and for a canonical row of a read without details. */
  exclusion: CashFlowExclusion | null;
}>;

/**
 * What proved a Kind that Cash flow does not count, as the Kind's stored
 * evidence names it. The three matches a person may reject (ADR 0172) are
 * `statement-figure`, `account-number` and `account-number-counterpart`.
 */
export type KindEvidence =
  /** The bank's own label for the row: the first part of its description, or a Cathay passbook label. */
  | Readonly<{ basis: "bank-label"; label: string }>
  /** The whole description, when a rule proved the Kind from all of it; a long digit run shows only its last four. */
  | Readonly<{ basis: "bank-description"; description: string }>
  /** Words anywhere in the description or the source record, not its label. */
  | Readonly<{ basis: "description-words" }>
  /** `month` is the Statement's `YYYY-MM`: its cycle end, or a Preview statement's closing date or cycle end. */
  | Readonly<{ basis: "statement-figure"; institutionKey: string; month: string; figure: StatementFigureName; preview: boolean }>
  /** The person's account that a complete account number in the row's note names. */
  | Readonly<{ basis: "account-number"; account: CashFlowAccount }>
  /** The account of the row whose note names this row's account and chose this row as its counterpart. */
  | Readonly<{ basis: "account-number-counterpart"; account: CashFlowAccount }>
  | Readonly<{ basis: "loan-repayment" }>
  /** `outflow` moves money into an investment account, `inflow` out of one. */
  | Readonly<{ basis: "investment-funding"; direction: "inflow" | "outflow" }>
  /** The event a loan account recorded for the row. */
  | Readonly<{ basis: "loan-event" }>
  /** No evidence was stored, or what it names can no longer be read. */
  | Readonly<{ basis: "unrecorded" }>;

/**
 * Why Cash flow leaves a row out of every total (ADR 0172): its Kind, a
 * Cash-flow transfer link, its investment account, a Manual Account transfer,
 * or one of the reasons a row stays unresolved.
 */
export type CashFlowExclusion =
  | Readonly<{ cause: "kind"; evidence: KindEvidence }>
  | Readonly<{ cause: "transfer-link"; origin: CashFlowTransferLink["origin"]["kind"]; counterpart: CashFlowAccount }>
  | Readonly<{ cause: "investment-account" }>
  | Readonly<{ cause: "manual-transfer" }>
  /** No Kind, an unregistered one, or one such as `interest` that decides neither direction. */
  | Readonly<{ cause: "kind-undecided" }>
  /** A Kind that one direction counts and this row's direction contradicts, such as an outflow `income`. */
  | Readonly<{ cause: "kind-against-direction" }>
  /** A card inflow that is a refund by direction alone, with no relation or refund recognition behind it. */
  | Readonly<{ cause: "unproven-refund" }>
  /** MAX income with no TWD valuation (ADR 0146). */
  | Readonly<{ cause: "income-unvalued" }>;

/** The part of a row's exclusion its own class decides, before a link applies or its Kind's evidence is read. */
type OwnExclusion = Exclude<CashFlowExclusion, Readonly<{ cause: "kind" | "transfer-link" }>> | Readonly<{ cause: "kind" }> | null;

/** The transaction's own Current categorization, which a refund's inherited categories never replace here. */
export type CashFlowRowCategorization =
  | Readonly<{ mode: "absent" }>
  | Readonly<{ mode: "single"; origin: "user" | "source" | "derived"; categoryCode: string }>
  | Readonly<{ mode: "allocated"; components: readonly Readonly<{ categoryCode: string; amount: ExactAmount }>[] }>;

/** A canonical row's editable facts (issue #461). */
export type CashFlowRowEdit = Readonly<{
  /** The Spending purchase the `category` and `allocation` actions name: its link when linked, else the transaction. */
  purchaseId: string;
  /** Whether the row's Kind admits a Personal Category (Category applicability). */
  categorizable: boolean;
  /**
   * Whether Spending lists `purchaseId` as a purchase record, so a category or
   * split written here changes Spending too. A recognized refund or an inflow
   * keeps its category in Cash flow only.
   */
  spendingPurchase: boolean;
  categorization: CashFlowRowCategorization;
  /** Whether the shown note is the person's own, so clearing it changes something. */
  userNote: boolean;
  tags: readonly Readonly<{ tagId: string; label: string }>[];
  /** The matches the person rejected on this transaction (ADR 0172), which a counted row still offers to withdraw. */
  rejections: readonly MatchKind[];
}>;

/**
 * `transferLinkId` names the row's current Cash-flow transfer link when that
 * link is a pair: neither of its sides stays counted. A link that leaves a side
 * counted changes nothing, so its rows carry none. `exchangeLabel` says the
 * row carries a bank's currency exchange label (ADR 0140), which a currency
 * exchange link reads (ADR 0143).
 */
export type CashFlowReportTransaction = CashFlowTransaction & Readonly<{
  details: CashFlowTransactionDetails;
  transferLinkId: string | null;
  exchangeLabel: boolean;
}>;

export type CashFlowReport = Readonly<{
  policy: typeof CASH_FLOW_INCLUSION_POLICY;
  knowledgeAt: number;
  startDate: string;
  endDate: string;
  transactions: readonly CashFlowReportTransaction[];
  totals: readonly CashFlowCurrencyTotals[];
  /** The links, suspended links and candidates with at least one side among `transactions`. */
  transfers: CashFlowTransferPairing;
  /**
   * Every side of `transfers` that Cash flow counts, in the range or not, as a
   * row shows it, plus `ownCashFlow`: its class with no link applied.
   */
  transferSides: readonly CashFlowTransferSideRow[];
  /** Pairs with a side among `transactions` that the person denied, by link id: never proposed again, never paired by hand. */
  deniedPairs: readonly string[];
}>;

export type CashFlowTransferSideRow = CashFlowReportTransaction & Readonly<{ ownCashFlow: CashFlowClass }>;

function direction(value: string): "inflow" | "outflow" {
  if (value === "inflow" || value === "outflow") return value;
  throw new Error(`Transaction direction ${value} is not supported.`);
}

/** A single category or a complete allocation in the booked currency; anything else is unclassified. */
function sharesOf(categorization: CanonicalSpendingCategorization, amount: ExactMoney): readonly CashFlowCategoryShare[] | null {
  if (categorization.mode === "single")
    return isPersonalCategoryCode(categorization.categoryCode) ? [categoryShare(categorization.categoryCode, amount)] : null;
  if (categorization.mode !== "allocated") return null;
  const shares: CashFlowCategoryShare[] = [];
  for (const component of categorization.components ?? []) {
    if (!isPersonalCategoryCode(component.categoryCode) || !sameCurrency(component, amount)) return null;
    shares.push(categoryShare(component.categoryCode, component));
  }
  return shares.length > 0 ? shares : null;
}

const unclassified = (amount: ExactMoney): readonly CashFlowCategoryShare[] => [categoryShare(null, amount)];

/**
 * A refund inherits its original's categories only through `refund_of` or `reversal_of`, as
 * Relation-backed categorization allows: a single category always, an
 * allocation only for a full refund, never a proportional guess.
 */
function inheritedShares(original: CanonicalSpendingTransaction | undefined, amount: ExactMoney): readonly CashFlowCategoryShare[] | null {
  if (!original) return null;
  if (original.categorization.mode === "single") return sharesOf(original.categorization, amount);
  if (original.categorization.mode === "allocated" && sameCurrency(original.amount, amount)
    && compareExact(absoluteExact(original.amount), amount) === 0)
    return sharesOf(original.categorization, amount);
  return null;
}

function counted(transaction: CanonicalSpendingTransaction): boolean {
  return transaction.administrativeState === "active"
    && transaction.postingStatus === "posted"
    && transaction.economicStatus !== "canceled";
}

/** The evidence the Kind enrichment recorded for a transaction's current Kind, as it stored it. */
type KindSource = Readonly<{ evidenceKind: string; sourceField: string | null; sourceValue: string | null }>;

/**
 * The evidence the Kind enrichment recorded for each transaction, when it
 * recorded one. The run that wrote a Kind is read from its provenance, so its
 * one output is found by key: a transaction keeps an output for every run that
 * ever looked at it, and reading them by transaction scans them all.
 */
async function kindSources(reader: PGliteSpendingReader, transactionIds: readonly string[]): Promise<ReadonlyMap<string, KindSource>> {
  const found = await byChunk<{ transaction_id: unknown; evidence_kind: unknown; source_field: unknown; source_value_text: unknown }>(reader, transactionIds, (placeholders) =>
    `SELECT enrichment.transaction_id, (output.provenance_json::jsonb)->>'evidenceKind' AS evidence_kind,
            output.source_field, output.source_value_text
       FROM current_transaction_enrichment enrichment
       JOIN assertion_provenance provenance
         ON provenance.assertion_id = enrichment.assertion_id
        AND provenance.enrichment_run_id IS NOT NULL
       JOIN enrichment_run_outputs output
         ON output.run_id = provenance.enrichment_run_id
        AND output.transaction_id = enrichment.transaction_id
        AND output.field_name = 'kind'
        AND output.assertion_id = enrichment.assertion_id
      WHERE enrichment.field_name = 'kind'
        AND enrichment.transaction_id IN (${placeholders})`);
  return new Map(found.filter((row) => typeof row.evidence_kind === "string").map((row) => [
    idString(row.transaction_id, "Kind transaction"),
    { evidenceKind: row.evidence_kind as string, sourceField: nullableString(row.source_field), sourceValue: nullableString(row.source_value_text) },
  ]));
}

/** What a Kind's stored evidence names, before the rows it points at are read. */
type StoredKindEvidence =
  | Exclude<KindEvidence, Readonly<{ basis: "statement-figure" | "account-number" | "account-number-counterpart" }>>
  | Readonly<{ basis: "statement-figure"; origin: "canonical"; revisionId: string; figure: StatementFigureName }>
  | Readonly<{ basis: "statement-figure"; origin: "preview"; previewAccountId: string; statementKey: string; figure: StatementFigureName }>
  | Readonly<{ basis: "account-number"; accountId: string }>
  | Readonly<{ basis: "account-number-counterpart"; transactionId: string }>;

const UNRECORDED: Readonly<{ basis: "unrecorded" }> = Object.freeze({ basis: "unrecorded" });

/** The figure a Statement match's source field records, by evidence kind. */
const STATEMENT_FIGURE_OF: ReadonlyMap<string, Readonly<{ origin: CreditCardStatementFigureMatch["origin"]; figure: StatementFigureName }>> = new Map(
  (Object.entries(STATEMENT_FIGURE_EVIDENCE) as [CreditCardStatementFigureMatch["origin"], (typeof STATEMENT_FIGURE_EVIDENCE)[keyof typeof STATEMENT_FIGURE_EVIDENCE]][])
    .flatMap(([origin, evidence]) => (Object.entries(evidence.sourceFields) as [StatementFigureName, string][])
      .map(([figure, sourceField]) => [`${evidence.evidenceKind}|${sourceField}`, { origin, figure }] as const)),
);

/** A bank label as the bank wrote it: the description's first `·` part, without a statement's Debit or Credit marker. */
function shownBankLabel(description: string): string {
  return (description.split("·", 1)[0] ?? "").trim().replace(/^(?:debit|credit)\s*/iu, "");
}

const storedId = (value: string): string | null => UUID.test(value) ? value.toLowerCase() : null;

/**
 * What a bank rule read. A label is shown only from the description's own
 * field: a rule that read the source record instead matched words, not the
 * bank's label. Cathay's producer records its description match as
 * `description`, and only a whole passbook label there is a label.
 */
function bankRuleEvidence(sourceField: string | null, description: string, kind: string | null): StoredKindEvidence {
  if (sourceField === "description")
    return isCathayLedgerLabel(description) ? { basis: "bank-label", label: description.trim() } : { basis: "description-words" };
  if (sourceField !== "source_description") return { basis: "description-words" };
  if (kind !== null && WHOLE_DESCRIPTION_KINDS.has(kind) && description.trim() !== "")
    return { basis: "bank-description", description: maskAccountNumbers(description.trim()) };
  const label = maskAccountNumbers(shownBankLabel(description));
  return label === "" ? { basis: "description-words" } : { basis: "bank-label", label };
}

/** A description with each run of eight or more digits, which may be an account number, cut to its last four. */
function maskAccountNumbers(text: string): string {
  return text.replace(/\d{8,}/gu, (digits) => `****${lastFour(digits)}`);
}

/** Parse the stored evidence of a transaction's current Kind, `kind`. */
function parseKindEvidence({ evidenceKind, sourceField, sourceValue }: KindSource, kind: string | null): StoredKindEvidence {
  const value = sourceValue ?? "";
  switch (evidenceKind) {
    case "bank-rule":
      return bankRuleEvidence(sourceField, value, kind);
    case "loan-relation":
      return { basis: "loan-repayment" };
    case "investment-relation":
      return value === "inflow" || value === "outflow" ? { basis: "investment-funding", direction: value } : UNRECORDED;
    case "loan-event":
      return { basis: "loan-event" };
    case OWN_ACCOUNT_NUMBER_EVIDENCE_KIND: {
      const accountId = storedId(value);
      return accountId === null ? UNRECORDED : { basis: "account-number", accountId };
    }
    case OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND: {
      const transactionId = storedId(value);
      return transactionId === null ? UNRECORDED : { basis: "account-number-counterpart", transactionId };
    }
  }
  const statement = STATEMENT_FIGURE_OF.get(`${evidenceKind}|${sourceField}`);
  if (statement?.origin === "canonical") {
    const revisionId = storedId(value);
    return revisionId === null ? UNRECORDED : { basis: "statement-figure", origin: "canonical", revisionId, figure: statement.figure };
  }
  if (statement?.origin === "preview") {
    const slash = value.indexOf("/");
    return slash <= 0
      ? UNRECORDED
      : { basis: "statement-figure", origin: "preview", previewAccountId: value.slice(0, slash), statementKey: value.slice(slash + 1), figure: statement.figure };
  }
  return UNRECORDED;
}

type StatementNaming = Readonly<{ institutionKey: string; month: string }>;

/** The card Institution and month of each canonical Statement revision. */
async function canonicalStatements(reader: PGliteSpendingReader, revisionIds: readonly string[]): Promise<ReadonlyMap<string, StatementNaming>> {
  const found = await byChunk<{ statement_revision_id: unknown; institution_key: unknown; cycle_end: unknown }>(reader, revisionIds, (placeholders) =>
    `SELECT revision.statement_revision_id, account.institution_key, revision.cycle_end
       FROM canonical_credit_card_statement_revisions revision
       JOIN canonical_credit_card_statements statement ON statement.statement_id = revision.statement_id
       JOIN financial_accounts account ON account.account_id = statement.account_id
      WHERE revision.statement_revision_id IN (${placeholders})`);
  return new Map(found.map((row) => [
    idString(row.statement_revision_id, "Credit-card statement revision"),
    { institutionKey: String(row.institution_key), month: String(row.cycle_end).slice(0, 7) },
  ]));
}

const previewStatementKey = (previewAccountId: string, statementKey: string) => `${previewAccountId}/${statementKey}`;

/**
 * The card Institution and closing month of each Preview statement. A ledger
 * without the Preview tables has none to name.
 */
async function previewStatements(reader: PGliteSpendingReader, previewAccountIds: readonly string[]): Promise<ReadonlyMap<string, StatementNaming>> {
  if (previewAccountIds.length === 0) return new Map();
  const present = await pgliteQuery<{ table_name: string }>(reader,
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name IN ('preview_credit_statements', 'preview_credit_accounts')`);
  if (present.rows.length < 2) return new Map();
  const found = await pgliteQuery<{ preview_account_id: string; statement_key: string; institution_key: string; closing: string | null }>(reader,
    `SELECT statement.preview_account_id, statement.statement_key, account.institution_key,
            COALESCE(statement.closing_date, statement.cycle_end) AS closing
       FROM preview_credit_statements statement
       JOIN preview_credit_accounts account ON account.preview_account_id = statement.preview_account_id
      WHERE statement.preview_account_id IN (${previewAccountIds.map(() => "?").join(",")})`,
    previewAccountIds);
  return new Map(found.rows.filter((row) => row.closing !== null).map((row) => [
    previewStatementKey(row.preview_account_id, row.statement_key),
    { institutionKey: row.institution_key, month: row.closing!.slice(0, 7) },
  ]));
}

type AccountRow = { account_id: unknown; institution_key: unknown; stream: unknown; account_no: unknown };

function canonicalAccount(row: AccountRow): CashFlowAccount {
  return {
    id: idString(row.account_id, "Account"),
    source: "canonical",
    institutionKey: nullableString(row.institution_key),
    stream: nullableString(row.stream),
    mask: lastFour(nullableString(row.account_no)),
    name: null,
  };
}

/** Each account by id. */
async function accountsById(reader: PGliteSpendingReader, accountIds: readonly string[]): Promise<ReadonlyMap<string, CashFlowAccount>> {
  const found = await byChunk<AccountRow>(reader, accountIds, (placeholders) =>
    `SELECT account_id, institution_key, stream, account_no FROM financial_accounts WHERE account_id IN (${placeholders})`);
  return new Map(found.map((row) => [idString(row.account_id, "Account"), canonicalAccount(row)]));
}

/** The account of each transaction, by transaction id. */
async function accountsByTransaction(reader: PGliteSpendingReader, transactionIds: readonly string[]): Promise<ReadonlyMap<string, CashFlowAccount>> {
  const found = await byChunk<AccountRow & { transaction_id: unknown }>(reader, transactionIds, (placeholders) =>
    `SELECT transaction_row.transaction_id, account.account_id, account.institution_key, account.stream, account.account_no
       FROM financial_transactions transaction_row
       JOIN financial_accounts account ON account.account_id = transaction_row.account_id
      WHERE transaction_row.transaction_id IN (${placeholders})`);
  return new Map(found.map((row) => [idString(row.transaction_id, "Transaction"), canonicalAccount(row)]));
}

/**
 * The evidence behind each transaction's current Kind, with the Statement or
 * account it names read once per kind of reference. Evidence whose reference
 * is gone reads as unrecorded.
 */
async function readKindEvidence(reader: PGliteSpendingReader, rows: readonly DatedCashFlowTransaction[]): Promise<ReadonlyMap<string, KindEvidence>> {
  const stored = new Map(rows.map((row) => [row.transactionId, row.kindSource === null ? UNRECORDED : parseKindEvidence(row.kindSource, row.spending.kind)]));
  const all = [...stored.values()];
  const distinct = (values: readonly string[]) => [...new Set(values)];
  const canonical = await canonicalStatements(reader, distinct(all.flatMap((entry) =>
    entry.basis === "statement-figure" && entry.origin === "canonical" ? [entry.revisionId] : [])));
  const preview = await previewStatements(reader, distinct(all.flatMap((entry) =>
    entry.basis === "statement-figure" && entry.origin === "preview" ? [entry.previewAccountId] : [])));
  const named = await accountsById(reader, distinct(all.flatMap((entry) => entry.basis === "account-number" ? [entry.accountId] : [])));
  const naming = await accountsByTransaction(reader, distinct(all.flatMap((entry) =>
    entry.basis === "account-number-counterpart" ? [entry.transactionId] : [])));
  const resolve = (entry: StoredKindEvidence): KindEvidence => {
    switch (entry.basis) {
      case "statement-figure": {
        const statement = entry.origin === "canonical"
          ? canonical.get(entry.revisionId)
          : preview.get(previewStatementKey(entry.previewAccountId, entry.statementKey));
        return statement ? { basis: "statement-figure", ...statement, figure: entry.figure, preview: entry.origin === "preview" } : UNRECORDED;
      }
      case "account-number": {
        const account = named.get(entry.accountId);
        return account ? { basis: "account-number", account } : UNRECORDED;
      }
      case "account-number-counterpart": {
        const account = naming.get(entry.transactionId);
        return account ? { basis: "account-number-counterpart", account } : UNRECORDED;
      }
      default:
        return entry;
    }
  };
  return new Map([...stored].map(([id, entry]) => [id, resolve(entry)]));
}

/**
 * Why a row is out of every total: a link that takes a counted row out names
 * the link, and otherwise the row's own exclusion stands, with its Kind's
 * evidence when the Kind decided it.
 */
function rowExclusion(
  own: OwnExclusion,
  cashFlow: CashFlowClass,
  link: Readonly<{ origin: CashFlowTransferLink["origin"]["kind"]; counterpart: CashFlowAccount }> | null,
  evidence: KindEvidence | undefined,
): CashFlowExclusion | null {
  if (cashFlow.class !== "not_counted" && cashFlow.class !== "unresolved") return null;
  if (own?.cause === "kind") return { cause: "kind", evidence: evidence ?? UNRECORDED };
  // A link takes out only a row that its own class counts or leaves unresolved.
  if (link !== null && cashFlow.class === "not_counted" && own?.cause !== "investment-account") return { cause: "transfer-link", ...link };
  return own;
}

/**
 * Each refund's `refund_of` or `reversal_of` original, or null when it names
 * several originals: such a refund is still related, but inherits nothing.
 */
async function refundOriginals(reader: PGliteSpendingReader, refundIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  const originals = new Map<string, string | null>();
  for (const row of await byChunk<{ from_transaction_id: unknown; to_transaction_id: unknown }>(reader, refundIds, (placeholders) =>
    `SELECT DISTINCT from_transaction_id, to_transaction_id
       FROM canonical_credit_card_relations
      WHERE relation_kind IN ('refund_of', 'reversal_of')
        AND from_transaction_id IN (${placeholders})`)) {
    const refund = idString(row.from_transaction_id, "Refund transaction");
    const original = idString(row.to_transaction_id, "Refunded transaction");
    originals.set(refund, originals.has(refund) && originals.get(refund) !== original ? null : original);
  }
  return originals;
}

/** Transactions Spending recognizes as an active refund, the same rows as active_refunds in the Purchase report. */
async function spendingRefunds(reader: PGliteSpendingReader, knowledgeAt: number, transactionIds: readonly string[]): Promise<ReadonlySet<string>> {
  const found = await byChunk<{ transaction_id: unknown }>(reader, transactionIds, (placeholders) =>
    `WITH ranked AS (
       SELECT identity.transaction_id, revision.state, revision.amount_coefficient, revision.occurrence_value,
              ROW_NUMBER() OVER (
                PARTITION BY revision.refund_id
                ORDER BY revision.revision_number DESC, commit_row.commit_sequence DESC, revision.revision_id DESC
              ) AS revision_rank
         FROM spending_refund_revisions revision
         JOIN spending_refund_identities identity ON identity.refund_id = revision.refund_id
         JOIN canonical_commits commit_row ON commit_row.commit_id = revision.commit_id
        WHERE commit_row.commit_sequence <= ?
          AND identity.transaction_id IN (${placeholders})
     ) SELECT transaction_id FROM ranked
        WHERE revision_rank = 1 AND state = 'active'
          AND amount_coefficient IS NOT NULL AND occurrence_value IS NOT NULL`, [knowledgeAt]);
  return new Set(found.map((row) => idString(row.transaction_id, "Refund transaction")));
}

/** A defaulted midnight, a date-only time, or a time on another day than the row's date is never shown. */
export function reportedTime(local: string | null, precision: string | null, origin: string | null, date: string): string | null {
  if (local === null || origin !== "source_reported" || (precision !== "minute" && precision !== "second")) return null;
  if (local.slice(0, 10) !== date) return null;
  return /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/u.exec(local)?.[1] ?? null;
}

/**
 * A row's reported time: `shown` is the list's `HH:mm`, and `at` the same
 * instant as pairing compares it (ADR 0170). A time the list does not show
 * has nothing to compare either.
 */
type RowTime = Readonly<{ shown: string | null; at: CashFlowTransferTime }>;

const NO_TIME: RowTime = Object.freeze({ shown: null, at: null });

/** Each current revision's reported time on the row's financial `date`, by transaction id. */
async function rowTimes(
  reader: PGliteSpendingReader,
  transactions: readonly Readonly<{ transaction: CanonicalSpendingTransaction; date: string }>[],
): Promise<ReadonlyMap<string, RowTime>> {
  const rowOf = new Map(transactions.map((entry) => [entry.transaction.revisionId, entry]));
  const found = await byChunk<{ revision_id: unknown; local: unknown; precision: unknown; origin: unknown; utc: unknown }>(reader, [...rowOf.keys()], (placeholders) =>
    `SELECT revision_id, transaction_date_time_local AS local, time_precision AS precision, time_origin AS origin,
            utc_instant_utc_us::text AS utc
       FROM transaction_revisions WHERE revision_id IN (${placeholders})`);
  const times = new Map<string, RowTime>();
  for (const row of found) {
    const entry = rowOf.get(idString(row.revision_id, "Transaction revision"));
    if (!entry) continue;
    const shown = reportedTime(String(row.local), String(row.precision), String(row.origin), entry.date);
    times.set(entry.transaction.transactionId, shown === null ? NO_TIME : { shown, at: { utcMicros: BigInt(String(row.utc)) } });
  }
  return times;
}

export function lastFour(accountNumber: string | null): string | null {
  const digits = (accountNumber ?? "").replace(/\D/gu, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

type CanonicalFacts = Readonly<{
  counterparty: string | null;
  note: string | null;
  userNote: boolean;
  /** The confirmed Spending link event the transaction belongs to, when it is linked. */
  linkEventId: string | null;
  /** Whether Spending lists the row's purchase id as a purchase record, so a category written here shows there. */
  spendingPurchase: boolean;
  rejections: readonly MatchKind[];
}>;

/** The counterparty display and note of each current transaction revision. */
async function canonicalFacts(
  reader: PGliteSpendingReader,
  knowledgeAt: number,
  transactions: readonly CanonicalSpendingTransaction[],
): Promise<ReadonlyMap<string, CanonicalFacts>> {
  const ids = transactions.map((transaction) => transaction.transactionId);
  const counterparties = await byChunk<{ transaction_id: unknown; value_text: unknown }>(reader, ids, (placeholders) =>
    `SELECT transaction_id, value_text FROM current_transaction_enrichment
      WHERE field_name = 'counterparty_display' AND transaction_id IN (${placeholders})`);
  const notes = await byChunk<{ transaction_id: unknown; value_text: unknown; origin: unknown }>(reader, ids, (placeholders) =>
    `SELECT transaction_id, value_text, origin FROM current_transaction_fields
      WHERE field_name = 'note' AND transaction_id IN (${placeholders})`);
  // A Spending link makes a `link:` record only while its invoice is active, as the Purchase report composes it.
  const links = await byChunk<{ transaction_id: unknown; confirmed_event_id: unknown; invoice_state: unknown }>(reader, ids, (placeholders) =>
    `SELECT link.transaction_id, link.confirmed_event_id,
            (SELECT revision.state FROM einvoice_invoice_revisions revision
              WHERE revision.invoice_id = link.invoice_id
              ORDER BY revision.revision_number DESC, revision.revision_id DESC LIMIT 1) AS invoice_state
       FROM current_spending_dedup_links link WHERE link.transaction_id IN (${placeholders})`);
  const userNotes = new Set(notes.filter((row) => row.origin === "user").map((row) => idString(row.transaction_id, "Transaction")));
  const linkOf = new Map(links.filter((row) => row.invoice_state === "active")
    .map((row) => [idString(row.transaction_id, "Linked transaction"), idString(row.confirmed_event_id, "Spending link")]));
  const purchases = await spendingPurchaseIds(reader, knowledgeAt, transactions, new Set(linkOf.keys()));
  const rejections = await readMatchEvidenceRejections(reader, knowledgeAt, ids);
  const text = (found: readonly { transaction_id: unknown; value_text: unknown }[]) => new Map(found
    .filter((row) => typeof row.value_text === "string" && row.value_text.trim() !== "")
    .map((row) => [idString(row.transaction_id, "Transaction"), (row.value_text as string).trim()]));
  const counterpartyOf = text(counterparties);
  const noteOf = text(notes);
  return new Map(ids.map((id) => [id, {
    counterparty: counterpartyOf.get(id) ?? null,
    note: noteOf.get(id) ?? null,
    userNote: userNotes.has(id) && noteOf.has(id),
    linkEventId: linkOf.get(id) ?? null,
    spendingPurchase: purchases.has(id),
    rejections: rejections.get(id) ?? [],
  }]));
}

/**
 * The rows among `transactions` that Spending's Purchase report lists as a
 * purchase, linked or bank-only: every row Spending includes, less a
 * recognized refund on a bank-only row, which is a `refund:` record with no
 * category. A row linked to an active invoice keeps its linked record even
 * with a refund. Read from the inclusion the fact read already decided, so no
 * Purchase record is built.
 */
async function spendingPurchaseIds(
  reader: PGliteSpendingReader,
  knowledgeAt: number,
  transactions: readonly CanonicalSpendingTransaction[],
  linked: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const included = transactions.filter((transaction) => transaction.inclusion === "included").map((transaction) => transaction.transactionId);
  // A recognized refund stands in for the bank-only outflow it names, so that outflow has no purchase record.
  const refunds = await spendingRefunds(reader, knowledgeAt, included.filter((id) => !linked.has(id)));
  return new Set(included.filter((id) => linked.has(id) || !refunds.has(id)));
}

/** Category applicability is all or nothing per Kind, so one registered code decides it. */
function categorizable(kind: string | null): boolean {
  return kind !== null && isCategoryApplicable("dining", kind);
}

function transactionAccount(transaction: CanonicalSpendingTransaction): CashFlowAccount {
  return {
    id: transaction.accountId,
    source: "canonical",
    institutionKey: transaction.institutionKey,
    stream: transaction.stream,
    mask: lastFour(transaction.accountNumber),
    name: null,
  };
}

function canonicalDetails(
  transaction: CanonicalSpendingTransaction,
  time: RowTime,
  facts: CanonicalFacts | undefined,
  exclusion: CashFlowExclusion | null,
): CashFlowTransactionDetails {
  return {
    description: transaction.description?.trim() || null,
    counterparty: facts?.counterparty ?? null,
    note: facts?.note ?? null,
    time: time.shown,
    account: transactionAccount(transaction),
    exclusion,
    edit: {
      purchaseId: facts?.linkEventId ? `link:${facts.linkEventId}` : `transaction:${transaction.transactionId}`,
      categorizable: categorizable(transaction.kind),
      spendingPurchase: facts?.spendingPurchase ?? false,
      categorization: rowCategorization(transaction.categorization),
      userNote: facts?.userNote ?? false,
      tags: transaction.tags.map((tag) => ({ tagId: tag.tagId, label: tag.label })),
      rejections: facts?.rejections ?? [],
    },
  };
}

function rowCategorization(categorization: CanonicalSpendingCategorization): CashFlowRowCategorization {
  if (categorization.mode === "single" && categorization.categoryCode && categorization.origin)
    return { mode: "single", origin: categorization.origin, categoryCode: categorization.categoryCode };
  if (categorization.mode === "allocated" && categorization.components)
    return {
      mode: "allocated",
      components: categorization.components.map((component) => ({ categoryCode: component.categoryCode, amount: normalizeExact(component) })),
    };
  return { mode: "absent" };
}

/** A canonical row, the effective date the period filter reads, its reported time, and the fact row its list details come from. */
type DatedCashFlowTransaction = CashFlowTransaction & Readonly<{
  exchangeLabel: boolean;
  effectiveOn: string;
  time: RowTime;
  spending: CanonicalSpendingTransaction;
  kindSource: KindSource | null;
  exclusion: OwnExclusion;
}>;

const linkedSide = (side: DatedCashFlowTransaction): LinkedSide => ({ ...side, stream: side.spending.stream });

async function canonicalTransactions(
  reader: PGliteSpendingReader,
  knowledgeAt: number,
  request: CashFlowRequest | Readonly<{ transactionIds: readonly string[] }>,
): Promise<DatedCashFlowTransaction[]> {
  const report = await querySpendingReport(reader, "current", knowledgeAt, null, request);
  const counting = report.transactions.filter(counted);
  const sourceOf = await kindSources(reader, counting.map((transaction) => transaction.transactionId));
  const included = counting.map((transaction) => {
    const flowDirection = direction(transaction.direction);
    const amount = { ...absoluteExact(transaction.amount), currency: transaction.amount.currency };
    const evidence = sourceOf.get(transaction.transactionId)?.evidenceKind ?? null;
    return { transaction, flowDirection, amount, evidence, rule: cashFlowRule(transaction.kind, flowDirection, transaction.stream) };
  });
  const incomeOf = await readMaicoinCashFlowIncome(reader, included
    .filter((entry) => entry.flowDirection === "inflow" && INVESTMENT_ACCOUNT_STREAMS.has(entry.transaction.stream ?? ""))
    .map((entry) => entry.transaction.transactionId));
  const refundIds = included.filter((entry) => entry.rule.class === "refund").map((entry) => entry.transaction.transactionId);
  const originalOf = await refundOriginals(reader, refundIds);
  // A card inflow whose description names nothing is a refund by direction alone; only a relation or Spending's refund recognition proves it is one.
  const directionRefunds = included
    .filter((entry) => entry.rule.class === "refund" && entry.evidence === "direction" && !originalOf.has(entry.transaction.transactionId))
    .map((entry) => entry.transaction.transactionId);
  const recognized = await spendingRefunds(reader, knowledgeAt, directionRefunds);
  const unproven = new Set(directionRefunds.filter((id) => !recognized.has(id)));
  const originalIds = [...new Set([...originalOf.values()].filter((id): id is string => id !== null))];
  const originals = originalIds.length === 0
    ? new Map<string, CanonicalSpendingTransaction>()
    : new Map((await querySpendingReport(reader, "current", knowledgeAt, null, { transactionIds: originalIds }))
      .transactions.map((original) => [original.transactionId, original]));
  const dateOf = (transaction: CanonicalSpendingTransaction) => transaction.consumeDate ?? transaction.effectiveOn;
  const timeOf = await rowTimes(reader, included.map(({ transaction }) => ({ transaction, date: dateOf(transaction) })));
  return included.map(({ transaction, flowDirection, amount: booked, evidence, rule }) => {
    const income = incomeOf.get(transaction.transactionId);
    const amount = income?.value ?? booked;
    const own = sharesOf(transaction.categorization, amount);
    // Only a refund's own User Categorization outranks Relation-backed categorization.
    const originalId = rule.class === "refund" && transaction.categorization.origin !== "user"
      ? originalOf.get(transaction.transactionId) ?? undefined
      : undefined;
    const inherited = originalId === undefined ? null : inheritedShares(originals.get(originalId), amount);
    return {
      effectiveOn: transaction.effectiveOn,
      time: timeOf.get(transaction.transactionId) ?? NO_TIME,
      spending: transaction,
      transactionId: transaction.transactionId,
      source: "canonical" as const,
      accountId: transaction.accountId,
      date: dateOf(transaction),
      amount,
      direction: flowDirection,
      kind: canonicalCashFlowKind(transaction.kind, evidence),
      exchangeLabel: carriesCurrencyExchangeLabel(transaction.description),
      cashFlow: income ? (income.value ? { class: "inflow" as const, group: income.group } : { class: "unresolved" as const })
        : unproven.has(transaction.transactionId)
        ? { class: "unresolved" as const }
        : cashFlowClass(rule, amount, inherited ?? own ?? unclassified(amount), inherited ? originalId! : null),
      kindSource: sourceOf.get(transaction.transactionId) ?? null,
      exclusion: income ? (income.value ? null : { cause: "income-unvalued" as const })
        : unproven.has(transaction.transactionId)
        ? { cause: "unproven-refund" as const }
        : ruleExclusion(rule, transaction.kind, flowDirection, transaction.stream),
    };
  });
}

/** Why a Kind rule leaves a row out, or null when the rule counts it. */
function ruleExclusion(rule: CashFlowRule, kind: string | null, flowDirection: "inflow" | "outflow", stream: string | null): OwnExclusion {
  if (rule.class === "not_counted")
    return stream !== null && INVESTMENT_ACCOUNT_STREAMS.has(stream) ? { cause: "investment-account" } : { cause: "kind" };
  if (rule.class !== "unresolved") return null;
  const opposite = flowDirection === "inflow" ? "outflow" : "inflow";
  return cashFlowRule(kind, opposite, stream).class === "unresolved" ? { cause: "kind-undecided" } : { cause: "kind-against-direction" };
}

type ManualRow = Readonly<{
  transaction_id: string; account_id: string; occurred_on: string; amount: string; currency: string;
  kind: "purchase" | "receipt" | "transfer"; personal_category: string | null; direction: "out" | "in" | null;
  note: string | null; account_name: string;
}>;

/**
 * A Manual Account's Kind is what the person entered, so it is never a
 * producer fallback. A Manual Account transfer names its counterpart account,
 * so it counts as `transfer.internal`.
 */
async function manualTransactions(reader: PGliteSpendingReader, request: CashFlowRequest): Promise<Omit<CashFlowReportTransaction, "transferLinkId">[]> {
  const result = await reader.query<ManualRow>(
    `SELECT tx.transaction_id, tx.account_id, tx.occurred_on, tx.amount, account.currency,
            tx.kind, tx.personal_category, tx.direction, tx.note, account.name AS account_name
       FROM manual_transactions tx
       JOIN manual_assets account ON account.asset_id = tx.account_id
      WHERE tx.occurred_on BETWEEN $1 AND $2`,
    [request.startDate, request.endDate],
  );
  return result.rows.map((row) => {
    const flowDirection = row.kind === "purchase" || row.direction === "out" ? "outflow" : "inflow";
    const amount = { ...exactFromManualAmount(row.amount), currency: row.currency };
    const category = isPersonalCategoryCode(row.personal_category) ? row.personal_category : null;
    const rule = cashFlowRule(row.kind === "transfer" ? "transfer.internal" : row.kind, flowDirection);
    // A Manual Account's only Kind that Cash flow leaves out is the transfer the person entered.
    const exclusion = ruleExclusion(rule, row.kind, flowDirection, null);
    return {
      transactionId: row.transaction_id,
      source: "manual" as const,
      accountId: row.account_id,
      date: row.occurred_on,
      amount,
      direction: flowDirection,
      kind: { code: row.kind, basis: "evidence" as const },
      exchangeLabel: false,
      cashFlow: cashFlowClass(rule, amount, [categoryShare(category, amount)], null),
      details: {
        description: null,
        counterparty: null,
        note: row.note?.trim() || null,
        time: null,
        account: { id: row.account_id, source: "manual" as const, institutionKey: null, stream: null, mask: null, name: row.account_name },
        edit: null,
        exclusion: exclusion?.cause === "kind" ? { cause: "manual-transfer" as const } : exclusion,
      },
    };
  });
}

const FIRST_DATE = "0001-01-01";
const LAST_DATE = "9999-12-31";

/** `date` moved by `days`, held within the four-digit years an ISO date can name. */
export function shiftDate(date: string, days: number): string {
  const shifted = new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000);
  const year = shifted.getUTCFullYear();
  if (year < 1) return FIRST_DATE;
  if (year > 9999) return LAST_DATE;
  return shifted.toISOString().slice(0, 10);
}

/** The current stored links with a side among `transactionIds`, whichever side it is, valid or not. */
export async function readStoredCashFlowTransferLinks(reader: PGliteSpendingReader, transactionIds: readonly string[]): Promise<StoredCashFlowTransferLink[]> {
  type LinkRow = { outflow_transaction_id: unknown; inflow_transaction_id: unknown; event_id: unknown; link_origin: unknown; commit_sequence: unknown };
  const sql = (column: string) => (placeholders: string) =>
    `SELECT link.outflow_transaction_id, link.inflow_transaction_id, event.event_id, event.link_origin, commit_row.commit_sequence
       FROM current_cash_flow_transfer_links link
       JOIN cash_flow_transfer_decision_events event ON event.event_id = link.confirmed_event_id
       JOIN canonical_commits commit_row ON commit_row.commit_id = event.commit_id
      WHERE link.${column} IN (${placeholders})`;
  const found = [
    ...await byChunk<LinkRow>(reader, transactionIds, sql("outflow_transaction_id")),
    ...await byChunk<LinkRow>(reader, transactionIds, sql("inflow_transaction_id")),
  ];
  const links = new Map<string, StoredCashFlowTransferLink>();
  for (const row of found) {
    const origin = row.link_origin;
    if (origin !== "confirmed" && origin !== "manual") throw new Error(`Stored Cash-flow transfer link origin ${String(origin)} is not supported.`);
    const eventId = idString(row.event_id, "Transfer decision");
    links.set(eventId, {
      outflowTransactionId: idString(row.outflow_transaction_id, "Transfer outflow"),
      inflowTransactionId: idString(row.inflow_transaction_id, "Transfer inflow"),
      origin: { kind: origin, eventId, decidedAtKnowledge: Number(row.commit_sequence) },
    });
  }
  return [...links.values()];
}

/** Every decided pair whose outflow is among `transactionIds`; a denial is final. */
async function transferHistory(reader: PGliteSpendingReader, transactionIds: readonly string[]): Promise<Map<string, CashFlowTransferPairHistory>> {
  const found = await byChunk<{ outflow_transaction_id: unknown; inflow_transaction_id: unknown; denied: unknown }>(reader, transactionIds, (placeholders) =>
    `SELECT outflow_transaction_id, inflow_transaction_id, BOOL_OR(event_kind = 'denied') AS denied
       FROM cash_flow_transfer_decision_events
      WHERE outflow_transaction_id IN (${placeholders})
      GROUP BY outflow_transaction_id, inflow_transaction_id`);
  return new Map(found.map((row) => [
    `${idString(row.outflow_transaction_id, "Transfer outflow")}/${idString(row.inflow_transaction_id, "Transfer inflow")}`,
    row.denied === true ? "denied" as const : "decided" as const,
  ]));
}

export type CashFlowTransferRead = Readonly<{
  /** Every canonical row the pairing read, by transaction id. */
  sides: ReadonlyMap<string, DatedCashFlowTransaction>;
  /** The rows the read was asked about: those dated in the range, or the pair's sides that Cash flow counts. */
  focus: readonly DatedCashFlowTransaction[];
  pairing: CashFlowTransferPairing;
  history: ReadonlyMap<string, CashFlowTransferPairHistory>;
}>;

/** Hydrate canonical rows by id, one bounded read per chunk. */
async function canonicalTransactionsById(reader: PGliteSpendingReader, knowledgeAt: number, ids: readonly string[]): Promise<DatedCashFlowTransaction[]> {
  const found: DatedCashFlowTransaction[] = [];
  for (let start = 0; start < ids.length; start += 2_048)
    found.push(...await canonicalTransactions(reader, knowledgeAt, { transactionIds: ids.slice(start, start + 2_048) }));
  return found;
}

/**
 * Pair transfers around the rows dated in a range, or around the two sides of
 * one pair. The Cash flow page and every transfer decision read through here,
 * so both see the same counterparts. Pairing compares each row's financial
 * date, `date`, so the counterparts load by that date too. Whether a row is
 * linked by evidence depends on its counterparts' counterparts, so rows two
 * windows beyond the focus are read, and so is the far side of every stored
 * link. A link by reported time can hang on a longer chain of competing
 * pairs; this read does not follow it, which can only change which pair at
 * the edge shows as one transfer, never a total.
 */
export async function readPGliteCashFlowTransfers(
  reader: PGliteSpendingReader,
  knowledgeAt: number,
  scope: CashFlowRequest | CashFlowTransferPair,
): Promise<CashFlowTransferRead> {
  const focus = "startDate" in scope
    ? await canonicalTransactions(reader, knowledgeAt, scope)
    : await canonicalTransactionsById(reader, knowledgeAt, [scope.outflowTransactionId, scope.inflowTransactionId]);
  const sides = new Map(focus.map((side) => [side.transactionId, side]));
  if (focus.length > 0) {
    const dates = focus.map((side) => side.date).sort();
    const reach = 2 * CASH_FLOW_TRANSFER_WINDOW_DAYS;
    const from = shiftDate(dates[0]!, -reach);
    const through = shiftDate(dates.at(-1)!, reach);
    const nearby = (await currentTransactionIdsByFinancialDate(reader, from, through)).filter((id) => !sides.has(id));
    for (const side of await canonicalTransactionsById(reader, knowledgeAt, nearby))
      if (side.date >= from && side.date <= through) sides.set(side.transactionId, side);
  }
  const stored = await readStoredCashFlowTransferLinks(reader, [...sides.keys()]);
  const farSides = [...new Set(stored.flatMap((link) => [link.outflowTransactionId, link.inflowTransactionId]))].filter((id) => !sides.has(id));
  for (const side of await canonicalTransactionsById(reader, knowledgeAt, farSides)) sides.set(side.transactionId, side);
  const history = await transferHistory(reader, [...sides.keys()]);
  const pairingSides = [...sides.values()].map((side) => ({
    ...side, institutionKey: side.spending.institutionKey, stream: side.spending.stream, reportedAt: side.time.at,
  }));
  return { sides, focus, pairing: pairCashFlowTransfers(pairingSides, stored, history), history };
}

/** A current link that applies to a row: its id, the row's counterpart, and how the link was made. */
type AppliedLink = Readonly<{ linkId: string; counterpart: string; origin: CashFlowTransferLink["origin"]["kind"] }>;

/** The rows whose own Kind leaves them out, whose evidence the detail names. */
const kindExcluded = (rows: readonly DatedCashFlowTransaction[]) => rows.filter((side) => side.exclusion?.cause === "kind");

/**
 * A canonical row as a list shows it: its class once its current link
 * applies, and its details. `evidence` is null for a read without details,
 * whose rows then name no exclusion.
 */
function presentedRow(
  { effectiveOn: _effectiveOn, spending, time, kindSource: _kindSource, exclusion: own, ...side }: DatedCashFlowTransaction,
  link: AppliedLink | undefined,
  sides: ReadonlyMap<string, DatedCashFlowTransaction>,
  facts: CanonicalFacts | undefined,
  evidence: ReadonlyMap<string, KindEvidence> | null,
): CashFlowReportTransaction {
  const counterpart = link ? sides.get(link.counterpart) : undefined;
  const linked = counterpart ? linkedCashFlow({ ...side, stream: spending.stream }, linkedSide(counterpart)) : null;
  const cashFlow = linked?.cashFlow ?? side.cashFlow;
  const applied = link && counterpart ? { origin: link.origin, counterpart: transactionAccount(counterpart.spending) } : null;
  const exclusion = evidence === null ? null : rowExclusion(own, cashFlow, applied, evidence.get(side.transactionId));
  return {
    ...side,
    details: canonicalDetails(spending, time, facts, exclusion),
    cashFlow,
    transferLinkId: linked?.paired ? link!.linkId : null,
  };
}

/** A row a search reads outside one period; `periodDate` is the date the period filter compares. */
export type CashFlowSearchRow = Omit<CashFlowReportTransaction, "transferLinkId"> & Readonly<{
  periodDate: string;
  /**
   * The row's stored link when it applies and is a pair. Evidence links are not read: they
   * join only internal-transfer Kinds and never change a row's class.
   */
  transferLinkId: string | null;
}>;

/**
 * Classify the canonical rows `transactionIds` names, in every period, the way
 * a period read classifies them, plus every Manual Account row. A stored link
 * applies or not by its two sides alone, so only the counterparts of those
 * links are read, never the rows around them.
 */
export async function readPGliteCashFlowSearchRows(
  reader: PGliteSpendingReader,
  knowledgeAt: number,
  transactionIds: readonly string[],
): Promise<CashFlowSearchRow[]> {
  const stored = await readStoredCashFlowTransferLinks(reader, transactionIds);
  const wanted = new Set(transactionIds);
  const sideIds = [...new Set([...transactionIds, ...stored.flatMap((link) => [link.outflowTransactionId, link.inflowTransactionId])])];
  const sides = new Map((await canonicalTransactionsById(reader, knowledgeAt, sideIds)).map((side) => [side.transactionId, side]));
  const linkOf = new Map<string, AppliedLink>();
  for (const link of stored) {
    if (cashFlowTransferSuspension(link, sides) !== null) continue;
    const linkId = transferLinkId(link);
    linkOf.set(link.outflowTransactionId, { linkId, counterpart: link.inflowTransactionId, origin: link.origin.kind });
    linkOf.set(link.inflowTransactionId, { linkId, counterpart: link.outflowTransactionId, origin: link.origin.kind });
  }
  const focus = [...sides.values()].filter((side) => wanted.has(side.transactionId));
  const factsOf = await canonicalFacts(reader, knowledgeAt, focus.map((side) => side.spending));
  const evidenceOf = await readKindEvidence(reader, kindExcluded(focus));
  const canonical = focus.map((side): CashFlowSearchRow => ({
    ...presentedRow(side, linkOf.get(side.transactionId), sides, factsOf.get(side.transactionId), evidenceOf),
    periodDate: side.effectiveOn,
  }));
  const manual = (await manualTransactions(reader, { startDate: FIRST_DATE, endDate: LAST_DATE }))
    .map((row) => ({ ...row, periodDate: row.date, transferLinkId: null }));
  return [...canonical, ...manual];
}

/**
 * Classify every transaction dated from `startDate` through `endDate`, both
 * inclusive. `details: false` is for a caller that reads only the totals: the
 * rows then carry no counterparty, note or Spending purchase facts.
 */
export async function readPGliteCashFlow(
  reader: PGliteSpendingReader,
  request: CashFlowRequest,
  options: Readonly<{ details?: boolean }> = {},
): Promise<CashFlowReport> {
  const { startDate, endDate } = request;
  if (!ISO_DATE.test(startDate) || !ISO_DATE.test(endDate) || startDate > endDate)
    throw new Error("Cash flow needs an ISO start date on or before its end date.");
  const knowledgeAt = await readKnowledgePoint(reader);
  const { sides, focus, pairing, history } = await readPGliteCashFlowTransfers(reader, knowledgeAt, request);
  const shown = new Set(focus.map((side) => side.transactionId));
  const touches = (pair: CashFlowTransferPair) => shown.has(pair.outflowTransactionId) || shown.has(pair.inflowTransactionId);
  const transfers = {
    links: pairing.links.filter(touches),
    suspended: pairing.suspended.filter(touches),
    candidates: pairing.candidates.filter(touches),
  };
  const linkOf = new Map<string, AppliedLink>(transfers.links.flatMap((link) => [
    [link.outflowTransactionId, { linkId: link.linkId, counterpart: link.inflowTransactionId, origin: link.origin.kind }],
    [link.inflowTransactionId, { linkId: link.linkId, counterpart: link.outflowTransactionId, origin: link.origin.kind }],
  ] as const));
  const sideIds = [...new Set([...transfers.links, ...transfers.suspended, ...transfers.candidates]
    .flatMap((pair) => [pair.outflowTransactionId, pair.inflowTransactionId]))].filter((id) => sides.has(id));
  const farSides = sideIds.filter((id) => !shown.has(id)).map((id) => sides.get(id)!);
  // Only the rows in the range and the transfer sides are shown, so only they read their details.
  const detailed = options.details === false ? [] : [...focus, ...farSides];
  const factsOf = options.details === false
    ? new Map<string, CanonicalFacts>()
    : await canonicalFacts(reader, knowledgeAt, detailed.map((side) => side.spending));
  const evidenceOf = options.details === false ? null : await readKindEvidence(reader, kindExcluded(detailed));
  const listRow = (side: DatedCashFlowTransaction): CashFlowReportTransaction =>
    presentedRow(side, linkOf.get(side.transactionId), sides, factsOf.get(side.transactionId), evidenceOf);
  const canonical = focus.map(listRow);
  const transferSides = sideIds.map((id) => {
    const side = sides.get(id)!;
    return { ...listRow(side), ownCashFlow: side.cashFlow };
  });
  const deniedPairs = [...history]
    .filter(([linkId, decided]) => {
      const [outflowTransactionId = "", inflowTransactionId = ""] = linkId.split("/");
      return decided === "denied" && touches({ outflowTransactionId, inflowTransactionId });
    })
    .map(([linkId]) => linkId)
    .sort();
  const manual = (await manualTransactions(reader, request)).map((row) => ({ ...row, transferLinkId: null }));
  const transactions = [...canonical, ...manual]
    .sort((left, right) => left.date.localeCompare(right.date) || left.transactionId.localeCompare(right.transactionId));
  return {
    policy: CASH_FLOW_INCLUSION_POLICY, knowledgeAt, startDate, endDate, transactions, totals: cashFlowTotals(transactions),
    transfers, transferSides, deniedPairs,
  };
}
