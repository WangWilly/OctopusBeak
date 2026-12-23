import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { errors, type Browser, type Page } from "playwright";
import { launchCheckBrowser } from "../lib/automation/check-browser.fixtures.ts";
import { CaptchaProviderRejectedError } from "../lib/automation/captcha-rejection.ts";
import { FailureCodeError } from "../lib/automation/workflow-failures.ts";
import {
  ASSISTED,
  dialogListeners,
  DONE,
  delay,
  FAILED,
  failure,
  INTERRUPTED,
  recordedRun,
  REJECTION,
  REQUESTED,
  STARTED,
  TAKEN,
  typesAnswer,
  type Assist,
} from "./sign-in-check-harness.ts";
import { SignInError, type FormPlan } from "./sign-in.ts";
import { CATHAY_BANK_ENTRY_URL } from "./cathay-login.ts";
import { cathaySignInPlan, signInCathayForApp } from "./cathay-statements.ts";

const HOME_URL = "https://www.cathaybk.com.tw/OnlineBanking/Home";
const CREDENTIALS = { cathay_user_id: "synthetic-user", cathay_account: "synthetic-account", cathay_password: "synthetic-password" };
const noStage: Assist = async () => assert.fail("no Verification stage is expected");
const CAPTCHA_ANSWER = "13579";
const solve = typesAnswer("#ImageCheckCode", CAPTCHA_ANSWER);
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

const READY = "advanced authentication-login-form-ready";
const ANNOUNCEMENTS = "advanced authentication-login-announcements-dismissed";
const ID = "advanced authentication-login-id-entered";
const ACCOUNT = "advanced authentication-login-account-entered";
const PASSWORD = "advanced authentication-login-password-entered";
const SUBMITTING = "advanced authentication-login-submit-started";
const SUBMITTED = "advanced authentication-login-submitted";
const FILLED = [ANNOUNCEMENTS, ID, ACCOUNT, PASSWORD];
const SUBMIT = [REQUESTED, ASSISTED, SUBMITTING, SUBMITTED];

let browser: Browser;
before(async () => {
  browser = await launchCheckBrowser();
});
after(async () => {
  await browser.close();
});

type Fixture = Readonly<{
  duplicate?: "once" | "every-fill";
  trustPrompt?: boolean;
  startAt?: string;
  captcha?: "off";
  /** The password reminder stays visible after 「暫不變更」 instead of navigating away. */
  reminderStuck?: boolean;
}>;

/**
 * Cathay's entry and signed-in pages at their real URLs. The login button
 * checks the CAPTCHA in the page first, as the live form does: a missing or
 * wrong answer clears every field, shows a message and submits nothing. A
 * right one runs `script`: `home()` opens the signed-in page, `otp()` shows
 * the one-time-code wall, `blocked()` opens the 403 page the bank's firewall
 * answers a sign-in with, and `reminder()` opens the page that suggests
 * changing an old password. With `captcha: "off"` the form has no CAPTCHA. A `duplicate` session opens the 貼心提醒 modal after the
 * password is typed; its 登出 closes it and clears the form. Counts live in
 * sessionStorage so they survive the navigation to the signed-in page.
 */
async function withCathay(
  script: string,
  body: (page: Page, served: { entries: number }) => Promise<void>,
  fixture: Fixture = {},
): Promise<void> {
  const page = await browser.newPage();
  const served = { entries: 0 };
  const count = `const count = (key) => sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));`;
  try {
    await page.route("https://www.cathaybk.com.tw/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/MyBank/") {
        served.entries += 1;
        void route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<input id="CustID"><input id="UserIdKeyin"><input id="PasswordKeyin" type="password">
            ${fixture.captcha === "off" ? "" : `<div class="control-group">
              <input id="ImageCheckCode" maxlength="5">
              <img id="ChkCodeImg" src="${PIXEL}" width="80" height="32" alt="Dynamic Image">
              <p class="error-msg" style="display:none"></p>
            </div>`}
            <button class="js-login" type="button" onclick="go()">登入</button>
            <div class="modal" id="duplicate" style="display:none;position:fixed;inset:0;background:white">
              <h4>貼心提醒</h4>
              <p>可能已在其他瀏覽器或裝置上重複登入，抑或前次未正常登出。</p>
              <button type="button" onclick="logOut()">登出</button>
            </div>
            <section hidden id="otp"><button id="js-otp-send" type="button">發送簡訊驗證碼</button></section>
            <script>
              ${count}
              let prompted = 0;
              document.getElementById("PasswordKeyin").addEventListener("input", () => {
                if (${JSON.stringify(fixture.duplicate ?? null)} === null) return;
                if (${JSON.stringify(fixture.duplicate)} === "once" && prompted > 0) return;
                prompted += 1;
                setTimeout(() => {
                  const modal = document.getElementById("duplicate");
                  modal.style.display = "block";
                  modal.classList.add("show");
                }, 30);
              });
              function logOut() {
                count("logouts");
                const modal = document.getElementById("duplicate");
                modal.style.display = "none";
                modal.classList.remove("show");
                document.querySelectorAll("input").forEach((input) => { input.value = ""; });
              }
              function home() { location.href = "/OnlineBanking/Home"; }
              function blocked() { location.href = "/MyBank/Quicklinks/Home/NormalSignin"; }
              function reminder() { location.href = "/fixture/password-reminder"; }
              function otp() { document.getElementById("otp").hidden = false; }
              function refuse(message) {
                count("refusals");
                document.querySelectorAll("input").forEach((input) => { input.value = ""; });
                const error = document.querySelector(".error-msg");
                error.textContent = message;
                error.style.display = "block";
              }
              function go() {
                const answer = document.getElementById("ImageCheckCode")?.value;
                if (answer === "") return refuse("請輸入圖形驗證碼");
                if (answer !== undefined && answer !== ${JSON.stringify(CAPTCHA_ANSWER)}) return refuse("圖形驗證碼輸入錯誤");
                count("logins");
                const filled = ["CustID", "UserIdKeyin", "PasswordKeyin"].every((id) => document.getElementById(id).value !== "");
                sessionStorage.setItem("filledAtSubmit", String(filled));
                ${script}
              }
            </script>`,
        });
      } else if (pathname === "/MyBank/Quicklinks/Home/NormalSignin") {
        void route.fulfill({
          status: 403,
          contentType: "text/html; charset=utf-8",
          body: "<title>存取已被封鎖 | Access Blocked - 國泰世華銀行</title><h1>存取已被封鎖<br>Access Blocked</h1>",
        });
      } else if (pathname === "/fixture/password-reminder") {
        void route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<p>距離登出尚餘 600 秒</p><h2>溫馨提醒</h2>
            <p>您的網銀密碼已超過半年未更新。為提升您的帳戶安全，建議變更密碼。</p>
            <a onclick="count('passwordChanges')">立即變更</a>
            <a onclick="${fixture.reminderStuck ? `count('reminderSkips')` : `count('reminderSkips'); location.href = '/OnlineBanking/Home'`}">暫不變更</a>
            <script>${count}</script>`,
        });
      } else if (pathname === "/OnlineBanking/Home") {
        void route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<a href="#">登出</a>
            ${fixture.trustPrompt ? `<div role="dialog" id="trust">
              <p>信任這台裝置？</p>
              <button type="button" onclick="skip()">暫時不用</button>
              <button type="button">加入信任裝置</button>
            </div>` : ""}
            <script>
              ${count}
              function skip() { count("trustSkips"); document.getElementById("trust").remove(); }
            </script>`,
        });
      } else {
        void route.fulfill({ status: 404, body: "" });
      }
    });
    await page.goto(fixture.startAt ?? CATHAY_BANK_ENTRY_URL, { waitUntil: "domcontentloaded" });
    served.entries = 0;
    await body(page, served);
  } finally {
    await page.close();
  }
}

const stored = (page: Page, key: string) => page.evaluate((name) => sessionStorage.getItem(name), key);
/** A short deadline, so a sign-in the page refused fails the check in seconds instead of two minutes. */
const planFor = (run: ReturnType<typeof recordedRun>): FormPlan => ({ ...cathaySignInPlan(CREDENTIALS, run.context.event), timeoutMs: 8_000 });
const signInCathay = (run: ReturnType<typeof recordedRun>, page: Page, plan = planFor(run)) =>
  signInCathayForApp(run.context, page, plan);

test("Cathay signs in through the step, reports each form step, and declares no session probe", () =>
  withCathay("home()", async (page, served) => {
    const run = recordedRun(page, solve);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, DONE]);
    assert.equal(page.url(), HOME_URL);
    assert.equal(await stored(page, "logins"), "1");
    assert.equal(await stored(page, "filledAtSubmit"), "true");
    assert.equal(served.entries, 1);
  }));

test("an existing Cathay session skips the form", () =>
  withCathay("", async (page, served) => {
    const run = recordedRun(page, noStage);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, DONE]);
    assert.equal(served.entries, 0);
  }, { startAt: HOME_URL }));

test("an unknown Cathay dialog is accepted while signing in and for the rest of the page's life", () =>
  withCathay(`if (confirm("系統公告")) home()`, async (page) => {
    const run = recordedRun(page, solve);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, DONE]);
    assert.equal(page.url(), HOME_URL);
    assert.equal(dialogListeners(page), 1);
    assert.equal(await page.evaluate(() => confirm("later")), true);
  }));

test("Cathay logs the duplicate session out once before submitting and fills the form again in place", () =>
  withCathay("home()", async (page, served) => {
    const run = recordedRun(page, solve);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, TAKEN, ...FILLED, ...SUBMIT, DONE]);
    assert.equal(await stored(page, "logouts"), "1");
    assert.equal(await stored(page, "logins"), "1");
    assert.equal(await stored(page, "filledAtSubmit"), "true");
    assert.equal(served.entries, 1, "the refill does not reload the entry page");
  }, { duplicate: "once" }));

test("a duplicate-session modal that returns after the refill ends the sign-in as an interruption", () =>
  withCathay("home()", async (page) => {
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page));
    assert.ok(error instanceof SignInError);
    assert.equal(error.reason, "takeover-repeated");
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, TAKEN, ...FILLED, INTERRUPTED]);
    assert.equal(run.classify(error), "authentication-dialog-interrupted");
    assert.equal(await stored(page, "logouts"), "1");
    assert.equal(await stored(page, "logins"), null);
  }, { duplicate: "every-fill" }));

test("Cathay's one-time-code wall ends the sign-in as device-registration-required", () =>
  withCathay("otp()", async (page) => {
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page));
    assert.ok(error instanceof FailureCodeError);
    assert.equal(error.errorCode, "device-registration-required");
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, "advanced device-registration-required", FAILED]);
    assert.equal(run.classify(error), "device-registration-required");
  }));

test("Cathay skips the trust-device prompt on the signed-in page", () =>
  withCathay("home()", async (page) => {
    const run = recordedRun(page, solve);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, DONE]);
    assert.equal(await stored(page, "trustSkips"), "1");
    assert.equal(await page.getByText("信任這台裝置？").count(), 0);
  }, { trustPrompt: true }));

test("a Cathay entry page that never loads is a sign-in timeout, not a failed verification", () =>
  withCathay("", async (page) => {
    await page.route(CATHAY_BANK_ENTRY_URL, () => undefined);
    page.setDefaultNavigationTimeout(300);
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page));
    assert.ok(error instanceof errors.TimeoutError);
    assert.deepEqual(run.codes, [STARTED, FAILED]);
    assert.equal(run.classify(error), "authentication-timeout");
  }));

test("a CAPTCHA answer Cathay refuses is a provider rejection and submits no sign-in", () =>
  withCathay("home()", async (page) => {
    const run = recordedRun(page, typesAnswer("#ImageCheckCode", "00000"));
    const error = await failure(signInCathay(run, page));
    assert.ok(error instanceof CaptchaProviderRejectedError);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, REJECTION]);
    assert.equal(run.classify(error), "captcha-provider-rejected");
    assert.equal(await stored(page, "refusals"), "1");
    assert.equal(await stored(page, "logins"), null);
  }));

test("Cathay's reminder of an old password is skipped once and never opens the password change", () =>
  withCathay("reminder()", async (page) => {
    const run = recordedRun(page, solve);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, DONE]);
    assert.equal(page.url(), HOME_URL);
    assert.equal(await stored(page, "reminderSkips"), "1");
    assert.equal(await stored(page, "passwordChanges"), null);
  }));

test("a password reminder that never closes ends the sign-in as verification, not a timeout", () =>
  withCathay("reminder()", async (page) => {
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page));
    assert.ok(error instanceof FailureCodeError);
    assert.equal(error.errorCode, "verification-failed");
    assert.equal(run.classify(error), "verification-failed");
    assert.equal(await stored(page, "reminderSkips"), "1");
  }, { reminderStuck: true }));

test("a sign-in Cathay's firewall blocks ends at once as source-access-challenged", () =>
  withCathay("blocked()", async (page) => {
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page));
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, FAILED]);
    assert.equal(run.classify(error), "source-access-challenged");
  }));

test("Cathay submits a form that has no CAPTCHA without asking for one", () =>
  withCathay("home()", async (page) => {
    const run = recordedRun(page, noStage);
    await signInCathay(run, page);
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, SUBMITTING, SUBMITTED, DONE]);
    assert.equal(await stored(page, "filledAtSubmit"), "true");
  }, { captcha: "off" }));

test("a Cathay sign-in that never settles after submit fails verification", () =>
  withCathay("", async (page) => {
    const run = recordedRun(page, solve);
    const error = await failure(signInCathay(run, page, { ...planFor(run), timeoutMs: 1_000 }));
    assert.ok(error instanceof FailureCodeError);
    assert.equal(error.errorCode, "verification-failed");
    assert.deepEqual(run.codes, [STARTED, READY, ...FILLED, ...SUBMIT, FAILED, "advanced authentication-sign-in-unconfirmed"]);
    assert.equal(run.classify(error), "verification-failed");
  }));

test("cancelling Cathay's sign-in while the form opens or while it settles rejects with the run's reason", async () => {
  for (const at of ["fill", "poll"] as const) {
    await withCathay("", async (page) => {
      if (at === "fill") await page.route(CATHAY_BANK_ENTRY_URL, (route) => void route.fulfill({ contentType: "text/html", body: "<p>載入中</p>" }));
      const run = recordedRun(page, solve);
      const reason = new Error(`cancelled during ${at}`);
      const running = failure(signInCathay(run, page));
      if (at === "fill") await delay(500);
      else while (!run.codes.includes(SUBMITTED)) await delay(50);
      run.controller.abort(reason);
      assert.equal(await running, reason, at);
      const before = [...run.codes];
      await delay(1_500);
      assert.deepEqual(run.codes, before, `${at}: nothing after abort`);
      assert.deepEqual(run.codes, at === "fill" ? [STARTED] : [STARTED, READY, ...FILLED, ...SUBMIT], at);
      assert.equal(dialogListeners(page), 0, at);
    });
  }
});
