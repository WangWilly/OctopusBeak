const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * Whether a year, month, and day name a day on the Gregorian calendar.
 * It builds no `Date`, so an out-of-range part such as month 13 is false
 * rather than a `RangeError` from `toISOString`. A year before 100 is
 * false too, so a caller can pass any accepted day to `Date.UTC`, which
 * reads years 0-99 as 1900-1999.
 */
export function isCalendarDay(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 100 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= (month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1]!);
}

/** Whether a value is exactly `YYYY-MM-DD` and names a day on the Gregorian calendar. */
export function isCalendarDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  return match !== null && isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
}
