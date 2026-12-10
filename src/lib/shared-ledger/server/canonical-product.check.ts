import assert from "node:assert/strict";
import test from "node:test";
import { mapCanonicalProduct } from "./canonical-product.ts";
import type { CanonicalOverviewProjection } from "../../../ledger/canonical/canonical-overview-query.ts";
import { NO_PROVENANCE } from "../provenance.ts";

test("canonical product rows retain exact signed transaction and position values", () => {
  const transactionCoefficient = "9007199254740993";
  const positionCoefficient = "123456789012345678901";
  const projection: CanonicalOverviewProjection = {
    availability: "available",
    accounts: [
      {
        id: "account-1",
        sourceConnectionKey: "source-connection-1",
        sourceAccountKey: "sha256:synthetic-account-key",
        integrationNamespace: "synthetic",
        institutionKey: "yuanta-securities",
        accountNo: "account-1",
        stream: "investment",
        accountType: "investment",
        currency: "USD",
        label: "Synthetic investment",
        institution: "Synthetic",
        product: "Brokerage",
        group: "asset",
        kind: "brokerage",
        amounts: [],
        marginAmounts: [],
        positions: [
          {
            id: "position-1",
            accountId: "account-1",
            label: "Synthetic position",
            symbol: "SYN",
            name: "Synthetic position",
            kind: "brokerage",
            group: "asset",
            currency: "USD",
            amount: {
              currency: "USD",
              exact: { coefficient: positionCoefficient, scale: 3 },
              traces: [],
            },
            cost: { currency: "USD", exact: { coefficient: "100000", scale: 3 }, traces: [] },
            units: { coefficient: "1", scale: 0 },
          },
        ],
        transactionCount: 2,
        observedAt: "2026-09-08T12:00:00.000Z",
        availability: "available",
      },
    ],
    coveredAccounts: [],
    positions: [
      {
        id: "position-1",
        accountId: "account-1",
        label: "Synthetic position",
        symbol: "SYN",
        name: "Synthetic position",
        kind: "brokerage",
        group: "asset",
        currency: "USD",
        amount: {
          currency: "USD",
          exact: { coefficient: positionCoefficient, scale: 3 },
          traces: [],
        },
        cost: { currency: "USD", exact: { coefficient: "100000", scale: 3 }, traces: [] },
        units: { coefficient: "1", scale: 0 },
      },
    ],
    transactions: [
      {
        id: "transaction-1",
        accountId: "account-1",
        amount: { coefficient: transactionCoefficient, scale: 2 },
        currency: "USD",
        direction: "outflow",
        postingStatus: "posted",
        effectiveOn: "2026-09-07",
        description: "Synthetic outflow",
      },
      {
        id: "transaction-2",
        accountId: "account-1",
        amount: { coefficient: "1", scale: 0 },
        currency: "USD",
        direction: "inflow",
        postingStatus: "posted",
        effectiveOn: "2026-09-08",
        description: null,
      },
    ],
    sourceGaps: [],
    importedAt: "2026-09-08T12:00:00.000Z",
    knowledgePoint: 1,
  };

  const product = mapCanonicalProduct(projection, "assets");
  assert.equal(product.accounts[0]?.label, "Synthetic investment");
  const transaction = product.transactionsByAccount["account-1"]?.[0];
  assert.equal(transaction?.label, "Synthetic outflow");
  assert.deepEqual(transaction?.amountExact, {
    coefficient: `-${transactionCoefficient}`,
    scale: 2,
  });
  assert.equal(transaction?.amount, -90071992547409.92);
  assert.equal(product.transactionsByAccount["account-1"]?.[1]?.label, "");
  assert.notEqual(product.transactionsByAccount["account-1"]?.[1]?.label, "Canonical transaction");

  const position = product.positionsByAccount["account-1"]?.[0];
  assert.deepEqual(position?.valueExact, {
    coefficient: positionCoefficient,
    scale: 3,
  });
  assert.equal(position?.value, 123456789012345680);
  assert.deepEqual(position?.cost, { currency: "USD", value: 100, exact: { coefficient: "100000", scale: 3 } });
});

test("canonical products carry daily history only for the accounts they show", () => {
  const row = (date: string) => ({
    date,
    netAssets: [],
    dailyChange: [],
    assets: [{ currency: "TWD", value: 1 }],
    liabilities: [],
    accountChanges: [],
    positionCount: 0,
    provenance: NO_PROVENANCE,
  });
  const projection = {
    availability: "available",
    accounts: [],
    coveredAccounts: [],
    positions: [],
    transactions: [],
    sourceGaps: [],
    importedAt: null,
    knowledgePoint: 1,
  } as unknown as Parameters<typeof mapCanonicalProduct>[0];

  assert.deepEqual(mapCanonicalProduct(projection, "assets").dailyHistoryByAccount, {});
  const product = mapCanonicalProduct(projection, "assets", {
    dailyHistory: [row("2026-09-08")],
    dailyHistoryByAccount: { "hidden-account": [row("2026-09-08")] },
  });
  assert.deepEqual(product.dailyHistoryByAccount, {});
  assert.deepEqual(product.dailyHistory.map((item) => item.date), ["2026-09-08"]);
});

test("an account's last update is the Taipei date of its observedAt", () => {
  const account = (id: string, observedAt: string) => ({
    id,
    label: id,
    institution: "Synthetic",
    institutionKey: "fubon",
    product: "Deposit",
    group: "asset",
    kind: "deposit",
    amounts: [],
    marginAmounts: [],
    positions: [],
    transactionCount: 0,
    observedAt,
    availability: "awaiting",
  });
  const projection = {
    availability: "available",
    accounts: [account("stored-utc", "2026-01-31T16:00:00.000Z"), account("taipei", "2026-01-31T23:59:59+08:00")],
    coveredAccounts: [],
    positions: [],
    transactions: [],
    sourceGaps: [],
    importedAt: null,
    knowledgePoint: 1,
  } as unknown as Parameters<typeof mapCanonicalProduct>[0];

  assert.deepEqual(
    mapCanonicalProduct(projection, "assets").accounts.map(({ id, lastUpdated }) => ({ id, lastUpdated })),
    [{ id: "stored-utc", lastUpdated: "2026-02-01" }, { id: "taipei", lastUpdated: "2026-01-31" }],
  );
});
