import assert from "node:assert/strict";
import test from "node:test";
import { accountNumberComparisonKey, memoAccountReference } from "./memo-account-reference.ts";

const fubon = { integrationNamespace: "fubon", stream: "domestic-deposit" } as const;
const sinopac = { integrationNamespace: "sinopac", stream: "domestic-deposit" } as const;
const FUBON_CONTRACT = "fubon/domestic-deposit-note-account/v1";
const SINOPAC_CONTRACT = "sinopac/domestic-deposit-note-account/v1";

test("a Fubon note names an account as 14 digits or 00 and 14 digits, alone or before a Han branch name (ADR 0171)", () => {
  const named = { accountDigits: "12345678901234", contractVersion: FUBON_CONTRACT };
  assert.deepEqual(memoAccountReference(fubon, "跨行轉出 · 12345678901234台北分行"), named, "14 digits and a branch");
  assert.deepEqual(memoAccountReference(fubon, "跨行轉出 · 0012345678901234"), named, "the sixteen-digit field drops its 00 padding");
  assert.deepEqual(memoAccountReference(fubon, "跨行轉出 · 0012345678901234 板橋分行"), named, "the padded field before a branch");
  assert.deepEqual(memoAccountReference(fubon, "跨行轉出 · 12345678901234"), named, "nothing after the number");
});

test("a SinoPac note names an account as exactly 14 digits, alone or before a symbol (ADR 0171)", () => {
  const named = { accountDigits: "12345678901234", contractVersion: SINOPAC_CONTRACT };
  assert.deepEqual(memoAccountReference(sinopac, "轉帳 · 12345678901234/房租"), named);
  assert.deepEqual(memoAccountReference(sinopac, "轉帳 · 12345678901234"), named);
});

test("a masked, partial, misplaced or uncontracted number names no account", () => {
  for (const [source, description, reason] of [
    [fubon, "跨行轉出 · 1234****901234", "masked digits"],
    [fubon, "跨行轉出 · 123456xxxx1234台北分行", "masked with x"],
    [sinopac, "轉帳 · 12345678901234****", "a masked tail"],
    [sinopac, "轉帳 · 1234•••••••234", "masked with dots"],
    [fubon, "12345678901234 · 台北分行", "the number in the label, before the separator"],
    [fubon, "12345678901234", "no note at all"],
    [fubon, "跨行轉出 · 123456789012345", "15 digits"],
    [sinopac, "轉帳 · 123456789012345", "15 digits"],
    [fubon, "跨行轉出 · 1234567890123456", "16 digits without the 00 padding"],
    [fubon, "放款繳款 · 12345678901234123456", "a loan account's six-digit provider suffix"],
    [fubon, "跨行轉出 · 12345678901234 REF", "text after the number that is not a branch name"],
    [{ integrationNamespace: "cathay", stream: "domestic-deposit" }, "轉帳 · 12345678901234", "a source with no contract"],
    [{ integrationNamespace: "tdcc", stream: "domestic-deposit" }, "轉帳 · 12345678901234", "an Intermediary source writing for a contracted bank"],
    [{ integrationNamespace: "fubon", stream: "foreign-currency-deposit" }, "轉帳 · 12345678901234", "a stream the contract does not cover"],
  ] as const) assert.equal(memoAccountReference(source, description), null, reason);
});

test("account numbers compare by their digits without leading zeros, and a masked one has no key", () => {
  assert.equal(accountNumberComparisonKey("0012345678901234"), accountNumberComparisonKey("12345678901234"));
  assert.equal(accountNumberComparisonKey("012-345-678901-2"), "123456789012");
  assert.equal(accountNumberComparisonKey("****1234"), null);
  assert.equal(accountNumberComparisonKey("0000"), null);
});
