import { CATHAY_KIND_ENRICHMENT_ROUTE_ID } from "../canonical/transaction-taxonomy.ts";
import type { PGliteStore } from "./transaction.ts";

export const BANK = "bank/deposit-kind-enrichment";
export const CATHAY = "cathay/domestic-deposit/automatic-enrichment";
export const CATHAY_V1_KIND_ROUTE = "cathay/domestic-deposit/automatic-enrichment/v1/kind";

/**
 * Rewrites a store to what the code before issue #601 left: Kinds written by
 * bank v4 and Cathay v1 on open routes, no bank v5 or Cathay v2 rows, and v4's
 * and v1's match-evidence rows as a baseline installed before ADR 0171 holds them.
 */
export async function rewindToPreviousProducerVersions(store: PGliteStore): Promise<void> {
  const tables = [
    "enrichment_runs", "enrichment_run_outputs", "enrichment_taxonomy_assertion_values", "current_transaction_enrichment",
    "automatic_enrichment_authority_routes", "taxonomy_producer_compatibility", "enrichment_producer_versions",
  ];
  for (const table of tables) await store.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  await store.exec(`
    UPDATE enrichment_runs SET producer_version = 'v4' WHERE producer_id = '${BANK}' AND producer_version = 'v5';
    UPDATE enrichment_runs SET producer_version = 'v1' WHERE producer_id = '${CATHAY}' AND producer_version = 'v2';
    UPDATE enrichment_run_outputs SET route_id = replace(route_id, '/kind-enrichment/v5/kind', '/kind-enrichment/v4/kind') WHERE route_id LIKE '%/kind-enrichment/v5/kind';
    UPDATE enrichment_run_outputs SET route_id = '${CATHAY_V1_KIND_ROUTE}' WHERE route_id = '${CATHAY_KIND_ENRICHMENT_ROUTE_ID}';
    UPDATE enrichment_taxonomy_assertion_values SET route_id = replace(route_id, '/kind-enrichment/v5/kind', '/kind-enrichment/v4/kind') WHERE route_id LIKE '%/kind-enrichment/v5/kind';
    UPDATE enrichment_taxonomy_assertion_values SET route_id = '${CATHAY_V1_KIND_ROUTE}' WHERE route_id = '${CATHAY_KIND_ENRICHMENT_ROUTE_ID}';
    UPDATE current_transaction_enrichment SET route_id = replace(route_id, '/kind-enrichment/v5/kind', '/kind-enrichment/v4/kind'), producer_version = 'v4' WHERE route_id LIKE '%/kind-enrichment/v5/kind';
    UPDATE current_transaction_enrichment SET route_id = '${CATHAY_V1_KIND_ROUTE}', producer_version = 'v1' WHERE route_id = '${CATHAY_KIND_ENRICHMENT_ROUTE_ID}';
    DELETE FROM automatic_enrichment_authority_routes
     WHERE (producer_id = '${BANK}' AND producer_version = 'v5') OR (producer_id = '${CATHAY}' AND producer_version = 'v2');
    UPDATE automatic_enrichment_authority_routes SET valid_to_commit_sequence = NULL
     WHERE field_name = 'kind' AND ((producer_id = '${BANK}' AND producer_version = 'v4') OR (producer_id = '${CATHAY}' AND producer_version = 'v1'));
    DELETE FROM taxonomy_producer_compatibility
     WHERE (producer_id = '${BANK}' AND producer_version = 'v5') OR (producer_id = '${CATHAY}' AND producer_version = 'v2')
        OR (field_name = 'kind' AND origin = 'derived' AND output_code IN ('transfer.internal', 'payment.credit_card')
            AND ((producer_id = '${BANK}' AND producer_version = 'v4') OR (producer_id = '${CATHAY}' AND producer_version = 'v1')));
    INSERT INTO taxonomy_producer_compatibility(taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json) VALUES
      ('transaction-taxonomy', 'v1', '${BANK}', 'v4', 'derived', 'kind', 'transfer.internal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', '${BANK}', 'v4', 'derived', 'kind', 'payment.credit_card', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', '${CATHAY}', 'v1', 'derived', 'kind', 'transfer.internal', '["description","merchant","mcc","combined","bank-rule"]'),
      ('transaction-taxonomy', 'v1', '${CATHAY}', 'v1', 'derived', 'kind', 'payment.credit_card', '["description","merchant","mcc","combined","bank-rule"]');
    DELETE FROM enrichment_producer_versions
     WHERE (producer_id = '${BANK}' AND producer_version = 'v5') OR (producer_id = '${CATHAY}' AND producer_version = 'v2');`);
  for (const table of tables) await store.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  await store.query(
    "DELETE FROM pglite_operational_migrations WHERE migration_key = ANY($1::text[])",
    [["taxonomy-match-evidence-producer-versions-v1", "kind-rederivation-match-evidence-producer-versions-v1"]],
  );
}

export async function storeDeclarations(store: PGliteStore) {
  const rows = await store.query<{ producer_id: string; producer_version: string; origin: "source" | "derived"; field_name: "kind" | "category"; output_code: string | null; evidence_kinds_json: string }>(
    "SELECT producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json FROM taxonomy_producer_compatibility");
  return rows.rows.map((row) => ({
    producerId: row.producer_id, producerVersion: row.producer_version, origin: row.origin, field: row.field_name,
    outputCode: row.output_code, evidenceKinds: JSON.parse(row.evidence_kinds_json) as string[],
  }));
}
