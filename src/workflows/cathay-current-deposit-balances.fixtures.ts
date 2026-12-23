import type { Page, Response } from "playwright";
import { CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS } from "../ledger/canonical/current-deposit-route-contracts.ts";
import {
  CATHAY_CURRENT_DOMESTIC_UI_PATH,
  CATHAY_CURRENT_FOREIGN_UI_PATH,
  type CathayCurrentDepositKind,
  type CathayCurrentDepositResponse,
} from "./cathay-current-deposit-balances.ts";
import { fakeProviderReply } from "./provider-response-reader.fixtures.ts";

const DOMESTIC_CONTRACT = CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS["cathay/domestic-deposit/current-balance-v1"];
const FOREIGN_CONTRACT = CURRENT_DEPOSIT_BALANCE_ROUTE_CONTRACTS["cathay/foreign-currency/current-balance-v1"];

/** A recorded Cathay overview response: the body as the provider sent it. */
export type CathayRecordedOverview = Readonly<{
  body: string;
  /** The HTTP Date header; within five minutes of the body's systemTime. */
  date: string;
  /** Domestic only: the twelve-digit account buttons the overview page renders. */
  uiAccounts?: readonly string[];
  /** How many overview POSTs opening the page triggers; the reader accepts only one. */
  posts?: number;
}>;

/**
 * Amounts are JSON number literals written as the provider writes them, such
 * as `1000.00`, so the parser's lexeme evidence keeps their scale.
 */
export function cathayDomesticOverviewBody(
  systemTime: string,
  rows: readonly Readonly<{ ui: string; ledger: string; available: string }>[],
): string {
  const datas = rows.map((row) =>
    `{"accountType":"DemandDeposit","accountNo":"0000${row.ui}","accountName":"synthetic","accountNickName":"synthetic","accountBalance":${row.ledger},"avaliableBalance":${row.available},"datas":[]}`);
  return `{"success":true,"systemTime":"${systemTime}","content":{"depositData":{"queryStatus":"Success","datas":[${datas.join(",")}]},"timeDepositData":[]}}`;
}

export function cathayForeignOverviewBody(
  systemTime: string,
  rows: readonly Readonly<{ number: string; details: readonly Readonly<{ currency: string; balance: string }>[] }>[],
): string {
  const demand = rows.map((row) => {
    const details = row.details.map((detail) =>
      `{"currencyId":"${detail.currency}","currencyCode":"${detail.currency}","currency":"${detail.currency}","balance":${detail.balance},"equalTwdBalance":0,"dueDate":null}`);
    return `{"account":"${row.number}","nickName":"synthetic","demandType":"DemandDeposit","status":"Normal","details":[${details.join(",")}]}`;
  });
  return `{"success":true,"systemTime":"${systemTime}","content":{"isGetDemandAccountSuccess":true,"demandAccounts":[${demand.join(",")}],"depositAccounts":[]}}`;
}

/** What the page reader returns for a recorded overview. */
export function cathayOverviewAcquired(
  kind: CathayCurrentDepositKind,
  overview: CathayRecordedOverview,
): CathayCurrentDepositResponse {
  const path = kind === "domestic" ? DOMESTIC_CONTRACT.endpointPath : FOREIGN_CONTRACT.endpointPath;
  return {
    evidence: { kind: "json", bytes: new TextEncoder().encode(overview.body) },
    response: {
      url: `https://${DOMESTIC_CONTRACT.endpointHost}${path}`,
      status: 200,
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", date: overview.date },
    },
    ...(overview.uiAccounts ? { uiAccountNumbers: overview.uiAccounts } : {}),
  };
}

function recordedResponse(path: string, overview: CathayRecordedOverview): Response {
  return fakeProviderReply({
    url: `https://${DOMESTIC_CONTRACT.endpointHost}${path}`,
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", date: overview.date },
    body: overview.body,
  });
}

/**
 * Cathay's signed-in page. Opening an overview's address delivers that
 * overview's recorded response to the page's listeners, as the provider's own
 * POST would.
 */
export function cathayOverviewPage(
  base: object,
  overviews: Readonly<{ domestic?: CathayRecordedOverview; foreign?: CathayRecordedOverview }>,
): Page {
  const listeners = new Set<(response: Response) => void>();
  const deliver = (response: Response) => {
    for (const listener of [...listeners]) listener(response);
  };
  const overviewAt: Record<string, Readonly<{ path: string; overview?: CathayRecordedOverview }>> = {
    [CATHAY_CURRENT_DOMESTIC_UI_PATH]: { path: DOMESTIC_CONTRACT.endpointPath, overview: overviews.domestic },
    [CATHAY_CURRENT_FOREIGN_UI_PATH]: { path: FOREIGN_CONTRACT.endpointPath, overview: overviews.foreign },
  };
  const uiButtons = overviews.domestic?.uiAccounts ?? [];
  return {
    ...base,
    frames: () => [],
    waitForTimeout: async () => undefined,
    goto: async (url: string) => {
      const { pathname } = new URL(url);
      const { path, overview } = overviewAt[pathname] ?? {};
      if (!path || !overview) throw new Error(`No recorded Cathay overview at ${pathname}.`);
      for (let post = 0; post < (overview.posts ?? 1); post += 1) deliver(recordedResponse(path, overview));
      return null;
    },
    on: (event: string, listener: (response: Response) => void) => {
      if (event === "response") listeners.add(listener);
    },
    off: (event: string, listener: (response: Response) => void) => {
      if (event === "response") listeners.delete(listener);
    },
    waitForResponse: (predicate: (response: Response) => boolean) =>
      new Promise<Response>((resolve) => {
        const listener = (response: Response) => {
          if (!predicate(response)) return;
          listeners.delete(listener);
          resolve(response);
        };
        listeners.add(listener);
      }),
    locator: (selector: string) => {
      if (selector !== "table button") throw new Error(`Unexpected Cathay overview selector ${selector}.`);
      return {
        count: async () => uiButtons.length,
        nth: (index: number) => ({ innerText: async () => uiButtons[index]! }),
      };
    },
  } as unknown as Page;
}
