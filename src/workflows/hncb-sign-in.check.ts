import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Browser, type Page } from "playwright";
import { launchCheckBrowser } from "../lib/automation/check-browser.fixtures.ts";
import { FailureCodeError } from "../lib/automation/workflow-failures.ts";
import { HNCB_SOURCE } from "../lib/automation/server/sources/hncb.ts";
import { FrameScopeTimeoutError, type FrameScope } from "./frame-scope.ts";
import { dialogListeners, DONE, failure, givesUp, recordedRun, STARTED } from "./sign-in-check-harness.ts";
import { HNCB_SIGN_IN_PLAN } from "./hncb-statements.ts";
import { signIn } from "./sign-in.ts";

const ORIGIN = "https://netbank.hncb.com.tw";

let browser: Browser;
before(async () => {
  browser = await launchCheckBrowser();
});
after(async () => {
  await browser.close();
});

/** The frameset the App hands over. Its menu frame shows 登出 after `menuDelayMs`, or never when it is null. */
async function withHandedOverPage(menuDelayMs: number | null, body: (page: Page) => Promise<void>): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      const html = path === "/top"
        ? `<html><frameset cols="20%,*"><frame name="menu" src="/menu"><frame name="main" src="/main"></frameset></html>`
        : path === "/menu" && menuDelayMs !== null
        ? `<script>setTimeout(() => { document.body.innerHTML = '<a href="/netbank/servlet/Logout">登出</a>'; }, ${menuDelayMs});</script><body></body>`
        : "";
      void route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    });
    await page.goto(`${ORIGIN}/top`);
    await body(page);
  } finally {
    await page.close();
  }
}

const signInHncb = (run: ReturnType<typeof recordedRun>, page: Page) =>
  signIn(run.context, page, HNCB_SOURCE, HNCB_SIGN_IN_PLAN);

for (const [menuDelayMs, settles] of [[0, "at once"], [4_000, "late"]] as const) {
  test(`HNCB collects on the session the App handed over when its menu shows ${settles}`, () =>
    withHandedOverPage(menuDelayMs, async (page) => {
      const run = recordedRun(page, givesUp);
      const { assertSession } = await signInHncb(run, page);
      assert.deepEqual(run.codes, [STARTED, DONE]);
      assert.equal(dialogListeners(page), 0);
      assert.ok(assertSession);
      await assertSession();
      await page.frame({ name: "menu" })!.evaluate(() => document.body.replaceChildren());
      const lost = await failure(assertSession());
      assert.ok(lost instanceof FailureCodeError);
      assert.equal(lost.errorCode, "authentication-failed");
    }));
}

test("HNCB blames the wait, not the sign-in details the bank has accepted, when the handed-over page never shows as signed in", async () => {
  const scope = { scopeWith: async () => { throw new FrameScopeTimeoutError("no logout link"); } } as unknown as FrameScope;
  const error = await failure(HNCB_SIGN_IN_PLAN.own(scope));
  assert.ok(error instanceof FailureCodeError);
  assert.equal(error.errorCode, "authentication-timeout");
});

test("cancelling HNCB while it waits for the handed-over page ends the sign-in at once", () =>
  withHandedOverPage(null, async (page) => {
    const run = recordedRun(page, givesUp);
    const pending = signInHncb(run, page);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const reason = new Error("cancelled by the person");
    const cancelledAt = Date.now();
    run.controller.abort(reason);
    const error = await failure(pending);
    assert.equal(error, reason);
    assert.ok(Date.now() - cancelledAt < 1_000, "the sign-in ended within a second of cancellation");
    assert.deepEqual(run.codes, [STARTED]);
    assert.equal(run.classify(error), "cancelled");
    assert.equal(dialogListeners(page), 0);
  }));
