import assert from "node:assert/strict";
import test from "node:test";
import { acquireBrowserTestRuntime } from "./browser-test-runtime.mjs";
import { spendingDesktopApiInitScript } from "./spending-browser-harness.mjs";

const TWD = (value) => ({ currency: "TWD", coefficient: String(value), scale: 0 });
const JPY = (value) => ({ currency: "JPY", coefficient: String(value), scale: 0 });
const month = "2026-10";
const total = { ...TWD(1835), count: 2 };
const day = (value) => ({ value, precision: "date", timeZone: "Asia/Taipei", basis: "purchase-date" });
const item = (itemId, name, quantity, unitPrice, amount) => ({ itemId, name, quantity, unitPrice: TWD(unitPrice), amount: TWD(amount), sourceFacts: {} });
const whole = (value) => ({ coefficient: String(value), scale: 0 });
const price = (name, latest, lowest = latest, highest = latest) => ({ name, latest: TWD(latest), lowest: TWD(lowest), highest: TWD(highest) });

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
const longName = invoiceRecord("inv-4", "2026-08-14", "統一超商", 175, [
  item("i9", "特大杯冰燕麥拿鐵（少冰半糖）加濃縮一份 期間限定焦糖海鹽風味 外帶杯 加購隨行杯套與吸管", whole(1), 95, 95),
  item("i10", "經典拿鐵", whole(1), 80, 80),
]);
const september = invoiceRecord("inv-5", "2026-09-12", "路易莎咖啡", 80, [item("i11", "拿鐵 中杯", whole(1), 80, 80)]);
const tokyoCard = {
  purchaseId: "transaction:t-1", basis: "bank-transaction", amount: JPY(680), occurrence: day("2026-06-20"), description: "BLUE BOTTLE 拿鐵 TOKYO", invoice: null,
  transaction: { transactionId: "t-1", effectiveOn: "2026-06-20", consumeDate: "2026-06-20", postingDate: null, description: "BLUE BOTTLE 拿鐵 TOKYO", amount: JPY(680), stream: "credit-card", effectiveDateBasis: null },
  items: [], possibleDuplicate: false, candidateIds: [], link: null, difference: null, refund: null, category: { mode: "absent" }, itemCategorizations: [], paymentSource: null,
};
const grocery = {
  ...invoiceRecord("inv-3", "2026-10-02", "全聯福利中心", 1440, [item("i8", "鮮奶", whole(2), 720, 1440)]),
  category: { mode: "single", origin: "derived", subject: "items", categoryCode: "food_and_groceries", labels: null, taxonomyId: "t", taxonomyVersion: "v1" },
};
const totals = (...entries) => entries.map(([amount, count]) => ({ ...amount, count }));
const summaries = {
  month: {
    count: 1, counted: totals([TWD(395), 1]), possibleDuplicate: true,
    items: { purchaseCount: 1, amount: TWD(275), quantity: null, unitPrices: [price("拿鐵 大杯", 65), price("拿鐵 中杯", 55), price("冰拿鐵", 60), price("燕麥拿鐵", 100)], excludesSeparateDiscounts: false },
  },
  september: {
    count: 1, counted: totals([TWD(80), 1]), possibleDuplicate: false,
    items: { purchaseCount: 1, amount: TWD(80), quantity: { coefficient: "1", scale: 0 }, unitPrices: [price("拿鐵 中杯", 80)], excludesSeparateDiscounts: false },
  },
  every: {
    count: 4, counted: totals([JPY(680), 1], [TWD(720), 3]), possibleDuplicate: true,
    items: {
      purchaseCount: 3, amount: TWD(600), quantity: null, excludesSeparateDiscounts: false,
      unitPrices: [price("拿鐵 大杯", 65, 65, 150), price("拿鐵 中杯", 55), price("冰拿鐵", 60), price("燕麥拿鐵", 100), price(longName.items[0].name, 95), price("經典拿鐵", 80)],
    },
  },
  none: { count: 0, counted: [], possibleDuplicate: false, items: null },
};
const model = {
  canonical: { availability: "available", knowledgePoint: 7, totalsByCurrency: [], totalStatus: "complete" },
  invoices: [],
  manual: {
    revision: 1,
    purchases: [
      { transactionId: "m1", accountId: "wallet", accountName: "錢包", occurredOn: "2026-10-02", amount: "65", currency: "TWD", personalCategory: "dining", note: "拿鐵 外帶" },
      { transactionId: "m2", accountId: "wallet", accountName: "錢包", occurredOn: "2026-10-04", amount: "30", currency: "TWD", personalCategory: "dining", note: "早餐" },
      { transactionId: "m3", accountId: "wallet", accountName: "錢包", occurredOn: "2025-12-30", amount: "70", currency: "TWD", personalCategory: "dining", note: "拿鐵 冷萃" },
    ],
  },
  purchaseReport: {
    status: "ok", kind: "current", knowledgeAt: 7, financialAt: null, records: [], candidates: [], totalsByCurrency: [total], totalStatus: "complete",
    summary: {
      recordCount: 5, candidateCount: null, pendingCandidateCount: null, candidateState: "unloaded", currencies: ["TWD"], totalsByCurrency: [total],
      monthTotals: [
        { month: "2026-09", recordCount: 1, activeDayCount: 1, pendingCandidateCount: null, totalsByCurrency: [{ ...TWD(80), count: 1 }] },
        { month, recordCount: 4, activeDayCount: 2, pendingCandidateCount: null, totalsByCurrency: [total] },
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

/**
 * 拿鐵 lists the latte purchase in October, September's in September, and four across every month; the summaries are the
 * ledger's part only. 壞 fails while __fail.page is set, 更多 has a next page that fails while __fail.more is set, and 珍奶 finds nothing.
 */
function installReads({ louisa, lastYear, longName, september, tokyoCard, grocery, summaries }) {
  window.__recordPages = [];
  window.__fail = { page: false, more: false };
  window.octopusBeak.spending.loadRecordPage = async (input) => {
    window.__recordPages.push(input);
    const page = (records, summary, nextCursor = null) => ({
      schemaVersion: 1, knowledgeAt: input.knowledgeAt, month: input.month ?? null, day: input.day ?? null, categoryCodes: null, query: input.query ?? null,
      basis: null, records, nextCursor, summary: input.query && !input.cursor ? summary : null,
    });
    if (input.query === "壞" && window.__fail.page) throw new Error("Synthetic read failure");
    if (input.query === "珍奶") return page([], summaries.none);
    if (input.query === "更多") {
      if (input.cursor && window.__fail.more) throw new Error("Synthetic read failure");
      return input.cursor ? page([grocery], summaries.month) : page([louisa], summaries.month, "cursor-1");
    }
    if (input.month === "2026-09") return page([september], summaries.september);
    if (!input.query) return page([louisa, grocery], null);
    return input.month === null ? page([louisa, longName, tokyoCard, lastYear], summaries.every) : page([louisa], summaries.month);
  };
}

async function openPage(t, runtime, { hidden = false, locale = "zh-TW", width = 1280 } = {}) {
  const page = await runtime.newPage(t, { viewport: { width, height: 900 } });
  await page.clock.setFixedTime(new Date("2026-10-05T12:00:00+08:00"));
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(spendingDesktopApiInitScript(model) + `;(${installReads.toString()})(${JSON.stringify({ louisa, lastYear, longName, september, tokyoCard, grocery, summaries })});`);
  await page.addInitScript(([valuesVisible, language]) => {
    localStorage.setItem("octopusbeak-locale", language);
    localStorage.setItem("octopusbeak-values-visible", valuesVisible);
  }, [hidden ? "0" : "1", locale]);
  await page.goto(runtime.url + "#/spending");
  await page.locator("[data-purchase-record]").first().waitFor();
  return { page, errors };
}

const lastRequest = (page) => page.evaluate(() => window.__recordPages.at(-1));
const requestCount = (page) => page.evaluate(() => window.__recordPages.length);
const text = async (locator) => (await locator.textContent() ?? "").replace(/\s+/gu, " ").trim();
const meta = (page) => text(page.locator("#spending-records-title + p"));

async function search(page, words) {
  await page.locator("[data-record-search]").fill(words);
  await page.waitForFunction((query) => window.__recordPages.at(-1)?.query === query, words.trim());
}

/** What a button's aria-labelledby and aria-describedby ids hold, as a screen reader takes them. */
const accessibleParts = (locator) => locator.evaluate((element) => {
  const read = (ids) => (ids ?? "").split(/\s+/u).filter(Boolean).map((id) => document.getElementById(id)?.textContent?.replace(/\s+/gu, " ").trim() ?? `missing ${id}`);
  return { name: read(element.getAttribute("aria-labelledby")).join(" "), description: read(element.getAttribute("aria-describedby")) };
});

test("a record search lists Matched items, sums what it found, and widens to every month", async (t) => {
  const runtime = await acquireBrowserTestRuntime();
  try {
    await t.test("this month, then all months, then cleared", async (t) => {
      const { page, errors } = await openPage(t, runtime);
      const box = page.locator("[data-record-search]");
      assert.equal(await box.getAttribute("placeholder"), "搜尋商家、品項或金額");
      assert.equal(await page.locator("[data-search-scope]").count(), 0, "no scope toggle without words");
      assert.equal(await meta(page), "2026年10月 · 4 筆 · 依購買日期");
      assert.ok(await page.locator(".category-filter .chip-count").count() > 0, "the chips count the month's purchases");
      const announcement = page.locator("[data-search-announcement]");
      assert.equal(await text(announcement), "", "the live region waits, empty, before any search");

      await search(page, "拿鐵");
      await page.locator("[data-search-summary]").waitFor();
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month, day: null, limit: 50, query: "拿鐵" });
      assert.deepEqual(await page.locator("[data-search-scope] button").allTextContents(), ["本月", "所有月份"]);
      assert.equal(await page.locator("[data-search-scope] button[aria-pressed='true']").textContent(), "本月");
      assert.match(await text(page.locator("[data-search-found]")), /^找到 2 筆消費，計入支出 TWD 460（含待確認項目）$/u, "the matching manual purchase joins the ledger's one");
      assert.equal(await meta(page), "2026年10月 · 2 筆 · 依購買日期", "the header counts what the search found, not the month");
      assert.equal(await page.locator(".category-filter .chip-count").count(), 0, "a search hides the chips' month counts");
      assert.ok(await page.locator(".category-filter").isVisible(), "this month keeps the category chips");
      assert.equal(await text(announcement), "找到 2 筆消費");

      assert.equal(await text(page.locator("[data-search-items]")), "1 筆含相符品項 · 品項金額 TWD 275", "line 2 carries no unit price, quantity with a fractional one, or discount note without one");
      assert.deepEqual(await page.locator("[data-search-unit-price]").evaluateAll((rows) => rows.map((row) => row.textContent.replace(/\s+/gu, " ").trim())),
        ["拿鐵 大杯 最近 TWD 65", "拿鐵 中杯 最近 TWD 55", "冰拿鐵 最近 TWD 60"], "three names, each with its own latest price and no range when it held one price");
      assert.equal(await text(page.locator("[data-search-unit-prices-more]")), "還有 1 種品項");
      assert.equal(await text(page.locator("[data-search-unit-prices] .unit-prices-label")), "單價");
      assert.deepEqual(await page.locator("[data-search-found] .num, [data-search-items] .num, [data-search-unit-prices-more] .num").allTextContents(), ["2", "1", "1"], "counts set as figures");

      assert.equal(await page.locator("[data-matched-item]").count(), 3, "three item lines, then the rest counted");
      assert.equal(await text(page.locator("[data-matched-more]")), "還有 2 項");
      assert.equal(await page.locator("[data-matched-more] .num").textContent(), "2");
      const firstLine = page.locator("[data-matched-item]").first();
      assert.equal(await text(firstLine), "拿鐵 大杯 · 2 × TWD 65 · TWD 130");
      assert.equal(await firstLine.locator(".num").textContent(), "2", "the quantity is a figure");
      assert.equal(await text(page.locator("[data-matched-item]").nth(1)), "拿鐵 中杯 · 1 × TWD 55", "one item at its unit price does not repeat the amount");
      assert.deepEqual(await page.locator("[data-matched-item] mark").first().textContent(), "拿鐵");
      assert.deepEqual(await page.locator("[data-manual-purchase]").count(), 1, "only the matching manual purchase lists");

      const row = page.locator("[data-purchase-record]").first();
      assert.equal(await page.getByRole("button", { name: "路易莎咖啡 TWD 395", exact: true }).count(), 1, "a row is named by its merchant and amount");
      assert.deepEqual(await accessibleParts(row), {
        name: "路易莎咖啡 TWD 395",
        description: ["未分類 · 電子發票", "拿鐵 大杯 · 2 × TWD 65 · TWD 130", "拿鐵 中杯 · 1 × TWD 55", "冰拿鐵 · 1 × TWD 60", "還有 2 項"],
      }, "the row describes its category, payment, and each Matched item line");

      await page.locator("[data-search-all-months]").click();
      await page.locator("[data-purchase-day='2025-12-28']").waitFor();
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month: null, day: null, limit: 50, query: "拿鐵" });
      assert.equal(await page.locator(".category-filter").count(), 0, "every month hides the category chips");
      await page.waitForFunction(() => document.querySelector("#spending-records-title + p")?.textContent?.includes("6"));
      assert.equal(await meta(page), "所有月份 · 6 筆 · 依購買日期");
      assert.match(await text(page.locator("[data-purchase-day='2025-12-28'] .purchase-day-heading strong")), /2025/u, "another year's day carries its year");
      assert.doesNotMatch(await text(page.locator("[data-purchase-day='2026-10-03'] .purchase-day-heading strong")), /2026/u);
      assert.equal(await text(page.locator("[data-search-found]")), "找到 6 筆消費，計入支出 TWD 855 / JPY 680（含待確認項目）", "TWD leads the counted totals");
      assert.equal(await text(page.locator("[data-search-unit-price]").first()), "拿鐵 大杯 最近 TWD 65（TWD 65–150）", "a name's range writes the currency once");
      assert.equal(await text(page.locator("[data-search-unit-prices-more]")), "還有 3 種品項");
      assert.equal(await text(page.locator("[data-purchase-day='2025-12-28'] [data-matched-item]")), "拿鐵 大杯 · 1 × TWD 150");
      assert.equal(await text(announcement), "找到 6 筆消費");
      const manualDates = await page.locator("[data-manual-date]").allTextContents();
      assert.equal(manualDates.length, 2);
      assert.match(manualDates[0], /^10月2日\s?週五$/u, "a manual date reads as a day heading does");
      assert.match(manualDates[1], /^2025年12月30日\s?週二$/u, "and carries its year in another year");

      const requests = await requestCount(page);
      await page.getByRole("button", { name: "上個月" }).click();
      await page.locator("[data-month-panel][data-month='2026-09']").waitFor();
      await page.waitForTimeout(400);
      assert.equal(await requestCount(page), requests, "the month navigator leaves an every-month list alone");
      assert.match(await meta(page), /^所有月份/u);
      assert.equal(await box.inputValue(), "拿鐵");

      await page.locator("[data-purchase-record]").first().click();
      await page.locator("[data-purchase-modal]").waitFor();
      await page.keyboard.press("Escape");

      await box.fill("");
      await page.waitForFunction(() => !window.__recordPages.at(-1)?.query);
      await page.locator("[data-search-summary]").waitFor({ state: "detached" });
      assert.equal(await page.locator("[data-search-scope]").count(), 0);
      assert.equal((await lastRequest(page)).month === null, false, "clearing the words returns to a month");
      assert.equal(await text(announcement), "");
      assert.deepEqual(errors, []);
    });

    await t.test("the words carry across a change of month, held-back words included", async (t) => {
      const { page, errors } = await openPage(t, runtime);
      await search(page, "拿鐵");
      await page.locator("[data-search-summary]").waitFor();
      await page.getByRole("button", { name: "上個月" }).click();
      await page.waitForFunction(() => window.__recordPages.at(-1)?.month === "2026-09");
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month: "2026-09", day: null, limit: 50, query: "拿鐵" });
      await page.locator("[data-purchase-day='2026-09-12']").waitFor();
      assert.equal(await page.locator("[data-record-search]").inputValue(), "拿鐵");
      assert.equal(await text(page.locator("[data-search-found]")), "找到 1 筆消費，計入支出 TWD 80");
      assert.equal(await meta(page), "2026年9月 · 1 筆 · 依購買日期");

      const before = await requestCount(page);
      await page.evaluate(() => {
        const field = document.querySelector("[data-record-search]");
        field.value = "中杯";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        [...document.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === "下個月").click();
      });
      await page.waitForFunction(() => window.__recordPages.at(-1)?.month === "2026-10");
      await page.waitForTimeout(400);
      assert.deepEqual((await page.evaluate(() => window.__recordPages)).slice(before).map((request) => [request.month, request.query]), [["2026-10", "中杯"]],
        "words typed just before the change reach the new month in its one read");
      assert.deepEqual(errors, []);
    });

    await t.test("a failed read says so in the card and retries, and never reads as no matches", async (t) => {
      const { page, errors } = await openPage(t, runtime);
      await page.evaluate(() => { window.__fail.page = true; });
      await search(page, "壞");
      const failure = page.locator(".purchase-records-card [data-records-error='page']");
      await failure.waitFor();
      assert.equal(await failure.getAttribute("role"), "alert");
      assert.equal(await text(failure), "無法載入購買明細。 重試");
      assert.equal(await page.getByText("沒有符合篩選的消費。").count(), 0, "a failed read is no empty result");
      assert.equal(await page.getByRole("button", { name: "清除篩選" }).count(), 0);
      assert.equal(await page.locator(".purchase-action-error").count(), 0, "the failure sits in the card, not atop the page");
      assert.equal(await page.getByText("Synthetic read failure").count(), 0, "the raw error stays off the screen");
      assert.equal(await page.locator("[data-purchase-record]").count(), 0, "rows of the earlier view never stand for this search");
      assert.equal(await meta(page), "2026年10月 · 依購買日期", "no count stands in for the search's");

      const failed = await requestCount(page);
      await page.evaluate(() => { window.__fail.page = false; });
      await failure.getByRole("button", { name: "重試" }).click();
      await page.locator("[data-purchase-record]").first().waitFor();
      assert.equal(await page.locator("[data-records-error]").count(), 0);
      assert.equal(await requestCount(page), failed + 1);
      assert.deepEqual(await lastRequest(page), { knowledgeAt: 7, month, day: null, limit: 50, query: "壞" });
      assert.equal(await meta(page), "2026年10月 · 1 筆 · 依購買日期");

      await search(page, "更多");
      const more = page.locator("[data-load-more-records]");
      await more.waitFor();
      await page.evaluate(() => { window.__fail.more = true; });
      await more.click();
      const moreFailure = page.locator(".records-more [data-records-error='more']");
      await moreFailure.waitFor();
      assert.equal(await page.locator("[data-purchase-record]").count(), 1, "the loaded rows stay");
      assert.equal(await page.locator("[data-load-more-records]").count(), 0, "the failure takes the button's place");
      await page.evaluate(() => { window.__fail.more = false; });
      await moreFailure.getByRole("button", { name: "重試" }).click();
      await page.locator("[data-purchase-record][data-purchase-id='invoice:inv-3']").waitFor();
      assert.equal((await lastRequest(page)).cursor, "cursor-1", "the retry reads the page that failed");
      assert.equal(await page.locator("[data-records-error]").count(), 0);

      await search(page, "珍奶");
      await page.locator(".purchase-empty").getByText("沒有符合篩選的消費。").waitFor();
      assert.equal(await text(page.locator("[data-search-announcement]")), "沒有符合篩選的消費。", "a search that finds nothing says so to a screen reader");
      assert.deepEqual(errors, []);
    });

    await t.test("keyboard focus: one ring on the search box, an inset ring on a row", async (t) => {
      const { page } = await openPage(t, runtime);
      await page.locator("[data-record-search]").focus();
      await page.keyboard.type("拿鐵");
      await page.locator("[data-search-summary]").waitFor();
      const field = await page.locator("[data-record-search]").evaluate((input) => ({
        input: getComputedStyle(input).boxShadow,
        label: getComputedStyle(input.closest("label")).boxShadow,
      }));
      assert.equal(field.input, "none", "the input draws no ring of its own");
      assert.notEqual(field.label, "none", "the field draws the one ring");
      for (let step = 0; step < 20; step += 1) {
        if (await page.evaluate(() => document.activeElement?.hasAttribute("data-purchase-record"))) break;
        await page.keyboard.press("Tab");
      }
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow);
      assert.match(ring, /inset/u, "a row's ring sits inside the card that clips it");
    });

    await t.test("English counts agree in number", async (t) => {
      const { page } = await openPage(t, runtime, { locale: "en" });
      assert.match(await text(page.locator("[data-purchase-day='2026-10-03'] .purchase-day-heading > span")), /^1 purchase$/u);
      await search(page, "拿鐵");
      await page.locator("[data-search-summary]").waitFor();
      assert.equal(await text(page.locator("[data-search-found]")), "2 purchases found · TWD 460 counted in spending (Includes pending confirmation)");
      assert.equal(await text(page.locator("[data-search-items]")), "1 purchase with matching items · item amount TWD 275");
      assert.equal(await text(page.locator("[data-search-unit-price]").first()), "拿鐵 大杯 latest TWD 65");
      assert.equal(await text(page.locator("[data-search-unit-prices-more]")), "1 more item");
      assert.equal(await text(page.locator("[data-matched-more]")), "2 more items");
      assert.equal(await text(page.locator("[data-search-announcement]")), "2 purchases found");
      await page.locator("[data-search-all-months]").click();
      await page.locator("[data-purchase-day='2025-12-28']").waitFor();
      assert.match(await text(page.locator("[data-search-found]")), /^6 purchases found · TWD 855 \/ JPY 680 counted in spending/u);
      assert.equal(await text(page.locator("[data-search-unit-price]").first()), "拿鐵 大杯 latest TWD 65 (TWD 65–150)");
      assert.equal(await text(page.locator("[data-search-unit-prices-more]")), "3 more items");
    });

    await t.test("at 700px a long item name gives way and its figures stay whole; manual rows line up with the records", async (t) => {
      const { page } = await openPage(t, runtime, { width: 700 });
      await search(page, "拿鐵");
      await page.locator("[data-search-all-months]").click();
      await page.locator("[data-purchase-day='2026-08-14']").waitFor();
      const line = await page.locator("[data-purchase-day='2026-08-14'] [data-matched-item]").first().evaluate((element) => {
        const name = element.querySelector(".matched-name");
        const figures = element.querySelector(".matched-figures");
        return {
          truncated: name.scrollWidth > name.clientWidth,
          figuresWhole: figures.scrollWidth <= figures.clientWidth + 1,
          figuresInside: figures.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1,
          figures: figures.textContent.replace(/\s+/gu, " ").trim(),
        };
      });
      assert.deepEqual(line, { truncated: true, figuresWhole: true, figuresInside: true, figures: "· 1 × TWD 95" });

      const edges = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        return {
          heading: [box("#manual-spending-title").left, box("#spending-records-title").left],
          text: [box("[data-manual-purchase] .what strong").left, box("[data-purchase-record] .record-texts strong").left],
          amount: [box("[data-manual-purchase] .money").right, box("[data-purchase-record] .record-amount").right],
        };
      });
      for (const [part, [manual, record]] of Object.entries(edges)) assert.ok(Math.abs(manual - record) <= 1, `the manual ${part} lines up with the records': ${manual} vs ${record}`);
    });

    await t.test("values hidden", async (t) => {
      const { page } = await openPage(t, runtime, { hidden: true });
      await search(page, "拿鐵");
      await page.locator("[data-search-all-months]").click();
      await page.locator("[data-purchase-day='2025-12-28']").waitFor();
      await page.locator("[data-search-unit-price] .unit-range").first().waitFor();
      const figures = await page.evaluate(() => [...document.querySelectorAll("[data-search-summary] .money, [data-search-summary] .unit-range, [data-matched-item] .money, [data-manual-spending] .money")].map((element) => {
        let blurred = false;
        for (let current = element; current && !blurred; current = current.parentElement) blurred = getComputedStyle(current).filter.includes("blur");
        return { text: element.textContent, sensitive: element.hasAttribute("data-sensitive"), blurred };
      }));
      assert.ok(figures.length >= 10, "the summary, unit prices, item lines, and manual rows show amounts");
      assert.deepEqual(figures.filter((figure) => !figure.sensitive || !figure.blurred), [], "every amount blurs");
      assert.equal(await page.locator("[data-search-unit-price] .unit-range").first().textContent(), "（TWD 65–150）", "the range's parentheses and dash blur with its figures");
    });
  } finally {
    await runtime.close();
  }
});
