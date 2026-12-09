/**
 * Each transaction's selected enrichment per field as of a commit sequence.
 * An assertion is eligible when it was created by then, its route was active
 * then, and its latest transition by then neither withdrew nor superseded it.
 * A source assertion wins, then the latest. The projection stores this
 * selection as `current_transaction_enrichment`; a historical read runs it at
 * its own knowledge point, because a later re-derivation restamps the stored
 * row even when it keeps the value.
 */
export function transactionEnrichmentAtSql(input: Readonly<{
  cutoffSequence: number;
  field?: string;
  transactionIds?: readonly Uint8Array[];
}>): Readonly<{ sql: string; params: readonly unknown[] }> {
  const { cutoffSequence: cutoff, field, transactionIds } = input;
  const ids = transactionIds === undefined
    ? ""
    : `AND assertion.transaction_id IN (${transactionIds.length === 0 ? "NULL" : transactionIds.map(() => "?").join(",")})`;
  return {
    sql: `WITH eligible AS (
       SELECT assertion.transaction_id, assertion.field_name, assertion.assertion_id,
              assertion.value_text, assertion.origin, assertion.producer_id,
              route.producer_version, output.route_id,
              route.taxonomy_id, route.taxonomy_version,
              typed.taxonomy_dimension, typed.taxonomy_code,
              ROW_NUMBER() OVER (
                PARTITION BY assertion.transaction_id, assertion.field_name
                ORDER BY CASE WHEN assertion.origin = 'source' THEN 0 ELSE 1 END,
                         created.commit_sequence DESC,
                         encode(assertion.assertion_id, 'hex') DESC
              ) AS rank
         FROM assertions assertion
         JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
         JOIN enrichment_run_outputs output ON output.assertion_id = assertion.assertion_id
          AND output.output_state = 'supported'
         JOIN enrichment_runs run ON run.run_id = output.run_id
         JOIN automatic_enrichment_authority_routes route ON route.route_id = output.route_id
         LEFT JOIN enrichment_taxonomy_assertion_values typed
           ON typed.assertion_id = assertion.assertion_id
        WHERE assertion.target_kind = 'transaction'
          ${field === undefined ? "" : "AND assertion.field_name = ?"}
          AND created.commit_sequence <= ?
          ${ids}
          AND route.valid_from_commit_sequence <= ?
          AND (route.valid_to_commit_sequence IS NULL OR ? < route.valid_to_commit_sequence)
          AND COALESCE((
            SELECT transition.event_kind
              FROM assertion_transitions transition
              JOIN canonical_commits event_commit ON event_commit.commit_id = transition.commit_id
             WHERE transition.assertion_id = assertion.assertion_id
               AND event_commit.commit_sequence <= ?
             ORDER BY event_commit.commit_sequence DESC,
                      encode(transition.event_id, 'hex') DESC
             LIMIT 1
          ), 'observed') NOT IN ('withdrawn', 'superseded')
      )
      SELECT transaction_id, field_name, assertion_id, value_text, origin,
             producer_id, producer_version, route_id, taxonomy_id, taxonomy_version,
             taxonomy_dimension, COALESCE(taxonomy_code, value_text) AS taxonomy_code
        FROM eligible
       WHERE rank = 1`,
    params: [
      ...(field === undefined ? [] : [field]),
      cutoff,
      ...(transactionIds ?? []),
      cutoff,
      cutoff,
      cutoff,
    ],
  };
}
