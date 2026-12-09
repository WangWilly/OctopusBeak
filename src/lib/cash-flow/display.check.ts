import assert from "node:assert/strict";
import test from "node:test";
import type { CashFlowExclusion, KindEvidence } from "../../ledger/pglite/cash-flow.ts";
import { translations } from "../i18n/i18n.ts";
import type { CashFlowAccount, CashFlowRow } from "./model.ts";
import { exclusionText, foldZeroRows } from "./display.ts";

function row(id: string, account: string, coefficient: string): CashFlowRow {
  return {
    transactionId: id,
    source: "canonical",
    accountId: account,
    date: "2026-11-11",
    amount: { coefficient, scale: 0, currency: "TWD" },
    direction: "inflow",
    kind: { code: "receipt", basis: "fallback" },
    cashFlow: { class: "inflow", group: "transfers_in" },
    details: {
      description: null, counterparty: null, note: null, time: null,
      account: { id: account, source: "canonical", institutionKey: null, stream: null, mask: null, name: null },
      edit: null,
      exclusion: null,
    },
    transferLinkId: null,
    exchangeLabel: false,
  };
}

test("an account's zero rows on one day fold into one entry where the first stood", () => {
  const entries = foldZeroRows("2026-11-11", [
    row("pay", "bank", "-1009"),
    row("yield", "maicoin", "0"),
    row("bill", "bank", "-1990"),
    row("hold", "maicoin", "0"),
    row("reward", "maicoin", "5"),
  ]);
  assert.deepEqual(entries.map((entry) => entry.kind === "row" ? entry.row.transactionId : entry.rows.map((member) => member.transactionId)), [
    "pay",
    ["yield", "hold"],
    "bill",
    "reward",
  ], "a non-zero reward from the same account stays a row");
  assert.equal(entries[1]?.kind === "zeros" ? entries[1].key : null, "2026-11-11:maicoin");
});

test("a zero row with something to show is never folded", () => {
  const zero = (id: string) => row(id, "maicoin", "0");
  const undecided: CashFlowRow = { ...zero("undecided"), cashFlow: { class: "unresolved" } as CashFlowRow["cashFlow"] };
  const transfer: CashFlowRow = { ...zero("transfer"), cashFlow: { class: "not_counted", reason: "transfer" } };
  const manual: CashFlowRow = { ...zero("manual"), source: "manual" };
  const base = zero("tagged");
  const tagged: CashFlowRow = { ...base, details: { ...base.details, edit: { tags: [{ tagId: "t", label: "check" }] } as unknown as CashFlowRow["details"]["edit"] } };
  const entries = foldZeroRows("2026-11-11", [zero("a"), undecided, transfer, manual, tagged, zero("b")]);
  assert.deepEqual(entries.map((entry) => entry.kind === "row" ? entry.row.transactionId : entry.rows.map((member) => member.transactionId)), [
    ["a", "b"],
    "undecided",
    "transfer",
    "manual",
    "tagged",
  ]);
});

test("a reward that reads as 0 TWD folds, and the entry carries the rows' sum", () => {
  const entries = foldZeroRows("2026-11-18", [
    { ...row("yield", "maicoin", "4"), amount: { coefficient: "4", scale: 2, currency: "TWD" } },
    { ...row("hold", "maicoin", "2"), amount: { coefficient: "2", scale: 2, currency: "TWD" } },
    { ...row("bigger", "maicoin", "496"), amount: { coefficient: "496", scale: 2, currency: "TWD" } },
  ]);
  assert.deepEqual(entries.map((entry) => entry.kind === "row" ? entry.row.transactionId : entry.rows.map((member) => member.transactionId)), [
    ["yield", "hold"],
    "bigger",
  ], "4.96 TWD reads as 5 and stays a row");
  assert.deepEqual(entries[0]?.kind === "zeros" ? entries[0].total : null, { coefficient: "6", scale: 2, currency: "TWD" });
});

test("a zero written at a finer scale still folds", () => {
  const entries = foldZeroRows("2026-11-11", [row("a", "maicoin", "000"), { ...row("b", "maicoin", "0"), amount: { coefficient: "000", scale: 2, currency: "TWD" } }]);
  assert.deepEqual(entries.map((entry) => entry.kind), ["zeros"]);
});

test("a lone zero row and zero rows from different accounts stay rows", () => {
  const entries = foldZeroRows("2026-11-11", [row("a", "maicoin", "0"), row("b", "binance", "0")]);
  assert.deepEqual(entries.map((entry) => entry.kind), ["row", "row"]);
});

type ExclusionCase = readonly [exclusion: CashFlowExclusion, en: string, zhTW: string];

const account = (institutionKey: string | null, mask: string | null): CashFlowAccount =>
  ({ id: "account", source: "canonical", institutionKey, stream: "domestic-deposit", mask, name: null });
const kind = (evidence: KindEvidence): CashFlowExclusion => ({ cause: "kind", evidence });

/** Every Kind evidence's line; keyed by basis, so a new basis fails to compile until its text is written here. */
const KIND_EVIDENCE_LINES: Readonly<Record<KindEvidence["basis"], readonly ExclusionCase[]>> = {
  "bank-label": [[kind({ basis: "bank-label", label: "手機換匯" }), "Bank label: 手機換匯", "銀行標籤：手機換匯"]],
  "bank-description": [[kind({ basis: "bank-description", description: "行動繳費·台新信用卡款" }),
    "Bank description: 行動繳費·台新信用卡款", "銀行說明：行動繳費·台新信用卡款"]],
  "description-words": [[kind({ basis: "description-words" }), "Decided by words in the bank's transaction text", "依銀行提供的交易文字判定"]],
  "statement-figure": [
    [kind({ basis: "statement-figure", institutionKey: "esun", month: "2026-11", figure: "total", preview: false }),
      "Amount equals the total due on the E.SUN Bank November statement", "金額等於玉山銀行 11 月帳單的應繳總額"],
    [kind({ basis: "statement-figure", institutionKey: "cathay", month: "2026-11", figure: "minimum", preview: true }),
      "Amount equals the minimum payment on the Cathay United Bank November statement (preview statement)", "金額等於國泰世華銀行 11 月帳單的最低應繳金額（預覽帳單）"],
    [kind({ basis: "statement-figure", institutionKey: "unlisted-bank", month: "2026-03", figure: "total", preview: false }),
      "Amount equals the total due on a March card statement", "金額等於一張 3 月信用卡帳單的應繳總額"],
  ],
  "account-number": [
    [kind({ basis: "account-number", account: account("sinopac", "1234") }),
      "The account number in the description is your Bank SinoPac account ****1234", "說明中的帳號是你的永豐銀行帳戶 ****1234"],
    [kind({ basis: "account-number", account: account("sinopac", null) }),
      "The account number in the description is your Bank SinoPac account", "說明中的帳號是你的永豐銀行帳戶"],
    [kind({ basis: "account-number", account: account(null, "1234") }),
      "The account number in the description is your account ****1234", "說明中的帳號是你的帳戶 ****1234"],
  ],
  "account-number-counterpart": [
    [kind({ basis: "account-number-counterpart", account: account("fubon", "5678") }),
      "A transaction on your Taipei Fubon Bank account ****5678 names this account's number in its description",
      "你的台北富邦銀行帳戶 ****5678 有一筆交易，說明寫著這個帳戶的帳號"],
    [kind({ basis: "account-number-counterpart", account: account(null, null) }),
      "A transaction on your other account names this account's number in its description", "你的另一個帳戶有一筆交易，說明寫著這個帳戶的帳號"],
  ],
  "loan-repayment": [[kind({ basis: "loan-repayment" }), "Matches a repayment recorded on your loan", "與貸款帳戶記錄的還款相符"]],
  "investment-funding": [
    [kind({ basis: "investment-funding", direction: "outflow" }), "Matches money moved into your investment account", "與投資帳戶記錄的入金相符"],
    [kind({ basis: "investment-funding", direction: "inflow" }), "Matches money moved out of your investment account", "與投資帳戶記錄的出金相符"],
  ],
  "loan-event": [[kind({ basis: "loan-event" }), "The loan account's own record states what this transaction is", "貸款帳戶的紀錄已註明這筆交易的性質"]],
  unrecorded: [[kind({ basis: "unrecorded" }), "No evidence for this kind was recorded", "沒有留下判定這個類型的依據"]],
};

/** Every other exclusion's line; keyed by cause, so a new cause fails to compile until its text is written here. */
const EXCLUSION_LINES: Readonly<Record<Exclude<CashFlowExclusion["cause"], "kind">, readonly ExclusionCase[]>> = {
  "transfer-link": [
    [{ cause: "transfer-link", origin: "confirmed", counterpart: account("fubon", "5678") },
      "Paired as a transfer with your Taipei Fubon Bank account ****5678 (confirmed by you)", "與台北富邦銀行帳戶 ****5678 的轉帳配對（已由你確認）"],
    [{ cause: "transfer-link", origin: "evidence", counterpart: account("esun", "0001") },
      "Paired as a transfer with your E.SUN Bank account ****0001 (paired automatically)", "與玉山銀行帳戶 ****0001 的轉帳配對（自動配對）"],
    [{ cause: "transfer-link", origin: "manual", counterpart: account(null, null) },
      "Paired as a transfer with your other account (paired by you)", "與另一個帳戶的轉帳配對（手動配對）"],
  ],
  "investment-account": [[{ cause: "investment-account" }, "Cash on an investment account counts on the account that funded it", "投資帳戶內的資金進出，已在出入金的帳戶計算"]],
  "manual-transfer": [[{ cause: "manual-transfer" }, "You recorded it as a transfer between your own accounts", "你記成自己帳戶之間的轉帳"]],
  "kind-undecided": [[{ cause: "kind-undecided" }, "The source says too little to tell what kind of transaction this is", "來源資料不足以判定交易類型"]],
  "kind-against-direction": [[{ cause: "kind-against-direction" }, "Its kind does not match which way the money moved", "交易類型與金額的進出方向不符"]],
  "unproven-refund": [[{ cause: "unproven-refund" }, "A card credit that names no refund, with no purchase found that it refunds", "卡片入帳沒有寫明是退款，也找不到對應的消費"]],
  "income-unvalued": [[{ cause: "income-unvalued" }, "No TWD value is known for this income at the time it arrived", "沒有這筆收入入帳當時的台幣價值"]],
};

test("every exclusion reads as one plain line in English and Traditional Chinese (ADR 0172)", () => {
  const cases = [
    ...Object.entries(KIND_EVIDENCE_LINES).flatMap(([basis, lines]) => lines.map((line) => [basis, line] as const)),
    ...Object.entries(EXCLUSION_LINES).flatMap(([cause, lines]) => lines.map((line) => [cause, line] as const)),
  ];
  for (const [key, [exclusion, en, zhTW]] of cases) {
    assert.equal(exclusion.cause === "kind" ? exclusion.evidence.basis : exclusion.cause, key, `the ${key} case shows its own variant`);
    assert.equal(exclusionText(translations.en, exclusion), en);
    assert.equal(exclusionText(translations["zh-TW"], exclusion), zhTW);
  }
});
