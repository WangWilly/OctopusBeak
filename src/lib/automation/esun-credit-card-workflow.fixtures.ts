import { EventEmitter } from "node:events";
import type { Page, Response } from "playwright";
import type { WorkflowContextWith } from "./workflow-executor.ts";
import { fakeProviderReply } from "../../workflows/provider-response-reader.fixtures.ts";
import { esunCreditCardWorkflow } from "../../workflows/esun-credit-card-statements.ts";
import { ESUN_SOURCE } from "./server/sources/esun.ts";
import { runVerifiedEntry } from "./server/verified-entry.ts";
import { withBoundProducts } from "./product-collection.fixtures.ts";
import type { EsunPortalPageReply, EsunPortalReply } from "../preview-sources/esun-portal.ts";

/** The redesigned card-summary endpoint the workflow waits on for current used credit. */
export const ESUN_CARD_SUMMARY_URL =
  "https://ebank.esunbank.com.tw/esb/mib-ccm-portal/ccmA1/ccmA1001/home/getCardSummary";

/** A 200 card-summary reply: its JSON body and response headers. */
export type EsunCardSummaryReply = Readonly<{ body: unknown; headers: Readonly<Record<string, string>> }>;

/** The past-year timeline the card-transactions popup requests. */
export const ESUN_TIMELINE_URL = "https://ebank.esunbank.com.tw/GW/creditLastYear/getFilterResult";
const summaryEndpoint = "https://ebank.esunbank.com.tw/GW/creditBill/getSummaryResult";

function monthAtOffset(now: Date, offset: number): { year: string; month: string; day: string } {
  const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
  const day = Math.min(now.getDate(), new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate());
  return {
    year: String(date.getFullYear()),
    month: String(date.getMonth() + 1).padStart(2, "0"),
    day: String(day).padStart(2, "0"),
  };
}

function jsonResponse(value: unknown, url: string, status = 200): Response {
  return fakeProviderReply({ url, status, method: "POST", body: JSON.stringify(value) });
}

/** One part of the timeline: `cursor` and the months from `newest` up to `end`, counted back from now. */
function timelineValue(now: Date, { cursor, newest = 0, end }: { cursor: number; newest?: number; end: number }): unknown {
  return {
    body: {
      rtnCode: "S",
      cursor,
      transList: Array.from({ length: end - newest }, (_, index) => {
        const offset = newest + index;
        const month = monthAtOffset(now, offset);
        return {
          year: month.year,
          month: month.month,
          transDetailList: [{
            merchantName: `Synthetic purchase ${offset}`,
            paymentCurrency: "TWD",
            paymentAmount: 100 + offset,
            transCurrency: "TWD",
            transAmount: 100 + offset,
            cardNo: "1234-****-****-5678",
            statusName: offset === 0 ? "已入帳" : "未入帳",
            transMonthDay: `${month.month}${month.day}`,
          }],
        };
      }),
    },
  };
}

function issuerSummary(period: string): unknown {
  const [year, month] = period.split("/").map(Number);
  const lastDay = new Date(year!, month!, 0).getDate();
  const dueDate = new Date(year!, month!, 20);
  return {
    body: {
      rtnCode: "S",
      billInfo: {
        billDate: `${year}${String(month).padStart(2, "0")}${String(lastDay).padStart(2, "0")}`,
        paymentDueDate: `${dueDate.getFullYear()}${String(dueDate.getMonth() + 1).padStart(2, "0")}20`,
        billTotalInfoList: [{ billTotalCurrency: "TWD", billTotalAmount: 3200 }],
        minimumPaymentInfoList: [{ minimumPaymentCurrency: "TWD", minimumPaymentAmount: 200 }],
      },
    },
  };
}

/** A notice can cover the shortcuts on the bank's signed-in page, so in these checks none can be clicked. */
export async function neverClickable(): Promise<void> {
  throw timeoutError("locator.click: Timeout 30000ms exceeded.");
}

function timeoutError(message: string): Error {
  return Object.assign(new Error(message), { name: "TimeoutError" });
}

/** The tabs E.SUN's single sign-on opens: each address leads to one card page, any other to none. */
export function esunCardTabs() {
  const paths: Readonly<Record<string, string>> = {
    "/esb/?sso=IESC-CARDTRANS&taskId=CCM01008": "/IESC/cardTrans",
    "/esb/?sso=IESC-CARDBILL&taskId=CCM01007": "/IESC/cardBill",
  };
  let current = "";
  let opened = Promise.withResolvers<void>();
  const open = (url: string) => {
    const path = paths[url];
    if (!path) throw new Error(`E.SUN opens no card page at ${url}.`);
    current = path;
    opened.resolve();
  };
  return {
    /** Runs the function the workflow sends into the page, with a `window` that can only open tabs; without a tab the wait for one times out. */
    run(inPage: (url: string) => unknown, url: string) {
      const before = Object.getOwnPropertyDescriptor(globalThis, "window");
      Object.defineProperty(globalThis, "window", { configurable: true, value: { open } });
      try {
        inPage(url);
      } finally {
        if (before) Object.defineProperty(globalThis, "window", before);
        else Reflect.deleteProperty(globalThis, "window");
      }
      opened.reject(timeoutError("page.waitForEvent: Timeout 30000ms exceeded."));
      opened = Promise.withResolvers<void>();
    },
    opened: () => opened.promise,
    path: () => current,
    /** The tab never reaches another address, so waiting for one times out. */
    async waitForURL(matches: (url: URL) => boolean) {
      if (matches(new URL(current, "https://ebank.esunbank.com.tw"))) return;
      throw timeoutError("page.waitForURL: Timeout 60000ms exceeded.");
    },
  };
}

/**
 * The card page's timeline. Picking the past-year option sends every part at once, as the page may
 * before the App asks for one, and then nothing more: a wait still open then, or started later, times out.
 */
export function esunTimelineTab(parts: readonly Response[]) {
  const sent = new EventEmitter();
  const timedOut = () => timeoutError("page.waitForResponse: Timeout 30000ms exceeded.");
  let ended = false;
  return {
    on: (event: string, listener: (response: Response) => void) => { sent.on(event, listener); },
    off: (event: string, listener: (response: Response) => void) => { sent.off(event, listener); },
    waitForResponse: (predicate: (response: Response) => boolean) => new Promise<Response>((resolve, reject) => {
      if (ended) reject(timedOut());
      sent.on("response", (response: Response) => { if (predicate(response)) resolve(response); });
      sent.once("ended", () => reject(timedOut()));
    }),
    getByText: (text: string | RegExp) => ({
      click: async () => {
        if (text !== "近一年刷卡明細") return;
        for (const part of parts) sent.emit("response", part);
        ended = true;
        sent.emit("ended");
      },
      isVisible: async () => true,
    }),
  };
}

export function createPage(options: {
  timelineBytes?: Uint8Array;
  timelineTimeout?: boolean;
  /** Sends the timeline as the bank does, in three parts with cursors 1, 2 and 4. */
  timelineInParts?: boolean;
  monthCount?: number;
  cursor?: number;
  /** Serves the first timeline page at this URL and status instead of a 200 from ESUN_TIMELINE_URL. */
  timelineUrl?: string;
  timelineStatus?: number;
  /** The host the card popups open on, and so the host their history replies are declared on. */
  popupHost?: string;
  portal?: (path: string, requestBody: Readonly<Record<string, unknown>>) => EsunPortalReply | EsunPortalPageReply;
  /** Serves getCardSummary as HTTP 200 with this reply; without it the summary answers 204. */
  cardSummary?: EsunCardSummaryReply;
} = {}): Page {
  const now = new Date(2026, 8, 25);
  const newestPeriod = monthAtOffset(now, 1);
  const oldestPeriod = monthAtOffset(now, 2);
  const periods = [
    `${newestPeriod.year}/${newestPeriod.month}`,
    `${oldestPeriod.year}/${oldestPeriod.month}`,
  ];
  const summaryUrl = summaryEndpoint.replace("ebank.esunbank.com.tw", options.popupHost ?? "ebank.esunbank.com.tw");
  const timelineUrl = options.timelineUrl ?? ESUN_TIMELINE_URL;
  const end = options.monthCount ?? 13;
  const timelineParts = options.timelineTimeout ? [] : options.timelineBytes
    ? [fakeProviderReply({ url: timelineUrl, status: options.timelineStatus, method: "POST", body: options.timelineBytes })]
    : (options.timelineInParts
      ? [{ cursor: 1, end: 3 }, { cursor: 2, newest: 3, end: 6 }, { cursor: 4, newest: 6, end }]
      : [{ cursor: options.cursor ?? 4, end }]
    ).map((part) => jsonResponse(timelineValue(now, part), timelineUrl, options.timelineStatus));
  const timelineTab = esunTimelineTab(timelineParts);
  const responses = [
    jsonResponse(issuerSummary(periods[1]!), summaryUrl),
    jsonResponse(issuerSummary(periods[0]!), summaryUrl),
  ];
  const inputValues = new Map<string, string>();
  const makeLocator = (selector: string) => ({
    waitFor: async () => undefined,
    click: async () => undefined,
    fill: async (value: string) => { inputValues.set(selector, value); },
    inputValue: async () => inputValues.get(selector) ?? "",
    isVisible: async () => true,
    allTextContents: async () => selector === ".info-scrollable li" ? periods : [],
    first() { return this; },
    last() { return this; },
    nth() { return this; },
    evaluate: async () => undefined,
    boundingBox: async () => ({ x: 1, y: 1, width: 640, height: 480 }),
  });
  const tabs = esunCardTabs();
  const popup = {
    ...timelineTab,
    url: () => `https://${options.popupHost ?? "ebank.esunbank.com.tw"}${tabs.path()}`,
    waitForURL: tabs.waitForURL,
    waitForResponse: async (predicate: (response: Response) => boolean) => {
      const index = responses.findIndex((response) => predicate(response));
      return index < 0 ? await timelineTab.waitForResponse(predicate) : responses.splice(index, 1)[0]!;
    },
    locator: (selector: string) => makeLocator(selector),
    close: async () => undefined,
  };
  const page = {
    url: () => "https://ebank.esunbank.com.tw/index.jsp",
    getByText: () => ({
      isVisible: async () => true,
      waitFor: async () => undefined,
      click: neverClickable,
    }),
    waitForEvent: async () => {
      await tabs.opened();
      return popup;
    },
    waitForResponse: async (predicate: (response: Response) => boolean) => {
      const response = options.cardSummary
        ? fakeProviderReply({
          url: ESUN_CARD_SUMMARY_URL,
          method: "POST",
          headers: options.cardSummary.headers,
          body: JSON.stringify(options.cardSummary.body),
        })
        : fakeProviderReply({ url: ESUN_CARD_SUMMARY_URL, status: 204, method: "POST", body: "" });
      if (predicate(response)) return response;
      throw new Error("Optional current-credit response not present.");
    },
    locator: (selector: string) => makeLocator(selector),
    getByRole: (_role: string, options: { name?: string } = {}) => ({
      click: async () => undefined,
      isVisible: async () => options.name !== "確定登入",
    }),
    goto: async () => undefined,
    on: () => undefined,
    waitForFunction: async () => undefined,
    evaluate: async (
      inPage: (url: string) => unknown,
      call: string | { path: string; requestBody: Readonly<Record<string, unknown>> },
    ) => {
      if (typeof call === "string") return tabs.run(inPage, call);
      if (!options.portal) throw new Error("The E.SUN portal was called without an attached product.");
      return pageReply(options.portal(call.path, call.requestBody));
    },
  };
  return page as unknown as Page;
}

/** What the signed-in page hands back for a reply the portal fake describes. */
function pageReply(reply: EsunPortalReply | EsunPortalPageReply): EsunPortalPageReply {
  if (reply.kind === "json")
    return { kind: "body", httpStatus: reply.httpStatus, base64: Buffer.from(reply.text, "utf8").toString("base64"), date: reply.date };
  if (reply.kind === "non-json")
    return { kind: "body", httpStatus: reply.httpStatus, base64: Buffer.from("<html></html>", "utf8").toString("base64"), date: null };
  return reply;
}

/** Runs E.SUN as the executor does: the Product collection run bound to ESUN_SOURCE and this input. */
export function runEsun(context: WorkflowContextWith<"financialCommit", "previewWrite">, input: unknown) {
  return runVerifiedEntry(ESUN_SOURCE, esunCreditCardWorkflow, withBoundProducts(context, ESUN_SOURCE, input), input);
}

