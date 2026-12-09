import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One frozen manifest per published producer version: its confidence
 * threshold and every compatibility row it declares. A store keeps the rows a
 * version had when the store was installed, and `taxonomy_producer_compatibility`
 * takes only inserts, so a published row never changes (ADR 0174). A row with
 * a new output may be appended, because a taxonomy seed step can insert it.
 */
export const PRODUCER_MANIFEST_DIRECTORY = fileURLToPath(new URL("./taxonomy-producer-manifests/", import.meta.url));

export const WRITE_MANIFEST_COMMAND = "node --experimental-strip-types scripts/write-taxonomy-producer-manifest.mjs";

const fileName = (producerId, producerVersion) => `${producerId.replaceAll("/", "--")}@${producerVersion}.json`;

const rowKey = (row) => [row.origin, row.field, row.outputCode ?? ""].join("|");

export function producerManifest(taxonomyPackage, producer) {
  const rows = taxonomyPackage.producerCompatibility
    .filter((row) => row.producerId === producer.producerId && row.producerVersion === producer.producerVersion)
    .map((row) => ({ origin: row.origin, field: row.field, outputCode: row.outputCode, evidenceKinds: [...row.evidenceKinds] }))
    .sort((left, right) => rowKey(left).localeCompare(rowKey(right)));
  return {
    producerId: producer.producerId,
    producerVersion: producer.producerVersion,
    confidenceThresholdBasisPoints: producer.confidenceThresholdBasisPoints,
    compatibility: rows,
  };
}

export function readProducerManifests(directory = PRODUCER_MANIFEST_DIRECTORY) {
  if (!existsSync(directory)) return new Map();
  return new Map(readdirSync(directory).filter((name) => name.endsWith(".json")).map((name) => {
    const manifest = JSON.parse(readFileSync(join(directory, name), "utf8"));
    return [`${manifest.producerId}@${manifest.producerVersion}`, { name, manifest }];
  }));
}

export const manifestFileName = (manifest) => fileName(manifest.producerId, manifest.producerVersion);

/**
 * How the package's producer versions differ from their frozen manifests.
 * `changed` lists published rows edited or removed, which only a new producer
 * version may do; `added` lists new outputs and versions to record.
 */
export function compareProducerManifests(taxonomyPackage, manifests) {
  const changed = [];
  const added = [];
  const versions = new Set();
  for (const producer of taxonomyPackage.producerVersions) {
    const key = `${producer.producerId}@${producer.producerVersion}`;
    versions.add(key);
    const current = producerManifest(taxonomyPackage, producer);
    const frozen = manifests.get(key)?.manifest;
    if (!frozen) {
      added.push(`${key} has no manifest`);
      continue;
    }
    if (frozen.confidenceThresholdBasisPoints !== current.confidenceThresholdBasisPoints)
      changed.push(`${key} confidence threshold ${frozen.confidenceThresholdBasisPoints} -> ${current.confidenceThresholdBasisPoints}`);
    const now = new Map(current.compatibility.map((row) => [rowKey(row), row]));
    for (const row of frozen.compatibility) {
      const next = now.get(rowKey(row));
      if (!next) changed.push(`${key} ${rowKey(row)} was removed`);
      else if (JSON.stringify(next.evidenceKinds) !== JSON.stringify(row.evidenceKinds))
        changed.push(`${key} ${rowKey(row)} evidence ${JSON.stringify(row.evidenceKinds)} -> ${JSON.stringify(next.evidenceKinds)}`);
    }
    const frozenKeys = new Set(frozen.compatibility.map(rowKey));
    for (const row of current.compatibility)
      if (!frozenKeys.has(rowKey(row))) added.push(`${key} ${rowKey(row)} is a new output`);
  }
  for (const key of manifests.keys())
    if (!versions.has(key)) changed.push(`${key} was removed from the package`);
  return { changed, added };
}

export function manifestFailureMessage({ changed, added }) {
  return [
    ...(changed.length === 0 ? [] : [
      "A published producer version's compatibility rows never change: a store installed earlier keeps them, and the table takes only inserts.",
      "Add a new producer version that declares the rows instead, with a taxonomy seed step that hands its routes over (ADR 0174).",
      ...changed.map((line) => `  changed: ${line}`),
    ]),
    ...(added.length === 0 ? [] : [
      `Record new producer versions and new outputs with \`${WRITE_MANIFEST_COMMAND}\`, and give a new output a taxonomy seed step.`,
      ...added.map((line) => `  added: ${line}`),
    ]),
  ].join("\n");
}
