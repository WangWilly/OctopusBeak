import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { CATHAY_KIND_ENRICHMENT_ROUTE_ID } from "../canonical/transaction-taxonomy.ts";
import { readPGliteCashFlow } from "./cash-flow.ts";
import { derivedEnrichmentEmissions, undeclaredEmissions } from "./derived-enrichment-emissions-fixture.ts";
import { querySpendingReport } from "./spending-facts.ts";
import { installFinancialStore } from "./store-layout.ts";
import { createSpendingCategoryFixture } from "./spending-test-fixture.ts";
import type { PGliteStore } from "./transaction.ts";

const idBytes = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex");

test("a loan row captured before its producer existed gets its Kind when the store next opens, once", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    // Projected with no recorded event, as every loan row was before ADR 0138.
    const interest = await fixture.addTransaction({
      amount: "1200", direction: "inflow", date: "2026-09-21", account: "mortgage",
      accountStream: { namespace: "yuanta", stream: "loan", accountType: "loan" },
    });
    await installFinancialStore(fixture.database);
    await fixture.store.query(
      `INSERT INTO loan_transaction_facts(transaction_id, revision_id, source_record_id, capture_id, commit_id, occurrence_index, event_kind, event_source_code, event_evidence_contract_version)
       SELECT revision.transaction_id, revision.revision_id, revision.source_record_id, revision.capture_id, revision.commit_id, 1, 'interest', 'FIXTURE', 'fixture/loan-event'
         FROM current_transactions current_row JOIN transaction_revisions revision ON revision.revision_id = current_row.revision_id
        WHERE current_row.transaction_id = $1`,
      [idBytes(interest)],
    );
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key LIKE 'kind-rederivation-%'");
    const kindOf = async () => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(interest)])).rows[0]?.value_text ?? null;
    assert.equal(await kindOf(), null);

    await installFinancialStore(fixture.database);
    assert.equal(await kindOf(), "interest.charged");

    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("Cathay labels, Cathay foreign-currency rows and TDCC deposits get their Kind, and a store projected without them gains it on open", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const withdrawal = await fixture.addTransaction({
      amount: "1000", direction: "outflow", date: "2026-09-21", account: "cathay-twd", description: "自行提款",
      accountStream: { namespace: "cathay", stream: "domestic-deposit", accountType: "depository", institutionKey: "cathay" },
    });
    const foreign = await fixture.addTransaction({
      amount: "30", direction: "outflow", date: "2026-09-22", account: "cathay-usd", description: "跨行匯款",
      accountStream: { namespace: "cathay", stream: "foreign-currency-deposit", accountType: "depository", institutionKey: "cathay" },
    });
    const settlement = await fixture.addTransaction({
      amount: "500", direction: "inflow", date: "2026-09-23", account: "tdcc-fubon", description: "行動換匯 · 0123",
      accountStream: { namespace: "tdcc", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" },
    });
    const kinds = async () => Promise.all([withdrawal, foreign, settlement].map(async (id) => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(id)])).rows[0]?.value_text ?? null));
    const expected = ["cash.withdrawal", "transfer.external", "transfer.internal"];
    assert.deepEqual(await kinds(), expected);

    // A store projected before this change held no Kind for these rows.
    await installFinancialStore(fixture.database);
    await fixture.store.query("DELETE FROM current_transaction_enrichment WHERE field_name = 'kind'");
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-deposit-kind-gaps-v1"]);
    assert.deepEqual(await kinds(), [null, null, null]);
    await installFinancialStore(fixture.database);
    assert.deepEqual(await kinds(), expected);
  } finally {
    await fixture.close();
  }
});

test("rows whose Kind is interest or a fee, projected before the Kind decided a category, get it when the store next opens, once (ADR 0141)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const deposit = { namespace: "fubon", stream: "domestic-deposit", accountType: "depository" } as const;
    const fee = await fixture.addTransaction({ amount: "15", direction: "outflow", date: "2026-09-10", description: "手續費", account: "salary-account", accountStream: deposit });
    const interest = await fixture.addTransaction({
      amount: "1200", direction: "inflow", date: "2026-09-21", account: "mortgage",
      accountStream: { namespace: "fubon", stream: "loan", accountType: "loan" }, event: { loan: "interest" },
    });
    await installFinancialStore(fixture.database);
    // A store projected before ADR 0141 held no category for these rows.
    await fixture.store.query("DELETE FROM current_transaction_enrichment WHERE field_name = 'category'");
    const tables = ["enrichment_taxonomy_assertion_values", "assertion_transitions", "assertion_provenance", "enrichment_run_outputs", "assertions"];
    for (const table of tables) await fixture.store.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    const scope = "SELECT assertion_id FROM assertions WHERE field_name = 'category' AND producer_id = $1";
    const producer = ["kind/category-enrichment"];
    await fixture.store.query(`DELETE FROM enrichment_taxonomy_assertion_values WHERE assertion_id IN (${scope})`, producer);
    await fixture.store.query(`DELETE FROM assertion_transitions WHERE assertion_id IN (${scope})`, producer);
    await fixture.store.query(`DELETE FROM assertion_provenance WHERE assertion_id IN (${scope})`, producer);
    await fixture.store.query("DELETE FROM enrichment_run_outputs WHERE field_name = 'category' AND route_id = $1", ["global/kind-category-enrichment/v1/category"]);
    await fixture.store.query("DELETE FROM assertions WHERE field_name = 'category' AND producer_id = $1", producer);
    for (const table of tables) await fixture.store.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-interest-and-fees-category-v1"]);
    const categories = async () => Promise.all([fee, interest].map(async (id) => (await fixture.store.query<{ taxonomy_code: string; origin: string }>(
      "SELECT taxonomy_code, origin FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'category'", [idBytes(id)])).rows[0] ?? null));
    assert.deepEqual(await categories(), [null, null]);

    await installFinancialStore(fixture.database);
    assert.deepEqual(await categories(), [{ taxonomy_code: "interest_and_fees", origin: "derived" }, { taxonomy_code: "interest_and_fees", origin: "derived" }]);
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("a card's interest or fee line projected as a purchase gets its Kind and the interest-and-fees category when the store next opens, once (ADR 0142)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    // Projected before the card outflow classifier: the issuer's label read as a purchase.
    const fee = await fixture.addTransaction({ amount: "45", date: "2026-09-12", description: "測試商店" });
    await installFinancialStore(fixture.database);
    await fixture.store.query("ALTER TABLE transaction_revisions DISABLE TRIGGER USER");
    await fixture.store.query(
      `UPDATE transaction_revisions SET description = $2
        WHERE revision_id = (SELECT revision_id FROM current_transactions WHERE transaction_id = $1)`,
      [idBytes(fee), "國外交易服務費"],
    );
    await fixture.store.query("ALTER TABLE transaction_revisions ENABLE TRIGGER USER");
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-credit-card-charge-kinds-v1"]);
    const read = async (field: string) => (await fixture.store.query<{ taxonomy_code: string }>(
      "SELECT taxonomy_code FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = $2", [idBytes(fee), field])).rows[0]?.taxonomy_code ?? null;
    assert.deepEqual([await read("kind"), await read("category")], ["purchase", null]);

    await installFinancialStore(fixture.database);
    assert.deepEqual([await read("kind"), await read("category")], ["fee.card", "interest_and_fees"]);
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("a deposit fee line projected as a transfer gets its fee Kind and the interest-and-fees category when the store next opens, once", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const fee = await fixture.addTransaction({
      amount: "15", direction: "outflow", date: "2026-09-12", description: "跨行轉帳", account: "salary-account",
      accountStream: { namespace: "fubon", stream: "domestic-deposit", accountType: "depository" },
    });
    await installFinancialStore(fixture.database);
    // Projected before fee labels were read first: the label's 跨行 made it a transfer.
    await fixture.store.query("ALTER TABLE transaction_revisions DISABLE TRIGGER USER");
    await fixture.store.query(
      `UPDATE transaction_revisions SET description = $2
        WHERE revision_id = (SELECT revision_id FROM current_transactions WHERE transaction_id = $1)`,
      [idBytes(fee), "跨行手續費"],
    );
    await fixture.store.query("ALTER TABLE transaction_revisions ENABLE TRIGGER USER");
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-bank-fee-labels-v1"]);
    const read = async (field: string) => (await fixture.store.query<{ taxonomy_code: string }>(
      "SELECT taxonomy_code FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = $2", [idBytes(fee), field])).rows[0]?.taxonomy_code ?? null;
    assert.deepEqual([await read("kind"), await read("category")], ["transfer.external", null]);

    await installFinancialStore(fixture.database);
    assert.deepEqual([await read("kind"), await read("category")], ["fee.bank", "interest_and_fees"]);
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("a Cathay deposit a card statement matches, projected with its passbook label's Kind, becomes a card bill payment when the store next opens, once (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const paid = await fixture.addTransaction({
      amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", account: "cathay-twd",
      accountStream: { namespace: "cathay", stream: "domestic-deposit", accountType: "depository", institutionKey: "cathay" },
    });
    await installFinancialStore(fixture.database);
    // The statement was already stored, but the Cathay classifier returned before the match was read.
    const [card] = (await fixture.store.query<{ account_id: Uint8Array; capture_id: Uint8Array }>(
      `SELECT account.account_id, capture.capture_id
         FROM financial_accounts account, source_captures capture
        WHERE account.stream = 'credit-card' AND capture.capture_key = 'fixture-bank'`,
    )).rows;
    const statementId = randomBytes(16);
    await fixture.store.query(
      "INSERT INTO canonical_credit_card_statements(statement_id, integration_namespace, account_id, statement_key) VALUES ($1, 'fubon', $2, '2026-09')",
      [statementId, card!.account_id],
    );
    await fixture.store.query(
      `INSERT INTO canonical_credit_card_statement_revisions(
         statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
         cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
         minimum_coefficient, minimum_scale, evidence_source_record_key
       ) VALUES ($1, $2, '2026-09:1', 1, $3, '2026-08-21', '2026-09-20', '2026-09-25', '2026-10-10', 'TWD', '12345', 0, NULL, NULL, 'fixture-statement')`,
      [randomBytes(16), statementId, card!.capture_id],
    );
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-cathay-relations-v1"]);
    const kindOf = async () => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(paid)])).rows[0]?.value_text ?? null;
    assert.equal(await kindOf(), "transfer");

    await installFinancialStore(fixture.database);
    assert.equal(await kindOf(), "payment.credit_card");
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("a deposit outflow equal to a card statement's minimum payment, projected while only totals matched, becomes a card bill payment when the store next opens, once (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const paid = await fixture.addTransaction({
      amount: "1235", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", account: "cathay-twd",
      accountStream: { namespace: "cathay", stream: "domestic-deposit", accountType: "depository", institutionKey: "cathay" },
    });
    await installFinancialStore(fixture.database);
    // The statement was already stored, but only its total was a candidate.
    const [card] = (await fixture.store.query<{ account_id: Uint8Array; capture_id: Uint8Array }>(
      `SELECT account.account_id, capture.capture_id
         FROM financial_accounts account, source_captures capture
        WHERE account.stream = 'credit-card' AND capture.capture_key = 'fixture-bank'`,
    )).rows;
    const statementId = randomBytes(16);
    await fixture.store.query(
      "INSERT INTO canonical_credit_card_statements(statement_id, integration_namespace, account_id, statement_key) VALUES ($1, 'fubon', $2, '2026-09')",
      [statementId, card!.account_id],
    );
    await fixture.store.query(
      `INSERT INTO canonical_credit_card_statement_revisions(
         statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
         cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
         minimum_coefficient, minimum_scale, evidence_source_record_key
       ) VALUES ($1, $2, '2026-09:1', 1, $3, '2026-08-21', '2026-09-20', '2026-09-25', '2026-10-10', 'TWD', '12345', 0, '1235', 0, 'fixture-statement')`,
      [randomBytes(16), statementId, card!.capture_id],
    );
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-statement-minimum-v1"]);
    const kindOf = async () => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(paid)])).rows[0]?.value_text ?? null;
    assert.equal(await kindOf(), "transfer");

    await installFinancialStore(fixture.database);
    assert.equal(await kindOf(), "payment.credit_card");
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("a Fubon outflow whose note names another of the person's accounts, and that account's matching inflow, projected before the match, become transfers when the store next opens, once (ADR 0171)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const inflow = await fixture.addTransaction({
      amount: "5000", direction: "inflow", date: "2026-09-11", description: "網銀存入", account: "98765432109876",
      accountStream: { namespace: "sinopac", stream: "domestic-deposit", accountType: "depository", institutionKey: "sinopac" },
    });
    const outflow = await fixture.addTransaction({
      amount: "5000", direction: "outflow", date: "2026-09-10", description: "網銀支出 · 備註", account: "12345678901234",
      accountStream: { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" },
    });
    await installFinancialStore(fixture.database);
    // Projected before notes were read: the note already named the SinoPac account.
    await fixture.store.query("ALTER TABLE transaction_revisions DISABLE TRIGGER USER");
    await fixture.store.query(
      `UPDATE transaction_revisions SET description = $2
        WHERE revision_id = (SELECT revision_id FROM current_transactions WHERE transaction_id = $1)`,
      [idBytes(outflow), "網銀支出 · 98765432109876"],
    );
    await fixture.store.query("ALTER TABLE transaction_revisions ENABLE TRIGGER USER");
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-own-account-number-v1"]);
    const kinds = async () => Promise.all([outflow, inflow].map(async (id) => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(id)])).rows[0]?.value_text ?? null));
    assert.deepEqual(await kinds(), ["purchase", "receipt"]);

    await installFinancialStore(fixture.database);
    assert.deepEqual(await kinds(), ["transfer.internal", "transfer.internal"]);
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

test("Fubon and HNCB rows projected before their labels were read get the label's Kind when the store next opens, once (ADR 0173)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const transfer = await fixture.addTransaction({
      amount: "3000", direction: "outflow", date: "2026-09-10", description: "測試商店", account: "fubon-twd",
      accountStream: { namespace: "fubon", stream: "domestic-deposit", accountType: "depository", institutionKey: "fubon" },
    });
    const bill = await fixture.addTransaction({
      amount: "800", direction: "outflow", date: "2026-09-12", description: "測試商店", account: "hncb-twd",
      accountStream: { namespace: "hncb", stream: "domestic-deposit", accountType: "depository", institutionKey: "hncb" },
    });
    await installFinancialStore(fixture.database);
    // Projected before the labels were read: the rows already carried them.
    await fixture.store.query("ALTER TABLE transaction_revisions DISABLE TRIGGER USER");
    for (const [id, description] of [[transfer, "行動跨轉 · 測試收款人"], [bill, "繳 費 · 測試瓦斯"]] as const)
      await fixture.store.query(
        `UPDATE transaction_revisions SET description = $2
          WHERE revision_id = (SELECT revision_id FROM current_transactions WHERE transaction_id = $1)`,
        [idBytes(id), description],
      );
    await fixture.store.query("ALTER TABLE transaction_revisions ENABLE TRIGGER USER");
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-fubon-hncb-labels-v1"]);
    const kinds = async () => Promise.all([transfer, bill].map(async (id) => (await fixture.store.query<{ value_text: string }>(
      "SELECT value_text FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(id)])).rows[0]?.value_text ?? null));
    assert.deepEqual(await kinds(), ["purchase", "purchase"]);

    await installFinancialStore(fixture.database);
    assert.deepEqual(await kinds(), ["transfer.external", "payment.bill"]);
    const before = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), before, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});

const BANK = "bank/deposit-kind-enrichment";
const CATHAY = "cathay/domestic-deposit/automatic-enrichment";
const CATHAY_V1_KIND_ROUTE = "cathay/domestic-deposit/automatic-enrichment/v1/kind";

/**
 * Rewrites a store to what the code before issue #601 left: Kinds written by
 * bank v4 and Cathay v1 on open routes, no bank v5 or Cathay v2 rows, and v4's
 * and v1's match-evidence rows as a baseline installed before ADR 0171 holds them.
 */
async function rewindToPreviousProducerVersions(store: PGliteStore): Promise<void> {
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

async function storeDeclarations(store: PGliteStore) {
  const rows = await store.query<{ producer_id: string; producer_version: string; origin: "source" | "derived"; field_name: "kind" | "category"; output_code: string | null; evidence_kinds_json: string }>(
    "SELECT producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json FROM taxonomy_producer_compatibility");
  return rows.rows.map((row) => ({
    producerId: row.producer_id, producerVersion: row.producer_version, origin: row.origin, field: row.field_name,
    outputCode: row.output_code, evidenceKinds: JSON.parse(row.evidence_kinds_json) as string[],
  }));
}

test("a store installed before bank v5 and Cathay v2 declares every pair they write, and re-derives its Kinds under them once with the same values and totals (issue #601)", async () => {
  const fixture = await createSpendingCategoryFixture();
  try {
    const deposit = (namespace: string, account: string) =>
      ({ account, accountStream: { namespace, stream: "domestic-deposit", accountType: "depository", institutionKey: namespace } }) as const;
    const ids = {
      purchase: await fixture.addTransaction({ amount: "420", direction: "outflow", date: "2026-09-03", description: "測試商店", ...deposit("fubon", "fubon-twd") }),
      cardBill: await fixture.addTransaction({ amount: "3100", direction: "outflow", date: "2026-09-04", description: "行動繳費 · 繳富邦信用卡款", ...deposit("fubon", "fubon-twd") }),
      naming: await fixture.addTransaction({ amount: "7000", direction: "outflow", date: "2026-09-10", description: "網銀支出 · 11112222333344", ...deposit("fubon", "fubon-twd") }),
      counterpart: await fixture.addTransaction({ amount: "7000", direction: "inflow", date: "2026-09-11", description: "跨行轉入", ...deposit("cathay", "11112222333344") }),
      withdrawal: await fixture.addTransaction({ amount: "1000", direction: "outflow", date: "2026-09-12", description: "自行提款", ...deposit("cathay", "11112222333344") }),
      unsupported: await fixture.addTransaction({ amount: "55", direction: "outflow", date: "2026-09-13", description: "測試說明", ...deposit("cathay", "11112222333344") }),
      statementPaid: await fixture.addTransaction({ amount: "12345", direction: "outflow", date: "2026-10-03", description: "網銀轉帳", ...deposit("cathay", "11112222333344") }),
    };
    const [card] = (await fixture.store.query<{ account_id: Uint8Array; capture_id: Uint8Array }>(
      `SELECT account.account_id, capture.capture_id
         FROM financial_accounts account, source_captures capture
        WHERE account.stream = 'credit-card' AND capture.capture_key = 'fixture-bank'`,
    )).rows;
    const statementId = randomBytes(16);
    await fixture.store.query(
      "INSERT INTO canonical_credit_card_statements(statement_id, integration_namespace, account_id, statement_key) VALUES ($1, 'fubon', $2, '2026-09')",
      [statementId, card!.account_id],
    );
    await fixture.store.query(
      `INSERT INTO canonical_credit_card_statement_revisions(
         statement_revision_id, statement_id, revision_key, revision_number, created_capture_id,
         cycle_start, cycle_end, issue_date, due_date, currency, balance_coefficient, balance_scale,
         minimum_coefficient, minimum_scale, evidence_source_record_key
       ) VALUES ($1, $2, '2026-09:1', 1, $3, '2026-08-21', '2026-09-20', '2026-09-25', '2026-10-10', 'TWD', '12345', 0, NULL, NULL, 'fixture-statement')`,
      [randomBytes(16), statementId, card!.capture_id],
    );
    await fixture.store.query("DELETE FROM pglite_operational_migrations WHERE migration_key = $1", ["kind-rederivation-cathay-relations-v1"]);
    await installFinancialStore(fixture.database);

    const range = { startDate: "2026-09-01", endDate: "2026-10-31" } as const;
    const kinds = async () => Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([name, id]) => {
      const row = (await fixture.store.query<{ value_text: string; route_id: string }>(
        "SELECT value_text, route_id FROM current_transaction_enrichment WHERE transaction_id = $1 AND field_name = 'kind'", [idBytes(id)])).rows[0];
      return [name, row ? `${row.value_text} on ${row.route_id}` : null] as const;
    })));
    const totals = async () => {
      const cashFlow = await readPGliteCashFlow(fixture.store, range);
      const spending = await querySpendingReport(fixture.store, "current", await fixture.knowledgeAt(), null, range);
      return {
        cashFlow: cashFlow.totals,
        cashFlowRows: cashFlow.transactions.map((row) => [row.transactionId, row.kind, row.cashFlow]),
        spending: [spending.totalsByCurrency, spending.categoryTotalsByCurrency, spending.unclassifiedByCurrency],
        spendingRows: spending.includedTransactions.map((row) => row.transactionId),
      };
    };
    const written = await kinds();
    const writtenTotals = await totals();
    assert.deepEqual(written, {
      purchase: "purchase on fubon/domestic-deposit/kind-enrichment/v5/kind",
      cardBill: "payment.credit_card on fubon/domestic-deposit/kind-enrichment/v5/kind",
      naming: "transfer.internal on fubon/domestic-deposit/kind-enrichment/v5/kind",
      counterpart: `transfer.internal on ${CATHAY_KIND_ENRICHMENT_ROUTE_ID}`,
      withdrawal: `cash.withdrawal on ${CATHAY_KIND_ENRICHMENT_ROUTE_ID}`,
      unsupported: null,
      statementPaid: `payment.credit_card on ${CATHAY_KIND_ENRICHMENT_ROUTE_ID}`,
    });

    await rewindToPreviousProducerVersions(fixture.store);
    const previous = Object.fromEntries(Object.entries(written).map(([name, kind]) =>
      [name, kind?.replace("/v5/kind", "/v4/kind").replace(CATHAY_KIND_ENRICHMENT_ROUTE_ID, CATHAY_V1_KIND_ROUTE) ?? null]));
    assert.deepEqual(await kinds(), previous);
    assert.deepEqual(await totals(), writtenTotals, "the rewound store reads as the previous code left it");
    const previousEmissions = derivedEnrichmentEmissions().map((emission) =>
      emission.producerId === BANK ? { ...emission, producerVersion: "v4" }
        : emission.producerId === CATHAY ? { ...emission, producerVersion: "v1" }
        : emission);
    assert.deepEqual(undeclaredEmissions(previousEmissions, await storeDeclarations(fixture.store)), [
      "bank/deposit-kind-enrichment@v4 kind=payment.credit_card on preview-credit-card-statement-relation",
      "bank/deposit-kind-enrichment@v4 kind=transfer.internal on own-account-number",
      "bank/deposit-kind-enrichment@v4 kind=transfer.internal on own-account-number-counterpart",
      "cathay/domestic-deposit/automatic-enrichment@v1 kind=payment.credit_card on credit-card-statement-relation",
      "cathay/domestic-deposit/automatic-enrichment@v1 kind=payment.credit_card on preview-credit-card-statement-relation",
      "cathay/domestic-deposit/automatic-enrichment@v1 kind=transfer.internal on own-account-number-counterpart",
    ], "the gap issue #601 names");

    const opened = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.deepEqual(undeclaredEmissions(derivedEnrichmentEmissions(), await storeDeclarations(fixture.store)), []);
    assert.deepEqual(await kinds(), written);
    assert.deepEqual(await totals(), writtenTotals);
    const routes = await fixture.store.query<{ producer_version: string; valid_from: string; valid_to: string | null }>(
      `SELECT producer_version, valid_from_commit_sequence::text AS valid_from, valid_to_commit_sequence::text AS valid_to
         FROM automatic_enrichment_authority_routes WHERE field_name = 'kind' AND producer_id IN ($1, $2)`,
      [BANK, CATHAY]);
    const handover = String(opened + 1);
    assert.deepEqual(
      new Set(routes.rows.map((row) => `${row.producer_version}:${row.valid_from}-${row.valid_to ?? ""}`)),
      new Set([`v4:1-${handover}`, `v1:1-${handover}`, `v5:${handover}-`, `v2:${handover}-`]),
      "each scope's old route ends where its new one begins");

    const reopened = await fixture.knowledgeAt();
    await installFinancialStore(fixture.database);
    assert.equal(await fixture.knowledgeAt(), reopened, "a second open re-derives nothing");
  } finally {
    await fixture.close();
  }
});
