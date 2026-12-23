import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BrowserContext, Page } from "playwright";
import { cathaySignInPlan, signInCathayForApp } from "../../../workflows/cathay-statements.ts";
import { recordedRun } from "../../../workflows/sign-in-check-harness.ts";
import { launchCheckPersistentContext } from "../check-browser.fixtures.ts";
import { FailureCodeError } from "../workflow-failures.ts";
import { withAppWorkflowHostPage } from "./app-browser-host.ts";
import {
  createCathayRegistrationService,
  createCathaySecretStore,
} from "./cathay-registration-service.ts";
import { writeAutomationCredentialsFile, createAutomationCredentialStore } from "./config-files.ts";
import { createSourceDeviceLock, type SourceDeviceLock } from "./source-device-lock.ts";
import { pngDataUrl, scriptedSolver } from "./verification-page-check-support.ts";
import type { VerificationSolver } from "./verification-solver.ts";

const USER_ID = ["A", "1", "23456789"].join("");
const SIGN_IN = { cathay_user_id: USER_ID, cathay_account: "synthetic-code", cathay_password: "synthetic-password" };
const CODE = "246810";
const CAPTCHA_ANSWER = "13579";
const TASK_ID = "cathay-all-statements";

const codec = {
  encrypt: (text: string) => Buffer.from(text, "utf8").toString("base64"),
  decrypt: (payload: string) => Buffer.from(payload, "base64").toString("utf8"),
};

type FixtureOptions = Readonly<{
  view?: "sms" | "email-behind-toggle";
  codeOutcome?: "expired";
  captcha?: boolean;
  passwordReminder?: boolean;
}>;

type FixtureLog = {
  entries: number;
  logins: number;
  trustedLogins: number;
  sends: string[];
  sendListeners: Array<() => void>;
  submits: string[];
  trusted: number;
};

/**
 * The page fires its send request from the click handler without the
 * registration awaiting it, so the code step can begin before the fixture
 * records the send.
 */
async function sendsRecorded(log: FixtureLog, count: number): Promise<readonly string[]> {
  const deadline = AbortSignal.timeout(10_000);
  while (log.sends.length < count) {
    await new Promise<void>((resolve, reject) => {
      log.sendListeners.push(resolve);
      deadline.addEventListener("abort", () => reject(new Error(`Cathay fixture recorded ${log.sends.length} of ${count} sends`)), { once: true });
    });
  }
  return log.sends;
}

let fixtureRuns = 0;

function loginPage({ view = "sms", captcha = false, passwordReminder = false }: FixtureOptions) {
  return `<!doctype html><meta charset="utf-8"><title>Synthetic Cathay</title>
<input id="CustID"><input id="UserIdKeyin"><input id="PasswordKeyin" type="password">
${captcha ? `<input id="ImageCheckCode" maxlength="5"><img id="ChkCodeImg" src="${pngDataUrl(70, 22)}" width="80" height="32"><p id="captcha-error" hidden></p>` : ""}
<button class="js-login" type="button">登入</button>
<section id="otp" hidden>
  <a href="#" id="email-link">Email驗證</a>
  <div class="js-otp-view" id="sms-view" ${view === "sms" ? "" : "hidden"}>
    <button id="js-otp-send" type="button">發送簡訊驗證碼</button>
    <input id="sms-code" type="text" inputmode="numeric" maxlength="6">
  </div>
  <div id="email-view" hidden>
    <button id="js-otp-email-send" type="button">發送 Email 驗證碼</button>
    <input id="OtpMailPassword" type="text">
  </div>
  <button id="btnConfirm" type="button">確定</button>
  <p id="otp-message"></p>
</section>
<div id="trust" role="dialog" hidden>
  <p>信任這台裝置？</p>
  <button id="trust-no" type="button" aria-label="暫時不用">暫時不用</button>
  <button id="trust-yes" type="button" aria-label="加入信任裝置">加入信任裝置</button>
</div>
<script>
const $ = (id) => document.getElementById(id);
const post = (path) => fetch(path, { method: "POST", credentials: "include" }).then((response) => response.json());
const home = () => { location.href = "${passwordReminder ? "/fixture/password-reminder" : "/OnlineBanking/Home"}"; };
let channel = null;
document.querySelector(".js-login").onclick = async () => {
  if ($("ImageCheckCode") && $("ImageCheckCode").value !== ${JSON.stringify(CAPTCHA_ANSWER)}) {
    document.querySelectorAll("input").forEach((input) => { input.value = ""; });
    $("captcha-error").textContent = "圖形驗證碼輸入錯誤";
    $("captcha-error").hidden = false;
    return;
  }
  const { trusted } = await post("/fixture/login");
  if (trusted) home(); else $("otp").hidden = false;
};
$("email-link").onclick = (event) => { event.preventDefault(); $("sms-view").hidden = true; $("email-view").hidden = false; };
$("js-otp-send").onclick = async () => { channel = "sms"; await post("/fixture/send?channel=sms"); };
$("js-otp-email-send").onclick = async () => { channel = "email"; await post("/fixture/send?channel=email"); };
$("btnConfirm").onclick = async () => {
  const code = (channel === "email" ? $("OtpMailPassword") : $("sms-code")).value;
  const { outcome } = await post("/fixture/verify?code=" + encodeURIComponent(code));
  if (outcome === "accepted") { $("otp").hidden = true; $("trust").hidden = false; }
  else $("otp-message").textContent = outcome === "expired" ? "驗證碼已逾時，請重新取得" : "驗證碼錯誤，請重新輸入";
};
$("trust-yes").onclick = async () => {
  await post("/fixture/trust");
  home();
};
$("trust-no").onclick = home;
</script>`;
}

async function installCathayFixture(context: BrowserContext, options: FixtureOptions, log: FixtureLog) {
  await context.route("https://www.cathaybk.com.tw/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const trusted = /(?:^|;\s*)CUB\.eBank\.DeviceId=/u.test((await request.allHeaders()).cookie ?? "");
    switch (url.pathname) {
      case "/MyBank/":
        log.entries += 1;
        return await route.fulfill({ contentType: "text/html; charset=utf-8", body: loginPage(options) });
      case "/fixture/login":
        log.logins += 1;
        if (trusted) log.trustedLogins += 1;
        return await route.fulfill({ json: { trusted } });
      case "/fixture/send":
        log.sends.push(url.searchParams.get("channel") ?? "");
        for (const listener of log.sendListeners.splice(0)) listener();
        return await route.fulfill({ json: {} });
      case "/fixture/verify": {
        const code = url.searchParams.get("code") ?? "";
        log.submits.push(code);
        const outcome = options.codeOutcome ?? (code === CODE ? "accepted" : "rejected");
        return await route.fulfill({ json: { outcome } });
      }
      case "/fixture/trust":
        log.trusted += 1;
        return await route.fulfill({
          json: {},
          headers: {
            "set-cookie": "CUB.eBank.DeviceId=synthetic-device; Domain=.cathaybk.com.tw; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax",
          },
        });
      case "/fixture/password-reminder":
        return await route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<!doctype html><meta charset="utf-8"><p>您的網銀密碼已超過半年未更新。為提升您的帳戶安全，建議變更密碼。</p>
<a>立即變更</a><a onclick="location.href = '/OnlineBanking/Home'">暫不變更</a>`,
        });
      case "/OnlineBanking/Home":
        return await route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><meta charset="utf-8"><a href="#">登出</a>' });
      default:
        return await route.fulfill({ status: 404, body: "" });
    }
  });
}

async function withFixture(
  options: FixtureOptions,
  body: (context: Readonly<{
    service: ReturnType<typeof createCathayRegistrationService>;
    log: FixtureLog;
    lock: SourceDeviceLock;
    credentialsText: () => Promise<string>;
    cookieJarText: () => Promise<string>;
    openRunPage<T>(run: (page: Page) => Promise<T>): Promise<T>;
  }>) => Promise<void>,
  serviceOptions: Readonly<{ codeTimeoutMs?: number; signInDetails?: boolean; solver?: VerificationSolver }> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "cathay-registration-"));
  const credentialsPath = join(root, "credentials.json");
  writeAutomationCredentialsFile(
    credentialsPath,
    serviceOptions.signInDetails === false
      ? {}
      : Object.fromEntries(Object.entries(SIGN_IN).map(([key, value]) => [`LIBRETTO_CLOUD_${key.toUpperCase()}`, value])),
    codec,
  );
  const log: FixtureLog = { entries: 0, logins: 0, trustedLogins: 0, sends: [], sendListeners: [], submits: [], trusted: 0 };
  const lock = createSourceDeviceLock();
  const openPage = async <T>(signal: AbortSignal, run: (page: Page) => Promise<T>) => {
    const launched: BrowserContext[] = [];
    try {
      return await withAppWorkflowHostPage({
        taskId: TASK_ID,
        taskRunId: `fixture-run-${fixtureRuns += 1}`,
        signal,
        userDataDirectory: root,
        credentialCodec: codec,
        browserProfile: "cathay-login",
        findFullBrowser: () => "not launched: checks run the headless shell",
        launchPersistentContext: async (userDataDirectory, launchOptions) => {
          const context = await launchCheckPersistentContext(userDataDirectory, launchOptions);
          launched.push(context);
          return context;
        },
      }, async ({ page }) => {
        await installCathayFixture(page.context(), options, log);
        return await run(page);
      });
    } finally {
      // The browser port swallows close errors, so close again to report an unrouted request.
      for (const context of launched) await context.close();
    }
  };
  const service = createCathayRegistrationService({
    store: createCathaySecretStore(createAutomationCredentialStore(credentialsPath, codec)),
    withCathayTaskPage: openPage,
    deviceLock: lock,
    ...(serviceOptions.codeTimeoutMs === undefined ? {} : { codeTimeoutMs: serviceOptions.codeTimeoutMs }),
    solver: serviceOptions.solver ?? scriptedSolver(() => assert.fail("this form asks for no CAPTCHA")),
  });
  try {
    await body({
      service,
      log,
      lock,
      credentialsText: async () => codec.decrypt(JSON.parse(await readFile(credentialsPath, "utf8")).data),
      cookieJarText: async () => {
        const path = join(root, "data", "automation", "browser-state", TASK_ID, "authentication", "cookies.safeStorage.json");
        return codec.decrypt(JSON.parse(await readFile(path, "utf8")).data);
      },
      openRunPage: (run) => openPage(new AbortController().signal, run),
    });
  } finally {
    // A failed assertion must not leave a registration holding its page into the next check.
    await service.cancelActive();
    await rm(root, { recursive: true, force: true });
  }
}

async function signInAsRun(page: Page, events: string[]) {
  const run = recordedRun(page, async () => assert.fail("Cathay has no Verification stage"));
  try {
    await signInCathayForApp(run.context, page, cathaySignInPlan(SIGN_IN, run.context.event));
  } finally {
    events.push(...run.codes);
  }
}

test("registering sends one code, adds the trusted device, and a later run signs in without a code", async () => {
  await withFixture({}, async ({ service, log, lock, credentialsText, cookieJarText, openRunPage }) => {
    assert.deepEqual(service.status(), { registered: false });
    const sms = await service.start();
    assert.equal(sms.status, "code-required");
    assert.equal(sms.status === "code-required" && sms.channel, "sms");
    assert.deepEqual(await sendsRecorded(log, 1), ["sms"]);
    assert.equal(lock.holder(), "registration", "no sync may start while the person reads the code");
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";

    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "registered", channels: ["sms"] });
    assert.deepEqual(log.submits, [CODE]);
    assert.equal(log.trusted, 1);
    assert.deepEqual(service.status(), { registered: true });
    assert.equal(lock.holder(), null);
    assert.equal((await credentialsText()).includes(CODE), false, "no one-time code is written");
    assert.match(await cookieJarText(), /CUB\.eBank\.DeviceId/u, "the trusted-device cookie is saved with the task's browser state");

    const events: string[] = [];
    await openRunPage((page) => signInAsRun(page, events));
    assert.equal(log.trustedLogins, 1, "the run presented the restored device cookie");
    assert.deepEqual(log.sends, ["sms"], "the run never asked Cathay for a code");
    assert.equal(events.includes("advanced device-registration-required"), false);
    assert.equal(events.at(-1), "completed authentication-completed");
  });
});

test("a run that meets Cathay's OTP stops asking for device registration and sends nothing", async () => {
  await withFixture({}, async ({ log, openRunPage }) => {
    const events: string[] = [];
    await assert.rejects(
      openRunPage((page) => signInAsRun(page, events)),
      (error: unknown) =>
        error instanceof FailureCodeError && error.errorCode === "device-registration-required",
    );
    assert.deepEqual(log.sends, []);
    assert.deepEqual(log.submits, []);
    assert.deepEqual(events.slice(-2), ["advanced device-registration-required", "failed authentication-failed"]);
  });
});

test("registration answers Cathay's CAPTCHA, and reads a new one after a refused or an unsure answer", async () => {
  const solver = scriptedSolver((_input, call) => [
    { answer: "00000", confidence: 1 },
    { answer: CAPTCHA_ANSWER, confidence: 0 },
    { answer: CAPTCHA_ANSWER, confidence: 1 },
  ][call - 1] ?? assert.fail("the third answer signs in"));
  await withFixture({ captcha: true }, async ({ service, log }) => {
    const sms = await service.start();
    assert.equal(sms.status, "code-required");
    assert.equal(log.entries, 3, "each attempt loads the form again");
    assert.equal(log.logins, 1, "only the accepted answer signs in");
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "registered", channels: ["sms"] });
  }, { solver });
});

test("registration stops after three refused CAPTCHA answers without signing in", async () => {
  const solver = scriptedSolver(() => ({ answer: "00000", confidence: 1 }));
  await withFixture({ captcha: true }, async ({ service, log, lock }) => {
    assert.deepEqual(await service.start(), { status: "failed", reason: "unavailable" });
    assert.equal(solver.inputs.length, 3);
    assert.equal(log.logins, 0);
    assert.equal(lock.holder(), null);
  }, { solver });
});

test("registration gets past Cathay's reminder of an old password on a device it already trusts", async () => {
  await withFixture({ passwordReminder: true }, async ({ service, log }) => {
    const sms = await service.start();
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "registered", channels: ["sms"] });
    assert.deepEqual(await service.start(), { status: "registered", channels: [] });
    assert.equal(log.trustedLogins, 1);
    assert.deepEqual(log.sends, ["sms"], "a trusted device asks for no second code");
  });
});

test("registration switches to the Email code when Cathay keeps its sender behind the Email link", async () => {
  await withFixture({ view: "email-behind-toggle" }, async ({ service, log }) => {
    const email = await service.start();
    assert.equal(email.status === "code-required" && email.channel, "email");
    const registrationId = email.status === "code-required" ? email.registrationId : "";
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "registered", channels: ["email"] });
    assert.deepEqual(await sendsRecorded(log, 1), ["email"]);
  });
});

test("a rejected or expired code ends the registration without trusting or recording the device", async () => {
  for (const [options, reason] of [[{}, "code-rejected"], [{ codeOutcome: "expired" }, "code-expired"]] as const) {
    await withFixture(options, async ({ service, log, lock, credentialsText }) => {
      const sms = await service.start();
      const registrationId = sms.status === "code-required" ? sms.registrationId : "";
      assert.deepEqual(await service.submitCode(registrationId, "135791"), { status: "failed", reason });
      assert.deepEqual(await sendsRecorded(log, 1), ["sms"], "a failed code is never followed by another send");
      assert.equal(log.trusted, 0);
      assert.deepEqual(service.status(), { registered: false });
      assert.equal(lock.holder(), null);
      assert.equal((await credentialsText()).includes("CATHAY_TRUSTED_DEVICE_USER_ID"), false);
    });
  }
});

test("a registration ends when the code wait expires or the person cancels, and releases the device", async () => {
  await withFixture({}, async ({ service, lock }) => {
    const sms = await service.start();
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "failed", reason: "expired" });
    assert.equal(lock.holder(), null);
  }, { codeTimeoutMs: 20 });

  await withFixture({}, async ({ service, log, lock }) => {
    const sms = await service.start();
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";
    service.cancel(registrationId);
    assert.equal(lock.holder(), null, "a cancelled registration releases the device");
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "failed", reason: "cancelled" });
    assert.deepEqual(log.submits, []);
  });

  await withFixture({}, async ({ service, log, lock, credentialsText }) => {
    const sms = await service.start();
    const registrationId = sms.status === "code-required" ? sms.registrationId : "";
    await service.cancelActive();
    assert.equal(lock.holder(), null, "cancelling every registration releases the device");
    assert.deepEqual(await service.submitCode(registrationId, CODE), { status: "failed", reason: "cancelled" });
    assert.deepEqual(log.submits, []);
    assert.equal((await credentialsText()).includes("CATHAY_TRUSTED_DEVICE_USER_ID"), false);
  });
});

test("registration is refused while a Cathay sync runs and needs saved sign-in details", async () => {
  await withFixture({}, async ({ service, log, lock }) => {
    lock.claim("sync");
    assert.deepEqual(await service.start(), { status: "failed", reason: "sync-running" });
    assert.equal(log.logins, 0, "a refused registration never signs in");
    lock.release("sync");
  });
  await withFixture({}, async ({ service, log }) => {
    assert.deepEqual(await service.start(), { status: "failed", reason: "sign-in-details-missing" });
    assert.equal(log.logins, 0);
  }, { signInDetails: false });
});
