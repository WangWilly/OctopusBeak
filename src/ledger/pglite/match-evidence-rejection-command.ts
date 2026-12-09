import { randomUUID } from "node:crypto";
import { insertPGliteCanonicalCommit } from "./canonical-commit.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { isMatchKind, matchKindOfEvidence, readMatchEvidenceRejections, type MatchKind } from "./match-evidence-rejection.ts";
import { readPGliteOwnAccountTransferPartners, refreshPGliteCurrentProjectionInTransaction } from "./projection.ts";
import { bytes, idString, pgliteQuery } from "./spending-sql.ts";
import type { PGliteTransaction } from "./transaction.ts";

export type MatchEvidenceDecision = Readonly<{
  decision: "reject" | "withdraw";
  transactionId: string;
  matchKind: MatchKind;
}>;

const LOCAL_USER_ID = "local-user";

/**
 * Refuse a decision that would change nothing (ADR 0172): a rejection of a
 * match that is not the current evidence of the transaction's Kind, such as a
 * bank label, and a withdrawal of a match that is not rejected.
 */
export async function admitPGliteMatchEvidenceDecision(transaction: PGliteTransaction, input: MatchEvidenceDecision): Promise<void> {
  if (!isMatchKind(input.matchKind)) throw new TypeError("A Match evidence rejection names a Statement figure or own-account match.");
  const id = idString(bytes(input.transactionId, "Transaction identity"));
  if ((await pgliteQuery(transaction, "SELECT 1 FROM current_transactions WHERE transaction_id = ?", [bytes(id, "Transaction identity")])).rows.length === 0)
    throw new Error("The transaction is not a current canonical transaction.");
  if (input.decision === "withdraw") {
    const rejected = (await readMatchEvidenceRejections(transaction, await readKnowledgePoint(transaction), [id])).get(id) ?? [];
    if (!rejected.includes(input.matchKind)) throw new Error("Only a current Match evidence rejection can be withdrawn.");
    return;
  }
  const evidence = await pgliteQuery<{ evidence_kind: string | null }>(transaction,
    `SELECT output.provenance_json::jsonb ->> 'evidenceKind' AS evidence_kind
       FROM current_transaction_enrichment current
       JOIN enrichment_run_outputs output
         ON output.transaction_id = current.transaction_id AND output.field_name = 'kind'
        AND output.assertion_id = current.assertion_id
      WHERE current.field_name = 'kind' AND current.transaction_id = ?`,
    [bytes(id, "Transaction identity")]);
  if (matchKindOfEvidence(evidence.rows[0]?.evidence_kind ?? null) !== input.matchKind)
    throw new Error("Only the match that proves the transaction's current Kind can be rejected.");
}

/**
 * The transactions whose Kind a decision can move, which Spending reads
 * before and after it: the transaction alone for a Statement match, and for
 * an own-account match every row whose own-account match it can change.
 */
export async function pgliteMatchEvidenceSubject(transaction: PGliteTransaction, input: MatchEvidenceDecision): Promise<readonly string[]> {
  const id = idString(bytes(input.transactionId, "Transaction identity"));
  if (input.matchKind === "statement-figure") return [id];
  return readPGliteOwnAccountTransferPartners(transaction, id, await readKnowledgePoint(transaction));
}

/**
 * Record an admitted decision as one `user_assertion` commit and re-derive the
 * transaction's Kind at it. Its own-account partners, the counterpart a
 * number match chose or the naming row a counterpart follows, are re-derived
 * with it by the projection.
 */
export async function writePGliteMatchEvidenceDecision(transaction: PGliteTransaction, input: MatchEvidenceDecision): Promise<void> {
  const commit = await insertPGliteCanonicalCommit(transaction, {
    kind: "user_assertion",
    authorityRoute: "user/local",
    time: { kind: "wall-clock" },
  });
  const transactionId = bytes(input.transactionId, "Transaction identity");
  await pgliteQuery(transaction,
    `INSERT INTO kind_evidence_rejection_events(event_id, transaction_id, match_kind, event_kind, user_id, commit_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex")),
      transactionId,
      input.matchKind,
      input.decision === "reject" ? "rejected" : "withdrawn",
      LOCAL_USER_ID,
      commit.id,
    ]);
  await refreshPGliteCurrentProjectionInTransaction(transaction, {
    commitId: commit.id,
    cutoffSequence: commit.sequence,
    transactionIds: [transactionId],
  });
}
