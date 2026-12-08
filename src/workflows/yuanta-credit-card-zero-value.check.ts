import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createTestPGlite } from "../ledger/pglite/baseline-test-template.ts";
import { commitPGliteCanonicalCreditCardCapture } from "../ledger/pglite/credit-card.ts";
import { PGliteStore } from "../ledger/pglite/transaction.ts";
import { PGLITE_CANONICAL_CREDIT_CARD_COMMIT_COMMAND } from "../ledger/pglite/workflow-commands.ts";
import type { PGliteWorkflowRunItem } from "../ledger/pglite/workflow-run.ts";
import { yuantaCollectionContext, yuantaStagingHandle } from "./yuanta-collection.fixtures.ts";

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
  buildYuantaCanonicalCreditCardCaptures,
  deriveYuantaCanonicalHumanAttestation,
  stageYuantaCreditCard,
  yuantaCreditCardStatementsInputSchema,
} = await import("./yuanta-credit-card-statements.ts");
const { resolveYuantaSettledStatementCycles } = await import("./yuanta-credit-card-parser.ts");

const secret = "synthetic-managed-secret";
const identity = deriveYuantaCanonicalHumanAttestation(
  { yuanta_user_id: "synthetic-user", yuanta_account: "synthetic-account" },
  secret,
)!;
const periods = ["115/01", "115/02", "115/03", "115/04", "115/05", "115/06"];
const monthOptions = periods.map((label, index) => ({ index, label }));
const issuerSummaries = periods.map((period, index) => {
  const closeMonth = String(index + 1).padStart(2, "0");
  const dueMonth = String(index + 2).padStart(2, "0");
  return {
    period,
    closeDate: `2026-${closeMonth}-20`,
    issueDate: `2026-${closeMonth}-21`,
    dueDate: `2026-${dueMonth}-05`,
    balance: "1000",
    minimumPayment: "100",
  };
});

type Row = {
  creditCardNo: string;
  creditCardName: string;
  consumeDate: string;
  postedDate: string;
  description: string;
  countryCurrency: string;
  foreignExchangeDate: string;
  foreignAmount: string;
  twdAmount: string;
  paymentStatus: string;
  period: string | null;
};

const primaryCard = { creditCardNo: "4111-11**-****-1234", creditCardName: "SYNTHETIC PRIMARY CARD" };
const row = (period: string | null, description: string, twdAmount: string, consumeDate: string, postedDate: string): Row => ({
  ...primaryCard,
  consumeDate,
  postedDate,
  description,
  countryCurrency: "台灣/TWD",
  foreignExchangeDate: "",
  foreignAmount: "",
  twdAmount,
  paymentStatus: period ? "已繳" : "",
  period,
});

const purchases = periods.map((period, index) =>
  row(period, `SYNTHETIC BILLED ${period}`, "100.00", `2026-0${index + 1}-02`, `2026-0${index + 1}-03`));
const refund = row(null, "SYNTHETIC REFUND", "-25.00", "2026-07-02", "2026-07-03");
// A card-verification charge too small to round to one New Taiwan dollar.
const billedCardCheck: Row = {
  ...row("115/02", "SYNTHETIC CARD CHECK", "0", "2026-02-05", "2026-02-06"),
  countryCurrency: "美國/USD",
  foreignAmount: "0.01",
};
// The only row of a second card.
const unbilledCardCheck: Row = {
  ...row(null, "SYNTHETIC CARD CHECK", "0.00", "2026-07-05", "2026-07-06"),
  creditCardNo: "5222-22**-****-9012",
  creditCardName: "SYNTHETIC SECOND CARD",
};

function build(billedRows: readonly Row[], unbilledRows: readonly Row[]) {
  return buildYuantaCanonicalCreditCardCaptures({
    capture: {
      snapshotMode: "full",
      captureId: "yuanta-zero-value-capture",
      capturedAt: "2026-08-27T00:00:00.000Z",
      captureKinds: ["billed", "unbilled"],
      completenessEvidence: { bank: "yuanta", monthIndexes: [0, 1, 2, 3, 4, 5], unbilled: true, pagination: "none" },
    },
    identity,
    instrumentFingerprintSecret: secret,
    allMonthOptions: monthOptions,
    selectedMonthOptions: monthOptions,
    includeUnbilled: true,
    includeSummary: true,
    terminalPages: [true, true, true, true, true, true, true],
    billedRows,
    unbilledRows,
    statementSummaries: resolveYuantaSettledStatementCycles(issuerSummaries),
  })[0]!;
}

test("a zero-value row moves no money, so it is left out and the rest of the capture commits", async () => {
  const staged: PGliteWorkflowRunItem[] = [];
  await stageYuantaCreditCard(
    {
      allMonthOptions: monthOptions,
      selectedMonthOptions: monthOptions,
      billedRows: [...purchases, billedCardCheck],
      billedHistoryPages: issuerSummaries.map((summary, index) => ({
        sourceKey: "yuanta-credit-card.queryHistoryDetail.settled-summary-v2" as const,
        monthIndex: index,
        pageOrdinal: index,
        summary,
      })),
      terminalPages: [true, true, true, true, true, true, true],
      unbilledRows: [refund, unbilledCardCheck],
    },
    {
      ...yuantaCreditCardStatementsInputSchema.parse({}),
      canonicalHumanAttestation: identity,
      instrumentFingerprintSecret: secret,
    },
    yuantaCollectionContext(),
    yuantaStagingHandle(staged),
  );
  const item = staged[0]!;
  assert(item.command.kind === PGLITE_CANONICAL_CREDIT_CARD_COMMIT_COMMAND);
  const database = await createTestPGlite("ledger");
  const store = new PGliteStore(database);
  try {
    const committed = await commitPGliteCanonicalCreditCardCapture(store, item.command.request);
    assert.equal(committed.transactionCount, 7);
    const descriptions = await database.query<{ description: string }>(
      "SELECT DISTINCT description FROM transaction_revisions ORDER BY description",
    );
    assert.deepEqual(
      descriptions.rows.map(({ description }) => description),
      [...periods.map((period) => `SYNTHETIC BILLED ${period}`), "SYNTHETIC REFUND"],
    );
    const masks = await database.query<{ card_mask: string }>("SELECT card_mask FROM canonical_credit_card_instruments");
    assert.deepEqual(masks.rows.map(({ card_mask }) => card_mask), ["****1234"], "a card whose only rows are zero-value is not listed");
  } finally {
    await store.close();
  }
});

test("a billed zero-value row is not a member of its settled statement", () => {
  const capture = build([...purchases, billedCardCheck], [refund]);
  const february = capture.transactions.find((transaction) => transaction.description === "SYNTHETIC BILLED 115/02")!;
  const settled = capture.statements.find((statement) => statement.statementKey === february.statementKey);
  assert.ok(settled, "the zero-value row's cycle is still a settled statement");
  assert.deepEqual(settled.transactionSourceKeys, [february.sourceRecordKey]);
});

test("a zero-value row with an unsupported field still cancels the capture", () => {
  const cases: readonly (readonly [string, Row, RegExp])[] = [
    ["an invalid consume date", { ...billedCardCheck, consumeDate: "2026-02-30" }, /consume date/u],
    ["no posting date", { ...billedCardCheck, postedDate: "" }, /posting date/u],
    ["a foreign amount without its currency", { ...billedCardCheck, countryCurrency: "" }, /ISO currency/u],
    ["a negative foreign amount", { ...billedCardCheck, foreignAmount: "-0.01" }, /Foreign amount/u],
    ["a blank description", { ...billedCardCheck, description: "" }, /description/u],
    ["a posting date outside its settled cycle", { ...billedCardCheck, postedDate: "2026-03-25" }, /settled cycle/u],
    ["a billed period that was not queried", { ...billedCardCheck, period: "115/09" }, /missing its issuer settled statement summary/u],
    ["a card name that conflicts with its card's", { ...billedCardCheck, creditCardName: "SYNTHETIC OTHER CARD" }, /conflicts/u],
  ];
  for (const [name, zeroRow, expected] of cases)
    assert.throws(() => build([...purchases, zeroRow], [refund]), expected, name);
});

test("a malformed zero amount still fails", () => {
  for (const twdAmount of ["0e0", "0.0.0", "--0"])
    assert.throws(() => build([...purchases, { ...billedCardCheck, twdAmount }], [refund]), /exact signed decimal/u, twdAmount);
});

test("a zero-value row that no grid count accounts for is still rejected", () => {
  assert.equal(build([...purchases, billedCardCheck], [refund, unbilledCardCheck]).transactions.length, 7);
  // Listed with the billed grids but without a billed period, the row is in
  // neither a billed grid's count nor the unbilled grid's.
  assert.throws(() => build([...purchases, { ...billedCardCheck, period: null }], [refund]), /drifted/u);
});
