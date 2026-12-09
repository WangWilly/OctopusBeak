import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyBankTransactionKind, classifyCreditCardInflowKind, classifyCreditCardOutflowKind } from "./transaction-kind-classifier.ts";

const fubonDeposit = { institutionKey: "fubon", stream: "domestic-deposit" } as const;

test("a Fubon currency exchange moves money between the person's own accounts", () => {
  for (const direction of ["outflow", "inflow"] as const) {
    for (const description of ["行動換匯 · 01234567890123測試分行 更多", "網路換匯 · 01234567890123測試分行", "換匯"]) {
      assert.equal(
        classifyBankTransactionKind({ ...fubonDeposit, direction, description }).value,
        "transfer.internal",
        `${direction} ${description}`,
      );
    }
  }
});

test("a Fubon description that only mentions an exchange later stays a purchase", () => {
  assert.equal(
    classifyBankTransactionKind({ ...fubonDeposit, direction: "outflow", description: "行動支付 · 換匯小舖" }).value,
    "purchase",
  );
});

test("Fubon's label rules follow the Institution, not the source that reported the row", () => {
  // A Fubon account TDCC reports carries Fubon's own labels.
  assert.equal(classifyBankTransactionKind({ ...fubonDeposit, direction: "outflow", description: "放款繳款 · 測試" }).value, "payment.loan");
  // Another bank's row with the same words keeps the shared rules.
  const other = { institutionKey: "bank-007", stream: "domestic-deposit" } as const;
  assert.equal(classifyBankTransactionKind({ ...other, direction: "outflow", description: "放款繳款 · 測試" }).value, "purchase");
});

test("a card inflow's issuer label names what it is", () => {
  for (const [description, value] of [
    ["網路繳款", "payment.credit_card"],
    ["行動銀行繳款", "payment.credit_card"],
    ["自動扣繳 謝謝", "payment.credit_card"],
    ["繳款-謝謝", "payment.credit_card"],
    ["PAYMENT - THANK YOU", "payment.credit_card"],
    ["沖正", "reversal"],
    ["現金回饋", "income.reward"],
    ["鑽金紅利回饋", "income.reward"],
  ] as const)
    assert.equal(classifyCreditCardInflowKind(description)?.value, value, description);
});

test("a merchant's credit, a refund, or a label naming nothing gets no Kind from its description", () => {
  for (const description of [
    "中華電信繳費", "台灣大哥大電信繳費", "GOOGLE PAYMENT", "AMAZON PAYMENTS", "STRIPE PAYMENT",
    "街口支付扣款", "台電電費自動扣繳", "中華電信自動扣繳", "悠遊卡自動加值扣款", "溢繳款退回", "全聯福利中心 退貨", "刷退 統一超商", "全聯福利中心", "", null,
  ])
    assert.equal(classifyCreditCardInflowKind(description), null, String(description));
});

const deposit = (direction: "inflow" | "outflow", description: string, sourcePayload: string | null = null) =>
  classifyBankTransactionKind({ institutionKey: "bank-999", stream: "foreign-currency-deposit", direction, description, sourcePayload }).value;

test("a payload's field names are not words: a feeAmount key does not make a row a fee", () => {
  const payload = JSON.stringify({ feeAmount: "0", description: "轉帳", contentHash: "sha256:fee-ach-atm-0123" });
  assert.equal(deposit("outflow", "轉帳", payload), "purchase");
  assert.equal(deposit("inflow", "轉帳", payload), "receipt");
  // The payload's own text still counts.
  assert.equal(deposit("outflow", "轉帳", JSON.stringify({ sourcePayload: { memo: "跨行手續費" } })), "transfer.external");
  assert.equal(deposit("outflow", "扣款", JSON.stringify({ sourcePayload: { memo: "手續費" } })), "fee.bank");
});

test("any bank's currency exchange label moves money between the person's own accounts", () => {
  for (const direction of ["inflow", "outflow"] as const)
    for (const description of ["手機換匯", "行動換匯 · 0123", "網路換匯", "換匯"])
      assert.equal(deposit(direction, description, JSON.stringify({ feeAmount: "1" })), "transfer.internal", `${direction} ${description}`);
  assert.equal(deposit("outflow", "換匯手續費"), "fee.bank", "an exchange's own fee row stays a fee");
  assert.equal(deposit("outflow", "換匯 · 手續費"), "fee.bank", "a fee written after the exchange label stays a fee");
  assert.equal(deposit("outflow", "網購 · 換匯優惠"), "purchase", "the word elsewhere is not the label");
});

test("a bank's fee line is a fee even when its label names the transfer it charged for", () => {
  for (const [description, value] of [
    ["跨行手續費", "fee.bank"],
    ["轉帳手續費", "fee.bank"],
    ["匯款手續費", "fee.bank"],
    ["電匯手續費 · 0123", "fee.bank"],
    ["自動轉帳手續費", "fee.bank"],
    ["跨行服務費", "fee.bank"],
    ["Debit ACH手續費", "fee.bank"],
    ["複委託手續費", "fee.investment"],
  ] as const)
    assert.equal(deposit("outflow", description), value, description);
  assert.equal(
    classifyBankTransactionKind({ ...fubonDeposit, direction: "outflow", description: "跨行手續費" }).value,
    "fee.bank",
  );
});

test("a transfer that waives or notes a fee stays a transfer", () => {
  for (const description of ["跨行轉帳免手續費", "跨行匯款 · 免手續費", "跨行轉帳 · 手續費", "匯款 · 含手續費15元", "跨行轉帳 含手續費", "跨行轉帳含手續費"])
    assert.equal(deposit("outflow", description), "transfer.external", description);
});

test("investment settlement, dividend and deposit interest labels name their Kind", () => {
  for (const [direction, description, value] of [
    ["outflow", "複委託 · 股票", "transfer.investment_contribution"],
    ["inflow", "複委託 · 股票", "transfer.investment_withdrawal"],
    ["outflow", "Debit 交割股款", "transfer.investment_contribution"],
    ["inflow", "Credit 交割股款", "transfer.investment_withdrawal"],
    ["inflow", "Credit ABCD 息", "income.dividend"],
    ["inflow", "基金配息", "income.dividend"],
    ["inflow", "存款息", "interest.earned"],
    ["inflow", "活存息", "interest.earned"],
  ] as const)
    assert.equal(deposit(direction, description), value, `${direction} ${description}`);
  assert.equal(deposit("outflow", "Debit ABCD 息"), "purchase", "a dividend label on an outflow is not income");
  assert.equal(deposit("outflow", "活存息"), "purchase", "an interest label on an outflow is not earned interest");
});

test("a card outflow whose whole issuer label names interest or a fee gets that Kind", () => {
  for (const [description, value] of [
    ["循環利息", "interest.charged"],
    ["循環信用利息", "interest.charged"],
    ["預借現金利息", "interest.charged"],
    ["利息", "interest.charged"],
    ["FINANCE CHARGE", "interest.charged"],
    ["Interest Charge", "interest.charged"],
    ["年費", "fee.card"],
    ["信用卡年費", "fee.card"],
    ["國外交易手續費", "fee.card"],
    ["國外交易服務費", "fee.card"],
    ["國外交易服務費（簽帳 1,234 )", "fee.card"],
    ["(X-0001)國外交易授權結匯手續費", "fee.card"],
    ["海外手續費", "fee.card"],
    ["預借現金手續費", "fee.card"],
    ["分期手續費", "fee.card"],
    ["滯納金", "fee.card"],
    ["違約金", "fee.card"],
    ["手續費", "fee.card"],
    [" 年 費 ", "fee.card"],
    ["年費 · 白金卡", "fee.card"],
    ["ANNUAL FEE", "fee.card"],
    ["FOREIGN TRANSACTION FEE", "fee.card"],
    ["LATE FEE", "fee.card"],
    ["ＬＡＴＥ　ＦＥＥ", "fee.card"],
  ] as const)
    assert.equal(classifyCreditCardOutflowKind(description)?.value, value, description);
});

test("a merchant whose name merely holds a fee or interest word stays a purchase", () => {
  for (const description of [
    "測試健身房會員年費", "測試量販店續期會員年費", "測試手續費代辦", "息壤咖啡", "消費", "測試利息計算機專賣",
    "測試錢包－測試公司水費", "測試停車場停車費", "FEEDBACK STORE", "COFFEE HOUSE", "INTEREST BOOKS", "LATE NIGHT DINER",
    "測試商店 · 國外交易手續費", "國外交易手續費退回", "", null,
  ])
    assert.equal(classifyCreditCardOutflowKind(description), null, String(description));
});

const labelKind = (institutionKey: string, direction: "inflow" | "outflow", description: string) =>
  classifyBankTransactionKind({ institutionKey, stream: "domestic-deposit", direction, description }).value;

test("Fubon's and HNCB's fixed labels give their Kind in the direction the bank writes them (ADR 0173)", () => {
  for (const [institutionKey, direction, description, value] of [
    ["fubon", "outflow", "行動跨轉 · 測試收款人", "transfer.external"],
    ["fubon", "inflow", "ＣＤ轉收 · 0000", "transfer.external"],
    ["fubon", "inflow", "CD轉收", "transfer.external"],
    ["fubon", "inflow", "匯入款 · 測試匯款人", "transfer.external"],
    ["fubon", "outflow", "轉支", "transfer"],
    ["fubon", "outflow", "繳費 · 測試電信", "payment.bill"],
    ["hncb", "outflow", "繳 費 · 測試瓦斯", "payment.bill"],
    ["hncb", "outflow", "線上繳", "payment.bill"],
    ["hncb", "outflow", "網路轉 · 測試", "transfer"],
    ["hncb", "inflow", "網路轉 · 測試", "transfer"],
  ] as const)
    assert.equal(labelKind(institutionKey, direction, description), value, `${institutionKey} ${direction} ${description}`);
});

test("a Fubon or HNCB label in the other direction, at another bank, or with more words reads like any description", () => {
  for (const [institutionKey, direction, description] of [
    ["fubon", "inflow", "行動跨轉"],
    ["fubon", "outflow", "ＣＤ轉收"],
    ["fubon", "outflow", "匯入款"],
    ["fubon", "inflow", "轉支"],
    ["fubon", "inflow", "繳費"],
    ["hncb", "inflow", "繳 費"],
    ["hncb", "inflow", "線上繳"],
    ["hncb", "outflow", "行動跨轉"],
    ["hncb", "outflow", "轉支"],
    ["fubon", "outflow", "線上繳"],
    ["fubon", "outflow", "網路轉"],
    ["bank-999", "outflow", "繳費"],
    ["bank-999", "outflow", "網路轉"],
    ["fubon", "outflow", "行動跨轉測試"],
    ["fubon", "outflow", "測試 · 行動跨轉"],
  ] as const)
    assert.equal(
      labelKind(institutionKey, direction, description),
      direction === "outflow" ? "purchase" : "receipt",
      `${institutionKey} ${direction} ${description}`,
    );
  assert.equal(labelKind("fubon", "outflow", "行動跨轉退回"), "refund", "a longer label is not the transfer label");
});

test("Fubon's card-payment grammar keeps precedence over its 繳費 label", () => {
  assert.equal(labelKind("fubon", "outflow", "行動繳費 · 台新信用卡款"), "payment.credit_card");
  assert.equal(labelKind("fubon", "outflow", "繳費 · 繳富邦信用卡款"), "payment.credit_card");
  assert.equal(labelKind("fubon", "outflow", "繳費 · 測試水費"), "payment.bill");
});

test("a Fubon or HNCB label refines only a fallback or a weak transfer: a row the other rules decide keeps their Kind", () => {
  for (const [institutionKey, direction, description, value] of [
    ["fubon", "outflow", "行動跨轉 · 房貸", "payment.loan"],
    ["fubon", "outflow", "行動跨轉 · 台新卡費", "payment.credit_card"],
    ["fubon", "outflow", "行動跨轉 · 稅款", "tax.payment"],
    ["fubon", "outflow", "行動跨轉 · 本人帳戶", "transfer.internal"],
    ["fubon", "outflow", "繳費 · 房貸", "payment.loan"],
    ["hncb", "outflow", "繳 費 · 綜所稅", "tax.payment"],
    ["hncb", "outflow", "繳 費 · 卡費", "payment.credit_card"],
    ["hncb", "outflow", "線上繳 · 信貸還款", "payment.loan"],
    ["hncb", "outflow", "網路轉 · 自動轉帳", "transfer.internal"],
    ["fubon", "inflow", "匯入款 · 薪資", "income.employment.salary"],
    ["fubon", "inflow", "匯入款 · 台積電股利", "income.dividend"],
    ["fubon", "inflow", "匯入款 · 退款", "refund"],
    ["fubon", "inflow", "ＣＤ轉收 · 利息", "interest.earned"],
    ["hncb", "inflow", "網路轉 · 薪資", "income.employment.salary"],
    ["hncb", "inflow", "網路轉 · 退款", "refund"],
  ] as const)
    assert.equal(labelKind(institutionKey, direction, description), value, `${institutionKey} ${direction} ${description}`);
  // A keyword's weak transfer and the direction fallback are what a label refines.
  assert.equal(labelKind("hncb", "outflow", "繳 費 · 跨行"), "payment.bill");
  assert.equal(labelKind("hncb", "outflow", "繳 費 · 台新信用卡款"), "payment.bill");
  assert.equal(labelKind("fubon", "outflow", "轉支 · 複委託"), "transfer");
});
