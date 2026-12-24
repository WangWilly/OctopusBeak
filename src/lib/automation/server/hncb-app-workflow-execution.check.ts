import assert from "node:assert/strict";
import test from "node:test";
import { appWorkflowRegistration } from "./app-workflow-registry.ts";
import { runConfiguration } from "./config-files.ts";
import { inputForCheck } from "./task-run-check-support.ts";
import { taskById } from "./tasks.ts";

const LOGIN_URL = "https://netbank.hncb.com.tw/netbank/servlet/TrxDispatcher?trx=com.lb.wibc.trx.Login&state=prompt&Recognition=private";
const credentialKey = (suffix: string) => ["LIBRETTO", "CLOUD", "HNCB", suffix].join("_");
const syntheticDetails = () => ({
  [credentialKey("USER_ID")]: "synthetic-user-id",
  [credentialKey("ACCOUNT")]: "synthetic-account",
  [credentialKey("PASSWORD")]: "synthetic-password",
});

test("HNCB statements resolve to the App-owned typed workflow", () => {
  const task = taskById("hncb-statements");
  assert.ok(task);
  assert.equal(task.workflowId, "hncb-statements");
  assert.equal(Object.hasOwn(task, "script"), false);
  assert.equal(Object.hasOwn(task, "command"), false);

  const definition = appWorkflowRegistration(task.workflowId)?.definition;
  assert.equal(definition?.id, "hncb-statements");
  assert.equal(definition?.requiresFinancialCommit, true);
  assert.deepEqual(inputForCheck(task.workflowId, syntheticDetails()), {
    statementTypes: ["deposit"],
    attachedPreviewProducts: [],
  }, "the collecting worker never receives the sign-in details");
});

test("the App signs in to HNCB with the details its run launched with", () => {
  const registration = appWorkflowRegistration("hncb-statements");
  assert.ok(registration?.appSignInFromConfiguration);
  const signInWith = (details: Record<string, string>) =>
    registration.appSignInFromConfiguration!(runConfiguration({}, details, registration.credentialKeys));
  const request = signInWith({ ...syntheticDetails(), [credentialKey("ACCOUNT")]: " synthetic-account " });
  assert.equal(request.url, LOGIN_URL);
  assert.deepEqual(request.fields, [
    { selector: "#USERIDTEXT", value: "synthetic-user-id" },
    { selector: "#NICKNAME", value: "synthetic-account" },
    { selector: "#password", value: "synthetic-password" },
  ]);
  assert.throws(
    () => signInWith({ ...syntheticDetails(), [credentialKey("PASSWORD")]: "" }),
    /HNCB sign-in detail is missing: Online banking password/u,
  );
});
