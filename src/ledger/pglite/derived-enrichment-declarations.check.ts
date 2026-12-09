import assert from "node:assert/strict";
import { test } from "node:test";
import { TRANSACTION_TAXONOMY_PACKAGE_V1 } from "../canonical/transaction-taxonomy.ts";
import { derivedEnrichmentEmissions, undeclaredEmissions } from "./derived-enrichment-emissions-fixture.ts";

const emissions = derivedEnrichmentEmissions();

test("the audit reaches every evidence kind the derived producers write", () => {
  assert.deepEqual(new Set(emissions.map((emission) => emission.evidenceKind)), new Set([
    "bank-rule", "investment-relation", "loan-relation", "credit-card-statement-relation",
    "preview-credit-card-statement-relation", "own-account-number", "own-account-number-counterpart",
    "direction", "investment-event", "loan-event", "kind",
  ]));
  const cathay = emissions.filter((emission) => emission.producerId === "cathay/domestic-deposit/automatic-enrichment");
  assert.ok(cathay.some((emission) => emission.outputCode === "payment.credit_card" && emission.evidenceKind === "credit-card-statement-relation"));
  assert.ok(!cathay.some((emission) => emission.evidenceKind === "own-account-number"), "no Cathay note names an account");
});

test("every output and evidence pair a derived producer can write is declared by the version it writes under", () => {
  assert.deepEqual(undeclaredEmissions(emissions, TRANSACTION_TAXONOMY_PACKAGE_V1.producerCompatibility), []);
});

test("the audit names an evidence kind its producer version leaves out", () => {
  const without = TRANSACTION_TAXONOMY_PACKAGE_V1.producerCompatibility.map((declared) =>
    declared.field === "kind" && declared.outputCode === "transfer.internal"
      ? { ...declared, evidenceKinds: declared.evidenceKinds.filter((kind) => kind !== "own-account-number-counterpart") }
      : declared);
  const missing = undeclaredEmissions(emissions, without);
  assert.ok(missing.some((line) => line.startsWith("bank/deposit-kind-enrichment@") && line.endsWith("transfer.internal on own-account-number-counterpart")));
  assert.ok(missing.some((line) => line.startsWith("cathay/domestic-deposit/automatic-enrichment@") && line.endsWith("transfer.internal on own-account-number-counterpart")));
});
