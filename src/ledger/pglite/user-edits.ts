import { pgliteQuery } from "./spending-sql.ts";
import type { PGliteTransaction } from "./transaction.ts";

const LATEST_FIRST = "event_commit.commit_sequence DESC, encode(event.event_id, 'hex') DESC";

/**
 * A split category or a transfer decision is named by its own id, so it equals no
 * other. A revoked decision still stands: its pair is not linked again by itself.
 */
const ASSERTION_EDITS = `
  SELECT assertion.transaction_id,
         concat_ws('|', assertion.field_name, COALESCE(encode(split.allocation_set_id, 'hex'), assertion.value_text)) AS content,
         COALESCE((SELECT event.event_kind
                     FROM assertion_transitions event
                     JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
                    WHERE event.assertion_id = assertion.assertion_id
                    ORDER BY ${LATEST_FIRST} LIMIT 1), 'observed') NOT IN ('withdrawn', 'superseded') AS stands
    FROM asked
    JOIN assertions assertion ON assertion.transaction_id = asked.transaction_id AND assertion.origin = 'user'
    LEFT JOIN category_allocation_sets split ON split.assertion_id = assertion.assertion_id`;

const INVOICE_DECISIONS = `
  SELECT event.transaction_id, concat_ws('|', 'invoice', encode(event.invoice_id, 'hex'), event.event_kind), TRUE
    FROM spending_dedup_decision_events event
   WHERE event.decision_origin = 'user'`;

const TRANSFER_DECISIONS = `
  SELECT side.transaction_id, concat_ws('|', 'transfer', encode(event.event_id, 'hex')), TRUE
    FROM cash_flow_transfer_decision_events event
    JOIN LATERAL (VALUES (event.outflow_transaction_id), (event.inflow_transaction_id)) side(transaction_id) ON TRUE`;

const MATCH_REJECTIONS = `
  SELECT latest.transaction_id, concat_ws('|', 'match', latest.match_kind), latest.event_kind = 'rejected'
    FROM (SELECT DISTINCT ON (event.transaction_id, event.match_kind) event.transaction_id, event.match_kind, event.event_kind
            FROM kind_evidence_rejection_events event
            JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
           ORDER BY event.transaction_id, event.match_kind, ${LATEST_FIRST}) latest`;

/**
 * What the person made of each transaction, as one text: their notes, tags and
 * categories, their decisions on its invoice links and transfers, and the
 * matches they rejected. Equal texts are equal edits. The text is null when they
 * cleared or took back every one. A transaction they never edited is absent.
 */
export async function readUserEdits(
  transaction: PGliteTransaction,
  transactionIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  if (transactionIds.length === 0) return new Map();
  // Only an App store has the transfer decisions and the match rejections.
  const [has] = (await pgliteQuery<{ transfers: boolean; rejections: boolean }>(
    transaction,
    `SELECT to_regclass('cash_flow_transfer_decision_events') IS NOT NULL AS transfers,
            to_regclass('kind_evidence_rejection_events') IS NOT NULL AS rejections`,
  )).rows;
  const sources = [ASSERTION_EDITS, INVOICE_DECISIONS, ...has!.transfers ? [TRANSFER_DECISIONS] : [], ...has!.rejections ? [MATCH_REJECTIONS] : []];
  const { rows } = await pgliteQuery<{ transaction_id: string; edits: string | null }>(
    transaction,
    `WITH asked AS (SELECT decode(replace(id, '-', ''), 'hex') AS transaction_id FROM jsonb_array_elements_text(?::jsonb) AS id)
     SELECT encode(edit.transaction_id, 'hex')::uuid::text AS transaction_id,
            string_agg(edit.content, E'\\n' ORDER BY edit.content) FILTER (WHERE edit.stands) AS edits
       FROM (${sources.join("\n  UNION ALL\n")}) edit
      WHERE edit.transaction_id IN (SELECT transaction_id FROM asked)
      GROUP BY edit.transaction_id`,
    [JSON.stringify(transactionIds)],
  );
  return new Map(rows.map((row) => [row.transaction_id, row.edits]));
}
