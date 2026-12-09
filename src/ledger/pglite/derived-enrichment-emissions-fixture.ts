import { MEMO_ACCOUNT_REFERENCE_SCOPES } from "../canonical/memo-account-reference.ts";
import {
  ACCOUNT_EVENT_KINDS,
  type ProducerCompatibility,
  TRANSACTION_KIND_CODES,
  TRANSACTION_TAXONOMY_PACKAGE_V1,
} from "../canonical/transaction-taxonomy.ts";
import {
  type CreditCardStatementFigureMatch,
  derivePGliteKindCategory,
  derivePGliteTransactionKind,
  type OwnAccountTransferMatch,
  type PGliteAccountEvent,
  type PGliteProjectionRelations,
  type PGliteProjectionTransaction,
} from "./enrichment.ts";

/** One (output, evidence) pair a derived producer version can write. */
export type DerivedEmission = Readonly<{
  producerId: string;
  producerVersion: string;
  field: "kind" | "category";
  outputCode: string;
  evidenceKind: string;
}>;

const FIGURE_MATCHES: { readonly [O in CreditCardStatementFigureMatch["origin"]]: Extract<CreditCardStatementFigureMatch, { origin: O }> } = {
  canonical: { origin: "canonical", revisionId: "00000000-0000-4000-8000-0000000000aa", figure: "total" },
  preview: { origin: "preview", previewAccountId: "00000000000000000000000000000000", statementKey: "2026-10", figure: "minimum" },
};

const OWN_ACCOUNT_MATCHES: { readonly [E in OwnAccountTransferMatch["evidence"]]: Extract<OwnAccountTransferMatch, { evidence: E }> } = {
  "own-account-number": { evidence: "own-account-number", namedAccountId: "00000000-0000-4000-8000-0000000000bb", contractVersion: "fubon/domestic-deposit-note-account/v1" },
  "own-account-number-counterpart": { evidence: "own-account-number-counterpart", namingTransactionId: "00000000-0000-4000-8000-0000000000cc", contractVersion: "fubon/domestic-deposit-note-account/v1" },
};

/**
 * Every relation the projection can hand the Kind producer, one list per
 * relation field. A relation field or match variant added to the types fails
 * to compile until it is listed here, so the audit reads every evidence kind.
 */
const RELATIONS: { readonly [K in keyof Required<PGliteProjectionRelations>]: readonly Required<Pick<PGliteProjectionRelations, K>>[] } = {
  investmentFundingDirection: [{ investmentFundingDirection: "inflow" }, { investmentFundingDirection: "outflow" }],
  activeLoanRepayment: [{ activeLoanRepayment: true }],
  creditCardStatementFigure: Object.values(FIGURE_MATCHES).map((match) => ({ creditCardStatementFigure: match })),
  ownAccountTransfer: Object.values(OWN_ACCOUNT_MATCHES).map((match) => ({ ownAccountTransfer: match })),
};

const DEPOSIT_STREAMS: ReadonlySet<string> = new Set(["domestic-deposit", "foreign-currency-deposit"]);

/** The relations the projection can give a row on this scope: only a row whose writer has a note contract names an account. */
function relationsFor(scope: string, stream: string): readonly PGliteProjectionRelations[] {
  if (!DEPOSIT_STREAMS.has(stream)) return [{}];
  return [{}, ...Object.values(RELATIONS).flat()].filter((relations: PGliteProjectionRelations) =>
    relations.ownAccountTransfer?.evidence !== "own-account-number" || MEMO_ACCOUNT_REFERENCE_SCOPES.includes(scope));
}

/**
 * Descriptions that reach every label, grammar and keyword rule of the bank and
 * Cathay classifiers, in both directions. A rule that gives a Kind none of
 * these reach needs a description here.
 */
const DESCRIPTIONS: readonly (string | null)[] = [
  null, "", "全聯福利中心",
  // Cathay passbook labels and keywords.
  "自行提款", "跨行提款", "無卡提款", "ATM存", "網銀轉帳", "跨行轉入", "存款息", "跨行費用",
  "Synthetic deposit", "Synthetic transfer", "Synthetic credit card", "Synthetic deposit transfer credit",
  // Institution labels (ADR 0173).
  "行動跨轉", "CD轉收", "匯入款", "轉支", "繳費", "線上繳", "網路轉",
  // Institution grammars.
  "行動繳費 · 繳富邦信用卡款", "放款繳款 · 0001",
  "轉帳支取 · 0000000000000000 YT00 FS00000000 約定申購 00000 174 FISB",
  // Whole-label rules.
  "換匯", "複委託", "AAPL息", "基金配息", "存款息", "跨行手續費", "證券手續費", "信用卡手續費",
  // Keyword rules.
  "自轉", "跨行匯款", "卡費", "房貸", "提款", "現金存入", "複委託扣", "複委託入", "股票 賣出", "證券 買股",
  "管理費", "利息", "退款", "沖銷", "撥款", "薪資", "獎金", "股利", "租金", "稅款",
  // Card issuer labels.
  "刷退", "沖正", "現金回饋", "自動扣繳", "循環利息", "國外交易服務費", "年費",
];

const ACCOUNT_EVENTS: readonly (PGliteAccountEvent | null)[] = [
  null,
  ...(Object.keys(ACCOUNT_EVENT_KINDS["investment-event"]) as (keyof (typeof ACCOUNT_EVENT_KINDS)["investment-event"])[])
    .map((value): PGliteAccountEvent => ({ evidenceKind: "investment-event", value })),
  ...(Object.keys(ACCOUNT_EVENT_KINDS["loan-event"]) as (keyof (typeof ACCOUNT_EVENT_KINDS)["loan-event"])[])
    .map((value): PGliteAccountEvent => ({ evidenceKind: "loan-event", value })),
];

const kindRouteScopes = () => [...new Set(TRANSACTION_TAXONOMY_PACKAGE_V1.automaticRoutes
  .filter((route) => route.subjectKind === "transaction" && route.field === "kind" && route.scopeKey !== null)
  .map((route) => route.scopeKey!))];

/**
 * Every (output, evidence) pair the derived Kind and Kind-category producers
 * can write, read by running them over each Kind route's scope, every
 * relation, direction, recorded event and rule-reaching description.
 */
export function derivedEnrichmentEmissions(): readonly DerivedEmission[] {
  const emissions = new Map<string, DerivedEmission>();
  const add = (emission: DerivedEmission) => emissions.set(JSON.stringify(emission), emission);
  const scopes = kindRouteScopes();
  const institutions = [...new Set([...scopes.map((scope) => scope.split("/", 1)[0]!), "yuanta-bank"])];
  for (const scope of scopes) {
    const [integrationNamespace, stream] = scope.split("/") as [string, string];
    for (const relations of relationsFor(scope, stream))
      for (const institutionKey of institutions)
        for (const accountEvent of ACCOUNT_EVENTS)
          for (const direction of ["inflow", "outflow"] as const)
            for (const description of DESCRIPTIONS) {
              const row: PGliteProjectionTransaction = {
                transactionId: "00000000-0000-4000-8000-000000000001",
                sourceRecordId: "00000000-0000-4000-8000-000000000002",
                direction,
                amountCoefficient: "1000",
                amountScale: 0,
                currency: "TWD",
                effectiveOn: "2026-10-05",
                description,
                sourcePayload: null,
                integrationNamespace,
                stream,
                institutionKey,
                sourceConnectionKey: "connection",
                identityEpoch: "epoch",
                accountEvent,
              };
              const kind = derivePGliteTransactionKind(row, relations);
              if (!kind || kind.outputState === "unsupported") continue;
              add({ producerId: kind.producerId, producerVersion: kind.producerVersion, field: "kind", outputCode: kind.value, evidenceKind: kind.evidenceKind });
            }
  }
  for (const code of TRANSACTION_KIND_CODES) {
    const category = derivePGliteKindCategory(code);
    if (category)
      add({ producerId: category.producerId, producerVersion: category.producerVersion, field: "category", outputCode: category.value, evidenceKind: category.evidenceKind });
  }
  return [...emissions.values()];
}

/** The emissions no compatibility row of their producer version declares. */
export function undeclaredEmissions(
  emissions: readonly DerivedEmission[],
  declarations: readonly Pick<ProducerCompatibility, "producerId" | "producerVersion" | "origin" | "field" | "outputCode" | "evidenceKinds">[],
): readonly string[] {
  return emissions
    .filter((emission) => !declarations.some((declared) =>
      declared.producerId === emission.producerId &&
      declared.producerVersion === emission.producerVersion &&
      declared.origin === "derived" &&
      declared.field === emission.field &&
      (declared.outputCode === null || declared.outputCode === emission.outputCode) &&
      declared.evidenceKinds.includes(emission.evidenceKind)))
    .map((emission) => `${emission.producerId}@${emission.producerVersion} ${emission.field}=${emission.outputCode} on ${emission.evidenceKind}`)
    .sort();
}
