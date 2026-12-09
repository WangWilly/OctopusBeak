import {
  ACCOUNT_EVENT_KIND_ENRICHMENT_CONTRACT_VERSION,
  ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID,
  ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION,
  ACCOUNT_EVENT_KIND_ENRICHMENT_ROUTE_SCOPES,
  ACCOUNT_EVENT_KINDS,
  type AccountEventEvidenceKind,
  BANK_TRANSACTION_KIND_ENRICHMENT_CONTRACT_VERSION,
  BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
  BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION,
  BANK_TRANSACTION_KIND_ENRICHMENT_ROUTE_SCOPES,
  bankKindEnrichmentRouteId,
  CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
  CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
  CATHAY_KIND_ENRICHMENT_ROUTE_ID,
  CREDIT_CARD_DIRECTION_ENRICHMENT_CONTRACT_VERSION,
  CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
  CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
  KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION,
  KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND,
  KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
  KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  KIND_CATEGORY_ENRICHMENT_ROUTE_ID,
  KIND_DERIVED_CATEGORIES,
  OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND,
  OWN_ACCOUNT_NUMBER_EVIDENCE_KIND,
  PREVIEW_CREDIT_CARD_STATEMENT_EVIDENCE_KIND,
} from "../canonical/transaction-taxonomy.ts";
import { classifyBankTransactionKind, classifyCreditCardInflowKind, classifyCreditCardOutflowKind } from "../canonical/transaction-kind-classifier.ts";
import { classifyCathayDescription } from "../canonical/cathay-description-classifier.ts";
import type { MemoAccountReferenceContractVersion } from "../canonical/memo-account-reference.ts";

export type PGliteProjectionTransaction = Readonly<{
  transactionId: string;
  sourceRecordId: string;
  direction: "inflow" | "outflow";
  amountCoefficient: string;
  amountScale: number;
  currency: string;
  effectiveOn: string;
  description: string | null;
  sourcePayload: string | null;
  integrationNamespace: string;
  stream: string;
  /** The Institution that maintains the account; an Intermediary source's account names the bank, not the source. */
  institutionKey: string;
  sourceConnectionKey: string;
  identityEpoch: string;
  /** The investment action or loan event kind its source recorded, when it recorded one. */
  accountEvent?: PGliteAccountEvent | null;
}>;

export type PGliteAccountEvent =
  | Readonly<{ evidenceKind: "investment-event"; value: keyof (typeof ACCOUNT_EVENT_KINDS)["investment-event"] }>
  | Readonly<{ evidenceKind: "loan-event"; value: keyof (typeof ACCOUNT_EVENT_KINDS)["loan-event"] }>;

export type PGliteProjectionRelations = Readonly<{
  investmentFundingDirection?: "inflow" | "outflow";
  activeLoanRepayment?: boolean;
  creditCardStatementFigure?: CreditCardStatementFigureMatch;
  ownAccountTransfer?: OwnAccountTransferMatch;
}>;

/**
 * The one Statement figure a deposit outflow's amount equals inside that
 * Statement's window (ADR 0171): a Credit Card Billing Statement from its issue
 * date, or a visible Preview card statement from its closing date or cycle end.
 */
export type CreditCardStatementFigureMatch =
  | Readonly<{ origin: "canonical"; revisionId: string; figure: StatementFigureName }>
  | Readonly<{ origin: "preview"; previewAccountId: string; statementKey: string; figure: StatementFigureName }>;

export type StatementFigureName = "total" | "minimum";

/**
 * What each origin's match records as the Kind's evidence. A Preview match
 * also extends the rule lineage, so a refresh rewrites a Kind whose evidence
 * moved between a canonical and a Preview statement.
 */
export const STATEMENT_FIGURE_EVIDENCE = {
  canonical: {
    evidenceKind: "credit-card-statement-relation",
    sourceFields: { total: "canonical_credit_card_statement_revision", minimum: "canonical_credit_card_statement_revision.minimum" },
    lineage: null,
  },
  preview: {
    evidenceKind: PREVIEW_CREDIT_CARD_STATEMENT_EVIDENCE_KIND,
    sourceFields: { total: "preview_credit_statement.amount", minimum: "preview_credit_statement.minimum" },
    lineage: "preview-credit-statement",
  },
} as const satisfies Record<CreditCardStatementFigureMatch["origin"], Readonly<{
  evidenceKind: string;
  sourceFields: Record<StatementFigureName, string>;
  lineage: string | null;
}>>;

/**
 * A complete account number in a deposit row's note that names another of the
 * person's deposit accounts, or the one row on that account that such a row
 * chose as its counterpart (ADR 0171).
 */
export type OwnAccountTransferMatch =
  | Readonly<{ evidence: typeof OWN_ACCOUNT_NUMBER_EVIDENCE_KIND; namedAccountId: string; contractVersion: MemoAccountReferenceContractVersion }>
  | Readonly<{ evidence: typeof OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND; namingTransactionId: string; contractVersion: MemoAccountReferenceContractVersion }>;

/** The Kinds a match may replace: the direction fallback and the weak transfer Kinds (ADR 0137). Null is a row no rule gave a Kind. */
const OWN_ACCOUNT_TRANSFER_REPLACEABLE: ReadonlySet<string | null> = new Set([null, "purchase", "receipt", "transfer", "transfer.external"]);

export type PGliteDerivedKind = Readonly<{
  value: string;
  outputState?: "supported" | "unsupported";
  evidenceKind:
    | "bank-rule"
    | "investment-relation"
    | "loan-relation"
    | (typeof STATEMENT_FIGURE_EVIDENCE)[CreditCardStatementFigureMatch["origin"]]["evidenceKind"]
    | OwnAccountTransferMatch["evidence"]
    | "direction"
    | AccountEventEvidenceKind;
  sourceField: string;
  sourceValue: string;
  contractVersion: string;
  producerId: string;
  producerVersion: string;
  ruleLineage: string;
  routeId: string;
}>;

const BANK_ROUTE_SCOPES: ReadonlySet<string> = new Set(BANK_TRANSACTION_KIND_ENRICHMENT_ROUTE_SCOPES);

function bankRoute(transaction: PGliteProjectionTransaction): {
  producerId: string;
  producerVersion: string;
  contractVersion: string;
  ruleLineage: string;
  routeId: string;
} | null {
  const scope = `${transaction.integrationNamespace}/${transaction.stream}`;
  if (scope === "cathay/domestic-deposit") {
    return {
      producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
      producerVersion: CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
      contractVersion: "cathay/domestic-deposit/v1",
      ruleLineage: `${BANK_TRANSACTION_KIND_ENRICHMENT_CONTRACT_VERSION}/cathay-classification`,
      routeId: CATHAY_KIND_ENRICHMENT_ROUTE_ID,
    };
  }
  if (!BANK_ROUTE_SCOPES.has(scope)) return null;
  return {
    producerId: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION,
    contractVersion: BANK_TRANSACTION_KIND_ENRICHMENT_CONTRACT_VERSION,
    ruleLineage: `${BANK_TRANSACTION_KIND_ENRICHMENT_CONTRACT_VERSION}/classification`,
    routeId: bankKindEnrichmentRouteId(scope),
  };
}

function creditCardRoute(transaction: PGliteProjectionTransaction): {
  producerId: string;
  producerVersion: string;
  contractVersion: string;
  ruleLineage: string;
  routeId: string;
} | null {
  if (transaction.stream !== "credit-card") return null;
  const supported = new Set(["yuanta", "esun", "fubon"]);
  if (!supported.has(transaction.integrationNamespace)) return null;
  return {
    producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
    producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
    contractVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_CONTRACT_VERSION,
    ruleLineage: `${CREDIT_CARD_DIRECTION_ENRICHMENT_CONTRACT_VERSION}/direction-fallback`,
    routeId: `${transaction.integrationNamespace}/credit-card/direction-enrichment/v1/kind`,
  };
}

const ACCOUNT_EVENT_SCOPES: ReadonlyMap<string, AccountEventEvidenceKind> = new Map(
  (Object.entries(ACCOUNT_EVENT_KIND_ENRICHMENT_ROUTE_SCOPES) as [AccountEventEvidenceKind, readonly string[]][])
    .flatMap(([evidenceKind, scopes]) => scopes.map((scope) => [scope, evidenceKind] as const)),
);

const ACCOUNT_EVENT_SOURCE_FIELDS: Readonly<Record<AccountEventEvidenceKind, string>> = {
  "investment-event": "investment_transactions.action",
  "loan-event": "loan_transaction_facts.event_kind",
};

/**
 * An investment or loan row's Kind, read from the event its source recorded
 * (ADR 0138). A row on such a stream without that event gets no Kind.
 */
function accountEventKind(transaction: PGliteProjectionTransaction): PGliteDerivedKind | null | undefined {
  const scope = `${transaction.integrationNamespace}/${transaction.stream}`;
  const evidenceKind = ACCOUNT_EVENT_SCOPES.get(scope);
  if (evidenceKind === undefined) return undefined;
  const event = transaction.accountEvent;
  if (!event || event.evidenceKind !== evidenceKind) return null;
  const kinds: Readonly<Record<string, string>> = ACCOUNT_EVENT_KINDS[evidenceKind];
  const value = kinds[event.value];
  if (value === undefined) return null;
  return {
    value,
    evidenceKind,
    sourceField: ACCOUNT_EVENT_SOURCE_FIELDS[evidenceKind],
    sourceValue: event.value,
    contractVersion: ACCOUNT_EVENT_KIND_ENRICHMENT_CONTRACT_VERSION,
    producerId: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION,
    ruleLineage: `${ACCOUNT_EVENT_KIND_ENRICHMENT_CONTRACT_VERSION}/${evidenceKind}`,
    routeId: `${scope}/event-kind-enrichment/v1/kind`,
  };
}

/** A deposit row's Kind from a relation the ledger holds, which outranks any reading of its description. */
function relationClassification(
  transaction: PGliteProjectionTransaction,
  relations: PGliteProjectionRelations,
): { value: string; evidenceKind: PGliteDerivedKind["evidenceKind"]; sourceField: string; sourceValue: string; lineage?: string | null } | null {
  if (relations.investmentFundingDirection) {
    return {
      value: relations.investmentFundingDirection === "outflow" ? "transfer.investment_contribution" : "transfer.investment_withdrawal",
      evidenceKind: "investment-relation",
      sourceField: "source_kind",
      sourceValue: relations.investmentFundingDirection,
    };
  }
  if (relations.activeLoanRepayment && transaction.direction === "outflow") {
    return { value: "payment.loan", evidenceKind: "loan-relation", sourceField: "source_kind", sourceValue: "active-loan-repayment-relation" };
  }
  const statement = relations.creditCardStatementFigure;
  if (statement) {
    const evidence = STATEMENT_FIGURE_EVIDENCE[statement.origin];
    return {
      value: "payment.credit_card",
      evidenceKind: evidence.evidenceKind,
      sourceField: evidence.sourceFields[statement.figure],
      // A preview account id is fixed-length hex, so the statement key after it is unambiguous.
      sourceValue: statement.origin === "canonical" ? statement.revisionId : `${statement.previewAccountId}/${statement.statementKey}`,
      lineage: evidence.lineage,
    };
  }
  return null;
}

/**
 * Pure PGlite-side classification.  It mirrors the canonical bank rule
 * contract while keeping the worker free of the SQLite projection runtime.
 */
export function derivePGliteTransactionKind(
  transaction: PGliteProjectionTransaction,
  relations: PGliteProjectionRelations = {},
): PGliteDerivedKind | null {
  const event = accountEventKind(transaction);
  if (event !== undefined) return event;
  const card = creditCardRoute(transaction);
  if (card) {
    const described = transaction.direction === "inflow"
      ? classifyCreditCardInflowKind(transaction.description)
      : classifyCreditCardOutflowKind(transaction.description);
    if (described)
      return {
        ...described,
        sourceValue: transaction.description ?? "",
        ...card,
        ruleLineage: `${card.contractVersion}/${transaction.direction}-description`,
      };
    return {
      value: transaction.direction === "outflow" ? "purchase" : "refund",
      evidenceKind: "direction",
      sourceField: "direction",
      sourceValue: transaction.direction,
      ...card,
    };
  }
  const route = bankRoute(transaction);
  if (!route) return null;
  const related = relationClassification(transaction, relations);
  if (related) {
    const { lineage, ...evidence } = related;
    return { ...evidence, ...route, ...(lineage ? { ruleLineage: `${route.contractVersion}/${lineage}` } : {}) };
  }
  const described = transaction.integrationNamespace === "cathay" && transaction.stream === "domestic-deposit"
    ? derivePGliteCathayDescriptionKind(transaction)
    : {
        ...classifyBankTransactionKind({
          direction: transaction.direction,
          description: transaction.description,
          sourcePayload: transaction.sourcePayload,
          institutionKey: transaction.institutionKey,
          stream: transaction.stream,
        }),
        sourceValue: transaction.description ?? transaction.sourcePayload ?? "",
        ...route,
      };
  const transfer = relations.ownAccountTransfer;
  if (!transfer || !OWN_ACCOUNT_TRANSFER_REPLACEABLE.has(described.outputState === "unsupported" ? null : described.value))
    return described;
  const named = transfer.evidence === "own-account-number";
  return {
    value: "transfer.internal",
    evidenceKind: transfer.evidence,
    sourceField: named ? "named_account_id" : "naming_transaction_id",
    sourceValue: named ? transfer.namedAccountId : transfer.namingTransactionId,
    ...route,
    ruleLineage: `${route.contractVersion}/${transfer.contractVersion}${named ? "" : "/counterpart"}`,
  };
}

/**
 * Cathay's description producer has a conservative unsupported state.  Keep
 * that state explicit so a source row with an unrecognised description does
 * not silently become a generic purchase/receipt in the worker projection.
 */
function derivePGliteCathayDescriptionKind(
  transaction: PGliteProjectionTransaction,
): PGliteDerivedKind {
  const classification = classifyCathayDescription(transaction.description, transaction.direction);
  const candidate = classification.candidates[0];
  return {
    value: candidate?.value ?? "",
    outputState: candidate ? "supported" : "unsupported",
    evidenceKind: "bank-rule",
    sourceField: "description",
    sourceValue: transaction.description ?? "",
    contractVersion: "cathay/domestic-deposit/v1",
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
    ruleLineage: "cathay/domestic-deposit/v1/description-taxonomy",
    routeId: CATHAY_KIND_ENRICHMENT_ROUTE_ID,
  };
}

export type PGliteDerivedCategory = Readonly<{
  value: string;
  evidenceKind: typeof KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND;
  sourceField: "kind";
  /** The Kind code the category was read from. */
  sourceValue: string;
  contractVersion: string;
  producerId: string;
  producerVersion: string;
  ruleLineage: string;
  routeId: string;
}>;

const KIND_CATEGORIES: ReadonlyMap<string, string> = new Map(Object.entries(KIND_DERIVED_CATEGORIES));

/**
 * The Personal Category a transaction's current Kind alone decides (ADR 0141),
 * or null when the Kind decides none. It reads nothing else about the row.
 */
export function derivePGliteKindCategory(kind: string | null): PGliteDerivedCategory | null {
  const value = kind === null ? undefined : KIND_CATEGORIES.get(kind);
  if (value === undefined || kind === null) return null;
  return {
    value,
    evidenceKind: KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND,
    sourceField: "kind",
    sourceValue: kind,
    contractVersion: KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION,
    producerId: KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
    producerVersion: KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
    ruleLineage: `${KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION}/${value}`,
    routeId: KIND_CATEGORY_ENRICHMENT_ROUTE_ID,
  };
}
