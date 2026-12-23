import assert from "node:assert/strict";
import test from "node:test";
import { buildAutomationPageModel } from "../src/lib/automation/server/page-model.ts";
import { AUTOMATION_CREDENTIAL_GROUPS, AUTOMATION_TASKS } from "../src/lib/automation/server/tasks.ts";
import { acquireBrowserTestRuntime } from "./browser-test-runtime.mjs";
import { spendingDesktopApiInitScript } from "./spending-browser-harness.mjs";
import { createOnboardingState, ONBOARDING_STORAGE_KEY } from "../src/lib/onboarding/state.ts";

const sources = ["fubon", "cathay", "maicoin"];
const tasks = AUTOMATION_TASKS.filter((task) => sources.includes(task.credentialGroupId));
const taskId = (source) => tasks.find((task) => task.credentialGroupId === source).id;
const credentialGroups = AUTOMATION_CREDENTIAL_GROUPS.filter((group) => sources.includes(group.id)).map((group) => ({
  ...group, enabled: true, selectedStatementTypeIds: group.id === "cathay" ? [group.statementTypes[0].id] : [], storedCredentialFileNames: {}, invalidCredentialFileKeys: [],
}));
const automation = buildAutomationPageModel({
  tasks, latestRuns: {}, credentials: Object.fromEntries(tasks.flatMap((task) => task.credentialKeys.map((key) => [key, true]))),
  setupRequiredGroupIds: new Set(["fubon", "maicoin"]),
  active: false, businessDate: "2026-11-20",
});
const cathay = automation.tasks.find((task) => task.credentialGroupId === "cathay");
Object.assign(cathay, {
  status: "failed", latestRunStatus: "failed",
  appWorkflowOutcome: { errorCode: "device-registration-required", summary: null },
});

function installAutomation(model) {
  const api = window.octopusBeak.automation;
  api.loadBlock = async (block) => ({ route: "automation", block, data: { ...model, runtimeRevision: 0, runtimeSessionId: "fixture" } });
  api.deviceRegistrationStatus = async () => ({ registered: false });
  api.saveCredentials = async (updates) => {
    window.submittedDraft = updates.LIBRETTO_CLOUD_FUBON_ACCOUNT;
    return { saved: true };
  };
  window.octopusBeak.fullBrowser.onChanged = (listener) => {
    window.pushFullBrowser = listener;
    return () => {};
  };
  let target = null;
  api.takeNotificationTarget = async () => {
    const next = target;
    target = null;
    return next;
  };
  api.onNotificationTargetRequested = (notify) => {
    window.showSourceSettings = (credentialGroupId) => {
      target = { route: "automation", credentialGroupId };
      notify();
    };
    return () => {};
  };
}

async function openAutomation(t, onboarding = null, groups = credentialGroups, model = automation) {
  const runtime = await acquireBrowserTestRuntime();
  t.after(() => runtime.close());
  const page = await runtime.newPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(spendingDesktopApiInitScript({}) + `;(${installAutomation.toString()})(${JSON.stringify({ automation: model, credentialGroups: groups })})`);
  if (onboarding) {
    await page.addInitScript(([key, state]) => localStorage.setItem(key, JSON.stringify(state)), [ONBOARDING_STORAGE_KEY, onboarding]);
  }
  await page.goto(runtime.url + "#/automation");
  return { page, errors };
}

test("source destinations focus the rendered section and retain staged sign-in details", async (t) => {
  const { page, errors } = await openAutomation(t);
  const focused = (id) => page.waitForFunction((id) => document.activeElement?.id === id, id);
  const configure = (source) => page.locator(`#${taskId(source)}-task-row .task-control`).first().click();
  const close = () => page.locator(".credential-modal .modal-close").click();

  await configure("maicoin");
  await focused("maicoin-credentials-title");
  await close();
  await page.locator(`#${taskId("cathay")}-task-row .device-registration-action`).first().click();
  await focused("cathay-device-title");
  await close();
  await configure("fubon");
  await focused("fubon-statement-selection");
  const field = page.locator("#credential-input-LIBRETTO_CLOUD_FUBON_ACCOUNT");
  await field.click();
  await field.fill("fixture-draft");
  await field.press("Enter");
  await page.evaluate(() => window.showSourceSettings("maicoin"));
  await focused("maicoin-credentials-title");
  await page.locator(".credential-modal button[type=submit]").click();
  await focused("fubon-statement-selection");
  assert.ok(await page.locator("#fubon-statement-error").textContent());
  await page.locator("#fubon-statement-selection input").first().check();
  await page.locator(".credential-modal button[type=submit]").click();
  await page.locator(".credential-modal").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.submittedDraft), "fixture-draft");
  assert.deepEqual(errors, []);
});

test("a notification waits for onboarding to release the source picker", async (t) => {
  const { page, errors } = await openAutomation(t, { ...createOnboardingState(null), storyNodeId: "source-selection" });
  await page.locator(".credential-modal .rail-row").first().waitFor();
  await page.evaluate(() => window.showSourceSettings("maicoin"));
  assert.equal(await page.locator(".credential-modal .credential-body").count(), 0);
  assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).storyNodeId, ONBOARDING_STORAGE_KEY), "source-selection");
  await page.locator(".coach-exit").click();
  await page.waitForFunction(() => document.activeElement?.id === "maicoin-credentials-title");
  assert.deepEqual(errors, []);
});

test("a notification waits for the save reply and page reload before opening the next source", async (t) => {
  const { page, errors } = await openAutomation(t);
  await page.locator(`#${taskId("fubon")}-task-row .task-control`).first().click();
  await page.locator("#fubon-statement-selection input").first().check();
  await page.evaluate(() => {
    const api = window.octopusBeak.automation;
    const loadBlock = api.loadBlock;
    api.saveCredentials = async () => {
      await new Promise((resolve) => { window.finishSave = resolve; });
      const reloaded = new Promise((resolve) => { window.finishReload = resolve; });
      api.loadBlock = async (...args) => {
        window.reloading = true;
        await reloaded;
        return loadBlock(...args);
      };
      return { saved: true };
    };
  });
  await page.locator(".credential-modal button[type=submit]").click();
  await page.waitForFunction(() => typeof window.finishSave === "function");
  await page.evaluate(() => window.showSourceSettings("maicoin"));
  assert.equal(await page.locator("#fubon-credentials-title").count(), 1);
  await page.evaluate(() => window.finishSave());
  await page.waitForFunction(() => window.reloading);
  assert.equal(await page.locator("#fubon-credentials-title").count(), 1);
  await page.evaluate(() => window.finishReload());
  await page.waitForFunction(() => document.activeElement?.id === "maicoin-credentials-title");
  assert.deepEqual(errors, []);
});

test("a source that needs the Full browser asks for it before a sync or a registration, and downloads only when told", async (t) => {
  const { page, errors } = await openAutomation(t);
  const push = (state) => page.evaluate((state) => window.pushFullBrowser(state), state);
  await page.waitForFunction(() => typeof window.pushFullBrowser === "function");
  await page.evaluate(() => {
    window.downloads = 0;
    window.runs = 0;
    window.octopusBeak.fullBrowser.download = async () => { window.downloads += 1; };
    window.octopusBeak.automation.run = async () => { window.runs += 1; return { started: "fixture" }; };
  });
  await push({ status: "missing" });

  await page.locator(`#${taskId("cathay")}-task-row .task-control`).first().click();
  await page.waitForFunction(() => document.activeElement?.id === "full-browser-title");
  const panel = page.locator(".full-browser");
  const register = page.locator(".source-device .source-device-actions button");
  assert.equal(await page.evaluate(() => window.runs), 0, "no sync starts without the browser");
  assert.equal(await page.evaluate(() => window.downloads), 0, "opening the panel downloads nothing");
  assert.equal(await register.isDisabled(), true);
  assert.match(await panel.textContent(), /187 MB.*372 MB/su, "the person reads both sizes first");

  await panel.getByRole("button").click();
  assert.equal(await page.evaluate(() => window.downloads), 1);
  await push({ status: "downloading", received: 93_703_179 });
  assert.equal(await panel.getByRole("progressbar").getAttribute("aria-valuenow"), "50");
  assert.equal(await panel.getByRole("button").isDisabled(), true);
  await push({ status: "failed", code: "download-failed" });
  await panel.locator(".full-browser-error").waitFor();
  await panel.getByRole("button").click();
  assert.equal(await page.evaluate(() => window.downloads), 2, "a failed download can be tried again");

  await push({ status: "ready" });
  await panel.locator(".full-browser-ok").waitFor();
  assert.equal(await register.isDisabled(), false);
  await page.locator(".credential-modal .modal-close").click();
  await page.locator(`#${taskId("cathay")}-task-row .task-control`).first().click();
  await page.waitForFunction(() => window.runs === 1);

  await page.locator(`#${taskId("maicoin")}-task-row .task-control`).first().click();
  await page.waitForFunction(() => document.activeElement?.id === "maicoin-credentials-title");
  await push({ status: "missing" });
  assert.equal(await panel.count(), 0, "other sources never ask for it");
  assert.deepEqual(errors, []);
});

test("a Full browser that did not start can be downloaded again", async (t) => {
  const { page, errors } = await openAutomation(t, null, credentialGroups, {
    ...automation,
    tasks: automation.tasks.map((task) => task.id === cathay.id
      ? { ...task, appWorkflowOutcome: { errorCode: "browser-runtime-config-failed", summary: null } }
      : task),
  });
  const push = (state) => page.evaluate((state) => window.pushFullBrowser(state), state);
  await page.waitForFunction(() => typeof window.pushFullBrowser === "function");
  await page.evaluate(() => {
    window.downloads = 0;
    window.octopusBeak.fullBrowser.download = async () => { window.downloads += 1; };
  });
  await push({ status: "ready" });
  await page.locator(`#${taskId("cathay")}-task-row .workflow-failure-summary button`).click();
  await page.waitForFunction(() => document.activeElement?.id === "full-browser-title");
  const panel = page.locator(".full-browser");
  await panel.locator(".full-browser-error").waitFor();
  assert.equal(await page.evaluate(() => window.downloads), 0, "a browser that did not start once is not replaced by itself");
  await panel.getByRole("button").click();
  assert.equal(await page.evaluate(() => window.downloads), 1);
  await push({ status: "downloading", received: 0 });
  await push({ status: "ready" });
  await panel.locator(".full-browser-ok").waitFor();
  assert.equal(await panel.getByRole("button").count(), 0);
  assert.deepEqual(errors, []);
});

for (const { storyNodeId, phase, startSync } of [
  { storyNodeId: "collection", phase: "setup", startSync: `#${taskId("cathay")}-task-row .task-control` },
  { storyNodeId: "collection-failed", phase: "failed", startSync: ".coach .button.primary" },
]) test(`onboarding's sync at ${storyNodeId} waits for the Full browser and then goes on`, async (t) => {
  const { page, errors } = await openAutomation(t, {
    ...createOnboardingState({ selectedCredentialGroupId: "cathay", sourceConfiguredAt: "2026-11-20T00:00:00.000Z" }),
    storyNodeId, phase,
  }, credentialGroups.filter((group) => group.id === "cathay"));
  await page.waitForFunction(() => typeof window.pushFullBrowser === "function");
  await page.evaluate(() => {
    window.runs = 0;
    window.octopusBeak.automation.run = async () => { window.runs += 1; return { started: "fixture", runId: "run-1" }; };
    window.pushFullBrowser({ status: "missing" });
  });
  const node = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).storyNodeId, ONBOARDING_STORAGE_KEY);
  await page.locator(startSync).first().click();
  await page.waitForFunction(() => document.activeElement?.id === "full-browser-title");
  assert.equal(await page.evaluate(() => window.runs), 0);
  assert.equal(await node(), "credentials");
  await page.locator(".full-browser").getByRole("button").click({ trial: true });

  const save = page.locator(".credential-modal button[type=submit]");
  await save.click();
  await page.waitForFunction(() => document.activeElement?.id === "full-browser-title");
  assert.equal(await page.evaluate(() => window.runs), 0, "saving again without the browser comes back here");

  await page.evaluate(() => window.pushFullBrowser({ status: "ready" }));
  await save.click();
  await page.waitForFunction(() => window.runs === 1);
  assert.deepEqual(errors, []);
});
