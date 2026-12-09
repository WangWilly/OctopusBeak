import assert from "node:assert/strict";
import test from "node:test";
import { isCalendarDate, isCalendarDay } from "./calendar-date.ts";

/** The idiom this module replaces, guarded so an invalid Date is false instead of throwing. */
const roundTrips = (value: string): boolean => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

test("a real day is a calendar date", () => {
  for (const value of ["2026-01-01", "2026-12-31", "2024-02-29", "2000-02-29", "2026-04-30", "0100-01-01", "9999-12-31"]) {
    assert.equal(isCalendarDate(value), true, value);
  }
});

test("a part out of range is false instead of throwing", () => {
  for (const value of ["2026-13-01", "2026-00-10", "2026-01-00", "2026-01-32", "2026-99-99", "0000-00-00"]) {
    assert.equal(isCalendarDate(value), false, value);
  }
});

test("a year before 100 is false, since Date.UTC reads it as 19xx", () => {
  for (const value of ["0000-01-01", "0001-01-01", "0050-06-15", "0099-12-31"]) {
    assert.equal(isCalendarDate(value), false, value);
  }
  assert.equal(isCalendarDay(99, 12, 31), false);
  assert.equal(isCalendarDay(100, 1, 1), true);
});

test("a day past the end of its month is false", () => {
  for (const value of ["2026-02-29", "1900-02-29", "2100-02-29", "2026-02-30", "2026-04-31", "2026-06-31", "2026-09-31", "2026-11-31"]) {
    assert.equal(isCalendarDate(value), false, value);
  }
});

test("only the exact YYYY-MM-DD shape is a calendar date", () => {
  for (const value of ["2026-1-01", "2026/01/01", "20260101", " 2026-01-01", "2026-01-01 ", "2026-01-01T00:00:00Z", "+02026-01-01", "", "２０２６-01-01"]) {
    assert.equal(isCalendarDate(value), false, JSON.stringify(value));
  }
});

test("isCalendarDay takes numeric parts and refuses fractions", () => {
  assert.equal(isCalendarDay(2024, 2, 29), true);
  assert.equal(isCalendarDay(2026, 2, 29), false);
  assert.equal(isCalendarDay(2026, 13, 1), false);
  assert.equal(isCalendarDay(2026, 1.5, 1), false);
  assert.equal(isCalendarDay(Number.NaN, 1, 1), false);
});

test("every shaped day of four years agrees with the guarded Date round trip", () => {
  for (const year of [1900, 2000, 2024, 2026]) {
    for (let month = 0; month <= 13; month += 1) {
      for (let day = 0; day <= 32; day += 1) {
        const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        assert.equal(isCalendarDate(value), roundTrips(value), value);
      }
    }
  }
});
