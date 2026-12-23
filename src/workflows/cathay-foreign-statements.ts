import { createHash, randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { z } from "zod";
import { frameScope } from "./frame-scope.ts";
import {
  type CathayStrictSourceOptions,
  type CathaySession,
  cathayApiResponse,
  fetchCathayApiSourceText,
} from "./cathay-statements.ts";
import {
  admitForeignCurrencyDepositCapture,
  type ForeignCurrencyDepositCaptureInput,
} from "../ledger/canonical/foreign-currency-deposit-admission.ts";
import { collapseSourceWhitespace } from "../lib/automation/source-text.ts";

const FOREIGN_STATEMENTS_URL =
  "https://www.cathaybk.com.tw/OnlineBanking/FAcctInq/R0102_FAcctDtlInq_Qry";

/** The dates Cathay's foreign API is asked for, as YYYY-MM-DD, both inclusive. */
export type CathayForeignQueryRange = Readonly<{ startDate: string; endDate: string }>;

type CathayApiResponse<T> = {
  content?: Partial<T> & {
    datas?: T[];
    detailAccounts?: T[];
    transferDetails?: T[];
  };
  success?: boolean;
  returnCode?: string;
  returnDesc?: string;
};

type CathayJsonParseContext = { source: string };

/**
 * Parse a provider JSON response without converting numeric tokens through a
 * binary JavaScript number first.  The reviver's third argument is the source
 * lexeme, so values such as 10.00 and 31.50 remain exact decimal strings for
 * canonical admission.
 */
export function parseCathayApiJson<T>(source: string): T {
  const reviver = function (
    this: unknown,
    _key: string,
    value: unknown,
  ): unknown {
    const context = arguments[2] as CathayJsonParseContext | undefined;
    if (typeof value !== "number") return value;
    if (!context || typeof context.source !== "string")
      throw new Error("Cathay API numeric response lacks lexical evidence.");
    return context.source;
  };
  return JSON.parse(source, reviver) as T;
}

type CathayForeignCurrency = {
  currencyCode?: string;
  currency?: string;
  currencyName?: string;
};

export type CathayForeignAccount = {
  account: string;
  currencyList?: CathayForeignCurrency[];
  nickName?: string | null;
  demandType?: string;
};

export const CATHAY_FOREIGN_ACCOUNT_NUMBER_EVIDENCE_VERSION =
  "cathay/foreign-account/account-number-v1" as const;

export type CathayForeignAccountNumberEvidence = Readonly<{
  value: string;
  kind: "depository-account";
  evidenceVersion: typeof CATHAY_FOREIGN_ACCOUNT_NUMBER_EVIDENCE_VERSION;
  sourceField: "R_ACCT_Q_DetailAccount content.detailAccounts[].account";
}>;

type CathayForeignTransferInfo = {
  /** The row's place in this response's list. It shifts between syncs, so it is no identity (ADR 0180). */
  sequenceNumber?: number | string;
  transferDate?: string;
  txntDate?: string;
  debitCreditType?: string;
  amount?: number | string | null;
  balance?: number | string | null;
  custName?: string;
  memo?: string;
  exRate?: string;
};

export type CathayForeignTransferResult = {
  currencyCode?: string;
  transferInfos?: CathayForeignTransferInfo[];
  /** Set only when the successful provider response explicitly covers this currency. */
  zeroResultAuthority?: "provider-explicit-no-data";
};

export type CathayForeignStatementObserver = (
  account: CathayForeignAccount,
  currency: string,
  statement: CathayForeignTransferResult,
) => void;

function toAsciiDigits(value: string): string {
  return value.replace(/[０-９]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xff10 + 0x30),
  );
}

function digitsOnly(value: string): string {
  return toAsciiDigits(value).replace(/\D/g, "");
}

/**
 * The foreign-account API returns the provider account field directly.  Keep
 * opaque or masked values as source keys only; they do not satisfy the
 * account-number identifier contract.
 */
export function deriveCathayForeignAccountNumberEvidence(
  accountNumber: string,
): CathayForeignAccountNumberEvidence | null {
  const value = collapseSourceWhitespace(accountNumber).normalize("NFKC");
  if (!/^\d{6,24}$/u.test(value)) return null;
  return {
    value,
    kind: "depository-account",
    evidenceVersion: CATHAY_FOREIGN_ACCOUNT_NUMBER_EVIDENCE_VERSION,
    sourceField: "R_ACCT_Q_DetailAccount content.detailAccounts[].account",
  };
}

function maskAccountLabel(value: string): string {
  return collapseSourceWhitespace(value).replace(/[0-9０-９]{4,}/g, (digits) => {
    const normalized = toAsciiDigits(digits);
    return `${"*".repeat(Math.max(4, normalized.length - 4))}${normalized.slice(-4)}`;
  });
}

function normalizeDate(value: string | null | undefined): string {
  const text = collapseSourceWhitespace(value);
  const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}/${compact[2]}/${compact[3]}`;

  const date = text.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
  if (date) return `${date[1]}/${date[2]}/${date[3]}`;

  return text;
}

function foreignSummary(info: CathayForeignTransferInfo): string {
  return [info.debitCreditType, info.custName]
    .map((value) => collapseSourceWhitespace(value))
    .filter(Boolean)
    .join(" ");
}

function matchesAccountFilter(
  account: { label: string; value: string },
  filters: string[],
): boolean {
  if (filters.length === 0) return true;

  const normalizedLabel = toAsciiDigits(account.label).toLowerCase();
  const normalizedValue = toAsciiDigits(account.value).toLowerCase();
  const accountDigits = digitsOnly(`${account.label} ${account.value}`);

  return filters.some((filter) => {
    const normalizedFilter = toAsciiDigits(filter).toLowerCase().trim();
    const filterDigits = digitsOnly(filter);
    return (
      normalizedLabel.includes(normalizedFilter) ||
      normalizedValue.includes(normalizedFilter) ||
      (filterDigits.length > 0 && accountDigits.endsWith(filterDigits))
    );
  });
}

function matchesCurrencyFilter(
  currency: CathayForeignCurrency,
  filters: string[],
): boolean {
  if (filters.length === 0) return true;

  const haystack = [
    currency.currency,
    currency.currencyCode,
    currency.currencyName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return filters.some((filter) =>
    haystack.includes(toAsciiDigits(filter).toLowerCase().trim()),
  );
}

function currencyCodeOf(currency: CathayForeignCurrency): string | undefined {
  return currency.currency ?? currency.currencyCode;
}

async function openForeignStatementsPage(page: Page, signal: AbortSignal): Promise<void> {
  const scope = frameScope(page, signal);
  await scope.withSignal((signal) => page.goto(FOREIGN_STATEMENTS_URL, { waitUntil: "domcontentloaded", signal }));
  await scope.withSignal((signal) => page.waitForLoadState("domcontentloaded", { signal }));
}

function functionSeqNo(): string {
  return `${Date.now()}${randomUUID()}`;
}

function foreignAccountLabel(account: CathayForeignAccount): string {
  return collapseSourceWhitespace(
    [account.account, account.nickName, account.demandType]
      .filter(Boolean)
      .join(" "),
  );
}

function exactCathayAmount(
  value: number | string | null | undefined,
  label: string,
): string {
  if (value === null || value === undefined || String(value).trim() === "")
    throw new Error(`Cathay foreign row is missing ${label}.`);
  if (typeof value === "number")
    throw new Error(
      `Cathay foreign ${label} must remain an exact decimal string.`,
    );
  const source = String(value);
  if (!/^(?:0|[1-9]\d*|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(source))
    throw new Error(`Cathay foreign ${label} is not an exact decimal.`);
  return source.replaceAll(",", "");
}

function cathaySequence(value: number | string | undefined): string {
  if (value === undefined || value === null)
    throw new Error("Cathay foreign row lacks source sequence identity.");
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value))
      throw new Error(
        "Cathay foreign numeric sequence must be a safe integer; exact identifiers must be strings.",
      );
    return String(value);
  }
  const sequence = collapseSourceWhitespace(value);
  if (!sequence)
    throw new Error("Cathay foreign row lacks source sequence identity.");
  return sequence;
}

function cathayDirection(value: string | undefined): "inflow" | "outflow" {
  const type = collapseSourceWhitespace(value).toUpperCase();
  if (
    type === "D" ||
    type.includes("DEBIT") ||
    /支出|扣|提出|轉出|匯出|買/.test(type)
  )
    return "outflow";
  if (
    type === "C" ||
    type.includes("CREDIT") ||
    /存入|收入|轉入|匯入|賣/.test(type)
  )
    return "inflow";
  throw new Error(
    "Cathay foreign row lacks an explicit debit/credit direction.",
  );
}

/** Convert one provider response into the shared exact canonical capture seam. */
export function buildCathayForeignCurrencyCaptureInput(
  account: CathayForeignAccount,
  currency: string,
  bounds: CathayForeignQueryRange,
  statement: CathayForeignTransferResult,
  observedAt = new Date().toISOString(),
  captureOccurrenceId = "",
  zeroResultAuthority?: "provider-explicit-no-data",
): ForeignCurrencyDepositCaptureInput {
  const baseCaptureOccurrenceId = captureOccurrenceId.trim();
  if (!baseCaptureOccurrenceId)
    throw new Error("Cathay foreign capture occurrence identity is required.");
  const currencyCode = collapseSourceWhitespace(
    statement.currencyCode ?? currency,
  ).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode))
    throw new Error("Cathay foreign statement lacks a source currency.");
  const resolvedZeroResultAuthority =
    zeroResultAuthority ?? statement.zeroResultAuthority;
  if (
    (statement.transferInfos?.length ?? 0) === 0 &&
    resolvedZeroResultAuthority !== "provider-explicit-no-data"
  )
    throw new Error(
      "Cathay foreign empty capture requires provider-explicit-no-data terminal evidence.",
    );
  const listPlaces = new Set<string>();
  const rowsAlike = new Map<string, number>();
  return {
    source: "cathay",
    accountNo: account.account,
    accountNumber: deriveCathayForeignAccountNumberEvidence(account.account),
    sourceConnectionKey: "cathay-foreign-current-login",
    identityEpochKey: "cathay-foreign-current-identity",
    accountType: "depository",
    captureCurrencyScope: { kind: "currency", currency: currencyCode },
    captureOccurrenceId: `${baseCaptureOccurrenceId}:${currencyCode}`,
    zeroResultAuthority: resolvedZeroResultAuthority,
    observedAt,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    completeness: "complete-range",
    records: (statement.transferInfos ?? []).map((info) => {
      const listPlace = cathaySequence(info.sequenceNumber);
      if (listPlaces.has(listPlace))
        throw new Error("Cathay foreign response repeats a row's sequence number.");
      listPlaces.add(listPlace);
      const amount = exactCathayAmount(info.amount, "amount");
      const balanceAfter = exactCathayAmount(info.balance, "balance");
      const observedDate = normalizeDate(
        info.transferDate ?? info.txntDate,
      ).replaceAll("/", "-");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(observedDate))
        throw new Error("Cathay foreign row lacks a source transaction date.");
      const reportedRateText = collapseSourceWhitespace(info.exRate);
      const content = {
        amount,
        direction: cathayDirection(info.debitCreditType),
        currencyEvidence: { kind: "scope" as const, currency: currencyCode },
        balanceAfter,
        sourceTime: { localDate: observedDate, precision: "date" as const },
        originalAmount: { amount, currency: currencyCode },
        sourceReportedRate: reportedRateText
          ? {
              rate: exactCathayAmount(reportedRateText, "reported rate"),
              baseCurrency: currencyCode,
              quoteCurrency: "TWD",
              observedOn: observedDate,
            }
          : null,
        description: foreignSummary(info) || null,
        sourcePayload: {
          memo: info.memo ?? "",
          exchangeRate: info.exRate ?? "",
        },
      };
      const digest = createHash("sha256").update(JSON.stringify(content)).digest("base64url");
      const nth = (rowsAlike.get(digest) ?? 0) + 1;
      rowsAlike.set(digest, nth);
      const sequence = nth === 1 ? digest : `${digest}#${nth}`;
      return { sourceKey: `${account.account}:${currencyCode}:${sequence}`, sequence, ...content };
    }),
  };
}

export type CathayForeignCanonicalCaptureCollector = Readonly<{
  captureOccurrenceId: string;
  captures: readonly ForeignCurrencyDepositCaptureInput[];
  reset: () => void;
  onStatement: CathayForeignStatementObserver;
}>;

/** Keep provider collection and canonical admission on one reusable seam.
 * Retries reset the pending batch before recollecting; only a successfully
 * completed attempt is committed by the workflow that owns the retry. */
export function createCathayForeignCanonicalCaptureCollector(
  range: CathayForeignQueryRange,
  captureOccurrenceId: string = randomUUID(),
  observedAt: () => string = () => new Date().toISOString(),
): CathayForeignCanonicalCaptureCollector {
  const captures: ForeignCurrencyDepositCaptureInput[] = [];
  return {
    captureOccurrenceId,
    captures,
    reset: () => {
      captures.length = 0;
    },
    onStatement: (account, currency, statement) => {
      if (
        (statement.transferInfos?.length ?? 0) > 0 ||
        statement.zeroResultAuthority === "provider-explicit-no-data"
      ) {
        captures.push(
          buildCathayForeignCurrencyCaptureInput(
            account,
            currency,
            range,
            statement,
            observedAt(),
            captureOccurrenceId,
            statement.zeroResultAuthority,
          ),
        );
      }
    },
  };
}

const CATHAY_FOREIGN_ACCOUNT_PATH =
  "/OnlineBankingApi/ClientForeign/Api/ClientForeign/R_ACCT_Q_DetailAccount";
const CATHAY_FOREIGN_TRANSFER_DETAIL_PATH =
  "/OnlineBankingApi/ClientForeign/Api/ClientForeign/R_ACCT_Q_TransferDetail";

/** The foreign account list and each account's transfer details. */
const CATHAY_FOREIGN_STATEMENT_RESPONSE = cathayApiResponse("Cathay foreign statement", [
  CATHAY_FOREIGN_ACCOUNT_PATH,
  CATHAY_FOREIGN_TRANSFER_DETAIL_PATH,
]);

/** Execute foreign statements and current balances through one child RPC
 * client. Only foreign captures that committed may feed current-balance items.
 */
class CathayForeignApiClient {
  private readonly page: Page;
  private readonly source: CathayStrictSourceOptions;

  constructor(page: Page, source: CathayStrictSourceOptions) {
    this.page = page;
    this.source = source;
  }

  async fetchForeignAccounts(
    session: CathaySession,
    accountFilters: string[],
    currencyFilters: string[],
  ): Promise<CathayForeignAccount[]> {
    const response = await this.apiPost<CathayForeignAccount>(
      CATHAY_FOREIGN_ACCOUNT_PATH,
      session,
      {
        functionSeqNo: functionSeqNo(),
        content: {
          customerId: session.customerId,
          isNickNameRequired: false,
        },
      },
    );
    const accounts = (response.content?.detailAccounts ?? [])
      .map((account) => ({
        ...account,
        currencyList: (account.currencyList ?? []).filter((currency) =>
          matchesCurrencyFilter(currency, currencyFilters),
        ),
      }))
      .filter((account) => account.account && account.currencyList.length > 0)
      .filter((account) =>
        matchesAccountFilter(
          { label: foreignAccountLabel(account), value: account.account },
          accountFilters,
        ),
      );

    if (accounts.length === 0) {
      throw new Error("No Cathay foreign-currency account options matched.");
    }

    return accounts;
  }

  async fetchTransferDetails(
    session: CathaySession,
    account: CathayForeignAccount,
    bounds: CathayForeignQueryRange,
  ): Promise<CathayForeignTransferResult[]> {
    const currencyList = (account.currencyList ?? [])
      .map(currencyCodeOf)
      .filter((currency): currency is string => Boolean(currency));
    if (currencyList.length === 0) {
      throw new Error(
        `No currencies selected for ${maskAccountLabel(account.account)}.`,
      );
    }

    const response = await this.apiPost<CathayForeignTransferResult>(
      CATHAY_FOREIGN_TRANSFER_DETAIL_PATH,
      session,
      {
        functionSeqNo: functionSeqNo(),
        content: {
          custID: session.customerId,
          account: account.account,
          currencyList,
          startDate: bounds.startDate,
          endDate: bounds.endDate,
        },
      },
    );

    return (response.content?.transferDetails ?? []).map((statement) => ({
      ...statement,
      ...(statement.transferInfos?.length === 0
        ? { zeroResultAuthority: "provider-explicit-no-data" as const }
        : {}),
    }));
  }

  private async apiPost<T>(
    path: string,
    session: Pick<CathaySession, "jwtToken">,
    body: unknown,
  ): Promise<CathayApiResponse<T>> {
    const responseText = await fetchCathayApiSourceText(
      this.page,
      CATHAY_FOREIGN_STATEMENT_RESPONSE,
      path,
      session.jwtToken,
      body,
      this.source,
    );
    const result = parseCathayApiJson<CathayApiResponse<T>>(responseText);

    if (!result.success) {
      throw new Error(
        `Cathay API failed: ${result.returnCode ?? "unknown"} ${result.returnDesc ?? ""}`.trim(),
      );
    }

    return result;
  }
}

export type CathayForeignStatementsClient = Readonly<{
  fetchForeignAccounts(
    session: CathaySession,
    accountFilters: string[],
    currencyFilters: string[],
  ): Promise<CathayForeignAccount[]>;
  fetchTransferDetails(
    session: CathaySession,
    account: CathayForeignAccount,
    range: CathayForeignQueryRange,
  ): Promise<CathayForeignTransferResult[]>;
}>;

export type CathayForeignFinancialCollection = Readonly<{
  captures: readonly ForeignCurrencyDepositCaptureInput[];
  selectedStatementCount: number;
  rowCount: number;
  accountKeys: readonly string[];
}>;

/** Collect and admit all selected foreign account/currency responses in
 * memory. The returned captures are not committed and no files are written. */
export async function collectCathayForeignFinancialCaptures(
  page: Page,
  range: CathayForeignQueryRange,
  accountFilters: string[],
  currencyFilters: string[],
  cathaySession: CathaySession,
  options: Readonly<{
    source: CathayStrictSourceOptions;
    observedAt?: () => string;
    captureOccurrenceId?: string;
    client?: CathayForeignStatementsClient;
    preparePage?: (page: Page) => Promise<void>;
  }>,
): Promise<CathayForeignFinancialCollection> {
  const { signal } = options.source;
  signal.throwIfAborted();
  await (options.preparePage ?? ((page) => openForeignStatementsPage(page, signal)))(page);
  const apiClient =
    options.client ?? new CathayForeignApiClient(page, options.source);
  const accounts = await apiClient.fetchForeignAccounts(
    cathaySession,
    accountFilters,
    currencyFilters,
  );
  const collector = createCathayForeignCanonicalCaptureCollector(
    range,
    options.captureOccurrenceId,
    options.observedAt,
  );
  let selectedStatementCount = 0;
  let rowCount = 0;
  for (const account of accounts) {
    signal.throwIfAborted();
    const currencies = (account.currencyList ?? [])
      .map(currencyCodeOf)
      .filter((currency): currency is string => Boolean(currency));
    if (currencies.length === 0) {
      throw new Error(
        "Cathay foreign account source omitted selected currencies.",
      );
    }
    const statements = await apiClient.fetchTransferDetails(
      cathaySession,
      account,
      range,
    );
    const statementsByCurrency = new Map<string, CathayForeignTransferResult>();
    for (const statement of statements) {
      const currency = collapseSourceWhitespace(statement.currencyCode);
      if (!currency || statementsByCurrency.has(currency)) {
        throw new Error(
          "Cathay foreign source has a missing or duplicate currency response.",
        );
      }
      statementsByCurrency.set(currency, statement);
    }
    if (
      statementsByCurrency.size !== currencies.length ||
      currencies.some(
        (currency) => !statementsByCurrency.has(collapseSourceWhitespace(currency)),
      )
    ) {
      throw new Error(
        "Cathay foreign source omitted a selected account/currency response.",
      );
    }
    for (const currency of currencies) {
      signal.throwIfAborted();
      const statement = statementsByCurrency.get(collapseSourceWhitespace(currency));
      if (!statement) {
        throw new Error(
          "Cathay foreign selected account/currency response is incomplete.",
        );
      }
      if (
        (statement.transferInfos?.length ?? 0) === 0 &&
        statement.zeroResultAuthority !== "provider-explicit-no-data"
      ) {
        throw new Error(
          "Cathay foreign empty source lacks explicit no-data authority.",
        );
      }
      collector.onStatement(account, currency, statement);
      selectedStatementCount += 1;
      rowCount += statement.transferInfos?.length ?? 0;
    }
  }
  if (
    selectedStatementCount === 0 ||
    collector.captures.length !== selectedStatementCount
  ) {
    throw new Error("Cathay foreign selected source set is incomplete.");
  }
  collector.captures.forEach((capture) => {
    try {
      admitForeignCurrencyDepositCapture(capture);
    } catch {
      throw new Error(
        "Cathay foreign source admission rejected a selected account/currency.",
      );
    }
  });
  return {
    captures: collector.captures,
    selectedStatementCount,
    rowCount,
    accountKeys: [
      ...new Set(collector.captures.map((capture) => capture.accountNo)),
    ],
  };
}
