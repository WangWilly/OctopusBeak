import assert from "node:assert/strict";
import test from "node:test";
import type { CashFlowExclusion, KindEvidence } from "../../ledger/pglite/cash-flow.ts";
import type { MatchKind } from "../../ledger/pglite/match-evidence-rejection.ts";
import { translations } from "../i18n/i18n.ts";
import type { CashFlowRow } from "./model.ts";
import {
  allocationDraftState,
  detailRefusal,
  editableRow,
  initialAllocationLines,
  matchRejectRequest,
  matchWithdrawRequest,
  noteSaveEnabled,
  plainAmount,
  rejectableMatch,
  type EditableCashFlowRow,
} from "./transaction-detail.ts";

const account = { id: "card", source: "canonical", institutionKey: null, stream: null, mask: null, name: null } as const;

function row(id: string, overrides: Partial<CashFlowRow> = {}): CashFlowRow {
  return {
    transactionId: id,
    source: "canonical",
    accountId: "card",
    direction: "outflow",
    date: "2026-09-08",
    amount: { coefficient: "125050", scale: 2, currency: "TWD" },
    kind: { code: "purchase", basis: "evidence" },
    cashFlow: { class: "outflow", categories: [{ category: "dining", group: "dining", amount: { coefficient: "125050", scale: 2 } }] },
    details: {
      description: "Costco", counterparty: null, note: null, time: null, account,
      edit: { purchaseId: `transaction:${id}`, categorizable: true, spendingPurchase: true, categorization: { mode: "single", origin: "derived", categoryCode: "dining" }, userNote: false, tags: [], rejections: [] },
      exclusion: null,
    },
    transferLinkId: null,
    ...overrides,
  } as CashFlowRow;
}

test("the draft shows the exact remainder and sends only what the worker would accept", () => {
  const costco = row("a");
  const under = allocationDraftState(costco, [{ categoryCode: "food_and_groceries", amountText: "1,000" }, { categoryCode: "household_goods_and_services", amountText: "250" }]);
  assert.equal(under.balance, -1);
  assert.deepEqual(under.remainder, { coefficient: "5", scale: 1 });
  assert.equal(under.problem, "sum");
  const exact = allocationDraftState(costco, [{ categoryCode: "food_and_groceries", amountText: "1000" }, { categoryCode: "household_goods_and_services", amountText: "250.50" }]);
  assert.equal(exact.balance, 0);
  assert.equal(exact.problem, null);
  assert.deepEqual(exact.components, [
    { categoryCode: "food_and_groceries", amount: { coefficient: "1000", scale: 0, currency: "TWD" } },
    { categoryCode: "household_goods_and_services", amount: { coefficient: "2505", scale: 1, currency: "TWD" } },
  ]);
  const over = allocationDraftState(costco, [{ categoryCode: "food_and_groceries", amountText: "1000" }, { categoryCode: "travel", amountText: "300" }]);
  assert.equal(over.balance, 1);
  assert.equal(allocationDraftState(costco, [{ categoryCode: "", amountText: "1250.50" }, { categoryCode: "travel", amountText: "0" }]).problem, "category");
  assert.equal(allocationDraftState(costco, [{ categoryCode: "dining", amountText: "abc" }, { categoryCode: "travel", amountText: "1" }]).problem, "amount");
});

test("the editor starts from the row's single category taking the whole amount", () => {
  const costco = row("a");
  assert.ok(editableRow(costco));
  assert.deepEqual(initialAllocationLines(costco, plainAmount), [
    { categoryCode: "dining", amountText: "1250.50" },
    { categoryCode: "", amountText: "" },
  ]);
  assert.equal(plainAmount({ coefficient: "5", scale: 2 }), "0.05");
});

test("a failed write names its refusal from the page read again", () => {
  const manual = row("m", { source: "manual", details: { ...row("m").details, edit: null } });
  assert.equal(detailRefusal("a", [row("a")]), null, "still there: the store moved on, try again");
  assert.equal(detailRefusal("a", [row("b")]), "gone");
  assert.equal(detailRefusal("m", [manual]), "not_editable");
  assert.equal(editableRow(manual), false);
});

test("saving a note is offered only when it would write: a changed note, or clearing the person's own note", () => {
  const withNote = (note: string | null, userNote: boolean) => {
    const base = row("n");
    return { ...base, details: { ...base.details, note, edit: { ...base.details.edit!, userNote } } } as EditableCashFlowRow;
  };
  assert.equal(noteSaveEnabled("午餐", withNote("午餐", true)), false, "unchanged");
  assert.equal(noteSaveEnabled(" 晚餐 ", withNote("午餐", true)), true);
  assert.equal(noteSaveEnabled("", withNote("午餐", true)), true, "clearing the person's own note");
  assert.equal(noteSaveEnabled("", withNote("店家備註", false)), false, "a Derived note cannot be cleared, so an empty draft writes nothing");
  assert.equal(noteSaveEnabled("", withNote(null, false)), false);
  assert.equal(noteSaveEnabled("長".repeat(501), withNote(null, false)), false);
});

const sinopac = { id: "sinopac", source: "canonical", institutionKey: "sinopac", stream: "domestic-deposit", mask: "9876", name: null } as const;

/** Each match's evidence, its reject button and its rejected line in English and Traditional Chinese; keyed by match, so a new one fails to compile until written here. */
const MATCH_COPY: Readonly<Record<MatchKind, readonly [KindEvidence, string, string, string, string]>> = {
  "statement-figure": [{ basis: "statement-figure", institutionKey: "esun", month: "2026-11", figure: "total", preview: false },
    "Not a card bill payment", "這筆不是信用卡繳款", "You said this is not a card bill payment", "你已表示這筆不是信用卡繳款"],
  "account-number": [{ basis: "account-number", account: sinopac },
    "Not a transfer between my accounts", "這筆不是自己帳戶間的轉帳", "You said this is not a transfer between your accounts", "你已表示這筆不是自己帳戶間的轉帳"],
  "account-number-counterpart": [{ basis: "account-number-counterpart", account: sinopac },
    "Not a transfer between my accounts", "這筆不是自己帳戶間的轉帳", "You said this is not a transfer between your accounts", "你已表示這筆不是自己帳戶間的轉帳"],
};

const excluded = (exclusion: CashFlowExclusion | null): EditableCashFlowRow => {
  const base = row("x");
  return { ...base, cashFlow: { class: "not_counted", reason: "transfer" }, details: { ...base.details, exclusion } } as EditableCashFlowRow;
};

test("the evidence line of a match offers its rejection, and a rejected match its undo, in both languages (ADR 0172)", () => {
  const copy = { en: translations.en.cashFlow.detail.matchRejection, zh: translations["zh-TW"].cashFlow.detail.matchRejection };
  for (const [match, [evidence, rejectEn, rejectZh, rejectedEn, rejectedZh]] of Object.entries(MATCH_COPY) as [MatchKind, (typeof MATCH_COPY)[MatchKind]][]) {
    const offered = excluded({ cause: "kind", evidence });
    assert.equal(rejectableMatch(offered), match);
    assert.deepEqual(matchRejectRequest(offered, match, 7), { action: "reject", kind: "match_reject", transactionId: "x", matchKind: match, dataVersion: 7 });
    assert.deepEqual(matchWithdrawRequest(offered, match, 7), { action: "withdraw", kind: "match_withdraw", transactionId: "x", matchKind: match, dataVersion: 7 });
    assert.deepEqual([copy.en.reject[match], copy.zh.reject[match], copy.en.rejected[match], copy.zh.rejected[match]], [rejectEn, rejectZh, rejectedEn, rejectedZh]);
  }
  assert.deepEqual([copy.en.undo, copy.zh.undo], ["Undo", "復原"]);
  const others: readonly (CashFlowExclusion | null)[] = [
    { cause: "kind", evidence: { basis: "bank-label", label: "手機換匯" } },
    { cause: "kind", evidence: { basis: "loan-repayment" } },
    { cause: "transfer-link", origin: "confirmed", counterpart: sinopac },
    null,
  ];
  for (const exclusion of others)
    assert.equal(rejectableMatch(excluded(exclusion)), null, "a bank label, a relation, a link or a counted row offers no rejection");
});
