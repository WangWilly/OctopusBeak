import { applyOperationalMigrations } from "./operational-migrations.ts";
import type { PGliteStore } from "./transaction.ts";

/**
 * Taxonomy rows the published package added after a data directory's
 * baseline was installed. These tables only accept inserts, so each step adds
 * rows and skips any a newer baseline already holds.
 */
const TAXONOMY_SEED_MIGRATIONS = [{
  id: "taxonomy-credit-card-inflow-kinds-v1",
  sql: `INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'credit-card/direction-enrichment', 'v1', 'derived', 'kind', 'reversal', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'credit-card/direction-enrichment', 'v1', 'derived', 'kind', 'income.reward', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'credit-card/direction-enrichment', 'v1', 'derived', 'kind', 'payment.credit_card', '["bank-rule"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // ADR 0138: the investment and loan event producer, its routes, then the Kinds it may write.
  id: "taxonomy-account-event-kinds-v1",
  sql: `INSERT INTO enrichment_producer_versions(
      producer_id, producer_version, taxonomy_id, taxonomy_version, confidence_threshold_basis_points
    ) VALUES
      ('account-event/kind-enrichment', 'v1', 'transaction-taxonomy', 'v1', 10000)
    ON CONFLICT DO NOTHING;
    INSERT INTO automatic_enrichment_authority_routes(
      route_id, subject_kind, field_name, scope_kind, scope_key, producer_id, producer_version,
      origin_policy, taxonomy_id, taxonomy_version, valid_from_commit_sequence, valid_to_commit_sequence
    ) VALUES
      ('yuanta-fund/investment/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'yuanta-fund/investment', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL),
      ('yuanta-trade/investment/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'yuanta-trade/investment', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL),
      ('maicoin/investment/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'maicoin/investment', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL),
      ('binance/investment/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'binance/investment', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL),
      ('yuanta/loan/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'yuanta/loan', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL),
      ('fubon/loan/event-kind-enrichment/v1/kind', 'transaction', 'kind', 'source_stream', 'fubon/loan', 'account-event/kind-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL)
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'investment.trade.buy', '["investment-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'investment.trade.sell', '["investment-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'investment.corporate_action', '["investment-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'income.dividend', '["investment-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'payment.loan', '["loan-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'loan.disbursement', '["loan-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'interest.charged', '["loan-event"]'),
      ('transaction-taxonomy', 'v1', 'account-event/kind-enrichment', 'v1', 'derived', 'kind', 'fee.loan', '["loan-event"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // TDCC settlement deposits get a bank Kind route, and a Cathay 網銀轉帳 may be a plain transfer.
  id: "taxonomy-deposit-kind-gaps-v1",
  sql: `INSERT INTO automatic_enrichment_authority_routes(
      route_id, subject_kind, field_name, scope_kind, scope_key, producer_id, producer_version,
      origin_policy, taxonomy_id, taxonomy_version, valid_from_commit_sequence, valid_to_commit_sequence
    ) VALUES
      ('tdcc/domestic-deposit/kind-enrichment/v4/kind', 'transaction', 'kind', 'source_stream', 'tdcc/domestic-deposit', 'bank/deposit-kind-enrichment', 'v4', 'derived', 'transaction-taxonomy', 'v1', 1, NULL)
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v1', 'derived', 'kind', 'transfer', '["bank-rule"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // ADR 0141: the interest-and-fees Personal Category, then the producer that derives it from a Kind.
  id: "taxonomy-interest-and-fees-v1",
  sql: `INSERT INTO taxonomy_codes(
      taxonomy_id, taxonomy_version, dimension, code, parent_code, definition, localization_key, aggregation_safe
    ) VALUES
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', NULL, 'Interest charged and fees for bank, card, and loan services.', 'transaction-taxonomy.category.interest_and_fees', 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_localizations(taxonomy_id, taxonomy_version, dimension, code, locale, label) VALUES
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'en', 'Interest And Fees'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'zh-Hant', '利息與手續費')
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_applicability(taxonomy_id, taxonomy_version, category_dimension, category_code, kind_dimension, kind_code) VALUES
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'purchase'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'payment'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'payment.bill'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'payment.loan'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'fee'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'fee.bank'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'fee.card'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'fee.loan'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'fee.investment'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'interest.charged'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'tax.payment'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'tax.refund'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'refund'),
      ('transaction-taxonomy', 'v1', 'category', 'interest_and_fees', 'kind', 'reversal')
    ON CONFLICT DO NOTHING;
    INSERT INTO enrichment_producer_versions(
      producer_id, producer_version, taxonomy_id, taxonomy_version, confidence_threshold_basis_points
    ) VALUES
      ('kind/category-enrichment', 'v1', 'transaction-taxonomy', 'v1', 10000)
    ON CONFLICT DO NOTHING;
    INSERT INTO automatic_enrichment_authority_routes(
      route_id, subject_kind, field_name, scope_kind, scope_key, producer_id, producer_version,
      origin_policy, taxonomy_id, taxonomy_version, valid_from_commit_sequence, valid_to_commit_sequence
    ) VALUES
      ('global/kind-category-enrichment/v1/category', 'transaction', 'category', 'global', NULL, 'kind/category-enrichment', 'v1', 'derived', 'transaction-taxonomy', 'v1', 1, NULL)
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v1', 'source', 'category', 'interest_and_fees', '["explicit-source-field"]'),
      ('transaction-taxonomy', 'v1', 'einvoice/item-category-enrichment', 'v1', 'derived', 'category', 'interest_and_fees', '["item-name","seller-tax-id","seller-name"]'),
      ('transaction-taxonomy', 'v1', 'kind/category-enrichment', 'v1', 'derived', 'category', 'interest_and_fees', '["kind"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // A card outflow whose issuer label names the card's interest or fee.
  id: "taxonomy-credit-card-charge-kinds-v1",
  sql: `INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'credit-card/direction-enrichment', 'v1', 'derived', 'kind', 'interest.charged', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'credit-card/direction-enrichment', 'v1', 'derived', 'kind', 'fee.card', '["bank-rule"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // ADR 0173: Fubon's and HNCB's transfer and bill labels.
  id: "taxonomy-bank-label-kinds-v1",
  sql: `INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v4', 'derived', 'kind', 'transfer', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v4', 'derived', 'kind', 'payment.bill', '["bank-rule"]')
    ON CONFLICT DO NOTHING;`,
}, {
  // Issue #601: a store installed before ADR 0171 cannot extend the published
  // rows of bank v4 and Cathay v1, so bank v5 and Cathay v2 declare every
  // evidence kind they write. Their Kind routes take over from the next commit,
  // so one route per scope is active at every Canonical Knowledge Point.
  id: "taxonomy-match-evidence-producer-versions-v1",
  sql: `INSERT INTO enrichment_producer_versions(
      producer_id, producer_version, taxonomy_id, taxonomy_version, confidence_threshold_basis_points
    ) VALUES
      ('cathay/domestic-deposit/automatic-enrichment', 'v2', 'transaction-taxonomy', 'v1', 7500),
      ('bank/deposit-kind-enrichment', 'v5', 'transaction-taxonomy', 'v1', 7500)
    ON CONFLICT DO NOTHING;
    INSERT INTO taxonomy_producer_compatibility(
      taxonomy_id, taxonomy_version, producer_id, producer_version, origin, field_name, output_code, evidence_kinds_json
    ) VALUES
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'purchase', '["description","merchant","mcc","combined","bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'cash.deposit', '["description","merchant","mcc","combined","bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'transfer.internal', '["description","merchant","mcc","combined","bank-rule","own-account-number-counterpart"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'payment.credit_card', '["description","merchant","mcc","combined","bank-rule","credit-card-statement-relation","preview-credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'transfer.external', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'transfer.investment_contribution', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'transfer.investment_withdrawal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'payment.loan', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'cash.withdrawal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.employment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.employment.salary', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.employment.bonus', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.business', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.pension', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.government_benefit', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.rental', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.reward', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.dividend', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'income.investment_distribution', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'fee.bank', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'fee.card', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'fee.loan', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'fee.investment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'interest.earned', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'interest.charged', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'tax.payment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'tax.refund', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'loan.disbursement', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'investment.trade.buy', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'investment.trade.sell', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'refund', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'reversal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'receipt', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived', 'kind', 'transfer', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'purchase', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'transfer.internal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation","own-account-number","own-account-number-counterpart"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'transfer.external', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'transfer.investment_contribution', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'transfer.investment_withdrawal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'payment.credit_card', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation","preview-credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'payment.loan', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'cash.deposit', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'cash.withdrawal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.employment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.employment.salary', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.employment.bonus', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.business', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.pension', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.government_benefit', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.rental', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.reward', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.dividend', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'income.investment_distribution', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'fee.bank', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'fee.card', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'fee.loan', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'fee.investment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'interest.earned', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'interest.charged', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'tax.payment', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'tax.refund', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'loan.disbursement', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'investment.trade.buy', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'investment.trade.sell', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'refund', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'reversal', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'receipt', '["bank-rule","investment-relation","loan-relation","credit-card-statement-relation"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'transfer', '["bank-rule"]'),
      ('transaction-taxonomy', 'v1', 'bank/deposit-kind-enrichment', 'v5', 'derived', 'kind', 'payment.bill', '["bank-rule"]')
    ON CONFLICT DO NOTHING;
    UPDATE automatic_enrichment_authority_routes
       SET valid_to_commit_sequence = (SELECT GREATEST(COALESCE(MAX(commit_sequence), 0) + 1, 2) FROM canonical_commits)
     WHERE field_name = 'kind' AND valid_to_commit_sequence IS NULL
       AND ((producer_id = 'bank/deposit-kind-enrichment' AND producer_version = 'v4')
         OR (producer_id = 'cathay/domestic-deposit/automatic-enrichment' AND producer_version = 'v1'));
    INSERT INTO automatic_enrichment_authority_routes(
      route_id, subject_kind, field_name, scope_kind, scope_key, producer_id, producer_version,
      origin_policy, taxonomy_id, taxonomy_version, valid_from_commit_sequence, valid_to_commit_sequence
    )
    SELECT route.route_id, 'transaction', 'kind', 'source_stream', route.scope_key, route.producer_id, route.producer_version,
           route.origin_policy, 'transaction-taxonomy', 'v1', next_commit.sequence, NULL
      FROM (VALUES
        ('cathay/domestic-deposit/automatic-enrichment/v2/kind', 'cathay/domestic-deposit', 'cathay/domestic-deposit/automatic-enrichment', 'v2', 'derived'),
        ('cathay/foreign-currency-deposit/kind-enrichment/v5/kind', 'cathay/foreign-currency-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('yuanta/domestic-deposit/kind-enrichment/v5/kind', 'yuanta/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('yuanta/foreign-currency-deposit/kind-enrichment/v5/kind', 'yuanta/foreign-currency-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('hncb/domestic-deposit/kind-enrichment/v5/kind', 'hncb/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('sinopac/domestic-deposit/kind-enrichment/v5/kind', 'sinopac/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('sinopac/foreign-currency-deposit/kind-enrichment/v5/kind', 'sinopac/foreign-currency-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('linebank/domestic-deposit/kind-enrichment/v5/kind', 'linebank/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('fubon/domestic-deposit/kind-enrichment/v5/kind', 'fubon/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('post/domestic-deposit/kind-enrichment/v5/kind', 'post/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('ctbc/domestic-deposit/kind-enrichment/v5/kind', 'ctbc/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived'),
        ('tdcc/domestic-deposit/kind-enrichment/v5/kind', 'tdcc/domestic-deposit', 'bank/deposit-kind-enrichment', 'v5', 'derived')
      ) AS route(route_id, scope_key, producer_id, producer_version, origin_policy)
     CROSS JOIN (SELECT GREATEST(COALESCE(MAX(commit_sequence), 0) + 1, 2) AS sequence FROM canonical_commits) AS next_commit
    ON CONFLICT DO NOTHING;`,
}] as const;

export function applyPgliteTaxonomySeed(store: PGliteStore): Promise<void> {
  return applyOperationalMigrations(store, "Taxonomy seed", TAXONOMY_SEED_MIGRATIONS, []);
}
