import { errors, type APIRequestContext, type Locator, type Page, type Response } from "playwright";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  admitCanonicalInvestmentCapture,
  investmentTransactionDirection,
  YUANTA_FOREIGN_SETTLEMENT_CONTRACT_VERSION,
  type InvestmentFundingEvidence,
  type InvestmentTransactionAction,
  type InvestmentValidatedCapture,
} from "../ledger/canonical/investment-financial-admission.ts";
import {
  assignYuantaInvestmentTransactionOccurrences,
  buildYuantaInvestmentCapture,
  YUANTA_TRADE_ACCOUNT_NUMBER_EVIDENCE_VERSION,
  YUANTA_TRADE_BROKERAGE_ACCOUNT_NUMBER_EVIDENCE_VERSION,
  type YuantaCanonicalInvestmentRow,
  type YuantaTradeAccountNumberEvidence,
} from "../ledger/canonical/yuanta-investment-adapters.ts";
import {
  deriveYuantaForeignSettlementLinkageKey,
  isYuantaForeignSettlementMarketCode,
  YUANTA_FOREIGN_SETTLEMENT_LINKAGE_CONTRACT_VERSION,
  YUANTA_FOREIGN_SETTLEMENT_MARKET_CONTRACT_VERSION,
  YUANTA_FOREIGN_SETTLEMENT_MARKET_US_EQUITY,
  type YuantaForeignSettlementMarketCode,
} from "../ledger/canonical/investment-funding-contract.ts";
import { deriveSourceConnectionIdentityKey } from "../ledger/canonical/source-connection-identity.ts";
import { ExternalPrerequisiteUnavailableError } from "../lib/automation/external-prerequisite.ts";
import { ProviderProtocolOutdatedError } from "../lib/automation/source-access.ts";
import {
  YUANTA_TRADE_AUDIO_SEMANTIC_ID,
  YUANTA_TRADE_CAPTCHA_CHALLENGE_SELECTOR as YUANTA_TRADE_CAPTCHA_MODAL_SELECTOR,
  YUANTA_TRADE_CAPTCHA_CHECKBOX_SELECTOR,
  YUANTA_TRADE_CAPTCHA_CHECKBOX_SEMANTIC_ID,
  YUANTA_TRADE_CAPTCHA_CHECKBOX_STAGE_ID,
  YUANTA_TRADE_CAPTCHA_IMAGE_SELECTOR,
  YUANTA_TRADE_CAPTCHA_SUBMIT_SELECTOR,
  YUANTA_TRADE_CHALLENGE_CONTROL_SEMANTIC_ID,
  YUANTA_TRADE_CHALLENGE_SUBMIT_SEMANTIC_ID,
} from "../lib/automation/yuanta-trade-captcha.ts";
import type { VerificationStage } from "../lib/automation/verification-stage.ts";
import {
  sourceStructure,
  type SourceStructure,
  type SourceStructureCostRefusal,
  type SourceStructureCostRows,
  type SourceStructureDeclaredColumn,
  type SourceStructureDirection,
  type SourceStructureSignCounts,
  type SourceStructureSignRows,
} from "../lib/automation/source-structure.ts";
import type { WorkflowContext, WorkflowContextWith } from "../lib/automation/workflow-executor.ts";
import type { CollectionPeriod } from "../lib/automation/collection-period.ts";
import {
  YUANTA_TRADE_CREDENTIAL_FIELDS,
  YUANTA_TRADE_PRODUCTS,
  YUANTA_TRADE_SOURCE,
} from "../lib/automation/server/sources/yuanta-trade.ts";
import type { VerifiedRunInput, VerifiedWorkflowEntry } from "../lib/automation/server/verified-entry.ts";
import { frameScope, type FrameScope } from "./frame-scope.ts";
import { signIn, type ShellPlan } from "./sign-in.ts";
import type { ProductCollectionHandle, ProductCollectionSummary } from "../lib/automation/product-collection.ts";
import { admitInvestments, stageCanonicalInvestments } from "./canonical-investment-staging.ts";
import { productRunResult, type WorkflowRunResult } from "../lib/automation/workflow-run-result.ts";
import type { ProviderResponseDeclaration } from "./provider-response.ts";

export {
  YUANTA_TRADE_CAPTCHA_IMAGE_SELECTOR,
  YUANTA_TRADE_CAPTCHA_MODAL_SELECTOR,
  YUANTA_TRADE_CAPTCHA_SUBMIT_SELECTOR,
};

export const YUANTA_TRADE_LOGIN_URL =
  "https://global.yuanta.com.tw/NexusWebTrade/Login/OTPLogin?urlid=6020";

export function yuantaTradeCaptchaCheckbox(page: Page) {
  return page.locator(".check-area");
}

export function yuantaTradeCaptchaModal(page: Page) {
  return page.locator(YUANTA_TRADE_CAPTCHA_MODAL_SELECTOR).first();
}

export function yuantaTradeCaptchaImages(modal: Locator) {
  return modal.locator(YUANTA_TRADE_CAPTCHA_IMAGE_SELECTOR);
}

export function yuantaTradeCaptchaSubmit(modal: Locator) {
  return modal.locator(YUANTA_TRADE_CAPTCHA_SUBMIT_SELECTOR).first();
}

export function deriveYuantaTradeAccountNumberEvidence(
  accountNumber: string,
): YuantaTradeAccountNumberEvidence | null {
  const value = accountNumber.trim().normalize("NFKC");
  const isNumericAccount = /^\d{6,24}$/u.test(value);
  const isBrokerageAccount = /^\d{3}C-\d{7}$/u.test(value);
  if (!isNumericAccount && !isBrokerageAccount) return null;
  return {
    value,
    kind: "brokerage-account",
    evidenceVersion: isBrokerageAccount
      ? YUANTA_TRADE_BROKERAGE_ACCOUNT_NUMBER_EVIDENCE_VERSION
      : YUANTA_TRADE_ACCOUNT_NUMBER_EVIDENCE_VERSION,
    sourceField: isBrokerageAccount ? "BrkAccount_C50" : "CSV account_number",
  };
}

export function yuantaTradeAudioAssistanceStage(
  authPage: Page,
): VerificationStage {
  return {
    stageId: "yuanta-trade-audio-verification",
    title: "Enter the YuanTa Trade audio verification code",
    challengeKind: "audio-captcha" as const,
    challengeAudioSource: {
      id: "audio-challenge",
      label: "Verification audio challenge",
      semanticId: YUANTA_TRADE_AUDIO_SEMANTIC_ID,
    },
    charset: "digits" as const,
    expectedAnswerLength: 6,
    targets: [
      {
        id: "audio-code-input",
        label: "Verification code",
        semanticId: "yuanta-trade.login.audio-code-input",
        modes: ["type"] as const,
        locator: authPage.locator("#verificationCode"),
      },
    ],
    contextRegions: [
      {
        id: "audio-verification",
        label: "Audio verification controls",
        semanticId: "yuanta-trade.login.audio-verification",
      },
    ],
    completion: { mode: "inline", targetIds: ["audio-code-input"] },
    focus: {
      targetId: "audio-code-input",
      contextRegionIds: ["audio-verification"],
      initialZoom: 1.15,
    },
  };
}

export function yuantaTradeCaptchaCheckboxAssistanceStage(
  authPage: Page,
): VerificationStage {
  return {
    stageId: YUANTA_TRADE_CAPTCHA_CHECKBOX_STAGE_ID,
    title: "Complete the YuanTa Trade CAPTCHA checkbox",
    challengeKind: "checkbox",
    targets: [{
      id: "captcha-checkbox",
      label: "CAPTCHA checkbox",
      semanticId: YUANTA_TRADE_CAPTCHA_CHECKBOX_SEMANTIC_ID,
      modes: ["click"],
      locator: yuantaTradeCaptchaCheckbox(authPage),
    }],
    contextRegions: [{
      id: "captcha-control",
      label: "CAPTCHA control",
      semanticId: "yuanta-trade.login.captcha-control",
    }],
    completion: { mode: "independent", targetIds: ["captcha-checkbox"] },
    focus: {
      targetId: "captcha-checkbox",
      contextRegionIds: ["captcha-control"],
      initialZoom: 1.15,
    },
  };
}

export async function yuantaTradeImageAssistanceStage(
  authPage: Page,
): Promise<VerificationStage> {
  const modal = yuantaTradeCaptchaModal(authPage);
  const images = yuantaTradeCaptchaImages(modal);
  const imageCount = Math.min(await images.count(), 12);
  if (imageCount === 0) {
    throw new Error("YuanTa Trade image challenge is unavailable.");
  }
  const targets = Array.from({ length: imageCount }, (_, index) => ({
    id: `challenge-image-${index + 1}`,
    label: `Challenge image ${index + 1}`,
    semanticId: YUANTA_TRADE_CHALLENGE_CONTROL_SEMANTIC_ID,
    modes: ["click"] as const,
    locator: images.nth(index),
  }));
  targets.push({
    id: "challenge-submit",
    label: "Verify challenge",
    semanticId: YUANTA_TRADE_CHALLENGE_SUBMIT_SEMANTIC_ID,
    modes: ["click"],
    locator: yuantaTradeCaptchaSubmit(modal),
  });
  return {
    stageId: "yuanta-trade-challenge",
    title: "Select the requested YuanTa Trade challenge images",
    challengeKind: "image-selection",
    targets,
    contextRegions: [{
      id: "image-challenge",
      label: "Image challenge",
      semanticId: "yuanta-trade.login.challenge-region",
      locator: modal,
    }],
    challengeImageRegion: {
      id: "challenge-image-grid",
      label: "YuanTa Trade image challenge",
      semanticId: "yuanta-trade.login.challenge-image",
      locator: images.first(),
    },
    completion: { mode: "inline", targetIds: ["challenge-submit"] },
    focus: {
      targetId: targets[0]!.id,
      contextRegionIds: ["image-challenge"],
      initialZoom: 1.15,
    },
  };
}

const holdingTypeSchema = z.enum([
  "Stock",
  "SecuritiesLending",
  "UnlimitedUseLending",
  "Ledger",
  "Futures",
  "Oversea",
  "Wealth",
  "Bond",
  "Derivative",
  "InternationalSecurities",
]);

const tradeTypeSchema = z.enum([
  "StockTrade",
  "SecuritiesLendingTrade",
  "UnlimitedUseLendingTrade",
  "LedgerTrade",
  "FuturesTrade",
  "OverseaTrade",
  "WealthTrade",
  "BondTrade",
  "DerivativeTrade",
  "InternationalSecuritiesTrade",
]);

const yuantaTradeInputSchema = z.object({
  accountIndex: z.number().int().default(-1),
  includeHoldings: z.boolean().default(true),
  includeTrades: z.boolean().default(true),
  holdingTypes: z.array(holdingTypeSchema).default(holdingTypeSchema.options),
  tradeTypes: z.array(tradeTypeSchema).default(tradeTypeSchema.options),
});

type YuantaTradeVerifiedInput = VerifiedRunInput<typeof YUANTA_TRADE_CREDENTIAL_FIELDS, typeof YUANTA_TRADE_PRODUCTS>;
type YuantaTradeCredentials = YuantaTradeVerifiedInput["credentials"];
type YuantaTradeProviderInput = YuantaTradeVerifiedInput & z.infer<typeof yuantaTradeInputSchema>;
type HoldingType = z.infer<typeof holdingTypeSchema>;
type TradeType = z.infer<typeof tradeTypeSchema>;
type NormalizedRow = Record<string, string>;

type YuantaTradeCollectedCounts = Readonly<{
  holdingPageCount: number;
  holdingGridCount: number;
  holdingRowCount: number;
  tradePageCount: number;
  tradeGridCount: number;
  tradeRowCount: number;
  canonicalCaptureCount: number;
}>;

type GridColumn = {
  field: string;
  title: string;
};

type CapturedGrid = {
  gridId: string;
  category: string;
  columns: GridColumn[];
  rows: Record<string, unknown>[];
  /** True only when the response embeds the complete, non-remote row array. */
  sourceRowsComplete: boolean;
  /** Every column object of the column block, found without the parser's order and quoting rules. */
  declaredColumns: SourceStructureDeclaredColumn[];
  fieldDeclarations: number;
};

type AssetSummaryRow = {
  assetType: string;
  assetName: string;
  assetValueTwd: string;
  unrealizedPnlTwd: string;
};

type ReportPage = {
  reportType: string;
  url: string;
  title: string;
  currentAssetType: string | null;
  currentTradeType: string | null;
  currentFinanceType: string | null;
  queryDateType: string | null;
  startDate: string | null;
  endDate: string | null;
  subCategory: string | null;
  accountOptions: unknown[];
  summaryRows: AssetSummaryRow[];
  grids: CapturedGrid[];
};

export type YuantaTradeReportPage = ReportPage;

const DEFAULT_TRADE_SUBCATEGORIES: Partial<Record<TradeType, string>> = {
  SecuritiesLendingTrade: "Lend",
  UnlimitedUseLendingTrade: "Collateral",
  FuturesTrade: "DomesticFutures",
  OverseaTrade: "Stock",
  WealthTrade: "Cash",
  DerivativeTrade: "ASO",
  InternationalSecuritiesTrade: "Stock",
};

function textFromYuantaHtml(value: string | null | undefined): string {
  return decodeHtml(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type YuantaSettlementMarket =
  typeof YUANTA_FOREIGN_SETTLEMENT_MARKET_US_EQUITY;

/**
 * MarketNo is a provider-owned code, not a ticker or currency hint.  Its
 * explicit 52/53/54 mapping is part of the canonical market-v2 contract
 * emitted by buildYuantaTradeFundingEvidence below.
 */
const YUANTA_SOURCE_MARKET_NO_FIELD = "__source_market_no";

function normalizeYuantaSourceMarketCode(
  value: string | number | null | undefined,
): YuantaForeignSettlementMarketCode | undefined {
  const normalized = textFromYuantaHtml(
    value === null || value === undefined ? "" : String(value),
  ).normalize("NFKC");
  return isYuantaForeignSettlementMarketCode(normalized)
    ? normalized
    : undefined;
}

/**
 * Normalize only the provider's explicit MarketNo code. Currency, asset type,
 * security identifiers, and human-readable labels are deliberately excluded:
 * YuanTa's settlement schedule varies by market even when the currency is the
 * same, and the current canonical contract requires the raw source code.
 */
export function normalizeYuantaSettlementMarket(
  value: string | number | null | undefined,
): YuantaSettlementMarket | undefined {
  if (normalizeYuantaSourceMarketCode(value))
    return YUANTA_FOREIGN_SETTLEMENT_MARKET_US_EQUITY;
  return undefined;
}

export function buildYuantaTradeFundingEvidence(input: {
  sourceRecordKey: string;
  stableLoginIdentity: string;
  currency: string;
  market?: string | number | null;
}): InvestmentFundingEvidence {
  const sourceMarketCode = normalizeYuantaSourceMarketCode(input.market);
  if (!sourceMarketCode)
    return { kind: "unresolved", sourceRecordKey: input.sourceRecordKey };
  const settlementMarket = normalizeYuantaSettlementMarket(sourceMarketCode);
  if (!settlementMarket)
    return { kind: "unresolved", sourceRecordKey: input.sourceRecordKey };

  return {
    kind: "source-settlement-contract",
    sourceRecordKey: input.sourceRecordKey,
    sourceLinkageKey: deriveYuantaForeignSettlementLinkageKey(
      input.stableLoginIdentity,
      input.currency,
    ),
    linkageContractVersion: YUANTA_FOREIGN_SETTLEMENT_LINKAGE_CONTRACT_VERSION,
    settlementMarket,
    settlementMarketContractVersion:
      YUANTA_FOREIGN_SETTLEMENT_MARKET_CONTRACT_VERSION,
    sourceMarketCode,
    settlementModel: "account-currency-date-net",
    contractVersion: YUANTA_FOREIGN_SETTLEMENT_CONTRACT_VERSION,
  };
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, digits: string) =>
      String.fromCharCode(Number.parseInt(digits, 10)),
    )
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html: string): string {
  return textFromYuantaHtml(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
}

function rowValue(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (value !== null && value !== undefined && String(value).length > 0) {
      return textFromYuantaHtml(String(value));
    }
  }
  return "";
}

function cleanOptionalAmount(value: string): string {
  const text = textFromYuantaHtml(value);
  return text === "--" ? "" : text;
}

function periodLabel(dateRange: {
  startDate: string;
  endDate: string;
}): string {
  return `${dateRange.startDate}~${dateRange.endDate}`;
}

function reportPeriod(page: ReportPage): string {
  if (page.startDate && page.endDate)
    return `${page.startDate}~${page.endDate}`;
  return page.startDate || page.endDate || "";
}

function dateSortKey(value: string): string {
  const match = textFromYuantaHtml(value).match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!match) return "";
  return `${match[1]}${match[2]}${match[3]}`;
}

function compareTradeRowsByDateDesc(
  left: NormalizedRow,
  right: NormalizedRow,
): number {
  return dateSortKey(right.trade_date).localeCompare(
    dateSortKey(left.trade_date),
  );
}

function getStringVar(html: string, name: string): string | null {
  const match = html.match(new RegExp(`var\\s+${name}\\s*=\\s*'([^']*)'`));
  return match?.[1] ?? null;
}

function findMatchingDelimiter(
  source: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): number {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];

    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }

    if (char === openChar) depth += 1;
    if (char === closeChar) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }

  return -1;
}

function parseJsonArrayAt(source: string, openIndex: number): unknown[] {
  const closeIndex = findMatchingDelimiter(source, openIndex, "[", "]");
  if (closeIndex < 0) return [];
  const raw = source.slice(openIndex, closeIndex + 1);
  return JSON.parse(raw) as unknown[];
}

function extractJsonArrayVar(html: string, name: string): unknown[] {
  const match = new RegExp(`var\\s+${name}\\s*=\\s*\\[`).exec(html);
  if (!match) return [];
  const openIndex = match.index + match[0].lastIndexOf("[");
  return parseJsonArrayAt(html, openIndex);
}

function extractDataArray(gridChunk: string): unknown[] | null {
  const dataMatch = /data\s*:\s*\[/.exec(gridChunk);
  if (!dataMatch) return null;
  const openIndex = dataMatch.index + dataMatch[0].lastIndexOf("[");
  const closeIndex = findMatchingDelimiter(gridChunk, openIndex, "[", "]");
  if (closeIndex < 0) return null;
  const raw = gridChunk.slice(openIndex, closeIndex + 1);
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractColumns(gridChunk: string): GridColumn[] {
  const columns: GridColumn[] = [];
  for (const match of gridChunk.matchAll(
    /field:\s*'([^']+)'\s*,\s*title:\s*'([^']*)'/g,
  )) {
    columns.push({
      field: match[1],
      title: stripTags(match[2]) || match[1],
    });
  }
  return columns;
}

/**
 * A cost grid's cost and gain columns that `extractColumns` missed, appended from the declared
 * columns. Every other column stays as `extractColumns` read it, because a holding's value and
 * currency feed its record key and a trade grid's columns feed its occurrence fingerprint.
 */
function withCostColumns(
  columns: GridColumn[],
  costColumns: CostColumns | undefined,
  declared: readonly SourceStructureDeclaredColumn[],
): GridColumn[] {
  if (!costColumns) return columns;
  const missing = [costColumns.cost, costColumns.gain].flatMap((title) => {
    if (columns.some((column) => column.title === title)) return [];
    const field = declared.find((column) => column.title === title && column.field !== null)?.field;
    return field && !columns.some((column) => column.field === field) ? [{ field, title }] : [];
  });
  return [...columns, ...missing];
}

/** The JavaScript string literal that starts at `start`, unescaped, and the index after it. */
function readStringLiteral(source: string, start: number): { value: string; end: number } | null {
  const quote = source[start];
  let value = "";
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === quote) return { value, end: index + 1 };
    if (char !== "\\") {
      value += char;
      continue;
    }
    const next = source[index + 1] ?? "";
    const hex = /^u([0-9a-f]{4})/iu.exec(source.slice(index + 1));
    if (hex) {
      value += String.fromCharCode(Number.parseInt(hex[1], 16));
      index += hex[0].length;
    } else {
      value += next === "n" || next === "t" ? " " : next;
      index += 1;
    }
  }
  return null;
}

const CLOSING: Readonly<Record<string, string>> = { "[": "]", "{": "}", "(": ")" };
const isQuote = (char: string) => char === "'" || char === '"' || char === "`";

/** The object literals among the elements of the array literal `array`. */
function arrayObjects(array: string): string[] {
  const objects: string[] = [];
  let index = 1;
  while (index < array.length - 1) {
    const char = array[index];
    if (isQuote(char)) {
      const literal = readStringLiteral(array, index);
      if (!literal) break;
      index = literal.end;
    } else if (char in CLOSING) {
      const closeIndex = findMatchingDelimiter(array, index, char, CLOSING[char]);
      if (closeIndex < 0) break;
      if (char === "{") objects.push(array.slice(index, closeIndex + 1));
      index = closeIndex + 1;
    } else {
      index += 1;
    }
  }
  return objects;
}

/** The own string- and array-valued properties of the object literal `object`, in any order and quoting. */
function objectProperties(object: string): { strings: Map<string, string>; arrays: Map<string, string> } {
  const strings = new Map<string, string>();
  const arrays = new Map<string, string>();
  let key: string | null = null;
  let index = 1;
  const takeColon = () => {
    const colon = /^\s*:/u.exec(object.slice(index));
    if (colon) index += colon[0].length;
    return colon !== null;
  };
  while (index < object.length - 1) {
    const char = object[index];
    if (isQuote(char)) {
      const literal = readStringLiteral(object, index);
      if (!literal) break;
      index = literal.end;
      if (key !== null) {
        if (!strings.has(key)) strings.set(key, literal.value);
        key = null;
      } else if (takeColon()) {
        key = literal.value;
      }
    } else if (char in CLOSING) {
      const closeIndex = findMatchingDelimiter(object, index, char, CLOSING[char]);
      if (closeIndex < 0) break;
      if (key !== null && char === "[" && !arrays.has(key)) arrays.set(key, object.slice(index, closeIndex + 1));
      key = null;
      index = closeIndex + 1;
    } else if (/[A-Za-z_$]/u.test(char)) {
      const word = /^[\w$]+/u.exec(object.slice(index))![0];
      index += word.length;
      key = key === null && takeColon() ? word : null;
    } else {
      if (!/[\s,]/u.test(char)) key = null;
      index += 1;
    }
  }
  return { strings, arrays };
}

/** Every column object of a column block, group headers included; a child keeps its group titles as `group`. */
function declaredColumns(block: string, group: string | null = null): SourceStructureDeclaredColumn[] {
  return arrayObjects(block).flatMap((object) => {
    const { strings, arrays } = objectProperties(object);
    const rawTitle = strings.get("title");
    const title = rawTitle === undefined ? null : stripTags(rawTitle);
    const column = { field: strings.get("field") ?? null, title, group };
    const children = arrays.get("columns");
    if (children === undefined) return [column];
    const path = group === null ? title ?? "(no title)" : `${group} / ${title ?? "(no title)"}`;
    return [column, ...declaredColumns(children, path)];
  });
}

/** The grid's inline `columns: [...]` array literal. */
function columnBlock(gridChunk: string): string | null {
  const match = /(?<![\w$])["']?columns["']?\s*:\s*\[/u.exec(gridChunk);
  if (!match) return null;
  const openIndex = match.index + match[0].length - 1;
  const closeIndex = findMatchingDelimiter(gridChunk, openIndex, "[", "]");
  return closeIndex < 0 ? null : gridChunk.slice(openIndex, closeIndex + 1);
}

function uniqueKey(
  baseKey: string,
  record: Record<string, unknown>,
  suffix: string,
): string {
  if (!(baseKey in record)) return baseKey;
  const withSuffix = `${baseKey} (${suffix})`;
  if (!(withSuffix in record)) return withSuffix;
  let index = 2;
  while (`${withSuffix} ${index}` in record) index += 1;
  return `${withSuffix} ${index}`;
}

export function normalizeRows(
  rawRows: unknown[],
  columns: GridColumn[],
): Record<string, unknown>[] {
  return rawRows
    .filter((row): row is Record<string, unknown> => {
      return typeof row === "object" && row !== null && !Array.isArray(row);
    })
    .map((row) => {
      if (columns.length === 0) return row;

      const normalized: Record<string, unknown> = {};
      for (const column of columns) {
        if (!(column.field in row)) continue;
        const key = uniqueKey(
          column.title || column.field,
          normalized,
          column.field,
        );
        normalized[key] = row[column.field];
      }
      // Kendo receives MarketNo in the raw row even though the UI omits that
      // metadata column. Preserve only this contract-approved source field;
      // arbitrary server properties must not leak into normalized evidence.
      if ("MarketNo" in row)
        normalized[YUANTA_SOURCE_MARKET_NO_FIELD] = row.MarketNo;
      return normalized;
    });
}

function gridCategory(gridId: string): string {
  return gridId.replace(/^grid/, "") || gridId;
}

function extractGrids(html: string, reportType: string): CapturedGrid[] {
  const grids: CapturedGrid[] = [];
  const gridRegex = /\$\(['"]#(grid[^'"]+)['"]\)\.kendoGrid\(/g;
  let match: RegExpExecArray | null;

  while ((match = gridRegex.exec(html))) {
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingDelimiter(html, openIndex, "(", ")");
    if (closeIndex < 0) continue;

    const gridChunk = html.slice(openIndex + 1, closeIndex);
    const block = columnBlock(gridChunk);
    const declared = block === null ? [] : declaredColumns(block);
    const columns = withCostColumns(extractColumns(gridChunk), costColumnsOf(reportType, match[1]), declared);
    const rawRows = extractDataArray(gridChunk);
    const hasTransport = /\btransport\s*:/u.test(gridChunk);
    const serverPagingDeclarations = [...gridChunk.matchAll(
      /\bserverPaging\s*:\s*([^,}\n]+)/gu,
    )].map((match) => match[1]?.trim());
    const hasSafePaging = serverPagingDeclarations.every((value) => value === "false");
    const totalDeclarations = [...gridChunk.matchAll(
      /\btotal\s*:\s*([^,}\n]+)/gu,
    )].map((match) => match[1]?.trim());
    const hasValidTotals = totalDeclarations.every((value) =>
      /^\d+$/u.test(value ?? "") && Number(value) === rawRows?.length,
    );

    grids.push({
      gridId: match[1],
      category: gridCategory(match[1]),
      columns,
      rows: normalizeRows(rawRows ?? [], columns),
      sourceRowsComplete: rawRows !== null &&
        rawRows.every((row) => typeof row === "object" && row !== null && !Array.isArray(row)) &&
        !hasTransport && hasSafePaging && hasValidTotals,
      declaredColumns: declared,
      fieldDeclarations: block === null ? 0 : [...block.matchAll(/(?<![\w$])["']?field["']?\s*:/gu)].length,
    });
  }

  return grids;
}

function extractAssetSummaryRows(html: string): AssetSummaryRow[] {
  const tableMatch = html.match(
    /<table\b[^>]*class=["'][^"']*\btable-asset\b[^"']*["'][^>]*>[\s\S]*?<\/table>/i,
  );
  if (!tableMatch) return [];

  const rows: AssetSummaryRow[] = [];
  for (const rowMatch of tableMatch[0].matchAll(
    /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi,
  )) {
    const assetType = rowMatch[1].match(
      /data-asset-type=["']([^"']+)["']/i,
    )?.[1];
    if (!assetType) continue;

    const cells = [
      ...rowMatch[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi),
    ].map((cellMatch) => stripTags(cellMatch[1]));
    if (cells.length < 3) continue;

    rows.push({
      assetType,
      assetName: textFromYuantaHtml(cells[0]),
      assetValueTwd: cleanOptionalAmount(cells[1]),
      unrealizedPnlTwd: cleanOptionalAmount(cells[2]),
    });
  }

  return rows;
}

export function parseReportPage(
  html: string,
  url: string,
  reportType: string,
): ReportPage {
  return {
    reportType,
    url,
    title: stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    currentAssetType: getStringVar(html, "currAssetType"),
    currentTradeType: getStringVar(html, "currTradeType"),
    currentFinanceType: getStringVar(html, "currFinanceType"),
    queryDateType: getStringVar(html, "queryDateType"),
    startDate: getStringVar(html, "startDate"),
    endDate: getStringVar(html, "endDate"),
    subCategory: getStringVar(html, "subCategory"),
    accountOptions: extractJsonArrayVar(html, "accountData"),
    summaryRows: extractAssetSummaryRows(html),
    grids: extractGrids(html, reportType),
  };
}

async function settleAfterNavigation(page: Page, scope: FrameScope): Promise<void> {
  await scope.withSignal((signal) => page.waitForLoadState("domcontentloaded", { timeout: 30_000, signal }));
  await scope.withSignal((signal) => page.waitForLoadState("networkidle", { timeout: 10_000, signal }).catch(() => {
    // YuanTa pages keep analytics and local signing requests alive.
  }));
  await scope.pause(750);
}

const YUANTA_SECURITY_COMPONENT_MESSAGE = "系統找不到安控元件";

export async function isYuantaSecurityComponentMissing(
  page: Page,
): Promise<boolean> {
  return page
    .getByText(YUANTA_SECURITY_COMPONENT_MESSAGE, { exact: false })
    .first()
    .isVisible()
    .catch(() => false);
}

export async function dismissPasswordChangeReminderIfPresent(scope: FrameScope): Promise<void> {
  const page = scope.page;
  const postpone = page.getByRole("button", {
    name: "暫不變更",
    exact: true,
  });
  const probe = postpone
    .isVisible()
    .catch((error: unknown) => {
      if (
        error instanceof Error &&
        error.message.includes("Execution context was destroyed")
      ) {
        return false;
      }
      throw error;
    });
  const visible = await scope.race(probe);
  if (!visible) return;

  await scope.withSignal((signal) => postpone.click({ signal }));
  await settleAfterNavigation(page, scope);
}

async function grantYuantaBrowserPermissions(page: Page): Promise<void> {
  await page.context().grantPermissions(["local-network-access"], {
    origin: "https://global.yuanta.com.tw",
  });
}

async function isSignedIn(scope: FrameScope): Promise<boolean> {
  if (!scope.page.url().includes("/NexusWebTrade/AssetReport/")) return false;
  return await scope.race(scope.page
    .locator("#btnLogout")
    .isVisible()
    .catch(() => false));
}

async function acceptDisclaimerIfPresent(scope: FrameScope): Promise<void> {
  const { page } = scope;
  const checkbox = page.locator("#checkDisclaimer");
  if (!(await scope.race(checkbox.isVisible().catch(() => false)))) {
    return;
  }

  await scope.withSignal((signal) => checkbox.check({ force: true, signal }));
  await scope.withSignal((signal) => page.locator("#btnConfirm").click({ signal }));
  await settleAfterNavigation(page, scope);
}

async function dismissPersonalMessageIfPresent(scope: FrameScope): Promise<void> {
  const { page } = scope;
  if (!page.url().includes("/NexusWebTrade/RA/PersonalMessage")) return;

  const closeButton = page.locator("button.close").first();
  if (!(await scope.race(closeButton.isVisible().catch(() => false)))) {
    return;
  }

  await scope.withSignal((signal) => closeButton.click({ signal }));
  await settleAfterNavigation(page, scope);
}

export async function fillTradeLoginForm(
  page: Page,
  credentials: Pick<YuantaTradeCredentials, "yuanta_trade_user_id" | "yuanta_trade_password">,
  signal?: AbortSignal,
): Promise<void> {
  await page.goto(YUANTA_TRADE_LOGIN_URL, { waitUntil: "domcontentloaded", signal });
  await page.locator("#loginid").fill(credentials.yuanta_trade_user_id, { signal });
  await page.locator("#loginPWD").fill(credentials.yuanta_trade_password, { signal });
  await page.locator("#loginPWD").blur({ signal });
}

/** The provider decides the report URL's query, and each page names its own charset. */
function yuantaTradeReportResponse(reportType: string): ProviderResponseDeclaration<"optional"> {
  return {
    label: "Yuanta Trade report",
    host: new URL(YUANTA_TRADE_LOGIN_URL).hostname,
    endpoints: [{
      path: `/NexusWebTrade/AssetReport/${reportType}`,
      method: "POST",
      contentType: /^text\/html\b/iu,
      search: /^(?:\?.*)?$/su,
      charset: "declared",
    }],
    cacheControl: [],
    providerDate: "optional",
  };
}

function isUnavailableBrowserResponseBody(error: unknown): boolean {
  return error instanceof Error &&
    error.message.includes("Network.getResponseBody") &&
    error.message.includes("No resource with given identifier found");
}

/**
 * Validate and strictly decode the report: its reply is read through the
 * product's reader, which checks the transport before the body, and its page
 * is parsed inside the product's `validate`. If CDP loses a navigation body,
 * make one fresh, authenticated POST and validate that response independently.
 */
export async function decodeYuantaTradeReportResponse(
  scope: FrameScope,
  response: Response,
  product: Pick<ProductCollectionHandle, "reader" | "validate">,
  reportType: string,
  retryRequest?: { request: APIRequestContext; params: Record<string, string | number> },
): Promise<ReportPage> {
  const declaration = yuantaTradeReportResponse(reportType);
  const { reader } = product;
  const decode = async (held: Parameters<typeof reader.acquireFrom>[2]): Promise<ReportPage> => {
    const acquired = await reader.acquireFrom(scope, declaration, held, "text");
    const { evidence } = await reader.accept(declaration, acquired);
    return await product.validate(() => parseReportPage(evidence.text, acquired.response.url, reportType));
  };
  try {
    return await decode(response);
  } catch (error) {
    if (!retryRequest || !isUnavailableBrowserResponseBody(error)) throw error;
    const reportUrl = new URL(`/NexusWebTrade/AssetReport/${reportType}`, YUANTA_TRADE_LOGIN_URL).href;
    const form = Object.fromEntries(Object.entries(retryRequest.params).map(([key, value]) => [key, String(value)]));
    const retried = await retryRequest.request.post(reportUrl, { form, failOnStatusCode: false });
    return await decode({ reply: retried, method: "POST" });
  }
}

/** YuanTa redirects a report POST here when its backend query fails; the same query usually succeeds on resubmission. */
const YUANTA_REPORT_ERROR_PATH = "/NexusWebTrade/AssetReport/Error";
const YUANTA_REPORT_ATTEMPTS = 3;

async function submitReportForm(
  scope: FrameScope,
  reportUrl: string,
  params: Record<string, string | number>,
): Promise<Response | null> {
  const { page } = scope;
  const navigation = scope.withSignal((signal) => page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: 60_000,
    signal,
  }));
  navigation.catch(() => undefined);
  await scope.race(page.evaluate(
    ({ reportUrl, params }) => {
      const form = document.createElement("form");
      form.method = "POST";
      form.action = reportUrl;
      for (const [key, value] of Object.entries(params)) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = key;
        input.value = String(value);
        form.appendChild(input);
      }
      document.body.appendChild(form);
      window.setTimeout(() => form.submit(), 0);
    },
    { reportUrl, params },
  ));
  return await navigation;
}

/** What reading one report page needs from the securities product. */
export type YuantaTradeReportProduct = Pick<ProductCollectionHandle, "reader" | "validate" | "signal">;

export async function captureTypedReport(
  page: Page,
  reportType: string,
  params: Record<string, string | number>,
  product: YuantaTradeReportProduct,
): Promise<ReportPage> {
  const scope = frameScope(page, product.signal);
  const reportUrl = new URL(
    `/NexusWebTrade/AssetReport/${reportType}`,
    YUANTA_TRADE_LOGIN_URL,
  ).href;
  let response: Response | null = null;
  for (let attempt = 1; attempt <= YUANTA_REPORT_ATTEMPTS; attempt += 1) {
    product.signal.throwIfAborted();
    response = await submitReportForm(scope, reportUrl, params);
    if (!response || new URL(response.url()).pathname !== YUANTA_REPORT_ERROR_PATH) break;
    if (attempt < YUANTA_REPORT_ATTEMPTS) await scope.pause(2_000 * attempt);
  }
  if (!response) {
    throw new Error("Yuanta Trade report navigation returned no source response.");
  }
  const captured = await scope.race(decodeYuantaTradeReportResponse(
    scope,
    response,
    product,
    reportType,
    { request: page.context().request, params },
  ));
  await acceptDisclaimerIfPresent(scope);
  await scope.withSignal((signal) => page.locator("#btnLogout").waitFor({ timeout: 60_000, signal }));
  return captured;
}

function tradeParams(
  input: Pick<YuantaTradeProviderInput, "accountIndex">,
  tradeType: TradeType,
  dateRange: { startDate: string; endDate: string },
): Record<string, string | number> {
  const params: Record<string, string | number> = {
    index: input.accountIndex,
    queryDateType: "6",
    startDate: dateRange.startDate,
    endDate: dateRange.endDate,
  };

  const subCategory = DEFAULT_TRADE_SUBCATEGORIES[tradeType];
  if (subCategory) params.subCategory = subCategory;

  return params;
}

const gridColumns = (page: ReportPage, grid: CapturedGrid) => ({
  reportType: page.reportType,
  gridId: grid.gridId,
  columns: grid.columns,
  declaredColumns: grid.declaredColumns,
  fieldDeclarations: grid.fieldDeclarations,
});

function holdingStructure(holdings: readonly ReportPage[]): SourceStructure {
  return sourceStructure("yuanta-trade", holdings.flatMap((page) => page.grids.map((grid) => ({
    ...gridColumns(page, grid),
    costRows: costRowCounts(costColumnsOf(page.reportType, grid.gridId), grid.rows),
  }))));
}

function tradeStructure(trades: readonly ReportPage[]): SourceStructure {
  return sourceStructure("yuanta-trade", trades.flatMap((page) => page.grids.map((grid) => ({
    ...gridColumns(page, grid),
    signRows: signRowCounts(page, grid),
  }))));
}

function gridCount(pages: readonly ReportPage[]): number {
  return pages.reduce((total, page) => total + page.grids.length, 0);
}

type HoldingCaptureEvidence = Pick<
  ReportPage,
  "reportType" | "url" | "currentAssetType" | "summaryRows" | "grids"
>;

export function isCompleteHoldingCapture(
  pages: readonly HoldingCaptureEvidence[],
  requestedTypes: readonly string[],
): boolean {
  if (requestedTypes.length === 0 || pages.length !== requestedTypes.length) {
    return false;
  }
  const pagesByType = new Map(pages.map((page) => [page.reportType, page]));
  return requestedTypes.every((reportType) => {
    const page = pagesByType.get(reportType);
    if (!page || page.currentAssetType !== reportType) return false;
    let routeName = "";
    try {
      routeName =
        new URL(page.url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    } catch {
      return false;
    }
    const hasParsedReportStructure =
      page.grids.length > 0 || page.summaryRows.length > 0;
    return routeName === reportType && hasParsedReportStructure;
  });
}

export function isCompleteTradeCapture(
  pages: readonly ReportPage[],
  requestedTypes: readonly string[],
  dateRange: Readonly<{ startDate: string; endDate: string }>,
): boolean {
  if (requestedTypes.length === 0 || pages.length !== requestedTypes.length) {
    return false;
  }
  const pagesByType = new Map(pages.map((page) => [page.reportType, page]));
  return requestedTypes.every((reportType) => {
    const page = pagesByType.get(reportType);
    if (
      !page ||
      page.currentTradeType !== reportType ||
      page.queryDateType !== "6" ||
      page.startDate !== dateRange.startDate ||
      page.endDate !== dateRange.endDate ||
      page.grids.length === 0 ||
      page.grids.some((grid) => !grid.sourceRowsComplete)
    ) return false;
    let routeName = "";
    try {
      routeName = new URL(page.url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    } catch {
      return false;
    }
    return routeName === reportType;
  });
}

const tradeDateOf = (row: GridRow) => rowValue(row, ["交易日期"]);

export function normalizeTradeRows(
  pages: readonly ReportPage[],
  dateRange: { startDate: string; endDate: string },
): NormalizedRow[] {
  const period = periodLabel(dateRange);
  const rows: NormalizedRow[] = [];

  for (const page of pages) {
    for (const grid of page.grids) {
      for (const row of grid.rows) {
        if (!tradeDateOf(row)) {
          if (Object.values(row).some((value) => String(value ?? "").trim()))
            throw new Error(
              "Yuanta Trade returned a non-empty transaction row without a source date.",
            );
          continue;
        }
        rows.push({ ...tradeRowFields(page, grid, row), __period: period });
      }
    }
  }

  return rows.sort(compareTradeRowsByDateDesc);
}

function tradeRowFields(page: ReportPage, grid: CapturedGrid, row: GridRow): NormalizedRow {
  return {
    trade_date: tradeDateOf(row),
    account_number: rowValue(row, ["交易帳號"]),
    asset_type: page.currentAssetType ?? "",
    trade_type: page.reportType,
    sub_category: page.subCategory || grid.category,
    product_code: rowValue(row, [
      "商品代號",
      "證券代號",
      "股票代號",
      "標的代號",
      "債券代號",
    ]),
    product_name: rowValue(row, [
      "商品名稱",
      "證券名稱",
      "投資標的",
      "標的名稱",
      "擔保品名稱",
    ]),
    currency: rowValue(row, [
      "商品幣別",
      "交易幣別",
      "幣別",
      "計價幣別",
      "投資幣別",
    ]),
    action: rowValue(row, ["交易類別"]),
    description: rowValue(row, [
      "交易備註",
      "備註",
      "備註說明",
      "描述",
      "說明",
      "交易摘要",
    ]),
    source_transaction_reference: rowValue(row, [
      "交易序號",
      "委託書號",
      "成交序號",
      "交割序號",
      "參考號碼",
    ]),
    quantity: rowValue(row, [
      "面額/股數",
      "股數",
      "數量",
      "成交口數",
      "沖銷單位",
      "原始單位",
      "單位數",
      "交易單位數",
      "交易面額",
      "名目本金",
      "契約名目本金",
    ]),
    price: rowValue(row, [
      "價格",
      "成交價",
      "成交價格",
      "淨值",
      "約定利率 (年化)",
    ]),
    gross_amount: rowValue(row, [
      "交易價金",
      "成交金額",
      "價金",
      "交易金額",
      "交割金額",
      "現金收入(元)",
    ]),
    fee: rowValue(row, [
      "手續費",
      "手續/處理費",
      "手續處理費",
      "借券費",
      "入券費",
      "設質費",
    ]),
    tax: rowValue(row, ["稅/費", "交易稅", "代扣稅", "分離課稅"]),
    settlement_amount: rowValue(row, [
      "交割金額(原幣)",
      "應收付",
      "淨收付",
      "給付淨額",
      "應收付金額",
      "交割金額",
      "現金收入(元)",
      "現金支出(元)",
      "收入",
      "支出",
    ]),
    settlement_currency: rowValue(row, ["交割幣別"]),
    market: rowValue(row, [YUANTA_SOURCE_MARKET_NO_FIELD, "MarketNo"]),
    realized_pnl: rowValue(row, [
      "已實現損益",
      "含息投資損益",
      "客戶損益(稅前)",
    ]),
    cost_amount: rowValue(row, [
      "成本金額(原幣)",
      "投資成本",
      "累計投資成本",
    ]),
  };
}

type CostColumns = Readonly<{ cost: string; currency: string; value: string; gain: string }>;

const FOREIGN_SECURITY_COST: CostColumns = { cost: "買入成本", currency: "交易幣別", value: "原幣現值", gain: "未實現損益 (原幣)" };
const WEALTH_COST: CostColumns = { cost: "投資成本", currency: "計價幣別", value: "參考現值 (原幣)", gain: "未實現損益" };

const COST_COLUMNS: ReadonlyMap<string, CostColumns> = new Map([
  ["Oversea / gridStock", FOREIGN_SECURITY_COST],
  ["Oversea / gridBond", FOREIGN_SECURITY_COST],
  ["Oversea / gridStructuredProducts", FOREIGN_SECURITY_COST],
  ["InternationalSecurities / gridStock", FOREIGN_SECURITY_COST],
  ["InternationalSecurities / gridBond", FOREIGN_SECURITY_COST],
  ["InternationalSecurities / gridStructuredProducts", FOREIGN_SECURITY_COST],
  ["Wealth / gridFund", WEALTH_COST],
  ["Wealth / gridStructured", WEALTH_COST],
]);

function costColumnsOf(reportType: string, gridId: string): CostColumns | undefined {
  return COST_COLUMNS.get(`${reportType} / ${gridId}`);
}

type GridRow = Record<string, unknown>;

const productCodeOf = (row: GridRow) => rowValue(row, ["商品代號", "證券代號", "股票代號", "標的代號"]);
const productNameOf = (row: GridRow) => rowValue(row, ["商品名稱", "證券名稱", "股票名稱", "基金名稱", "商品", "標的"]);
const isHoldingRow = (row: GridRow) => Boolean(productCodeOf(row) || productNameOf(row));
const currencyOf = (row: GridRow) => rowValue(row, ["交易幣別", "商品幣別", "計價幣別", "幣別"]);
const originalValueOf = (row: GridRow) => rowValue(row, ["原幣現值", "參考現值 (原幣)", "資產淨值"]);

type Decimal = Readonly<{ units: bigint; scale: number }>;

/** `-0` and `-0.00` are zero, so a minus sign makes a decimal negative only when a digit is not zero. */
function signedDecimal(text: string): Decimal | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(text.replaceAll(",", "").trim());
  if (!match) return null;
  const fraction = match[3] ?? "";
  const units = BigInt(`${match[2]}${fraction}`);
  return { units: match[1] ? -units : units, scale: fraction.length };
}

/**
 * Yuanta rounds each figure to its own last shown place, so each can be off by half a unit of that
 * place and three of them by 1.5 units of the coarsest.
 */
function differsOnlyByRounding(worth: Decimal, paid: Decimal, gain: Decimal): boolean {
  const finest = Math.max(paid.scale, worth.scale, gain.scale);
  const coarsest = Math.min(paid.scale, worth.scale, gain.scale);
  const at = (decimal: Decimal) => decimal.units * 10n ** BigInt(finest - decimal.scale);
  const gap = at(worth) - at(paid) - at(gain);
  return 2n * (gap < 0n ? -gap : gap) <= 3n * 10n ** BigInt(finest - coarsest);
}

type CostOutcome = Readonly<{ cost: string }> | Readonly<{ refused: SourceStructureCostRefusal }>;

function costOutcome(columns: CostColumns, row: GridRow): CostOutcome {
  const currency = currencyOf(row);
  const value = originalValueOf(row);
  if (!currency) return { refused: "no-currency" };
  if (rowValue(row, [columns.currency]) !== currency) return { refused: "currency-mismatch" };
  if (rowValue(row, [columns.value]) !== value) return { refused: "value-mismatch" };
  const cost = rowValue(row, [columns.cost]);
  const [paid, worth, gain] = [cost, value, rowValue(row, [columns.gain])].map(signedDecimal);
  if (!paid || !worth || !gain) return { refused: "not-decimal" };
  if (paid.units < 0n || worth.units < 0n) return { refused: "negative" };
  return differsOnlyByRounding(worth, paid, gain) ? { cost } : { refused: "identity" };
}

function costRowCounts(columns: CostColumns | undefined, rows: readonly GridRow[]): SourceStructureCostRows | null {
  if (!columns) return null;
  const holdingRows = rows.filter(isHoldingRow);
  const refused: Record<SourceStructureCostRefusal, number> = {
    "no-currency": 0, "currency-mismatch": 0, "value-mismatch": 0, "not-decimal": 0, negative: 0, identity: 0,
  };
  let carried = 0;
  for (const row of holdingRows) {
    const outcome = costOutcome(columns, row);
    if ("cost" in outcome) carried += 1;
    else refused[outcome.refused] += 1;
  }
  return { considered: holdingRows.length, carried, refused };
}

const isNegative = (cell: string | undefined) => (signedDecimal(cell ?? "")?.units ?? 0n) < 0n;

/** How many dated rows of each direction hold a negative quantity or cash cell, the cells the mapper reads (#616). */
function signRowCounts(page: ReportPage, grid: CapturedGrid): SourceStructureSignRows {
  const rows = grid.rows.filter(tradeDateOf).map((row) => tradeRowFields(page, grid, row));
  const countsOf = (direction: SourceStructureDirection): SourceStructureSignCounts => {
    const inDirection = rows.filter((row) => tradeDirectionOf(row.action ?? "") === direction);
    return {
      rows: inDirection.length,
      negativeQuantity: inDirection.filter((row) => isNegative(row.quantity)).length,
      negativeCash: inDirection.filter((row) => isNegative(row.settlement_amount || row.gross_amount)).length,
    };
  };
  return {
    considered: rows.length,
    byDirection: { outflow: countsOf("outflow"), inflow: countsOf("inflow"), unsupported: countsOf("unsupported") },
  };
}

function normalizeHoldingRows(
  pages: readonly ReportPage[],
  _fallbackDateRange: { startDate: string; endDate: string },
): NormalizedRow[] {
  const rows: NormalizedRow[] = [];

  for (const page of pages) {
    const asOfDate = page.endDate || page.startDate || "";
    const period = reportPeriod(page) || asOfDate;

    for (const grid of page.grids) {
      const costColumns = costColumnsOf(page.reportType, grid.gridId);
      for (const row of grid.rows) {
        if (!isHoldingRow(row)) continue;

        const outcome = costColumns && costOutcome(costColumns, row);
        rows.push({
          as_of_date: asOfDate,
          account_number: rowValue(row, ["交易帳號"]),
          asset_type: page.currentAssetType ?? page.reportType,
          sub_category: page.subCategory || grid.category,
          product_code: productCodeOf(row),
          product_name: productNameOf(row),
          currency: currencyOf(row),
          quantity: rowValue(row, [
            "面額/股數",
            "股數",
            "數量",
            "餘額單位",
            "單位數",
            "未平倉口數",
            "票面餘額",
            "名目本金",
          ]),
          market_date: rowValue(row, [
            "市價日期",
            "淨值日",
            "價格參考日",
            "交易日",
          ]),
          market_price: rowValue(row, ["參考市價", "參考價格", "參考淨值"]),
          market_value_original: originalValueOf(row),
          market_value_twd: rowValue(row, [
            "台幣現值",
            "市值",
            "參考現值 (約當台幣)",
            "擔保品市值",
            "約當台幣",
          ]),
          cost_price: rowValue(row, ["成本價格"]),
          cost_original: outcome && "cost" in outcome ? outcome.cost : "",
          unrealized_pnl_original: rowValue(row, [
            "未實現損益 (原幣)",
            "未實現損益",
          ]),
          unrealized_pnl_twd: rowValue(row, [
            "未實現損益 (約當台幣)",
            "未實現損益 (台幣)",
            "損益",
          ]),
          return_rate: rowValue(row, [
            "參考報酬率",
            "含息報酬率",
            "不含息報酬率",
          ]),
          fx_rate: rowValue(row, ["參考匯率 (原幣)", "參考匯率"]),
          __period: period,
          __trade_type: page.currentTradeType ?? "",
        });
      }
    }
  }

  return rows;
}

type ExactAmount = Readonly<{ coefficient: string; scale: number }>;

function exactDecimal(value: string, label: string): Decimal {
  const decimal = signedDecimal(value);
  if (!decimal) throw new Error(`Yuanta Trade ${label} is not an exact decimal.`);
  return decimal;
}

/** The canonical model stores a magnitude; a transaction's action gives its direction. */
function magnitude({ units, scale }: Decimal): ExactAmount {
  return { coefficient: String(units < 0n ? -units : units), scale };
}

function holdingAmount(value: string, field: string): ExactAmount {
  const decimal = exactDecimal(value, `holding ${field}`);
  if (decimal.units < 0n) throw new Error(`Yuanta Trade holding ${field} is negative.`);
  return magnitude(decimal);
}

type TradeAmountField = "quantity" | "cash";

/** Whether an action takes units out of the position. */
const REDUCES_POSITION: Readonly<Record<InvestmentTransactionAction, boolean>> = {
  buy: false,
  sell: true,
  corporate_action_in: false,
  corporate_action_out: true,
  dividend: false,
};

/** A minus agrees with an action when it repeats the direction the action already gives (ADR 0176). */
const MINUS_AGREES: Readonly<Record<TradeAmountField, (action: InvestmentTransactionAction) => boolean>> = {
  cash: (action) => investmentTransactionDirection(action) === "outflow",
  quantity: (action) => REDUCES_POSITION[action],
};

function tradeAmount(value: string, field: TradeAmountField, action: InvestmentTransactionAction): ExactAmount {
  const decimal = exactDecimal(value, `trade ${field}`);
  if (decimal.units < 0n && !MINUS_AGREES[field](action))
    throw new Error(`Yuanta Trade trade ${field} is negative for a ${action.replaceAll("_", " ")}.`);
  return magnitude(decimal);
}

function sourceDate(value: string): string {
  const normalized = value.trim().replaceAll("/", "-");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized))
    throw new Error("Yuanta Trade canonical source date is missing.");
  return normalized;
}

export function mapYuantaTradeCanonicalInvestmentRow(
  accountNumber: string,
  row: NormalizedRow,
  rowKind: "holding" | "transaction",
  occurrenceOrdinal: number,
): YuantaCanonicalInvestmentRow {
  const originalValue = row.market_value_original?.trim();
  const twdValue = row.market_value_twd?.trim();
  const originalCurrency = (
    row.currency || row.settlement_currency || "TWD"
  ).trim();
  const quantityOf = (value: string) => rowKind === "holding"
    ? holdingAmount(value, "quantity")
    : tradeAmount(value, "quantity", explicitAction(row.action ?? ""));

  return {
    sourceRecordKey: rowKind === "holding"
      ? yuantaTradeCanonicalHoldingIdentity(accountNumber, row, occurrenceOrdinal)
      : yuantaSemanticToken("yuanta-trade-pending-transaction", [
          accountNumber,
          row.trade_type ?? "",
          sourceDate(row.trade_date ?? ""),
          row.product_code ?? "",
          row.action ?? "",
          row.quantity ?? "",
          row.settlement_amount ?? row.gross_amount ?? "",
        ]),
    ...(rowKind === "transaction"
      ? {
          occurrenceScopeKey: yuantaTradeOccurrenceScopeKey(accountNumber, row.trade_type ?? ""),
          occurrenceFingerprintFields: [
            row.asset_type ?? "",
            row.trade_type ?? "",
            row.sub_category ?? "",
            row.product_name ?? "",
            row.price ?? "",
            row.gross_amount ?? "",
            row.fee ?? "",
            row.tax ?? "",
            row.settlement_amount ?? "",
            row.settlement_currency ?? "",
            row.market ?? "",
            row.source_transaction_reference ?? "",
          ],
        }
      : {}),
    producerSecurityId: row.product_code?.trim() ?? "",
    securityName: row.product_name?.trim() || undefined,
    ticker: row.product_code?.trim() || undefined,
    currency: originalCurrency,
    effectiveOn: sourceDate(row.as_of_date || row.trade_date || ""),
    quantity: row.quantity ? quantityOf(row.quantity) : undefined,
    description: row.description?.trim() || undefined,
    valuation: originalValue
      ? { ...holdingAmount(originalValue, "original value"), currency: originalCurrency }
      : twdValue
        ? { ...holdingAmount(twdValue, "TWD value"), currency: "TWD" }
        : undefined,
    ...(originalValue && row.cost_original
      ? { cost: { ...holdingAmount(row.cost_original, "cost"), currency: originalCurrency } }
      : {}),
  };
}

const EXPLICIT_ACTIONS = new Map<string, InvestmentTransactionAction>([
  ...["b", "buy", "買進", "買入", "普通買進"].map((label) => [label, "buy"] as const),
  ...["s", "sell", "賣出", "普通賣出"].map((label) => [label, "sell"] as const),
  ["公司活動-移入", "corporate_action_in"],
  ["公司活動-移出", "corporate_action_out"],
  ["配息", "dividend"],
]);

const actionOf = (value: string) => EXPLICIT_ACTIONS.get(value.trim().toLocaleLowerCase("en-US"));

export function explicitAction(value: string): InvestmentTransactionAction {
  const action = actionOf(value);
  if (!action) throw new Error("Yuanta Trade canonical action is not an explicit supported provider event.");
  return action;
}

function tradeDirectionOf(value: string): SourceStructureDirection {
  const action = actionOf(value);
  return action ? investmentTransactionDirection(action) : "unsupported";
}
export function yuantaTradeCanonicalHoldingIdentity(
  accountNumber: string,
  row: NormalizedRow,
  _rowOrdinal: number,
): string {
  return yuantaSemanticToken("yuanta-trade-record", [
    accountNumber,
    "holding-observation",
    row.product_code ?? "",
    row.as_of_date ?? "",
    row.quantity ?? "",
    row.market_value_original ?? row.market_value_twd ?? "",
  ]);
}

function yuantaSemanticToken(namespace: string, parts: readonly string[]): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify([namespace, ...parts]), "utf8")
    .digest("base64url")}`;
}

function yuantaTradeOccurrenceScopeKey(accountNumber: string, tradeType: string): string {
  if (!tradeType) throw new Error("Yuanta Trade transaction has no requested report type.");
  return deriveSourceConnectionIdentityKey("yuanta-trade-occurrence-scope", [
    accountNumber,
    tradeType,
  ]);
}

export function assertYuantaTradeCanonicalOccurrenceIdentities(
  accountNumber: string,
  rowKind: "holding",
  rows: readonly NormalizedRow[],
): string[] {
  const identities = rows.map((row, index) =>
    yuantaTradeCanonicalHoldingIdentity(accountNumber, row, index),
  );
  if (new Set(identities).size !== identities.length)
    throw new Error(
      "Yuanta Trade holdings contain indistinguishable duplicate source observations.",
    );
  return identities;
}
export function buildYuantaTradeCanonicalCaptures(
  credentials: Pick<YuantaTradeCredentials, "yuanta_trade_user_id">,
  holdingRows: NormalizedRow[],
  tradeRows: NormalizedRow[],
  history: Readonly<{
    dateRange: Readonly<{ startDate: string; endDate: string }>;
    requestedTradeTypes: readonly string[];
  }>,
  now: () => string,
): InvestmentValidatedCapture[] {
  if (tradeRows.some((row) => !row.account_number?.trim()))
    throw new Error("Yuanta Trade transaction has no source account scope.");
  const historyStartDate = sourceDate(history.dateRange.startDate);
  const historyEndDate = sourceDate(history.dateRange.endDate);
  if (historyStartDate > historyEndDate || history.requestedTradeTypes.length === 0 ||
      new Set(history.requestedTradeTypes).size !== history.requestedTradeTypes.length)
    throw new Error("Yuanta Trade history coverage does not match a complete query range.");
  const accountNumbers = [
    ...new Set(
      [...holdingRows, ...tradeRows]
        .map((row) => row.account_number?.trim())
        .filter(Boolean),
    ),
  ];
  const captures: InvestmentValidatedCapture[] = [];
  for (const accountNumber of accountNumbers) {
    const accountNumberEvidence = deriveYuantaTradeAccountNumberEvidence(
      accountNumber!,
    );
    const accountHoldings = holdingRows.filter(
      (row) => row.account_number?.trim() === accountNumber,
    );
    const accountTrades = tradeRows.filter(
      (row) => row.account_number?.trim() === accountNumber,
    );
    if (accountHoldings.length === 0 && accountTrades.length === 0) continue;
    assertYuantaTradeCanonicalOccurrenceIdentities(
      accountNumber!,
      "holding",
      accountHoldings,
    );
    const observedAt = now();
    const effectiveDates = [
      ...new Set(
        accountHoldings.map((row) => sourceDate(row.as_of_date ?? "")),
      ),
    ];
    if (effectiveDates.length !== 1)
      throw new Error(
        "Yuanta Trade canonical holdings require one source-proven as-of date.",
      );
    const mapRow = (
      row: NormalizedRow,
      rowKind: "holding" | "transaction",
      occurrenceOrdinal: number,
    ): YuantaCanonicalInvestmentRow =>
      mapYuantaTradeCanonicalInvestmentRow(
        accountNumber!,
        row,
        rowKind,
        occurrenceOrdinal,
      );
    const holdings = accountHoldings.map((row, index) =>
      mapRow(row, "holding", index),
    );
    const sourceConnectionKey = deriveSourceConnectionIdentityKey(
      "yuanta-trade",
      credentials.yuanta_trade_user_id,
    );
    const accountKey = deriveSourceConnectionIdentityKey(
      "yuanta-trade-account",
      accountNumber!,
    );
    const transactions = accountTrades.map((row, index) => {
      if (!history.requestedTradeTypes.includes(row.trade_type ?? ""))
        throw new Error("Yuanta Trade row belongs to an unqueried report scope.");
      const action = explicitAction(row.action ?? "");
      const mapped = mapRow(row, "transaction", index);
      const cashEffect = {
        ...tradeAmount(row.settlement_amount || row.gross_amount || "", "cash", action),
        currency: (row.settlement_currency || row.currency || "TWD").trim(),
      };
      return {
        ...mapped,
        action,
        cashEffect,
        fundingEvidence:
          action === "buy" || action === "sell"
            ? buildYuantaTradeFundingEvidence({
                sourceRecordKey: mapped.sourceRecordKey,
                stableLoginIdentity: credentials.yuanta_trade_user_id,
                currency: cashEffect.currency,
                market: row.market,
              })
            : { kind: "unresolved" as const, sourceRecordKey: mapped.sourceRecordKey },
      };
    });
    const transactionHistory = {
      startDate: historyStartDate,
      endDate: historyEndDate,
      complete: true as const,
    };
    const occurrenceGroupCoverage = history.requestedTradeTypes.map((tradeType) => ({
      scopeKey: yuantaTradeOccurrenceScopeKey(accountNumber!, tradeType),
      startDate: historyStartDate,
      endDate: historyEndDate,
      contractVersion: "yuanta-trade/investment/canonical-v1",
    }));
    const groupedTransactions = assignYuantaInvestmentTransactionOccurrences({
      contractVersion: "yuanta-trade/investment/canonical-v1",
      transactions,
      transactionHistory,
      occurrenceGroupCoverage,
    });
    const capture = buildYuantaInvestmentCapture({
      sourceId: "yuanta-trade",
      captureId: `yuanta-trade-investment:${deriveSourceConnectionIdentityKey("yuanta-trade-capture", [sourceConnectionKey, accountKey, observedAt])}`,
      sourceConnectionKey,
      identityEpochKey: deriveSourceConnectionIdentityKey(
        "yuanta-trade-epoch",
        [sourceConnectionKey, accountNumber!],
      ),
      accountKey,
      ...(accountNumberEvidence
        ? { accountNumber: accountNumberEvidence }
        : {}),
      reportingCurrency: "TWD",
      observedAt,
      sourceEffectiveOn: effectiveDates[0]!,
      transactionHistory,
      occurrenceGroupCoverage,
      holdings,
      transactions: groupedTransactions,
    });
    captures.push(admitCanonicalInvestmentCapture(capture));
  }
  return captures;
}

/**
 * The login page runs its ServiSign bundle only for the certificate check 登入
 * makes before it posts the login, so an error thrown there means it never posts.
 */
async function isCertificateCheckCrashed(page: Page): Promise<boolean> {
  if (!page.url().includes("/NexusWebTrade/Login/OTPLogin")) return false;
  const errors = await page.pageErrors({ filter: "since-navigation" });
  return errors.some((error) => error.stack?.includes("/bundles/serviSign"));
}

export async function assertYuantaTradeServiSignAvailable(
  page: Page,
  context: WorkflowContext,
): Promise<void> {
  if (!(await isYuantaSecurityComponentMissing(page))) return;
  await context.event("authentication", "failed", "servisign-unavailable");
  throw new ExternalPrerequisiteUnavailableError("yuanta-servisign");
}

/** Yuanta asks for the certificate on its login page before it posts the login, and again on RA/CheckCert after it. */
const CERTIFICATE_PAGE_PATHS: readonly string[] = ["/NexusWebTrade/Login/OTPLogin", "/NexusWebTrade/RA/CheckCert"];
const CERTIFICATE_PAGE_TIMEOUT_MS = 60_000;

/**
 * Fills the certificate form once on each certificate page, and returns when the
 * sign-in has left them and the next page has loaded. Each certificate page gets
 * 60 s to show its form, and another 60 s to move on after it.
 */
async function completeTypedCertificates(
  scope: FrameScope,
  credentials: YuantaTradeCredentials,
  context: WorkflowContext,
): Promise<void> {
  const { page } = scope;
  const filled = new Set<string>();
  let current = "";
  let deadline = 0;
  for (;;) {
    scope.signal.throwIfAborted();
    const { pathname } = new URL(page.url());
    if (!CERTIFICATE_PAGE_PATHS.includes(pathname)) {
      // The URL changes when the next page commits, before that page's prompts are in the DOM.
      await scope.withSignal((signal) => page.waitForLoadState("domcontentloaded", { timeout: 30_000, signal }));
      return;
    }
    if (pathname !== current) {
      current = pathname;
      deadline = Date.now() + CERTIFICATE_PAGE_TIMEOUT_MS;
    }
    await scope.race(assertYuantaTradeServiSignAvailable(page, context));
    if (await scope.race(isCertificateCheckCrashed(page))) throw new ProviderProtocolOutdatedError();
    if (!filled.has(pathname) && await scope.race(page.locator("#btnPfxFile").isVisible().catch(() => false))) {
      await fillTypedCertificate(scope, credentials, context);
      filled.add(pathname);
      deadline = Date.now() + CERTIFICATE_PAGE_TIMEOUT_MS;
      continue;
    }
    if (Date.now() >= deadline) {
      throw new errors.TimeoutError(filled.has(pathname)
        ? `YuanTa Trade stayed on ${pathname} after its certificate form.`
        : `Timed out waiting for the YuanTa certificate form on ${pathname}.`);
    }
    await scope.pause(500);
  }
}

async function fillTypedCertificate(
  scope: FrameScope,
  credentials: YuantaTradeCredentials,
  context: WorkflowContext,
): Promise<void> {
  const { page } = scope;
  const selectFileButton = page.locator("#btnPfxFile");
  await scope.withSignal((signal) => page.locator("#jpki_PfxFile").fill(credentials.yuanta_trade_ca_path, { signal }));
  const passwordField = page.locator("#jpki_PfxFilePwd");
  if (!(await scope.race(passwordField.isVisible().catch(() => false)))) {
    const stage: VerificationStage = {
      stageId: "yuanta-trade-certificate-selection",
      title: "Select the YuanTa Trade certificate",
      targets: [{
        id: "certificate-picker",
        label: "Certificate file selection",
        semanticId: "yuanta-trade.login.certificate-picker",
        modes: ["click"],
        locator: selectFileButton,
      }],
      contextRegions: [{
        id: "certificate-form",
        label: "Certificate sign-in form",
        semanticId: "yuanta-trade.login.certificate-form",
      }],
      completion: { mode: "inline", targetIds: ["certificate-picker"] },
      focus: {
        targetId: "certificate-picker",
        contextRegionIds: ["certificate-form"],
      },
    };
    await context.verification.complete(stage);
    await scope.withSignal((signal) => passwordField.waitFor({ state: "visible", timeout: 60_000, signal }));
  }
  await scope.withSignal((signal) => passwordField.fill(credentials.yuanta_trade_ca_password, { signal }));
  await scope.withSignal((signal) => page.locator("#btnGo").click({ signal }));
  await settleAfterNavigation(page, scope);
}

async function submitTypedLoginIfReady(scope: FrameScope): Promise<void> {
  const { page } = scope;
  const loginButton = page.locator("#loginBtn");
  if (!(await scope.race(loginButton.isVisible().catch(() => false)))) return;

  const checkbox = page.locator(YUANTA_TRADE_CAPTCHA_CHECKBOX_SELECTOR);
  if (await scope.race(checkbox.isVisible().catch(() => false))) {
    const checked = await scope.withSignal((signal) => checkbox.isChecked({ signal }).catch(() => false));
    if (!checked) {
      throw new Error("YuanTa Trade CAPTCHA checkbox was not completed.");
    }
  }
  if (await scope.race(yuantaTradeCaptchaModal(page).isVisible().catch(() => false))) {
    throw new Error("YuanTa Trade image challenge was not completed.");
  }
  await scope.withSignal((signal) => loginButton.click({ signal }));
  await settleAfterNavigation(page, scope);
}

async function signInYuantaTrade(
  scope: FrameScope,
  credentials: YuantaTradeCredentials,
  context: WorkflowContext,
): Promise<void> {
  const { page } = scope;
  await scope.withSignal((signal) => fillTradeLoginForm(page, credentials, signal));
  const canSwitchCaptcha = await scope.race(page.evaluate(() =>
    typeof (window as unknown as { switchCaptchaType?: unknown }).switchCaptchaType === "function",
  ).catch(() => false));
  if (canSwitchCaptcha) {
    await scope.race(page.evaluate(() => (
      window as unknown as { switchCaptchaType: (type: string) => void }
    ).switchCaptchaType("A")));
  }
  const audioInput = page.locator("#verificationCode");
  if (await scope.race(audioInput.isVisible().catch(() => false))) {
    await context.verification.complete(yuantaTradeAudioAssistanceStage(page));
    if (!(await scope.withSignal((signal) => audioInput.inputValue({ signal }))).trim()) {
      throw new Error("YuanTa Trade audio verification code was not entered.");
    }
  }

  const checkbox = page.locator(YUANTA_TRADE_CAPTCHA_CHECKBOX_SELECTOR);
  if (
    await scope.race(checkbox.isVisible().catch(() => false)) &&
    !(await scope.withSignal((signal) => checkbox.isChecked({ signal }).catch(() => false)))
  ) {
    await context.verification.complete(yuantaTradeCaptchaCheckboxAssistanceStage(page));
  }
  const modal = yuantaTradeCaptchaModal(page);
  if (await scope.race(modal.isVisible().catch(() => false))) {
    await context.verification.complete(await scope.race(yuantaTradeImageAssistanceStage(page)));
    if (await scope.race(modal.isVisible().catch(() => false))) {
      throw new Error("YuanTa Trade image challenge was not completed.");
    }
  }

  await scope.race(assertYuantaTradeServiSignAvailable(page, context));
  await submitTypedLoginIfReady(scope);
  await completeTypedCertificates(scope, credentials, context);
  await dismissPasswordChangeReminderIfPresent(scope);
  await dismissPersonalMessageIfPresent(scope);
  await acceptDisclaimerIfPresent(scope);
  await scope.withSignal((signal) => page.locator("#btnLogout").waitFor({ timeout: 120_000, signal }));
}

export function yuantaTradeSignInPlan(credentials: YuantaTradeCredentials, context: WorkflowContext): ShellPlan {
  return {
    own: (scope) => signInYuantaTrade(scope, credentials, context),
    signedIn: isSignedIn,
    dialogs: "accept-for-page",
    session: { none: "needs live verification" },
  };
}

async function authenticateYuantaTradePage(
  page: Page,
  credentials: YuantaTradeCredentials,
  context: WorkflowContext,
): Promise<boolean> {
  await grantYuantaBrowserPermissions(page);
  const { usedExistingSession } = await signIn(
    context,
    page,
    YUANTA_TRADE_SOURCE,
    yuantaTradeSignInPlan(credentials, context),
  );
  return usedExistingSession;
}

/** What one securities run reads and builds from, after the provider input is validated. */
export type YuantaTradeCollectionInput = Readonly<{
  credentials: YuantaTradeCredentials;
  accountIndex: number;
  holdingTypes: readonly HoldingType[];
  tradeTypes: readonly TradeType[];
  dateRange: Readonly<{ startDate: string; endDate: string }>;
}>;

/** The NexusWebTrade report pages as the read half needs them. */
export type YuantaTradeSource = Readonly<{
  captureReport: (
    reportType: string,
    params: Record<string, string | number>,
  ) => Promise<YuantaTradeReportPage>;
}>;

export function yuantaTradeSource(
  page: Page,
  product: YuantaTradeReportProduct,
): YuantaTradeSource {
  return {
    captureReport: (reportType, params) => captureTypedReport(page, reportType, params, product),
  };
}

/** Every requested report page one securities run read, in request order per category (ADR 0065). */
export type YuantaTradeSourceSnapshot = Readonly<{
  holdings: readonly YuantaTradeReportPage[];
  trades: readonly YuantaTradeReportPage[];
}>;

/** The staged securities product's summary and the counts the run result reports. */
export type YuantaTradeStaged = Readonly<{
  summary: ProductCollectionSummary;
  counts: YuantaTradeCollectedCounts;
}>;

/**
 * Capture every requested holding report, then every requested trade report.
 * This is the only half that touches the page.
 */
export async function readYuantaTradeSource(
  source: YuantaTradeSource,
  input: YuantaTradeCollectionInput,
  context: WorkflowContext,
  product: ProductCollectionHandle,
): Promise<YuantaTradeSourceSnapshot> {
  const requests = [
    ...input.holdingTypes.map((type) => ({
      reportType: type,
      params: { index: input.accountIndex },
      category: "holding" as const,
    })),
    ...input.tradeTypes.map((type) => ({
      reportType: type,
      params: tradeParams(input, type, input.dateRange),
      category: "trade" as const,
    })),
  ];
  await product.event("decoding", "started", "source-decoding-started");
  const holdings: ReportPage[] = [];
  const trades: ReportPage[] = [];
  try {
    for (const [index, request] of requests.entries()) {
      context.signal.throwIfAborted();
      const reportPage = await source.captureReport(request.reportType, request.params);
      (request.category === "holding" ? holdings : trades).push(reportPage);
      await product.event("collection", "advanced", "report-collected", {
        completed: index + 1,
        total: requests.length,
      });
      if (request.category === "holding" && holdings.length === input.holdingTypes.length) {
        await product.event("collection", "advanced", "source-structure-recorded", {
          sourceStructure: holdingStructure(holdings),
        });
      }
      if (request.category === "trade" && trades.length === input.tradeTypes.length) {
        await product.event("collection", "advanced", "source-structure-recorded", {
          sourceStructure: tradeStructure(trades),
        });
      }
    }
  } catch (error) {
    await product.event("collection", "failed", "source-collection-failed", {
      completed: holdings.length + trades.length,
      total: requests.length,
    });
    throw error;
  }
  context.signal.throwIfAborted();
  return { holdings, trades };
}

/**
 * Admit a complete holding and trade read, build the account-scoped canonical
 * investment captures and stage one commit per capture.
 */
export async function stageYuantaTrade(
  snapshot: YuantaTradeSourceSnapshot,
  input: YuantaTradeCollectionInput,
  context: WorkflowContext,
  product: ProductCollectionHandle,
): Promise<YuantaTradeStaged> {
  const { holdings, trades } = snapshot;
  const { dateRange } = input;
  const total = input.holdingTypes.length + input.tradeTypes.length;
  await product.validate(() => {
    if (!isCompleteHoldingCapture(holdings, input.holdingTypes)
      || !isCompleteTradeCapture(trades, input.tradeTypes, dateRange))
      throw new Error("YuanTa Trade source is incomplete; Canonical Financial Commit was rejected.");
  });

  await product.event("validation", "started", "source-validation-started", {
    completed: total,
    total,
  });
  const admission = await admitInvestments(product, () => {
    const tradeRows = normalizeTradeRows(trades, dateRange);
    const holdingRows = normalizeHoldingRows(holdings, dateRange);
    const captures: InvestmentValidatedCapture[] = buildYuantaTradeCanonicalCaptures(
      input.credentials,
      holdingRows,
      tradeRows,
      { dateRange, requestedTradeTypes: input.tradeTypes },
      () => context.now(),
    );
    if (captures.length === 0) {
      throw new Error("YuanTa Trade source contains no account-scoped investment capture.");
    }
    return { tradeRows, holdingRows, captures };
  });
  stageCanonicalInvestments(product, admission);
  const { tradeRows, holdingRows, captures } = admission;
  return {
    summary: {
      sourceCaptureCount: total,
      rowCount: holdingRows.length + tradeRows.length,
    },
    counts: {
      holdingPageCount: holdings.length,
      holdingGridCount: gridCount(holdings),
      holdingRowCount: holdingRows.length,
      tradePageCount: trades.length,
      tradeGridCount: gridCount(trades),
      tradeRowCount: tradeRows.length,
      canonicalCaptureCount: captures.length,
    },
  };
}

/** The securities product runner: read the report pages, then build and stage from them. */
export type YuantaTradeProductRunner = (
  page: Page,
  input: YuantaTradeCollectionInput,
  context: WorkflowContext,
  product: ProductCollectionHandle,
) => Promise<YuantaTradeStaged>;

const collectYuantaTradeSecurities: YuantaTradeProductRunner = async (page, input, context, product) => {
  const snapshot = await readYuantaTradeSource(
    yuantaTradeSource(page, product),
    input,
    context,
    product,
  );
  return stageYuantaTrade(snapshot, input, context, product);
};

/** App-owned Yuanta Trade path: complete in-memory collection and admission precede one injected commit request. */
export function yuantaTradeWorkflow(
  collectSecurities: YuantaTradeProductRunner = collectYuantaTradeSecurities,
): VerifiedWorkflowEntry<
  "financialCommit" | "products",
  YuantaTradeProviderInput,
  WorkflowRunResult,
  never,
  YuantaTradeVerifiedInput
> {
  return {
    parseInput(verified, raw) {
      const parsed = yuantaTradeInputSchema.safeParse(raw);
      if (!parsed.success) throw new Error("YuanTa Trade workflow selection is invalid.");
      const input = parsed.data;
      if (!input.includeHoldings || !input.includeTrades) {
        throw new Error("YuanTa Trade canonical collection requires holdings and trades.");
      }
      if (
        new Set(input.holdingTypes).size !== input.holdingTypes.length ||
        new Set(input.tradeTypes).size !== input.tradeTypes.length
      ) {
        throw new Error("YuanTa Trade source selection contains duplicate report types.");
      }
      return { ...verified, ...input };
    },
    run: (context, input) => runYuantaTradeWorkflow(context, input, collectSecurities),
  };
}

async function runYuantaTradeWorkflow(
  context: WorkflowContextWith<"financialCommit" | "products">,
  input: YuantaTradeProviderInput,
  collectSecurities: YuantaTradeProductRunner,
): Promise<WorkflowRunResult> {
  /** The securities query over the product's collection period, as YuanTa's YYYY/MM/DD dates. */
  const collectionInput = ({ start, end }: CollectionPeriod): YuantaTradeCollectionInput => ({
    credentials: input.credentials,
    accountIndex: input.accountIndex,
    holdingTypes: input.holdingTypes,
    tradeTypes: input.tradeTypes,
    dateRange: { startDate: start.replaceAll("-", "/"), endDate: end.replaceAll("-", "/") },
  });

  return context.browser.withPage(async (page) => {
    context.signal.throwIfAborted();
    await authenticateYuantaTradePage(page, input.credentials, context);
    context.signal.throwIfAborted();

    const summary = await context.products.collect({
      securities: async (product): Promise<ProductCollectionSummary> => {
        const staged = await collectSecurities(page, collectionInput(product.collectionPeriod()), context, product);
        return { ...staged.summary, counts: staged.counts };
      },
    });
    return productRunResult(summary);
  });
}
