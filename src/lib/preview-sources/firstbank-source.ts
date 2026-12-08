import { createHash } from "node:crypto";
import type {
  PreviewAccount,
  PreviewBalanceObservation,
  PreviewCreditAccount,
  PreviewCreditCollection,
  PreviewLocalDate,
  PreviewPurchase,
  PreviewStatement,
  PreviewTimeDeposit,
  PreviewTimeDepositCollection,
  PreviewTransaction,
} from "../../ledger/pglite/preview-financial-data.ts";
import { SourceUnavailableError } from "../automation/source-access.ts";
import { FIRSTBANK_LOGIN_URL, playwrightFirstbankPage } from "./firstbank-page.ts";
import { calibratedCaptchaSolver, FIRSTBANK_CAPTCHA_FAMILY } from "./preview-captcha.ts";
import type { PreviewProductAbsence } from "./product-collection.ts";
import type { PreviewSource } from "./registry.ts";
import { PREVIEW_SOURCE_INSTITUTIONS } from "./source-id.ts";
import {
  currencyCode,
  decimalSum,
  exactDecimal,
  fail,
  isZeroDecimal,
  localDate,
  observedAt,
  optionalText,
  parseSourceJson,
  record,
  records,
  requireDeviceRegistration,
  solveChallengeRound,
  taipeiMonthWindow,
  unsignedDecimal,
  type PreviewCaptchaSolver,
  type SourceRecord,
} from "./source-kit.ts";
import type { PreviewWorkflowContext } from "./workflow.ts";

const MONTHS = 3;
const CAPTCHA_LENGTH = 4;
// all-set-tw queries at most ten accounts; more than that is treated as a list this source cannot read whole.
const MAX_QUERY_ACCOUNTS = 10;
const OVERVIEW = "acntReview1";
const HISTORY = "010103";
const CURRENCY_ALIASES: Readonly<Record<string, string>> = {
  NTD: "TWD", "NT$": "TWD", "新臺幣": "TWD", "新台幣": "TWD", "臺幣": "TWD", "台幣": "TWD",
  "美元": "USD", "美金": "USD", "日圓": "JPY", "日元": "JPY", "日幣": "JPY", "歐元": "EUR", "人民幣": "CNY",
  "港幣": "HKD", "港元": "HKD", "澳幣": "AUD", "英鎊": "GBP", "加幣": "CAD", "加拿大幣": "CAD", "瑞士法郎": "CHF",
  "新加坡幣": "SGD", "紐幣": "NZD", "紐西蘭幣": "NZD", "南非幣": "ZAR", "瑞典幣": "SEK", "泰銖": "THB",
};

const KEY = {
  idNumber: "PREVIEW_FIRSTBANK_DEPOSIT_ID_NUMBER",
  userCode: "PREVIEW_FIRSTBANK_DEPOSIT_USER_CODE",
  password: "PREVIEW_FIRSTBANK_DEPOSIT_PASSWORD",
} as const;

/** One HTML response the site's own page loaded: the deposit overview or a transaction history. */
export type FirstbankCapture = Readonly<{ endpoint: string; status: number; date: string | null; text: string }>;

export type FirstbankSignInOutcome =
  | Readonly<{ kind: "signed-in" }>
  | Readonly<{ kind: "refused"; message: string }>
  | Readonly<{ kind: "no-outcome" }>;

export type FirstbankQueryAccount = Readonly<{ value: string; label: string }>;

export type FirstbankCredentials = Readonly<{ idNumber: string; userCode: string; password: string; captcha: string }>;

/**
 * What the card functions loaded: every card member system response (`sendCMSQRY*`
 * and the `/cmsweb/Home/Logout` page) in arrival order, and a dialog or alert the
 * bank showed instead of card data.
 */
export type FirstbankCardPages = Readonly<{ captures: readonly FirstbankCapture[]; notice: string | null }>;

/** First Bank's web banking renders server-side HTML in frames, so the source drives the page and reads its responses. */
export type FirstbankPage = Readonly<{
  captchaImage(): Promise<Buffer>;
  signIn(credentials: FirstbankCredentials): Promise<FirstbankSignInOutcome>;
  depositOverview(): Promise<FirstbankCapture>;
  queryAccounts(): Promise<readonly FirstbankQueryAccount[]>;
  /** `start` and `end` are Taipei dates as YYYY/MM/DD. */
  transactions(account: FirstbankQueryAccount, range: Readonly<{ start: string; end: string }>): Promise<FirstbankCapture>;
  /** Opens 帳單查詢 (F1632), 近期繳款 (F1633), and 未出帳消費 (F1634) in turn. Ends the iBank session for a person without a card. */
  cardPages(): Promise<FirstbankCardPages>;
  signOut(): Promise<void>;
}>;

export type FirstbankPageOpener = <T>(context: PreviewWorkflowContext, startUrl: string, use: (page: FirstbankPage) => Promise<T>) => Promise<T>;

const OTHER_SESSION = /MULTI_SESSION_LOGIN|重[複覆]登入|前次連線|duplicate login|previous log ?out|已登入.*無法操作|無法操作.*已登入|未正常登出|未完成.{0,6}登出|目前已有登入|使用者已登入|帳號已在.{0,12}登入/iu;

async function signInFailure(context: PreviewWorkflowContext, outcome: FirstbankSignInOutcome): Promise<never> {
  if (outcome.kind !== "refused") return fail("unexpected-response", "the sign-in outcome was not readable");
  const message = outcome.message;
  if (OTHER_SESSION.test(message)) return fail("session-conflict", "signed in elsewhere");
  if (/驗證碼|請正確的點擊登入按鈕/u.test(message)) return fail("verification-rejected", "CAPTCHA rejected");
  if (/簡訊|OTP|裝置綁定|裝置認證|約定/iu.test(message)) return requireDeviceRegistration(context, "First Bank asks to verify this device");
  if (/密碼|代號|身分證|統編|帳號密碼不符|錯誤次數/u.test(message)) return fail("sign-in-rejected", "credentials rejected");
  if (/維護/u.test(message)) throw new SourceUnavailableError();
  return fail("unexpected-response", "the sign-in message was not recognized");
}

type HtmlRow = Readonly<{ rowClass: string; cells: readonly string[] }>;

const ENTITIES: Readonly<Record<string, string>> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function plainText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/giu, (entity, decimal?: string, hex?: string, name?: string) =>
      decimal ? String.fromCodePoint(Number(decimal)) : hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : ENTITIES[name!.toLowerCase()] ?? entity)
    .replace(/[\s\u00a0\u3000]+/gu, " ")
    .trim();
}

function htmlRows(html: string): HtmlRow[] {
  return [...html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/giu)].map(([, attributes = "", body = ""]) => ({
    rowClass: /\bclass\s*=\s*["']([^"']*)["']/iu.exec(attributes)?.[1]?.trim() ?? "",
    cells: [...body.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)].map(([, cell = ""]) => plainText(cell)),
  }));
}

const isResultRow = (row: HtmlRow) => /(?:^|\s)ResultContent(?:\s|$)/iu.test(row.rowClass);
const isBlank = (value: string | undefined) => value === undefined || /^[\s\-—–－﹣]*$/u.test(value);
const NO_DATA = /查無(?:資料|符合)|無符合資料|沒有資料|no\s+data|no\s+records?/iu;
// Not observed on First Bank: any next-page or row-limit notice means the page shows a partial list.
const TRUNCATED = /下一頁|下頁|次頁|更多資料|超過\s*\d*\s*筆|僅(?:顯示|提供)\s*\d*\s*筆|next\s+page/iu;

const label = (cell: string) => cell.toLowerCase().replace(/[\s:：()（）【】「」、,./\\_-]+/gu, "");
const column = (labels: readonly string[], patterns: readonly RegExp[]) => {
  const index = labels.findIndex((candidate) => patterns.some((pattern) => pattern.test(candidate)));
  return index >= 0 ? index : undefined;
};

const ACCOUNT_RUN = /(?<!\d)\d[\d*Xx#\-\s]{4,}\d(?!\d)/gu;

/** The account number in a cell or option text, kept with its mask characters and without separators. */
function accountIdentity(value: string): string | null {
  const candidates = (value.match(ACCOUNT_RUN) ?? []).filter((run) => run.replace(/\D/gu, "").length >= 6);
  const longest = candidates.sort((left, right) => right.length - left.length)[0];
  return longest ? longest.replace(/[\s-]/gu, "").toUpperCase() : null;
}

function observeTable(context: PreviewWorkflowContext, capture: FirstbankCapture, expected: string): Readonly<{ rows: HtmlRow[]; text: string }> {
  const rows = htmlRows(capture.text);
  context.preview.observe({ endpoint: capture.endpoint, status: capture.status, body: { rows } });
  if (!capture.endpoint.includes(expected)) return fail("unexpected-response", `expected ${expected}, captured ${capture.endpoint}`);
  if (capture.status < 200 || capture.status >= 300) return fail("unexpected-response", `${expected} answered HTTP ${capture.status}`);
  const text = plainText(capture.text);
  if (TRUNCATED.test(text)) return fail("incomplete-data", `${expected} shows a next-page or row-limit notice`);
  return { rows, text };
}

/** Each header row with the result rows that follow it, up to the next header. */
function sections<T>(rows: readonly HtmlRow[], header: (labels: readonly string[]) => T | undefined): { header: T; rows: HtmlRow[] }[] {
  const found: { header: T; rows: HtmlRow[] }[] = [];
  for (const row of rows) {
    const parsed = header(row.cells.map(label));
    if (parsed !== undefined) found.push({ header: parsed, rows: [] });
    else found.at(-1)?.rows.push(row);
  }
  return found;
}

type OverviewHeader = Readonly<{ account: number; currency: number; balance: number; available: number | undefined; type: number | undefined }>;

function overviewHeader(labels: readonly string[]): OverviewHeader | undefined {
  const account = column(labels, [/帳號/, /帳戶號碼/, /^account(?:no|number)?(?:and)?(?:nickname)?$/]);
  const currency = column(labels, [/幣別/, /^currency$/, /^ccy$/]);
  const balance = column(labels, [/帳面餘額/, /存款餘額/, /^餘額$/, /ledger(?:book)?balance/, /bookbalance/, /^balance$/]);
  if (account === undefined || currency === undefined || balance === undefined) return undefined;
  return {
    account,
    currency,
    balance,
    available: column(labels, [/可用餘額/, /可動用/, /^available(?:balance)?$/]),
    type: column(labels, [/帳戶類別/, /帳戶類型/, /帳別/, /^accounttype$/, /accountcategory/]),
  };
}

type DepositEntry = Readonly<{
  identity: string;
  nickname: string | null;
  term: boolean;
  currency: string;
  balance: string;
  available: string | null;
}>;

function nicknameFrom(cell: string): string | null {
  const rest = cell.replace(ACCOUNT_RUN, " ").replace(/[()（）【】[\]：:|]/gu, " ").replace(/\s+/gu, " ").trim();
  return isBlank(rest) ? null : rest;
}

const TERM = /定存|定期|存單|time\s*deposit/iu;

/**
 * Every deposit row of the overview. `termGap` names why the overview cannot
 * show its time-deposit list complete, or is null when every row was classified.
 */
type DepositOverview = Readonly<{ entries: readonly DepositEntry[]; termGap: string | null }>;

function depositEntries(rows: readonly HtmlRow[], text: string): DepositOverview {
  const found = sections(rows, overviewHeader);
  if (found.length === 0) return NO_DATA.test(text) ? { entries: [], termGap: null } : fail("unexpected-response", `${OVERVIEW} has no deposit table header`);
  const entries = new Map<string, DepositEntry>();
  let termGap: string | null = null;
  for (const [sectionIndex, section] of found.entries()) {
    const { header } = section;
    for (const [rowIndex, row] of section.rows.entries()) {
      const field = `${OVERVIEW}.table[${sectionIndex}].row[${rowIndex}]`;
      const accountCell = row.cells[header.account] ?? "";
      const identity = accountIdentity(accountCell);
      const typeCell = header.type === undefined ? "" : row.cells[header.type] ?? "";
      if (identity === null) {
        if (TERM.test(typeCell)) termGap ??= `${field} names a time deposit without a readable account number`;
        continue;
      }
      if (/信用卡|金融卡|visa|master|credit/iu.test(typeCell)) continue;
      const currencyCell = row.cells[header.currency];
      const balanceCell = row.cells[header.balance];
      // all-set-tw: card rows carry the account but a dash for currency and balance.
      if (isBlank(currencyCell) && isBlank(balanceCell)) {
        if (TERM.test(typeCell)) termGap ??= `${field} names a time deposit without a currency or balance`;
        continue;
      }
      // Without a 帳戶類別 column no row can be told apart as a time deposit.
      if (header.type === undefined) termGap ??= `${OVERVIEW}.table[${sectionIndex}] has no account type column`;
      const availableCell = header.available === undefined ? undefined : row.cells[header.available];
      const entry: DepositEntry = {
        identity,
        nickname: nicknameFrom(accountCell),
        term: TERM.test(typeCell),
        currency: currencyCode(currencyCell, `${field}.currency`, CURRENCY_ALIASES),
        balance: exactDecimal(balanceCell, `${field}.balance`),
        available: isBlank(availableCell) ? null : exactDecimal(availableCell, `${field}.available`),
      };
      const key = `${identity}:${entry.currency}`;
      const previous = entries.get(key);
      if (previous && JSON.stringify(previous) !== JSON.stringify(entry)) return fail("unexpected-response", `${OVERVIEW} repeats an account and currency with different content`);
      entries.set(key, entry);
    }
  }
  return { entries: [...entries.values()], termGap };
}

type HistoryHeader = Readonly<{
  date: number;
  debit: number | undefined;
  credit: number | undefined;
  amount: number | undefined;
  balance: number | undefined;
  currency: number | undefined;
  descriptions: readonly number[];
}>;

function historyHeader(labels: readonly string[]): HistoryHeader | undefined {
  const date = column(labels, [/交易日期/, /交易日/, /^日期$/, /transactiondate/, /txndate/, /^date$/]);
  if (date === undefined) return undefined;
  const debit = column(labels, [/支出/, /提款/, /^withdraw(?:al)?(?:amount)?$/, /^debit(?:amount)?$/]);
  const credit = column(labels, [/存入/, /^deposit(?:amount)?$/, /^credit(?:amount)?$/]);
  const amount = column(labels, [/交易金額/, /^金額$/, /transactionamount/, /^amount$/]);
  if (debit === undefined && credit === undefined && amount === undefined) return undefined;
  const descriptions = [
    column(labels, [/摘要/, /^summary$/, /^particulars?$/]),
    column(labels, [/備註/, /說明/, /^memo$/, /^remarks?$/, /^description$/]),
    column(labels, [/交易類別/, /^類別$/, /交易種類/, /transactiontype/]),
  ].filter((index): index is number => index !== undefined);
  return {
    date,
    debit,
    credit,
    amount,
    balance: column(labels, [/餘額/, /結餘/, /^balance$/]),
    currency: column(labels, [/幣別/, /^currency$/, /^ccy$/]),
    descriptions,
  };
}

/** First Bank shows dates as YYYY/MM/DD or the ROC year (115/10/03), optionally with a time. */
function firstbankDate(value: string | undefined, field: string) {
  const match = /^(\d{3,4})[/.-](\d{1,2})[/.-](\d{1,2})(.*)$/u.exec(value?.trim() ?? "");
  if (!match) return localDate(value, field);
  const [, year, month, day, rest] = match as unknown as [string, string, string, string, string];
  const gregorian = year.length === 3 ? String(Number(year) + 1911) : year;
  return localDate(`${gregorian}/${month.padStart(2, "0")}/${day.padStart(2, "0")}${rest}`, field);
}

type HistoryRow = Readonly<{ currency: string | null; transaction: Omit<PreviewTransaction, "currency"> }>;

function side(cell: string | undefined, field: string): string | null {
  if (isBlank(cell)) return null;
  const amount = exactDecimal(cell, field);
  return isZeroDecimal(amount) ? null : amount;
}

function historyRows(rows: readonly HtmlRow[], text: string, field: string): HistoryRow[] {
  const found = sections(rows, historyHeader);
  if (found.length === 0) return NO_DATA.test(text) ? [] : fail("unexpected-response", `${field} has no transaction table header`);
  const occurrences = new Map<string, number>();
  const parsed: HistoryRow[] = [];
  for (const [sectionIndex, section] of found.entries()) {
    const { header } = section;
    for (const [rowIndex, row] of section.rows.entries()) {
      if (!isResultRow(row)) continue;
      if (row.cells.length === 1 && NO_DATA.test(row.cells[0] ?? "")) continue;
      const rowField = `${field}.table[${sectionIndex}].row[${rowIndex}]`;
      const postedAt = firstbankDate(row.cells[header.date], `${rowField}.date`);
      const debit = header.debit === undefined ? null : side(row.cells[header.debit], `${rowField}.debit`);
      const credit = header.credit === undefined ? null : side(row.cells[header.credit], `${rowField}.credit`);
      let amount: string;
      let direction: PreviewTransaction["direction"];
      if (header.debit !== undefined || header.credit !== undefined) {
        if ((debit === null) === (credit === null)) return fail("unexpected-response", `${rowField} sets both or neither of the debit and credit columns`);
        amount = (credit ?? debit)!;
        direction = credit !== null ? "inflow" : "outflow";
      } else {
        amount = exactDecimal(row.cells[header.amount!], `${rowField}.amount`);
        direction = "unknown";
      }
      const currencyCell = header.currency === undefined ? undefined : row.cells[header.currency];
      const currency = isBlank(currencyCell) ? null : currencyCode(currencyCell, `${rowField}.currency`, CURRENCY_ALIASES);
      const balanceCell = header.balance === undefined ? undefined : row.cells[header.balance];
      const balance = isBlank(balanceCell) ? "" : exactDecimal(balanceCell, `${rowField}.balance`);
      const descriptions = [...new Set(header.descriptions.map((index) => row.cells[index]).filter((cell): cell is string => !isBlank(cell)))];
      // First Bank rows carry no transaction id, so the key is the row's content plus its occurrence order.
      const identity = [postedAt.value, direction, amount, currency ?? "", balance, ...descriptions].join("\u0000");
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      parsed.push({
        currency,
        transaction: {
          sourceRowKey: `${postedAt.value.slice(0, 10)}:${createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 16)}:${occurrence}`,
          amount,
          direction,
          postedAt,
          description: descriptions.length > 0 ? descriptions.join(" · ") : null,
        },
      });
    }
  }
  return parsed;
}

function pageAccountIdentity(text: string): string | null {
  for (const match of text.matchAll(/(?:帳號|帳戶|account(?:\s*(?:no\.?|number))?)\s*[：:]?\s*([^\s，,；;|<]+)/giu)) {
    const identity = accountIdentity(match[1] ?? "");
    if (identity) return identity;
  }
  return null;
}

const slashDate = (date: string) => date.replaceAll("-", "/");

type Overview = DepositOverview & Readonly<{ asOf: ReturnType<typeof observedAt> }>;

async function readOverview(context: PreviewWorkflowContext, page: FirstbankPage, collectedAt: string): Promise<Overview> {
  const capture = await page.depositOverview();
  const table = observeTable(context, capture, OVERVIEW);
  return { ...depositEntries(table.rows, table.text), asOf: observedAt(capture.date, collectedAt) };
}

function entryBalances(entry: DepositEntry, asOf: Overview["asOf"]): PreviewBalanceObservation[] {
  const balances: PreviewBalanceObservation[] = [{ kind: "current", amount: entry.balance, currency: entry.currency, observedAt: asOf }];
  if (entry.available !== null) balances.push({ kind: "available", amount: entry.available, currency: entry.currency, observedAt: asOf });
  return balances;
}

const entryLabel = (entry: DepositEntry) =>
  `第一銀行 ${entry.nickname ?? (entry.term ? "定存" : "存款")} ${entry.identity.slice(-4)}${entry.currency === "TWD" ? "" : ` ${entry.currency}`}`;

async function collectDeposits(context: PreviewWorkflowContext, page: FirstbankPage, overview: Overview, collectedAt: string): Promise<PreviewAccount[]> {
  const { entries, asOf } = overview;
  const demand = entries.filter((entry) => !entry.term);
  const options = await page.queryAccounts();
  if (options.length > MAX_QUERY_ACCOUNTS) return fail("incomplete-data", `the transaction query lists ${options.length} accounts, more than ${MAX_QUERY_ACCOUNTS}`);
  const listed = options.map((option, index) => {
    const identity = accountIdentity(option.label);
    if (identity === null || !entries.some((entry) => entry.identity === identity))
      return fail("unexpected-response", `transaction query account ${index} is not in the deposit overview`);
    return { option, identity };
  });
  if (demand.some((entry) => !listed.some((query) => query.identity === entry.identity)))
    return fail("incomplete-data", "a demand deposit account is missing from the transaction query list");
  // Time deposits are balance-only, so an account the overview holds only as a time deposit is not queried.
  const queried = listed.filter((query) => demand.some((entry) => entry.identity === query.identity));

  const window = taipeiMonthWindow(collectedAt, MONTHS);
  const range = { start: slashDate(window.start), end: slashDate(window.end) };
  const transactions = new Map<DepositEntry, PreviewTransaction[]>();
  for (const [index, { option, identity }] of queried.entries()) {
    const field = `${HISTORY}[${index}]`;
    const history = observeTable(context, await page.transactions(option, range), HISTORY);
    const shown = pageAccountIdentity(history.text);
    if (shown !== null && shown !== identity) return fail("unexpected-response", `${field} shows another account than the one queried`);
    const candidates = demand.filter((entry) => entry.identity === identity);
    for (const [rowIndex, row] of historyRows(history.rows, history.text, field).entries()) {
      const currency = row.currency ?? (candidates.length === 1 ? candidates[0]!.currency : fail("missing-currency", `${field} row ${rowIndex} has no currency and its account holds several`));
      const entry = candidates.find((candidate) => candidate.currency === currency)
        ?? fail("unexpected-response", `${field} row ${rowIndex} is in a currency its account does not hold`);
      transactions.set(entry, [...transactions.get(entry) ?? [], { ...row.transaction, currency }]);
    }
  }

  return demand.map((entry) => ({
    sourceAccountKey: `demand:${entry.identity}:${entry.currency}`,
    displayLabel: entryLabel(entry),
    currency: entry.currency,
    type: "depository",
    balances: entryBalances(entry, asOf),
    transactions: transactions.get(entry) ?? [],
  }));
}

/**
 * The overview is one unpaged table, read whole: a truncation notice fails it,
 * and every row is classified by its 帳戶類別 cell. Its time-deposit rows are
 * the complete time-deposit list unless a row could not be classified.
 */
function collectTimeDeposits(overview: Overview, collectedAt: string): PreviewTimeDepositCollection {
  if (overview.termGap !== null) return fail("incomplete-data", overview.termGap);
  const deposits = overview.entries.filter((entry) => entry.term).map((entry): PreviewTimeDeposit => ({
    // The deposit product wrote time deposits under this key, so the same row moves to time_deposit.
    sourceAccountKey: `term:${entry.identity}:${entry.currency}`,
    displayLabel: entryLabel(entry),
    currency: entry.currency,
    balances: entryBalances(entry, overview.asOf),
    principal: null,
    interestRate: null,
    maturityDate: null,
  }));
  return { collectedAt, completeness: "complete", deposits };
}

const decimalSign = (value: string) => (isZeroDecimal(value) ? 0 : value.startsWith("-") ? -1 : 1);

/** First Bank card amounts may end in `-` or sit in parentheses when negative, such as `1,200-` or `(1,200)`. */
function cardDecimal(value: unknown, field: string): string {
  if (typeof value !== "string") return fail("malformed-amount", `${field} is not a decimal lexeme`);
  const lexeme = value.trim();
  const negative = /^\(.*\)$/u.exec(lexeme) ? lexeme.slice(1, -1).trim() : /-$/u.test(lexeme) ? lexeme.slice(0, -1).trim() : null;
  if (negative === null) return exactDecimal(lexeme, field);
  if (/^[+-]/u.test(negative)) return fail("malformed-amount", `${field} is signed twice`);
  const amount = exactDecimal(negative, field);
  return isZeroDecimal(amount) ? amount : `-${amount}`;
}

const CARD_QUERY = /sendcmsqry(\d{4})$/iu;
const CARD_MEMBER_LOGOUT = /\/cmsweb\/home\/logout$/iu;
const BILL = "0014";
const PAYMENTS = "0006";
const UNBILLED = "0008";
const BILL_DATES = "9999";
// all-set-tw saw these exact RETURNDESC and REFRETURNDESC texts from an account without a card.
const NO_CARD_DESCRIPTIONS = new Set(["查無卡人", "查無卡片資訊"]);
// all-set-tw's isNoCreditCardMessage: a message that opens by saying the person holds no card, not an application hint.
const NO_CARD_MESSAGE =
  /^(?:您)?(?:目前)?(?:(?:尚未|未|沒有|無)(?:持有|申辦|申請)?(?:本行)?信用卡|沒有(?:本行)?有效卡|非(?:本行)?(?:信用卡)?(?:持卡人|卡友)|非(?:本行)?信用卡客戶)(?=[，,。.!！；;]|$)/u;
const isNoCardMessage = (value: unknown) =>
  typeof value === "string" && NO_CARD_MESSAGE.test(value.replace(/\s+/gu, "").replace(/^\d{4}[:：]/u, ""));
const isNoCardDescription = (value: unknown) =>
  isNoCardMessage(value) || (typeof value === "string" && NO_CARD_DESCRIPTIONS.has(value.trim()));
// Statement lines that total or announce rather than record a purchase, as all-set-tw skips them.
const CARD_SUMMARY = /小計|合計|總計|本期金額|前期帳單|^一銀自動扣款$|記名式.*卡號|將於.*自動扣繳/iu;

const CONSUME_DATE_FIELDS = ["TransDate", "TxnDate", "TxDate", "ConsumeDate", "PurchaseDate", "TradeDate"] as const;
const POSTING_DATE_FIELDS = ["AcctDate", "PostingDate", "ValueDate"] as const;
const PURCHASE_AMOUNT_FIELDS = ["AcctAmount", "TransAmount", "Amount", "LocalAmount", "TxnAmount", "TWDAmount", "NTDAmount", "NTAmount", "BillAmount"] as const;
const STATEMENT_AMOUNT_FIELDS = ["TotalAmount", "StatementAmount", "CurrentPeriodAmount"] as const;

const fieldKey = (name: string) => name.toLowerCase().replace(/[\s_\-:]/gu, "");

/** The first named property that holds a non-blank value, matched case- and separator-insensitively as all-set-tw does. */
function cardField(value: SourceRecord, names: readonly string[]): unknown {
  const keys = new Map(Object.keys(value).map((key) => [fieldKey(key), key] as const));
  for (const name of names) {
    const key = keys.get(fieldKey(name));
    const found = key === undefined ? undefined : value[key];
    if (found !== undefined && found !== null && !(typeof found === "string" && isBlank(found))) return found;
  }
  return undefined;
}

function cardKey(value: SourceRecord, field: string): string | null {
  const cardNo = cardField(value, ["CardNo"]);
  if (cardNo === undefined) return null;
  return /(\d{4})$/u.exec(String(cardNo).replace(/\D/gu, ""))?.[1] ?? fail("unexpected-response", `${field}.CardNo has no last four digits`);
}

const isDateText = (value: unknown) => typeof value === "string" && /^(?:\d{3,4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{8})(?:\D|$)/u.test(value.trim());
const dateOnly = (value: unknown, field: string) => firstbankDate(typeof value === "string" ? value : undefined, field).value.slice(0, 10);

/** `YYYY-MM` from 2026-10, 202610, 115/10, or a full date. */
function billingPeriod(value: unknown, field: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (isDateText(raw)) return dateOnly(raw, field).slice(0, 7);
  const match = /^(\d{3,4})[/.-]?(\d{1,2})$/u.exec(raw);
  const month = Number(match?.[2]);
  if (!match || month < 1 || month > 12) return fail("unexpected-response", `${field} is not a billing period`);
  const year = match[1]!.length === 3 ? Number(match[1]) + 1911 : Number(match[1]);
  return `${year}-${String(month).padStart(2, "0")}`;
}

type CardRow = Readonly<{
  card: string | null;
  currency: string;
  consumedAt: PreviewLocalDate;
  postingDate: string | null;
  /** Signed: a trailing minus or parentheses in the source make it negative. */
  amount: string;
  description: string | null;
}>;

/**
 * `currency` is the statement's for a billed row; an unbilled row (`null`) carries its own.
 * A zero amount moves no money and has no direction, so the row is left out
 * (ADR 0168), but only after its other fields are read, so an unsupported
 * value on it still fails.
 */
function cardRow(value: SourceRecord, field: string, currency: string | null, card: string | null): CardRow | null {
  const consumed = cardField(value, CONSUME_DATE_FIELDS);
  const amount = cardField(value, PURCHASE_AMOUNT_FIELDS);
  const description = optionalText(cardField(value, ["TransDetail", "Description", "Memo"]));
  const summary = description !== null && CARD_SUMMARY.test(description.replace(/\s+/gu, ""));
  if (summary || (consumed === undefined && amount === undefined)) return null;
  if (consumed === undefined) return fail("unexpected-response", `${field} has no consume date`);
  const signed = cardDecimal(amount, `${field}.amount`);
  const posted = cardField(value, POSTING_DATE_FIELDS);
  const row: CardRow = {
    card: cardKey(value, field) ?? card,
    currency: currency ?? currencyCode(cardField(value, ["Currency"]), `${field}.Currency`, CURRENCY_ALIASES),
    consumedAt: firstbankDate(String(consumed), `${field}.consumeDate`),
    postingDate: posted === undefined ? null : dateOnly(posted, `${field}.postingDate`),
    amount: signed,
    description,
  };
  return isZeroDecimal(signed) ? null : row;
}

type CardBill = Readonly<{
  card: string | null;
  currency: string;
  period: string;
  closingDate: string;
  /** `null` when the due date is only a status text, so the statement is not written. */
  dueDate: string | null;
  amount: string;
  minimumPayment: string | null;
  creditLimit: string | null;
  rows: readonly CardRow[];
}>;

function cardBill(value: SourceRecord, field: string): CardBill {
  const nested = cardField(value, ["Records"]);
  const entries = nested === undefined ? [] : records(nested, `${field}.Records`);
  const card = cardKey(value, field) ?? entries.map((entry, index) => cardKey(entry, `${field}.Records[${index}]`)).find((key) => key !== null) ?? null;
  const currency = currencyCode(cardField(value, ["Currency"]), `${field}.Currency`, CURRENCY_ALIASES);
  const closing = cardField(value, ["BillDate", "StatementClosingDate", "StatementDate"]);
  if (!isDateText(closing)) return fail("unexpected-response", `${field} has no statement closing date`);
  const amount = cardField(value, STATEMENT_AMOUNT_FIELDS);
  if (amount === undefined) return fail("unexpected-response", `${field} has no statement amount`);
  const due = cardField(value, ["PayEndDate", "PaymentDueDate"]);
  const minimum = cardField(value, ["MinAmount", "MinimumPayment"]);
  const limit = cardField(value, ["CreditAmount", "CreditLimit"]);
  return {
    card,
    currency,
    period: billingPeriod(cardField(value, ["BillingPeriod", "BillYM", "BillDate"]), `${field}.BillingPeriod`),
    closingDate: dateOnly(closing, `${field}.BillDate`),
    dueDate: isDateText(due) ? dateOnly(due, `${field}.PayEndDate`) : null,
    amount: cardDecimal(amount, `${field}.TotalAmount`),
    minimumPayment: minimum === undefined ? null : cardDecimal(minimum, `${field}.MinAmount`),
    creditLimit: limit === undefined ? null : cardDecimal(limit, `${field}.CreditAmount`),
    rows: entries.flatMap((entry, index) => cardRow(entry, `${field}.Records[${index}]`, currency, card) ?? []),
  };
}

type CardPayment = Readonly<{ card: string | null; currency: string; date: string; amount: string }>;

function cardPayment(value: SourceRecord, field: string): CardPayment | null {
  const date = cardField(value, ["PayDate", "PaymentDate"]);
  const amount = cardField(value, ["Amount", "PaymentAmount"]);
  if (date === undefined && amount === undefined) return null;
  if (date === undefined) return fail("unexpected-response", `${field} has no payment date`);
  const paid = cardDecimal(amount, `${field}.Amount`);
  if (paid.startsWith("-")) return fail("unexpected-response", `${field} is a negative payment`);
  return {
    card: cardKey(value, field),
    currency: currencyCode(cardField(value, ["Currency"]), `${field}.Currency`, CURRENCY_ALIASES),
    date: dateOnly(date, `${field}.PayDate`),
    amount: paid,
  };
}

type CardEnvelope = Readonly<{ code: string; noCard: boolean; content: SourceRecord | null }>;

function cardEnvelope(context: PreviewWorkflowContext, capture: FirstbankCapture): CardEnvelope {
  const code = CARD_QUERY.exec(capture.endpoint)?.[1] ?? fail("unexpected-response", `unexpected card endpoint ${capture.endpoint}`);
  let body: unknown = null;
  try {
    if (capture.status < 200 || capture.status >= 300) return fail("unexpected-response", `CMSQRY${code} answered HTTP ${capture.status}`);
    body = parseSourceJson(capture.text, capture.endpoint);
  } finally {
    context.preview.observe({ endpoint: capture.endpoint, status: capture.status, body });
  }
  const root = record(body, `CMSQRY${code}`);
  const head = record(cardField(root, ["HEAD"]), `CMSQRY${code}.HEAD`);
  const messageId = optionalText(cardField(head, ["MSGID"]));
  if (messageId !== null && !messageId.includes(code)) return fail("unexpected-response", `CMSQRY${code} answered ${messageId}`);
  if (isNoCardDescription(cardField(head, ["RETURNDESC"])) || isNoCardDescription(cardField(head, ["REFRETURNDESC"])))
    return { code, noCard: true, content: null };
  const returnCode = optionalText(cardField(head, ["RETURNCODE", "STATUSCODE"]));
  if (returnCode !== null && !/^0{1,4}$/u.test(returnCode)) return fail("unexpected-response", `CMSQRY${code} returned code ${returnCode}`);
  return { code, noCard: false, content: record(cardField(root, ["CONTENT"]), `CMSQRY${code}.CONTENT`) };
}

/** The list each card response carries; repeated responses (all-set-tw merges CMSQRY0006 pages) are concatenated, identical ones once. */
function cardList(envelopes: readonly CardEnvelope[], code: string, key: string): SourceRecord[] | null {
  const answered = envelopes.filter((envelope) => envelope.code === code && envelope.content !== null);
  if (answered.length === 0) return null;
  const seen = new Set<string>();
  return answered.flatMap((envelope, index) => {
    const list = records(cardField(envelope.content!, [key]) ?? fail("unexpected-response", `CMSQRY${code} has no ${key}`), `CMSQRY${code}[${index}].${key}`);
    const identity = JSON.stringify(list);
    if (seen.has(identity)) return [];
    seen.add(identity);
    return list;
  });
}

const cardMask = (card: string) => `****-${card}`;

/** The day after the closing date one calendar month earlier: First Bank cycles are monthly (an assumption). */
function cycleStart(closingDate: string): string {
  const [year, month, day] = closingDate.split("-").map(Number) as [number, number, number];
  const lastOfPrevious = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  const previous = new Date(Date.UTC(year, month - 2, Math.min(day, lastOfPrevious)));
  return new Date(previous.getTime() + 86_400_000).toISOString().slice(0, 10);
}

async function collectCards(
  context: PreviewWorkflowContext,
  pages: FirstbankCardPages,
  collectedAt: string,
): Promise<PreviewCreditCollection | PreviewProductAbsence> {
  const isLogout = (capture: FirstbankCapture) => CARD_MEMBER_LOGOUT.test(capture.endpoint);
  for (const capture of pages.captures.filter(isLogout))
    context.preview.observe({ endpoint: capture.endpoint, status: capture.status, body: { rows: htmlRows(capture.text) } });
  const envelopes = pages.captures.filter((capture) => !isLogout(capture)).map((capture) => cardEnvelope(context, capture));
  // all-set-tw: the card member system logs out a person without a card before it answers any card query.
  const firstAnswer = pages.captures.find((capture) => CARD_QUERY.exec(capture.endpoint)?.[1] !== BILL_DATES);
  const loggedOutFirst = firstAnswer !== undefined && isLogout(firstAnswer);
  if (pages.notice !== null && !isNoCardMessage(pages.notice)) return fail("unexpected-response", "the card pages showed an unrecognized message");

  const bills = cardList(envelopes, BILL, "BillRecords");
  const payments = cardList(envelopes, PAYMENTS, "Records");
  const unbilled = cardList(envelopes, UNBILLED, "Records");
  if (pages.notice !== null || loggedOutFirst || envelopes.some((envelope) => envelope.noCard)) {
    if ([bills, payments, unbilled].some((list) => list !== null && list.length > 0))
      return fail("unexpected-response", "the card pages report no card and card data together");
    return { absent: "not_held" };
  }
  const datesEmpty = envelopes.some((envelope) => envelope.code === BILL_DATES && envelope.content !== null
    && String(cardField(envelope.content, ["ResultCount"]) ?? "") === "0" && optionalText(cardField(envelope.content, ["Result"])) === null);
  if (bills === null && !datesEmpty) return fail("incomplete-data", "no CMSQRY0014 statement response and no empty bill-date list");
  if (payments === null) return fail("incomplete-data", "no CMSQRY0006 payment response");
  if (unbilled === null) return fail("incomplete-data", "no CMSQRY0008 unbilled response");

  const statements = (bills ?? []).map((value, index) => cardBill(value, `CMSQRY0014.BillRecords[${index}]`));
  const paid = payments.flatMap((value, index) => cardPayment(value, `CMSQRY0006.Records[${index}]`) ?? []);
  const pending = unbilled.flatMap((value, index) => cardRow(value, `CMSQRY0008.Records[${index}]`, null, null) ?? []);

  const purchases = [...statements.flatMap((bill) => bill.rows), ...pending];
  // Direction from the sign is used only when this collection shows both signs (see the First Bank section of preview-sources.md).
  const signs = new Set(purchases.map((row) => decimalSign(row.amount)));
  const signed = signs.has(1) && signs.has(-1);
  const occurrences = new Map<string, number>();
  const purchase = (row: CardRow, statementKey: string | null): PreviewPurchase => {
    const kind = statementKey === null ? "unbilled" : "billed";
    const identity = [kind, statementKey ?? "", row.card ?? "", row.consumedAt.value, row.postingDate ?? "", row.amount, row.currency, row.description ?? ""].join("\u0000");
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return {
      sourceRowKey: `${kind}:${row.consumedAt.value.slice(0, 10)}:${createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 16)}:${occurrence}`,
      amount: signed ? unsignedDecimal(row.amount) : row.amount,
      currency: row.currency,
      direction: signed ? (row.amount.startsWith("-") ? "inflow" : "outflow") : "unknown",
      posting: statementKey !== null
        ? { status: "posted", billing: "billed", postingDate: row.postingDate }
        // An unbilled row with a posting date has posted; one without is still an authorization.
        : row.postingDate !== null ? { status: "posted", billing: "unbilled", postingDate: row.postingDate } : { status: "pending" },
      consumedAt: row.consumedAt,
      sourceCardKey: row.card,
      statementKey,
      bankReference: null,
      description: row.description,
    };
  };

  const currencies = [...new Set([...statements.map((bill) => bill.currency), ...pending.map((row) => row.currency)])].sort();
  const accounts = currencies.map((currency): PreviewCreditAccount => {
    const ownBills = statements.filter((bill) => bill.currency === currency).sort((left, right) => left.closingDate.localeCompare(right.closingDate));
    if (new Set(ownBills.map((bill) => bill.period)).size !== ownBills.length)
      return fail("unexpected-response", `CMSQRY0014 repeats a ${currency} billing period`);
    const ownPending = pending.filter((row) => row.currency === currency);
    const latest = ownBills.at(-1);
    // A payment counts toward the latest statement once that statement has closed.
    const paidAmount = latest === undefined ? null
      : decimalSum(paid.filter((payment) => payment.currency === currency && payment.date > latest.closingDate).map((payment) => [1, payment.amount] as const));
    const unbilledAmount = decimalSum(ownPending.map((row) => [1, row.amount] as const));
    const cards = [...new Set([
      ...ownBills.flatMap((bill) => [bill.card, ...bill.rows.map((row) => row.card)]),
      ...ownPending.map((row) => row.card),
      ...paid.filter((payment) => payment.currency === currency).map((payment) => payment.card),
    ].filter((card): card is string => card !== null))].sort();
    return {
      sourceAccountKey: `card:${currency}`,
      displayLabel: `第一銀行 信用卡${currency === "TWD" ? "" : ` ${currency}`}`,
      currency,
      creditLimit: latest?.creditLimit ?? null,
      cards: cards.map((card) => ({ sourceCardKey: card, cardMask: cardMask(card), displayLabel: null })),
      balances: latest === undefined || paidAmount === null ? [] : [{
        amount: decimalSum([[1, latest.amount], [-1, paidAmount], [1, unbilledAmount]]),
        currency,
        observedAt: { at: collectedAt, source: "collection-time" },
        basis: { kind: "statement-minus-paid-plus-unbilled", statementAmount: latest.amount, paidAmount, unbilledAmount },
      }],
      purchases: [...ownBills.flatMap((bill) => bill.rows.map((row) => purchase(row, bill.period))), ...ownPending.map((row) => purchase(row, null))],
      statements: ownBills.flatMap((bill): PreviewStatement[] => bill.dueDate === null ? [] : [{
        statementKey: bill.period,
        cycleStart: cycleStart(bill.closingDate),
        cycleEnd: bill.closingDate,
        closingDate: bill.closingDate,
        dueDate: bill.dueDate,
        amount: bill.amount,
        currency,
        minimumPayment: bill.minimumPayment,
        billingPeriod: bill.period,
        paidAmount: bill === latest ? paidAmount : null,
        paid: bill === latest && paidAmount !== null ? decimalSign(decimalSum([[1, paidAmount], [-1, bill.amount]])) >= 0 : null,
        noPaymentNeeded: null,
      }]),
    };
  });
  return accounts.length === 0 ? { absent: "no_data" } : { collectedAt, accounts };
}

export function createFirstbankSource(options: Readonly<{ page?: FirstbankPageOpener; solveCaptcha?: PreviewCaptchaSolver }> = {}): PreviewSource {
  const open = options.page ?? playwrightFirstbankPage;
  return {
    id: "firstbank-deposit",
    institution: PREVIEW_SOURCE_INSTITUTIONS["firstbank-deposit"],
    products: ["deposit", "time_deposit", "credit_card"],
    displayName: { en: "First Bank (preview)", "zh-TW": "第一銀行（預覽）" },
    searchAliases: ["First Bank", "First Commercial Bank", "FCB", "第一銀行", "一銀", "第一商業銀行"],
    credentialFields: [
      { key: KEY.idNumber, label: { en: "Taiwan ID number", "zh-TW": "身分證字號" }, input: "text", redaction: "partial" },
      { key: KEY.userCode, label: { en: "User code", "zh-TW": "使用者代號" }, input: "text", redaction: "partial" },
      { key: KEY.password, label: { en: "Password", "zh-TW": "密碼" }, input: "password", redaction: "full" },
    ],
    setupGuide: {
      summary: {
        en: "Its image verification runs on your device; an unaccepted challenge stops the run before sign-in.",
        "zh-TW": "圖形驗證在你的裝置上執行；辨識未通過時，執行會在登入前停止。",
      },
      requirements: [{
        en: "A First Bank iBank (個人網路銀行) login. Credit cards are read through iBank's 信用卡 functions.",
        "zh-TW": "可登入第一銀行個人網路銀行的帳號。信用卡資料經由網路銀行的信用卡功能讀取。",
      }],
      steps: [{ en: "Enter the ID number, user code, and password you use to sign in to First Bank iBank.", "zh-TW": "輸入登入第一銀行個人網路銀行使用的身分證字號、使用者代號與密碼。" }],
      links: [{
        id: "firstbank-ibank",
        label: { en: "First Bank iBank", "zh-TW": "第一銀行個人網路銀行" },
        url: FIRSTBANK_LOGIN_URL,
        allowedHosts: ["ibank.firstbank.com.tw"],
      }],
    },
    sessionTakeover: {
      notice: {
        en: "First Bank allows one iBank sign-in at a time. A sync fails while you are signed in to iBank elsewhere, and after a sync you may need to wait before signing in again.",
        "zh-TW": "第一銀行個人網路銀行同一時間只允許一處登入。你在其他地方登入時同步會失敗，同步後也可能需要稍候才能再次登入。",
      },
    },
    startUrl: FIRSTBANK_LOGIN_URL,
    async run(context, input) {
      await context.event("authentication", "started", "authentication-started");
      const solve = options.solveCaptcha ?? calibratedCaptchaSolver(FIRSTBANK_CAPTCHA_FAMILY);
      return open(context, input.startUrl, async (page) => {
        let submitted = false;
        try {
          const captcha = await solveChallengeRound(context, solve, async () =>
            ({ image: await page.captchaImage(), charset: "alphanumeric", expectedLength: CAPTCHA_LENGTH }), 1);
          submitted = true;
          const outcome = await page.signIn({
            idNumber: input.credentials[KEY.idNumber] ?? "",
            userCode: input.credentials[KEY.userCode] ?? "",
            password: input.credentials[KEY.password] ?? "",
            captcha,
          });
          if (outcome.kind !== "signed-in") return await signInFailure(context, outcome);
          await context.event("authentication", "completed", "authentication-completed");
          await context.event("collection", "started", "collection-started");
          const collectedAt = context.now();
          // Deposits and time deposits are declared first, so they are read before the card member system, which can end the iBank session.
          let read: Promise<Overview> | null = null;
          const overview = () => read ??= readOverview(context, page, collectedAt);
          const output = await context.preview.collect({
            deposit: async () => ({ collectedAt, accounts: await collectDeposits(context, page, await overview(), collectedAt) }),
            time_deposit: async () => collectTimeDeposits(await overview(), collectedAt),
            credit_card: async () => collectCards(context, await page.cardPages(), collectedAt),
          });
          await context.event("collection", "completed", "collection-completed");
          return output;
        } finally {
          if (submitted) await page.signOut().catch(() => undefined);
        }
      });
    },
  };
}

export const FIRSTBANK_PREVIEW_SOURCE = createFirstbankSource();
