import { createHash } from "node:crypto";
import { PERSONAL_CATEGORY_CODES, type PersonalCategoryCode } from "./personal-category-codes.ts";

/**
 * The transaction taxonomy package is the only authoring source for the
 * published financial vocabulary.  SQLite stores a versioned copy of this
 * package for query and provenance purposes; it is never an authoring store.
 */

export const TRANSACTION_TAXONOMY_ID = "transaction-taxonomy" as const;
export const TRANSACTION_TAXONOMY_VERSION = "v1" as const;
export const TRANSACTION_TAXONOMY_LOCALES = ["en", "zh-Hant"] as const;
export const CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID =
  "cathay/domestic-deposit/automatic-enrichment" as const;
export const CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION = "v1" as const;
/**
 * The Cathay producer version its derived Kinds are written under. v1 wrote
 * match evidence that stores installed before ADR 0171 do not declare, and its
 * published rows only take inserts, so v2 declares every evidence kind and
 * takes over the Kind route (issue #601). Its other fields stay on v1.
 */
export const CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION = "v2" as const;
export const CATHAY_AUTOMATIC_ENRICHMENT_CONTRACT_VERSION =
  "cathay/domestic-deposit/v1" as const;
export const CATHAY_AUTOMATIC_ENRICHMENT_ROUTE_SCOPE =
  "cathay/domestic-deposit" as const;
/**
 * Credit-card sources currently expose a reliable transaction direction but
 * do not expose a provider taxonomy Kind.  This producer reads an inflow's
 * Kind from its source description when the description names one, and
 * otherwise records the versioned, traceable direction fallback used until a
 * source-specific Kind assertion is available.  Its routes are deliberately scoped to the three supported
 * credit-card streams instead of granting the producer global authority.
 */
export const CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID =
  "credit-card/direction-enrichment" as const;
export const CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION = "v1" as const;
export const CREDIT_CARD_DIRECTION_ENRICHMENT_CONTRACT_VERSION =
  "credit-card/direction/v1" as const;
export const CREDIT_CARD_DIRECTION_ENRICHMENT_EVIDENCE_KIND =
  "direction" as const;
export const CREDIT_CARD_DIRECTION_ENRICHMENT_ROUTE_SCOPES = [
  "yuanta/credit-card",
  "esun/credit-card",
  "fubon/credit-card",
] as const;

/**
 * Bank and foreign-currency deposit rows do not carry one provider-neutral
 * Kind field.  This producer applies the shared, versioned evidence rules
 * after source admission while retaining the source-record lineage used by
 * every derived assertion.
 */
export const BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID =
  "bank/deposit-kind-enrichment" as const;
/**
 * v4 wrote match evidence that stores installed before ADR 0171 do not
 * declare, and its published rows only take inserts, so v5 declares every
 * evidence kind and takes over v4's routes (issue #601). A store keeps v4's rows.
 */
export const BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION = "v5" as const;
export const BANK_TRANSACTION_KIND_ENRICHMENT_RETIRED_PRODUCER_VERSION = "v4" as const;
export const BANK_TRANSACTION_KIND_ENRICHMENT_CONTRACT_VERSION =
  "bank/deposit-kind/v4" as const;
export const BANK_TRANSACTION_KIND_ENRICHMENT_EVIDENCE_KINDS = [
  "bank-rule",
  "investment-relation",
  "loan-relation",
  "credit-card-statement-relation",
] as const;
/**
 * A complete account number in a deposit row's note that names another of the
 * person's deposit accounts, and the one row on that account the naming row
 * chose as its counterpart (ADR 0171). Both establish only transfer.internal.
 */
export const OWN_ACCOUNT_NUMBER_EVIDENCE_KIND = "own-account-number" as const;
export const OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND = "own-account-number-counterpart" as const;
/**
 * A visible Preview card statement's amount or minimum payment that a deposit
 * outflow equals inside its closing-to-due window (ADR 0171). It establishes
 * only payment.credit_card, and records that the evidence is Preview Financial Data.
 */
export const PREVIEW_CREDIT_CARD_STATEMENT_EVIDENCE_KIND = "preview-credit-card-statement-relation" as const;
/**
 * Investment and loan sources record what each row is as a structured event:
 * an investment action or a loan event kind. This producer reads the Kind from
 * that event, never from description text (ADR 0138). Its routes cover only the
 * investment and loan streams whose writers record those events.
 */
export const ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID =
  "account-event/kind-enrichment" as const;
export const ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION = "v1" as const;
export const ACCOUNT_EVENT_KIND_ENRICHMENT_CONTRACT_VERSION =
  "account-event/kind/v1" as const;
export const ACCOUNT_EVENT_KIND_ENRICHMENT_ROUTE_SCOPES = {
  "investment-event": [
    "yuanta-fund/investment",
    "yuanta-trade/investment",
    "maicoin/investment",
    "binance/investment",
  ],
  "loan-event": [
    "yuanta/loan",
    "fubon/loan",
  ],
} as const;
export type AccountEventEvidenceKind = keyof typeof ACCOUNT_EVENT_KIND_ENRICHMENT_ROUTE_SCOPES;
/** The Kind each structured event names; an event the table does not hold gets no Kind. */
export const ACCOUNT_EVENT_KINDS = {
  "investment-event": {
    buy: "investment.trade.buy",
    sell: "investment.trade.sell",
    corporate_action_in: "investment.corporate_action",
    corporate_action_out: "investment.corporate_action",
    dividend: "income.dividend",
  },
  "loan-event": {
    payment: "payment.loan",
    disbursement: "loan.disbursement",
    interest: "interest.charged",
    fee: "fee.loan",
  },
} as const;
/**
 * E-invoice items are the second categorization subject (ADR 0038).  The
 * producer reads one item's name first, then the invoice seller's tax ID,
 * then the seller name; a rule that does not match emits nothing.
 */
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_ID =
  "einvoice/item-category-enrichment" as const;
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_VERSION = "v1" as const;
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_RULE_LINEAGE =
  "einvoice/item-category-enrichment/v1" as const;
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_ROUTE_SCOPE =
  "einvoice/personal-invoices" as const;
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_ROUTE_ID =
  "einvoice/personal-invoices/item-category-enrichment/v1/category" as const;
export const EINVOICE_ITEM_CATEGORY_ENRICHMENT_EVIDENCE_KINDS = [
  "item-name",
  "seller-tax-id",
  "seller-name",
] as const;
export type EInvoiceItemCategoryEvidenceKind =
  (typeof EINVOICE_ITEM_CATEGORY_ENRICHMENT_EVIDENCE_KINDS)[number];
/**
 * A transaction's Personal Category read from its current Kind (ADR 0141):
 * interest charged and a bank, card or loan fee are interest and fees on
 * every stream, so the producer's one route is global. It reads nothing but
 * the Kind, and a person's categorization still wins.
 */
export const KIND_CATEGORY_ENRICHMENT_PRODUCER_ID =
  "kind/category-enrichment" as const;
export const KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION = "v1" as const;
export const KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION =
  "kind/category/v1" as const;
export const KIND_CATEGORY_ENRICHMENT_ROUTE_ID =
  "global/kind-category-enrichment/v1/category" as const;
export const KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND = "kind" as const;
/** The Kinds whose category the Kind alone decides. `fee.investment` is not here: an investment-account row never counts (ADR 0138). */
export const KIND_DERIVED_CATEGORIES = {
  "interest.charged": "interest_and_fees",
  "fee.bank": "interest_and_fees",
  "fee.card": "interest_and_fees",
  "fee.loan": "interest_and_fees",
} as const satisfies Partial<Record<TransactionKindCode, PersonalCategoryCode>>;
export const BANK_TRANSACTION_KIND_ENRICHMENT_ROUTE_SCOPES = [
  "cathay/foreign-currency-deposit",
  "yuanta/domestic-deposit",
  "yuanta/foreign-currency-deposit",
  "hncb/domestic-deposit",
  "sinopac/domestic-deposit",
  "sinopac/foreign-currency-deposit",
  "linebank/domestic-deposit",
  "fubon/domestic-deposit",
  "post/domestic-deposit",
  "ctbc/domestic-deposit",
  // TDCC settlement accounts, every currency on one stream; rules read the maintaining Institution.
  "tdcc/domestic-deposit",
] as const;
/**
 * Grouped counterparty output is a v23 extension contract.  It is kept
 * separate from the published Cathay v1 producer compatibility package so a
 * legacy single-role assertion keeps its original meaning.
 */
export const CATHAY_GROUPED_COUNTERPARTY_CONTRACT_VERSION =
  "cathay/domestic-deposit/counterparty-group/v1" as const;
export const CATHAY_GROUPED_COUNTERPARTY_ROLE_CODES = [
  "merchant",
  "marketplace",
  "payment_platform",
  "financial_institution",
] as const;
/** Read-only bridge for grouped rows written by the unreleased v22 facade. */
export const CATHAY_LEGACY_GROUPED_COUNTERPARTY_SOURCE_ROLE_CODES = [
  "merchant",
  "marketplace",
  "payment_platform",
  "financial_institution",
  "income_source",
  "government",
  "person",
] as const;
export const CATHAY_LEGACY_GROUPED_COUNTERPARTY_DERIVED_ROLE_CODES = [
  "merchant",
] as const;

export type TaxonomyDimension = "kind" | "category" | "counterparty_role";
export type TaxonomyOrigin = "source" | "derived" | "user";
export type EnrichmentField =
  | "kind"
  | "category"
  | "counterparty_role"
  | "counterparty_display";

export type TaxonomyDefinition = Readonly<{
  dimension: TaxonomyDimension;
  code: string;
  parentCode: string | null;
  definition: string;
  localizationKey: string;
  aggregationSafe: boolean;
}>;

export type TaxonomyApplicability = Readonly<{
  categoryCode: string;
  kindCode: string;
}>;

export type ProducerCompatibility = Readonly<{
  producerId: string;
  producerVersion: string;
  origin: Exclude<TaxonomyOrigin, "user">;
  field: EnrichmentField;
  outputCode: string | null;
  evidenceKinds: readonly string[];
}>;

export type AutomaticEnrichmentSubjectKind = "transaction" | "einvoice_item";

export type AutomaticEnrichmentRouteDefinition = Readonly<{
  routeId: string;
  subjectKind: AutomaticEnrichmentSubjectKind;
  field: EnrichmentField;
  scopeKind: "source_stream" | "global";
  scopeKey: string | null;
  producerId: string;
  producerVersion: string;
  originPolicy: "source_or_derived" | "source" | "derived";
  validFromCommitSequence: number;
}>;

export type TaxonomyFixture = Readonly<{
  id: string;
  field: EnrichmentField;
  origin: Exclude<TaxonomyOrigin, "user">;
  evidenceKind: string;
  input: Readonly<Record<string, unknown>>;
  expected: Readonly<Record<string, unknown>>;
}>;

export type TransactionTaxonomyPackage = Readonly<{
  packageId: typeof TRANSACTION_TAXONOMY_ID;
  version: typeof TRANSACTION_TAXONOMY_VERSION;
  status: "published";
  kinds: readonly TaxonomyDefinition[];
  categories: readonly TaxonomyDefinition[];
  counterpartyRoles: readonly TaxonomyDefinition[];
  localizations: Readonly<Record<string, Readonly<Record<string, string>>>>;
  applicability: readonly TaxonomyApplicability[];
  producerCompatibility: readonly ProducerCompatibility[];
  producerVersions: readonly Readonly<{
    producerId: string;
    producerVersion: string;
    confidenceThresholdBasisPoints: number;
  }>[];
  automaticRoutes: readonly AutomaticEnrichmentRouteDefinition[];
  fixtures: readonly TaxonomyFixture[];
}>;

export const TRANSACTION_KIND_CODES = [
  "purchase",
  "transfer",
  "transfer.internal",
  "transfer.external",
  "transfer.investment_contribution",
  "transfer.investment_withdrawal",
  "transfer.security_position",
  "payment",
  "payment.bill",
  "payment.credit_card",
  "payment.loan",
  "cash",
  "cash.deposit",
  "cash.withdrawal",
  "income",
  "income.employment",
  "income.employment.salary",
  "income.employment.bonus",
  "income.business",
  "income.pension",
  "income.government_benefit",
  "income.rental",
  "income.reward",
  "income.dividend",
  "income.investment_distribution",
  "fee",
  "fee.bank",
  "fee.card",
  "fee.loan",
  "fee.investment",
  "interest",
  "interest.earned",
  "interest.charged",
  "tax",
  "tax.payment",
  "tax.refund",
  "tax.withholding",
  "refund",
  "reversal",
  "adjustment",
  "receipt",
  "loan",
  "loan.disbursement",
  "investment",
  "investment.trade",
  "investment.trade.buy",
  "investment.trade.sell",
  "investment.trade.sell_short",
  "investment.trade.buy_to_cover",
  "investment.trade.reinvestment",
  "investment.corporate_action",
  "investment.corporate_action.split",
  "investment.corporate_action.merger",
  "investment.corporate_action.spin_off",
  "investment.corporate_action.exercise",
  "investment.corporate_action.assignment",
  "investment.corporate_action.expiration",
] as const;

export type TransactionKindCode = (typeof TRANSACTION_KIND_CODES)[number];

const CATEGORY_CODES = PERSONAL_CATEGORY_CODES;

const COUNTERPARTY_ROLE_CODES = [
  "merchant",
  "marketplace",
  "payment_platform",
  "financial_institution",
  "income_source",
  "government",
  "person",
] as const;

function humanLabel(code: string): string {
  return code
    .replaceAll(".", " / ")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

const KIND_SEMANTICS: Readonly<Record<string, string>> = {
  purchase: "A purchase of goods or services.",
  transfer: "A movement of value between financial accounts or parties.",
  "transfer.internal": "A transfer between accounts in the same ownership scope.",
  "transfer.external": "A transfer to or from an external party.",
  "transfer.investment_contribution": "A transfer funding an investment account.",
  "transfer.investment_withdrawal": "A transfer withdrawing funds from an investment account.",
  "transfer.security_position": "A transfer of a security position without a cash purchase or sale.",
  payment: "A payment made to settle an obligation.",
  "payment.bill": "A payment settling a utility or other bill.",
  "payment.credit_card": "A payment settling a credit card balance.",
  "payment.loan": "A payment settling a loan obligation.",
  cash: "A cash movement whose economic purpose is not otherwise specified.",
  "cash.deposit": "Cash deposited into an account.",
  "cash.withdrawal": "Cash withdrawn from an account.",
  income: "Value received as income.",
  "income.employment": "Income received from employment.",
  "income.employment.salary": "Regular salary received from employment.",
  "income.employment.bonus": "A bonus received from employment.",
  "income.business": "Income received from business activity.",
  "income.pension": "Income received from a pension.",
  "income.government_benefit": "Income received as a government benefit.",
  "income.rental": "Income received from renting property.",
  "income.reward": "Income received as a reward or rebate.",
  "income.dividend": "A dividend received from an investment.",
  "income.investment_distribution": "A distribution received from an investment.",
  fee: "A fee charged for a financial service.",
  "fee.bank": "A fee charged by a bank.",
  "fee.card": "A fee charged for a card service.",
  "fee.loan": "A fee charged for a loan service.",
  "fee.investment": "A fee charged for an investment service.",
  interest: "An interest amount applied to an account.",
  "interest.earned": "Interest earned by the account holder.",
  "interest.charged": "Interest charged to the account holder.",
  tax: "A tax-related movement.",
  "tax.payment": "A payment made for tax.",
  "tax.refund": "A refund received for tax.",
  "tax.withholding": "Tax withheld from a payment or income.",
  refund: "A refund received for an earlier purchase or payment.",
  reversal: "A movement that reverses an earlier movement.",
  adjustment: "An accounting adjustment without a more specific economic kind.",
  receipt: "A receipt whose economic source is not yet specified as income, refund, or transfer.",
  loan: "A movement associated with lending.",
  "loan.disbursement": "Loan principal disbursed to the borrower.",
  investment: "A movement associated with an investment position.",
  "investment.trade": "A trade involving an investment security.",
  "investment.trade.buy": "A purchase of an investment security.",
  "investment.trade.sell": "A sale of an investment security.",
  "investment.trade.sell_short": "A short sale of an investment security.",
  "investment.trade.buy_to_cover": "A purchase covering a short position.",
  "investment.trade.reinvestment": "A distribution automatically reinvested.",
  "investment.corporate_action": "A corporate action affecting an investment position.",
  "investment.corporate_action.split": "A security split corporate action.",
  "investment.corporate_action.merger": "A security merger corporate action.",
  "investment.corporate_action.spin_off": "A security spin-off corporate action.",
  "investment.corporate_action.exercise": "An exercised security right or option.",
  "investment.corporate_action.assignment": "An assigned security right or option.",
  "investment.corporate_action.expiration": "An expired security right or option.",
};

const CATEGORY_SEMANTICS: Readonly<Record<string, string>> = {
  food_and_groceries: "Food, groceries, and everyday consumable provisions.",
  dining: "Meals, restaurants, cafes, and prepared food.",
  alcohol_and_tobacco: "Alcohol, tobacco, and related products.",
  clothing_and_footwear: "Clothing, shoes, and related apparel.",
  housing_and_utilities: "Housing costs and household utilities.",
  household_goods_and_services: "Household goods, maintenance, and services.",
  healthcare: "Healthcare, medical, dental, and pharmacy expenses.",
  transportation: "Transport, fuel, fares, and vehicle costs.",
  travel: "Travel, lodging, and trip-related expenses.",
  information_and_communication: "Information, media, telecommunications, and internet.",
  recreation_sports_and_culture: "Recreation, sports, entertainment, and culture.",
  education: "Education, tuition, and learning services.",
  personal_and_family_care: "Personal care and family care services.",
  insurance: "Insurance premiums and insurance services.",
  taxes_and_government: "Taxes, permits, and government services.",
  gifts_and_donations: "Gifts, charitable donations, and contributions.",
  work_and_business: "Work-related and business expenses.",
  interest_and_fees: "Interest charged and fees for bank, card, and loan services.",
};

const ROLE_SEMANTICS: Readonly<Record<string, string>> = {
  merchant: "Party selling goods or services.",
  marketplace: "Marketplace facilitating a sale between parties.",
  payment_platform: "Platform processing or routing a payment.",
  financial_institution: "Bank, broker, issuer, or other financial institution.",
  income_source: "Party or organization paying income.",
  government: "Government body or public authority.",
  person: "Identified natural person participating in the transaction.",
};

function definitionText(dimension: TaxonomyDimension, code: string): string {
  if (dimension === "kind") return KIND_SEMANTICS[code] ?? fail(`kind ${code} has no semantic definition`);
  if (dimension === "category") return CATEGORY_SEMANTICS[code] ?? fail(`category ${code} has no semantic definition`);
  return ROLE_SEMANTICS[code] ?? fail(`counterparty role ${code} has no semantic definition`);
}

function zhLabel(dimension: TaxonomyDimension, code: string): string {
  const roots: Readonly<Record<string, string>> = {
    purchase: "購買",
    transfer: "轉帳",
    payment: "付款",
    cash: "現金",
    income: "收入",
    fee: "費用",
    interest: "利息",
    tax: "稅務",
    refund: "退款",
    reversal: "沖銷",
    adjustment: "調整",
    receipt: "收款",
    loan: "貸款",
    investment: "投資",
  };
  const categories: Readonly<Record<string, string>> = {
    food_and_groceries: "食品與雜貨",
    dining: "餐飲",
    alcohol_and_tobacco: "酒精與菸品",
    clothing_and_footwear: "服飾與鞋類",
    housing_and_utilities: "住房與公用事業",
    household_goods_and_services: "家庭用品與服務",
    healthcare: "醫療保健",
    transportation: "交通",
    travel: "旅遊",
    information_and_communication: "資訊與通訊",
    recreation_sports_and_culture: "休閒運動與文化",
    education: "教育",
    personal_and_family_care: "個人與家庭照護",
    insurance: "保險",
    taxes_and_government: "稅務與政府",
    gifts_and_donations: "禮物與捐贈",
    work_and_business: "工作與商務",
    interest_and_fees: "利息與手續費",
  };
  const roles: Readonly<Record<string, string>> = {
    merchant: "商家",
    marketplace: "市場平台",
    payment_platform: "支付平台",
    financial_institution: "金融機構",
    income_source: "收入來源",
    government: "政府",
    person: "個人",
  };
  if (dimension === "category") return categories[code] ?? code;
  if (dimension === "counterparty_role") return roles[code] ?? code;
  const parts = code.split(".");
  return parts.map((part, index) => (index === 0 ? roots[part] ?? part : part)).join("／");
}

function definitions(
  dimension: TaxonomyDimension,
  codes: readonly string[],
): readonly TaxonomyDefinition[] {
  return codes.map((code) => {
    const parentIndex = code.lastIndexOf(".");
    const parentCode = parentIndex < 0 ? null : code.slice(0, parentIndex);
    return {
      dimension,
      code,
      parentCode,
      definition: definitionText(dimension, code),
      localizationKey: `${TRANSACTION_TAXONOMY_ID}.${dimension}.${code}`,
      aggregationSafe: true,
    };
  });
}

const KINDS = definitions("kind", TRANSACTION_KIND_CODES);
const CATEGORIES = definitions("category", CATEGORY_CODES);
const COUNTERPARTY_ROLE_DEFINITIONS = definitions(
  "counterparty_role",
  COUNTERPARTY_ROLE_CODES,
);

const CATEGORY_COMPATIBLE_KINDS = [
  "purchase",
  "payment",
  "payment.bill",
  "payment.loan",
  "fee",
  "fee.bank",
  "fee.card",
  "fee.loan",
  "fee.investment",
  "interest.charged",
  "tax.payment",
  "tax.refund",
  "refund",
  "reversal",
] as const;

const APPLICABILITY = CATEGORIES.flatMap((category) =>
  CATEGORY_COMPATIBLE_KINDS.map((kindCode) => ({
    categoryCode: category.code,
    kindCode,
  })),
);

const CATHAY_PRODUCER_VERSION = {
  producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
  producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 7_500,
} as const;

const CATHAY_KIND_PRODUCER_VERSION = {
  ...CATHAY_PRODUCER_VERSION,
  producerVersion: CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
} as const;

const CREDIT_CARD_DIRECTION_PRODUCER_VERSION = {
  producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
  producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 7_500,
} as const;

const BANK_TRANSACTION_KIND_PRODUCER_VERSION = {
  producerId: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
  producerVersion: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 7_500,
} as const;

const BANK_TRANSACTION_KIND_RETIRED_PRODUCER_VERSION = {
  ...BANK_TRANSACTION_KIND_PRODUCER_VERSION,
  producerVersion: BANK_TRANSACTION_KIND_ENRICHMENT_RETIRED_PRODUCER_VERSION,
} as const;

const ACCOUNT_EVENT_KIND_PRODUCER_VERSION = {
  producerId: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID,
  producerVersion: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 10_000,
} as const;

const KIND_CATEGORY_PRODUCER_VERSION = {
  producerId: KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
  producerVersion: KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 10_000,
} as const;

const EINVOICE_ITEM_CATEGORY_PRODUCER_VERSION = {
  producerId: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_ID,
  producerVersion: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  confidenceThresholdBasisPoints: 10_000,
} as const;

const EINVOICE_ITEM_CATEGORY_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] =
  CATEGORY_CODES.map((code) => ({
    producerId: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_ID,
    producerVersion: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "category" as const,
    outputCode: code,
    evidenceKinds: [...EINVOICE_ITEM_CATEGORY_ENRICHMENT_EVIDENCE_KINDS],
  }));

const EINVOICE_ITEM_CATEGORY_ROUTE: AutomaticEnrichmentRouteDefinition = {
  routeId: EINVOICE_ITEM_CATEGORY_ENRICHMENT_ROUTE_ID,
  subjectKind: "einvoice_item",
  field: "category",
  scopeKind: "source_stream",
  scopeKey: EINVOICE_ITEM_CATEGORY_ENRICHMENT_ROUTE_SCOPE,
  producerId: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_ID,
  producerVersion: EINVOICE_ITEM_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  originPolicy: "derived",
  validFromCommitSequence: 1,
};

const BANK_TRANSACTION_KIND_OUTPUT_CODES = [
  "purchase",
  "transfer.internal",
  "transfer.external",
  "transfer.investment_contribution",
  "transfer.investment_withdrawal",
  "payment.credit_card",
  "payment.loan",
  "cash.deposit",
  "cash.withdrawal",
  "income",
  "income.employment",
  "income.employment.salary",
  "income.employment.bonus",
  "income.business",
  "income.pension",
  "income.government_benefit",
  "income.rental",
  "income.reward",
  "income.dividend",
  "income.investment_distribution",
  "fee.bank",
  "fee.card",
  "fee.loan",
  "fee.investment",
  "interest.earned",
  "interest.charged",
  "tax.payment",
  "tax.refund",
  "loan.disbursement",
  "investment.trade.buy",
  "investment.trade.sell",
  "refund",
  "reversal",
  "receipt",
] as const;

/** The bank producer's Kind rows, the same for v4 and v5; only v5's reach every store. */
const bankKindDerivedCompatibility = (producerVersion: string): readonly ProducerCompatibility[] => [
  ...BANK_TRANSACTION_KIND_OUTPUT_CODES.map((outputCode) => ({
    producerId: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: [
      ...BANK_TRANSACTION_KIND_ENRICHMENT_EVIDENCE_KINDS,
      ...(outputCode === "transfer.internal" ? [OWN_ACCOUNT_NUMBER_EVIDENCE_KIND, OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND] : []),
      ...(outputCode === "payment.credit_card" ? [PREVIEW_CREDIT_CARD_STATEMENT_EVIDENCE_KIND] : []),
    ],
  })),
  // Fubon's and HNCB's transfer and bill labels (ADR 0173).
  ...(["transfer", "payment.bill"] as const).map((outputCode) => ({
    producerId: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: ["bank-rule"],
  })),
];

const BANK_TRANSACTION_KIND_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] = [
  BANK_TRANSACTION_KIND_ENRICHMENT_RETIRED_PRODUCER_VERSION,
  BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION,
].flatMap(bankKindDerivedCompatibility);

const CATHAY_DESCRIPTION_EVIDENCE_KINDS = ["description", "merchant", "mcc", "combined", "bank-rule"] as const;

/**
 * The Cathay producer's Kind rows. v1 left the canonical statement relation
 * off `payment.credit_card` (issue #601); v2 declares it.
 */
const cathayKindDerivedCompatibility = (producerVersion: string): readonly ProducerCompatibility[] => [
  ...([
    ["purchase", CATHAY_DESCRIPTION_EVIDENCE_KINDS],
    ["cash.deposit", CATHAY_DESCRIPTION_EVIDENCE_KINDS],
    // A Cathay row is only ever a counterpart: no Cathay note contract names an account.
    ["transfer.internal", [...CATHAY_DESCRIPTION_EVIDENCE_KINDS, OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND]],
    ["payment.credit_card", [
      ...CATHAY_DESCRIPTION_EVIDENCE_KINDS,
      ...(producerVersion === CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION ? [] : ["credit-card-statement-relation"]),
      PREVIEW_CREDIT_CARD_STATEMENT_EVIDENCE_KIND,
    ]],
  ] as const).map(([outputCode, evidenceKinds]) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: [...evidenceKinds],
  })),
  ...BANK_TRANSACTION_KIND_OUTPUT_CODES.filter(
    (outputCode) =>
      !new Set([
        "purchase",
        "cash.deposit",
        "transfer.internal",
        "payment.credit_card",
      ]).has(outputCode),
  ).map((outputCode) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: [...BANK_TRANSACTION_KIND_ENRICHMENT_EVIDENCE_KINDS],
  })),
  // 網銀轉帳 does not say whose account the money went to.
  {
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion,
    origin: "derived",
    field: "kind",
    outputCode: "transfer",
    evidenceKinds: ["bank-rule"],
  },
];

const CATHAY_KIND_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] = [
  CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
  CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
].flatMap(cathayKindDerivedCompatibility);

const CATHAY_SOURCE_COMPATIBILITY: readonly ProducerCompatibility[] = [
  ...KINDS.map((kind) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "source" as const,
    field: "kind" as const,
    outputCode: kind.code,
    evidenceKinds: ["explicit-source-field"],
  })),
  ...CATEGORIES.map((category) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "source" as const,
    field: "category" as const,
    outputCode: category.code,
    evidenceKinds: ["explicit-source-field"],
  })),
  ...COUNTERPARTY_ROLE_DEFINITIONS.map((role) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "source" as const,
    field: "counterparty_role" as const,
    outputCode: role.code,
    evidenceKinds: ["explicit-source-field"],
  })),
];

const CATHAY_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] = [
  ...["food_and_groceries", "dining", "transportation"].map((code) => ({
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "category" as const,
    outputCode: code,
    evidenceKinds: ["description", "merchant", "mcc", "combined"],
  })),
  {
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived",
    field: "counterparty_role",
    outputCode: "merchant",
    evidenceKinds: ["description", "merchant", "mcc", "combined"],
  },
  {
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived",
    field: "counterparty_display",
    outputCode: null,
    evidenceKinds: ["description", "merchant", "mcc", "combined"],
  },
];

const CREDIT_CARD_DIRECTION_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] = [
  ...(["purchase", "refund"] as const).map((outputCode) => ({
    producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
    producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: [CREDIT_CARD_DIRECTION_ENRICHMENT_EVIDENCE_KIND],
  })),
  // An inflow whose issuer label names what it is. Added outputs, so v1's published rows stay as they were.
  ...(["reversal", "income.reward", "payment.credit_card"] as const).map((outputCode) => ({
    producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
    producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: ["bank-rule"],
  })),
  // An outflow whose issuer label names a card's interest or fee. Added outputs, as above.
  ...(["interest.charged", "fee.card"] as const).map((outputCode) => ({
    producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
    producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "kind" as const,
    outputCode,
    evidenceKinds: ["bank-rule"],
  })),
];

const ACCOUNT_EVENT_KIND_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] =
  (Object.keys(ACCOUNT_EVENT_KINDS) as AccountEventEvidenceKind[]).flatMap((evidenceKind) =>
    [...new Set(Object.values(ACCOUNT_EVENT_KINDS[evidenceKind]))].map((outputCode) => ({
      producerId: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID,
      producerVersion: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION,
      origin: "derived" as const,
      field: "kind" as const,
      outputCode,
      evidenceKinds: [evidenceKind],
    })));

const KIND_CATEGORY_DERIVED_COMPATIBILITY: readonly ProducerCompatibility[] =
  [...new Set(Object.values(KIND_DERIVED_CATEGORIES))].map((outputCode) => ({
    producerId: KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
    producerVersion: KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
    origin: "derived" as const,
    field: "category" as const,
    outputCode,
    evidenceKinds: [KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND],
  }));

const KIND_CATEGORY_ROUTE: AutomaticEnrichmentRouteDefinition = {
  routeId: KIND_CATEGORY_ENRICHMENT_ROUTE_ID,
  subjectKind: "transaction",
  field: "category",
  scopeKind: "global",
  scopeKey: null,
  producerId: KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
  producerVersion: KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  originPolicy: "derived",
  validFromCommitSequence: 1,
};

const CATHAY_SOURCE_DISPLAY_COMPATIBILITY: readonly ProducerCompatibility[] = [
  {
    producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
    producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
    origin: "source",
    field: "counterparty_display",
    outputCode: null,
    evidenceKinds: ["explicit-source-field"],
  },
];

const PRODUCER_COMPATIBILITY = [
  ...CATHAY_SOURCE_COMPATIBILITY,
  ...CATHAY_SOURCE_DISPLAY_COMPATIBILITY,
  ...CATHAY_DERIVED_COMPATIBILITY,
  ...CATHAY_KIND_DERIVED_COMPATIBILITY,
  ...CREDIT_CARD_DIRECTION_DERIVED_COMPATIBILITY,
  ...BANK_TRANSACTION_KIND_DERIVED_COMPATIBILITY,
  ...EINVOICE_ITEM_CATEGORY_DERIVED_COMPATIBILITY,
  ...ACCOUNT_EVENT_KIND_DERIVED_COMPATIBILITY,
  ...KIND_CATEGORY_DERIVED_COMPATIBILITY,
] as const;

const AUTOMATIC_ROUTES: readonly AutomaticEnrichmentRouteDefinition[] = (
  ["category", "counterparty_role", "counterparty_display"] as const
).map((field) => ({
  routeId: `cathay/domestic-deposit/automatic-enrichment/v1/${field}`,
  subjectKind: "transaction" as const,
  field,
  scopeKind: "source_stream" as const,
  scopeKey: CATHAY_AUTOMATIC_ENRICHMENT_ROUTE_SCOPE,
  producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
  producerVersion: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_VERSION,
  originPolicy: "source_or_derived" as const,
  validFromCommitSequence: 1,
}));

export const CATHAY_KIND_ENRICHMENT_ROUTE_ID =
  `cathay/domestic-deposit/automatic-enrichment/${CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION}/kind` as const;

/**
 * Where a route that took over its scope from an earlier producer version
 * starts in a fresh store: the earlier route keeps the first commit, a
 * capture, and a derived Kind is only ever written in a later commit. In an
 * existing store the taxonomy seed hands over at its next commit instead.
 */
const SUCCESSOR_ROUTE_VALID_FROM_COMMIT_SEQUENCE = 2;

/** Only derived Kinds are written on Cathay rows; no source Kind reaches this route. */
const CATHAY_KIND_ROUTE: AutomaticEnrichmentRouteDefinition = {
  routeId: CATHAY_KIND_ENRICHMENT_ROUTE_ID,
  subjectKind: "transaction",
  field: "kind",
  scopeKind: "source_stream",
  scopeKey: CATHAY_AUTOMATIC_ENRICHMENT_ROUTE_SCOPE,
  producerId: CATHAY_AUTOMATIC_ENRICHMENT_PRODUCER_ID,
  producerVersion: CATHAY_KIND_ENRICHMENT_PRODUCER_VERSION,
  originPolicy: "derived",
  validFromCommitSequence: SUCCESSOR_ROUTE_VALID_FROM_COMMIT_SEQUENCE,
};

const CREDIT_CARD_DIRECTION_ROUTES: readonly AutomaticEnrichmentRouteDefinition[] =
  CREDIT_CARD_DIRECTION_ENRICHMENT_ROUTE_SCOPES.map((scopeKey) => ({
    routeId: `${scopeKey}/direction-enrichment/v1/kind`,
    subjectKind: "transaction" as const,
    field: "kind" as const,
    scopeKind: "source_stream" as const,
    scopeKey,
    producerId: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_ID,
    producerVersion: CREDIT_CARD_DIRECTION_ENRICHMENT_PRODUCER_VERSION,
    originPolicy: "derived" as const,
    validFromCommitSequence: 1,
  }));

export const bankKindEnrichmentRouteId = (scopeKey: string) =>
  `${scopeKey}/kind-enrichment/${BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION}/kind`;

const BANK_TRANSACTION_KIND_ROUTES: readonly AutomaticEnrichmentRouteDefinition[] =
  BANK_TRANSACTION_KIND_ENRICHMENT_ROUTE_SCOPES.map((scopeKey) => ({
    routeId: bankKindEnrichmentRouteId(scopeKey),
    subjectKind: "transaction" as const,
    field: "kind" as const,
    scopeKind: "source_stream" as const,
    scopeKey,
    producerId: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion: BANK_TRANSACTION_KIND_ENRICHMENT_PRODUCER_VERSION,
    originPolicy: "derived" as const,
    validFromCommitSequence: SUCCESSOR_ROUTE_VALID_FROM_COMMIT_SEQUENCE,
  }));

const ACCOUNT_EVENT_KIND_ROUTES: readonly AutomaticEnrichmentRouteDefinition[] =
  Object.values(ACCOUNT_EVENT_KIND_ENRICHMENT_ROUTE_SCOPES).flat().map((scopeKey) => ({
    routeId: `${scopeKey}/event-kind-enrichment/v1/kind`,
    subjectKind: "transaction" as const,
    field: "kind" as const,
    scopeKind: "source_stream" as const,
    scopeKey,
    producerId: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_ID,
    producerVersion: ACCOUNT_EVENT_KIND_ENRICHMENT_PRODUCER_VERSION,
    originPolicy: "derived" as const,
    validFromCommitSequence: 1,
  }));

const LOCALIZATIONS = Object.fromEntries(
  [...KINDS, ...CATEGORIES, ...COUNTERPARTY_ROLE_DEFINITIONS].map((definition) => [
    definition.localizationKey,
    {
      en: humanLabel(definition.code),
      "zh-Hant": zhLabel(definition.dimension, definition.code),
    },
  ]),
) as Readonly<Record<string, Readonly<Record<string, string>>>>;

const FIXTURES: readonly TaxonomyFixture[] = [
  ...KINDS.flatMap((definition) => [
    {
      id: `kind-${definition.code}-positive`,
      field: "kind" as const,
      origin: "source" as const,
      evidenceKind: "explicit-source-field",
      input: { sourceField: "transaction_kind", value: definition.code },
      expected: { code: definition.code, origin: "source" },
    },
    {
      id: `kind-${definition.code}-negative`,
      field: "kind" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { description: "an unrelated statement with no registered semantic signal", candidateCode: null },
      expected: { state: "unsupported", noAssertion: true },
    },
    {
      id: `kind-${definition.code}-boundary`,
      field: "kind" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { candidateCode: definition.code, parentCode: definition.parentCode, aggregationSafe: definition.aggregationSafe },
      expected: { registryCode: definition.code, parentCode: definition.parentCode, aggregationSafe: definition.aggregationSafe },
    },
  ]),
  ...CATEGORIES.flatMap((definition) => [
    {
      id: `category-${definition.code}-positive`,
      field: "category" as const,
      origin: "source" as const,
      evidenceKind: "explicit-source-field",
      input: { sourceField: "personal_category", value: definition.code, kind: "purchase" },
      expected: { code: definition.code, origin: "source" },
    },
    {
      id: `category-${definition.code}-negative`,
      field: "category" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { description: "an unrelated statement with no registered semantic signal", kind: "transfer.internal", candidateCode: null },
      expected: { state: "unsupported", noAssertion: true },
    },
    {
      id: `category-${definition.code}-boundary`,
      field: "category" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { candidateCode: definition.code, parentCode: definition.parentCode, kind: "purchase", applicable: true },
      expected: { registryCode: definition.code, parentCode: definition.parentCode, applicable: true },
    },
  ]),
  ...COUNTERPARTY_ROLE_DEFINITIONS.flatMap((definition) => [
    {
      id: `counterparty-role-${definition.code}-positive`,
      field: "counterparty_role" as const,
      origin: "source" as const,
      evidenceKind: "explicit-source-field",
      input: { sourceField: "counterparty_role", value: definition.code },
      expected: { code: definition.code, origin: "source" },
    },
    {
      id: `counterparty-role-${definition.code}-negative`,
      field: "counterparty_role" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { description: "an unrelated statement with no registered semantic signal", candidateCode: null },
      expected: { state: "unsupported", noAssertion: true },
    },
    {
      id: `counterparty-role-${definition.code}-boundary`,
      field: "counterparty_role" as const,
      origin: "derived" as const,
      evidenceKind: "description",
      input: { candidateCode: definition.code, parentCode: definition.parentCode, aggregationSafe: definition.aggregationSafe },
      expected: { registryCode: definition.code, parentCode: definition.parentCode, aggregationSafe: definition.aggregationSafe },
    },
  ]),
];

export const TRANSACTION_TAXONOMY_PACKAGE_V1: TransactionTaxonomyPackage = {
  packageId: TRANSACTION_TAXONOMY_ID,
  version: TRANSACTION_TAXONOMY_VERSION,
  status: "published",
  kinds: KINDS,
  categories: CATEGORIES,
  counterpartyRoles: COUNTERPARTY_ROLE_DEFINITIONS,
  localizations: LOCALIZATIONS,
  applicability: APPLICABILITY,
  producerCompatibility: PRODUCER_COMPATIBILITY,
  producerVersions: [
    CATHAY_PRODUCER_VERSION,
    CATHAY_KIND_PRODUCER_VERSION,
    CREDIT_CARD_DIRECTION_PRODUCER_VERSION,
    BANK_TRANSACTION_KIND_RETIRED_PRODUCER_VERSION,
    BANK_TRANSACTION_KIND_PRODUCER_VERSION,
    EINVOICE_ITEM_CATEGORY_PRODUCER_VERSION,
    ACCOUNT_EVENT_KIND_PRODUCER_VERSION,
    KIND_CATEGORY_PRODUCER_VERSION,
  ],
  automaticRoutes: [
    CATHAY_KIND_ROUTE,
    ...AUTOMATIC_ROUTES,
    ...CREDIT_CARD_DIRECTION_ROUTES,
    ...BANK_TRANSACTION_KIND_ROUTES,
    EINVOICE_ITEM_CATEGORY_ROUTE,
    ...ACCOUNT_EVENT_KIND_ROUTES,
    KIND_CATEGORY_ROUTE,
  ],
  fixtures: FIXTURES,
};

// Friendly aliases used by integrations and package checks.
export const CANONICAL_TAXONOMY_PACKAGE = TRANSACTION_TAXONOMY_PACKAGE_V1;
export const TRANSACTION_KINDS = TRANSACTION_TAXONOMY_PACKAGE_V1.kinds;
export const PERSONAL_CATEGORIES = TRANSACTION_TAXONOMY_PACKAGE_V1.categories;
export const COUNTERPARTY_ROLES =
  TRANSACTION_TAXONOMY_PACKAGE_V1.counterpartyRoles;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function taxonomyPackageHash(
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): string {
  return `sha256:${createHash("sha256")
    .update(stableJson(taxonomyPackage))
    .digest("base64url")}`;
}

function fail(message: string): never {
  throw new Error(`Invalid transaction taxonomy package: ${message}`);
}

function validateDefinitions(
  dimension: TaxonomyDimension,
  entries: readonly TaxonomyDefinition[],
): void {
  const byCode = new Map<string, TaxonomyDefinition>();
  for (const entry of entries) {
    if (entry.dimension !== dimension) fail(`${dimension} has a wrong dimension`);
    if (typeof entry.code !== "string" || entry.code.trim() === "" || byCode.has(entry.code))
      fail(`${dimension} contains a duplicate code ${entry.code}`);
    byCode.set(entry.code, entry);
    if (
      typeof entry.parentCode !== "string" && entry.parentCode !== null ||
      typeof entry.localizationKey !== "string" || entry.localizationKey.trim() === "" ||
      typeof entry.definition !== "string" || entry.definition.trim() === "" ||
      typeof entry.aggregationSafe !== "boolean"
    )
      fail(`${dimension}.${entry.code} is missing definition metadata`);
    if (entry.parentCode === entry.code)
      fail(`${dimension}.${entry.code} is its own parent`);
  }
  for (const entry of entries) {
    if (entry.parentCode !== null && !byCode.has(entry.parentCode))
      fail(`${dimension}.${entry.code} has a missing parent ${entry.parentCode}`);
    const seen = new Set<string>();
    let current: TaxonomyDefinition | undefined = entry;
    while (current?.parentCode !== null && current?.parentCode !== undefined) {
      if (seen.has(current.code)) fail(`${dimension}.${entry.code} has a parent cycle`);
      seen.add(current.code);
      current = byCode.get(current.parentCode);
    }
  }
  for (const entry of entries) {
    let parent = entry.parentCode === null ? undefined : byCode.get(entry.parentCode);
    if (!entry.aggregationSafe && entry.parentCode !== null)
      fail(`${dimension}.${entry.code} is unsafe to aggregate into its parent`);
    while (parent) {
      if (!parent.aggregationSafe && entry.aggregationSafe)
        fail(`${dimension}.${entry.code} enables unsafe parent aggregation`);
      parent = parent.parentCode === null ? undefined : byCode.get(parent.parentCode);
    }
  }
}

export function validateTaxonomyPackage(
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): void {
  if (
    taxonomyPackage.packageId !== TRANSACTION_TAXONOMY_ID ||
    taxonomyPackage.version !== TRANSACTION_TAXONOMY_VERSION ||
    taxonomyPackage.status !== "published"
  )
    fail("package identity or published status is invalid");
  validateDefinitions("kind", taxonomyPackage.kinds);
  validateDefinitions("category", taxonomyPackage.categories);
  validateDefinitions("counterparty_role", taxonomyPackage.counterpartyRoles);
  const definitionsByDimension = new Map<string, TaxonomyDefinition>();
  for (const entry of [
    ...taxonomyPackage.kinds,
    ...taxonomyPackage.categories,
    ...taxonomyPackage.counterpartyRoles,
  ])
    definitionsByDimension.set(`${entry.dimension}:${entry.code}`, entry);
  const locales = new Set(TRANSACTION_TAXONOMY_LOCALES);
  for (const entry of definitionsByDimension.values()) {
    const localized = taxonomyPackage.localizations[entry.localizationKey];
    if (!localized)
      fail(`${entry.dimension}.${entry.code} is missing localization`);
    for (const locale of locales)
      if (!localized[locale] || localized[locale]!.trim() === "")
        fail(`${entry.dimension}.${entry.code} is missing ${locale} localization`);
  }
  const applicabilityKeys = new Set<string>();
  for (const item of taxonomyPackage.applicability) {
    const key = `${item.categoryCode}:${item.kindCode}`;
    if (applicabilityKeys.has(key)) fail(`duplicate applicability ${key}`);
    applicabilityKeys.add(key);
    if (
      !definitionsByDimension.has(`category:${item.categoryCode}`) ||
      !definitionsByDimension.has(`kind:${item.kindCode}`)
    )
      fail(`applicability ${key} references an unknown code`);
  }
  const compatibilityKeys = new Set<string>();
  const declaredProducerVersionKeys = new Set(
    taxonomyPackage.producerVersions.map((producer) => `${producer.producerId}:${producer.producerVersion}`),
  );
  for (const item of taxonomyPackage.producerCompatibility) {
    const key = `${item.producerId}:${item.producerVersion}:${item.origin}:${item.field}:${item.outputCode ?? ""}`;
    if (compatibilityKeys.has(key)) fail(`duplicate producer compatibility ${key}`);
    compatibilityKeys.add(key);
    if (
      typeof item.producerId !== "string" || item.producerId.trim() === "" ||
      typeof item.producerVersion !== "string" || item.producerVersion.trim() === "" ||
      (item.origin !== "source" && item.origin !== "derived") ||
      (item.field !== "kind" && item.field !== "category" &&
        item.field !== "counterparty_role" && item.field !== "counterparty_display") ||
      !Array.isArray(item.evidenceKinds) || item.evidenceKinds.length === 0 ||
      item.evidenceKinds.some((evidenceKind) => typeof evidenceKind !== "string" || evidenceKind.trim() === "")
    )
      fail("producer compatibility is incomplete");
    if (!declaredProducerVersionKeys.has(`${item.producerId}:${item.producerVersion}`))
      fail(`producer compatibility references an undeclared producer version ${item.producerId}@${item.producerVersion}`);
    if (item.outputCode !== null && typeof item.outputCode !== "string")
      fail("producer compatibility output code is invalid");
    if (
      item.outputCode !== null &&
      item.field !== "counterparty_display" &&
      !definitionsByDimension.has(`${taxonomyDimensionForField(item.field)}:${item.outputCode}`)
    )
      fail(`producer compatibility references unknown output ${item.outputCode}`);
    if (item.field === "counterparty_display" && item.outputCode !== null)
      fail("counterparty display compatibility cannot publish a taxonomy code");
  }
  const producerVersionKeys = new Set<string>();
  for (const producer of taxonomyPackage.producerVersions) {
    const key = `${producer.producerId}:${producer.producerVersion}`;
    if (producerVersionKeys.has(key)) fail(`duplicate producer version ${key}`);
    producerVersionKeys.add(key);
    if (
      typeof producer.producerId !== "string" || producer.producerId.trim() === "" ||
      typeof producer.producerVersion !== "string" || producer.producerVersion.trim() === "" ||
      !Number.isSafeInteger(producer.confidenceThresholdBasisPoints) ||
      producer.confidenceThresholdBasisPoints < 0 ||
      producer.confidenceThresholdBasisPoints > 10_000
    )
      fail(`producer version ${key} has an invalid confidence threshold`);
  }
  const routeKeys = new Set<string>();
  const routeIds = new Set<string>();
  for (const route of taxonomyPackage.automaticRoutes) {
    if (routeIds.has(route.routeId)) fail(`duplicate automatic authority route ${route.routeId}`);
    routeIds.add(route.routeId);
    if (routeKeys.has(`${route.subjectKind}:${route.field}:${route.scopeKey ?? ""}`))
      fail(`duplicate automatic authority route for ${route.field}`);
    routeKeys.add(`${route.subjectKind}:${route.field}:${route.scopeKey ?? ""}`);
    if (
      typeof route.routeId !== "string" || route.routeId.trim() === "" ||
      (route.subjectKind !== "transaction" && route.subjectKind !== "einvoice_item") ||
      (route.subjectKind === "einvoice_item" && route.field !== "category") ||
      (route.field !== "kind" && route.field !== "category" &&
        route.field !== "counterparty_role" && route.field !== "counterparty_display") ||
      (route.scopeKind !== "global" && route.scopeKind !== "source_stream") ||
      (route.scopeKind === "global" && route.scopeKey !== null) ||
      (route.scopeKind === "source_stream" && (typeof route.scopeKey !== "string" || !route.scopeKey.includes("/"))) ||
      !Number.isSafeInteger(route.validFromCommitSequence)
    )
      fail(`route ${route.routeId} has invalid fields`);
    if (route.validFromCommitSequence < 1)
      fail(`route ${route.routeId} has an invalid start sequence`);
    if (!taxonomyPackage.producerVersions.some((producer) =>
      producer.producerId === route.producerId && producer.producerVersion === route.producerVersion))
      fail(`route ${route.routeId} references an undeclared producer version`);
    const routeCompatibility = taxonomyPackage.producerCompatibility.filter((item) =>
      item.producerId === route.producerId &&
      item.producerVersion === route.producerVersion &&
      item.field === route.field &&
      (route.originPolicy === "source_or_derived" || item.origin === route.originPolicy)
    );
    if (routeCompatibility.length === 0)
      fail(`route ${route.routeId} has no compatible producer field`);
  }
  for (const field of ["kind", "category", "counterparty_role", "counterparty_display"] as const)
    if (!taxonomyPackage.automaticRoutes.some((route) => route.subjectKind === "transaction" && route.field === field))
      fail(`no automatic authority route is declared for ${field}`);
  const fixtureIds = new Set<string>();
  const expectedFixtureIds = new Set<string>();
  const validateFixture = (
    fixture: TaxonomyFixture | undefined,
    definition: TaxonomyDefinition,
    kind: "positive" | "negative" | "boundary",
  ): void => {
    const prefix = `${definition.dimension === "counterparty_role" ? "counterparty-role" : definition.dimension}-${definition.code}-${kind}`;
    expectedFixtureIds.add(prefix);
    if (!fixture || fixture.id !== prefix)
      fail(`${definition.dimension}.${definition.code} has an invalid ${kind} fixture binding`);
    const expectedField: EnrichmentField = definition.dimension === "kind"
      ? "kind"
      : definition.dimension === "category"
        ? "category"
        : "counterparty_role";
    if (fixture.field !== expectedField)
      fail(`fixture ${fixture.id} is bound to the wrong field`);
    if (kind === "positive") {
      if (fixture.origin !== "source" || fixture.evidenceKind !== "explicit-source-field" || fixture.expected.code !== definition.code)
        fail(`fixture ${fixture.id} does not prove its published code`);
    } else if (kind === "negative") {
      if (fixture.origin !== "derived" || fixture.expected.state !== "unsupported" || fixture.expected.noAssertion !== true)
        fail(`fixture ${fixture.id} does not prove conservative absence`);
    } else if (
      fixture.origin !== "derived" ||
      fixture.expected.registryCode !== definition.code ||
      fixture.input.candidateCode !== definition.code
    )
      fail(`fixture ${fixture.id} does not prove its registry boundary`);
  };
  for (const fixture of taxonomyPackage.fixtures) {
    if (fixtureIds.has(fixture.id)) fail(`duplicate fixture ${fixture.id}`);
    fixtureIds.add(fixture.id);
    if (
      typeof fixture.id !== "string" || fixture.id.trim() === "" ||
      !fixture.input || typeof fixture.input !== "object" ||
      !fixture.expected || typeof fixture.expected !== "object" ||
      (fixture.origin !== "source" && fixture.origin !== "derived") ||
      (fixture.field !== "kind" && fixture.field !== "category" && fixture.field !== "counterparty_role" && fixture.field !== "counterparty_display") ||
      typeof fixture.evidenceKind !== "string" || fixture.evidenceKind.trim() === ""
    )
      fail(`fixture ${fixture.id} is incomplete`);
  }
  for (const definition of definitionsByDimension.values()) {
    const prefix = `${definition.dimension === "counterparty_role" ? "counterparty-role" : definition.dimension}-${definition.code}-`;
    for (const kind of ["positive", "negative", "boundary"] as const)
      validateFixture(
        taxonomyPackage.fixtures.find((fixture) => fixture.id === `${prefix}${kind}`),
        definition,
        kind,
      );
  }
  if ([...fixtureIds].some((fixtureId) => !expectedFixtureIds.has(fixtureId)))
    fail("fixture set contains an undeclared definition binding");
}

export function assertValidTaxonomyPackage(
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): TransactionTaxonomyPackage {
  validateTaxonomyPackage(taxonomyPackage);
  return taxonomyPackage;
}

export type PersonalCategoryLabels = Readonly<{ en: string; zhHant: string }>;

/** zh-TW and en labels of one published Personal Category code, or null for an unregistered code. */
export function personalCategoryLabels(
  code: string,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): PersonalCategoryLabels | null {
  const definition = taxonomyPackage.categories.find((entry) => entry.code === code);
  const localized = definition ? taxonomyPackage.localizations[definition.localizationKey] : undefined;
  if (!localized?.en || !localized["zh-Hant"]) return null;
  return { en: localized.en, zhHant: localized["zh-Hant"] };
}

export function taxonomyDefinitionsForField(
  field: EnrichmentField,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): readonly TaxonomyDefinition[] {
  if (field === "kind") return taxonomyPackage.kinds;
  if (field === "category") return taxonomyPackage.categories;
  if (field === "counterparty_role") return taxonomyPackage.counterpartyRoles;
  return [];
}

export function taxonomyDimensionForField(field: EnrichmentField): TaxonomyDimension | null {
  if (field === "kind") return "kind";
  if (field === "category") return "category";
  if (field === "counterparty_role") return "counterparty_role";
  return null;
}

export function isTaxonomyCode(
  field: EnrichmentField,
  code: string,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): boolean {
  return taxonomyDefinitionsForField(field, taxonomyPackage).some((entry) => entry.code === code);
}

export function isCategoryApplicable(
  categoryCode: string,
  kindCode: string,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): boolean {
  return taxonomyPackage.applicability.some(
    (entry) => entry.categoryCode === categoryCode && entry.kindCode === kindCode,
  );
}

/** Whether any Personal Category applies to this Kind; a transfer or an income accepts none. */
export function kindAcceptsCategory(
  kindCode: string,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): boolean {
  return taxonomyPackage.applicability.some((entry) => entry.kindCode === kindCode);
}

export function producerAllowsOutput(
  producerId: string,
  producerVersion: string,
  origin: Exclude<TaxonomyOrigin, "user">,
  field: EnrichmentField,
  outputCode: string,
  evidenceKind: string,
  taxonomyPackage: TransactionTaxonomyPackage = TRANSACTION_TAXONOMY_PACKAGE_V1,
): boolean {
  return taxonomyPackage.producerCompatibility.some(
    (compatibility) =>
      compatibility.producerId === producerId &&
      compatibility.producerVersion === producerVersion &&
      compatibility.origin === origin &&
      compatibility.field === field &&
      (compatibility.outputCode === null || compatibility.outputCode === outputCode) &&
      compatibility.evidenceKinds.includes(evidenceKind),
  );
}
