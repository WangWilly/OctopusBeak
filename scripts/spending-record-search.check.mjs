import assert from "node:assert/strict";
import test from "node:test";
import { acquireBrowserTestRuntime } from "./browser-test-runtime.mjs";
import { spendingDesktopApiInitScript } from "./spending-browser-harness.mjs";

const TWD = (value) => ({ currency: "TWD", coefficient: String(value), scale: 0 });
const month = "2026-10";
const total = { ...TWD(1835), count: 2 };
const day = (value) => ({ value, precision: "date", timeZone: "Asia/Taipei", basis: "purchase-date" });
const item = (itemId, name, quantity, unitPrice, amount) => ({ itemId, name, quantity, unitPrice: TWD(unitPrice), amount: TWD(amount), sourceFacts: {} });
const whole = (value) => ({ coefficient: String(value), scale: 0 });

function invoiceRecord(id, date, seller, amount, items) {
  const invoice = { invoiceId: id, revision: { invoiceNumber: `AB-${id}`, seller: { name: seller }, occurrence: day(date), total: TWD(amount), items } };
  return {
    purchaseId: `invoice:${id}`, basis: "invoice", amount: TWD(amount), occurrence: day(date), description: seller, invoice, transaction: null, items,
    possibleDuplicate: false, candidateIds: [], link: null, difference: null, refund: null, category: { mode: "absent" }, itemCategorizations: [], paymentSource: null,
  };
}

const louisa = invoiceRecord("inv-1", "2026-10-03", "路易莎咖啡", 395, [
  item("i1", "拿鐵 大杯", whole(2), 65, 130),
  item("i2", "拿鐵 中杯", whole(1), 55, 55),
  item("i3", "冰拿鐵", whole(1), 60, 60),
  item("i4", "燕麥拿鐵", { coefficient: "5", scale: 1 }, 100, 50),
  item("i5", "拿鐵 折扣", whole(1), -10, -10),
  item("i6", "司康", whole(1), 110, 110),
]);
const lastYear = invoiceRecord("inv-2", "2025-12-28", "Starbucks", 150, [item("i7", "拿鐵 大杯", whole(1), 150, 150)]);
const grocery = {
  ...invoiceRecord("inv-3", "2026-10-02", "全聯福利中心", 1440, [item("i8", "鮮奶", whole(2), 720, 1440)]),
  category: { mode: "single", origin: "derived", subject: "items", categoryCode: "food_and_groceries", labels: null, taxonomyId: "t", taxonomyVersion: "v1" },
};
const summary = {
  count: 1,
  counted: [TWD(395)].map((amount) => ({ ...amount, count: 1 })),
  possibleDuplicate: true,
  items: { purchaseCount: 1, amount: TWD(275), quantity: null, unitPrice: { latest: TWD(65), lowest: TWD(55), highest: TWD(100) }, excludesSeparateDiscounts: false },
};
const model = {
  canonical: { availability: "available", knowledgePoint: 7, totalsByCurrency: [], totalStatus: "complete" },
  invoices: [],
  manual: {
    revision: 1,
    purchases: [
      { transactionId: "m1", accountId: "wallet", accountName: "錢包", occurredOn: "2026-10-02", amount: "65", currency: "TWD", personalCategory: "dining", note: "拿鐵 外帶" },
      { transactionId: "m2", accountId: "wallet", accountName: "錢包", occurredOn: "2026-10-04", amount: "30", currency: "TWD", personalCategory: "dining", note: "早餐" },
    ],
  },
  purchaseReport: {
    status: "ok", kind: "current", knowledgeAt: 7, financialAt: null, records: [], candidates: [], totalsByCurrency: [total], totalStatus: "complete",
    summary: {
      recordCount: 2, candidateCount: null, pendingCandidateCount: null, candidateState: "unloaded", currencies: ["TWD"], totalsByCurrency: [total],
      monthTotals: [
        { month: "2026-09", recordCount: 1, activeDayCount: 1, pendingCandidateCount: null, totalsByCurrency: [{ ...TWD(80), count: 1 }] },
        { month, recordCount: 2, activeDayCount: 2, pendingCandidateCount: null, totalsByCurrency: [total] },
      ],
      dayTotals: [
        { month, date: "2026-10-02", recordCount: 1, totalsByCurrency: [{ ...TWD(1440), count: 1 }] },
        { month, date: "2026-10-03", recordCount: 1, totalsByCurrency: [{ ...TWD(395), count: 1 }] },
      ],
      categoryTotalsByMonth: [
        { month, currency: "TWD", categoryCode: "food_and_groceries", coefficient: "1440", scale: 0, count: 1 },
        { month, currency: "TWD", categoryCode: null, coefficient: "395", scale: 0, count: 1 },
      ],
    },
  },
};

/** Searches list the latte purchase, and every month adds last year's; the summary is the ledger's part only. */
function installReads({ louisa, lastYear, grocery, summary }) {
  window.__recordPages = [];
  window.octopusBeak.spending.loadRecordPage = async (input) => {
    window.__recordPages.push(input);
    const records = !input.query ? [louisa, grocery] : input.month === null ? [louisa, lastYear] : [louisa];
    const found = input.query && input.month === null
      ? { ...summary, count: 2, counted: [{ currency: "TWD", coefficient: "545", scale: 0, count: 2 }], items: { ...summary.items, purchaseCount: 2 } }
      : summary;
    return {
      schemaVersion: 1, knowledgeAt: input.knowledgeAt, month: input.month ?? null, day: input.day ?? null, categoryCodes: null, query: input.query ?? null,
      basis: null, records, nextCursor: null, summary: input.query && !input.cursor ? found : null,
    };
  };
}

async function openPage(t, runtime, { hidden = false } = {}) {
  const page = await runtime.newPage(t, { viewport: { width: 1280, height: 900 } });
  await page.clock.setFixedTime(new Date("2026-10-05T12:00:00+08:00"));
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(spendingDesktopApiInitScript(model) + `;(${installReads.toString()})(${JSON.stringify({ louisa, lastYear, grocery, summary })});`);
  await page.addInitScript((valuesVisible) => {
    localStorage.setItem("octopusbeak-locale", "zh-TW");
    localStorage.setItem("octopusbeak-values-visible", valuesVisible);
  }, hidden ? "0" : "1");
  await page.goto(runtime.url + "#/spending");
  await page.locator("[data-purchase-record]").first().waitFor();
  return { page, errors };
}

const lastRequest = (page) => page.evaluate(() => window.__recordPages.at(-1));
const text = async (locator) => (await locator.textContent() ?? "").replace(/\s+/gu, " ").trim();

test("a record search lists Matched items, sums what it found, and widens to every month", async (t) => {
  const runtime = await acquireBrowserTestRuntime();
  try {
    await t.test("this month, then all months, then cleared", async (t) => {
      const { page, errors } = await openPage(t, runtime);
      const box = page.locator("[data-record-search]");
      assert.equal(await box.getAttribute("placeholder"), "搜尋商家、品項或金額");
      assert.equal(await page.locator("[data-search-scope]").count(), 0, "no scope toggle without words");

      await box.fill("拿鐵");
      await page.locator("[data-search-summary]").waitFor();
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month, day: null, limit: 50, query: "拿鐵" });
      assert.deepEqual(await page.locator("[data-search-scope] button").allTextContents(), ["本月", "所有月份"]);
      assert.equal(await page.locator("[data-search-scope] button[aria-pressed='true']").textContent(), "本月");
      const found = await text(page.locator("[data-search-found]"));
      assert.match(found, /^找到 2 筆消費，計入支出 .*460（含待確認項目）$/u, "the matching manual purchase joins the ledger's one");
      const items = await text(page.locator("[data-search-items]"));
      assert.match(items, /^1 筆含相符品項 · 品項金額 .*275 · 單價 最近 .*65（.*55–.*100）$/u);
      assert.doesNotMatch(items, /數量|折扣/u, "no quantity with a fractional one, no discount note without a left-out discount");
      assert.equal(await page.locator("[data-matched-item]").count(), 3, "three item lines, then the rest counted");
      assert.equal(await page.locator("[data-matched-more]").textContent(), "還有 2 項");
      assert.match(await text(page.locator("[data-matched-item]").first()), /^拿鐵 大杯 · 2 × .*65 · .*130$/u);
      assert.deepEqual(await page.locator("[data-matched-item] mark").first().textContent(), "拿鐵");
      assert.ok(await page.locator(".category-filter").isVisible(), "this month keeps the category chips");
      assert.deepEqual(await page.locator("[data-manual-purchase]").count(), 1, "only the matching manual purchase lists");

      await page.locator("[data-search-all-months]").click();
      await page.waitForFunction(() => window.__recordPages.at(-1)?.month === null);
      await page.locator("[data-purchase-day='2025-12-28']").waitFor();
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month: null, day: null, limit: 50, query: "拿鐵" });
      assert.equal(await page.locator(".category-filter").count(), 0, "every month hides the category chips");
      assert.match(await text(page.locator("#spending-records-title + p")), /^所有月份 · 3 筆/u);
      assert.match(await text(page.locator("[data-purchase-day='2025-12-28'] .purchase-day-heading strong")), /2025/u, "another year's day carries its year");
      assert.doesNotMatch(await text(page.locator("[data-purchase-day='2026-10-03'] .purchase-day-heading strong")), /2026/u);
      assert.match(await text(page.locator("[data-search-found]")), /^找到 3 筆消費/u);

      const requests = await page.evaluate(() => window.__recordPages.length);
      await page.getByRole("button", { name: "上個月" }).click();
      await page.locator("[data-month-panel][data-month='2026-09']").waitFor();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.__recordPages.length), requests, "the month navigator leaves the list alone");
      assert.match(await text(page.locator("#spending-records-title + p")), /^所有月份/u);
      assert.equal(await box.inputValue(), "拿鐵");

      await page.locator("[data-purchase-record]").first().click();
      await page.locator("[data-purchase-modal]").waitFor();
      await page.keyboard.press("Escape");

      await box.fill("");
      await page.waitForFunction(() => !window.__recordPages.at(-1)?.query);
      await page.locator("[data-search-summary]").waitFor({ state: "detached" });
      assert.equal(await page.locator("[data-search-scope]").count(), 0);
      assert.equal((await lastRequest(page)).month === null, false, "clearing the words returns to a month");
      assert.deepEqual(errors, []);
    });

    await t.test("values hidden", async (t) => {
      const { page } = await openPage(t, runtime, { hidden: true });
      await page.locator("[data-record-search]").fill("拿鐵");
      await page.locator("[data-matched-item]").first().waitFor();
      const amounts = await page.evaluate(() => [...document.querySelectorAll("[data-search-summary] .money, [data-matched-item] .money")].map((element) => {
        let blurred = false;
        for (let current = element; current && !blurred; current = current.parentElement) blurred = getComputedStyle(current).filter.includes("blur");
        return { text: element.textContent, sensitive: element.hasAttribute("data-sensitive"), blurred };
      }));
      assert.ok(amounts.length >= 8, "the summary and item lines show amounts");
      assert.deepEqual(amounts.filter((amount) => !amount.sensitive || !amount.blurred), [], "every summary and item amount blurs");
    });
  } finally {
    await runtime.close();
  }
});
