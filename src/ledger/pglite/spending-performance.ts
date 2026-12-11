import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { readFileSync } from "node:fs";
import { PGliteStore } from "./transaction.ts";
import {
  createPGlitePairingPerformanceFixture,
  PGLITE_PAIRING_PERFORMANCE_TARGET,
} from "./spending-performance-fixture.ts";
import { createPGliteSpendingQuery } from "./spending-query.ts";
import { queryCurrentSpendingSummary } from "./purchase-report.ts";
import { spendingIncludedKindSql } from "./pairing-projection-sql.ts";
import { applyPGliteFinancialPageAction } from "./spending-command.ts";
import type { FinancialCommittingPageActionRequest } from "../../lib/financial/page-actions.ts";
import { applySpendingSummaryDelta, type SpendingRecordPageRequest } from "../../lib/spending/model.ts";
import { rankSpendingManualPaymentCandidates } from "../canonical/spending-manual-pairing.ts";

const transactions = Number(process.env.PGLITE_BENCHMARK_TRANSACTIONS ?? 100_000);
const invoices = Number(process.env.PGLITE_BENCHMARK_INVOICES ?? 10_001);
const links = Number(process.env.PGLITE_BENCHMARK_LINKS ?? 10_000);
const electronVersion = JSON.parse(readFileSync(new URL("../../../node_modules/electron/package.json", import.meta.url), "utf8")) as { version?: string };
const macosVersion = (): string | null => {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};
if (invoices <= links || transactions <= links) throw new Error("Benchmark fixture needs one reserved invoice/transaction plus every active link.");
async function createFixture() {
  return createPGlitePairingPerformanceFixture({
    shape: { transactions, invoices, links },
  });
}

const { database, store, setupMs } = await createFixture();
const query = createPGliteSpendingQuery(store);
const targetInvoiceId = PGLITE_PAIRING_PERFORMANCE_TARGET.invoiceId;
const targetTransactionId = PGLITE_PAIRING_PERFORMANCE_TARGET.transactionId;
const coldRankStart = performance.now();
const coldRanked = await query.pairingCandidates({ invoiceIdentityId: targetInvoiceId, dataVersion: 2, limit: 50 });
const coldRankMs = performance.now() - coldRankStart;
const coldStart = performance.now();
const before = await query.current();
const coldOpenMs = performance.now() - coldStart;
const candidate = before.purchaseReport.candidates.find((value) => value.invoiceId === targetInvoiceId && value.transactionId === targetTransactionId);
if (!candidate) throw new Error(`target candidate missing; saw ${before.purchaseReport.candidates.length}`);
const countRows = (await store.query<{ transactions: number | string; invoices: number | string; activeLinks: number | string; eligibleTransactions: number | string; dateFacts: number | string; projectedEligible: number | string }>(`
  SELECT
    (SELECT COUNT(*) FROM current_transactions) AS transactions,
    (SELECT COUNT(*) FROM einvoice_invoices) AS invoices,
    (SELECT COUNT(*) FROM current_spending_dedup_links) AS "activeLinks",
    (SELECT COUNT(*) FROM canonical_credit_card_transaction_details) AS "dateFacts",
    (SELECT COUNT(*) FROM current_spending_pairing_entries) AS "projectedEligible",
    (SELECT COUNT(*)
       FROM current_transactions current_row
       JOIN financial_transactions transaction_row ON transaction_row.transaction_id = current_row.transaction_id
       JOIN financial_accounts account ON account.account_id = transaction_row.account_id
       JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
       JOIN current_transaction_enrichment kind ON kind.transaction_id = current_row.transaction_id AND kind.field_name = 'kind'
      WHERE revision.administrative_state = 'active'
        AND revision.economic_status = 'normal'
        AND revision.posting_status = 'posted'
        AND revision.direction = 'outflow'
        AND ${spendingIncludedKindSql("kind.taxonomy_code")}
        AND NOT EXISTS (SELECT 1 FROM current_spending_dedup_links active_link WHERE active_link.transaction_id = current_row.transaction_id)
    ) AS "eligibleTransactions"
`)).rows[0]!;
const coldFixture = await createFixture();
const coldFixtureQuery = createPGliteSpendingQuery(coldFixture.store);
const coldFixtureReport = await coldFixtureQuery.current();
const coldCandidate = coldFixtureReport.purchaseReport.candidates.find((value) => value.invoiceId === targetInvoiceId && value.transactionId === targetTransactionId);
if (!coldCandidate) throw new Error("cold confirm target candidate missing");
const coldWriter = new PGliteStore(coldFixture.database);
const candidateAction = (knowledgeAt: number, targetCandidateId: string): FinancialCommittingPageActionRequest => ({
  action: "confirm",
  kind: "candidate",
  candidateId: targetCandidateId,
  invoiceIdentityId: targetInvoiceId,
  transactionIdentityId: targetTransactionId,
  dataVersion: knowledgeAt,
});
/** Time one page action, then require its summary delta to reproduce the recomputed summary. */
async function timedPageAction(writer: PGliteStore, request: FinancialCommittingPageActionRequest, label: string) {
  const summaryBefore = await queryCurrentSpendingSummary(writer);
  const startedAt = performance.now();
  const result = await applyPGliteFinancialPageAction(writer, request);
  const elapsedMs = performance.now() - startedAt;
  const summaryAfter = await queryCurrentSpendingSummary(writer);
  const patched = applySpendingSummaryDelta(summaryBefore.purchaseReport, result.baseKnowledgeAt, result.knowledgeAt, result.summaryDelta);
  if (patched.recordCount !== summaryAfter.purchaseReport.recordCount
      || JSON.stringify(patched.totalsByCurrency) !== JSON.stringify(summaryAfter.purchaseReport.totalsByCurrency))
    throw new Error(`${label} summary delta does not reproduce the committed summary`);
  if (!result.affectedRecords.some((record) => record.basis === "linked")) throw new Error(`${label} did not return its linked record`);
  return { result, elapsedMs };
}
const coldConfirmed = await timedPageAction(coldWriter, candidateAction(coldFixtureReport.purchaseReport.knowledgeAt, coldCandidate.candidateId), "cold candidate");
const coldConfirmMs = coldConfirmed.elapsedMs;
await coldWriter.close();
const rankStart = performance.now();
const ranked = await query.pairingCandidates({ invoiceIdentityId: targetInvoiceId, dataVersion: before.purchaseReport.knowledgeAt, limit: 50 });
const rankMs = performance.now() - rankStart;
const coldOrder = coldRanked.candidates.map((value) => value.transactionId).join(",");
const cachedOrder = ranked.candidates.map((value) => value.transactionId).join(",");
if (coldOrder !== cachedOrder) throw new Error("cold pairing order differs from cached pairing order");
const pagingStart = performance.now();
const pagedIds: string[] = [];
for (let offset = 0; offset < ranked.totalCandidateCount; offset += 100) {
  const page = await query.pairingCandidates({ invoiceIdentityId: targetInvoiceId, dataVersion: before.purchaseReport.knowledgeAt, offset, limit: 100 });
  if (page.candidates.length === 0) throw new Error(`pairing page ${offset} was unexpectedly empty`);
  pagedIds.push(...page.candidates.map((value) => value.transactionId));
}
const pagingMs = performance.now() - pagingStart;
if (pagedIds.length !== ranked.totalCandidateCount) throw new Error(`pairing paging count mismatch: ${pagedIds.length}/${ranked.totalCandidateCount}`);
if (new Set(pagedIds).size !== pagedIds.length) throw new Error("pairing paging returned duplicate transaction identities");
if (pagedIds.slice(0, ranked.candidates.length).join(",") !== cachedOrder) throw new Error("pairing paging prefix differs from cached ordering");
const targetInvoice = before.invoices.find((value) => value.invoiceId === targetInvoiceId);
if (!targetInvoice) throw new Error("target invoice missing from report");
const linkedTransactionIds = new Set(before.purchaseReport.records.filter((record) => record.basis === "linked" && record.transaction).map((record) => record.transaction!.transactionId));
const independentOrder = rankSpendingManualPaymentCandidates({
  revision: {
    seller: { name: targetInvoice.revision.seller.name },
    occurrence: { value: targetInvoice.revision.occurrence.value },
    total: targetInvoice.revision.total,
  },
}, before.spending.includedTransactions.filter((value) => !linkedTransactionIds.has(value.transactionId)))
  .map((value) => value.transactionId);
if (independentOrder.length !== pagedIds.length || independentOrder.some((id, index) => id !== pagedIds[index]))
  throw new Error("all pairing pages differ from the independent canonical rank order");
const confirmed = await timedPageAction(store, candidateAction(before.purchaseReport.knowledgeAt, candidate.candidateId), "warm candidate");
const warmConfirmMs = confirmed.elapsedMs;
const directFixture = await createFixture();
const directBefore = await createPGliteSpendingQuery(directFixture.store).current();
const directColdWriter = new PGliteStore(directFixture.database);
const directConfirmed = await timedPageAction(directColdWriter, {
  action: "confirm",
  kind: "direct",
  invoiceIdentityId: targetInvoiceId,
  transactionIdentityId: targetTransactionId,
  dataVersion: directBefore.purchaseReport.knowledgeAt,
}, "cold direct");
const coldDirectConfirmMs = directConfirmed.elapsedMs;
const totalStart = performance.now();
const after = await query.current();
if (after.purchaseReport.knowledgeAt !== confirmed.result.knowledgeAt)
  throw new Error("warm candidate action version differs from the committed report");
const verifyMs = performance.now() - totalStart;
// The fixture lists no invoice items; two per invoice, a large latte on every fourth, give an item search rows to read.
await store.exec(`
  INSERT INTO einvoice_items(item_id, revision_id, sequence, completeness, name, quantity_coefficient, quantity_scale,
    unit_price_coefficient, unit_price_scale, unit_price_currency, unit_price_currency_authority,
    amount_coefficient, amount_scale, amount_currency, amount_currency_authority, source_fact_json)
  SELECT decode(md5(encode(revision.revision_id, 'hex') || ':' || item.sequence), 'hex'), revision.revision_id, item.sequence, 'complete',
         CASE WHEN item.sequence = 2 THEN '司康'
              WHEN substring(revision.invoice_number from 3)::bigint % 4 = 0 THEN '拿鐵 大杯'
              ELSE '美式 中杯' END,
         '1', 0, '65', 0, 'TWD', 'taiwan/e-invoice/twd/v1', '65', 0, 'TWD', 'taiwan/e-invoice/twd/v1', '{}'
    FROM einvoice_invoice_revisions revision CROSS JOIN (VALUES (1), (2)) AS item(sequence)
`);
const searchMonth = "2026-06";
/** Two reads of one record page request: the first pays for what the query facade then holds for the version. */
async function timedRecordPage(request: Omit<SpendingRecordPageRequest, "knowledgeAt">) {
  const timings: number[] = [];
  let page: Awaited<ReturnType<typeof query.recordPage>> | null = null;
  for (let run = 0; run < 2; run += 1) {
    const startedAt = performance.now();
    page = await query.recordPage({ knowledgeAt: after.purchaseReport.knowledgeAt, limit: 50, ...request });
    timings.push(performance.now() - startedAt);
  }
  if (!page || "stale" in page) throw new Error(`record page ${JSON.stringify(request)} was stale`);
  return { firstMs: timings[0], secondMs: timings[1], records: page.records.length, matched: page.summary?.count ?? null };
}
const recordSearch = {
  monthPage: await timedRecordPage({ month: searchMonth }),
  monthSearch: await timedRecordPage({ month: searchMonth, query: "benchmark" }),
  monthItemSearch: await timedRecordPage({ month: searchMonth, query: "拿鐵" }),
  allMonthsSearch: await timedRecordPage({ month: null, query: "benchmark" }),
  allMonthsItemSearch: await timedRecordPage({ month: null, query: "拿鐵 大杯" }),
};
const actualCounts = {
  transactions: Number(countRows.transactions),
  invoices: Number(countRows.invoices),
  activeLinks: Number(countRows.activeLinks),
  dateFacts: Number(countRows.dateFacts),
  projectedEligible: Number(countRows.projectedEligible),
  eligibleTransactions: Number(countRows.eligibleTransactions),
  unlinkedEligibleTransactions: Number(coldRanked.totalCandidateCount),
};
if (actualCounts.unlinkedEligibleTransactions !== actualCounts.eligibleTransactions)
  throw new Error(`candidate completeness mismatch: ${JSON.stringify(actualCounts)}`);
if (actualCounts.activeLinks !== links) throw new Error(`active link count mismatch: ${actualCounts.activeLinks}/${links}`);
if (actualCounts.dateFacts !== transactions) throw new Error(`date fact count mismatch: ${actualCounts.dateFacts}/${transactions}`);
if (actualCounts.projectedEligible !== actualCounts.eligibleTransactions) throw new Error(`projection completeness mismatch: ${JSON.stringify(actualCounts)}`);
if (!coldRanked.candidates.some((value) => value.transactionId === targetTransactionId))
  throw new Error("cold pairing page omitted the reserved target transaction");
const timingGates = {
  coldRankMs: coldRankMs <= 1_000,
  coldConfirmMs: coldConfirmMs <= 1_000,
  cachedRankMs: rankMs <= 1_000,
  warmConfirmMs: warmConfirmMs <= 1_000,
  coldDirectConfirmMs: coldDirectConfirmMs <= 1_000,
};
const adr0028Pass = Object.values(timingGates).every(Boolean);
console.log(JSON.stringify({
  metadata: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    machine: os.cpus()[0]?.model ?? "unknown",
    cpuCount: os.cpus().length,
    memoryBytes: os.totalmem(),
    macos: macosVersion(),
    kernel: os.release(),
    electron: process.versions.electron ?? electronVersion.version ?? null,
    benchmark: "pglite-spending-performance",
    requested: { transactions, invoices, links },
    fixture: { linkRange: "1..links", reservedTarget: "invoice/transaction 0", targetRemainsUnlinked: true, coldSemantics: "fresh command store on the same warm PGlite WASM database; times the renderer's pageAction" },
  },
  setupMs,
  coldFixtureSetupMs: coldFixture.setupMs,
  coldRankMs,
  coldConfirmMs,
  coldConfirmAffectedRecords: coldConfirmed.result.affectedRecords.length,
  coldRankedCount: coldRanked.totalCandidateCount,
  coldOpenMs,
  rankMs,
  pagingMs,
  pagingPages: Math.ceil(ranked.totalCandidateCount / 100),
  warmConfirmMs,
  coldDirectConfirmMs,
  verifyMs,
  beforeKnowledge: before.purchaseReport.knowledgeAt,
  afterKnowledge: after.purchaseReport.knowledgeAt,
  candidateCount: before.purchaseReport.candidates.length,
  rankedCount: ranked.totalCandidateCount,
  affectedRecords: confirmed.result.affectedRecords.length,
  actualCounts,
  recordSearch,
  timingGates,
  adr0028Pass,
}, null, 2));
await store.close();
await directColdWriter.close();
if (!adr0028Pass) process.exitCode = 1;
