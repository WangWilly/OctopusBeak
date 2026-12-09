import type { Locale } from "../i18n/i18n.ts";
import { formatPct } from "../overview/overview-format.ts";
import type { AssetPositionDto, CurrencyAmountDto, TransactionRowDto } from "../shared-ledger/types.ts";
import { addDays, transactionDay } from "./transaction-filters.ts";

const DIVIDEND_WINDOW_DAYS = 90;

function units(row: AssetPositionDto): number | null {
  const value = Number(row.units.replaceAll(",", ""));
  return Number.isFinite(value) ? value : null;
}

/** Value per unit; the canonical position carries no quoted price of its own. */
export function positionPrice(row: AssetPositionDto): number | null {
  const held = units(row);
  if (row.value === null || held === null || held <= 0) return null;
  return row.value / held;
}

/**
 * Each valued holding's share of the account. Shares compare one currency
 * only, the one carrying the most value, since no rates are applied here.
 */
export function positionShares(rows: readonly AssetPositionDto[]): ReadonlyMap<string, number> {
  const valued = rows.filter((row) => row.value !== null && row.value > 0);
  const totals = new Map<string, number>();
  for (const row of valued) totals.set(row.currency, (totals.get(row.currency) ?? 0) + (row.value ?? 0));
  const [currency, total] = [...totals].sort((left, right) => right[1] - left[1])[0] ?? [null, 0];
  return new Map(valued
    .filter((row) => row.currency === currency)
    .map((row) => [row.symbol, (row.value ?? 0) / total]));
}

type Exact = Readonly<{ coefficient: string; scale: number }>;

function atScale(exact: Exact, scale: number): bigint {
  return BigInt(exact.coefficient) * 10n ** BigInt(scale - exact.scale);
}

/**
 * Unrealized return excluding distributions, (value − cost) / cost, from the
 * cost and value of the same observation (ADR 0175), in whole tenths of a
 * percent rounded half away from zero, the precision the page and the CSV
 * show. Its sign is the sign of what they show, so a return that rounds to
 * zero is 0. Null when the source reports no cost, the cost is not positive,
 * the value is awaited, or the two are in different currencies, since no
 * rate is applied here.
 */
export function positionReturnTenths(row: AssetPositionDto): number | null {
  const cost = row.cost;
  if (!cost || cost.currency !== row.currency || row.value === null) return null;
  if (!cost.exact || !row.valueExact) {
    if (cost.value <= 0) return null;
    const ratio = (row.value - cost.value) / cost.value;
    return Math.sign(ratio) * Math.round(Math.abs(ratio) * 1000) || 0;
  }
  const scale = Math.max(cost.exact.scale, row.valueExact.scale);
  const paid = atScale(cost.exact, scale);
  if (paid <= 0n) return null;
  const gain = atScale(row.valueExact, scale) - paid;
  const magnitude = (2n * 1000n * (gain < 0n ? -gain : gain) + paid) / (2n * paid);
  return Number(gain < 0n ? -magnitude : magnitude) || 0;
}

/** A signed return such as `+5.0%`, an unsigned `0.0%`, or `—` when it cannot be computed. */
export function formatPositionReturn(row: AssetPositionDto, locale: Locale): string {
  const tenths = positionReturnTenths(row);
  return tenths === null ? "—" : formatPct(tenths / 1000, locale);
}

export function recentDividends(
  rows: readonly TransactionRowDto[],
  today: string,
  timeZone: string,
): { count: number; totals: CurrencyAmountDto[] } {
  const since = addDays(today, -(DIVIDEND_WINDOW_DAYS - 1));
  const dividends = rows.filter((row) => {
    const day = transactionDay(row, timeZone);
    return row.type === "dividend" && row.amount > 0 && day >= since && day <= today;
  });
  const totals = new Map<string, number>();
  for (const row of dividends) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount);
  return {
    count: dividends.length,
    totals: [...totals].map(([currency, value]) => ({ currency, value: Math.round(value * 1e8) / 1e8 })),
  };
}

function exactDecimal(exact: Exact | null | undefined, value: number | null): string {
  if (!exact) return value === null ? "" : String(value);
  const { coefficient, scale } = exact;
  const negative = coefficient.startsWith("-");
  const digits = coefficient.replace(/^-/, "").padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative ? `-${text}` : text;
}

function csvCell(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value;
}

export function positionsCsv(
  rows: readonly AssetPositionDto[],
  headers: Readonly<{
    symbol: string; name: string; units: string; price: string; value: string; cost: string; return: string; currency: string; share: string;
  }>,
): string {
  const shares = positionShares(rows);
  const lines = [
    [headers.symbol, headers.name, headers.units, headers.price, headers.value, headers.cost, headers.return, headers.currency, headers.share],
    ...rows.map((row) => {
      const price = positionPrice(row);
      const share = shares.get(row.symbol);
      const tenths = positionReturnTenths(row);
      // The currency column describes the row, so a cost in another currency is left out.
      const cost = row.cost?.currency === row.currency ? row.cost : null;
      return [
        row.symbol,
        row.name,
        row.units.replaceAll(",", ""),
        price === null ? "" : String(Number(price.toFixed(5))),
        exactDecimal(row.valueExact, row.value),
        cost ? exactDecimal(cost.exact, cost.value) : "",
        tenths === null ? "" : `${(tenths / 10).toFixed(1)}%`,
        row.currency,
        share === undefined ? "" : `${(share * 100).toFixed(1)}%`,
      ];
    }),
  ];
  // The byte-order mark lets spreadsheet apps read the file as UTF-8.
  return `﻿${lines.map((cells) => cells.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
