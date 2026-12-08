import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  admitFubonCreditCardCapture,
  FubonCreditCardAdmissionError,
} from "../ledger/canonical/fubon-credit-card-admission.ts";
import { createTestPGlite } from "../ledger/pglite/baseline-test-template.ts";
import { commitPGliteCanonicalCreditCardCapture } from "../ledger/pglite/credit-card.ts";
import { PGliteStore } from "../ledger/pglite/transaction.ts";
import { PGLITE_CANONICAL_CREDIT_CARD_COMMIT_COMMAND } from "../ledger/pglite/workflow-commands.ts";
import { productCollectionHandle, type ProductStageRequest } from "../lib/automation/product-collection.ts";
import { strictSourceText } from "../lib/automation/source-text.ts";
import type { WorkflowContext } from "../lib/automation/workflow-executor.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) {
      try {
        return nextResolve(specifier, context);
      } catch {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  buildFubonCanonicalCreditCardCaptures,
  fubonCreditCardStatementsInputSchema,
  stageFubonCreditCard,
} = await import("./fubon-credit-card-statements.ts");
const { deriveFubonSourceConnectionKey } = await import("./fubon-source-connection.ts");

const input = {
  ...fubonCreditCardStatementsInputSchema.parse({
    canonicalHumanAttestation: {
      sourceConnectionKey: deriveFubonSourceConnectionKey({
        fubon_user_id: "synthetic-fubon-user",
        fubon_account: "synthetic-fubon-account",
      })!,
      identityEpochKey: "fubon-credit-epoch-v2",
      humanAttestedAccountKey: "portfolio-primary-a",
    },
  }),
  panFingerprintKey: { secret: "synthetic-fubon-zero-value-key" },
};

const summaries = [
  ["period-1", "2026-07-28", "2026-08-15"],
  ["period-2", "2026-06-28", "2026-07-15"],
  ["period-3", "2026-05-28", "2026-06-15"],
  ["period-4", "2026-04-28", "2026-05-15"],
  ["period-5", "2026-03-28", "2026-04-15"],
  ["period-6", "2026-02-28", "2026-03-15"],
].map(([period, issueDate, dueDate], index) => ({
  period: period!,
  issueDate: issueDate!,
  dueDate: dueDate!,
  balance: `${index + 1}.00`,
  minimumPayment: "1.00",
}));

type Row = Record<string, string>;

const row = (period: string, card: string, description: string, twdAmount: string, dates = ["115/01/03", "115/01/04"]): Row => ({
  statement_period: period,
  card_number: card,
  card_label: `正卡 ${card}`,
  consume_date: dates[0]!,
  posting_date: dates[1]!,
  description,
  twd_amount: twdAmount,
});

const coffee = row("period-1", "1234", "SYNTHETIC COFFEE", "10.00");
const books = row("period-1", "5678", "SYNTHETIC BOOKS", "20.00");
const refund = row("unbilled", "1234", "SYNTHETIC REFUND", "-5.00", ["115/07/03", "115/07/04"]);
// A card-verification charge too small to round to one New Taiwan dollar.
const billedCardCheck = { ...row("period-1", "1234", "SYNTHETIC CARD CHECK", "0"), foreign_currency: "USD", foreign_amount: "0.01" };
// The only row of card 9012.
const unbilledCardCheck = row("unbilled", "9012", "SYNTHETIC CARD CHECK", "0.00", ["115/07/05", "115/07/06"]);

/** The bank's grids, each declaring every row it served. */
function sourceGrids(statementRows: readonly Row[], unbilledRows: readonly Row[]) {
  const declared = (count: number) => ({
    currentPage: "1",
    currentPageSize: String(2_147_483_647),
    sourceDeclaredRowCount: count,
  });
  return [
    ...summaries.map((summary) => declared(statementRows.filter((candidate) => candidate.statement_period === summary.period).length)),
    unbilledRows.length === 0 ? { providerNoRecord: true as const } : declared(unbilledRows.length),
  ];
}

function build(statementRows: readonly Row[], unbilledRows: readonly Row[], gridStates = sourceGrids(statementRows, unbilledRows)) {
  return buildFubonCanonicalCreditCardCaptures({
    captureId: "capture-zero-value",
    observedAt: "2026-08-25T00:00:00.000Z",
    statementRows,
    unbilledRows,
    summaries,
    gridStates,
    input,
  })[0]!;
}

function cardCollection(observedAt: string) {
  const staged: ProductStageRequest[] = [];
  const context: WorkflowContext = {
    runId: "fubon-card-zero-value-check",
    signal: new AbortController().signal,
    now: () => observedAt,
    browser: { withPage: async () => { throw new Error("the card check has no browser"); } },
    text: strictSourceText,
    verification: { complete: async () => undefined },
    event: async () => undefined,
    signalEvent: async () => undefined,
  };
  const product = productCollectionHandle({
    now: context.now,
    text: context.text,
    signal: context.signal,
    stage: (...requests) => { staged.push(...requests); },
    reportActivity: async () => undefined,
    event: async () => undefined,
    collectionPeriod: () => assert.fail("Fubon credit cards declare no collection period"),
  });
  return { staged, context, product };
}

test("a zero-value row moves no money, so it is left out and the rest of the capture commits", async () => {
  const statementRows = [coffee, books, billedCardCheck];
  const unbilledRows = [refund, unbilledCardCheck];
  const { staged, context, product } = cardCollection("2026-08-25T00:00:00.000Z");
  await stageFubonCreditCard({
    statementRows,
    statementPeriods: summaries.map((summary) => summary.period),
    summaries,
    gridStates: sourceGrids(statementRows, unbilledRows),
    unavailablePeriodOffsets: [],
    unbilledRows,
  }, input, context, product);
  const item = staged[0]!;
  assert(item.command.kind === PGLITE_CANONICAL_CREDIT_CARD_COMMIT_COMMAND);
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    const committed = await commitPGliteCanonicalCreditCardCapture(store, item.command.request);
    assert.equal(committed.transactionCount, 3);
    const descriptions = await database.query<{ description: string }>(
      "SELECT DISTINCT description FROM transaction_revisions ORDER BY description",
    );
    assert.deepEqual(descriptions.rows.map(({ description }) => description), [
      "SYNTHETIC BOOKS",
      "SYNTHETIC COFFEE",
      "SYNTHETIC REFUND",
    ]);
    const masks = await database.query<{ card_mask: string }>(
      "SELECT card_mask FROM canonical_credit_card_instruments ORDER BY card_mask",
    );
    assert.deepEqual(masks.rows.map(({ card_mask }) => card_mask), ["****1234", "****5678"], "a card whose only rows are zero-value is not listed");
  } finally {
    await store.close();
  }
});

test("a billed zero-value row is not a member of its settled statement", () => {
  const capture = build([coffee, books, billedCardCheck], [refund]);
  const settled = capture.statements.find((statement) =>
    statement.transactionSourceKeys.includes(capture.transactions.find((transaction) => transaction.description === "SYNTHETIC COFFEE")!.sourceRecordKey));
  assert.ok(settled, "the zero-value row's cycle is still a settled statement");
  assert.equal(settled.transactionSourceKeys.length, 2);
});

test("a zero-value row with an unsupported field still cancels the capture", () => {
  const cases: readonly (readonly [string, readonly Row[], readonly Row[], RegExp])[] = [
    ["an invalid consume date", [coffee, { ...billedCardCheck, consume_date: "115/02/30" }], [refund], /consume date/u],
    ["no posting date", [coffee, { ...billedCardCheck, posting_date: "" }], [refund], /posting date/u],
    ["a currency without its foreign amount", [coffee, { ...billedCardCheck, foreign_amount: "" }], [refund], /foreign currency and amount/u],
    ["a currency that is not ISO", [coffee, { ...billedCardCheck, foreign_currency: "火星幣" }], [refund], /ISO currency/u],
    ["an inexact foreign amount", [coffee, { ...billedCardCheck, foreign_amount: "0.0.1" }], [refund], /foreign amount/u],
    ["a blank description", [coffee, { ...billedCardCheck, description: " " }], [refund], /description/u],
    ["a role that conflicts with its card's", [coffee, { ...billedCardCheck, card_label: "附卡 1234" }], [refund], /instrument role/u],
    ["no role on a card whose only rows are zero-value", [coffee], [refund, { ...unbilledCardCheck, card_label: "9012" }], /instrument role/u],
    ["a card key that is not four digits", [coffee, { ...billedCardCheck, card_number: "123" }], [refund], /observed-card-key-format/u],
    ["a billed period that was not queried", [coffee, { ...billedCardCheck, statement_period: "period-9" }], [refund], /drifted/u],
    ["a billed period served in the unbilled grid", [coffee], [refund, { ...unbilledCardCheck, statement_period: "period-1" }], /drifted/u],
    ["no queried period", [coffee], [refund, { ...unbilledCardCheck, statement_period: "" }], /queried statement period/u],
  ];
  for (const [name, statementRows, unbilledRows, expected] of cases)
    assert.throws(() => build(statementRows, unbilledRows), expected, name);
});

test("a malformed zero amount still fails", () => {
  for (const twdAmount of ["0e0", "0.0.0", "--0"])
    assert.throws(() => build([coffee, { ...billedCardCheck, twd_amount: twdAmount }], [refund]), /booked amount is not an exact source amount/u, twdAmount);
});

test("a grid count that does not account for the zero-value row is still rejected", () => {
  const statementRows = [coffee, books, billedCardCheck];
  const unbilledRows = [refund, unbilledCardCheck];
  const grids = sourceGrids(statementRows, unbilledRows);
  assert.equal(build(statementRows, unbilledRows, grids).transactions.length, 3);
  for (const [index, declared] of [[0, 2], [0, 4], [6, 1], [6, 3]] as const) {
    const miscounted = grids.map((grid, gridIndex) => gridIndex === index ? { ...grid, sourceDeclaredRowCount: declared } : grid);
    assert.throws(() => build(statementRows, unbilledRows, miscounted), /drifted/u, `grid ${index} declaring ${declared} rows`);
  }
});

test("admission rejects zero-value counts that do not account for the rows left out", () => {
  const capture = build([coffee, books, billedCardCheck], [refund, unbilledCardCheck]);
  assert.deepEqual(capture.scope.completeness.zeroValueRowCounts, [1, 0, 0, 0, 0, 0, 1]);
  const readmit = (zeroValueRowCounts: readonly number[]) => admitFubonCreditCardCapture({
    ...capture,
    scope: { ...capture.scope, completeness: { ...capture.scope.completeness, zeroValueRowCounts } },
    statements: capture.statements.map((statement) => ({ ...statement, minimumPayment: statement.minimumPayment ?? undefined })),
  });
  assert.equal(readmit([1, 0, 0, 0, 0, 0, 1]).transactions.length, 3);
  for (const counts of [[0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 2], [2, 0, 0, 0, 0, 0, 1], [0, 1, 0, 0, 0, 0, 1]])
    assert.throws(() => readmit(counts), FubonCreditCardAdmissionError, counts.join(","));
});
