import { randomUUID } from "node:crypto";
import type { PGliteStore, PGliteTransaction } from "./transaction.ts";
import { insertPGliteCanonicalCommit, type PGliteCanonicalCommitRef } from "./canonical-commit.ts";
import {
  queryPGliteSpendingDirectPair,
  resolvePGliteSpendingCandidate,
  pendingPairRef,
  pendingPairInMonth,
  queryPendingSpendingCandidates,
} from "./spending-query.ts";
import { querySpendingRecognition, recordedAtIso, refundFromRow } from "./spending-facts.ts";
import { decide } from "./purchase-report.ts";
import { bytes, idString, pgliteQuery, type Row } from "./spending-sql.ts";
import { readKnowledgePoint } from "./knowledge-point.ts";
import { decidePGliteCashFlowTransfer } from "./cash-flow-transfer.ts";
import { createFinancialPageActions, type FinancialPageActions } from "./financial-page-actions.ts";
import {
  admitPGliteMatchEvidenceDecision,
  pgliteMatchEvidenceSubject,
  writePGliteMatchEvidenceDecision,
} from "./match-evidence-rejection-command.ts";
import type {
  SpendingCandidateInput,
  SpendingDecisionInput,
  SpendingDirectUserConfirmationInput,
  SpendingPair,
  SpendingRefundRevisionInput,
  SpendingRefundView,
  SpendingDedupLinkView,
} from "../canonical/spending-recognition-contracts.ts";
import type {
  FinancialCommittingPageActionRequest,
  FinancialPageActionReply,
  FinancialPageActionRequest,
  FinancialPageActionResult,
  FinancialPageActionSubject,
} from "../../lib/financial/page-actions.ts";
import type { SpendingCandidatePairRef, SpendingStrongConflict } from "../../lib/spending/model.ts";
import {
  parseCategoryCode,
  parsePurchaseIdSet,
  purchaseCategoryActionSubject,
  setPGliteSpendingPurchaseAllocationInTransaction,
  setPGliteSpendingPurchaseCategoriesInTransaction,
  setPGliteSpendingPurchaseCategoryInTransaction,
} from "./purchase-category-command.ts";
import {
  addPGliteTransactionTag,
  removePGliteTransactionTag,
  writePGliteTransactionNote,
} from "./transaction-detail-command.ts";

/** A command may only see the async transaction capability. */
export type PGliteSpendingWriter = Pick<PGliteStore, "query" | "transaction">;

const LOCAL_USER_ID = "local-user";

function required(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label} is required.`);
  return value.trim();
}

function storedString(value: unknown, label: string): string {
  if (value === null || value === undefined || String(value).trim() === "") throw new Error(`${label} is missing.`);
  return String(value);
}

function numberValue(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${label} is invalid.`);
  return number;
}

function exactRefundCoefficient(value: unknown, scale: unknown): Readonly<{ coefficient: string; scale: number }> {
  const coefficient = required(value, "Refund amount coefficient");
  const normalizedScale = Number(scale);
  if (!/^-?(?:0|[1-9]\d*)$/u.test(coefficient) || !Number.isSafeInteger(normalizedScale) || normalizedScale < 0) {
    throw new Error("Refund amount must be exact.");
  }
  return { coefficient, scale: normalizedScale };
}

function objectJson(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  return value as Readonly<Record<string, unknown>>;
}

function stableJson(value: Readonly<Record<string, unknown>>, label: string): string {
  const seen = new WeakSet<object>();
  const normalize = (entry: unknown): unknown => {
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new Error(`${label} must contain finite numbers.`);
      return entry;
    }
    if (Array.isArray(entry)) return entry.map(normalize);
    if (typeof entry === "object") {
      if (seen.has(entry)) throw new Error(`${label} must not be cyclic.`);
      seen.add(entry);
      const normalized: Record<string, unknown> = {};
      for (const key of Object.keys(entry as object).sort()) {
        const child = normalize((entry as Record<string, unknown>)[key]);
        if (child !== undefined) normalized[key] = child;
      }
      seen.delete(entry);
      return normalized;
    }
    if (entry === undefined) return undefined;
    throw new Error(`${label} contains an unsupported value.`);
  };
  try {
    return JSON.stringify(normalize(value));
  } catch (error) {
    throw new Error(`${label} must be serializable.`, { cause: error });
  }
}

function parseJson(value: unknown): Readonly<Record<string, unknown>> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Readonly<Record<string, unknown>>;
  const parsed = JSON.parse(String(value ?? "{}"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Stored evidence must be an object.");
  return parsed as Readonly<Record<string, unknown>>;
}

type CommitRef = PGliteCanonicalCommitRef;

function commit(
  transaction: PGliteTransaction,
  authorityRoute: string,
): Promise<CommitRef> {
  return insertPGliteCanonicalCommit(transaction, {
    kind: "relation_resolution",
    authorityRoute,
    time: { kind: "wall-clock" },
  });
}

async function requirePair(transaction: PGliteTransaction, pair: SpendingPair): Promise<Readonly<{ invoice: Uint8Array; transaction: Uint8Array }>> {
  const invoice = bytes(pair.invoiceId, "Invoice identity");
  const transactionId = bytes(pair.transactionId, "Transaction identity");
  const invoiceResult = await pgliteQuery(transaction, "SELECT 1 FROM einvoice_invoices WHERE invoice_id = ?", [invoice]);
  if (invoiceResult.rows.length === 0) throw new Error("Spending recognition invoice identity does not exist.");
  const transactionResult = await pgliteQuery(transaction, "SELECT 1 FROM financial_transactions WHERE transaction_id = ?", [transactionId]);
  if (transactionResult.rows.length === 0) throw new Error("Spending recognition transaction identity does not exist.");
  return { invoice, transaction: transactionId };
}

async function requireCurrentPair(transaction: PGliteTransaction, pair: SpendingPair): Promise<void> {
  const invoice = bytes(pair.invoiceId, "Invoice identity");
  const transactionId = bytes(pair.transactionId, "Transaction identity");
  const invoiceState = await pgliteQuery<{ state: string }>(transaction,
    `SELECT state FROM einvoice_invoice_revisions
      WHERE invoice_id = ? ORDER BY revision_number DESC, revision_id DESC LIMIT 1`,
    [invoice],
  );
  if (invoiceState.rows[0]?.state !== "active") throw new Error("Direct Spending confirmation invoice identity is stale or inactive.");
  const transactionState = await pgliteQuery<{ administrative_state: string }>(transaction,
    `SELECT revision.administrative_state
       FROM current_transactions current_row
       JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
      WHERE current_row.transaction_id = ? LIMIT 1`,
    [transactionId],
  );
  if (transactionState.rows[0]?.administrative_state !== "active") throw new Error("Direct Spending confirmation transaction identity is stale, replaced, or inactive.");
}

export async function recordPGliteSpendingMatchCandidate(
  transaction: PGliteTransaction,
  input: SpendingCandidateInput,
): Promise<Readonly<{ candidateId: string; commitSequence: number }>> {
  const pair = await requirePair(transaction, input);
  const algorithm = required(input.algorithm, "Candidate algorithm");
  const algorithmVersion = required(input.algorithmVersion, "Candidate algorithm version");
  const candidateKey = required(input.candidateKey, "Candidate key");
  const evidenceJson = stableJson(objectJson(input.similarityEvidence, "Similarity evidence"), "Similarity evidence");
  const existing = await pgliteQuery<{ candidate_id: unknown; invoice_id: unknown; transaction_id: unknown; algorithm: string; algorithm_version: string; similarity_evidence_json: string; created_commit_id: unknown }>(transaction,
    "SELECT candidate_id, invoice_id, transaction_id, algorithm, algorithm_version, similarity_evidence_json, created_commit_id FROM spending_match_candidates WHERE candidate_key = ?",
    [candidateKey],
  );
  const current = existing.rows[0];
  if (current) {
    if (String(current.algorithm) !== algorithm || String(current.algorithm_version) !== algorithmVersion || String(current.similarity_evidence_json) !== evidenceJson || idString(current.invoice_id) !== input.invoiceId || idString(current.transaction_id) !== input.transactionId) {
      throw new Error("Candidate identity conflicts with earlier evidence.");
    }
    const created = await pgliteQuery<{ commit_sequence: number | string }>(transaction, "SELECT commit_sequence FROM canonical_commits WHERE commit_id = ?", [current.created_commit_id]);
    return { candidateId: idString(current.candidate_id), commitSequence: numberValue(created.rows[0]?.commit_sequence, "Candidate commit sequence") };
  }
  const created = await commit(transaction, "spending/candidate-similarity/v1");
  const candidateId = Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
  await pgliteQuery(
    transaction,
    `INSERT INTO spending_match_candidates(
       candidate_id, candidate_key, invoice_id, transaction_id, algorithm,
       algorithm_version, similarity_evidence_json, created_commit_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [candidateId, candidateKey, pair.invoice, pair.transaction, algorithm, algorithmVersion, evidenceJson, created.id],
  );
  return { candidateId: idString(candidateId), commitSequence: created.sequence };
}

type DecisionResult = SpendingDedupLinkView | SpendingPair;

async function recordDecision(
  transaction: PGliteTransaction,
  input: SpendingDecisionInput,
  kind: "confirmed" | "denied",
  requireCurrent = false,
  sharedCommit?: CommitRef,
): Promise<DecisionResult> {
  const pair = await requirePair(transaction, input);
  if (requireCurrent) await requireCurrentPair(transaction, input);
  const decisionKey = required(input.decisionKey, "Decision key");
  const evidenceKnowledgeSequence = numberValue(input.evidenceKnowledgeSequence, "Decision evidence knowledge sequence");
  const currentKnowledge = await readKnowledgePoint(transaction);
  if (evidenceKnowledgeSequence < 0 || evidenceKnowledgeSequence > currentKnowledge) throw new Error("Decision evidence knowledge sequence is outside canonical history.");
  const evidenceJson = stableJson(objectJson(input.evidence, "Decision evidence"), "Decision evidence");
  const previous = await pgliteQuery<{ event_id: unknown; event_kind: string; invoice_id: unknown; transaction_id: unknown; evidence_json: string; commit_id: unknown; evidence_knowledge_sequence: number | string; decision_origin: string; user_id: string | null; authority_route: string | null; stable_cross_source_reference: string | null }>(transaction,
    "SELECT event_id, event_kind, invoice_id, transaction_id, evidence_json, commit_id, evidence_knowledge_sequence, decision_origin, user_id, authority_route, stable_cross_source_reference FROM spending_dedup_decision_events WHERE decision_key = ?",
    [decisionKey],
  );
  const prior = previous.rows[0];
  if (prior) {
    if (prior.event_kind !== kind || idString(prior.invoice_id) !== input.invoiceId || idString(prior.transaction_id) !== input.transactionId || prior.evidence_json !== evidenceJson) throw new Error("Decision key conflicts with an earlier decision.");
    if (kind === "denied") return input;
    const commitRow = await pgliteQuery<{ commit_sequence: number | string; recorded_at_utc_us: number | string }>(transaction, "SELECT commit_sequence, recorded_at_utc_us FROM canonical_commits WHERE commit_id = ?", [prior.commit_id]);
    return {
      invoiceId: input.invoiceId,
      transactionId: input.transactionId,
      eventId: idString(prior.event_id),
      origin: prior.decision_origin as "user" | "source",
      evidenceKnowledgeSequence: numberValue(prior.evidence_knowledge_sequence, "Decision evidence sequence"),
      decisionCommitSequence: numberValue(commitRow.rows[0]?.commit_sequence, "Decision commit sequence"),
      decidedAt: recordedAtIso(commitRow.rows[0]?.recorded_at_utc_us),
      evidence: parseJson(prior.evidence_json),
      userId: prior.user_id,
      authorityRoute: prior.authority_route,
      stableCrossSourceReference: prior.stable_cross_source_reference,
    };
  }
  const activeInvoice = await pgliteQuery(transaction, "SELECT 1 FROM current_spending_dedup_links WHERE invoice_id = ?", [pair.invoice]);
  const activeTransaction = await pgliteQuery(transaction, "SELECT 1 FROM current_spending_dedup_links WHERE transaction_id = ?", [pair.transaction]);
  if (kind === "confirmed" && (activeInvoice.rows.length || activeTransaction.rows.length)) throw new Error("Spending deduplication is one invoice to one transaction.");
  if (kind === "denied" && (activeInvoice.rows.length || activeTransaction.rows.length)) throw new Error("An active spending link must be revoked before denial.");
  if (input.origin.kind !== "user") throw new Error("PGlite Spending user commands may only use user decision origin.");
  const userId = required(input.origin.userId, "Decision user");
  const created = sharedCommit ?? await commit(transaction, "user/local");
  const eventId = Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
  await pgliteQuery(
    transaction,
    `INSERT INTO spending_dedup_decision_events(
       event_id, decision_key, invoice_id, transaction_id, event_kind,
       decision_origin, user_id, authority_route, stable_cross_source_reference,
       evidence_json, evidence_knowledge_sequence, commit_id
     ) VALUES (?, ?, ?, ?, ?, 'user', ?, NULL, NULL, ?, ?, ?)`,
    [eventId, decisionKey, pair.invoice, pair.transaction, kind, userId, evidenceJson, evidenceKnowledgeSequence, created.id],
  );
  if (kind === "confirmed") {
    await pgliteQuery(
      transaction,
      `INSERT INTO current_spending_dedup_links(invoice_id, transaction_id, confirmed_event_id, projection_commit_id)
       VALUES (?, ?, ?, ?)`,
      [pair.invoice, pair.transaction, eventId, created.id],
    );
    return {
      invoiceId: input.invoiceId,
      transactionId: input.transactionId,
      eventId: idString(eventId),
      origin: "user",
      evidenceKnowledgeSequence,
      decisionCommitSequence: created.sequence,
      decidedAt: recordedAtIso(created.recordedAtUtcUs),
      evidence: objectJson(input.evidence, "Decision evidence"),
      userId,
      authorityRoute: null,
      stableCrossSourceReference: null,
    };
  }
  return input;
}

export async function confirmPGliteSpendingDedupLink(
  transaction: PGliteTransaction,
  input: SpendingDecisionInput | SpendingDirectUserConfirmationInput,
): Promise<SpendingDedupLinkView> {
  if ("invoiceIdentityId" in input) {
    return await recordDecision(transaction, {
      invoiceId: input.invoiceIdentityId,
      transactionId: input.transactionIdentityId,
      decisionKey: input.decisionKey,
      origin: { kind: "user", userId: input.userId },
      evidenceKnowledgeSequence: input.evidenceKnowledgeSequence,
      evidence: input.evidence,
    }, "confirmed", true) as SpendingDedupLinkView;
  }
  return await recordDecision(transaction, input, "confirmed") as SpendingDedupLinkView;
}

export async function denyPGliteSpendingDedupCandidate(transaction: PGliteTransaction, input: SpendingDecisionInput & { origin: { kind: "user"; userId: string } }): Promise<SpendingPair> {
  return await recordDecision(transaction, input, "denied") as SpendingPair;
}

export async function revokePGliteSpendingDedupLink(transaction: PGliteTransaction, input: SpendingDecisionInput & { origin: { kind: "user"; userId: string } }): Promise<SpendingPair> {
  const pair = await requirePair(transaction, input);
  const decisionKey = required(input.decisionKey, "Decision key");
  const prior = await pgliteQuery<{ event_id: unknown; event_kind: string; invoice_id: unknown; transaction_id: unknown }>(transaction,
    "SELECT event_id, event_kind, invoice_id, transaction_id FROM spending_dedup_decision_events WHERE decision_key = ?",
    [decisionKey],
  );
  const existing = prior.rows[0];
  if (existing) {
    if (existing.event_kind === "revoked" && idString(existing.invoice_id) === input.invoiceId && idString(existing.transaction_id) === input.transactionId) return input;
    throw new Error("Decision key is already used.");
  }
  const active = await pgliteQuery(transaction, "SELECT 1 FROM current_spending_dedup_links WHERE invoice_id = ? AND transaction_id = ?", [pair.invoice, pair.transaction]);
  if (active.rows.length === 0) throw new Error("Cannot revoke an inactive spending deduplication link.");
  const evidenceKnowledgeSequence = numberValue(input.evidenceKnowledgeSequence, "Decision evidence knowledge sequence");
  if (evidenceKnowledgeSequence < 0 || evidenceKnowledgeSequence > await readKnowledgePoint(transaction)) throw new Error("Decision evidence knowledge sequence is outside canonical history.");
  const created = await commit(transaction, "user/local");
  await pgliteQuery(
    transaction,
    `INSERT INTO spending_dedup_decision_events(
       event_id, decision_key, invoice_id, transaction_id, event_kind,
       decision_origin, user_id, authority_route, stable_cross_source_reference,
       evidence_json, evidence_knowledge_sequence, commit_id
     ) VALUES (?, ?, ?, ?, 'revoked', 'user', ?, NULL, NULL, ?, ?, ?)`,
    [Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex")), decisionKey, pair.invoice, pair.transaction, required(input.origin.userId, "Decision user"), stableJson(objectJson(input.evidence, "Decision evidence"), "Decision evidence"), evidenceKnowledgeSequence, created.id],
  );
  await pgliteQuery(transaction, "DELETE FROM current_spending_dedup_links WHERE invoice_id = ? AND transaction_id = ?", [pair.invoice, pair.transaction]);
  return input;
}

export async function commitPGliteSpendingRefundRevision(
  transaction: PGliteTransaction,
  input: SpendingRefundRevisionInput,
): Promise<SpendingRefundView> {
  const transactionId = bytes(input.transactionId, "Refund transaction identity");
  if ((await pgliteQuery(transaction, "SELECT 1 FROM financial_transactions WHERE transaction_id = ?", [transactionId])).rows.length === 0) throw new Error("Refund transaction identity does not exist.");
  const stableRefundKey = required(input.stableRefundKey, "Stable refund key");
  const sourceRevisionKey = required(input.sourceRevisionKey, "Refund source revision key");
  if (!Number.isSafeInteger(input.revisionNumber) || input.revisionNumber < 1) throw new Error("Refund revision number must be positive.");
  const authorityRoute = required(input.authorityRoute, "Refund source authority");
  if (/invoice.*cancel|cancel.*invoice/iu.test(authorityRoute) || ("kind" in input.evidence && String(input.evidence.kind).toLowerCase().includes("invoice-cancellation"))) throw new Error("Invoice cancellation is not refund evidence.");
  if ((await pgliteQuery(transaction, "SELECT 1 FROM source_authority_routes WHERE authority_route = ?", [authorityRoute])).rows.length === 0) throw new Error("Refund source authority is not registered.");
  const identityRows = await pgliteQuery<{ refund_id: unknown; transaction_id: unknown }>(transaction, "SELECT refund_id, transaction_id FROM spending_refund_identities WHERE stable_refund_key = ?", [stableRefundKey]);
  let identity = identityRows.rows[0];
  const priorRows = identity
    ? await pgliteQuery<Row>(transaction, "SELECT * FROM spending_refund_revisions WHERE refund_id = ? AND source_revision_key = ?", [identity.refund_id, sourceRevisionKey])
    : { rows: [] as readonly Row[] };
  if (priorRows.rows[0]) {
    const recognition = await querySpendingRecognition(transaction);
    const existing = recognition.refunds.find((refund) => refund.revisionId === idString(priorRows.rows[0]!.revision_id));
    if (existing) return existing;
    const prior = priorRows.rows[0]!;
    const commitRow = await pgliteQuery<{ commit_sequence: number | string }>(transaction, "SELECT commit_sequence FROM canonical_commits WHERE commit_id = ?", [prior.commit_id]);
    return {
      refundId: idString(prior.refund_id),
      stableRefundKey: stableRefundKey,
      transactionId: idString(identity!.transaction_id),
      revisionId: idString(prior.revision_id),
      sourceRevisionKey: storedString(prior.source_revision_key, "Refund source revision key"),
      revisionNumber: numberValue(prior.revision_number, "Refund revision number"),
      revisionKind: storedString(prior.revision_kind, "Refund revision kind") as SpendingRefundView["revisionKind"],
      state: storedString(prior.state, "Refund state") as SpendingRefundView["state"],
      amount: prior.state === "active"
        ? { coefficient: storedString(prior.amount_coefficient, "Refund amount coefficient"), scale: numberValue(prior.amount_scale, "Refund amount scale"), currency: storedString(prior.currency, "Refund currency") }
        : null,
      occurrence: prior.state === "active"
        ? { value: storedString(prior.occurrence_value, "Refund occurrence"), precision: storedString(prior.occurrence_precision, "Refund occurrence precision") as "date" | "minute" | "second", timeZone: storedString(prior.occurrence_time_zone, "Refund occurrence time zone"), basis: storedString(prior.date_basis, "Refund date basis") as "source-occurrence" | "posting-date-fallback" }
        : null,
      authorityRoute: storedString(prior.authority_route, "Refund authority route"),
      provenanceReference: storedString(prior.provenance_reference, "Refund provenance reference"),
      evidence: parseJson(prior.evidence_json),
      commitSequence: numberValue(commitRow.rows[0]?.commit_sequence, "Refund commit sequence"),
    };
  }
  const countRows = identity ? await pgliteQuery<{ value: number | string }>(transaction, "SELECT COALESCE(MAX(revision_number), 0) AS value FROM spending_refund_revisions WHERE refund_id = ?", [identity.refund_id]) : { rows: [{ value: 0 }] };
  const count = Number(countRows.rows[0]?.value ?? 0);
  if (input.revisionNumber !== count + 1) throw new Error("Refund revisions must be contiguous.");
  if (identity && idString(identity.transaction_id) !== input.transactionId) throw new Error("Refund revision cannot move to a replacement transaction identity.");
  const revoked = input.revisionKind === "revoked";
  if (revoked && count === 0) throw new Error("Cannot revoke an unknown refund.");
  if (!revoked && (!input.amount || !input.occurrence)) throw new Error("Active refund requires amount and occurrence facts.");
  const exactAmount = revoked ? null : exactRefundCoefficient(input.amount!.coefficient, input.amount!.scale);
  const amountCoefficient = exactAmount?.coefficient ?? null;
  if (amountCoefficient !== null && !amountCoefficient.startsWith("-") && amountCoefficient !== "0") throw new Error("Refund recognition amount must be negative.");
  const created = await commit(transaction, authorityRoute);
  if (!identity) {
    const refundId = Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
    await pgliteQuery(transaction, "INSERT INTO spending_refund_identities(refund_id, transaction_id, stable_refund_key, created_commit_id) VALUES (?, ?, ?, ?)", [refundId, transactionId, stableRefundKey, created.id]);
    identity = { refund_id: refundId, transaction_id: transactionId };
  }
  const revisionId = Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
  await pgliteQuery(
    transaction,
    `INSERT INTO spending_refund_revisions(
       revision_id, refund_id, source_revision_key, revision_number,
       revision_kind, state, amount_coefficient, amount_scale, currency,
       occurrence_value, occurrence_precision, occurrence_time_zone, date_basis,
       authority_route, provenance_reference, evidence_json, commit_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [revisionId, identity.refund_id, sourceRevisionKey, input.revisionNumber, input.revisionKind, revoked ? "revoked" : "active", amountCoefficient, exactAmount?.scale ?? null, revoked ? null : required(input.amount!.currency, "Refund currency"), revoked ? null : required(input.occurrence!.value, "Refund occurrence"), revoked ? null : input.occurrence!.precision, revoked ? null : required(input.occurrence!.timeZone, "Refund occurrence time zone"), revoked ? null : input.occurrence!.basis, authorityRoute, required(input.provenanceReference, "Refund provenance reference"), stableJson(objectJson(input.evidence, "Refund evidence"), "Refund evidence"), created.id],
  );
  // Read the revision itself: recognition lists only active refunds, so a
  // withdrawal would never be found there.
  const committed = await pgliteQuery<Row>(
    transaction,
    `SELECT revision.*, identity.stable_refund_key, identity.transaction_id, commit_row.commit_sequence
       FROM spending_refund_revisions revision
       JOIN spending_refund_identities identity ON identity.refund_id = revision.refund_id
       JOIN canonical_commits commit_row ON commit_row.commit_id = revision.commit_id
      WHERE revision.revision_id = ?`,
    [revisionId],
  );
  const row = committed.rows[0];
  if (!row) throw new Error("Committed refund revision cannot be read back.");
  return refundFromRow(row);
}

/**
 * Apply a visible month-page action without rebuilding the 100k-row report.
 * Pair facts, candidate identity, the purchase's category subject, and the
 * data version are all revalidated in the write transaction. The Purchase
 * report's decide() reads the subject's records before and after the write
 * and returns the summary delta between them; the renderer then reloads only
 * its visible month records.
 */
export function applyPGliteFinancialPageAction(
  writer: PGliteSpendingWriter,
  input: FinancialCommittingPageActionRequest,
): Promise<FinancialPageActionResult>;
/** Only a strong batch can answer with a conflict. */
export function applyPGliteFinancialPageAction(
  writer: PGliteSpendingWriter,
  input: FinancialPageActionRequest,
): Promise<FinancialPageActionReply>;
export async function applyPGliteFinancialPageAction(
  writer: PGliteSpendingWriter,
  input: FinancialPageActionRequest,
): Promise<FinancialPageActionReply> {
  return writer.transaction((transaction) => runPageAction(transaction, input.kind, input));
}

/**
 * The one path every kind takes. `kind` is passed beside `input` so the
 * table lookup and the request share one type parameter: TypeScript can then
 * hand each entry its own narrowed request without a cast.
 */
async function runPageAction<K extends PageActionKind>(
  transaction: PGliteTransaction,
  kind: K,
  input: PageActionOf<K>,
): Promise<FinancialPageActionReply> {
  const entry: PageActionTable[K] = PAGE_ACTIONS[kind];
  const admitted = await entry.admit(transaction, input);
  if (admitted.status === "conflict") return admitted;
  const subject = await entry.subject(transaction, input, admitted);
  const decision = await decide(transaction, subject, (tx) => entry.write(tx, input, admitted));
  entry.postcondition(input, decision);
  return pageActionResult(input, subject, decision);
}

function pageActionResult(
  input: FinancialPageActionRequest,
  subject: FinancialPageActionSubject,
  decision: PageActionDecision,
): FinancialPageActionResult {
  return Object.freeze({
    status: "committed" as const,
    action: input.action,
    kind: input.kind,
    baseKnowledgeAt: decision.baseKnowledgeAt,
    knowledgeAt: decision.knowledgeAt,
    subject,
    summaryDelta: decision.summaryDelta,
    affectedRecords: decision.affectedRecords,
  });
}

type PageActionKind = FinancialPageActionRequest["kind"];
type PageActionOf<K extends PageActionKind> = Extract<FinancialPageActionRequest, Readonly<{ kind: K }>>;
type PageActionDecision = Awaited<ReturnType<typeof decide>>;

/** Every kind but strong must act on exactly the data version the page showed. */
type ExactAdmission = Readonly<{ status: "admitted"; current: number }>;

/**
 * A strong batch admits against the strong set recomputed at `base`, not the
 * shown version, so its write needs the validated pairs and their pending rows.
 */
type StrongAdmission = Readonly<{
  status: "admitted";
  base: number;
  shown: readonly SpendingCandidatePairRef[];
  strongByPair: ReadonlyMap<string, PendingSpendingPair>;
}>;
type PendingSpendingPair = Awaited<ReturnType<typeof queryPendingSpendingCandidates>>["pairs"][number];

type PageActionAdmission = Readonly<{
  candidate: ExactAdmission;
  direct: ExactAdmission;
  revoke: ExactAdmission;
  category: ExactAdmission;
  category_many: ExactAdmission;
  strong: StrongAdmission;
  transfer_confirm: ExactAdmission;
  transfer_deny: ExactAdmission;
  transfer_revoke: ExactAdmission;
  transfer_pair: ExactAdmission;
  allocation: ExactAdmission;
  note: ExactAdmission;
  tag_add: ExactAdmission;
  tag_remove: ExactAdmission;
  match_reject: ExactAdmission;
  match_withdraw: ExactAdmission;
}>;

/**
 * One kind's steps inside the write transaction. `admit` may answer with a
 * conflict instead of admitting; only then is nothing read or written.
 */
type PageActionEntry<R extends FinancialPageActionRequest, A> = Readonly<{
  admit(transaction: PGliteTransaction, input: R): Promise<A | SpendingStrongConflict>;
  subject(transaction: PGliteTransaction, input: R, admitted: A): FinancialPageActionSubject | Promise<FinancialPageActionSubject>;
  write(transaction: PGliteTransaction, input: R, admitted: A): Promise<unknown>;
  /** Checks decide()'s before/after records; throwing rolls the write back. */
  postcondition(input: R, decision: PageActionDecision): void;
}>;

type PageActionTable = { readonly [K in PageActionKind]: PageActionEntry<PageActionOf<K>, PageActionAdmission[K]> };

/** A new Financial page-action kind is one entry here, whichever Financial page writes it (ADR 0136). */
const PAGE_ACTIONS: PageActionTable = Object.freeze({
  candidate: {
    admit: admitExactVersion,
    subject: pairSubject,
    write: (tx, input, { current }) => writeCandidateDecision(tx, input, current),
    postcondition: (input, decision) => {
      if (input.action === "confirm") requireLinkedRecord(decision);
    },
  },
  direct: {
    admit: admitExactVersion,
    subject: pairSubject,
    write: (tx, input, { current }) => writeDirectConfirmation(tx, input, current),
    postcondition: (_input, decision) => requireLinkedRecord(decision),
  },
  revoke: {
    admit: admitExactVersion,
    subject: pairSubject,
    write: (tx, input, { current }) => writeRevoke(tx, input, current),
    postcondition: (_input, decision) => {
      // The selection is only known stale once decide() has read the before
      // records, so this runs after the write and rolls it back.
      if (!decision.beforeRecords.some((record) => record.basis === "linked"))
        throw new Error("Spending revoke selection is stale or no longer linked.");
      if (decision.affectedRecords.some((record) => record.basis === "linked"))
        throw new Error("Spending revoke did not restore standalone records.");
    },
  },
  category: {
    admit: admitExactVersion,
    subject: (transaction, input) => purchaseCategoryActionSubject(transaction, input.purchaseId),
    write: (tx, input, { current }) => setPGliteSpendingPurchaseCategoryInTransaction(tx, {
      purchaseId: input.purchaseId,
      knowledgeAt: current,
      categoryCode: input.categoryCode,
    }),
    postcondition: () => {},
  },
  category_many: {
    admit: (transaction, input) => {
      parsePurchaseIdSet(input.purchaseIds);
      parseCategoryCode(input.categoryCode);
      return admitExactVersion(transaction, input);
    },
    subject: categoryManySubject,
    write: (tx, input, { current }) => setPGliteSpendingPurchaseCategoriesInTransaction(tx, {
      purchaseIds: input.purchaseIds,
      knowledgeAt: current,
      categoryCode: input.categoryCode,
    }),
    postcondition: () => {},
  },
  strong: {
    admit: admitStrongSet,
    subject: (_transaction, _input, { shown }) => Object.freeze({
      invoiceIds: Object.freeze([...new Set(shown.map((pair) => pair.invoiceIdentityId))]),
      transactionIds: Object.freeze([...new Set(shown.map((pair) => pair.transactionIdentityId))]),
    }),
    write: writeStrongBatch,
    postcondition: () => {},
  },
  transfer_confirm: cashFlowTransferEntry(),
  transfer_deny: cashFlowTransferEntry(),
  transfer_revoke: cashFlowTransferEntry(),
  transfer_pair: cashFlowTransferEntry(),
  /** An allocation lands where a category does, so Spending gets the same exact delta. */
  allocation: {
    admit: admitExactVersion,
    subject: (transaction, input) => purchaseCategoryActionSubject(transaction, input.purchaseId),
    write: (tx, input, { current }) => setPGliteSpendingPurchaseAllocationInTransaction(tx, {
      purchaseId: input.purchaseId,
      knowledgeAt: current,
      components: input.components,
    }),
    postcondition: () => {},
  },
  note: noSpendingEntry<PageActionOf<"note">>("A note", (tx, input) => writePGliteTransactionNote(tx, input)),
  tag_add: noSpendingEntry<PageActionOf<"tag_add">>("A Transaction Tag", (tx, input) => addPGliteTransactionTag(tx, input)),
  tag_remove: noSpendingEntry<PageActionOf<"tag_remove">>("A Transaction Tag", (tx, input) => removePGliteTransactionTag(tx, input)),
  match_reject: matchEvidenceEntry(),
  match_withdraw: matchEvidenceEntry(),
});

type MatchEvidenceRequest = Extract<FinancialPageActionRequest, Readonly<{ kind: `match_${string}` }>>;

/**
 * A Match evidence rejection or its withdrawal (ADR 0172). The Kinds it moves
 * decide whether Spending lists those transactions, so every one it can move
 * is the subject and Spending gets their delta.
 */
function matchEvidenceEntry<R extends MatchEvidenceRequest>(): PageActionEntry<R, ExactAdmission> {
  const decision = (input: R) => ({ decision: input.action, transactionId: input.transactionId, matchKind: input.matchKind });
  return {
    admit: async (transaction, input) => {
      const admitted = await admitExactVersion(transaction, input);
      await admitPGliteMatchEvidenceDecision(transaction, decision(input));
      return admitted;
    },
    subject: async (transaction, input) => Object.freeze({
      invoiceIds: Object.freeze([]),
      transactionIds: Object.freeze([...await pgliteMatchEvidenceSubject(transaction, decision(input))]),
    }),
    write: (tx, input) => writePGliteMatchEvidenceDecision(tx, decision(input)),
    postcondition: () => {},
  };
}

type CashFlowTransferRequest = Extract<FinancialPageActionRequest, Readonly<{ kind: `transfer_${string}` }>>;

const NO_SPENDING_SUBJECT: FinancialPageActionSubject = Object.freeze({ invoiceIds: Object.freeze([]), transactionIds: Object.freeze([]) });

/**
 * A write no Purchase record reads, so Spending gets an empty delta: a
 * transfer decision, a note or a Tag. Spending shows none of them.
 */
function noSpendingEntry<R extends FinancialCommittingPageActionRequest>(
  what: string,
  write: (transaction: PGliteTransaction, input: R, current: number) => Promise<unknown>,
): PageActionEntry<R, ExactAdmission> {
  return {
    admit: admitExactVersion,
    subject: () => NO_SPENDING_SUBJECT,
    write: (tx, input, { current }) => write(tx, input, current),
    postcondition: (_input, decision) => {
      if (decision.summaryDelta.before.length > 0 || decision.summaryDelta.after.length > 0)
        throw new Error(`${what} changed Spending.`);
    },
  };
}

function cashFlowTransferEntry<R extends CashFlowTransferRequest>(): PageActionEntry<R, ExactAdmission> {
  return noSpendingEntry<R>("A Cash-flow transfer decision", (tx, input, current) => decidePGliteCashFlowTransfer(tx, input.action, {
    outflowTransactionId: idString(bytes(input.outflowTransactionId, "Outflow transaction")),
    inflowTransactionId: idString(bytes(input.inflowTransactionId, "Inflow transaction")),
  }, current));
}

async function admitExactVersion(
  transaction: PGliteTransaction,
  input: Readonly<{ dataVersion: number }>,
): Promise<ExactAdmission> {
  const current = await readKnowledgePoint(transaction);
  if (!Number.isSafeInteger(input.dataVersion) || input.dataVersion !== current)
    throw new Error("Spending action data version is stale; reload Spending.");
  return Object.freeze({ status: "admitted" as const, current });
}

/** The union of every target's subject; a refund or a stale target refuses here, any later refusal rolls the set back. */
async function categoryManySubject(
  transaction: PGliteTransaction,
  input: PageActionOf<"category_many">,
): Promise<FinancialPageActionSubject> {
  const invoiceIds = new Set<string>();
  const transactionIds = new Set<string>();
  for (const purchaseId of input.purchaseIds) {
    const subject = await purchaseCategoryActionSubject(transaction, purchaseId);
    for (const id of subject.invoiceIds) invoiceIds.add(id);
    for (const id of subject.transactionIds) transactionIds.add(id);
  }
  return Object.freeze({ invoiceIds: Object.freeze([...invoiceIds]), transactionIds: Object.freeze([...transactionIds]) });
}

function pairSubject(
  _transaction: PGliteTransaction,
  input: Readonly<{ invoiceIdentityId: string; transactionIdentityId: string }>,
): FinancialPageActionSubject {
  return Object.freeze({
    invoiceIds: Object.freeze([input.invoiceIdentityId]),
    transactionIds: Object.freeze([input.transactionIdentityId]),
  });
}

function requireLinkedRecord(decision: PageActionDecision): void {
  if (!decision.affectedRecords.some((record) => record.basis === "linked"))
    throw new Error("Spending confirmation did not produce its linked record.");
}

async function writeRevoke(
  transaction: PGliteTransaction,
  input: PageActionOf<"revoke">,
  current: number,
): Promise<void> {
  await revokePGliteSpendingDedupLink(transaction, {
    invoiceId: input.invoiceIdentityId,
    transactionId: input.transactionIdentityId,
    decisionKey: `spending/user/revoke/${input.invoiceIdentityId}/${input.transactionIdentityId}/${current}`,
    origin: { kind: "user", userId: LOCAL_USER_ID },
    evidenceKnowledgeSequence: current,
    evidence: { reason: "user-revoked-link" },
  });
}

/** A direct pair is revalidated at `current` before its confirmation is written. */
async function writeDirectConfirmation(
  transaction: PGliteTransaction,
  input: PageActionOf<"direct">,
  current: number,
): Promise<void> {
  const { invoice, payment } = await queryPGliteSpendingDirectPair(
    transaction,
    input.invoiceIdentityId,
    input.transactionIdentityId,
    current,
  );
  await confirmPGliteSpendingDedupLink(transaction, {
    invoiceIdentityId: input.invoiceIdentityId,
    transactionIdentityId: input.transactionIdentityId,
    decisionKey: `spending/user/direct/${input.invoiceIdentityId}/${input.transactionIdentityId}/${current}`,
    userId: LOCAL_USER_ID,
    evidenceKnowledgeSequence: current,
    evidence: {
      decisionOrigin: "explicit-user-selection",
      invoice: { identityId: invoice.invoiceId, date: invoice.revision.occurrence.value, amount: invoice.revision.total, label: invoice.revision.seller.name },
      payment: { identityId: payment.transactionId, date: payment.effectiveOn, consumeDate: payment.consumeDate ?? null, postingDate: payment.postingDate ?? null, dateBasis: payment.effectiveDateBasis ?? "effective-date", amount: payment.amount, label: payment.description },
    },
  });
}

/** A candidate's identity is resolved, and a confirmed pair revalidated, at `current`. */
async function writeCandidateDecision(
  transaction: PGliteTransaction,
  input: PageActionOf<"candidate">,
  current: number,
): Promise<void> {
  const resolved = await resolvePGliteSpendingCandidate(transaction, input.candidateId, {
    invoiceId: input.invoiceIdentityId,
    transactionId: input.transactionIdentityId,
  });
  if (input.action === "confirm")
    await queryPGliteSpendingDirectPair(transaction, input.invoiceIdentityId, input.transactionIdentityId, current);
  const materialized = await recordPGliteSpendingMatchCandidate(transaction, {
    invoiceId: resolved.candidate.invoiceId,
    transactionId: resolved.candidate.transactionId,
    candidateKey: resolved.candidate.candidateKey,
    algorithm: resolved.candidate.algorithm,
    algorithmVersion: resolved.candidate.algorithmVersion,
    similarityEvidence: resolved.candidate.similarityEvidence,
  });
  const decision: SpendingDecisionInput = {
    invoiceId: resolved.candidate.invoiceId,
    transactionId: resolved.candidate.transactionId,
    decisionKey: `spending/user/${input.action}/${resolved.candidate.candidateKey}`,
    origin: { kind: "user", userId: LOCAL_USER_ID },
    evidenceKnowledgeSequence: Math.max(current, materialized.commitSequence),
    evidence: {
      candidateKey: resolved.candidate.candidateKey,
      algorithm: resolved.candidate.algorithm,
      algorithmVersion: resolved.candidate.algorithmVersion,
      similarityEvidence: resolved.candidate.similarityEvidence,
      decisionOrigin: "local-user",
    },
  };
  if (input.action === "confirm") await confirmPGliteSpendingDedupLink(transaction, decision);
  else await denyPGliteSpendingDedupCandidate(transaction, decision as SpendingDecisionInput & { origin: { kind: "user"; userId: string } });
}

type StrongConfirmRequest = PageActionOf<"strong">;

function strongConfirmPairs(input: StrongConfirmRequest): readonly SpendingCandidatePairRef[] {
  if (!input || typeof input !== "object" || !Array.isArray(input.pairs) || input.pairs.length === 0)
    throw new TypeError("Strong-match confirmation needs at least one shown pair.");
  if (!Number.isSafeInteger(input.shownKnowledgeAt) || input.shownKnowledgeAt < 0)
    throw new TypeError("Strong-match confirmation shown data version is invalid.");
  const pairs = input.pairs.map((pair) => Object.freeze({
    candidateId: required(pair?.candidateId, "Candidate id"),
    invoiceIdentityId: idString(bytes(pair?.invoiceIdentityId, "Invoice identity")),
    transactionIdentityId: idString(bytes(pair?.transactionIdentityId, "Transaction identity")),
  }));
  const keys = new Set(pairs.map((pair) => `${pair.invoiceIdentityId}/${pair.transactionIdentityId}`));
  if (keys.size !== pairs.length) throw new TypeError("Strong-match confirmation lists a pair twice.");
  return pairs;
}

/**
 * Confirm every shown strong pair in one commit, or none. The strong set is
 * recomputed inside the write transaction; a shown pair that is no longer
 * pending or no longer strong rejects the whole batch without a write and
 * returns the recomputed strong set. Other commits since the pairs were shown
 * do not reject by themselves. A committed batch reports the summary delta of
 * every pair's records, like any page action.
 */
async function admitStrongSet(
  transaction: PGliteTransaction,
  input: StrongConfirmRequest,
): Promise<StrongAdmission | SpendingStrongConflict> {
  const shown = strongConfirmPairs(input);
  const base = await readKnowledgePoint(transaction);
  if (input.shownKnowledgeAt > base) throw new Error("Strong-match confirmation shown data version is in the future.");
  const pending = await queryPendingSpendingCandidates(transaction, base);
  const month = input.month ?? null;
  const strong = pending.pairs.filter((pair) => pair.strength === "strong" && (month === null || pendingPairInMonth(pair, month)));
  const strongByPair = new Map(strong.map((pair) => [`${pair.invoiceId}/${pair.transactionId}`, pair]));
  const conflicts = shown.filter((pair) => !strongByPair.has(`${pair.invoiceIdentityId}/${pair.transactionIdentityId}`));
  if (conflicts.length > 0) {
    return Object.freeze({
      status: "conflict" as const,
      action: "confirm" as const,
      kind: "strong" as const,
      knowledgeAt: base,
      conflicts: Object.freeze(conflicts),
      strongPairs: Object.freeze(strong.map(pendingPairRef)),
    });
  }
  return Object.freeze({ status: "admitted" as const, base, shown, strongByPair });
}

/** One commit carries every pair's decision, so the batch lands or rolls back whole. */
async function writeStrongBatch(
  tx: PGliteTransaction,
  input: StrongConfirmRequest,
  { base, shown, strongByPair }: StrongAdmission,
): Promise<void> {
  const created = await commit(tx, "user/local");
  for (const shownPair of shown) {
    const pair = strongByPair.get(`${shownPair.invoiceIdentityId}/${shownPair.transactionIdentityId}`)!;
    const link = await recordDecision(tx, {
      invoiceId: pair.invoiceId,
      transactionId: pair.transactionId,
      decisionKey: `spending/user/confirmed/${pair.candidateId}`,
      origin: { kind: "user", userId: LOCAL_USER_ID },
      evidenceKnowledgeSequence: base,
      evidence: {
        decisionOrigin: "strong-match-batch",
        candidateKey: pair.candidateId,
        algorithm: pair.algorithm,
        algorithmVersion: pair.algorithmVersion,
        similarityEvidence: pair.similarityEvidence,
        strength: pair.strength,
        reasons: pair.reasons,
        shownKnowledgeAt: input.shownKnowledgeAt,
      },
    }, "confirmed", false, created) as SpendingDedupLinkView;
    if (link.decisionCommitSequence !== created.sequence)
      throw new Error("Strong-match confirmation reused an earlier decision.");
  }
}

/** The Financial page actions that run against this store (ADR 0105, ADR 0136). */
export function createPGliteFinancialPageActions(writer: PGliteSpendingWriter): FinancialPageActions {
  return createFinancialPageActions((request) => applyPGliteFinancialPageAction(writer, request));
}
