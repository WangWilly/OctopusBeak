import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TRANSACTION_TAXONOMY_PACKAGE_V1 } from "../src/ledger/canonical/transaction-taxonomy.ts";
import {
  compareProducerManifests,
  manifestFailureMessage,
  manifestFileName,
  PRODUCER_MANIFEST_DIRECTORY,
  producerManifest,
  readProducerManifests,
} from "./taxonomy-producer-manifests.mjs";

// Writes a manifest for each new producer version and appends new outputs to a
// published one. It refuses to change or remove a published row.
const manifests = readProducerManifests();
const difference = compareProducerManifests(TRANSACTION_TAXONOMY_PACKAGE_V1, manifests);
if (difference.changed.length > 0) {
  console.error(manifestFailureMessage({ changed: difference.changed, added: [] }));
  process.exit(1);
}
mkdirSync(PRODUCER_MANIFEST_DIRECTORY, { recursive: true });
for (const producer of TRANSACTION_TAXONOMY_PACKAGE_V1.producerVersions) {
  const manifest = producerManifest(TRANSACTION_TAXONOMY_PACKAGE_V1, producer);
  const before = manifests.get(`${producer.producerId}@${producer.producerVersion}`)?.manifest;
  if (before && JSON.stringify(before) === JSON.stringify(manifest)) continue;
  writeFileSync(join(PRODUCER_MANIFEST_DIRECTORY, manifestFileName(manifest)), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${before ? "appended to" : "wrote"} ${manifestFileName(manifest)}`);
}
