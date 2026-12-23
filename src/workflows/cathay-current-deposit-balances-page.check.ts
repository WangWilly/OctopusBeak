import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Browser } from "playwright";
import { launchCheckBrowser } from "../lib/automation/check-browser.fixtures.ts";
import { CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS } from "../ledger/canonical/current-deposit-route-contracts.ts";
import { readCathayCurrentDepositBalanceResponse } from "./cathay-current-deposit-balances.ts";
import { strictSourceText } from "../lib/automation/source-text.ts";
import { sourceReader } from "./provider-response-reader.ts";

const CONTRACTS = {
  domestic: CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS["cathay/domestic-deposit/current-balance-v1"],
  foreign: CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS["cathay/foreign-currency/current-balance-v1"],
};
const CATHAY_HOST = CONTRACTS.domestic.endpointHost;
const OVERVIEW_PAGES = {
  domestic: "/OnlineBanking/AcctInq/B0101_DepInq",
  foreign: "/OnlineBanking/FAcctInq/R0101_FDepInq",
};
const MENU = "<button>臺幣</button><button>臺幣帳戶總覽</button><button>外幣</button><button>外幣帳戶總覽</button>";

const CANCELLED = new Error("synthetic cancellation");

let browser: Browser;
before(async () => {
  browser = await launchCheckBrowser();
});
after(async () => {
  await browser.close();
});

for (const kind of ["domestic", "foreign"] as const) {
  test(`the ${kind} balance is read while something covers the menu of the page sign-in ends on`, async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(2_000);
    const overviewRequests: string[] = [];
    try {
      await page.route(`https://${CATHAY_HOST}/**`, async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === CONTRACTS[kind].endpointPath) {
          overviewRequests.push(route.request().method());
          await route.fulfill({
            contentType: "application/json",
            headers: { date: "Tue, 08 Sep 2026 05:20:10 GMT" },
            body: JSON.stringify({ overview: kind }),
          });
          return;
        }
        await route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: pathname === OVERVIEW_PAGES[kind]
            ? `${MENU}<table><tr><td><button>123456789012</button></td></tr></table>
              <script>fetch(${JSON.stringify(CONTRACTS[kind].endpointPath)}, { method: "POST" })</script>`
            : `${MENU}<div style="position:fixed;inset:0;background:white;z-index:5">活動</div>`,
        });
      });
      await page.goto(`https://${CATHAY_HOST}/OnlineBanking/`);
      const { evidence, uiAccountNumbers } = await readCathayCurrentDepositBalanceResponse(page, kind, {
        reader: sourceReader({ now: () => "2026-09-08T13:20:10.000Z", text: strictSourceText }),
        signal: new AbortController().signal,
      }, { timeoutMs: 5_000 });
      assert.deepEqual(JSON.parse(new TextDecoder().decode(evidence.bytes)), { overview: kind });
      assert.deepEqual(uiAccountNumbers, kind === "domestic" ? ["123456789012"] : undefined);
      assert.deepEqual(overviewRequests, ["POST"]);
    } finally {
      await page.close();
    }
  });
}

test("cancelling the run stops a current balance read waiting a minute for the overview response", async () => {
  const page = await browser.newPage();
  try {
    // The overview opens, but never sends the POST the read waits for.
    await page.route(`https://${CATHAY_HOST}/**`, (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: MENU,
      }));
    await page.goto(`https://${CATHAY_HOST}/OnlineBanking/`);
    const controller = new AbortController();
    setTimeout(() => controller.abort(CANCELLED), 300);
    const started = Date.now();
    await assert.rejects(
      readCathayCurrentDepositBalanceResponse(page, "domestic", {
        reader: sourceReader({ now: () => "2026-09-08T13:20:10.000Z", text: strictSourceText }),
        signal: controller.signal,
      }),
      (error: unknown) => error === CANCELLED,
    );
    assert.ok(Date.now() - started < 2_000);
  } finally {
    await page.close();
  }
});
