type SelectionSql = Readonly<{ sql: string; params: readonly unknown[] }>;

function standingAtSql(assertion: string, cutoff: number): SelectionSql {
  return {
    sql: `COALESCE((
      SELECT transition.event_kind
        FROM assertion_transitions transition
        JOIN canonical_commits event_commit ON event_commit.commit_id = transition.commit_id
       WHERE transition.assertion_id = ${assertion}.assertion_id
         AND event_commit.commit_sequence <= ?
       ORDER BY event_commit.commit_sequence DESC, encode(transition.event_id, 'hex') DESC
       LIMIT 1
    ), 'observed') NOT IN ('withdrawn', 'superseded')`,
    params: [cutoff],
  };
}

function inIdsSql(column: string, ids: readonly Uint8Array[] | undefined): SelectionSql {
  if (ids === undefined) return { sql: "", params: [] };
  return { sql: `AND ${column} IN (${ids.length === 0 ? "NULL" : ids.map(() => "?").join(",")})`, params: ids };
}

export function transactionCategorizationAtSql(input: Readonly<{
  cutoffSequence: number;
  transactionIds?: readonly Uint8Array[];
}>): SelectionSql {
  const { cutoffSequence: cutoff } = input;
  const ids = inIdsSql("assertion.transaction_id", input.transactionIds);
  const standing = standingAtSql("assertion", cutoff);
  return {
    sql: `WITH ranked AS (
       SELECT assertion.transaction_id, assertion.assertion_id, assertion.created_commit_id,
              ROW_NUMBER() OVER (
                PARTITION BY assertion.transaction_id
                ORDER BY created.commit_sequence DESC, encode(assertion.assertion_id, 'hex') DESC
              ) AS rank
         FROM assertions assertion
         JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
        WHERE assertion.target_kind = 'transaction'
          AND assertion.field_name = 'category'
          AND assertion.origin = 'user'
          AND created.commit_sequence <= ?
          ${ids.sql}
          AND ${standing.sql}
     )
     SELECT ranked.transaction_id, ranked.assertion_id, ranked.created_commit_id,
            'single' AS mode, value.category_code, value.taxonomy_id, value.taxonomy_version,
            NULL AS allocation_set_id, 0 AS component_ordinal,
            NULL AS amount_coefficient, NULL AS amount_scale, NULL AS amount_currency,
            NULL AS booked_coefficient, NULL AS booked_scale, NULL AS booked_currency,
            NULL AS conversion_evidence_kind, NULL AS conversion_evidence_id, NULL AS conversion_from_currency,
            NULL AS conversion_to_currency, NULL AS conversion_evidence_json, NULL AS conversion_id,
            NULL AS allocation_booked_coefficient, NULL AS allocation_booked_scale, NULL AS allocation_booked_currency
       FROM ranked
       JOIN transaction_categorization_values value ON value.assertion_id = ranked.assertion_id
      WHERE ranked.rank = 1 AND value.mode = 'single'
     UNION ALL
     SELECT ranked.transaction_id, ranked.assertion_id, ranked.created_commit_id,
            'allocated', component.category_code, component.taxonomy_id, component.taxonomy_version,
            component.allocation_set_id, component.component_ordinal,
            component.amount_coefficient, component.amount_scale, component.amount_currency,
            component.booked_coefficient, component.booked_scale, component.booked_currency,
            component.conversion_evidence_kind, component.conversion_evidence_id, component.conversion_from_currency,
            component.conversion_to_currency, component.conversion_evidence_json, component.conversion_id,
            allocation.booked_coefficient, allocation.booked_scale, allocation.booked_currency
       FROM ranked
       JOIN transaction_categorization_values value ON value.assertion_id = ranked.assertion_id
       JOIN category_allocation_sets allocation ON allocation.allocation_set_id = value.allocation_set_id
       JOIN category_allocation_components component ON component.allocation_set_id = allocation.allocation_set_id
      WHERE ranked.rank = 1 AND value.mode = 'allocated'`,
    params: [cutoff, ...ids.params, ...standing.params],
  };
}

export function userTagsAtSql(cutoffSequence: number): SelectionSql {
  return {
    sql: `WITH label AS (
      SELECT DISTINCT ON (revision.tag_id) revision.tag_id, revision.display_label, revision.normalized_label
        FROM user_tag_label_revisions revision
        JOIN canonical_commits commit_row ON commit_row.commit_id = revision.created_commit_id
       WHERE commit_row.commit_sequence <= ?
       ORDER BY revision.tag_id, commit_row.commit_sequence DESC, encode(revision.label_revision_id, 'hex') DESC
    ), lifecycle_event AS (
      SELECT revision.tag_id, revision.lifecycle, commit_row.commit_sequence, false AS status_revision, encode(revision.label_revision_id, 'hex') AS revision_key
        FROM user_tag_label_revisions revision
        JOIN canonical_commits commit_row ON commit_row.commit_id = revision.created_commit_id
       WHERE commit_row.commit_sequence <= ?
      UNION ALL
      SELECT revision.tag_id, revision.lifecycle, commit_row.commit_sequence, true AS status_revision, encode(revision.status_revision_id, 'hex') AS revision_key
        FROM user_tag_status_revisions revision
        JOIN canonical_commits commit_row ON commit_row.commit_id = revision.created_commit_id
       WHERE commit_row.commit_sequence <= ?
    ), lifecycle AS (
      SELECT DISTINCT ON (tag_id) tag_id, lifecycle
        FROM lifecycle_event
       ORDER BY tag_id, commit_sequence DESC, status_revision DESC, revision_key DESC
    )
    SELECT tag.tag_id, tag.user_id, label.display_label, label.normalized_label, lifecycle.lifecycle
      FROM user_tags tag
      JOIN label ON label.tag_id = tag.tag_id
      JOIN lifecycle ON lifecycle.tag_id = tag.tag_id`,
    params: [cutoffSequence, cutoffSequence, cutoffSequence],
  };
}

export function transactionTagsAtSql(input: Readonly<{
  cutoffSequence: number;
  transactionIds?: readonly Uint8Array[];
}>): SelectionSql {
  const { cutoffSequence: cutoff } = input;
  const tags = userTagsAtSql(cutoff);
  const ids = inIdsSql("value.transaction_id", input.transactionIds);
  const standing = standingAtSql("assertion", cutoff);
  return {
    sql: `SELECT DISTINCT ON (value.transaction_id, value.tag_id)
            value.transaction_id, value.tag_id, value.assertion_id, tag.user_id,
            tag.display_label, tag.normalized_label, tag.lifecycle
       FROM transaction_tag_assertion_values value
       JOIN assertions assertion ON assertion.assertion_id = value.assertion_id
       JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
       JOIN (${tags.sql}) tag ON tag.tag_id = value.tag_id AND tag.lifecycle = 'active'
      WHERE created.commit_sequence <= ?
        ${ids.sql}
        AND ${standing.sql}
      ORDER BY value.transaction_id, value.tag_id, created.commit_sequence DESC, encode(assertion.assertion_id, 'hex') DESC`,
    params: [...tags.params, cutoff, ...ids.params, ...standing.params],
  };
}
