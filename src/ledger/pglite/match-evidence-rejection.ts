import {
  OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND,
  OWN_ACCOUNT_NUMBER_EVIDENCE_KIND,
} from "../canonical/transaction-taxonomy.ts";
import { STATEMENT_FIGURE_EVIDENCE } from "./enrichment.ts";
import { applyOperationalMigrations } from "./operational-migrations.ts";
import { byChunk, idString, pgliteQuery, type PGliteSpendingReader } from "./spending-sql.ts";
import type { PGliteStore } from "./transaction.ts";

/**
 * The matches a person may reject on one transaction (ADR 0172): a Statement
 * figure match, an own-account number match, and the counterpart such a
 * number match chose. A bank label and every relation are not matches.
 */
export const MATCH_KINDS = ["statement-figure", "account-number", "account-number-counterpart"] as const;
export type MatchKind = (typeof MATCH_KINDS)[number];

/** The match each stored Kind evidence kind records. */
const MATCH_KIND_OF_EVIDENCE: ReadonlyMap<string, MatchKind> = new Map([
  [STATEMENT_FIGURE_EVIDENCE.canonical.evidenceKind, "statement-figure"],
  [STATEMENT_FIGURE_EVIDENCE.preview.evidenceKind, "statement-figure"],
  [OWN_ACCOUNT_NUMBER_EVIDENCE_KIND, "account-number"],
  [OWN_ACCOUNT_NUMBER_COUNTERPART_EVIDENCE_KIND, "account-number-counterpart"],
]);

/** The match a Kind's stored evidence kind records, or null for evidence that is no match. */
export function matchKindOfEvidence(evidenceKind: string | null): MatchKind | null {
  return evidenceKind === null ? null : MATCH_KIND_OF_EVIDENCE.get(evidenceKind) ?? null;
}

export function isMatchKind(value: unknown): value is MatchKind {
  return MATCH_KINDS.includes(value as MatchKind);
}

/**
 * Match evidence rejections (ADR 0172), each a `user_assertion` commit: an
 * append-only history per transaction and match, whose latest event at a
 * cutoff decides whether the match applies. They reference canonical
 * transactions and change none, so a Canonical Reset empties them with the
 * facts they point at.
 */
export const PGLITE_MATCH_EVIDENCE_REJECTION_SQL = String.raw`
CREATE TABLE kind_evidence_rejection_events (
  event_id BYTEA PRIMARY KEY CHECK(length(event_id) = 16),
  transaction_id BYTEA NOT NULL REFERENCES financial_transactions(transaction_id),
  match_kind TEXT NOT NULL CHECK(match_kind IN ('statement-figure', 'account-number', 'account-number-counterpart')),
  event_kind TEXT NOT NULL CHECK(event_kind IN ('rejected', 'withdrawn')),
  user_id TEXT NOT NULL,
  commit_id BYTEA NOT NULL REFERENCES canonical_commits(commit_id)
);
CREATE INDEX kind_evidence_rejection_events_match
  ON kind_evidence_rejection_events(transaction_id, match_kind);
CREATE OR REPLACE FUNCTION kind_evidence_rejection_events_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND canonical_purge_delete_allowed() <> 0 THEN RETURN OLD; END IF;
  RAISE EXCEPTION '%', 'Match evidence rejections are append-only';
END
$$;
CREATE TRIGGER kind_evidence_rejection_events_append_only
  BEFORE UPDATE OR DELETE ON kind_evidence_rejection_events
  FOR EACH ROW EXECUTE FUNCTION kind_evidence_rejection_events_append_only();
`;

export const MATCH_EVIDENCE_REJECTION_TABLES = ["kind_evidence_rejection_events"] as const;

const MATCH_EVIDENCE_REJECTION_MIGRATIONS = [{ id: "kind-evidence-rejections-v1", sql: PGLITE_MATCH_EVIDENCE_REJECTION_SQL }] as const;

export function applyPgliteMatchEvidenceRejectionSchema(store: PGliteStore): Promise<void> {
  return applyOperationalMigrations(store, "Match evidence rejections", MATCH_EVIDENCE_REJECTION_MIGRATIONS, MATCH_EVIDENCE_REJECTION_TABLES);
}

/** Each transaction's rejected matches, by transaction id. */
export type MatchEvidenceRejections = ReadonlyMap<string, readonly MatchKind[]>;

const LATEST_EVENTS = (filter: string) => `
  SELECT latest.transaction_id, latest.match_kind FROM (
    SELECT DISTINCT ON (event.transaction_id, event.match_kind)
           event.transaction_id, event.match_kind, event.event_kind
      FROM kind_evidence_rejection_events event
      JOIN canonical_commits event_commit ON event_commit.commit_id = event.commit_id
     WHERE event_commit.commit_sequence <= ? ${filter}
     ORDER BY event.transaction_id, event.match_kind,
              event_commit.commit_sequence DESC, encode(event.event_id, 'hex') DESC
  ) latest
  WHERE latest.event_kind = 'rejected'`;

/**
 * The matches rejected at `cutoffSequence`: a transaction's match is rejected
 * when its latest event then is a rejection. `transactionIds` narrows the
 * read; omitted, every transaction is read. A ledger store without the
 * rejection table has none.
 */
export async function readMatchEvidenceRejections(
  reader: PGliteSpendingReader,
  cutoffSequence: number,
  transactionIds?: readonly string[],
): Promise<MatchEvidenceRejections> {
  if (transactionIds?.length === 0) return new Map();
  const present = await pgliteQuery(reader,
    "SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'kind_evidence_rejection_events'");
  if (present.rows.length === 0) return new Map();
  type Rejected = { transaction_id: unknown; match_kind: unknown };
  const found = transactionIds === undefined
    ? (await pgliteQuery<Rejected>(reader, LATEST_EVENTS(""), [cutoffSequence])).rows
    : await byChunk<Rejected>(reader, transactionIds, (placeholders) =>
      LATEST_EVENTS(`AND event.transaction_id IN (${placeholders})`), [cutoffSequence]);
  const result = new Map<string, MatchKind[]>();
  for (const row of found) {
    const id = idString(row.transaction_id, "Rejected transaction");
    const kinds = result.get(id) ?? [];
    kinds.push(row.match_kind as MatchKind);
    result.set(id, kinds);
  }
  for (const kinds of result.values()) kinds.sort((left, right) => MATCH_KINDS.indexOf(left) - MATCH_KINDS.indexOf(right));
  return result;
}
