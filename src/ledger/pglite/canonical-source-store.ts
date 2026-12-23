import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PGliteStore, PGliteTransaction } from "./transaction.ts";
import { captureSourceRecordIdsSql } from "./capture-manifest.ts";
import { insertPGliteCanonicalCommit } from "./canonical-commit.ts";
import type {
  PGliteCanonicalProjectionHook,
} from "./projection.ts";
import { refreshPGliteCurrentProjectionInTransaction } from "./projection.ts";
import { canonicalSourceRouteRegistration } from "../canonical/canonical-source-route-registry.ts";
import { canonicalOccurrenceGroupBucketInventory } from "../canonical/occurrence-groups.ts";
import {
  assertPGliteHumanAttestationActive,
  getPGliteHumanAttestationRoute,
  recordInitialPGliteHumanAttestationIfMissing,
} from "./attestation.ts";
import { readUserEdits } from "./user-edits.ts";
import {
  canonicalSourceRecordJson,
  classifyPGliteCanonicalAdmissionError,
  PGliteCanonicalSourceAdmissionError,
  resolvePGliteAccountInstitution,
  validateCanonicalSourceAccountNumber,
  validatePGliteCanonicalBalanceObservation,
  validatePGliteCanonicalFinancialAccount,
  validatePGliteCanonicalFinancialFact,
  validatePGliteCanonicalSourceEvidence,
  type PGliteCanonicalFinancialAccountInput,
  type PGliteCanonicalFinancialFactInput,
  type PGliteCanonicalAccountIdentifierInput,
  type PGliteCanonicalBalanceObservationInput,
  type PGliteCanonicalSourceEvidence,
} from "./source-admission-validation.ts";

/** A serializable source-admission request accepted by the worker. */
export type PGliteCanonicalSourceAdmissionRequest = PGliteCanonicalSourceEvidence;

export type PGliteCanonicalSourceAdmissionReceipt = Readonly<{
  captureId: string;
  knowledgePoint: number;
}>;

export type PGliteCanonicalFinancialCommitRequest = Readonly<{
  /** Provider-neutral source evidence. The worker validates its route. */
  capture: PGliteCanonicalSourceEvidence;
  /** The stable account identity must be declared by the adapter. */
  account: PGliteCanonicalFinancialAccountInput;
  /** Typed facts are keyed to admitted source occurrences. */
  transactions: readonly PGliteCanonicalFinancialFactInput[];
  /** Optional account-number evidence retained with the account identity. */
  accountIdentifier?: PGliteCanonicalAccountIdentifierInput | null;
  /** Optional current balance evidence written in the same source commit. */
  balanceObservations?: readonly PGliteCanonicalBalanceObservationInput[];
  /** Current-balance commands must attach to an existing account. */
  requireExistingAccount?: boolean;
  /** Complete range captures may explicitly withdraw omitted source assertions. */
  withdrawalPolicy?: "allow-inference" | "never-infer";
  /** Provider cursor retained with the latest source synchronization state. */
  sourceSyncCursor?: string | null;
  /** Optional deterministic worker-provided commit timestamp. */
  recordedAtUtcUs?: number;
  /**
   * Prior transactions whose source support this capture withdraws because
   * an occurrence admitted by this same capture proves the fact continued
   * under a new occurrence key. The caller supplies the pairing evidence;
   * the store treats the withdrawn member as corrected, not lost.
   */
  occurrenceSupersessions?: readonly PGliteCanonicalOccurrenceSupersessionInput[];
  /**
   * Prior transactions whose source support this capture withdraws because
   * they are absent from it and the caller found no successor that could
   * continue them. Withdrawal is loss of source support, never cancellation;
   * a later capture that lists the occurrence again restores it.
   */
  occurrenceWithdrawals?: readonly PGliteCanonicalOccurrenceWithdrawalInput[];
}>;

export type PGliteCanonicalOccurrenceSupersessionInput = Readonly<{
  withdrawnTransactionId: string;
  successorOccurrenceKey: string;
}>;

export type PGliteCanonicalOccurrenceWithdrawalInput = Readonly<{
  withdrawnTransactionId: string;
}>;

type WithdrawnMember = Readonly<{ withdrawnTransactionId: string }>;

/** One prior occurrence whose latest known query bucket the current capture queried again. */
export type PGliteExpectedOccurrence = Readonly<{
  occurrenceKey: string;
  /** The source record of the capture that last located this occurrence. */
  sourceRecordId: string;
  transactionId: string | null;
  partitionDate: string;
  fingerprint: string;
  bucketKey: string;
}>;

export type PGliteCanonicalCommitOptions = Readonly<{
  signal?: AbortSignal;
  /** Worker-local clock hook; never part of the serializable request. */
  clock?: () => number;
  /** A request's serializable timestamp, copied into the local transaction. */
  recordedAtUtcUs?: number;
  /** Worker-local current projection hook; never crosses the named IPC seam. */
  projection?: PGliteCanonicalProjectionHook;
}>;

export type PGliteCanonicalFinancialTransactionResult = Readonly<{
  transactionId: string;
  revisionId: string;
  sourceSequence: string;
  sourceOccurrenceKey: string;
  direction: "inflow" | "outflow";
  amount: Readonly<{ coefficient: string; scale: number }>;
  revisionCreated: boolean;
}>;

export type PGliteCanonicalFinancialCommitResult = Readonly<{
  captureId: string;
  commitSequence: number;
  transactions: readonly PGliteCanonicalFinancialTransactionResult[];
}>;

type SourceCaptureWrite = Readonly<{
  receipt: PGliteCanonicalSourceAdmissionReceipt;
  captureId: Uint8Array;
  scopeId: Uint8Array;
  commitId: Uint8Array;
  sourceConnectionId: Uint8Array;
  identityEpochId: Uint8Array;
  sourceSubjectId: Uint8Array;
  /** One id per evidence record, in evidence order: the record this Capture stored, or the stored one it reused. */
  sourceRecordIds: readonly Uint8Array[];
  sourceRecordIdsByOccurrence: ReadonlyMap<string, Uint8Array>;
  /**
   * Hex ids of the records this Capture reused instead of storing (ADR 0152).
   * No new revision, balance revision or conversion evidence may cite one.
   * Loan counterparty evidence is the one row that may: it names the record
   * and the Capture that sighted it, and its readers join that Capture only
   * for its observed time, never to the Capture that owns the record.
   */
  reusedSourceRecordIds: ReadonlySet<string>;
}>;

/**
 * Which of this Capture's Source Records rows a domain command writes after
 * the shared commit may cite. A record a new row cites is stored again, never
 * reused (ADR 0152), so a command names the occurrences its new rows cite, or
 * says `any` when it cannot tell before the records are stored.
 */
export type PGliteDomainRecordCitation = "none" | "any" | ReadonlySet<string>;

/** What a commit will write about its Capture's records, decided before any record is stored. */
type RecordCitationPlan = Readonly<{
  /** Occurrences a new row of this commit cites; `any` when a domain command may cite every record. */
  cited: ReadonlySet<string> | "any";
  /** Hex ids of the source assertions this commit's unchanged facts link each occurrence to. */
  linkedAssertions: ReadonlyMap<string, ReadonlySet<string>>;
}>;

const NOTHING_CITED: RecordCitationPlan = { cited: new Set(), linkedAssertions: new Map() };
const ANY_RECORD_CITED: RecordCitationPlan = { cited: "any", linkedAssertions: new Map() };

/** The plan, also citing every occurrence the domain command's own rows cite. */
function withDomainCitations(plan: RecordCitationPlan, domainRows: PGliteDomainRecordCitation): RecordCitationPlan {
  if (domainRows === "any" || plan.cited === "any") return ANY_RECORD_CITED;
  if (domainRows === "none") return plan;
  return { ...plan, cited: new Set([...plan.cited, ...domainRows]) };
}

/**
 * Internal worker-domain seam for typed extensions which must be committed
 * together with source evidence. The transaction capability stays inside the
 * worker; callers receive only the admitted identifiers needed to persist
 * their typed rows.
 */
export type PGliteCanonicalSourceCaptureTransactionResult = SourceCaptureWrite;

type Row = Readonly<Record<string, unknown>>;

/** Translate the repository's SQLite-style placeholders at the PGlite seam. */
async function txQuery<T>(
  transaction: PGliteTransaction,
  sql: string,
  params: readonly unknown[] = [],
): Promise<{ rows: readonly T[] }> {
  let index = 0;
  const postgresSql = sql.replace(/\?/gu, () => `$${++index}`);
  return transaction.query<T>(postgresSql, params);
}

async function first<T>(
  transaction: PGliteTransaction,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T | undefined> {
  return (await txQuery<T>(transaction, sql, params)).rows[0];
}

function uuidBytes(): Uint8Array {
  return Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex"));
}

function idString(value: unknown, label = "Canonical identity"): string {
  if (typeof value === "string") {
    const clean = value.toLowerCase().replace(/^\\x/u, "");
    if (/^[0-9a-f]{32}$/u.test(clean))
      return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
    if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(clean))
      return clean;
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const hex = Buffer.from(value).toString("hex");
    if (hex.length === 32)
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error(`${label} is not a UUID bytea value.`);
}

function bytesValue(value: unknown, label = "Canonical identity"): Uint8Array {
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const bytes = Uint8Array.from(value);
    if (bytes.length === 16) return bytes;
  }
  if (typeof value === "string") {
    const hex = value.replace(/^\\x/u, "");
    if (/^[0-9a-f]{32}$/iu.test(hex)) return Uint8Array.from(Buffer.from(hex, "hex"));
  }
  throw new Error(`${label} is not a UUID bytea value.`);
}

function hexId(value: unknown, label = "Canonical identity"): string {
  return Buffer.from(bytesValue(value, label)).toString("hex");
}

function integerValue(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${label} is invalid.`);
  return number;
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    throw new PGliteCanonicalSourceAdmissionError(
      "cancelled",
      "Canonical PGlite financial commit was cancelled.",
    );
}

/**
 * Domain extension writers use the same cancellation boundary as the generic
 * financial writer.  Keep the error shape stable when an extension finishes
 * its writes after the nested source commit has intentionally skipped the
 * projection refresh.
 */
export function assertPGliteCanonicalCommitNotCancelled(
  signal: AbortSignal | undefined,
): void {
  throwIfCancelled(signal);
}

function cloneEvidence(
  evidence: PGliteCanonicalSourceEvidence,
): PGliteCanonicalSourceEvidence {
  // Requests are serializable by contract. Snapshot before the first async
  // query so caller mutation cannot change the rows committed by the worker.
  return structuredClone(evidence);
}

function cloneFinancialRequest(
  request: PGliteCanonicalFinancialCommitRequest,
): PGliteCanonicalFinancialCommitRequest {
  return structuredClone(request);
}

function compactPayloadHash(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function canonicalBalanceInstant(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/u.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return value;
  const milliseconds = Date.parse(value);
  const seconds = Math.floor(milliseconds / 1000);
  const fraction = (match[2] ?? "").padEnd(9, "0").slice(0, 9);
  return `${new Date(seconds * 1000).toISOString().slice(0, 19)}.${fraction}Z`;
}

function canonicalBalanceObservationKey(
  observation: PGliteCanonicalBalanceObservationInput,
): string {
  const effectiveAt = canonicalBalanceInstant(observation.effectiveAt);
  return `sha256:${createHash("sha256")
    .update(
      `canonical/depository-balance-observation/v2|${observation.observationKey}|${observation.balanceKind}|${observation.currency}|${effectiveAt}`,
    )
    .digest("base64url")}`;
}

function sameFinancialRevision(
  row: Row,
  fact: PGliteCanonicalFinancialFactInput,
): boolean {
  return (
    String(row.amount_coefficient) === fact.amount.coefficient &&
    Number(row.amount_scale) === fact.amount.scale &&
    String(row.currency) === fact.currency &&
    String(row.direction) === fact.direction &&
    String(row.posting_status) === fact.postingStatus &&
    String(row.posting_origin) === fact.postingOrigin &&
    String(row.posting_basis) === fact.postingBasis &&
    String(row.posting_rule_version) === fact.postingRuleVersion &&
    (row.description == null ? null : String(row.description)) === (fact.description ?? null) &&
    String(row.economic_status) === fact.economicStatus &&
    String(row.administrative_state) === fact.administrativeState &&
    String(row.semantic_rule_version) === fact.semanticRuleVersion &&
    String(row.effective_on) === fact.effectiveOn &&
    String(row.transaction_date_time_local) === fact.transactionDateTimeLocal &&
    String(row.time_zone) === fact.timeZone &&
    String(row.time_precision) === fact.timePrecision &&
    String(row.time_origin) === fact.timeOrigin &&
    String(row.effective_time_basis) === fact.effectiveTimeBasis &&
    String(row.effective_time_rule_version) === fact.effectiveTimeRuleVersion &&
    Number(row.utc_instant_utc_us) === fact.utcInstantUtcUs
  );
}

function nullableStringValue(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function sameNullableAmount(
  coefficient: unknown,
  scale: unknown,
  expected: Readonly<{ coefficient: string; scale: number }> | null | undefined,
): boolean {
  if (expected === undefined || expected === null)
    return coefficient === null && scale === null;
  return String(coefficient) === expected.coefficient && Number(scale) === expected.scale;
}

function sameConversionEvidence(
  row: Row,
  conversion: NonNullable<PGliteCanonicalFinancialFactInput["conversionEvidence"]>,
): boolean {
  return (
    sameNullableAmount(row.original_amount_coefficient, row.original_amount_scale, conversion.originalAmount) &&
    nullableStringValue(row.original_currency) === conversion.originalCurrency &&
    sameNullableAmount(row.booked_amount_coefficient, row.booked_amount_scale, conversion.bookedAmount) &&
    nullableStringValue(row.booked_currency) === conversion.bookedCurrency &&
    sameNullableAmount(row.source_reported_rate_coefficient, row.source_reported_rate_scale, conversion.sourceReportedRate?.amount) &&
    nullableStringValue(row.source_reported_rate_base_currency) === (conversion.sourceReportedRate?.baseCurrency ?? null) &&
    nullableStringValue(row.source_reported_rate_quote_currency) === (conversion.sourceReportedRate?.quoteCurrency ?? null) &&
    nullableStringValue(row.source_reported_rate_date) === (conversion.sourceReportedRate?.observedOn ?? null) &&
    sameNullableAmount(row.implied_rate_coefficient, row.implied_rate_scale, conversion.impliedRate?.amount) &&
    nullableStringValue(row.implied_rate_base_currency) === (conversion.impliedRate?.baseCurrency ?? null) &&
    nullableStringValue(row.implied_rate_quote_currency) === (conversion.impliedRate?.quoteCurrency ?? null) &&
    nullableStringValue(row.implied_rate_date) === (conversion.impliedRate?.observedOn ?? null) &&
    nullableStringValue(row.comparison) === conversion.comparison &&
    sameNullableAmount(row.fee_amount_coefficient, row.fee_amount_scale, conversion.feeAmount) &&
    nullableStringValue(row.fee_currency) === (conversion.feeCurrency ?? null) &&
    nullableStringValue(row.evidence_origin) === conversion.evidenceOrigin
  );
}

function classifyDatabaseError(error: unknown): never {
  throw classifyPGliteCanonicalAdmissionError(error);
}

async function ensureSourceIdentity(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  commitId: Uint8Array,
): Promise<Readonly<{
  sourceConnectionId: Uint8Array;
  identityEpochId: Uint8Array;
  sourceSubjectId: Uint8Array;
}>> {
  const connectionRow = await first<{ source_connection_id: unknown }>(
    transaction,
    "SELECT source_connection_id FROM source_connections WHERE integration_namespace = ? AND source_connection_key = ?",
    [evidence.integrationNamespace, evidence.sourceConnectionKey],
  );
  const sourceConnectionId = connectionRow?.source_connection_id
    ? bytesValue(connectionRow.source_connection_id, "Source connection identity")
    : uuidBytes();
  if (!connectionRow)
    await txQuery(
      transaction,
      "INSERT INTO source_connections(source_connection_id, integration_namespace, source_connection_key, created_commit_id) VALUES (?, ?, ?, ?)",
      [sourceConnectionId, evidence.integrationNamespace, evidence.sourceConnectionKey, commitId],
    );

  const epochRow = await first<{ identity_epoch_id: unknown }>(
    transaction,
    "SELECT identity_epoch_id FROM identity_epochs WHERE source_connection_id = ? AND epoch_key = ?",
    [sourceConnectionId, evidence.identityEpoch],
  );
  const identityEpochId = epochRow?.identity_epoch_id
    ? bytesValue(epochRow.identity_epoch_id, "Identity epoch")
    : uuidBytes();
  if (!epochRow)
    await txQuery(
      transaction,
      "INSERT INTO identity_epochs(identity_epoch_id, source_connection_id, epoch_key, created_commit_id) VALUES (?, ?, ?, ?)",
      [identityEpochId, sourceConnectionId, evidence.identityEpoch, commitId],
    );

  const subjectRow = await first<{ source_subject_id: unknown }>(
    transaction,
    `SELECT source_subject_id FROM source_subjects
       WHERE source_connection_id = ? AND identity_epoch_id = ? AND stream = ?
         AND record_kind = ? AND subject_digest = ?`,
    [
      sourceConnectionId,
      identityEpochId,
      evidence.stream,
      evidence.recordKind,
      evidence.subjectDigest,
    ],
  );
  const sourceSubjectId = subjectRow?.source_subject_id
    ? bytesValue(subjectRow.source_subject_id, "Source subject identity")
    : uuidBytes();
  if (!subjectRow)
    await txQuery(
      transaction,
      `INSERT INTO source_subjects(
         source_subject_id, source_connection_id, identity_epoch_id, stream,
         record_kind, subject_digest, created_commit_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        sourceSubjectId,
        sourceConnectionId,
        identityEpochId,
        evidence.stream,
        evidence.recordKind,
        evidence.subjectDigest,
        commitId,
      ],
    );

  return { sourceConnectionId, identityEpochId, sourceSubjectId };
}

async function assertSourceRouteBinding(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceConnectionId: Uint8Array,
): Promise<void> {
  const route = await first<Row>(
    transaction,
    "SELECT integration_namespace, stream, contract_version FROM source_authority_routes WHERE authority_route = ?",
    [evidence.routeKey],
  );
  if (route && (
    String(route.integration_namespace) !== evidence.integrationNamespace ||
    String(route.stream) !== evidence.stream ||
    String(route.contract_version) !== evidence.contractVersion
  ))
    throw new PGliteCanonicalSourceAdmissionError(
      "authority-route-drift",
      "Authority route contract drifted in the PGlite baseline.",
    );
  const bindings = await txQuery<{ source_connection_id: unknown }>(
    transaction,
    "SELECT source_connection_id FROM source_route_bindings WHERE authority_route = ?",
    [evidence.routeKey],
  );
  if (bindings.rows.some((row) => idString(row.source_connection_id) !== idString(sourceConnectionId)))
    throw new PGliteCanonicalSourceAdmissionError(
      "authority-route-drift",
      "Authority route is bound to another source connection.",
    );
}

async function assertOccurrenceContinuity(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceSubjectId: Uint8Array,
): Promise<void> {
  for (const record of evidence.records) {
    const recordKind = evidence.recordKind;
    if (record.collisionKey !== undefined) {
      const collisions = await txQuery<{ occurrence_key: string | null }>(
        transaction,
        `SELECT occurrence_key FROM source_records
          WHERE source_subject_id = ? AND record_kind = ? AND collision_key = ?`,
        [sourceSubjectId, recordKind, record.collisionKey],
      );
      if (collisions.rows.some((row) => row.occurrence_key !== record.occurrenceKey))
        throw new PGliteCanonicalSourceAdmissionError(
          "occurrence-conflict",
          "Source collision key maps to another occurrence; overwrite is forbidden.",
        );
    }
    const prior = await txQuery<{
      provider_key: string | null;
      payload_json: string;
      occurrence_group_scope_key: string | null;
      occurrence_group_fingerprint: string | null;
      occurrence_group_partition_date: string | null;
      occurrence_group_ordinal: number | string | null;
    }>(
      transaction,
      `SELECT provider_key, payload_json,
              occurrence_group_scope_key, occurrence_group_fingerprint,
              occurrence_group_partition_date::text AS occurrence_group_partition_date,
              occurrence_group_ordinal
         FROM source_records
        WHERE source_subject_id = ? AND record_kind = ? AND occurrence_key = ?`,
      [sourceSubjectId, recordKind, record.occurrenceKey],
    );
    const revisableFields = canonicalSourceRouteRegistration(evidence.routeKey)?.revisablePayloadFields ?? [];
    const comparablePayloadJson = comparableOccurrencePayload(canonicalSourceRecordJson(record), revisableFields);
    for (const row of prior.rows) {
      const priorJson = comparableOccurrencePayload(row.payload_json, revisableFields);
      const providerMatches = row.provider_key === record.providerKey;
      const groupMatches = samePersistedOccurrenceGroup(row, record.occurrenceGroup);
      if (!providerMatches || !groupMatches || priorJson !== comparablePayloadJson) {
        throw new PGliteCanonicalSourceAdmissionError(
          "occurrence-conflict",
          "Source occurrence content or group identity overwrite is forbidden.",
          {
            conflictFields: [
              ...(providerMatches ? [] : ["providerKey"]),
              ...(groupMatches ? [] : ["occurrenceGroup"]),
              ...differingFields(JSON.parse(priorJson), JSON.parse(comparablePayloadJson)),
            ],
          },
        );
      }
    }
  }
}

function samePersistedOccurrenceGroup(
  prior: Readonly<{
    occurrence_group_scope_key: string | null;
    occurrence_group_fingerprint: string | null;
    occurrence_group_partition_date: string | null;
    occurrence_group_ordinal: number | string | null;
  }>,
  current: PGliteCanonicalSourceEvidence["records"][number]["occurrenceGroup"],
): boolean {
  if (current === undefined)
    return prior.occurrence_group_scope_key === null &&
      prior.occurrence_group_fingerprint === null &&
      prior.occurrence_group_partition_date === null &&
      prior.occurrence_group_ordinal === null;
  return prior.occurrence_group_scope_key === current.scopeKey &&
    prior.occurrence_group_fingerprint === current.fingerprint &&
    prior.occurrence_group_partition_date === current.partitionDate &&
    integerValue(prior.occurrence_group_ordinal, "Persisted occurrence group ordinal") === current.ordinal;
}

function canonicalOccurrencePayload(payloadJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch (cause) {
    throw new PGliteCanonicalSourceAdmissionError(
      "occurrence-conflict",
      "Source occurrence payload must be valid JSON; compatibility recovery is unsupported.",
      { cause },
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new PGliteCanonicalSourceAdmissionError(
      "occurrence-conflict",
      "Source occurrence payload must be an object.",
    );
  return canonicalJson(parsed as Record<string, unknown>);
}

function comparableOccurrencePayload(payloadJson: string, revisableFields: readonly string[]): string {
  const canonical = canonicalOccurrencePayload(payloadJson);
  if (revisableFields.length === 0) return canonical;
  const parsed = JSON.parse(canonical) as Record<string, unknown>;
  for (const field of revisableFields) {
    const [list, member] = field.split("[].");
    if (member === undefined) delete parsed[field];
    else for (const element of Array.isArray(parsed[list!]) ? parsed[list!] as Record<string, unknown>[] : []) delete element[member];
  }
  return canonicalJson(parsed);
}

/** The dotted paths at which two parsed payloads differ. A list is compared whole, so its path has no index. */
function differingFields(prior: unknown, current: unknown, path = ""): string[] {
  if (isPlainObject(prior) && isPlainObject(current)) {
    return [...new Set([...Object.keys(prior), ...Object.keys(current)])].sort()
      .flatMap((key) => differingFields(prior[key], current[key], path ? `${path}.${key}` : key));
  }
  return isDeepStrictEqual(prior, current) ? [] : [path];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A recapture that differs from an admitted occurrence only in the route's
 * revisable payload fields derives a new occurrence key, while its collision
 * key still names the admitted occurrence. Continue that occurrence so the
 * fact revises its transaction instead of conflicting (ADR 0055).
 */
async function continueRevisedOccurrences(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
): Promise<PGliteCanonicalFinancialCommitRequest> {
  const revisableFields = canonicalSourceRouteRegistration(request.capture.routeKey)?.revisablePayloadFields ?? [];
  if (revisableFields.length === 0) return request;
  const sourceSubjectId = await findPGliteSourceSubjectId(transaction, request.capture);
  if (!sourceSubjectId) return request;
  const continued = new Map<string, ContinuedOccurrence>();
  const records: PGliteCanonicalSourceEvidence["records"][number][] = [];
  for (const record of request.capture.records) {
    records.push(record);
    if (record.collisionKey === undefined || record.occurrenceGroup === undefined) continue;
    const prior = await txQuery<{
      occurrence_key: string | null;
      payload_json: string;
      occurrence_group_fingerprint: string | null;
    }>(
      transaction,
      `SELECT occurrence_key, payload_json, occurrence_group_fingerprint FROM source_records
        WHERE source_subject_id = ? AND record_kind = ? AND collision_key = ?`,
      [sourceSubjectId, request.capture.recordKind, record.collisionKey],
    );
    const priorKeys = new Set(prior.rows.map((row) => row.occurrence_key));
    const [priorKey] = priorKeys;
    const priorFingerprint = prior.rows[0]?.occurrence_group_fingerprint;
    if (priorKeys.size !== 1 || !priorKey || priorKey === record.occurrenceKey || !priorFingerprint) continue;
    const payload = comparableOccurrencePayload(canonicalSourceRecordJson(record), revisableFields);
    if (!prior.rows.every((row) => comparableOccurrencePayload(row.payload_json, revisableFields) === payload)) continue;
    continued.set(record.occurrenceKey, { occurrenceKey: priorKey, sourceSequence: priorKey });
    records[records.length - 1] = {
      ...record,
      occurrenceKey: priorKey,
      occurrenceGroup: { ...record.occurrenceGroup, fingerprint: priorFingerprint },
    };
  }
  return withContinuedOccurrences(request, records, continued);
}

type StoredOccurrence = Readonly<{
  occurrence_key: string;
  collision_key: string;
  provider_key: string;
  content_hash: string;
  payload_json: string;
}>;

/** A transaction by the occurrence whose content it has now. */
type HeldTransaction = Readonly<{
  occurrence_key: string;
  transaction_id: string;
  /** The identity of the transaction in its account. */
  source_sequence: string;
  /** The source still supports the transaction. */
  supported: boolean;
}>;

type AdmittedOccurrence = StoredOccurrence & Readonly<{
  held: HeldTransaction | null;
  /** The person edited the transaction, even if they took the edits back. */
  edited: boolean;
  /** The edits that stand, if any. */
  edits: string | null;
}>;

/**
 * Every occurrence admitted for a subject, by its latest record. The one to
 * keep among alike ones comes first: one a person edited, then one the source
 * supports, then one whose edits stand, then the first admitted.
 */
async function listAdmittedOccurrences(
  transaction: PGliteTransaction,
  sourceSubjectId: Uint8Array,
  recordKind: string,
): Promise<readonly AdmittedOccurrence[]> {
  const stored = await txQuery<StoredOccurrence>(
    transaction,
    `SELECT DISTINCT ON (record.occurrence_key)
            record.occurrence_key, record.collision_key, record.provider_key,
            record.content_hash, record.payload_json
       FROM source_records record
       JOIN canonical_commits record_commit ON record_commit.commit_id = record.commit_id
      WHERE record.source_subject_id = ? AND record.record_kind = ?
      ORDER BY record.occurrence_key, record_commit.commit_sequence DESC`,
    [sourceSubjectId, recordKind],
  );
  // Before ADR 0126 a transaction was identified by its place in the list, not by
  // its occurrence. The record linked to it last names the occurrence: another row
  // that took over the place made no new revision when only its balance differed.
  // A store has no statistics to plan a join of both reads by, so they stay apart.
  const transactions = await txQuery<HeldTransaction>(
    transaction,
    `SELECT record.occurrence_key, encode(financial.transaction_id, 'hex')::uuid::text AS transaction_id, financial.source_sequence,
            COALESCE((SELECT transition.event_kind
                        FROM assertion_transitions transition
                        JOIN canonical_commits transition_commit ON transition_commit.commit_id = transition.commit_id
                       WHERE transition.assertion_id = linked.assertion_id
                       ORDER BY transition_commit.commit_sequence DESC, encode(transition.event_id, 'hex') DESC
                       LIMIT 1), 'observed') <> 'withdrawn' AS supported
       FROM financial_transactions financial
       JOIN canonical_commits created ON created.commit_id = financial.created_commit_id
       JOIN LATERAL (
         SELECT provenance.assertion_id, provenance.source_record_id
           FROM assertions assertion
           JOIN transaction_revisions revision ON revision.revision_id = assertion.revision_id
           JOIN assertion_provenance provenance ON provenance.assertion_id = assertion.assertion_id
           JOIN canonical_commits link_commit ON link_commit.commit_id = provenance.commit_id
          WHERE assertion.transaction_id = financial.transaction_id
            AND assertion.origin = 'source' AND assertion.field_name = 'transaction_revision'
            AND provenance.source_record_id IS NOT NULL
          ORDER BY revision.revision_number DESC, link_commit.commit_sequence DESC
          LIMIT 1
       ) linked ON TRUE
       JOIN source_records record ON record.source_record_id = linked.source_record_id
      WHERE financial.account_id IN (
              SELECT scope.account_id
                FROM source_captures capture
                JOIN capture_scopes scope ON scope.capture_id = capture.capture_id
               WHERE capture.source_subject_id = ?)
        AND record.source_subject_id = ? AND record.record_kind = ?
      ORDER BY created.commit_sequence, record.occurrence_key`,
    [sourceSubjectId, sourceSubjectId, recordKind],
  );
  const edits = await readUserEdits(transaction, transactions.rows.map((row) => row.transaction_id));
  const admittedOrder = new Map(transactions.rows.map((row, index) => [row.occurrence_key, index]));
  const rank = (row: AdmittedOccurrence) =>
    Number(row.edited) * 4 + Number(row.held?.supported ?? false) * 2 + Number(row.edits !== null);
  const order = (row: AdmittedOccurrence) => admittedOrder.get(row.occurrence_key) ?? transactions.rows.length;
  return stored.rows
    .map((row) => {
      const held = transactions.rows[admittedOrder.get(row.occurrence_key) ?? -1] ?? null;
      const id = held?.transaction_id ?? "";
      return { ...row, held, edited: edits.has(id), edits: edits.get(id) ?? null };
    })
    .sort((left, right) => rank(right) - rank(left) || order(left) - order(right));
}

/** Pair each row with one of as many priors, the exactly alike ones first. */
function pairRows<Row, Prior>(
  rows: readonly Row[],
  priors: readonly Prior[],
  exactlyAlike: (row: Row, prior: Prior) => boolean,
): (readonly [Row, Prior])[] {
  const open = priors.slice(0, rows.length);
  const exact = rows.map((row) => {
    const at = open.findIndex((prior) => exactlyAlike(row, prior));
    return at === -1 ? undefined : open.splice(at, 1)[0];
  });
  return rows.flatMap((row, index) => {
    const prior = exact[index] ?? open.shift();
    return prior === undefined ? [] : [[row, prior] as const];
  });
}

/**
 * Recognize each row of a route without row identities by its content, so it
 * continues the occurrence it was admitted under (ADR 0180). Rows alike but for
 * what the provider may revise are paired first, then rows alike in the matched
 * fields. Where those do not hold the date, only an occurrence dated inside the
 * range is matched: a complete range must still hold it, so one it lacks was
 * rewritten by the provider. The occurrence guard then refuses and names the
 * change, or a revisable field revises the transaction, instead of a second
 * transaction being added. Among alike occurrences the ones to keep are
 * continued, even where another one has the text the provider gives now. Of
 * those, each row continues the one it is wholly alike, if there is one.
 */
async function continueOccurrencesByContent(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
): Promise<PGliteCanonicalFinancialCommitRequest> {
  const registration = canonicalSourceRouteRegistration(request.capture.routeKey);
  const continuity = registration?.contentContinuity;
  if (!continuity) return request;
  const sourceSubjectId = await findPGliteSourceSubjectId(transaction, request.capture);
  if (!sourceSubjectId) return request;
  // A payload without a matched field, as an older contract stored it, is never
  // recognized. A malformed one is left to the occurrence guard.
  const recognizable = (payloadJson: string) => {
    try {
      const payload: unknown = JSON.parse(payloadJson);
      return isPlainObject(payload) && continuity.matchedBy.every((field) => payload[field] !== undefined);
    } catch {
      return false;
    }
  };
  const occurrences = await listAdmittedOccurrences(transaction, sourceSubjectId, request.capture.recordKind);
  const admitted = occurrences.filter((row) => recognizable(row.payload_json));
  const admittedKeys = new Set(occurrences.map((row) => row.occurrence_key));
  const capturedKeys = new Set(request.capture.records.map((record) => record.occurrenceKey));
  const unclaimed = new Set(admitted.filter((row) => !capturedKeys.has(row.occurrence_key)));
  const records = [...request.capture.records];
  const continued = new Map<string, ContinuedOccurrence>();
  const wholeRow = (payloadJson: string) => comparableOccurrencePayload(payloadJson, continuity.keyFields);
  const unrevisableRow = (payloadJson: string) =>
    comparableOccurrencePayload(payloadJson, [...continuity.keyFields, ...registration.revisablePayloadFields ?? []]);
  const matchedFields = (payloadJson: string) => {
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    return canonicalJson(Object.fromEntries(continuity.matchedBy.map((field) => [field, payload[field] ?? null])));
  };
  const { startDate, endDate } = request.capture.scope;
  const insideRange = (payloadJson: string) => {
    if (!continuity.datePath) return true;
    const date = continuity.datePath.reduce<unknown>(
      (value, key) => isPlainObject(value) ? value[key] : undefined,
      JSON.parse(payloadJson),
    );
    return typeof date === "string" && startDate <= date && date <= endDate;
  };
  for (const likeness of [unrevisableRow, matchedFields]) {
    const candidates = Map.groupBy(
      [...unclaimed].filter((row) => likeness === unrevisableRow || insideRange(row.payload_json)),
      (row) => likeness(row.payload_json),
    );
    const unmatched = Map.groupBy(
      [...records.entries()]
        .filter(([, record]) => !admittedKeys.has(record.occurrenceKey))
        .map(([index, record]) => ({ index, record, payloadJson: canonicalSourceRecordJson(record) })),
      (row) => likeness(row.payloadJson),
    );
    const pairs = [...unmatched].flatMap(([content, alike]) =>
      pairRows(alike, candidates.get(content) ?? [], (row, prior) => wholeRow(row.payloadJson) === wholeRow(prior.payload_json)));
    for (const [{ index, record, payloadJson }, prior] of pairs) {
      unclaimed.delete(prior);
      continued.set(record.occurrenceKey, {
        occurrenceKey: prior.occurrence_key,
        sourceSequence: prior.held?.source_sequence ?? prior.occurrence_key,
      });
      const priorPayload = JSON.parse(prior.payload_json) as Record<string, unknown>;
      // A row wholly alike is the stored payload, byte for byte.
      const content = wholeRow(payloadJson) === wholeRow(prior.payload_json)
        ? { contentHash: prior.content_hash, compactJson: prior.payload_json }
        : {
            contentHash: record.contentHash,
            compactJson: JSON.stringify({
              ...JSON.parse(payloadJson) as Record<string, unknown>,
              ...Object.fromEntries(continuity.keyFields
                .filter((field) => field in priorPayload)
                .map((field) => [field, priorPayload[field]])),
            }),
          };
      // The sequence stays this capture's own: two rows admitted by different
      // captures may have had the same one, and a capture lists each once.
      records[index] = {
        ...record,
        ...content,
        occurrenceKey: prior.occurrence_key,
        collisionKey: prior.collision_key,
        providerKey: prior.provider_key,
        compact: JSON.parse(content.compactJson) as Record<string, unknown>,
      };
    }
  }
  const continuedRequest = withContinuedOccurrences(request, records, continued);
  if (request.withdrawalPolicy !== "allow-inference") return continuedRequest;
  const copies = await listSurplusCopies(
    transaction,
    sourceSubjectId,
    request.capture.recordKind,
    admitted,
    records.map((record) => ({ occurrenceKey: record.occurrenceKey, content: matchedFields(canonicalSourceRecordJson(record)) })),
    matchedFields,
  );
  if (copies.length === 0) return continuedRequest;
  return {
    ...continuedRequest,
    occurrenceWithdrawals: [
      ...(continuedRequest.occurrenceWithdrawals ?? []),
      ...copies.map((withdrawnTransactionId) => ({ withdrawnTransactionId })),
    ],
  };
}

/**
 * The transactions that only repeat another one of the same account (ADR 0181).
 * Alike rows are as many transactions as the most any one capture ever listed
 * together, withdrawn ones included. The ledger holds more when captures keyed
 * the same row differently. An edited transaction is listed only if one that
 * stays has the same edits.
 */
async function listSurplusCopies(
  transaction: PGliteTransaction,
  sourceSubjectId: Uint8Array,
  recordKind: string,
  admitted: readonly AdmittedOccurrence[],
  captured: readonly Readonly<{ occurrenceKey: string; content: string }>[],
  contentOf: (payloadJson: string) => string,
): Promise<string[]> {
  const capturedKeys = new Set(captured.map((row) => row.occurrenceKey));
  const capturedCount = new Map<string, number>();
  for (const row of captured) capturedCount.set(row.content, (capturedCount.get(row.content) ?? 0) + 1);
  const contentByKey = new Map<string, string>();
  const repeated: (readonly [content: string, alike: readonly AdmittedOccurrence[]])[] = [];
  for (const [content, all] of Map.groupBy(admitted, (row) => contentOf(row.payload_json))) {
    const alike = all.filter((row) => row.held?.supported || capturedKeys.has(row.occurrence_key));
    if (alike.length <= Math.max(1, capturedCount.get(content) ?? 0)) continue;
    repeated.push([content, alike]);
    for (const row of all) contentByKey.set(row.occurrence_key, content);
  }
  if (repeated.length === 0) return [];
  const listed = await txQuery<{ capture_id: string; occurrence_key: string }>(
    transaction,
    `SELECT DISTINCT encode(capture.capture_id, 'hex') AS capture_id, record.occurrence_key
       FROM source_captures capture
       JOIN LATERAL (${captureSourceRecordIdsSql("capture.capture_id")}) member ON TRUE
       JOIN source_records record ON record.source_record_id = member.source_record_id
      WHERE capture.source_subject_id = ? AND capture.record_kind = ?
        AND record.occurrence_key IN (${TEXT_VALUES_SQL})`,
    [sourceSubjectId, recordKind, JSON.stringify([...contentByKey.keys()])],
  );
  const mostListed = new Map(repeated.map(([content]) => [content, Math.max(1, capturedCount.get(content) ?? 0)]));
  for (const rows of Map.groupBy(listed.rows, (row) => row.capture_id).values())
    for (const [content, alike] of Map.groupBy(rows, (row) => contentByKey.get(row.occurrence_key)!))
      mostListed.set(content, Math.max(mostListed.get(content)!, alike.length));
  return repeated.flatMap(([content, alike]) => {
    const listedNow = alike.filter((row) => capturedKeys.has(row.occurrence_key));
    const rest = alike.filter((row) => !capturedKeys.has(row.occurrence_key));
    const others = Math.max(0, mostListed.get(content)! - listedNow.length);
    const stayingEdits = new Set([...listedNow, ...rest.slice(0, others)].map((row) => row.edits));
    return rest.slice(others).flatMap((row) =>
      row.held === null || (row.edits !== null && !stayingEdits.has(row.edits)) ? [] : [row.held.transaction_id]);
  });
}

/** The admitted occurrence a captured row continues, and the identity of its transaction in the account. */
type ContinuedOccurrence = Readonly<{ occurrenceKey: string; sourceSequence: string }>;

/** The request with its records replaced, and the facts and supersessions that name a continued record re-keyed. */
function withContinuedOccurrences(
  request: PGliteCanonicalFinancialCommitRequest,
  records: PGliteCanonicalSourceEvidence["records"],
  continued: ReadonlyMap<string, ContinuedOccurrence>,
): PGliteCanonicalFinancialCommitRequest {
  if (continued.size === 0) return request;
  // A fact keyed apart from its occurrence would open a second transaction.
  if (request.transactions.some((fact) => continued.has(fact.sourceOccurrenceKey) && fact.sourceSequence !== fact.sourceOccurrenceKey))
    throw new PGliteCanonicalSourceAdmissionError(
      "occurrence-conflict",
      "A continued occurrence requires its fact to be keyed by that occurrence.",
    );
  return {
    ...request,
    capture: { ...request.capture, records },
    transactions: request.transactions.map((fact) => {
      const prior = continued.get(fact.sourceOccurrenceKey);
      return prior ? { ...fact, sourceOccurrenceKey: prior.occurrenceKey, sourceSequence: prior.sourceSequence } : fact;
    }),
    ...(request.occurrenceSupersessions
      ? {
          occurrenceSupersessions: request.occurrenceSupersessions.map((entry) => ({
            ...entry,
            successorOccurrenceKey: continued.get(entry.successorOccurrenceKey)?.occurrenceKey ?? entry.successorOccurrenceKey,
          })),
        }
      : {}),
  };
}

function canonicalJson(value: Record<string, unknown>): string {
  // The validator has already rejected unsupported values. Sorting here makes
  // recaptures with equivalent object property order idempotent.
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(normalize);
    if (entry !== null && typeof entry === "object")
      return Object.fromEntries(
        Object.entries(entry as Record<string, unknown>)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nested]) => [key, normalize(nested)]),
      );
    return entry;
  };
  return JSON.stringify(normalize(value));
}

async function assertOccurrenceGroupContinuity(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceSubjectId: Uint8Array,
  withdrawnMembers: readonly WithdrawnMember[] | undefined,
): Promise<void> {
  const coverage = evidence.occurrenceGroupCoverage;
  // A point-in-time holding/balance snapshot does not claim transaction
  // history completeness, even when this route also carries transaction
  // history on other captures. Only a complete bounded history capture can
  // compare a missing group proof with earlier group counts.
  if (evidence.scope.kind !== "bounded-range" || evidence.scope.completeness !== "complete-range")
    return;
  const dateFormat = evidence.scope.dateFormat ?? "YYYYMMDD";
  const scopeStart = normalizeSourceScopeDate(evidence.scope.startDate, dateFormat);
  const scopeEnd = normalizeSourceScopeDate(evidence.scope.endDate, dateFormat);
  if (coverage === undefined) {
    const priorCoverage = await first<{ exists: boolean }>(
      transaction,
      `SELECT EXISTS (
         SELECT 1 FROM source_occurrence_group_coverages
          WHERE source_subject_id = ? AND record_kind = ? AND contract_version = ?
            AND scope_start <= ?::date AND ?::date <= scope_end
       ) AS exists`,
      [sourceSubjectId, evidence.recordKind, evidence.contractVersion, scopeEnd, scopeStart],
    );
    if (priorCoverage?.exists)
      throw new PGliteCanonicalSourceAdmissionError(
        "occurrence-conflict",
        "A source with prior occurrence groups must preserve complete group coverage.",
      );
    return;
  }

  const currentCounts = new Map<string, number>();
  for (const record of evidence.records) {
    const group = record.occurrenceGroup;
    if (!group) continue;
    const key = occurrenceGroupCountKey(group.scopeKey, group.partitionDate, group.fingerprint);
    currentCounts.set(key, (currentCounts.get(key) ?? 0) + 1);
  }

  const withdrawn = new Set(
    (withdrawnMembers ?? []).map((entry) => entry.withdrawnTransactionId),
  );
  for (const entry of coverage) {
    const priorGroups = new Map<string, number>();
    if (entry.bucketKeys === undefined) {
      const rows = await txQuery<{
        partition_date: string;
        fingerprint: string;
        occurrence_count: number | string;
      }>(
        transaction,
        `SELECT group_count.partition_date::text AS partition_date,
                group_count.fingerprint,
                MAX(group_count.occurrence_count) AS occurrence_count
           FROM source_occurrence_group_counts group_count
           JOIN source_occurrence_group_coverages group_coverage
             ON group_coverage.coverage_id = group_count.coverage_id
          WHERE group_coverage.source_subject_id = ?
            AND group_coverage.record_kind = ?
            AND group_coverage.scope_key = ?
            AND group_coverage.contract_version = ?
            AND group_count.partition_date BETWEEN ?::date AND ?::date
          GROUP BY group_count.partition_date, group_count.fingerprint`,
        [
          sourceSubjectId,
          evidence.recordKind,
          entry.scopeKey,
          entry.contractVersion,
          entry.startDate,
          entry.endDate,
        ],
      );
      for (const row of rows.rows)
        priorGroups.set(
          occurrenceGroupCountKey(entry.scopeKey, row.partition_date, row.fingerprint),
          integerValue(row.occurrence_count, "Occurrence group count"),
        );
    } else {
      const expected = await listPGliteExpectedOccurrences(
        transaction,
        sourceSubjectId,
        evidence.recordKind,
        entry,
      );
      for (const occurrence of expected) {
        if (occurrence.transactionId !== null && withdrawn.has(occurrence.transactionId)) continue;
        const key = occurrenceGroupCountKey(entry.scopeKey, occurrence.partitionDate, occurrence.fingerprint);
        priorGroups.set(key, (priorGroups.get(key) ?? 0) + 1);
      }
    }
    for (const [key, priorCount] of priorGroups) {
      if ((currentCounts.get(key) ?? 0) < priorCount)
        throw new PGliteCanonicalSourceAdmissionError(
          "occurrence-conflict",
          "A complete occurrence group cannot lose members without correction evidence.",
        );
    }
  }
}

/**
 * Prior occurrences whose absence from this capture would be evidence. Each
 * occurrence is located by the query bucket of its most recent inventoried
 * capture; it is expected again only when the current capture queried that
 * bucket. A member already withdrawn from source support is not expected.
 */
export async function listPGliteExpectedOccurrences(
  transaction: PGliteTransaction,
  sourceSubjectId: Uint8Array,
  recordKind: string,
  coverage: Readonly<{
    scopeKey: string;
    contractVersion: string;
    bucketKeys?: readonly string[];
  }>,
): Promise<readonly PGliteExpectedOccurrence[]> {
  const bucketKeys = coverage.bucketKeys ?? [];
  if (bucketKeys.length === 0) return [];
  const rows = await txQuery<{
    occurrence_key: string;
    source_record_id: unknown;
    transaction_id: unknown;
    partition_date: string;
    fingerprint: string;
    bucket_key: string;
  }>(
    transaction,
    `SELECT latest.occurrence_key, latest.source_record_id, latest.transaction_id,
            latest.partition_date, latest.fingerprint, latest.bucket_key
       FROM (
         SELECT DISTINCT ON (source_record.occurrence_key)
                source_record.occurrence_key,
                source_record.source_record_id,
                assertion.transaction_id,
                source_record.occurrence_group_partition_date::text AS partition_date,
                source_record.occurrence_group_fingerprint AS fingerprint,
                source_record.occurrence_group_bucket_key AS bucket_key
           FROM source_records source_record
           JOIN source_occurrence_group_coverages group_coverage
             ON group_coverage.capture_id = source_record.capture_id
            AND group_coverage.scope_key = source_record.occurrence_group_scope_key
           JOIN canonical_commits commit_row
             ON commit_row.commit_id = source_record.commit_id
           LEFT JOIN assertion_provenance provenance
             ON provenance.source_record_id = source_record.source_record_id
            AND provenance.run_id IS NULL
            AND provenance.enrichment_run_id IS NULL
            AND provenance.coordinate_id IS NULL
           LEFT JOIN assertions assertion
             ON assertion.assertion_id = provenance.assertion_id
            AND assertion.origin = 'source'
            AND assertion.field_name = 'transaction_revision'
          WHERE source_record.source_subject_id = ?
            AND source_record.record_kind = ?
            AND source_record.occurrence_group_scope_key = ?
            AND group_coverage.contract_version = ?
            AND group_coverage.bucket_inventory_json IS NOT NULL
          ORDER BY source_record.occurrence_key,
                   commit_row.commit_sequence DESC,
                   (assertion.transaction_id IS NULL),
                   assertion.transaction_id,
                   source_record.source_record_id DESC
       ) latest
      WHERE latest.bucket_key IN (${bucketKeys.map(() => "?").join(",")})
        AND NOT EXISTS (
          SELECT 1
            FROM assertions withdrawn_assertion
           WHERE withdrawn_assertion.transaction_id = latest.transaction_id
             AND withdrawn_assertion.origin = 'source'
             AND withdrawn_assertion.field_name = 'transaction_revision'
             AND (
               SELECT transition.event_kind
                 FROM assertion_transitions transition
                 JOIN canonical_commits transition_commit
                   ON transition_commit.commit_id = transition.commit_id
                WHERE transition.assertion_id = withdrawn_assertion.assertion_id
                ORDER BY transition_commit.commit_sequence DESC,
                         encode(transition.event_id, 'hex') DESC
                LIMIT 1
             ) = 'withdrawn'
        )`,
    [sourceSubjectId, recordKind, coverage.scopeKey, coverage.contractVersion, ...bucketKeys],
  );
  return rows.rows.map((row) => ({
    occurrenceKey: row.occurrence_key,
    sourceRecordId: idString(row.source_record_id, "Occurrence source record identity"),
    transactionId: row.transaction_id == null ? null : idString(row.transaction_id, "Occurrence transaction identity"),
    partitionDate: row.partition_date,
    fingerprint: row.fingerprint,
    bucketKey: row.bucket_key,
  }));
}

/** The admitted source subject for this evidence, or undefined before its first capture. */
export async function findPGliteSourceSubjectId(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
): Promise<Uint8Array | undefined> {
  const row = await first<{ source_subject_id: unknown }>(
    transaction,
    `SELECT subject.source_subject_id
       FROM source_subjects subject
       JOIN source_connections connection
         ON connection.source_connection_id = subject.source_connection_id
       JOIN identity_epochs epoch
         ON epoch.identity_epoch_id = subject.identity_epoch_id
      WHERE connection.integration_namespace = ?
        AND connection.source_connection_key = ?
        AND epoch.epoch_key = ?
        AND subject.stream = ?
        AND subject.record_kind = ?
        AND subject.subject_digest = ?`,
    [
      evidence.integrationNamespace,
      evidence.sourceConnectionKey,
      evidence.identityEpoch,
      evidence.stream,
      evidence.recordKind,
      evidence.subjectDigest,
    ],
  );
  return row?.source_subject_id ? bytesValue(row.source_subject_id, "Source subject identity") : undefined;
}

async function persistOccurrenceGroupCoverage(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceSubjectId: Uint8Array,
  captureId: Uint8Array,
  commitId: Uint8Array,
): Promise<void> {
  const coverage = evidence.occurrenceGroupCoverage;
  if (coverage === undefined) return;

  const counts = new Map<string, Readonly<{
    scopeKey: string;
    partitionDate: string;
    fingerprint: string;
    bucketKey: string;
    count: number;
  }>>();
  for (const record of evidence.records) {
    const group = record.occurrenceGroup;
    if (!group) continue;
    const bucketKey = record.occurrenceGroupBucketKey ?? "";
    const key = JSON.stringify([
      group.scopeKey,
      group.partitionDate,
      group.fingerprint,
      bucketKey,
    ]);
    const prior = counts.get(key);
    counts.set(key, {
      scopeKey: group.scopeKey,
      partitionDate: group.partitionDate,
      fingerprint: group.fingerprint,
      bucketKey,
      count: (prior?.count ?? 0) + 1,
    });
  }

  for (const entry of coverage) {
    const coverageId = uuidBytes();
    await txQuery(
      transaction,
      `INSERT INTO source_occurrence_group_coverages(
         coverage_id, capture_id, source_subject_id, record_kind, scope_key,
         scope_start, scope_end, contract_version, bucket_inventory_json, commit_id
       ) VALUES (?, ?, ?, ?, ?, ?::date, ?::date, ?, ?, ?)`,
      [
        coverageId,
        captureId,
        sourceSubjectId,
        evidence.recordKind,
        entry.scopeKey,
        entry.startDate,
        entry.endDate,
        entry.contractVersion,
        entry.bucketKeys === undefined
          ? null
          : canonicalOccurrenceGroupBucketInventory(entry.bucketKeys),
        commitId,
      ],
    );
    const covered = [...counts.values()].filter((group) =>
      group.scopeKey === entry.scopeKey &&
      (entry.bucketKeys === undefined
        ? group.partitionDate >= entry.startDate && group.partitionDate <= entry.endDate
        : entry.bucketKeys.includes(group.bucketKey)));
    if (covered.length === 0) continue;
    // The member-loss guard reads the highest count stored for a subject,
    // record kind, scope key, contract version, date and fingerprint, so a
    // count that does not raise that maximum adds nothing (ADR 0152).
    const dates = covered.map((group) => group.partitionDate).sort();
    const stored = await txQuery<{ partition_date: string; fingerprint: string; occurrence_count: number | string }>(
      transaction,
      `SELECT group_count.partition_date::text AS partition_date,
              group_count.fingerprint,
              MAX(group_count.occurrence_count) AS occurrence_count
         FROM source_occurrence_group_counts group_count
         JOIN source_occurrence_group_coverages group_coverage
           ON group_coverage.coverage_id = group_count.coverage_id
        WHERE group_coverage.source_subject_id = ?
          AND group_coverage.record_kind = ?
          AND group_coverage.scope_key = ?
          AND group_coverage.contract_version = ?
          AND group_count.partition_date BETWEEN ?::date AND ?::date
        GROUP BY group_count.partition_date, group_count.fingerprint`,
      [sourceSubjectId, evidence.recordKind, entry.scopeKey, entry.contractVersion, dates[0], dates[dates.length - 1]],
    );
    const storedMaximum = new Map(stored.rows.map((row) => [
      occurrenceGroupCountKey(entry.scopeKey, row.partition_date, row.fingerprint),
      integerValue(row.occurrence_count, "Occurrence group count"),
    ]));
    for (const group of covered) {
      const partition = occurrenceGroupCountKey(entry.scopeKey, group.partitionDate, group.fingerprint);
      if (group.count <= (storedMaximum.get(partition) ?? 0)) continue;
      storedMaximum.set(partition, group.count);
      await txQuery(
        transaction,
        `INSERT INTO source_occurrence_group_counts(
           observation_id, coverage_id, partition_date, fingerprint, bucket_key,
           occurrence_count
         ) VALUES (?, ?, ?::date, ?, ?, ?)`,
        [uuidBytes(), coverageId, group.partitionDate, group.fingerprint, group.bucketKey, group.count],
      );
    }
  }
}

function occurrenceGroupCountKey(scopeKey: string, date: string, fingerprint: string): string {
  return JSON.stringify([scopeKey, date, fingerprint]);
}

function normalizeSourceScopeDate(
  value: string,
  format: "YYYYMMDD" | "YYYY-MM-DD",
): string {
  return format === "YYYYMMDD"
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : value;
}

/** `IN (...)` operands read from one JSON array parameter, so a large capture needs no placeholder per value. */
const TEXT_VALUES_SQL = "SELECT jsonb_array_elements_text(?::jsonb)";
const HEX_ID_VALUES_SQL = "SELECT decode(hex_id, 'hex') FROM jsonb_array_elements_text(?::jsonb) AS hex_id";

/** The plan and the write must agree: a row written now may cite only a record this Capture stored. */
export function assertPGliteStoredByThisCapture(capture: SourceCaptureWrite, sourceRecordId: Uint8Array, row: string): void {
  if (capture.reusedSourceRecordIds.has(hexId(sourceRecordId)))
    throw new Error(`A reused Source Record cannot back ${row}.`);
}

/** The stored financial account a capture's source account key names, before the capture is admitted. */
export async function findPGliteFinancialAccountId(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceAccountKey: string,
): Promise<Uint8Array | undefined> {
  const account = await first<{ account_id: unknown }>(
    transaction,
    `SELECT account.account_id
       FROM financial_accounts account
       JOIN source_connections connection
         ON connection.source_connection_id = account.source_connection_id
       JOIN identity_epochs epoch
         ON epoch.identity_epoch_id = account.identity_epoch_id
      WHERE connection.integration_namespace = ?
        AND connection.source_connection_key = ?
        AND epoch.epoch_key = ?
        AND account.stream = ?
        AND account.source_account_key = ?`,
    [
      evidence.integrationNamespace,
      evidence.sourceConnectionKey,
      evidence.identityEpoch,
      evidence.stream,
      sourceAccountKey,
    ],
  );
  return account ? bytesValue(account.account_id, "Financial account identity") : undefined;
}

/**
 * Which occurrences the shared financial commit will cite from a new row, and
 * which source assertions its unchanged facts link each occurrence to. It
 * reads what commitFinancialFacts and persistBalanceObservations will read,
 * before the capture's records are stored (ADR 0152).
 */
async function planFinancialCitations(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
): Promise<RecordCitationPlan> {
  const cited = new Set<string>();
  const linkedAssertions = new Map<string, Set<string>>();
  const accountId = await findPGliteFinancialAccountId(transaction, request.capture, request.account.sourceAccountKey);
  const account = accountId && { account_id: accountId };
  const latestRevisions = new Map<string, Row>();
  if (account && request.transactions.length > 0) {
    const rows = await txQuery<Row>(
      transaction,
      `SELECT DISTINCT ON (financial.source_sequence)
              revision.*,
              financial.source_sequence,
              assertion.assertion_id AS source_assertion_id,
              EXISTS (
                SELECT 1 FROM transaction_conversion_evidence conversion
                 WHERE conversion.revision_id = revision.revision_id
              ) AS has_conversion_evidence
         FROM financial_transactions financial
         JOIN transaction_revisions revision
           ON revision.transaction_id = financial.transaction_id
         LEFT JOIN assertions assertion
           ON assertion.origin = 'source' AND assertion.revision_id = revision.revision_id
        WHERE financial.account_id = ?
          AND financial.source_sequence IN (${TEXT_VALUES_SQL})
        ORDER BY financial.source_sequence, revision.revision_number DESC`,
      [account.account_id, JSON.stringify(request.transactions.map((fact) => fact.sourceSequence))],
    );
    for (const row of rows.rows) latestRevisions.set(String(row.source_sequence), row);
  }
  for (const fact of request.transactions) {
    const latest = latestRevisions.get(fact.sourceSequence);
    const unchanged = latest !== undefined &&
      latest.source_assertion_id != null &&
      sameFinancialRevision(latest, fact) &&
      (fact.conversionEvidence == null || latest.has_conversion_evidence === true);
    if (!unchanged) {
      cited.add(fact.sourceOccurrenceKey);
      continue;
    }
    const linked = linkedAssertions.get(fact.sourceOccurrenceKey) ?? new Set<string>();
    linked.add(hexId(latest.source_assertion_id, "Financial assertion identity"));
    linkedAssertions.set(fact.sourceOccurrenceKey, linked);
  }
  for (const observation of request.balanceObservations ?? []) {
    const currency = observation.currency.toUpperCase();
    const measured = account && await first<Row>(
      transaction,
      `SELECT 1 AS measured
         FROM balance_observation_revisions revision
        WHERE revision.observation_id = (
                SELECT observation_id FROM balance_observations
                 WHERE account_id = ? AND observation_key = ? AND balance_kind = ? AND balance_currency = ?
                 ORDER BY observation_id LIMIT 1
              )
          AND revision.currency = ? AND revision.effective_at = ?`,
      [
        account.account_id,
        canonicalBalanceObservationKey({ ...observation, currency }),
        observation.balanceKind,
        currency,
        currency,
        canonicalBalanceInstant(observation.effectiveAt),
      ],
    );
    if (!measured) cited.add(observation.sourceOccurrenceKey);
  }
  return { cited, linkedAssertions };
}

type CoverageShapeEntry = Readonly<{
  scopeKey: string;
  contractVersion: string;
  inventoried: boolean;
}>;

/**
 * A capture's occurrence-group coverage for one record: the contract version
 * of each entry with the record's group scope key, and whether that entry
 * carries a bucket inventory. Expected occurrences are found through exactly
 * these fields of the capture that owns the latest copy, so a record is
 * reused only from a capture whose shape equals the new one's (ADR 0152).
 * The coverage dates move with the collection window and no reader reaches
 * them through a record, so they are not part of the shape.
 */
function coverageShape(entries: readonly CoverageShapeEntry[], scopeKey: string | null | undefined): string {
  return JSON.stringify([...new Set(
    entries
      .filter((entry) => entry.scopeKey === scopeKey)
      .map((entry) => JSON.stringify([entry.contractVersion, entry.inventoried])),
  )].sort());
}

type StoredSourceRecord = Readonly<{
  source_record_id: unknown;
  capture_id: unknown;
  occurrence_key: string;
  sequence_lexeme: string;
  provider_key: string | null;
  content_hash: string;
  collision_key: string | null;
  description: string | null;
  payload_json: string;
  occurrence_group_scope_key: string | null;
  occurrence_group_fingerprint: string | null;
  occurrence_group_partition_date: string | null;
  occurrence_group_ordinal: number | string | null;
  occurrence_group_bucket_key: string | null;
}>;

function sameStoredSourceRecord(
  stored: StoredSourceRecord,
  record: PGliteCanonicalSourceEvidence["records"][number],
): boolean {
  return stored.payload_json === canonicalSourceRecordJson(record) &&
    stored.content_hash === record.contentHash &&
    stored.sequence_lexeme === (record.sequenceLexeme ?? record.providerKey) &&
    stored.provider_key === record.providerKey &&
    stored.collision_key === (record.collisionKey ?? null) &&
    stored.description === (record.description ?? null) &&
    samePersistedOccurrenceGroup(stored, record.occurrenceGroup) &&
    stored.occurrence_group_bucket_key === (record.occurrenceGroupBucketKey ?? null);
}

/**
 * The stored Source Record each incoming record reuses instead of being
 * stored again, by occurrence key (ADR 0152). A record reuses the latest
 * stored copy for its subject, record kind and occurrence key when:
 * - no new row of this commit cites the record;
 * - every stored column equals the incoming one;
 * - the copy's capture has the same coverage shape for the record;
 * - the copy backs exactly the source assertions this commit links the
 *   record to, so capture membership names the same assertions either way.
 */
async function planSourceRecordReuse(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  sourceSubjectId: Uint8Array,
  citations: RecordCitationPlan,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const reusable = new Map<string, Uint8Array>();
  const cited = citations.cited;
  if (cited === "any") return reusable;
  const sightings = new Map<string, number>();
  for (const record of evidence.records)
    sightings.set(record.occurrenceKey, (sightings.get(record.occurrenceKey) ?? 0) + 1);
  // A key seen twice is left to the store's own uniqueness rule.
  const candidates = evidence.records.filter((record) =>
    !cited.has(record.occurrenceKey) && sightings.get(record.occurrenceKey) === 1);
  if (candidates.length === 0) return reusable;

  const latestCopies = await txQuery<StoredSourceRecord>(
    transaction,
    `SELECT DISTINCT ON (source_record.occurrence_key)
            source_record.source_record_id, source_record.capture_id, source_record.occurrence_key,
            source_record.sequence_lexeme, source_record.provider_key, source_record.content_hash,
            source_record.collision_key, source_record.description, source_record.payload_json,
            source_record.occurrence_group_scope_key, source_record.occurrence_group_fingerprint,
            source_record.occurrence_group_partition_date::text AS occurrence_group_partition_date,
            source_record.occurrence_group_ordinal, source_record.occurrence_group_bucket_key
       FROM source_records source_record
       JOIN canonical_commits commit_row
         ON commit_row.commit_id = source_record.commit_id
      WHERE source_record.source_subject_id = ?
        AND source_record.record_kind = ?
        AND source_record.occurrence_key IN (${TEXT_VALUES_SQL})
      ORDER BY source_record.occurrence_key, commit_row.commit_sequence DESC`,
    [sourceSubjectId, evidence.recordKind, JSON.stringify(candidates.map((record) => record.occurrenceKey))],
  );
  const latestByOccurrence = new Map(latestCopies.rows.map((row) => [row.occurrence_key, row]));
  const equalCopies = candidates.flatMap((record) => {
    const stored = latestByOccurrence.get(record.occurrenceKey);
    return stored && sameStoredSourceRecord(stored, record) ? [{ record, stored }] : [];
  });
  if (equalCopies.length === 0) return reusable;

  const ownerCoverage = new Map<string, CoverageShapeEntry[]>();
  const coverageRows = await txQuery<{
    capture_id: unknown;
    scope_key: string;
    contract_version: string;
    inventoried: boolean;
  }>(
    transaction,
    `SELECT capture_id, scope_key, contract_version, bucket_inventory_json IS NOT NULL AS inventoried
       FROM source_occurrence_group_coverages
      WHERE capture_id IN (${HEX_ID_VALUES_SQL})`,
    [JSON.stringify([...new Set(equalCopies.map(({ stored }) => hexId(stored.capture_id)))])],
  );
  for (const row of coverageRows.rows) {
    const owner = hexId(row.capture_id);
    ownerCoverage.set(owner, [...(ownerCoverage.get(owner) ?? []), {
      scopeKey: row.scope_key,
      contractVersion: row.contract_version,
      inventoried: row.inventoried,
    }]);
  }
  const incomingCoverage = (evidence.occurrenceGroupCoverage ?? []).map((entry) => ({
    scopeKey: entry.scopeKey,
    contractVersion: entry.contractVersion,
    inventoried: entry.bucketKeys !== undefined,
  }));

  const backedAssertions = new Map<string, Set<string>>();
  const provenanceRows = await txQuery<{ source_record_id: unknown; assertion_id: unknown }>(
    transaction,
    `SELECT provenance.source_record_id, provenance.assertion_id
       FROM assertion_provenance provenance
       JOIN assertions assertion
         ON assertion.assertion_id = provenance.assertion_id
      WHERE provenance.source_record_id IN (${HEX_ID_VALUES_SQL})
        AND assertion.origin = 'source'
        AND assertion.field_name = 'transaction_revision'`,
    [JSON.stringify(equalCopies.map(({ stored }) => hexId(stored.source_record_id)))],
  );
  for (const row of provenanceRows.rows) {
    const recordId = hexId(row.source_record_id);
    backedAssertions.set(recordId, (backedAssertions.get(recordId) ?? new Set()).add(hexId(row.assertion_id)));
  }

  for (const { record, stored } of equalCopies) {
    const scopeKey = record.occurrenceGroup?.scopeKey;
    if (coverageShape(ownerCoverage.get(hexId(stored.capture_id)) ?? [], scopeKey) !==
      coverageShape(incomingCoverage, scopeKey))
      continue;
    const backed = backedAssertions.get(hexId(stored.source_record_id)) ?? new Set<string>();
    const linked = citations.linkedAssertions.get(record.occurrenceKey) ?? new Set<string>();
    if (backed.size !== linked.size || [...linked].some((assertion) => !backed.has(assertion))) continue;
    reusable.set(record.occurrenceKey, bytesValue(stored.source_record_id, "Reused source record identity"));
  }
  return reusable;
}

async function persistSourceCapture(
  transaction: PGliteTransaction,
  evidence: PGliteCanonicalSourceEvidence,
  options: PGliteCanonicalCommitOptions,
  citations: RecordCitationPlan,
  withdrawnMembers?: readonly WithdrawnMember[],
): Promise<SourceCaptureWrite> {
  throwIfCancelled(options.signal);
  const overwritten = await first<Row>(
    transaction,
    "SELECT capture_id FROM source_captures WHERE capture_key = ?",
    [evidence.captureId],
  );
  if (overwritten)
    throw new PGliteCanonicalSourceAdmissionError(
      "capture-overwrite",
      "Capture overwrite is forbidden.",
    );

  const { id: commitId, sequence: commitSequence, recordedAtUtcUs: recordedAt } = await insertPGliteCanonicalCommit(transaction, {
    kind: "source_capture",
    authorityRoute: evidence.routeKey,
    time: { kind: "requested", recordedAtUtcUs: options.recordedAtUtcUs, clock: options.clock },
  });

  // Resolve existing identity IDs before validating continuity. New IDs are
  // only inserted after this query, and the enclosing transaction rolls back
  // all setup if a later invariant rejects the capture.
  const identity = await ensureSourceIdentity(transaction, evidence, commitId);
  await assertSourceRouteBinding(transaction, evidence, identity.sourceConnectionId);
  await assertOccurrenceContinuity(transaction, evidence, identity.sourceSubjectId);
  await assertOccurrenceGroupContinuity(transaction, evidence, identity.sourceSubjectId, withdrawnMembers);
  await txQuery(
    transaction,
    `INSERT INTO source_authority_routes(
       authority_route, integration_namespace, stream, contract_version, created_commit_id
     ) VALUES (?, ?, ?, ?, ?) ON CONFLICT(authority_route) DO NOTHING`,
    [evidence.routeKey, evidence.integrationNamespace, evidence.stream, evidence.contractVersion, commitId],
  );
  await txQuery(
    transaction,
    `INSERT INTO source_route_bindings(authority_route, source_connection_id, created_commit_id)
      VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
    [evidence.routeKey, identity.sourceConnectionId, commitId],
  );

  const captureId = uuidBytes();
  const scopeId = uuidBytes();
  await txQuery(
    transaction,
    `INSERT INTO source_captures(
       capture_id, capture_key, source_connection_id, identity_epoch_id,
       authority_route, source_subject_id, stream, record_kind, source_account_key,
       observed_at, scope_start, scope_end, completeness, completeness_basis,
       completeness_rule_version, commit_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      captureId,
      evidence.captureId,
      identity.sourceConnectionId,
      identity.identityEpochId,
      evidence.routeKey,
      identity.sourceSubjectId,
      evidence.stream,
      evidence.recordKind,
      evidence.scope.sourceAccountKey ?? evidence.scope.accountNo ?? null,
      evidence.observedAt,
      evidence.scope.startDate,
      evidence.scope.endDate,
      evidence.scope.completeness,
      evidence.scope.completenessBasis ?? "contract-versioned-source-evidence",
      evidence.scope.ruleVersion,
      commitId,
    ],
  );
  const contractFingerprint =
    evidence.scope.contractFingerprint ??
    `sha256:${createHash("sha256").update(`${evidence.routeKey}\u0000${evidence.contractVersion}`).digest("base64url")}`;
  const preflightFingerprint =
    evidence.scope.preflightFingerprint ??
    `sha256:${createHash("sha256").update(`${evidence.subjectDigest}\u0000${evidence.scope.ruleVersion}`).digest("base64url")}`;
  await txQuery(
    transaction,
    `INSERT INTO capture_scopes(
       scope_id, capture_id, source_connection_id, identity_epoch_id, account_id,
       source_subject_id, source_account_key, stream, scope_start, scope_end,
       scope_kind, completeness, completeness_basis, completeness_rule_version,
       absence_authority, contract_fingerprint, preflight_fingerprint, page_count,
       terminal, commit_id
     ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      scopeId,
      captureId,
      identity.sourceConnectionId,
      identity.identityEpochId,
      identity.sourceSubjectId,
      evidence.scope.sourceAccountKey ?? evidence.scope.accountNo ?? null,
      evidence.stream,
      evidence.scope.startDate,
      evidence.scope.endDate,
      evidence.scope.kind,
      evidence.scope.completeness,
      evidence.scope.completenessBasis ?? "contract-versioned-source-evidence",
      evidence.scope.ruleVersion,
      evidence.scope.absenceAuthority ?? null,
      contractFingerprint,
      preflightFingerprint,
      evidence.pages.length,
      commitId,
    ],
  );
  for (const page of evidence.pages) {
    throwIfCancelled(options.signal);
    const metadataJson = page.metadataJson ?? canonicalJson(page.metadata);
    const responseDigest = page.responseDigest ?? compactPayloadHash(metadataJson);
    await txQuery(
      transaction,
      `INSERT INTO capture_scope_pages(
         scope_page_id, scope_id, page_ordinal, response_code, terminal, row_count,
         response_digest, proof_kind, contract_fingerprint, preflight_fingerprint,
         metadata_json, commit_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidBytes(),
        scopeId,
        page.pageOrdinal,
        page.responseCode,
        page.terminal ? 1 : 0,
        page.rowCount,
        responseDigest,
        page.proofKind ?? "contract-versioned-source-evidence",
        page.contractFingerprint ?? contractFingerprint,
        page.preflightFingerprint ?? preflightFingerprint,
        metadataJson,
        commitId,
      ],
    );
  }
  await persistOccurrenceGroupCoverage(
    transaction,
    evidence,
    identity.sourceSubjectId,
    captureId,
    commitId,
  );
  const reusable = await planSourceRecordReuse(transaction, evidence, identity.sourceSubjectId, citations);
  const sourceRecordIds: Uint8Array[] = [];
  const sourceRecordIdsByOccurrence = new Map<string, Uint8Array>();
  const reusedSourceRecordIds: Uint8Array[] = [];
  for (const record of evidence.records) {
    throwIfCancelled(options.signal);
    const reused = reusable.get(record.occurrenceKey);
    const sourceRecordId = reused ?? uuidBytes();
    sourceRecordIds.push(sourceRecordId);
    sourceRecordIdsByOccurrence.set(record.occurrenceKey, sourceRecordId);
    if (reused) {
      reusedSourceRecordIds.push(reused);
      continue;
    }
    const payloadJson = canonicalSourceRecordJson(record);
    const sequenceLexeme = record.sequenceLexeme ?? record.providerKey;
    await txQuery(
      transaction,
      `INSERT INTO source_records(
         source_record_id, capture_id, source_subject_id, commit_id, record_kind,
         sequence_lexeme, provider_key, content_hash, occurrence_key, collision_key,
         description, payload_json, occurrence_group_scope_key,
         occurrence_group_fingerprint, occurrence_group_partition_date,
         occurrence_group_ordinal, occurrence_group_bucket_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::date, ?, ?)`,
      [
        sourceRecordId,
        captureId,
        identity.sourceSubjectId,
        commitId,
        evidence.recordKind,
        sequenceLexeme,
        record.providerKey,
        record.contentHash,
        record.occurrenceKey,
        record.collisionKey ?? null,
        record.description ?? null,
        payloadJson,
        record.occurrenceGroup?.scopeKey ?? null,
        record.occurrenceGroup?.fingerprint ?? null,
        record.occurrenceGroup?.partitionDate ?? null,
        record.occurrenceGroup?.ordinal ?? null,
        record.occurrenceGroupBucketKey ?? null,
      ],
    );
    await txQuery(
      transaction,
      `INSERT INTO source_record_scopes(
         source_record_id, scope_id, capture_id, account_id, source_subject_id,
         sequence_lexeme, occurrence_key, commit_id
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
      [
        sourceRecordId,
        scopeId,
        captureId,
        identity.sourceSubjectId,
        sequenceLexeme,
        record.occurrenceKey,
        commitId,
      ],
    );
    await txQuery(
      transaction,
      "INSERT INTO source_record_provenance(source_record_id, capture_id, commit_id) VALUES (?, ?, ?)",
      [sourceRecordId, captureId, commitId],
    );
  }
  if (reusedSourceRecordIds.length > 0)
    await txQuery(
      transaction,
      `INSERT INTO capture_source_record_manifests(capture_id, source_record_ids, record_count, commit_id)
       VALUES (?, ?, ?, ?)`,
      [captureId, Buffer.concat(reusedSourceRecordIds), reusedSourceRecordIds.length, commitId],
    );
  return {
    receipt: { captureId: evidence.captureId, knowledgePoint: commitSequence },
    captureId,
    scopeId,
    commitId,
    sourceConnectionId: identity.sourceConnectionId,
    identityEpochId: identity.identityEpochId,
    sourceSubjectId: identity.sourceSubjectId,
    sourceRecordIds: Object.freeze(sourceRecordIds),
    sourceRecordIdsByOccurrence,
    reusedSourceRecordIds: new Set(reusedSourceRecordIds.map((id) => hexId(id))),
  };
}

/**
 * The capture's Financial Account, created on first sight. `numberAssigned`
 * is true when this capture gave an existing deposit account its first
 * account number, which a note elsewhere may name (ADR 0171).
 */
async function ensureFinancialAccount(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
): Promise<Readonly<{ accountId: Uint8Array; numberAssigned: boolean }>> {
  const { account } = request;
  const institutionKey = resolvePGliteAccountInstitution(account, request.capture);
  const existing = await first<Row>(
    transaction,
    `SELECT account_id, account_no, account_type, currency, institution_key
       FROM financial_accounts
      WHERE source_connection_id = ? AND identity_epoch_id = ? AND stream = ?
        AND source_account_key = ?`,
    [capture.sourceConnectionId, capture.identityEpochId, request.capture.stream, account.sourceAccountKey],
  );
  if (existing) {
    if (String(existing.account_type) !== account.accountType ||
      (existing.currency == null ? null : String(existing.currency)) !== account.currency)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Financial account identity has conflicting classification.",
      );
    if (String(existing.institution_key) !== institutionKey)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Financial account identity has a conflicting Institution.",
      );
    if (account.accountNo != null && existing.account_no != null && String(existing.account_no) !== account.accountNo)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Financial account number changed without a versioned account revision.",
      );
    const numberAssigned = account.accountNo != null && existing.account_no == null;
    if (numberAssigned)
      await txQuery(
        transaction,
        "UPDATE financial_accounts SET account_no = ? WHERE account_id = ? AND account_no IS NULL",
        [account.accountNo, existing.account_id],
      );
    return {
      accountId: bytesValue(existing.account_id, "Financial account identity"),
      numberAssigned: numberAssigned && account.accountType === "depository",
    };
  }
  if (request.requireExistingAccount)
    throw new PGliteCanonicalSourceAdmissionError(
      "invalid-financial-fact",
      "The balance command must attach to an existing financial account.",
    );
  const accountId = uuidBytes();
  await txQuery(
    transaction,
    `INSERT INTO financial_accounts(
       account_id, source_connection_id, identity_epoch_id, stream,
       source_account_key, account_no, account_type, currency, institution_key, created_commit_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      accountId,
      capture.sourceConnectionId,
      capture.identityEpochId,
      request.capture.stream,
      account.sourceAccountKey,
      account.accountNo ?? null,
      account.accountType,
      account.currency,
      institutionKey,
      capture.commitId,
    ],
  );
  await txQuery(
    transaction,
    "UPDATE capture_scopes SET account_id = ? WHERE scope_id = ? AND capture_id = ?",
    [accountId, capture.scopeId, capture.captureId],
  );
  await txQuery(
    transaction,
    "UPDATE source_record_scopes SET account_id = ? WHERE scope_id = ? AND capture_id = ?",
    [accountId, capture.scopeId, capture.captureId],
  );
  return { accountId, numberAssigned: false };
}

async function persistAccountIdentifier(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
): Promise<void> {
  const identifier = request.accountIdentifier;
  if (!identifier) return;
  validateCanonicalSourceAccountNumber(identifier);
  await txQuery(
    transaction,
    // Only the first admitted sighting of an identifier is kept: account identity
    // continuity (ADR 0049) asks only whether one exists, and a row per
    // capture would grow with every sync (ADR 0152).
    `INSERT INTO financial_account_identifier_observations(
       observation_id, account_id, capture_id, source_record_id, commit_id,
       identifier_kind, identifier_value, evidence_version, source_field, observed_at
     )
     SELECT ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM financial_account_identifier_observations seen
         WHERE seen.account_id = ? AND seen.identifier_kind = ? AND seen.identifier_value = ?
           AND seen.evidence_version = ? AND seen.source_field = ?
      )
     ON CONFLICT(account_id, capture_id, identifier_kind, identifier_value) DO NOTHING`,
    [
      uuidBytes(),
      accountId,
      capture.captureId,
      capture.commitId,
      identifier.kind,
      identifier.value,
      identifier.evidenceVersion,
      identifier.sourceField,
      request.capture.observedAt,
      accountId,
      identifier.kind,
      identifier.value,
      identifier.evidenceVersion,
      identifier.sourceField,
    ],
  );
}

async function persistBalanceObservations(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
  options: PGliteCanonicalCommitOptions,
): Promise<Readonly<{ revisionCount: number; deduplicatedRevisionCount: number }>> {
  const observations = request.balanceObservations ?? [];
  let revisionCount = 0;
  let deduplicatedRevisionCount = 0;
  for (const observation of observations) {
    throwIfCancelled(options.signal);
    const sourceRecordId = capture.sourceRecordIdsByOccurrence.get(observation.sourceOccurrenceKey);
    if (!sourceRecordId)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        `Balance evidence references an occurrence not present in capture: ${observation.sourceOccurrenceKey}.`,
      );
    const currency = observation.currency.toUpperCase();
    const observationKey = canonicalBalanceObservationKey({ ...observation, currency });
    const effectiveAt = canonicalBalanceInstant(observation.effectiveAt);
    const existing = await first<{ observation_id: unknown }>(
      transaction,
      `SELECT observation_id FROM balance_observations
        WHERE account_id = ? AND observation_key = ? AND balance_kind = ? AND balance_currency = ?
        ORDER BY observation_id LIMIT 1`,
      [accountId, observationKey, observation.balanceKind, currency],
    );
    const observationId = existing?.observation_id
      ? bytesValue(existing.observation_id, "Balance observation identity")
      : uuidBytes();
    if (!existing)
      await txQuery(
        transaction,
        `INSERT INTO balance_observations(
           observation_id, account_id, observation_key, balance_kind,
           balance_currency, created_capture_id, created_commit_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          observationId,
          accountId,
          observationKey,
          observation.balanceKind,
          currency,
          capture.captureId,
          capture.commitId,
        ],
      );
    const duplicate = await first<Row>(
      transaction,
      `SELECT revision_id, balance_coefficient, balance_scale
         FROM balance_observation_revisions
        WHERE observation_id = ? AND currency = ? AND effective_at = ?`,
      [observationId, currency, effectiveAt],
    );
    if (duplicate) {
      if (
        String(duplicate.balance_coefficient) !== observation.balance.coefficient ||
        Number(duplicate.balance_scale) !== observation.balance.scale
      )
        throw new PGliteCanonicalSourceAdmissionError(
          "occurrence-conflict",
          "Balance evidence contradicts an existing measurement at the same provider instant.",
        );
      deduplicatedRevisionCount += 1;
      continue;
    }
    assertPGliteStoredByThisCapture(capture, sourceRecordId, "a balance revision");
    const prior = await first<{ revision_number: number | string }>(
      transaction,
      "SELECT COALESCE(MAX(revision_number), 0) AS revision_number FROM balance_observation_revisions WHERE observation_id = ?",
      [observationId],
    );
    await txQuery(
      transaction,
      `INSERT INTO balance_observation_revisions(
         revision_id, observation_id, source_record_id, capture_id, commit_id,
         revision_number, balance_coefficient, balance_scale, currency,
         effective_at, effective_time_basis, effective_time_rule_version,
         effective_time_evidence_source_record_key,
         effective_time_evidence_source_field,
         effective_time_evidence_value,
         effective_time_evidence_contract_version,
         effective_time_evidence_endpoint,
         effective_time_evidence_response_status,
         effective_time_evidence_cache_policy, observed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidBytes(),
        observationId,
        sourceRecordId,
        capture.captureId,
        capture.commitId,
        Number(prior?.revision_number ?? 0) + 1,
        observation.balance.coefficient,
        observation.balance.scale,
        currency,
        effectiveAt,
        observation.effectiveTimeBasis,
        observation.effectiveTimeRuleVersion,
        observation.evidenceSourceRecordKey,
        observation.evidenceSourceField,
        observation.evidenceSourceValue,
        observation.evidenceContractVersion,
        observation.evidenceEndpoint ?? request.capture.routeKey,
        observation.evidenceResponseStatus ?? 200,
        observation.evidenceCachePolicy ?? "provider-contract",
        request.capture.observedAt,
      ],
    );
    revisionCount += 1;
  }
  return { revisionCount, deduplicatedRevisionCount };
}

async function withdrawOmittedSourceAssertions(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
  options: PGliteCanonicalCommitOptions,
  seenOccurrences: ReadonlySet<string>,
): Promise<void> {
  if (request.withdrawalPolicy !== "allow-inference") return;
  const omitted = await txQuery<{
    assertion_id: unknown;
    transaction_id: unknown;
    occurrence_key: string | null;
  }>(
    transaction,
    // A capture holds one scope, so the records a prior scope saw are its
    // capture's records, owned or reused (ADR 0152). Matching the prior
    // scope's account keeps the expansion to this account's captures.
    `SELECT DISTINCT assertion.assertion_id, assertion.transaction_id, source_record.occurrence_key
       FROM capture_scopes prior_scope
       JOIN source_captures prior_capture
         ON prior_capture.capture_id = prior_scope.capture_id
       JOIN LATERAL (${captureSourceRecordIdsSql("prior_scope.capture_id")}) member ON TRUE
       JOIN source_records source_record
         ON source_record.source_record_id = member.source_record_id
       JOIN source_record_scopes source_scope
         ON source_scope.source_record_id = source_record.source_record_id
       JOIN assertion_provenance provenance
         ON provenance.source_record_id = source_record.source_record_id
       JOIN assertions assertion
         ON assertion.assertion_id = provenance.assertion_id
      WHERE assertion.origin = 'source'
        AND assertion.field_name = 'transaction_revision'
        AND source_scope.account_id = ?
        AND prior_scope.account_id = source_scope.account_id
        AND prior_capture.authority_route = ?
        AND prior_scope.scope_start = ?
        AND prior_scope.scope_end = ?
        AND prior_scope.completeness_rule_version = ?
        AND prior_scope.contract_fingerprint = ?`,
    [
      accountId,
      request.capture.routeKey,
      request.capture.scope.startDate,
      request.capture.scope.endDate,
      request.capture.scope.ruleVersion,
      request.capture.scope.contractFingerprint ??
        `sha256:${createHash("sha256").update(`${request.capture.routeKey}\u0000${request.capture.contractVersion}`).digest("base64url")}`,
    ],
  );
  for (const row of omitted.rows) {
    throwIfCancelled(options.signal);
    const occurrence = row.occurrence_key;
    if (occurrence !== null && seenOccurrences.has(occurrence)) continue;
    const alreadyWithdrawn = await first<{ event_id: unknown }>(
      transaction,
      `SELECT event_id FROM assertion_transitions
        WHERE assertion_id = ? AND capture_id = ? AND event_kind = 'withdrawn' LIMIT 1`,
      [row.assertion_id, capture.captureId],
    );
    if (alreadyWithdrawn) continue;
    await txQuery(
      transaction,
      `INSERT INTO assertion_transitions(
         event_id, assertion_id, transaction_id, field_name, capture_id,
         scope_id, run_id, enrichment_run_id, coordinate_id, user_id,
         commit_id, event_kind
       ) VALUES (?, ?, ?, 'transaction_revision', ?, ?, NULL, NULL, NULL, NULL, ?, 'withdrawn')`,
      [
        uuidBytes(),
        row.assertion_id,
        row.transaction_id,
        capture.captureId,
        capture.scopeId,
        capture.commitId,
      ],
    );
  }
}

/**
 * Withdraw the source assertion of each superseded transaction. The successor
 * must be a fact admitted by this same commit so the withdrawal and the
 * continuation it rests on share one atomic boundary.
 */
async function withdrawSupersededSourceAssertions(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
  admitted: readonly PGliteCanonicalFinancialTransactionResult[],
): Promise<void> {
  for (const supersession of request.occurrenceSupersessions ?? []) {
    const successor = admitted.find(
      (result) => result.sourceOccurrenceKey === supersession.successorOccurrenceKey,
    );
    if (!successor)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        `Supersession successor was not admitted: ${supersession.successorOccurrenceKey}.`,
      );
    if (successor.transactionId === idString(bytesValue(
      supersession.withdrawnTransactionId.replaceAll("-", ""),
      "Superseded transaction identity",
    )))
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "A transaction cannot supersede itself.",
      );
    await withdrawSourceAssertion(transaction, supersession.withdrawnTransactionId, capture, accountId);
  }
}

/** Withdraw a prior transaction's latest source assertion once, with this capture as provenance. */
async function withdrawSourceAssertion(
  transaction: PGliteTransaction,
  transactionIdText: string,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
): Promise<void> {
  const withdrawnTransactionId = bytesValue(
    transactionIdText.replaceAll("-", ""),
    "Withdrawn transaction identity",
  );
  const assertion = await first<{ assertion_id: unknown; latest_event: string | null }>(
    transaction,
    `SELECT assertion.assertion_id,
            (
              SELECT transition.event_kind
                FROM assertion_transitions transition
                JOIN canonical_commits transition_commit
                  ON transition_commit.commit_id = transition.commit_id
               WHERE transition.assertion_id = assertion.assertion_id
               ORDER BY transition_commit.commit_sequence DESC,
                        encode(transition.event_id, 'hex') DESC
               LIMIT 1
            ) AS latest_event
       FROM assertions assertion
       JOIN transaction_revisions revision
         ON revision.revision_id = assertion.revision_id
       JOIN financial_transactions financial
         ON financial.transaction_id = assertion.transaction_id
      WHERE assertion.transaction_id = ?
        AND financial.account_id = ?
        AND assertion.origin = 'source'
        AND assertion.field_name = 'transaction_revision'
      ORDER BY revision.revision_number DESC
      LIMIT 1`,
    [withdrawnTransactionId, accountId],
  );
  if (!assertion)
    throw new PGliteCanonicalSourceAdmissionError(
      "invalid-financial-fact",
      "Withdrawn transaction has no source assertion on this account.",
    );
  if (assertion.latest_event === "withdrawn") return;
  await txQuery(
    transaction,
    `INSERT INTO assertion_transitions(
       event_id, assertion_id, transaction_id, field_name, capture_id,
       scope_id, run_id, enrichment_run_id, coordinate_id, user_id,
       commit_id, event_kind
     ) VALUES (?, ?, ?, 'transaction_revision', ?, ?, NULL, NULL, NULL, NULL, ?, 'withdrawn')`,
    [
      uuidBytes(),
      assertion.assertion_id,
      withdrawnTransactionId,
      capture.captureId,
      capture.scopeId,
      capture.commitId,
    ],
  );
}

async function persistSourceSyncState(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
): Promise<void> {
  await txQuery(
    transaction,
    `INSERT INTO source_sync_states(
       source_connection_id, account_id, stream, scope_start, scope_end,
       cursor, last_capture_id, commit_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_connection_id, account_id, stream) DO UPDATE SET
       scope_start = excluded.scope_start,
       scope_end = excluded.scope_end,
       cursor = excluded.cursor,
       last_capture_id = excluded.last_capture_id,
       commit_id = excluded.commit_id`,
    [
      capture.sourceConnectionId,
      accountId,
      request.capture.stream,
      request.capture.scope.startDate,
      request.capture.scope.endDate,
      request.sourceSyncCursor ?? null,
      capture.captureId,
      capture.commitId,
    ],
  );
}

async function attachFinancialAccountToScope(
  transaction: PGliteTransaction,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
): Promise<void> {
  await txQuery(
    transaction,
    "UPDATE capture_scopes SET account_id = ? WHERE scope_id = ? AND capture_id = ?",
    [accountId, capture.scopeId, capture.captureId],
  );
  await txQuery(
    transaction,
    "UPDATE source_record_scopes SET account_id = ? WHERE scope_id = ? AND capture_id = ?",
    [accountId, capture.scopeId, capture.captureId],
  );
}

async function persistConversionEvidence(
  transaction: PGliteTransaction,
  fact: PGliteCanonicalFinancialFactInput,
  transactionId: Uint8Array,
  revisionId: Uint8Array,
  sourceRecordId: Uint8Array,
  capture: SourceCaptureWrite,
): Promise<void> {
  const conversion = fact.conversionEvidence;
  if (conversion === undefined || conversion === null) return;
  const existing = await first<Row>(
    transaction,
    "SELECT * FROM transaction_conversion_evidence WHERE revision_id = ?",
    [revisionId],
  );
  if (existing) {
    if (!sameConversionEvidence(existing, conversion))
      throw new PGliteCanonicalSourceAdmissionError(
        "occurrence-conflict",
        "Conversion evidence contradicts the existing financial revision.",
      );
    return;
  }
  assertPGliteStoredByThisCapture(capture, sourceRecordId, "conversion evidence");
  await txQuery(
    transaction,
    `INSERT INTO transaction_conversion_evidence(
       conversion_id, transaction_id, revision_id, source_record_id,
       capture_id, commit_id, original_amount_coefficient,
       original_amount_scale, original_currency, booked_amount_coefficient,
       booked_amount_scale, booked_currency, source_reported_rate_coefficient,
       source_reported_rate_scale, source_reported_rate_base_currency,
       source_reported_rate_quote_currency, source_reported_rate_date,
       implied_rate_coefficient, implied_rate_scale, implied_rate_base_currency,
       implied_rate_quote_currency, implied_rate_date, comparison,
       fee_amount_coefficient, fee_amount_scale, fee_currency, evidence_origin
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uuidBytes(),
      transactionId,
      revisionId,
      sourceRecordId,
      capture.captureId,
      capture.commitId,
      conversion.originalAmount?.coefficient ?? null,
      conversion.originalAmount?.scale ?? null,
      conversion.originalCurrency,
      conversion.bookedAmount.coefficient,
      conversion.bookedAmount.scale,
      conversion.bookedCurrency,
      conversion.sourceReportedRate?.amount.coefficient ?? null,
      conversion.sourceReportedRate?.amount.scale ?? null,
      conversion.sourceReportedRate?.baseCurrency ?? null,
      conversion.sourceReportedRate?.quoteCurrency ?? null,
      conversion.sourceReportedRate?.observedOn ?? null,
      conversion.impliedRate?.amount.coefficient ?? null,
      conversion.impliedRate?.amount.scale ?? null,
      conversion.impliedRate?.baseCurrency ?? null,
      conversion.impliedRate?.quoteCurrency ?? null,
      conversion.impliedRate?.observedOn ?? null,
      conversion.comparison,
      conversion.feeAmount?.coefficient ?? null,
      conversion.feeAmount?.scale ?? null,
      conversion.feeCurrency ?? null,
      conversion.evidenceOrigin,
    ],
  );
}

async function commitFinancialFacts(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  capture: SourceCaptureWrite,
  accountId: Uint8Array,
  options: PGliteCanonicalCommitOptions,
): Promise<readonly PGliteCanonicalFinancialTransactionResult[]> {
  const seenSequences = new Set<string>();
  const results: PGliteCanonicalFinancialTransactionResult[] = [];
  for (const fact of request.transactions) {
    throwIfCancelled(options.signal);
    if (seenSequences.has(fact.sourceSequence))
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "A financial source sequence may appear only once in one commit.",
      );
    seenSequences.add(fact.sourceSequence);
    const sourceRecordId = capture.sourceRecordIdsByOccurrence.get(fact.sourceOccurrenceKey);
    if (!sourceRecordId)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        `Financial fact references an occurrence not present in capture: ${fact.sourceOccurrenceKey}.`,
      );
    const existing = await first<{ transaction_id: unknown }>(
      transaction,
      "SELECT transaction_id FROM financial_transactions WHERE account_id = ? AND source_sequence = ?",
      [accountId, fact.sourceSequence],
    );
    const transactionId = existing?.transaction_id
      ? bytesValue(existing.transaction_id, "Financial transaction identity")
      : uuidBytes();
    if (!existing)
      await txQuery(
        transaction,
        "INSERT INTO financial_transactions(transaction_id, account_id, source_sequence, created_commit_id) VALUES (?, ?, ?, ?)",
        [transactionId, accountId, fact.sourceSequence, capture.commitId],
      );
    const latest = await first<Row>(
      transaction,
      "SELECT * FROM transaction_revisions WHERE transaction_id = ? ORDER BY revision_number DESC LIMIT 1",
      [transactionId],
    );
    const revisionCreated = !latest || !sameFinancialRevision(latest, fact);
    let revisionId = latest?.revision_id
      ? bytesValue(latest.revision_id, "Financial revision identity")
      : uuidBytes();
    let assertionId: Uint8Array;
    if (revisionCreated) {
      assertPGliteStoredByThisCapture(capture, sourceRecordId, "a transaction revision");
      if (latest?.revision_id) {
        const priorAssertion = await first<{ assertion_id: unknown }>(
          transaction,
          "SELECT assertion_id FROM assertions WHERE origin = 'source' AND revision_id = ?",
          [latest.revision_id],
        );
        if (priorAssertion)
          await txQuery(
            transaction,
            `INSERT INTO assertion_transitions(
               event_id, assertion_id, transaction_id, field_name, capture_id,
               scope_id, run_id, coordinate_id, user_id, commit_id, event_kind
             ) VALUES (?, ?, ?, 'transaction_revision', ?, ?, NULL, NULL, NULL, ?, 'superseded')`,
            [
              uuidBytes(),
              priorAssertion.assertion_id,
              transactionId,
              capture.captureId,
              capture.scopeId,
              capture.commitId,
            ],
          );
      }
      revisionId = uuidBytes();
      const revisionNumber = latest ? integerValue(latest.revision_number, "Revision number") + 1 : 1;
      await txQuery(
        transaction,
        `INSERT INTO transaction_revisions(
           revision_id, transaction_id, source_record_id, capture_id, commit_id,
           revision_number, amount_coefficient, amount_scale, currency, direction,
           posting_status, posting_origin, posting_basis, posting_rule_version,
           description, economic_status, administrative_state, semantic_rule_version,
           effective_on, transaction_date_time_local, time_zone, time_precision,
           time_origin, effective_time_basis, effective_time_rule_version,
           utc_instant_utc_us
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          revisionId,
          transactionId,
          sourceRecordId,
          capture.captureId,
          capture.commitId,
          revisionNumber,
          fact.amount.coefficient,
          fact.amount.scale,
          fact.currency,
          fact.direction,
          fact.postingStatus,
          fact.postingOrigin,
          fact.postingBasis,
          fact.postingRuleVersion,
          fact.description ?? null,
          fact.economicStatus,
          fact.administrativeState,
          fact.semanticRuleVersion,
          fact.effectiveOn,
          fact.transactionDateTimeLocal,
          fact.timeZone,
          fact.timePrecision,
          fact.timeOrigin,
          fact.effectiveTimeBasis,
          fact.effectiveTimeRuleVersion,
          fact.utcInstantUtcUs,
        ],
      );
      await txQuery(
        transaction,
        `INSERT INTO transaction_time_observations(
           observation_id, transaction_id, revision_id, source_record_id, commit_id,
           role, local_value, time_zone, time_precision, time_origin, utc_instant_utc_us
         ) VALUES (?, ?, ?, ?, ?, 'occurred', ?, ?, ?, ?, ?)`,
        [
          uuidBytes(),
          transactionId,
          revisionId,
          sourceRecordId,
          capture.commitId,
          fact.transactionDateTimeLocal,
          fact.timeZone,
          fact.timePrecision,
          fact.timeOrigin,
          fact.utcInstantUtcUs,
        ],
      );
      assertionId = uuidBytes();
      await txQuery(
        transaction,
        `INSERT INTO assertions(
           assertion_id, transaction_id, field_name, target_kind, origin,
           producer_id, rule_lineage, revision_id, value_text, created_commit_id
         ) VALUES (?, ?, 'transaction_revision', 'transaction', 'source', ?, ?, ?, NULL, ?)`,
        [assertionId, transactionId, request.capture.routeKey, request.capture.routeKey, revisionId, capture.commitId],
      );
      await txQuery(
        transaction,
        `INSERT INTO assertion_transitions(
           event_id, assertion_id, transaction_id, field_name, capture_id,
           scope_id, run_id, coordinate_id, user_id, commit_id, event_kind
         ) VALUES (?, ?, ?, 'transaction_revision', ?, ?, NULL, NULL, NULL, ?, 'observed')`,
        [uuidBytes(), assertionId, transactionId, capture.captureId, capture.scopeId, capture.commitId],
      );
    } else {
      const priorAssertion = await first<{ assertion_id: unknown }>(
        transaction,
        "SELECT assertion_id FROM assertions WHERE origin = 'source' AND revision_id = ?",
        [revisionId],
      );
      if (!priorAssertion)
        throw new Error("Canonical source assertion is missing for an unchanged revision.");
      assertionId = bytesValue(priorAssertion.assertion_id, "Financial assertion identity");
      // Reassertion of a withdrawn stable key restores its source support (ADR 0008).
      const latest = await first<{ event_kind: string }>(
        transaction,
        `SELECT transition.event_kind
           FROM assertion_transitions transition
           JOIN canonical_commits transition_commit
             ON transition_commit.commit_id = transition.commit_id
          WHERE transition.assertion_id = ?
          ORDER BY transition_commit.commit_sequence DESC,
                   encode(transition.event_id, 'hex') DESC
          LIMIT 1`,
        [assertionId],
      );
      if (latest?.event_kind === "withdrawn")
        await txQuery(
          transaction,
          `INSERT INTO assertion_transitions(
             event_id, assertion_id, transaction_id, field_name, capture_id,
             scope_id, run_id, coordinate_id, user_id, commit_id, event_kind
           ) VALUES (?, ?, ?, 'transaction_revision', ?, ?, NULL, NULL, NULL, ?, 'restored')`,
          [uuidBytes(), assertionId, transactionId, capture.captureId, capture.scopeId, capture.commitId],
        );
    }
    await txQuery(
      transaction,
      // One source row per assertion and record. The table's unique key also
      // holds the commit, so it would admit one row per commit (ADR 0152).
      `INSERT INTO assertion_provenance(
         assertion_id, source_record_id, run_id, enrichment_run_id, coordinate_id, commit_id
       ) SELECT ?::bytea, ?::bytea, NULL, NULL, NULL, ?::bytea
          WHERE NOT EXISTS (
            SELECT 1 FROM assertion_provenance linked
             WHERE linked.assertion_id = ? AND linked.source_record_id = ?
          )`,
      [assertionId, sourceRecordId, capture.commitId, assertionId, sourceRecordId],
    );
    await persistConversionEvidence(
      transaction,
      fact,
      transactionId,
      revisionId,
      sourceRecordId,
      capture,
    );
    results.push({
      transactionId: idString(transactionId),
      revisionId: idString(revisionId),
      sourceSequence: fact.sourceSequence,
      sourceOccurrenceKey: fact.sourceOccurrenceKey,
      direction: fact.direction,
      amount: { coefficient: fact.amount.coefficient, scale: fact.amount.scale },
      revisionCreated,
    });
  }
  return Object.freeze(results);
}

async function persistAdmission(
  database: PGliteStore,
  evidence: PGliteCanonicalSourceEvidence,
  options: PGliteCanonicalCommitOptions,
): Promise<SourceCaptureWrite> {
  try {
    validatePGliteCanonicalSourceEvidence(evidence);
    const snapshot = cloneEvidence(evidence);
    throwIfCancelled(options.signal);
    // The caller may later write rows that cite these records, and nothing
    // here can check them, so a standalone admission stores every record.
    return await database.transaction((transaction) =>
      persistSourceCapture(transaction, snapshot, options, ANY_RECORD_CITED),
    );
  } catch (error) {
    return classifyDatabaseError(error);
  }
}

/**
 * Admit source evidence inside a caller-owned PGlite transaction.
 * `domainRows` says whether the caller's own rows may cite the records.
 */
export async function admitPGliteCanonicalSourceCaptureInTransaction(
  transaction: PGliteTransaction,
  request: PGliteCanonicalSourceAdmissionRequest,
  options: PGliteCanonicalCommitOptions,
  domainRows: PGliteDomainRecordCitation,
): Promise<PGliteCanonicalSourceCaptureTransactionResult> {
  validatePGliteCanonicalSourceEvidence(request);
  throwIfCancelled(options.signal);
  return persistSourceCapture(
    transaction,
    cloneEvidence(request),
    options,
    withDomainCitations(NOTHING_CITED, domainRows),
  );
}

/** What the shared financial commit wrote, for a domain command that adds its own rows before projecting. */
export type PGliteAdmittedFinancialCapture = Readonly<{
  result: PGliteCanonicalFinancialCommitResult;
  capture: PGliteCanonicalSourceCaptureTransactionResult;
  accountId: Uint8Array;
  /** The capture gave an existing deposit account its first account number. */
  accountNumberAssigned: boolean;
  /** The commit withdrew transactions that only repeated another one (ADR 0181). */
  copiesWithdrawn: boolean;
}>;

/**
 * Run the shared financial commit without refreshing the current projection.
 * The caller writes its domain rows and then calls
 * refreshPGliteAdmittedFinancialProjection once for everything it admitted.
 * `domainRows` says whether those rows may cite the capture's records.
 */
export async function admitPGliteCanonicalFinancialCaptureInTransaction(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  options: PGliteCanonicalCommitOptions,
  domainRows: PGliteDomainRecordCitation,
): Promise<PGliteAdmittedFinancialCapture> {
  const snapshot = cloneFinancialRequest(request);
  validateFinancialRequest(snapshot);
  return admitFinancialRequestInTransaction(transaction, snapshot, options, domainRows);
}

/** Refresh the current projection once for every admitted capture, cut off at the latest commit. */
export async function refreshPGliteAdmittedFinancialProjection(
  transaction: PGliteTransaction,
  admitted: readonly PGliteAdmittedFinancialCapture[],
  options: PGliteCanonicalCommitOptions,
  refresh: Readonly<{ refreshEnrichmentAll?: true }> = {},
): Promise<void> {
  const latest = admitted.reduce((current, candidate) =>
    candidate.result.commitSequence >= current.result.commitSequence ? candidate : current);
  await (options.projection ?? refreshPGliteCurrentProjectionInTransaction)(transaction, {
    commitId: latest.capture.commitId,
    cutoffSequence: latest.result.commitSequence,
    captureIds: admitted.map((entry) => entry.capture.captureId),
    transactionIds: admitted.flatMap((entry) => entry.result.transactions.map((row) =>
      Uint8Array.from(Buffer.from(row.transactionId.replaceAll("-", ""), "hex")))),
    ...refresh,
    // A note of any date may name the newly numbered account, so every Kind is re-derived (ADR 0171).
    // A transaction whose copy is gone may now match its other account, wherever that one is.
    ...(admitted.some((entry) => entry.accountNumberAssigned || entry.copiesWithdrawn) ? { refreshEnrichmentAll: true } : {}),
  });
}

function validateFinancialRequest(
  request: PGliteCanonicalFinancialCommitRequest,
): void {
  validatePGliteCanonicalSourceEvidence(request.capture);
  if (
    canonicalSourceRouteRegistration(request.capture.routeKey)?.occurrenceGroups === "required"
  ) {
    const groupedOccurrences = new Set(
      request.capture.records
        .filter((record) => record.occurrenceGroup !== undefined)
        .map((record) => record.occurrenceKey),
    );
    for (const fact of request.transactions) {
      if (!groupedOccurrences.has(fact.sourceOccurrenceKey))
        throw new PGliteCanonicalSourceAdmissionError(
          "invalid-financial-fact",
          "Financial facts on this source route require occurrence group identity.",
        );
    }
  }
  validatePGliteCanonicalFinancialAccount(request.account, request.capture);
  if (request.accountIdentifier !== undefined && request.accountIdentifier !== null) {
    validateCanonicalSourceAccountNumber(request.accountIdentifier);
    if (request.account.accountNo !== undefined && request.account.accountNo !== null &&
      request.account.accountNo !== request.accountIdentifier.value)
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Financial account number must match its retained identifier evidence.",
      );
  }
  if (request.requireExistingAccount !== undefined && typeof request.requireExistingAccount !== "boolean")
    throw new PGliteCanonicalSourceAdmissionError("invalid-financial-fact", "Existing-account requirement is invalid.");
  if (request.withdrawalPolicy !== undefined &&
    request.withdrawalPolicy !== "allow-inference" && request.withdrawalPolicy !== "never-infer")
    throw new PGliteCanonicalSourceAdmissionError("invalid-financial-fact", "Withdrawal policy is unsupported.");
  if (request.sourceSyncCursor !== undefined && request.sourceSyncCursor !== null &&
    typeof request.sourceSyncCursor !== "string")
    throw new PGliteCanonicalSourceAdmissionError("invalid-financial-fact", "Source synchronization cursor must be text or null.");
  for (const observation of request.balanceObservations ?? [])
    validatePGliteCanonicalBalanceObservation(
      observation,
      request.capture.routeKey,
      request.capture.contractVersion,
    );
  if (request.recordedAtUtcUs !== undefined &&
    (!Number.isSafeInteger(request.recordedAtUtcUs) || request.recordedAtUtcUs < 0))
    throw new PGliteCanonicalSourceAdmissionError(
      "invalid-financial-fact",
      "Financial commit timestamp must be a non-negative safe integer.",
    );
  const factOccurrences = new Set(request.transactions.map((fact) => fact.sourceOccurrenceKey));
  const withdrawnTransactionIds = new Set<string>();
  for (const supersession of request.occurrenceSupersessions ?? []) {
    if (typeof supersession.withdrawnTransactionId !== "string" ||
      withdrawnTransactionIds.has(supersession.withdrawnTransactionId))
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Each superseded transaction must be named once.",
      );
    withdrawnTransactionIds.add(supersession.withdrawnTransactionId);
    if (!factOccurrences.has(supersession.successorOccurrenceKey))
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Supersession successor must be a financial fact of this capture.",
      );
  }
  for (const withdrawal of request.occurrenceWithdrawals ?? []) {
    if (typeof withdrawal.withdrawnTransactionId !== "string" ||
      withdrawnTransactionIds.has(withdrawal.withdrawnTransactionId))
      throw new PGliteCanonicalSourceAdmissionError(
        "invalid-financial-fact",
        "Each withdrawn transaction must be named once.",
      );
    withdrawnTransactionIds.add(withdrawal.withdrawnTransactionId);
  }
  // A transaction's booked denomination is source evidence; the account
  // currency is a reporting/default value and cannot override it (ADR 0006).
  for (const fact of request.transactions)
    validatePGliteCanonicalFinancialFact(
      fact,
      request.capture.routeKey,
      request.capture.contractVersion,
    );
}

async function commitFinancialRequestInTransaction(
  transaction: PGliteTransaction,
  request: PGliteCanonicalFinancialCommitRequest,
  options: PGliteCanonicalCommitOptions,
): Promise<PGliteCanonicalFinancialCommitResult> {
  const admitted = await admitFinancialRequestInTransaction(transaction, request, options, "none");
  await refreshPGliteAdmittedFinancialProjection(transaction, [admitted], options);
  throwIfCancelled(options.signal);
  return admitted.result;
}

async function admitFinancialRequestInTransaction(
  transaction: PGliteTransaction,
  submitted: PGliteCanonicalFinancialCommitRequest,
  options: PGliteCanonicalCommitOptions,
  domainRows: PGliteDomainRecordCitation,
): Promise<PGliteAdmittedFinancialCapture> {
  throwIfCancelled(options.signal);
  const request = await continueOccurrencesByContent(
    transaction,
    await continueRevisedOccurrences(transaction, submitted),
  );
  const attestation = getPGliteHumanAttestationRoute(request.capture.routeKey);
  if (attestation) {
    // The immutable local manifest seeds the first event. A revoked durable
    // chain cannot be re-seeded, and the active check shares this transaction
    // with the financial capture it authorizes.
    await recordInitialPGliteHumanAttestationIfMissing(transaction, attestation);
    await assertPGliteHumanAttestationActive(transaction, attestation);
  }
  const transactionOptions: PGliteCanonicalCommitOptions = {
    ...options,
    recordedAtUtcUs: request.recordedAtUtcUs,
  };
  const capture = await persistSourceCapture(
    transaction,
    request.capture,
    transactionOptions,
    domainRows === "any" ? ANY_RECORD_CITED : withDomainCitations(await planFinancialCitations(transaction, request), domainRows),
    [...(request.occurrenceSupersessions ?? []), ...(request.occurrenceWithdrawals ?? [])],
  );
  const { accountId, numberAssigned } = await ensureFinancialAccount(transaction, request, capture);
  await attachFinancialAccountToScope(transaction, capture, accountId);
  await persistAccountIdentifier(transaction, request, capture, accountId);
  const transactions = await commitFinancialFacts(transaction, request, capture, accountId, transactionOptions);
  await withdrawSupersededSourceAssertions(transaction, request, capture, accountId, transactions);
  for (const withdrawal of request.occurrenceWithdrawals ?? [])
    await withdrawSourceAssertion(transaction, withdrawal.withdrawnTransactionId, capture, accountId);
  await persistBalanceObservations(transaction, request, capture, accountId, transactionOptions);
  await withdrawOmittedSourceAssertions(
    transaction,
    request,
    capture,
    accountId,
    transactionOptions,
    new Set(request.transactions.map((fact) => fact.sourceOccurrenceKey)),
  );
  await persistSourceSyncState(transaction, request, capture, accountId);
  throwIfCancelled(transactionOptions.signal);
  return {
    result: {
      captureId: capture.receipt.captureId,
      commitSequence: capture.receipt.knowledgePoint,
      transactions,
    },
    capture,
    accountId,
    accountNumberAssigned: numberAssigned,
    copiesWithdrawn: (request.occurrenceWithdrawals?.length ?? 0) > (submitted.occurrenceWithdrawals?.length ?? 0),
  };
}

/**
 * Admit source evidence through one worker-owned PGlite transaction. Every
 * record is stored, never reused (ADR 0152): rows the caller writes after
 * this transaction may cite the records, and no write-time check covers them.
 */
export async function admitPGliteCanonicalSourceCapture(
  database: PGliteStore,
  request: PGliteCanonicalSourceAdmissionRequest,
  options: PGliteCanonicalCommitOptions = {},
): Promise<PGliteCanonicalSourceAdmissionReceipt> {
  return (await persistAdmission(database, request, options)).receipt;
}

/**
 * Atomically admit source evidence and its typed financial facts.  The
 * request contains only data; no callback or SQL capability crosses this API.
 */
export async function commitPGliteCanonicalFinancialCapture(
  database: PGliteStore,
  request: PGliteCanonicalFinancialCommitRequest,
  options: PGliteCanonicalCommitOptions = {},
): Promise<PGliteCanonicalFinancialCommitResult> {
  try {
    const snapshot = cloneFinancialRequest(request);
    validateFinancialRequest(snapshot);
    throwIfCancelled(options.signal);
    return await database.transaction((transaction) =>
      commitFinancialRequestInTransaction(transaction, snapshot, options),
    );
  } catch (error) {
    return classifyDatabaseError(error);
  }
}

export type PGliteCanonicalSourceStore = Readonly<{
  admit(
    request: PGliteCanonicalSourceAdmissionRequest,
    options?: PGliteCanonicalCommitOptions,
  ): Promise<PGliteCanonicalSourceAdmissionReceipt>;
  commit(
    request: PGliteCanonicalFinancialCommitRequest,
    options?: PGliteCanonicalCommitOptions,
  ): Promise<PGliteCanonicalFinancialCommitResult>;
}>;

/** Bind the named commands to one already worker-owned PGlite store. */
export function createPGliteCanonicalSourceStore(
  database: PGliteStore,
): PGliteCanonicalSourceStore {
  return Object.freeze({
    admit: (request, options) => admitPGliteCanonicalSourceCapture(database, request, options),
    commit: (request, options) => commitPGliteCanonicalFinancialCapture(database, request, options),
  });
}
