import assert from "node:assert/strict";
import test from "node:test";
import { TRANSACTION_TAXONOMY_PACKAGE_V1 } from "../src/ledger/canonical/transaction-taxonomy.ts";
import { compareProducerManifests, manifestFailureMessage, readProducerManifests } from "./taxonomy-producer-manifests.mjs";

const manifests = readProducerManifests();

test("every published producer version declares exactly the rows its frozen manifest holds", () => {
  const difference = compareProducerManifests(TRANSACTION_TAXONOMY_PACKAGE_V1, manifests);
  assert.deepEqual(difference, { changed: [], added: [] }, manifestFailureMessage(difference));
});

test("editing a published version's row fails and says to add a new version", () => {
  const edited = structuredClone(TRANSACTION_TAXONOMY_PACKAGE_V1);
  const row = edited.producerCompatibility.find((entry) =>
    entry.producerId === "bank/deposit-kind-enrichment" && entry.producerVersion === "v5" && entry.outputCode === "transfer.internal");
  row.evidenceKinds = [...row.evidenceKinds, "synthetic-evidence"];
  const difference = compareProducerManifests(edited, manifests);
  assert.deepEqual(difference.changed, [
    `bank/deposit-kind-enrichment@v5 derived|kind|transfer.internal evidence ${JSON.stringify(row.evidenceKinds.slice(0, -1))} -> ${JSON.stringify(row.evidenceKinds)}`,
  ]);
  assert.match(manifestFailureMessage(difference), /Add a new producer version/u);
});

test("removing a published row or version fails, and a new version or output asks for its manifest", () => {
  const removed = structuredClone(TRANSACTION_TAXONOMY_PACKAGE_V1);
  removed.producerCompatibility = removed.producerCompatibility.filter((entry) =>
    !(entry.producerId === "bank/deposit-kind-enrichment" && entry.producerVersion === "v4" && entry.outputCode === "payment.bill"));
  removed.producerVersions = removed.producerVersions.filter((entry) => entry.producerId !== "kind/category-enrichment");
  removed.producerCompatibility = removed.producerCompatibility.filter((entry) => entry.producerId !== "kind/category-enrichment");
  assert.deepEqual(compareProducerManifests(removed, manifests).changed, [
    "bank/deposit-kind-enrichment@v4 derived|kind|payment.bill was removed",
    "kind/category-enrichment@v1 was removed from the package",
  ]);

  const extended = structuredClone(TRANSACTION_TAXONOMY_PACKAGE_V1);
  extended.producerVersions.push({ producerId: "bank/deposit-kind-enrichment", producerVersion: "v6", confidenceThresholdBasisPoints: 7_500 });
  extended.producerCompatibility.push({
    producerId: "bank/deposit-kind-enrichment", producerVersion: "v5", origin: "derived", field: "kind", outputCode: "tax.withholding", evidenceKinds: ["bank-rule"],
  });
  assert.deepEqual(compareProducerManifests(extended, manifests), {
    changed: [],
    added: ["bank/deposit-kind-enrichment@v5 derived|kind|tax.withholding is a new output", "bank/deposit-kind-enrichment@v6 has no manifest"],
  });
});
