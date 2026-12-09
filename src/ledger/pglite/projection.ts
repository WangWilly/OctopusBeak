import { createHash, randomUUID } from "node:crypto";
import type { PGliteTransaction } from "./transaction.ts";
import { insertPGliteCanonicalCommit } from "./canonical-commit.ts";
import {
  KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION,
  KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND,
  KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
  KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
  KIND_CATEGORY_ENRICHMENT_ROUTE_ID,
} from "../canonical/transaction-taxonomy.ts";
import {
  derivePGliteKindCategory,
  derivePGliteTransactionKind,
  type CreditCardStatementFigureMatch,
  type OwnAccountTransferMatch,
  type PGliteAccountEvent,
  type PGliteProjectionRelations,
  type PGliteProjectionTransaction,
} from "./enrichment.ts";
import { accountNumberComparisonKey, memoAccountReference } from "../canonical/memo-account-reference.ts";
import { dayGap } from "../canonical/cash-flow-transfer-rules.ts";
import { COUNTED_ACCOUNT_SQL, readPGliteCoveredAccountIds } from "./direct-source-precedence.ts";
import { parseExactDecimalLexeme } from "../canonical/exact-decimal-lexeme.ts";
import { amountKey } from "./preview-core.ts";
import { readPreviewStatementFigures } from "./preview-credit.ts";
import { readMatchEvidenceRejections, type MatchEvidenceRejections } from "./match-evidence-rejection.ts";
import { sourceInstitution } from "../../lib/institutions/institutions.ts";

export type PGliteCanonicalProjectionContext = Readonly<{
  commitId: Uint8Array;
  cutoffSequence: number;
  captureIds?: readonly Uint8Array[];
  transactionIds?: readonly Uint8Array[];
  /** Internal resolved scope; callers normally provide capture/transaction IDs. */
  affectedTransactionIds?: readonly Uint8Array[];
  /** Card extension changes can alter bank payment classification globally. */
  refreshEnrichmentAll?: boolean;
}>;

export type PGliteCanonicalProjectionHook = (
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
) => Promise<void>;

type Row = Readonly<Record<string, unknown>>;

async function query<T>(
  transaction: PGliteTransaction,
  sql: string,
  params: readonly unknown[] = [],
): Promise<readonly T[]> {
  let index = 0;
  const postgresSql = sql.replace(/\?/gu, () => `$${++index}`);
  return (await transaction.query<T>(postgresSql, params)).rows;
}

async function first<T>(
  transaction: PGliteTransaction,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T | undefined> {
  return (await query<T>(transaction, sql, params))[0];
}

function bytes(value: unknown, label: string): Uint8Array {
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const result = Uint8Array.from(value);
    if (result.length === 16) return result;
  }
  if (typeof value === "string") {
    const hex = value.replace(/^\\x/u, "");
    if (/^[0-9a-f]{32}$/iu.test(hex)) return Uint8Array.from(Buffer.from(hex, "hex"));
  }
  throw new Error(`${label} is not a canonical UUID.`);
}

function idText(value: unknown, label: string): string {
  const valueBytes = bytes(value, label);
  const hex = Buffer.from(valueBytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function uuidBytes(): Uint8Array {
  return Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
}

function json(value: unknown): string {
  return JSON.stringify(value, (_key, child) =>
    child instanceof Uint8Array ? Buffer.from(child).toString("hex") : child,
  );
}

function digest(value: string): Uint8Array {
  return Uint8Array.from(createHash("sha256").update(value).digest());
}

async function recordGenerationEvent(
  transaction: PGliteTransaction,
  generationId: number,
  eventKind: "created" | "validated" | "switched" | "knowledge",
  commitId: Uint8Array,
): Promise<void> {
  const existing = await first(
    transaction,
    `SELECT 1 FROM projection_generation_provenance
      WHERE generation_id = ? AND event_kind = ?
        AND event_source = 'routine' AND commit_id = ?`,
    [generationId, eventKind, commitId],
  );
  if (existing) return;
  const previous = await first<{ event_id: unknown; ordinal: number | string }>(
    transaction,
    `SELECT event_id, ordinal FROM projection_generation_provenance
      WHERE generation_id = ? ORDER BY ordinal DESC LIMIT 1`,
    [generationId],
  );
  const ordinal = Number(previous?.ordinal ?? 0) + 1;
  const eventId = uuidBytes();
  const eventDigest = digest(
    json({
      contract: "pglite/canonical-projection-provenance/v1",
      generationId,
      ordinal,
      eventKind,
      eventSource: "routine",
      commitId: Buffer.from(commitId).toString("hex"),
      previousEventId: previous?.event_id == null
        ? null
        : Buffer.from(bytes(previous.event_id, "Projection event")).toString("hex"),
    }),
  );
  await query(
    transaction,
    `INSERT INTO projection_generation_provenance(
       event_id, generation_id, ordinal, previous_event_id, event_kind,
       event_source, commit_id, event_digest
     ) VALUES (?, ?, ?, ?, ?, 'routine', ?, ?)`,
    [eventId, generationId, ordinal, previous?.event_id ?? null, eventKind, commitId, eventDigest],
  );
}

async function ensureActiveGeneration(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
): Promise<number> {
  const active = await first<{ generation_id: number | string }>(
    transaction,
    "SELECT generation_id FROM active_projection_generation WHERE singleton_id = 1",
  );
  let generationId: number;
  if (active) {
    generationId = Number(active.generation_id);
    await query(
      transaction,
      `UPDATE projection_generations
          SET status = 'active', build_cutoff_commit_sequence = ?,
              validated_commit_id = ?, switched_commit_id = ?
        WHERE generation_id = ?`,
      [context.cutoffSequence, context.commitId, context.commitId, generationId],
    );
  } else {
    const latest = await first<{ generation_id: number | string }>(
      transaction,
      "SELECT COALESCE(MAX(generation_id), 0) AS generation_id FROM projection_generations",
    );
    generationId = Number(latest?.generation_id ?? 0) + 1;
    await query(
      transaction,
      `INSERT INTO projection_generations(
         generation_id, status, build_cutoff_commit_sequence, rule_version,
         created_commit_id, validated_commit_id, switched_commit_id
       ) VALUES (?, 'active', ?, 'canonical/projection/v1', ?, ?, ?)`,
      [
        generationId,
        context.cutoffSequence,
        context.commitId,
        context.commitId,
        context.commitId,
      ],
    );
    await query(
      transaction,
      `INSERT INTO active_projection_generation(singleton_id, generation_id, switched_commit_id)
       VALUES (1, ?, ?)`,
      [generationId, context.commitId],
    );
    await recordGenerationEvent(transaction, generationId, "created", context.commitId);
    await recordGenerationEvent(transaction, generationId, "validated", context.commitId);
    await recordGenerationEvent(transaction, generationId, "switched", context.commitId);
  }
  return generationId;
}

async function createProjectionCommit(
  transaction: PGliteTransaction,
): Promise<Readonly<{ id: Uint8Array; sequence: number }>> {
  const { id, sequence } = await insertPGliteCanonicalCommit(transaction, {
    kind: "derived_import",
    authorityRoute: "automatic/pglite-current-projection/v1",
    time: { kind: "after-latest" },
  });
  return { id, sequence };
}

async function resolveAffectedTransactionIds(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
): Promise<Uint8Array[]> {
  const byText = new Map<string, Uint8Array>();
  const add = (value: unknown, label: string): void => {
    const id = bytes(value, label);
    byText.set(Buffer.from(id).toString("hex"), id);
  };
  for (const id of context.affectedTransactionIds ?? context.transactionIds ?? []) add(id, "Projection transaction");
  const captureIds = context.captureIds ?? [];
  if (captureIds.length > 0) {
    const rows = await query<Row>(
      transaction,
      `SELECT DISTINCT revision.transaction_id
         FROM transaction_revisions revision
        WHERE revision.capture_id IN (${captureIds.map(() => "?").join(",")})`,
      captureIds,
    );
    for (const row of rows) add(row.transaction_id, "Projection transaction");
  }
  const lifecycle = await query<Row>(
    transaction,
    `SELECT DISTINCT transition.transaction_id
       FROM assertion_transitions transition
      WHERE transition.commit_id = ?
        AND transition.event_kind IN ('observed', 'superseded', 'withdrawn', 'restored')`,
    [context.commitId],
  );
  for (const row of lifecycle) add(row.transaction_id, "Projection lifecycle transaction");
  return [...byText.values()];
}

async function resolveAffectedAccountIds(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
  transactionIds: readonly Uint8Array[],
): Promise<Uint8Array[]> {
  const clauses: string[] = [];
  const params: Uint8Array[] = [];
  if (transactionIds.length > 0) {
    clauses.push(`account.account_id IN (
      SELECT financial.account_id
        FROM financial_transactions financial
       WHERE financial.transaction_id IN (${inList(transactionIds)})
    )`);
    params.push(...transactionIds);
  }
  const captureIds = context.captureIds ?? [];
  if (captureIds.length > 0) {
    clauses.push(`account.account_id IN (
      SELECT scope.account_id
        FROM capture_scopes scope
       WHERE scope.capture_id IN (${inList(captureIds)})
    )`);
    params.push(...captureIds);
  }
  if (clauses.length === 0) return [];
  const rows = await query<Row>(
    transaction,
    `SELECT DISTINCT account.account_id
       FROM financial_accounts account
      WHERE ${clauses.join(" OR ")}`,
    params,
  );
  return rows.map((row) => bytes(row.account_id, "Projection account"));
}

function inList(values: readonly Uint8Array[]): string {
  return values.length === 0 ? "NULL" : values.map(() => "?").join(",");
}

/** A projection table's rows for one refresh, and the query that selects what they should be. */
type ProjectedRows = Readonly<{
  table: string;
  /** The primary key; `source` yields each key at most once. */
  keys: readonly string[];
  /** A row whose values here differ from `source` is rewritten. */
  values: readonly string[];
  /** Written with a rewritten or new row, never compared: the commit that last changed it. */
  stamps?: readonly string[];
  /** The SQL condition on `target` that picks the rows this refresh owns. */
  scope: string;
  scopeParams: readonly unknown[];
  /** A query yielding every key, value and stamp column by name, for the rows in scope. */
  source: string;
  sourceParams: readonly unknown[];
}>;

/**
 * Makes the rows in scope equal what `source` selects, and writes only the
 * difference: a row whose values are unchanged keeps its stamps. PGlite runs no
 * autovacuum, and deleting and inserting an unchanged row leaves a dead tuple,
 * so rewriting a whole capture on every re-sync grew these tables without bound
 * (ADR 0153).
 *
 * One statement does it. Its parts see the same snapshot and touch disjoint
 * keys: keys `source` no longer yields are deleted, keys whose values differ
 * are updated in place, and new keys are inserted.
 */
async function writeProjectedRows(transaction: PGliteTransaction, rows: ProjectedRows): Promise<void> {
  const stamps = rows.stamps ?? [];
  const written = [...rows.values, ...stamps];
  const sameKey = rows.keys.map((column) => `target.${column} = source.${column}`).join(" AND ");
  const columns = [...rows.keys, ...written];
  await query(
    transaction,
    `WITH source AS MATERIALIZED (${rows.source}),
     removed AS (
       DELETE FROM ${rows.table} target
        WHERE (${rows.scope})
          AND NOT EXISTS (SELECT 1 FROM source WHERE ${sameKey})
       RETURNING 1
     ), changed AS (
       UPDATE ${rows.table} target
          SET ${written.map((column) => `${column} = source.${column}`).join(", ")}
         FROM source
        WHERE ${sameKey}
          AND ROW(${rows.values.map((column) => `target.${column}`).join(", ")})
              IS DISTINCT FROM ROW(${rows.values.map((column) => `source.${column}`).join(", ")})
       RETURNING 1
     )
     INSERT INTO ${rows.table}(${columns.join(", ")})
     SELECT ${columns.map((column) => `source.${column}`).join(", ")}
       FROM source
      WHERE NOT EXISTS (SELECT 1 FROM ${rows.table} target WHERE ${sameKey})`,
    [...rows.sourceParams, ...rows.scopeParams],
  );
}

async function refreshCurrentTransactions(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
  affected: readonly Uint8Array[],
): Promise<void> {
  if (affected.length === 0) return;
  await writeProjectedRows(transaction, {
    table: "current_transactions",
    keys: ["transaction_id"],
    values: ["revision_id", "revision_commit_id"],
    stamps: ["commit_id", "projection_commit_id"],
    scope: `target.transaction_id IN (${inList(affected)})`,
    scopeParams: affected,
    source: `WITH ranked AS (
       SELECT revision.transaction_id, revision.revision_id,
              revision.commit_id AS revision_commit_id,
              revision.source_record_id,
              ROW_NUMBER() OVER (
                PARTITION BY revision.transaction_id
                ORDER BY revision_commit.commit_sequence DESC,
                         revision.revision_number DESC,
                         encode(revision.revision_id, 'hex') DESC
              ) AS rank
         FROM transaction_revisions revision
         JOIN canonical_commits revision_commit
           ON revision_commit.commit_id = revision.commit_id
        WHERE revision_commit.commit_sequence <= ?
          AND revision.transaction_id IN (${inList(affected)})
     ), selected AS (
       SELECT ranked.*
         FROM ranked
        WHERE ranked.rank = 1
          AND EXISTS (
            SELECT 1
              FROM assertions source_assertion
              JOIN canonical_commits assertion_commit
                ON assertion_commit.commit_id = source_assertion.created_commit_id
             WHERE source_assertion.origin = 'source'
               AND source_assertion.field_name = 'transaction_revision'
               AND source_assertion.revision_id = ranked.revision_id
               AND assertion_commit.commit_sequence <= ?
               AND COALESCE((
                 SELECT transition.event_kind
                   FROM assertion_transitions transition
                   JOIN canonical_commits transition_commit
                     ON transition_commit.commit_id = transition.commit_id
                  WHERE transition.assertion_id = source_assertion.assertion_id
                    AND transition_commit.commit_sequence <= ?
                  ORDER BY transition_commit.commit_sequence DESC,
                           encode(transition.event_id, 'hex') DESC
                  LIMIT 1
               ), 'observed') NOT IN ('withdrawn', 'superseded')
          )
     )
     SELECT transaction_id, revision_id, ?::bytea AS commit_id,
            ?::bytea AS projection_commit_id, revision_commit_id
       FROM selected`,
    sourceParams: [context.cutoffSequence, ...affected, context.cutoffSequence, context.cutoffSequence, context.commitId, context.commitId],
  });
}

async function refreshCurrentFields(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
  affected: readonly Uint8Array[],
): Promise<void> {
  if (affected.length === 0) return;
  await writeProjectedRows(transaction, {
    table: "current_transaction_fields",
    keys: ["transaction_id", "field_name"],
    values: ["value_text", "origin", "derived_assertion_id", "user_assertion_id"],
    stamps: ["projection_commit_id"],
    scope: `target.transaction_id IN (${inList(affected)})`,
    scopeParams: affected,
    source: `WITH candidates AS (
       SELECT assertion.transaction_id, assertion.field_name, assertion.value_text,
              assertion.origin, assertion.assertion_id,
              ROW_NUMBER() OVER (
                PARTITION BY assertion.transaction_id, assertion.field_name
                ORDER BY CASE WHEN assertion.origin = 'user' THEN 0 ELSE 1 END,
                         commit_row.commit_sequence DESC,
                         encode(assertion.assertion_id, 'hex') DESC
              ) AS rank
         FROM assertions assertion
         JOIN canonical_commits commit_row
           ON commit_row.commit_id = assertion.created_commit_id
        WHERE assertion.field_name IN ('display_name', 'note')
          AND assertion.transaction_id IN (${inList(affected)})
          -- A Transaction Tag association is a user 'note' assertion too; it is never the note.
          AND NOT EXISTS (
            SELECT 1 FROM transaction_tag_assertion_values tag_value
             WHERE tag_value.assertion_id = assertion.assertion_id
          )
          AND commit_row.commit_sequence <= ?
          AND COALESCE((
            SELECT transition.event_kind
              FROM assertion_transitions transition
              JOIN canonical_commits transition_commit
                ON transition_commit.commit_id = transition.commit_id
             WHERE transition.assertion_id = assertion.assertion_id
               AND transition_commit.commit_sequence <= ?
             ORDER BY transition_commit.commit_sequence DESC,
                      encode(transition.event_id, 'hex') DESC
             LIMIT 1
          ), 'observed') NOT IN ('withdrawn', 'superseded')
     )
     SELECT transaction_id, field_name, value_text, origin,
            CASE WHEN origin = 'derived' THEN assertion_id ELSE NULL END AS derived_assertion_id,
            CASE WHEN origin = 'user' THEN assertion_id ELSE NULL END AS user_assertion_id,
            ?::bytea AS projection_commit_id
       FROM candidates
      WHERE rank = 1`,
    sourceParams: [...affected, context.cutoffSequence, context.cutoffSequence, context.commitId],
  });
}

/**
 * Reselects the current display name and note of `affected` after a user
 * commit, and copies them into the active generation: the same selection a
 * source commit's projection makes, without re-projecting anything else.
 */
export async function refreshPGliteTransactionFields(
  transaction: PGliteTransaction,
  affected: readonly Uint8Array[],
  commit: Readonly<{ id: Uint8Array; sequence: number }>,
): Promise<void> {
  if (affected.length === 0) return;
  await refreshCurrentFields(transaction, { commitId: commit.id, cutoffSequence: commit.sequence }, affected);
  const active = await first<Row>(transaction, "SELECT generation_id FROM active_projection_generation WHERE singleton_id = 1");
  if (!active) return;
  await syncGenerationTransactionFields(transaction, Number(active.generation_id), affected);
}

/** Copies the current display names and notes of `affected` into the generation. */
async function syncGenerationTransactionFields(
  transaction: PGliteTransaction,
  generationId: number,
  affected: readonly Uint8Array[],
): Promise<void> {
  await writeProjectedRows(transaction, {
    table: "projection_generation_transaction_fields",
    keys: ["generation_id", "transaction_id", "field_name"],
    values: ["value_text", "origin", "derived_assertion_id", "user_assertion_id", "projection_commit_id"],
    scope: `target.generation_id = ? AND target.transaction_id IN (${inList(affected)})`,
    scopeParams: [generationId, ...affected],
    source: `SELECT ?::bigint AS generation_id, field.transaction_id, field.field_name, field.value_text,
                    field.origin, field.derived_assertion_id, field.user_assertion_id,
                    field.projection_commit_id
               FROM current_transaction_fields field
              WHERE field.transaction_id IN (${inList(affected)})`,
    sourceParams: [generationId, ...affected],
  });
}

/**
 * Reselects the active user categorization of each affected transaction into
 * the generation.  A single category follows the transaction; an allocation is
 * kept only while its booked total still equals the current revision's amount,
 * so a revision that changes the amount drops the allocation instead of
 * exposing a partial one.
 */
export async function refreshGenerationTransactionCategorizations(
  transaction: PGliteTransaction,
  generationId: number,
  affected: readonly Uint8Array[],
  projectionCommitId: Uint8Array,
): Promise<void> {
  if (affected.length === 0) return;
  await writeProjectedRows(transaction, {
    table: "projection_generation_transaction_categorizations",
    keys: ["generation_id", "transaction_id", "assertion_id", "component_ordinal"],
    values: [
      "revision_id", "mode", "category_code", "taxonomy_id", "taxonomy_version", "allocation_set_id",
      "amount_coefficient", "amount_scale", "amount_currency",
      "booked_coefficient", "booked_scale", "booked_currency",
      "conversion_evidence_kind", "conversion_evidence_id", "conversion_from_currency",
      "conversion_to_currency", "conversion_evidence_json", "conversion_id",
    ],
    stamps: ["projection_commit_id"],
    scope: `target.generation_id = ? AND target.transaction_id IN (${inList(affected)})`,
    scopeParams: [generationId, ...affected],
    source: `WITH active_user AS (
       SELECT assertion.assertion_id, assertion.transaction_id,
              ROW_NUMBER() OVER (
                PARTITION BY assertion.transaction_id
                ORDER BY created.commit_sequence DESC, encode(assertion.assertion_id, 'hex') DESC
              ) AS rank
         FROM assertions assertion
         JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
        WHERE assertion.target_kind = 'transaction'
          AND assertion.field_name = 'category'
          AND assertion.origin = 'user'
          AND assertion.transaction_id IN (${inList(affected)})
          AND COALESCE((
            SELECT transition.event_kind
              FROM assertion_transitions transition
              JOIN canonical_commits event_commit ON event_commit.commit_id = transition.commit_id
             WHERE transition.assertion_id = assertion.assertion_id
             ORDER BY event_commit.commit_sequence DESC, encode(transition.event_id, 'hex') DESC
             LIMIT 1
          ), 'observed') NOT IN ('withdrawn', 'superseded')
     ), selected AS (
       SELECT active_user.assertion_id, active_user.transaction_id,
              generation_row.revision_id, revision.amount_coefficient, revision.amount_scale, revision.currency
         FROM active_user
         JOIN projection_generation_transactions generation_row
           ON generation_row.generation_id = ? AND generation_row.transaction_id = active_user.transaction_id
         JOIN transaction_revisions revision ON revision.revision_id = generation_row.revision_id
        WHERE active_user.rank = 1
     )
     SELECT ?::bigint AS generation_id, selected.transaction_id, selected.revision_id, value.assertion_id,
            'single' AS mode, value.category_code, value.taxonomy_id, value.taxonomy_version,
            NULL AS allocation_set_id, 0 AS component_ordinal,
            NULL AS amount_coefficient, NULL AS amount_scale, NULL AS amount_currency,
            NULL AS booked_coefficient, NULL AS booked_scale, NULL AS booked_currency,
            NULL AS conversion_evidence_kind, NULL AS conversion_evidence_id, NULL AS conversion_from_currency,
            NULL AS conversion_to_currency, NULL AS conversion_evidence_json, NULL AS conversion_id,
            ?::bytea AS projection_commit_id
       FROM selected
       JOIN transaction_categorization_values value ON value.assertion_id = selected.assertion_id
      WHERE value.mode = 'single'
     UNION ALL
     SELECT ?::bigint, selected.transaction_id, selected.revision_id, value.assertion_id, 'allocated', component.category_code,
            component.taxonomy_id, component.taxonomy_version, component.allocation_set_id, component.component_ordinal,
            component.amount_coefficient, component.amount_scale, component.amount_currency,
            component.booked_coefficient, component.booked_scale, component.booked_currency,
            component.conversion_evidence_kind, component.conversion_evidence_id, component.conversion_from_currency,
            component.conversion_to_currency, component.conversion_evidence_json, component.conversion_id, ?::bytea
       FROM selected
       JOIN transaction_categorization_values value ON value.assertion_id = selected.assertion_id
       JOIN category_allocation_sets allocation ON allocation.allocation_set_id = value.allocation_set_id
       JOIN category_allocation_components component ON component.allocation_set_id = allocation.allocation_set_id
      WHERE value.mode = 'allocated'
        AND allocation.booked_currency = selected.currency
        AND allocation.booked_coefficient::numeric * power(10::numeric, -allocation.booked_scale)
          = selected.amount_coefficient::numeric * power(10::numeric, -selected.amount_scale)`,
    sourceParams: [...affected, generationId, generationId, projectionCommitId, generationId, projectionCommitId],
  });
}

async function syncGenerationTransactions(
  transaction: PGliteTransaction,
  generationId: number,
  affected: readonly Uint8Array[],
  projectionCommitId: Uint8Array,
): Promise<void> {
  if (affected.length === 0) return;
  // A selection or categorization row references its generation transaction,
  // so the rows of a transaction leaving the projection go first.
  for (const table of [
    "projection_generation_transaction_categorizations",
    "projection_generation_transaction_selection",
  ]) {
    await query(
      transaction,
      `DELETE FROM ${table} target
        WHERE target.generation_id = ?
          AND target.transaction_id IN (${inList(affected)})
          AND NOT EXISTS (
            SELECT 1 FROM current_transactions current_row
             WHERE current_row.transaction_id = target.transaction_id
          )`,
      [generationId, ...affected],
    );
  }
  const scope = `target.generation_id = ? AND target.transaction_id IN (${inList(affected)})`;
  await writeProjectedRows(transaction, {
    table: "projection_generation_transactions",
    keys: ["generation_id", "transaction_id"],
    values: ["revision_id", "projection_commit_id", "revision_commit_id"],
    scope,
    scopeParams: [generationId, ...affected],
    source: `SELECT ?::bigint AS generation_id, current_row.transaction_id, current_row.revision_id,
                    current_row.projection_commit_id, current_row.revision_commit_id
               FROM current_transactions current_row
              WHERE current_row.transaction_id IN (${inList(affected)})`,
    sourceParams: [generationId, ...affected],
  });
  await writeProjectedRows(transaction, {
    table: "projection_generation_transaction_selection",
    keys: ["generation_id", "transaction_id"],
    values: ["revision_id", "selection_commit_id", "selection_kind"],
    scope,
    scopeParams: [generationId, ...affected],
    source: `SELECT ?::bigint AS generation_id, current_row.transaction_id, current_row.revision_id,
                    current_row.projection_commit_id AS selection_commit_id,
                    'source_lifecycle' AS selection_kind
               FROM current_transactions current_row
              WHERE current_row.transaction_id IN (${inList(affected)})`,
    sourceParams: [generationId, ...affected],
  });
  await syncGenerationTransactionFields(transaction, generationId, affected);
  await refreshGenerationTransactionCategorizations(transaction, generationId, affected, projectionCommitId);
}

async function updateGenerationKnowledge(
  transaction: PGliteTransaction,
  generationId: number,
  context: PGliteCanonicalProjectionContext,
): Promise<void> {
  await query(
    transaction,
    `UPDATE projection_generations
        SET build_cutoff_commit_sequence = ?
      WHERE generation_id = ?`,
    [context.cutoffSequence, generationId],
  );
  await recordGenerationEvent(transaction, generationId, "knowledge", context.commitId);
}

async function refreshCurrentAccountsAndBalances(
  transaction: PGliteTransaction,
  generationId: number,
  context: PGliteCanonicalProjectionContext,
  affectedAccounts: readonly Uint8Array[],
): Promise<void> {
  if (affectedAccounts.length === 0) return;
  for (const table of [
    "current_depository_balance_observations",
    "current_credit_card_balance_observations",
    "current_loan_balance_observations",
    "current_depository_accounts",
    "current_credit_card_accounts",
    "current_loan_accounts",
  ]) {
    await query(
      transaction,
      `DELETE FROM ${table} WHERE account_id IN (${inList(affectedAccounts)})`,
      affectedAccounts,
    );
  }
  await query(
    transaction,
    `INSERT INTO current_depository_accounts(generation_id, account_id, projection_commit_id, created_commit_id)
     SELECT ?, account.account_id, ?, account.created_commit_id
       FROM financial_accounts account
       JOIN canonical_commits created ON created.commit_id = account.created_commit_id
      WHERE account.account_type = 'depository'
        AND account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
        AND account.account_id IN (${inList(affectedAccounts)})
        AND created.commit_sequence <= ?`,
    [generationId, context.commitId, ...affectedAccounts, context.cutoffSequence],
  );
  await query(
    transaction,
    `INSERT INTO current_credit_card_accounts(generation_id, account_id, projection_commit_id, created_commit_id)
     SELECT ?, account.account_id, ?, account.created_commit_id
       FROM financial_accounts account
       JOIN canonical_commits created ON created.commit_id = account.created_commit_id
      WHERE account.account_type = 'credit'
        AND account.stream = 'credit-card'
        AND account.account_id IN (${inList(affectedAccounts)})
        AND created.commit_sequence <= ?`,
    [generationId, context.commitId, ...affectedAccounts, context.cutoffSequence],
  );
  await query(
    transaction,
    `INSERT INTO current_loan_accounts(generation_id, account_id, projection_commit_id, created_commit_id)
     SELECT ?, account.account_id, ?, account.created_commit_id
       FROM financial_accounts account
       JOIN canonical_commits created ON created.commit_id = account.created_commit_id
      WHERE account.account_type = 'loan'
        AND account.stream = 'loan'
        AND account.account_id IN (${inList(affectedAccounts)})
        AND created.commit_sequence <= ?`,
    [generationId, context.commitId, ...affectedAccounts, context.cutoffSequence],
  );
  await query(
    transaction,
    `WITH ranked AS (
       SELECT observation.account_id, observation.balance_kind,
              revision.currency, observation.observation_id, revision.revision_id,
              revision.commit_id, ROW_NUMBER() OVER (
                PARTITION BY observation.account_id, observation.balance_kind, revision.currency
                ORDER BY revision.effective_at DESC, commit_row.commit_sequence DESC,
                         revision.revision_number DESC,
                         encode(revision.revision_id, 'hex') DESC
              ) AS rank
         FROM balance_observations observation
         JOIN balance_observation_revisions revision
           ON revision.observation_id = observation.observation_id
         JOIN canonical_commits commit_row ON commit_row.commit_id = revision.commit_id
         JOIN financial_accounts account ON account.account_id = observation.account_id
        WHERE account.account_type = 'depository'
          AND account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
          AND observation.account_id IN (${inList(affectedAccounts)})
          AND observation.balance_kind IN ('ledger', 'available')
          AND commit_row.commit_sequence <= ?
     )
     INSERT INTO current_depository_balance_observations(
       generation_id, account_id, balance_kind, currency, observation_id, revision_id,
       projection_commit_id, revision_commit_id
     )
     SELECT ?, account_id, balance_kind, currency, observation_id, revision_id,
            ?, commit_id
       FROM ranked WHERE rank = 1`,
    [...affectedAccounts, context.cutoffSequence, generationId, context.commitId],
  );
  await query(
    transaction,
    `WITH ranked AS (
       SELECT observation.account_id, observation.balance_kind,
              revision.currency, observation.observation_id, revision.revision_id,
              revision.commit_id, detail.estimate_kind, detail.estimate_basis,
              detail.formula, detail.component_limit_coefficient,
              detail.component_limit_scale, detail.component_available_coefficient,
              detail.component_available_scale,
              ROW_NUMBER() OVER (
                PARTITION BY observation.account_id, observation.balance_kind, revision.currency
                ORDER BY revision.effective_at DESC, commit_row.commit_sequence DESC,
                         revision.revision_number DESC,
                         encode(revision.revision_id, 'hex') DESC
              ) AS rank
         FROM balance_observations observation
         JOIN balance_observation_revisions revision
           ON revision.observation_id = observation.observation_id
         JOIN credit_card_balance_estimate_details detail
           ON detail.revision_id = revision.revision_id
         JOIN canonical_commits commit_row ON commit_row.commit_id = revision.commit_id
         JOIN financial_accounts account ON account.account_id = observation.account_id
        WHERE account.account_type = 'credit'
          AND account.stream = 'credit-card'
          AND observation.account_id IN (${inList(affectedAccounts)})
          AND observation.balance_kind = 'credit_used'
          AND commit_row.commit_sequence <= ?
     )
     INSERT INTO current_credit_card_balance_observations(
       generation_id, account_id, balance_kind, currency, observation_id, revision_id,
       estimate_kind, estimate_basis, estimate_formula,
       component_limit_coefficient, component_limit_scale,
       component_available_coefficient, component_available_scale,
       projection_commit_id, revision_commit_id
     )
     SELECT ?, account_id, balance_kind, currency, observation_id, revision_id,
            estimate_kind, estimate_basis, formula,
            component_limit_coefficient, component_limit_scale,
            component_available_coefficient, component_available_scale,
            ?, commit_id
       FROM ranked WHERE rank = 1`,
    [...affectedAccounts, context.cutoffSequence, generationId, context.commitId],
  );
  await query(
    transaction,
    `WITH ranked AS (
       SELECT observation.account_id, observation.balance_kind,
              observation.observation_id, revision.revision_id, revision.commit_id,
              ROW_NUMBER() OVER (
                PARTITION BY observation.account_id, observation.balance_kind
                ORDER BY revision.effective_at DESC, commit_row.commit_sequence DESC,
                         revision.revision_number DESC,
                         encode(revision.revision_id, 'hex') DESC
              ) AS rank
         FROM balance_observations observation
         JOIN balance_observation_revisions revision
           ON revision.observation_id = observation.observation_id
         JOIN canonical_commits commit_row ON commit_row.commit_id = revision.commit_id
         JOIN financial_accounts account ON account.account_id = observation.account_id
        WHERE account.account_type = 'loan'
          AND account.stream = 'loan'
          AND observation.account_id IN (${inList(affectedAccounts)})
          AND commit_row.commit_sequence <= ?
     )
     INSERT INTO current_loan_balance_observations(
       generation_id, account_id, balance_kind, observation_id, revision_id,
       projection_commit_id, revision_commit_id
     )
     SELECT ?, account_id, balance_kind, observation_id, revision_id, ?, commit_id
       FROM ranked WHERE rank = 1`,
    [...affectedAccounts, context.cutoffSequence, generationId, context.commitId],
  );
}

async function readCurrentTransactions(
  transaction: PGliteTransaction,
  filter?: readonly Uint8Array[],
): Promise<PGliteProjectionTransaction[]> {
  // No filter reads every transaction; an empty one reads none, so a commit
  // that touches no transaction re-derives nothing.
  if (filter?.length === 0) return [];
  const filterSql = filter ? `WHERE current_row.transaction_id IN (${inList(filter)})` : "";
  const rows = await query<Row>(
    transaction,
    `SELECT current_row.transaction_id, revision.source_record_id,
            revision.direction, revision.amount_coefficient, revision.amount_scale,
            revision.currency, revision.effective_on, revision.description,
            source_record.payload_json AS source_payload,
            connection.integration_namespace,
            account.stream, account.institution_key, connection.source_connection_key,
            epoch.epoch_key AS identity_epoch,
            investment.action AS investment_action,
            loan_fact.event_kind AS loan_event_kind
       FROM current_transactions current_row
       JOIN transaction_revisions revision
         ON revision.revision_id = current_row.revision_id
       JOIN financial_transactions financial
         ON financial.transaction_id = current_row.transaction_id
       JOIN financial_accounts account ON account.account_id = financial.account_id
       JOIN source_connections connection
         ON connection.source_connection_id = account.source_connection_id
       JOIN identity_epochs epoch ON epoch.identity_epoch_id = account.identity_epoch_id
       JOIN source_records source_record
         ON source_record.source_record_id = revision.source_record_id
        AND source_record.capture_id = revision.capture_id
       LEFT JOIN investment_transactions investment
         ON investment.transaction_id = current_row.transaction_id
       LEFT JOIN loan_transaction_facts loan_fact
         ON loan_fact.revision_id = current_row.revision_id
      ${filterSql}
      ORDER BY encode(current_row.transaction_id, 'hex')`,
    filter && filter.length > 0 ? filter : [],
  );
  return rows.map((row) => ({
    transactionId: idText(row.transaction_id, "Projection transaction"),
    sourceRecordId: idText(row.source_record_id, "Projection source record"),
    direction: String(row.direction) as "inflow" | "outflow",
    amountCoefficient: String(row.amount_coefficient),
    amountScale: Number(row.amount_scale),
    currency: String(row.currency),
    effectiveOn: String(row.effective_on),
    description: row.description == null ? null : String(row.description),
    sourcePayload: row.source_payload == null ? null : String(row.source_payload),
    integrationNamespace: String(row.integration_namespace),
    stream: String(row.stream),
    institutionKey: String(row.institution_key),
    sourceConnectionKey: String(row.source_connection_key),
    identityEpoch: String(row.identity_epoch),
    accountEvent: accountEvent(row),
  }));
}

/** The event an investment or loan writer recorded; the tables' CHECK constraints bound its values. */
function accountEvent(row: Row): PGliteAccountEvent | null {
  if (row.investment_action != null)
    return { evidenceKind: "investment-event", value: String(row.investment_action) as Extract<PGliteAccountEvent, { evidenceKind: "investment-event" }>["value"] };
  if (row.loan_event_kind != null)
    return { evidenceKind: "loan-event", value: String(row.loan_event_kind) as Extract<PGliteAccountEvent, { evidenceKind: "loan-event" }>["value"] };
  return null;
}

const DEPOSIT_STREAMS: ReadonlySet<string> = new Set(["domestic-deposit", "foreign-currency-deposit"]);

function exactAmountKey(coefficient: string, scale: number): string {
  let digits = coefficient;
  let normalizedScale = scale;
  while (normalizedScale > 0 && digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    normalizedScale -= 1;
  }
  return `${BigInt(digits).toString()}:${normalizedScale}`;
}

/** The exact-amount key of a decimal lexeme such as a Preview amount, comparable with `exactAmountKey`. */
function decimalAmountKey(lexeme: string): string {
  const { coefficient, scale } = parseExactDecimalLexeme(amountKey(lexeme));
  return exactAmountKey(coefficient.toString(), scale);
}

/** One amount a card Statement asks for, and the window in which a deposit outflow equal to it pays that Statement. */
type StatementFigure = Readonly<{
  match: CreditCardStatementFigureMatch;
  from: string;
  dueDate: string;
  currency: string;
  amount: string;
}>;

/**
 * Every Statement figure a deposit outflow may pay (ADR 0171): the total and
 * minimum of each Credit Card Billing Statement's latest revision, from its
 * issue date, and the figures of each visible Preview card statement, from its
 * closing date or cycle end. They form one candidate set. A minimum equal to
 * its own total is that one candidate, not a second. A Preview figure with the
 * institution, amount, currency and due date of a canonical one is the same
 * card's statement seen twice, so the canonical figure alone is the candidate.
 */
async function readStatementFigures(transaction: PGliteTransaction): Promise<StatementFigure[]> {
  const statementRows = await query<Row>(
    transaction,
    `SELECT statement.statement_id, revision.statement_revision_id, account.institution_key,
            revision.issue_date, revision.due_date, revision.currency,
            revision.balance_coefficient, revision.balance_scale,
            revision.minimum_coefficient, revision.minimum_scale
       FROM canonical_credit_card_statements statement
       JOIN financial_accounts account ON account.account_id = statement.account_id
       JOIN canonical_credit_card_statement_revisions revision
         ON revision.statement_id = statement.statement_id
      WHERE revision.revision_number = (
        SELECT MAX(latest.revision_number)
          FROM canonical_credit_card_statement_revisions latest
         WHERE latest.statement_id = revision.statement_id
      )`,
  );
  const sameBill = (institution: string, figure: Pick<StatementFigure, "amount" | "currency" | "dueDate">) =>
    JSON.stringify([institution, figure.amount, figure.currency, figure.dueDate]);
  const canonicalBills = new Set<string>();
  const canonical = statementRows.flatMap((row): StatementFigure[] => {
    const revisionId = idText(row.statement_revision_id, "Credit-card statement revision");
    const window = { from: String(row.issue_date), dueDate: String(row.due_date), currency: String(row.currency) };
    const total = exactAmountKey(String(row.balance_coefficient), Number(row.balance_scale));
    const minimum = row.minimum_coefficient == null
      ? null
      : exactAmountKey(String(row.minimum_coefficient), Number(row.minimum_scale));
    const figures: StatementFigure[] = [
      { ...window, match: { origin: "canonical", revisionId, figure: "total" }, amount: total },
      ...(minimum === null || minimum === total ? [] : [{ ...window, match: { origin: "canonical" as const, revisionId, figure: "minimum" as const }, amount: minimum }]),
    ];
    for (const figure of figures) canonicalBills.add(sameBill(String(row.institution_key), figure));
    return figures;
  });
  const preview = (await readPreviewStatementFigures(transaction))
    .filter((figure) => !canonicalBills.has(sameBill(figure.institution, { ...figure, amount: decimalAmountKey(figure.amount) })))
    .map((figure): StatementFigure => ({
      match: { origin: "preview", previewAccountId: figure.previewAccountId, statementKey: figure.statementKey, figure: figure.figure },
      from: figure.from,
      dueDate: figure.dueDate,
      currency: figure.currency,
      amount: decimalAmountKey(figure.amount),
    }));
  return [...canonical, ...preview];
}

/** Whether a row is a deposit outflow of a Statement figure's amount and currency, dated inside its window. */
function paysFigure(
  row: Pick<PGliteProjectionTransaction, "stream" | "direction" | "currency" | "effectiveOn" | "amountCoefficient" | "amountScale">,
  figure: Omit<StatementFigure, "match">,
): boolean {
  return DEPOSIT_STREAMS.has(row.stream) &&
    row.direction === "outflow" &&
    figure.currency === row.currency &&
    row.effectiveOn >= figure.from &&
    row.effectiveOn <= figure.dueDate &&
    figure.amount === exactAmountKey(row.amountCoefficient, row.amountScale);
}

async function relationMap(
  transaction: PGliteTransaction,
  rows: readonly PGliteProjectionTransaction[],
  cutoffSequence: number,
  rejections: MatchEvidenceRejections,
): Promise<Map<string, PGliteProjectionRelations>> {
  const result = new Map<string, PGliteProjectionRelations>();
  const add = (id: string, update: Partial<PGliteProjectionRelations>) => {
    result.set(id, { ...(result.get(id) ?? {}), ...update });
  };
  const funding = await query<Row>(
    transaction,
    `SELECT relation.funding_transaction_id, relation.direction
       FROM investment_funding_relations relation
      WHERE COALESCE((
        SELECT event.event_kind
          FROM investment_funding_relation_events event
          JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
         WHERE event.relation_id = relation.relation_id
           AND event_commit.commit_sequence <= ?
         ORDER BY event_commit.commit_sequence DESC,
                  encode(event.event_id, 'hex') DESC
         LIMIT 1
      ), 'withdrawn') = 'observed'`,
    [cutoffSequence],
  );
  for (const row of funding)
    add(idText(row.funding_transaction_id, "Funding transaction"), {
      investmentFundingDirection: String(row.direction) as "inflow" | "outflow",
    });
  const loans = await query<Row>(
    transaction,
    `SELECT DISTINCT member.transaction_id
       FROM loan_repayment_settlement_group_members member
       JOIN loan_repayment_settlement_groups group_row
         ON group_row.settlement_group_id = member.settlement_group_id
      WHERE member.member_kind = 'deposit_outflow'
        AND COALESCE((
          SELECT event.event_kind
            FROM loan_repayment_relation_events event
            JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
           WHERE event.settlement_group_id = group_row.settlement_group_id
             AND event_commit.commit_sequence <= ?
           ORDER BY event_commit.commit_sequence DESC,
                    encode(event.event_id, 'hex') DESC
           LIMIT 1
        ), 'withdrawn') NOT IN ('withdrawn', 'superseded')`,
    [cutoffSequence],
  );
  for (const row of loans)
    add(idText(row.transaction_id, "Loan repayment transaction"), { activeLoanRepayment: true });
  // A repayment matched one to one is a transfer_counterpart relation; its outflow endpoint is the deposit side.
  const exactLoans = await query<Row>(
    transaction,
    `SELECT CASE WHEN relation.from_direction = 'outflow' THEN relation.from_transaction_id
                 ELSE relation.to_transaction_id END AS transaction_id
       FROM transaction_relations relation
      WHERE relation.relation_kind = 'transfer_counterpart'
        AND 'outflow' IN (relation.from_direction, relation.to_direction)
        AND COALESCE((
          SELECT event.event_kind
            FROM loan_repayment_relation_events event
            JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
           WHERE event.relation_id = relation.relation_id
             AND event_commit.commit_sequence <= ?
           ORDER BY event_commit.commit_sequence DESC,
                    encode(event.event_id, 'hex') DESC
           LIMIT 1
        ), 'withdrawn') NOT IN ('withdrawn', 'superseded')`,
    [cutoffSequence],
  );
  for (const row of exactLoans)
    add(idText(row.transaction_id, "Loan repayment transaction"), { activeLoanRepayment: true });
  const figures = await readStatementFigures(transaction);
  for (const row of rows) {
    // A row whose Statement match the person rejected pays no figure (ADR 0172).
    if (rejections.get(row.transactionId)?.includes("statement-figure")) continue;
    const matching = figures.filter((figure) => paysFigure(row, figure));
    if (matching.length === 1) add(row.transactionId, { creditCardStatementFigure: matching[0]!.match });
  }
  return result;
}

const OWN_ACCOUNT_TRANSFER_WINDOW_DAYS = 3;

/** A posted deposit row as the own-account number match reads it. */
type DepositLeg = Readonly<{
  transactionId: string;
  accountId: string;
  direction: "inflow" | "outflow";
  amount: string;
  currency: string;
  effectiveOn: string;
  /** Another of the person's deposit accounts its note names in full. */
  named: Readonly<{ accountId: string; contractVersion: OwnAccountTransferMatch["contractVersion"] }> | null;
}>;

type OwnAccountTransfers = Readonly<{
  matches: ReadonlyMap<string, OwnAccountTransferMatch>;
  /** Rows whose match the refreshed ones can change, which the refresh re-derives with them. */
  partners: readonly string[];
}>;

/**
 * Own-account transfers proven by a complete account number in a deposit
 * row's note (ADR 0171). A row naming another of the person's uncovered
 * deposit accounts is a match. On the named account, a row at most 3 days
 * away with the same amount and currency and the opposite direction is a
 * candidate; it is the counterpart when it is the naming row's only candidate
 * and that naming row is the only one it is a candidate of.
 *
 * `refreshed` null reads every row. Otherwise it reads rows within four
 * windows of the refreshed ones, so each naming row within two windows sees
 * all its candidates and their other naming rows; those naming rows and their
 * candidates are the partners. A row whose counterpart match named a
 * refreshed row is a partner too, so it loses the match once that row no
 * longer chooses it.
 *
 * A row whose number match the person rejected names no account, and a row
 * with either own-account match rejected is no row's candidate (ADR 0172).
 */
async function ownAccountTransfers(
  transaction: PGliteTransaction,
  refreshed: Readonly<{ rows: readonly PGliteProjectionTransaction[]; ids: readonly Uint8Array[] }> | null,
  cutoffSequence: number,
  rejections: MatchEvidenceRejections,
): Promise<OwnAccountTransfers> {
  const dates = refreshed?.rows.filter((row) => DEPOSIT_STREAMS.has(row.stream)).map((row) => row.effectiveOn).sort();
  const span = dates === undefined ? null : dates.length === 0 ? undefined : { from: dates[0]!, to: dates.at(-1)! };
  // Only a deposit row names a counterpart. A refreshed id with no current row,
  // such as a withdrawn one, may have been one.
  const mayHaveNamed = refreshed !== null && ((dates?.length ?? 0) > 0 || refreshed.ids.length > refreshed.rows.length);
  const priorCounterparts = !mayHaveNamed ? [] : await query<Row>(
    transaction,
    `SELECT current.transaction_id
       FROM current_transaction_enrichment current
       JOIN enrichment_run_outputs output
         ON output.transaction_id = current.transaction_id AND output.field_name = 'kind'
        AND output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.value_text = 'transfer.internal'
        AND output.source_field = 'naming_transaction_id'
        AND output.source_value_text = ANY(?::text[])`,
    [refreshed.ids.map((id) => idText(id, "Refreshed transaction"))],
  );
  const partners = new Set(priorCounterparts.map((row) => idText(row.transaction_id, "Prior counterpart transaction")));
  if (span === undefined) return { matches: new Map(), partners: [...partners] };

  const accounts = await query<Row>(
    transaction,
    `SELECT account.account_id, account.account_no
       FROM financial_accounts account
       JOIN canonical_commits created ON created.commit_id = account.created_commit_id
      WHERE account.account_type = 'depository'
        AND account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
        AND created.commit_sequence <= ?
        AND ${COUNTED_ACCOUNT_SQL("account.account_id")}`,
    [cutoffSequence, await readPGliteCoveredAccountIds(transaction, cutoffSequence)],
  );
  const accountsByNumber = new Map<string, string[]>();
  for (const row of accounts) {
    const key = row.account_no == null ? null : accountNumberComparisonKey(String(row.account_no));
    if (key !== null) accountsByNumber.set(key, [...(accountsByNumber.get(key) ?? []), idText(row.account_id, "Owned deposit account")]);
  }
  const owned = new Set(accounts.map((row) => idText(row.account_id, "Owned deposit account")));
  const reach = 4 * OWN_ACCOUNT_TRANSFER_WINDOW_DAYS;
  const legRows = await query<Row>(
    transaction,
    `SELECT current_row.transaction_id, financial.account_id, revision.direction,
            revision.amount_coefficient, revision.amount_scale, revision.currency,
            revision.effective_on, revision.description,
            connection.integration_namespace, account.stream
       FROM current_transactions current_row
       JOIN canonical_commits revised ON revised.commit_id = current_row.revision_commit_id
       JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
       JOIN financial_transactions financial ON financial.transaction_id = current_row.transaction_id
       JOIN financial_accounts account ON account.account_id = financial.account_id
       JOIN source_connections connection ON connection.source_connection_id = account.source_connection_id
      WHERE account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
        AND revised.commit_sequence <= ?
        AND revision.posting_status = 'posted'
        AND revision.economic_status = 'normal'
        AND revision.administrative_state = 'active'
        ${span === null ? "" : `AND revision.effective_on BETWEEN to_char(?::date - ${reach}, 'YYYY-MM-DD') AND to_char(?::date + ${reach}, 'YYYY-MM-DD')`}`,
    span === null ? [cutoffSequence] : [cutoffSequence, span.from, span.to],
  );
  const legs = legRows.flatMap((row): DepositLeg[] => {
    const accountId = idText(row.account_id, "Deposit leg account");
    if (!owned.has(accountId)) return [];
    const reference = memoAccountReference(
      { integrationNamespace: String(row.integration_namespace), stream: String(row.stream) },
      row.description == null ? null : String(row.description),
    );
    const key = reference && accountNumberComparisonKey(reference.accountDigits);
    const namedIds = key ? accountsByNumber.get(key) : undefined;
    const transactionId = idText(row.transaction_id, "Deposit leg");
    const namedId = namedIds?.length === 1 && !rejections.get(transactionId)?.includes("account-number") ? namedIds[0]! : null;
    return [{
      transactionId,
      accountId,
      direction: String(row.direction) as "inflow" | "outflow",
      amount: exactAmountKey(String(row.amount_coefficient), Number(row.amount_scale)),
      currency: String(row.currency),
      effectiveOn: String(row.effective_on),
      named: reference && namedId !== null && namedId !== accountId
        ? { accountId: namedId, contractVersion: reference.contractVersion }
        : null,
    }];
  });
  const eligible = (leg: DepositLeg) => {
    const rejected = rejections.get(leg.transactionId) ?? [];
    return !rejected.includes("account-number") && !rejected.includes("account-number-counterpart");
  };
  const opposite = (left: DepositLeg, right: DepositLeg) =>
    left.direction !== right.direction &&
    left.amount === right.amount &&
    left.currency === right.currency &&
    dayGap(left.effectiveOn, right.effectiveOn) <= OWN_ACCOUNT_TRANSFER_WINDOW_DAYS;
  const naming = legs.filter((leg) => leg.named !== null);
  const byAccount = (rows: readonly DepositLeg[], accountOf: (leg: DepositLeg) => string) => {
    const grouped = new Map<string, DepositLeg[]>();
    for (const leg of rows) {
      const group = grouped.get(accountOf(leg));
      if (group) group.push(leg);
      else grouped.set(accountOf(leg), [leg]);
    }
    return grouped;
  };
  const legsByAccount = byAccount(legs, (leg) => leg.accountId);
  const namingByNamedAccount = byAccount(naming, (leg) => leg.named!.accountId);
  const candidatesOf = new Map(naming.map((leg) => [
    leg.transactionId,
    (legsByAccount.get(leg.named!.accountId) ?? []).filter((candidate) => eligible(candidate) && opposite(leg, candidate)),
  ]));
  const namersOf = (candidate: DepositLeg) =>
    (namingByNamedAccount.get(candidate.accountId) ?? []).filter((leg) => opposite(leg, candidate));

  const matches = new Map<string, OwnAccountTransferMatch>();
  for (const leg of naming)
    matches.set(leg.transactionId, { evidence: "own-account-number", namedAccountId: leg.named!.accountId, contractVersion: leg.named!.contractVersion });
  for (const leg of naming) {
    const candidates = candidatesOf.get(leg.transactionId)!;
    if (candidates.length !== 1 || matches.has(candidates[0]!.transactionId)) continue;
    const namers = namersOf(candidates[0]!);
    if (namers.length === 1)
      matches.set(candidates[0]!.transactionId, { evidence: "own-account-number-counterpart", namingTransactionId: leg.transactionId, contractVersion: leg.named!.contractVersion });
  }
  if (span !== null) {
    const near = (leg: DepositLeg) =>
      (leg.effectiveOn >= span.from || dayGap(leg.effectiveOn, span.from) <= 2 * OWN_ACCOUNT_TRANSFER_WINDOW_DAYS) &&
      (leg.effectiveOn <= span.to || dayGap(leg.effectiveOn, span.to) <= 2 * OWN_ACCOUNT_TRANSFER_WINDOW_DAYS);
    for (const leg of naming.filter(near)) {
      partners.add(leg.transactionId);
      for (const candidate of candidatesOf.get(leg.transactionId)!) partners.add(candidate.transactionId);
    }
  }
  return { matches, partners: [...partners] };
}

/**
 * Every row whose own-account match a rejection on `transactionId`, or its
 * withdrawal, can move (ADR 0172): the row and the partners a refresh of it
 * re-derives, read as if the row carried no rejection. A rejected row names
 * nothing and is no candidate, so that reading holds the rows of both sides
 * of the decision: the naming rows within reach, all their candidates, and
 * the rows whose counterpart match names the row.
 */
export async function readPGliteOwnAccountTransferPartners(
  transaction: PGliteTransaction,
  transactionId: string,
  cutoffSequence: number,
): Promise<readonly string[]> {
  const id = bytes(transactionId.replaceAll("-", ""), "Own-account transfer row");
  const rows = await readCurrentTransactions(transaction, [id]);
  const rejections = new Map(await readMatchEvidenceRejections(transaction, cutoffSequence));
  rejections.delete(transactionId);
  const { partners } = await ownAccountTransfers(transaction, { rows, ids: [id] }, cutoffSequence, rejections);
  return [...new Set([transactionId, ...partners])];
}

/**
 * Whether a deposit account a note can name in full (ADR 0171) is owned at
 * the cutoff but was not at the last projection: it was created since, or it
 * is an intermediary-source account a direct source no longer covers. Notes
 * naming it can lie anywhere in time, so the caller then re-derives every Kind.
 */
async function ownsNewNameableAccount(transaction: PGliteTransaction, cutoffSequence: number): Promise<boolean> {
  const last = await first<Row>(
    transaction,
    `SELECT projected.commit_sequence
       FROM current_projection_state state
       JOIN canonical_commits projected ON projected.commit_id = state.commit_id
      WHERE state.generation = 1`,
  );
  if (!last) return false;
  const lastSequence = Number(last.commit_sequence);
  const numbered = (await query<Row>(
    transaction,
    `SELECT encode(account.account_id, 'hex') AS account_id, account.account_no,
            connection.integration_namespace, created.commit_sequence
       FROM financial_accounts account
       JOIN source_connections connection ON connection.source_connection_id = account.source_connection_id
       JOIN canonical_commits created ON created.commit_id = account.created_commit_id
      WHERE account.account_type = 'depository'
        AND account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
        AND account.account_no IS NOT NULL
        AND created.commit_sequence <= ?`,
    [cutoffSequence],
  )).filter((row) => accountNumberComparisonKey(String(row.account_no)) !== null);
  const created = numbered.filter((row) => Number(row.commit_sequence) > lastSequence);
  // Only an intermediary-source account is ever covered, so only one can stop being covered.
  const coverable = numbered.filter((row) =>
    Number(row.commit_sequence) <= lastSequence && sourceInstitution(String(row.integration_namespace))?.kind === "intermediary");
  if (created.length === 0 && coverable.length === 0) return false;
  const coveredNow = new Set(await readPGliteCoveredAccountIds(transaction, cutoffSequence));
  if (created.some((row) => !coveredNow.has(String(row.account_id)))) return true;
  const uncovered = coverable.filter((row) => !coveredNow.has(String(row.account_id)));
  if (uncovered.length === 0) return false;
  const coveredBefore = new Set(await readPGliteCoveredAccountIds(transaction, lastSequence));
  return uncovered.some((row) => coveredBefore.has(String(row.account_id)));
}

async function refreshCurrentEnrichment(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
  refreshedRows: readonly PGliteProjectionTransaction[],
  refreshedIds: readonly Uint8Array[],
): Promise<PGliteCanonicalProjectionContext> {
  const refreshAll = context.refreshEnrichmentAll === true;
  const rejections = await readMatchEvidenceRejections(transaction, context.cutoffSequence);
  const transfers = await ownAccountTransfers(
    transaction,
    refreshAll ? null : { rows: refreshedRows, ids: refreshedIds },
    context.cutoffSequence,
    rejections,
  );
  const refreshedHex = new Set(refreshedIds.map((id) => Buffer.from(id).toString("hex")));
  const partnerIds = transfers.partners
    .map((id) => bytes(id.replaceAll("-", ""), "Own-account transfer partner"))
    .filter((id) => !refreshedHex.has(Buffer.from(id).toString("hex")));
  const rows = partnerIds.length === 0 ? refreshedRows : [...refreshedRows, ...await readCurrentTransactions(transaction, partnerIds)];
  const affected = [...refreshedIds, ...partnerIds];
  const prior = await query<Row>(
    transaction,
    `SELECT current.transaction_id, current.assertion_id, current.value_text, current.route_id, assertion.rule_lineage,
            output.source_field, output.source_value_text, output.provenance_json::jsonb ->> 'evidenceKind' AS evidence_kind
       FROM current_transaction_enrichment current
       JOIN assertions assertion ON assertion.assertion_id = current.assertion_id
       LEFT JOIN enrichment_run_outputs output
         ON output.transaction_id = current.transaction_id AND output.field_name = 'kind'
        AND output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.origin = 'derived'
        ${refreshAll ? "" : `AND current.transaction_id IN (${inList(affected)})`}`,
    refreshAll ? [] : affected,
  );
  const priorByTransaction = new Map(
    prior.map((row) => [idText(row.transaction_id, "Prior enrichment transaction"), row]),
  );
  const sourceKinds = await query<Row>(
    transaction,
    `SELECT DISTINCT ON (assertion.transaction_id)
            assertion.transaction_id, assertion.assertion_id
       FROM assertions assertion
       JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
      WHERE assertion.origin = 'source'
        AND assertion.field_name = 'kind'
        ${refreshAll ? "" : `AND assertion.transaction_id IN (${inList(affected)})`}
        AND created.commit_sequence <= ?
        AND EXISTS (
          SELECT 1 FROM assertion_provenance provenance
           WHERE provenance.assertion_id = assertion.assertion_id
             AND provenance.source_record_id IS NOT NULL
        )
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
      ORDER BY assertion.transaction_id, created.commit_sequence DESC,
               encode(assertion.assertion_id, 'hex') DESC`,
    refreshAll ? [context.cutoffSequence, context.cutoffSequence] : [
      ...affected,
      context.cutoffSequence,
      context.cutoffSequence,
    ],
  );
  const sourceKindIds = new Set(sourceKinds.map((row) => idText(row.transaction_id, "Source kind transaction")));
  const relations = await relationMap(transaction, rows, context.cutoffSequence, rejections);
  const matched = [...transfers.matches];
  for (const [id, ownAccountTransfer] of matched)
    if (ownAccountTransfer.evidence === "own-account-number") relations.set(id, { ...relations.get(id), ownAccountTransfer });
  // A counterpart takes the naming row's Kind, so only a naming row the match made transfer.internal has one.
  const rowById = new Map(rows.map((row) => [row.transactionId, row]));
  for (const [id, ownAccountTransfer] of matched) {
    if (ownAccountTransfer.evidence !== "own-account-number-counterpart") continue;
    const naming = rowById.get(ownAccountTransfer.namingTransactionId);
    if (naming && derivePGliteTransactionKind(naming, relations.get(naming.transactionId))?.evidenceKind === "own-account-number")
      relations.set(id, { ...relations.get(id), ownAccountTransfer });
  }
  const derived = rows.flatMap((row) => {
    if (sourceKindIds.has(row.transactionId)) return [];
    const kind = derivePGliteTransactionKind(row, relations.get(row.transactionId));
    return kind ? [{ row, kind, previous: priorByTransaction.get(row.transactionId) }] : [];
  });
  // With no current Kind to withdraw, an unsupported output only records what the
  // producer read, so it is written again only when that changes.
  const unsupportedIds = derived
    .filter(({ kind, previous }) => kind.outputState === "unsupported" && !previous)
    .map(({ row }) => Uint8Array.from(Buffer.from(row.transactionId.replaceAll("-", ""), "hex")));
  const lastOutputs = unsupportedIds.length === 0 ? [] : await query<Row>(
    transaction,
    `SELECT DISTINCT ON (output.transaction_id)
            output.transaction_id, output.output_state, output.route_id,
            output.source_record_id, output.source_field, output.source_value_text,
            run.producer_version, run.rule_lineage
       FROM enrichment_run_outputs output
       JOIN enrichment_runs run ON run.run_id = output.run_id
       JOIN canonical_commits written ON written.commit_id = output.commit_id
      WHERE output.field_name = 'kind' AND output.transaction_id IN (${inList(unsupportedIds)})
        AND written.commit_sequence <= ?
      ORDER BY output.transaction_id, written.commit_sequence DESC, encode(output.output_id, 'hex') DESC`,
    [...unsupportedIds, context.cutoffSequence],
  );
  const lastOutputByTransaction = new Map(
    lastOutputs.map((row) => [idText(row.transaction_id, "Last enrichment output transaction"), row]),
  );
  const pending = derived.filter(({ row, kind, previous }) => {
    if (kind.outputState === "unsupported") {
      if (previous) return true;
      const last = lastOutputByTransaction.get(row.transactionId);
      return !(
        last &&
        String(last.output_state) === "unsupported" &&
        String(last.route_id) === kind.routeId &&
        last.source_record_id != null &&
        idText(last.source_record_id, "Last enrichment output source record") === row.sourceRecordId &&
        String(last.source_field) === kind.sourceField &&
        String(last.source_value_text) === kind.sourceValue &&
        String(last.producer_version) === kind.producerVersion &&
        String(last.rule_lineage) === kind.ruleLineage
      );
    }
    // The evidence is compared too: a Kind kept on new evidence, such as another
    // Statement figure or another naming row, records that evidence.
    return !(
      previous &&
      String(previous.value_text) === kind.value &&
      String(previous.route_id) === kind.routeId &&
      String(previous.rule_lineage) === kind.ruleLineage &&
      previous.evidence_kind === kind.evidenceKind &&
      previous.source_field === kind.sourceField &&
      previous.source_value_text === kind.sourceValue
    );
  });

  let projectionContext = context;
  const projectionCommit = async () => {
    if (projectionContext === context) {
      const created = await createProjectionCommit(transaction);
      projectionContext = { ...context, commitId: created.id, cutoffSequence: created.sequence };
    }
    return projectionContext;
  };
  if (pending.length > 0) await projectionCommit();

  await writeDerivedOutputs(transaction, projectionContext.commitId, "kind", pending.map(({ row, kind, previous }) => ({
    row,
    previous,
    output: { ...kind, value: kind.outputState === "unsupported" ? null : kind.value },
  })));
  await selectCurrentEnrichment(transaction, projectionContext, refreshAll, affected);

  // A Kind-derived category reads the Kind just selected, so it follows that selection (ADR 0141).
  const categories = await kindCategoryWrites(transaction, projectionContext.cutoffSequence, rows, refreshAll, affected);
  if (categories.length > 0) {
    const categoryContext = await projectionCommit();
    await writeDerivedOutputs(transaction, categoryContext.commitId, "category", categories);
    await selectCurrentEnrichment(transaction, categoryContext, refreshAll, affected, "category");
  }
  return projectionContext;
}

/** One derived output; a null value records it as unsupported, which withdraws `previous`. */
type DerivedOutput = Readonly<{
  value: string | null;
  evidenceKind: string;
  sourceField: string;
  sourceValue: string;
  contractVersion: string;
  producerId: string;
  producerVersion: string;
  ruleLineage: string;
  routeId: string;
  /** The assertion the output was read from, when another assertion is its evidence. */
  evidenceAssertionId?: string;
}>;

type DerivedWrite = Readonly<{ row: PGliteProjectionTransaction; output: DerivedOutput; previous: Row | undefined }>;

/**
 * Records each output in an enrichment run with its assertion, provenance and
 * transitions, superseding or withdrawing the transaction's previous one.
 */
async function writeDerivedOutputs(
  transaction: PGliteTransaction,
  commitId: Uint8Array,
  field: "kind" | "category",
  items: readonly DerivedWrite[],
): Promise<void> {
  const groups = new Map<string, DerivedWrite[]>();
  for (const item of items) {
    const key = [item.output.producerId, item.output.producerVersion, item.row.integrationNamespace, item.row.stream, item.row.sourceConnectionKey, item.row.identityEpoch].join("\u0000");
    const existing = groups.get(key);
    if (existing) existing.push(item);
    else groups.set(key, [item]);
  }
  for (const group of groups.values()) {
    const firstItem = group[0]!;
    const runId = uuidBytes();
    await query(
      transaction,
      `INSERT INTO enrichment_runs(
         run_id, source_connection_id, identity_epoch_id, stream,
         producer_id, producer_version, origin, rule_lineage, observed_at,
         commit_id, status, complete_scope
       )
       SELECT ?, account.source_connection_id, account.identity_epoch_id, ?, ?, ?, 'derived', ?, capture.observed_at, ?, 'complete', 1
         FROM financial_transactions financial
         JOIN financial_accounts account ON account.account_id = financial.account_id
         JOIN source_captures capture ON capture.capture_id = (
           SELECT revision.capture_id FROM transaction_revisions revision
            WHERE revision.transaction_id = financial.transaction_id
            ORDER BY revision.revision_number DESC LIMIT 1
         )
        WHERE financial.transaction_id = ?
        LIMIT 1`,
      [
        runId,
        firstItem.row.stream,
        firstItem.output.producerId,
        firstItem.output.producerVersion,
        firstItem.output.ruleLineage,
        commitId,
        Uint8Array.from(Buffer.from(firstItem.row.transactionId.replaceAll("-", ""), "hex")),
      ],
    );
    for (const item of group) {
      const { output } = item;
      const transactionId = Uint8Array.from(Buffer.from(item.row.transactionId.replaceAll("-", ""), "hex"));
      const sourceRecordId = Uint8Array.from(Buffer.from(item.row.sourceRecordId.replaceAll("-", ""), "hex"));
      const provenance = json({
        evidenceKind: output.evidenceKind,
        sourceRecordId: item.row.sourceRecordId,
        sourceField: output.sourceField,
        sourceValue: output.sourceValue,
        contractVersion: output.contractVersion,
        ...(output.evidenceAssertionId === undefined ? {} : { evidenceAssertionId: output.evidenceAssertionId }),
      });
      const previousAssertion = item.previous ? bytes(item.previous.assertion_id, "Prior enrichment assertion") : null;
      const previousRun = previousAssertion === null ? undefined : await first<{ enrichment_run_id: unknown }>(
        transaction,
        `SELECT enrichment_run_id FROM assertion_provenance
           WHERE assertion_id = ? AND enrichment_run_id IS NOT NULL
           ORDER BY commit_id DESC LIMIT 1`,
        [previousAssertion],
      );
      const retire = async (eventKind: "superseded" | "withdrawn") => {
        if (!previousAssertion || !previousRun?.enrichment_run_id) return;
        await query(
          transaction,
          `INSERT INTO assertion_transitions(
             event_id, assertion_id, transaction_id, field_name, capture_id,
             scope_id, run_id, enrichment_run_id, coordinate_id, user_id,
             commit_id, event_kind
           ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL, ?, ?)`,
          [uuidBytes(), previousAssertion, transactionId, field, runId, commitId, eventKind],
        );
      };
      if (output.value === null) {
        await query(
          transaction,
          `INSERT INTO enrichment_run_outputs(
             output_id, run_id, transaction_id, field_name, output_state, origin,
             value_text, confidence_basis_points, route_id, source_record_id,
             source_field, source_value_text, provenance_json, assertion_id, commit_id
           ) VALUES (?, ?, ?, ?, 'unsupported', NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, ?)`,
          [uuidBytes(), runId, transactionId, field, output.routeId, sourceRecordId, output.sourceField, output.sourceValue, provenance, commitId],
        );
        await retire("withdrawn");
        continue;
      }
      const assertionId = uuidBytes();
      await query(
        transaction,
        `INSERT INTO assertions(
           assertion_id, transaction_id, field_name, target_kind, origin,
           producer_id, rule_lineage, revision_id, value_text, created_commit_id
         ) VALUES (?, ?, ?, 'transaction', 'derived', ?, ?, NULL, ?, ?)`,
        [assertionId, transactionId, field, output.producerId, output.ruleLineage, output.value, commitId],
      );
      await query(
        transaction,
        `INSERT INTO enrichment_run_outputs(
           output_id, run_id, transaction_id, field_name, output_state, origin,
           value_text, confidence_basis_points, route_id, source_record_id,
           source_field, source_value_text, provenance_json, assertion_id, commit_id
         ) VALUES (?, ?, ?, ?, 'supported', 'derived', ?, 10000, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidBytes(), runId, transactionId, field, output.value, output.routeId, null, output.sourceField, output.sourceValue, provenance, assertionId, commitId],
      );
      await query(
        transaction,
        `INSERT INTO assertion_provenance(
           assertion_id, source_record_id, run_id, enrichment_run_id, coordinate_id, commit_id
         ) VALUES (?, NULL, NULL, ?, NULL, ?)`,
        [assertionId, runId, commitId],
      );
      await query(
        transaction,
        `INSERT INTO assertion_transitions(
           event_id, assertion_id, transaction_id, field_name, capture_id,
           scope_id, run_id, enrichment_run_id, coordinate_id, user_id,
           commit_id, event_kind
         ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL, ?, 'observed')`,
        [uuidBytes(), assertionId, transactionId, field, runId, commitId],
      );
      await query(
        transaction,
        `INSERT INTO enrichment_taxonomy_assertion_values(
           assertion_id, field_name, taxonomy_id, taxonomy_version,
           taxonomy_dimension, taxonomy_code, route_id, run_id,
           source_record_id, provenance_json
         ) VALUES (?, ?, 'transaction-taxonomy', 'v1', ?, ?, ?, ?, ?, ?)`,
        [assertionId, field, field, output.value, output.routeId, runId, null, provenance],
      );
      await retire("superseded");
    }
  }
}

/**
 * The Kind-derived category changes the selected Kinds call for: a new
 * category where the Kind decides one and the active one differs, and a
 * withdrawal where the Kind no longer decides one.
 */
async function kindCategoryWrites(
  transaction: PGliteTransaction,
  cutoffSequence: number,
  rows: readonly PGliteProjectionTransaction[],
  refreshAll: boolean,
  affected: readonly Uint8Array[],
): Promise<DerivedWrite[]> {
  if (!refreshAll && affected.length === 0) return [];
  const kinds = await query<Row>(
    transaction,
    `SELECT transaction_id, assertion_id, taxonomy_code FROM current_transaction_enrichment
      WHERE field_name = 'kind' ${refreshAll ? "" : `AND transaction_id IN (${inList(affected)})`}`,
    refreshAll ? [] : affected,
  );
  const prior = await query<Row>(
    transaction,
    `SELECT DISTINCT ON (assertion.transaction_id)
            assertion.transaction_id, assertion.assertion_id, assertion.value_text,
            assertion.rule_lineage, output.route_id, output.source_value_text
       FROM assertions assertion
       JOIN canonical_commits created ON created.commit_id = assertion.created_commit_id
       JOIN enrichment_run_outputs output ON output.assertion_id = assertion.assertion_id
      WHERE assertion.producer_id = ?
        AND assertion.field_name = 'category'
        AND assertion.target_kind = 'transaction'
        ${refreshAll ? "" : `AND assertion.transaction_id IN (${inList(affected)})`}
        AND created.commit_sequence <= ?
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
      ORDER BY assertion.transaction_id, created.commit_sequence DESC,
               encode(assertion.assertion_id, 'hex') DESC`,
    [KIND_CATEGORY_ENRICHMENT_PRODUCER_ID, ...(refreshAll ? [] : affected), cutoffSequence, cutoffSequence],
  );
  const kindOf = new Map(kinds.map((row) => [idText(row.transaction_id, "Kind transaction"), row]));
  const priorOf = new Map(prior.map((row) => [idText(row.transaction_id, "Prior category transaction"), row]));
  return rows.flatMap((row): DerivedWrite[] => {
    const kind = kindOf.get(row.transactionId);
    const kindCode = kind?.taxonomy_code == null ? null : String(kind.taxonomy_code);
    const category = derivePGliteKindCategory(kindCode);
    const previous = priorOf.get(row.transactionId);
    if (category) {
      if (
        previous &&
        String(previous.value_text) === category.value &&
        String(previous.route_id) === category.routeId &&
        String(previous.rule_lineage) === category.ruleLineage &&
        String(previous.source_value_text) === category.sourceValue
      )
        return [];
      return [{ row, previous, output: { ...category, evidenceAssertionId: idText(kind!.assertion_id, "Kind assertion") } }];
    }
    if (!previous) return [];
    return [{
      row,
      previous,
      output: {
        value: null,
        evidenceKind: KIND_CATEGORY_ENRICHMENT_EVIDENCE_KIND,
        sourceField: "kind",
        sourceValue: kindCode ?? "",
        contractVersion: KIND_CATEGORY_ENRICHMENT_CONTRACT_VERSION,
        producerId: KIND_CATEGORY_ENRICHMENT_PRODUCER_ID,
        producerVersion: KIND_CATEGORY_ENRICHMENT_PRODUCER_VERSION,
        ruleLineage: String(previous.rule_lineage),
        routeId: KIND_CATEGORY_ENRICHMENT_ROUTE_ID,
      },
    }];
  });
}

/**
 * Selects each transaction's current enrichment from its eligible assertions:
 * a source one first, then the latest. `field` limits it to one field.
 */
async function selectCurrentEnrichment(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
  refreshAll: boolean,
  affected: readonly Uint8Array[],
  field?: "category",
): Promise<void> {
  const cutoff = context.cutoffSequence;
  const scope = [
    ...(field === undefined ? [] : ["target.field_name = ?"]),
    ...(refreshAll ? [] : [`target.transaction_id IN (${inList(affected)})`]),
  ];
  await writeProjectedRows(transaction, {
    table: "current_transaction_enrichment",
    keys: ["transaction_id", "field_name"],
    values: [
      "assertion_id", "value_text", "origin", "producer_id", "producer_version", "route_id",
      "taxonomy_id", "taxonomy_version", "taxonomy_dimension", "taxonomy_code",
    ],
    stamps: ["projection_commit_id"],
    scope: scope.length === 0 ? "TRUE" : scope.join(" AND "),
    scopeParams: [...(field === undefined ? [] : [field]), ...(refreshAll ? [] : affected)],
    source: `WITH eligible AS (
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
          ${refreshAll ? "" : `AND assertion.transaction_id IN (${inList(affected)})`}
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
             taxonomy_dimension, COALESCE(taxonomy_code, value_text) AS taxonomy_code,
             ?::bytea AS projection_commit_id
        FROM eligible
       WHERE rank = 1`,
    sourceParams: [
      ...(field === undefined ? [] : [field]),
      cutoff,
      ...(refreshAll ? [] : affected),
      cutoff,
      cutoff,
      cutoff,
      context.commitId,
    ],
  });
}

/** The append-only tables the projection joins; their statistics decide its plans. */
const PLANNER_STATISTICS_TABLES = [
  "canonical_commits",
  "transaction_revisions",
  "assertions",
  "assertion_transitions",
  "enrichment_run_outputs",
  "enrichment_runs",
  "enrichment_taxonomy_assertion_values",
  "automatic_enrichment_authority_routes",
] as const;

/**
 * Imports append lifecycle and enrichment history in bursts, and stale
 * estimates can turn the projection's joins into minutes of nested-loop scans.
 * PGlite runs no autovacuum, so the refresh analyzes these tables itself, in
 * the owning transaction and before it plans. This changes optimizer metadata,
 * not canonical facts.
 *
 * A table is analyzed once it has grown a tenth past the size its statistics
 * describe. Analyzing all of them on every refresh costs seconds on a large
 * store, even for a commit that appends nothing. Statistics may then lag a
 * table by up to a tenth of its pages.
 *
 * A table with no statistics is analyzed whatever its size: a rollback keeps
 * the page count that ANALYZE recorded and discards the statistics it wrote.
 */
async function refreshPlannerStatistics(transaction: PGliteTransaction): Promise<void> {
  const stale = await query<{ table_name: string }>(
    transaction,
    `SELECT oid::regclass::text AS table_name
       FROM pg_class
      WHERE oid = ANY(?::regclass[])
        AND pg_relation_size(oid) > 0
        AND (pg_relation_size(oid) / current_setting('block_size')::int > relpages * 1.1
             OR NOT EXISTS (SELECT 1 FROM pg_statistic statistic WHERE statistic.starelid = pg_class.oid))`,
    [PLANNER_STATISTICS_TABLES],
  );
  if (stale.length > 0) await query(transaction, `ANALYZE ${stale.map((row) => row.table_name).join(", ")}`);
}

/**
 * Rebuilds the authoritative current transaction and enrichment rows in the
 * caller-owned PGlite transaction.  The immutable source spine remains the
 * selector; this routine only refreshes read accelerators and can therefore
 * safely be retried or rolled back with its source commit.
 */
export async function refreshPGliteCurrentProjectionInTransaction(
  transaction: PGliteTransaction,
  context: PGliteCanonicalProjectionContext,
): Promise<void> {
  if (!Number.isSafeInteger(context.cutoffSequence) || context.cutoffSequence < 0)
    throw new Error("PGlite projection cutoff must be a non-negative safe integer.");
  await refreshPlannerStatistics(transaction);
  const generationId = await ensureActiveGeneration(transaction, context);
  const affected = await resolveAffectedTransactionIds(transaction, context);
  const affectedAccounts = await resolveAffectedAccountIds(transaction, context, affected);
  await refreshCurrentTransactions(transaction, context, affected);
  await refreshCurrentFields(transaction, context, affected);
  await syncGenerationTransactions(transaction, generationId, affected, context.commitId);
  await refreshCurrentAccountsAndBalances(transaction, generationId, context, affectedAccounts);
  const refreshEnrichmentAll = context.refreshEnrichmentAll === true ||
    await ownsNewNameableAccount(transaction, context.cutoffSequence);
  const current = await readCurrentTransactions(transaction, refreshEnrichmentAll ? undefined : affected);
  const projectionContext = await refreshCurrentEnrichment(
    transaction,
    { ...context, refreshEnrichmentAll, affectedTransactionIds: affected },
    current,
    affected,
  );
  await updateGenerationKnowledge(transaction, generationId, projectionContext);
  await query(
    transaction,
    `INSERT INTO current_projection_state(generation, commit_id)
     VALUES (1, ?)
     ON CONFLICT (generation) DO UPDATE SET commit_id = EXCLUDED.commit_id`,
    [projectionContext.commitId],
  );
}

/** A Statement figure as a refresh reads it: its amount as a decimal lexeme, its currency and its window. */
export type StatementFigureWindow = Readonly<{ from: string; dueDate: string; currency: string; amount: string }>;

/**
 * Re-derives the Kinds of the deposit outflows that the given Statement
 * figures, added, changed or removed outside a canonical commit, could match or
 * stop matching: the same amount and currency, dated inside the figure's window
 * (ADR 0171). Like a Kind rederivation, the refresh is cut off at the latest
 * commit, and it commits only when a Kind changes.
 */
export async function refreshPGliteStatementFigureKinds(
  transaction: PGliteTransaction,
  figures: readonly StatementFigureWindow[],
): Promise<void> {
  if (figures.length === 0) return;
  const latest = await first<Row>(
    transaction,
    "SELECT commit_id, commit_sequence FROM canonical_commits ORDER BY commit_sequence DESC LIMIT 1",
  );
  const projected = await first<Row>(transaction, "SELECT 1 FROM active_projection_generation WHERE singleton_id = 1");
  if (!latest || !projected) return;
  const windows = figures.map((figure) => ({ ...figure, amount: decimalAmountKey(figure.amount) }));
  const span = { from: windows.map((window) => window.from).sort()[0]!, to: windows.map((window) => window.dueDate).sort().at(-1)! };
  const outflows = await query<Row>(
    transaction,
    `SELECT current_row.transaction_id, account.stream, revision.direction, revision.currency,
            revision.effective_on, revision.amount_coefficient, revision.amount_scale
       FROM current_transactions current_row
       JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
       JOIN financial_transactions financial ON financial.transaction_id = current_row.transaction_id
       JOIN financial_accounts account ON account.account_id = financial.account_id
      WHERE account.stream IN ('domestic-deposit', 'foreign-currency-deposit')
        AND revision.direction = 'outflow'
        AND revision.effective_on BETWEEN ? AND ?`,
    [span.from, span.to],
  );
  const affected = outflows
    .filter((row) => windows.some((window) => paysFigure({
      stream: String(row.stream),
      direction: "outflow",
      currency: String(row.currency),
      effectiveOn: String(row.effective_on),
      amountCoefficient: String(row.amount_coefficient),
      amountScale: Number(row.amount_scale),
    }, window)))
    .map((row) => bytes(row.transaction_id, "Statement figure outflow"));
  if (affected.length === 0) return;
  await refreshPGliteCurrentProjectionInTransaction(transaction, {
    commitId: bytes(latest.commit_id, "Latest commit"),
    cutoffSequence: Number(latest.commit_sequence),
    transactionIds: affected,
  });
}

export function createPGliteCanonicalProjectionHook(): PGliteCanonicalProjectionHook {
  return refreshPGliteCurrentProjectionInTransaction;
}
