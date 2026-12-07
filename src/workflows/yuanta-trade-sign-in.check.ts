import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Browser, type Page } from "playwright";
import { launchCheckBrowser } from "../lib/automation/check-browser.fixtures.ts";
import { ExternalPrerequisiteUnavailableError } from "../lib/automation/external-prerequisite.ts";
import { YUANTA_TRADE_SOURCE } from "../lib/automation/server/sources/yuanta-trade.ts";
import { ProviderProtocolOutdatedError } from "../lib/automation/source-access.ts";
import { delay, dialogListeners, DONE, FAILED, failure, givesUp, recordedRun, STARTED } from "./sign-in-check-harness.ts";
import { signIn, type ShellPlan } from "./sign-in.ts";
import { YUANTA_TRADE_LOGIN_URL, yuantaTradeSignInPlan } from "./yuanta-trade-statements.ts";

const REPORT_URL = "https://global.yuanta.com.tw/NexusWebTrade/AssetReport/Stock";
const CREDENTIALS = {
  yuanta_trade_user_id: "synthetic-user",
  yuanta_trade_password: "synthetic-password",
  yuanta_trade_ca_path: "/synthetic/certificate.pfx",
  yuanta_trade_ca_password: "synthetic-certificate-password",
};

let browser: Browser;
before(async () => {
  browser = await launchCheckBrowser();
});
after(async () => {
  await browser.close();
});

const js = JSON.stringify;

const SERVISIGN_BUNDLE = `<script src="/NexusWebTrade/bundles/serviSign?v=check"></script>`;
/** A script the server sends 1.5 s late, so the page's DOM stops at it until then. */
const SLOW_SCRIPT = `<script src="/NexusWebTrade/scripts/slow.js"></script>`;

const goTo = (url: string, afterMs = 0) => `setTimeout(function () { location.href = ${js(url)}; }, ${afterMs});`;

/**
 * Yuanta's certificate modal. `showCertificateForm()` opens it; 確定 closes it
 * and runs `submitted` only with the run's certificate path and password.
 */
const certificateForm = (submitted: string) => `
  <div id="NoticeForIMacSelectCert" style="display: none">
    <input type="text" id="jpki_PfxFile" /><button type="button" id="btnPfxFile">瀏覽</button>
    <input type="password" id="jpki_PfxFilePwd" />
    <button type="button" id="btnGo" onclick="submitCertificate()">確定</button>
  </div>
  <script>
    function showCertificateForm() { NoticeForIMacSelectCert.style.display = "block"; }
    function submitCertificate() {
      NoticeForIMacSelectCert.style.display = "none";
      if (jpki_PfxFile.value === ${js(CREDENTIALS.yuanta_trade_ca_path)}
        && jpki_PfxFilePwd.value === ${js(CREDENTIALS.yuanta_trade_ca_password)}) { ${submitted} }
    }
  </script>`;

/**
 * Yuanta Securities at its real URLs: the OTP login page (ID and password
 * fields and a 登入 button that runs `script`, with the missing-ServiSign
 * notice when asked, and the ServiSign bundle and `loginExtras` markup when
 * given), the given `pages` by path, and the asset report page, which shows
 * the logout button of a signed-in session or, when asked, only the
 * disclaimer the sign-in must accept first. `signedIn()` navigates to the
 * report page.
 */
async function withYuanta(
  script: string,
  body: (page: Page) => Promise<void>,
  options: Readonly<{
    startAt?: string;
    servisignMissing?: boolean;
    disclaimerOnly?: boolean;
    servisignBundle?: string;
    loginExtras?: string;
    pages?: Readonly<Record<string, string>>;
  }> = {},
): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.route("https://global.yuanta.com.tw/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/NexusWebTrade/bundles/serviSign") {
        void route.fulfill({ contentType: "text/javascript", body: options.servisignBundle ?? "" });
        return;
      }
      if (pathname === "/NexusWebTrade/scripts/slow.js") {
        setTimeout(() => void route.fulfill({ contentType: "text/javascript", body: "" }).catch(() => undefined), 1_500);
        return;
      }
      const html = pathname === "/NexusWebTrade/Login/OTPLogin"
        ? `<input id="loginid" /><input id="loginPWD" type="password" />
          <button id="loginBtn" type="button" onclick="go()">登入</button>
          ${options.servisignMissing ? "<p>系統找不到安控元件</p>" : ""}
          ${options.servisignBundle === undefined ? "" : SERVISIGN_BUNDLE}
          ${options.loginExtras ?? ""}
          <script>
            function signedIn() { location.href = ${js(REPORT_URL)}; }
            function go() { ${script} }
          </script>`
        : options.pages?.[pathname] ?? (options.disclaimerOnly
          ? `<input id="checkDisclaimer" type="checkbox" /><button id="btnConfirm" type="button">確認</button>`
          : `<button id="btnLogout" type="button">登出</button>`);
      void route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    });
    await page.goto(options.startAt ?? YUANTA_TRADE_LOGIN_URL, { waitUntil: "domcontentloaded" });
    await body(page);
  } finally {
    await page.close();
  }
}

const plan = (run: ReturnType<typeof recordedRun>) => yuantaTradeSignInPlan(CREDENTIALS, run.context);
const accepted = (page: Page) => page.evaluate(() => confirm("still signed in?"));

/** The plan with `own` wrapped, so a check can see when Yuanta Trade's own sign-in settled. */
function observed(plan: ShellPlan): Readonly<{ plan: ShellPlan; settled: () => boolean }> {
  let settled = false;
  return {
    plan: { ...plan, own: (scope) => plan.own(scope).finally(() => { settled = true; }) },
    settled: () => settled,
  };
}

async function until(condition: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() >= deadline) assert.fail("the condition did not hold in time");
    await delay(50);
  }
}

test("an existing Yuanta Trade session skips the sign-in and keeps accepting dialogs for the page's life", () =>
  withYuanta("", async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: true });
    assert.deepEqual(run.codes, [STARTED, DONE]);
    assert.equal(dialogListeners(page), 1);
    assert.equal(await accepted(page), true);
  }, { startAt: REPORT_URL }));

test("Yuanta Trade signs in through the step, accepting the bank's dialogs during and after sign-in", () =>
  withYuanta(`if (confirm("提醒")) signedIn()`, async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: false });
    assert.deepEqual(run.codes, [STARTED, DONE]);
    assert.equal(page.url(), REPORT_URL);
    assert.equal(dialogListeners(page), 1);
    assert.equal(await accepted(page), true);
  }));

test("a missing ServiSign component fails Yuanta Trade's sign-in inside the step's bracket", () =>
  withYuanta("signedIn()", async (page) => {
    const run = recordedRun(page, givesUp);
    const error = await failure(signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run)));
    assert.ok(error instanceof ExternalPrerequisiteUnavailableError, String(error));
    assert.equal(error.prerequisiteId, "yuanta-servisign");
    assert.deepEqual(run.codes, [STARTED, "failed servisign-unavailable", FAILED]);
    assert.equal(run.classify(error), "external-prerequisite-unavailable");
    assert.equal(dialogListeners(page), 0);
  }, { servisignMissing: true }));

/** Yuanta's certificate lookup hands back the error it caught, as its macOS adapter does when a CAPI function is missing. */
const CRASHING_CERTIFICATE_LOOKUP = `function lookUpCertificates(callback) {
  setTimeout(function () { callback(new TypeError("capiobj.FSXCAPIGetCertsEx is not a function")); }, 0);
}`;

test("Yuanta Trade's own certificate check crashing before it posts the login fails the sign-in as an outdated provider protocol", () =>
  withYuanta(`lookUpCertificates(function (certs) { certs.filter(Boolean); signedIn(); })`, async (page) => {
    const run = recordedRun(page, givesUp);
    const started = Date.now();
    const error = await failure(signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run)));
    assert.ok(Date.now() - started < 10_000, "fails well before the 60 s wait for the certificate form");
    assert.ok(error instanceof ProviderProtocolOutdatedError, String(error));
    assert.deepEqual(run.codes, [STARTED, FAILED]);
    assert.equal(run.classify(error), "provider-protocol-outdated");
    assert.equal(dialogListeners(page), 0);
  }, { servisignBundle: CRASHING_CERTIFICATE_LOOKUP }));

test("an uncaught login-page error outside ServiSign leaves Yuanta Trade waiting for its sign-in", () =>
  withYuanta(`setTimeout(function () { throw new Error("analytics beacon failed"); }, 0); setTimeout(signedIn, 3_000);`, async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: false });
    assert.deepEqual(run.codes, [STARTED, DONE]);
  }, { servisignBundle: "" }));

const CHECK_CERT_PATH = "/NexusWebTrade/RA/CheckCert";
const CHECK_CERT_URL = `https://global.yuanta.com.tw${CHECK_CERT_PATH}`;
const PERSONAL_MESSAGE_PATH = "/NexusWebTrade/RA/PersonalMessage";

test("Yuanta Trade fills the certificate form before the login posts and again on RA/CheckCert", () =>
  withYuanta("showCertificateForm()", async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: false });
    assert.deepEqual(run.codes, [STARTED, DONE]);
    assert.equal(page.url(), REPORT_URL);
  }, {
    loginExtras: certificateForm(goTo(CHECK_CERT_URL)),
    pages: { [CHECK_CERT_PATH]: `${certificateForm(goTo(REPORT_URL))}<script>setTimeout(showCertificateForm, 1_000);</script>` },
  }));

test("a ServiSign error on RA/CheckCert leaves Yuanta Trade filling its certificate form", () =>
  withYuanta(`location.href = ${js(CHECK_CERT_URL)}`, async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: false });
    assert.deepEqual(run.codes, [STARTED, DONE]);
  }, {
    servisignBundle: CRASHING_CERTIFICATE_LOOKUP,
    pages: {
      [CHECK_CERT_PATH]: `${SERVISIGN_BUNDLE}${certificateForm(goTo(REPORT_URL))}<script>
        lookUpCertificates(function (certs) { certs.filter(Boolean); });
        setTimeout(showCertificateForm, 1_000);
      </script>`,
    },
  }));

test("Yuanta Trade's certificate check crashing on 確定 fails the sign-in as an outdated provider protocol", () =>
  withYuanta("showCertificateForm()", async (page) => {
    const run = recordedRun(page, givesUp);
    const started = Date.now();
    const error = await failure(signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run)));
    assert.ok(Date.now() - started < 10_000, "fails well before the 60 s wait after the certificate form");
    assert.ok(error instanceof ProviderProtocolOutdatedError, String(error));
    assert.deepEqual(run.codes, [STARTED, FAILED]);
    assert.equal(run.classify(error), "provider-protocol-outdated");
  }, {
    servisignBundle: `function parseCertificate() { throw new TypeError("capiobj.CryptParsePKCS12 is not a function"); }`,
    loginExtras: certificateForm(`parseCertificate(); ${goTo(REPORT_URL)}`),
  }));

test("Yuanta Trade waits for the page after RA/CheckCert to load before it looks for that page's prompts", () =>
  withYuanta("showCertificateForm()", async (page) => {
    const run = recordedRun(page, givesUp);
    const signedIn = await signIn(run.context, page, YUANTA_TRADE_SOURCE, plan(run));
    assert.deepEqual(signedIn, { usedExistingSession: false });
    assert.deepEqual(run.codes, [STARTED, DONE]);
    assert.equal(page.url(), REPORT_URL);
  }, {
    loginExtras: certificateForm(goTo(CHECK_CERT_URL)),
    pages: {
      // RA/CheckCert signs and posts after its form, so it leaves after the settle that follows 確定.
      [CHECK_CERT_PATH]: `${certificateForm(goTo(`https://global.yuanta.com.tw${PERSONAL_MESSAGE_PATH}`, 2_000))}
        <script>setTimeout(showCertificateForm, 300);</script>`,
      [PERSONAL_MESSAGE_PATH]: `<head>${SLOW_SCRIPT}</head>
        <button class="close" type="button" onclick='location.href = ${js(REPORT_URL)}'>×</button>`,
    },
  }));

test("cancelling Yuanta Trade while it waits for the signed-in page ends its own waits with the run's reason", () =>
  withYuanta("signedIn()", async (page) => {
    const run = recordedRun(page, givesUp);
    const own = observed(plan(run));
    const reason = new Error("cancelled while waiting for the logout button");
    const running = failure(signIn(run.context, page, YUANTA_TRADE_SOURCE, own.plan));
    await until(() => page.url() === REPORT_URL && page.locator("#checkDisclaimer").isChecked().catch(() => false));
    // The disclaimer click settles for 750 ms before the logout wait begins.
    await delay(1_000);
    assert.equal(own.settled(), false);
    run.controller.abort(reason);
    assert.equal(await running, reason);
    await until(own.settled, 2_000);
    assert.deepEqual(run.codes, [STARTED]);
    assert.equal(dialogListeners(page), 0);
  }, { disclaimerOnly: true }));
