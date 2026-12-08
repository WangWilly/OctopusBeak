import assert from "node:assert/strict";
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto";
import test from "node:test";
import { createMegaSource, encryptMegaLogin, megaVirtualDevice } from "./mega-source.ts";
import { calibratedCaptchaSolver, MEGA_CAPTCHA_FAMILY } from "./preview-captcha.ts";
import { blankPng, fakeHttpOpener, jsonResponse, runPreviewSource, depositCollection, productCollections, scriptedRecognizer, type FakeRoute } from "./preview-source-harness.ts";
import { PreviewSourceFailure, type PreviewFailureReason } from "./source-kit.ts";
import type { PreviewHttpRequest, PreviewHttpResponse } from "./browser-http.ts";
import type { PreviewProduct, PreviewWrite } from "../../ledger/pglite/preview-financial-data.ts";
import { parsePreviewCreditCollection } from "../../ledger/pglite/preview-credit.ts";
import { parsePreviewLoanCollection } from "../../ledger/pglite/preview-loan.ts";
import type { ProductRunResult } from "../automation/workflow-run-result.ts";

const credentials = {
  PREVIEW_MEGA_DEPOSIT_ID_NUMBER: "a000000001",
  PREVIEW_MEGA_DEPOSIT_USER_CODE: "user01",
  PREVIEW_MEGA_DEPOSIT_PASSWORD: "secret-pass",
};

const testKey = generateKeyPairSync("rsa", { modulusLength: 1024 });
const jwk = testKey.publicKey.export({ format: "jwk" });
const SESSION_KEY = "0123456789abcdeffedcba9876543210"; // gitleaks:allow synthetic test key
const cipherToken = {
  SessionKey: SESSION_KEY,
  RSAPublicKeyModulus: Buffer.from(jwk.n!, "base64url").toString("hex"),
  RSAPublicKeyExponent: Buffer.from(jwk.e!, "base64url").toString("hex"),
};

const ADAPTER = "POST /ixtein/v2/adapters/ibmb/imp-pmb-adapter/resource";
const ok = (rsData: string) => jsonResponse(`{"code":"0000","rsData":${rsData}}`);
type ResourceRoute = (rqData: Record<string, unknown>, call: number) => PreviewHttpResponse;

const row = (txDate: string, drcr: string, amount: string, item = "轉帳") =>
  `{"txDate":"${txDate}","DRCR":"${drcr}","amount":${amount},"paymentItem":"${item}","serialNo":"1"}`;

const CARD_A = "0000000000006789";
const CARD_B = "0000000000004321";
const CARD_UNLISTED = "0000000000009999";
const bill = (type: string, month: string, currency: string, total: string, paid: string) =>
  `{"ACCT_TYPE":"${type}","ACCT_MON":"${month}","CURR_CODE":"${currency}","THIS_TTL_AMT":${total},"PAYMENT_AMT":${paid}}`;
const statementRow = (month: string, currency: string, total: string, minimum: string, due?: string) =>
  JSON.stringify({ acctMon: month, currCode: currency, thisTtlAmt: total, minPay: minimum, thisPayAmt: "0", ...(due === undefined ? {} : { lastpayDate: due }) });
const billLists = (general: readonly string[], fancy: readonly string[] = [], rido: readonly string[] = []): ResourceRoute => () =>
  ok(`{"generalRecordList":[${general.join(",")}],"fancyRecordList":[${fancy.join(",")}],"ridoRecordList":[${rido.join(",")}]}`);
const purchase = (fields: Record<string, string>) =>
  JSON.stringify({ cardNo: CARD_A, sourceCurr: "TWD", destinationCurr: "TWD", ...fields });

// Derived, unverified loan fixtures: field names and value formats follow all-set-tw's megabank test (mobile-api.test.ts), not a capture.
const MORTGAGE = "000011111";
const PERSONAL = "000022222";
const loanInfo = (...rows: readonly Record<string, string>[]) => rows.map((fields) => JSON.stringify(fields));
const LOAN_INFO = loanInfo({ loanNo: MORTGAGE, loanCurr: "TWD", loanBal: "8,000,000" }, { loanNo: PERSONAL, loanCurr: "TWD", loanBal: "300,000" });
const loanRow = (fields: Record<string, string> = {}) => JSON.stringify({
  loanNo: MORTGAGE, loanType: "長擔購置住宅放款", loanStartDate: "2025/07/04", loanEndDate: "2065/07/04", loanAmt: "10,000,000",
  loanCurr: "TWD", intRate: "1.7750", payPeriod: "015", payAmt: "14,589", payDate: "2026/10/04", deductionDate: "04", ...fields,
});
const overviewWith = (loans: readonly string[] | null): ResourceRoute => () => jsonResponse(
  `{"code":"0000","rsData":{"depositInfoList":[{"DRACT":"MG-7788","DRCUR":"TWD","AVLBA":1234.50,"NAME":"活期儲蓄存款"},{"DRACT":"MG-7788","DRCUR":"usd","AVLBA":"10.25","NAME":"外幣活存"}]${loans === null ? "" : `,"loanInfoList":[${loans.join(",")}]`}}}`,
  { date: "Thu, 15 Oct 2026 01:59:00 GMT" },
);
const loanList = (...rows: string[]): ResourceRoute => () => jsonResponse(`{"code":"0000","rsData":{"loanList":[${rows.join(",")}]}}`, { date: "Thu, 15 Oct 2026 01:57:00 GMT" });

const defaults: Record<string, ResourceRoute> = {
  "/fco/fco00001/initialize": () => ok("{}"),
  "/fco/fco00001/captcha": () => ok(JSON.stringify({ image: `data:image/jpeg;base64,${Buffer.from("jpg").toString("base64")}` })),
  "/fco/fco00001/e2ee": () => ok(JSON.stringify({ isE2EE: true, cipherToken: JSON.stringify(cipherToken) })),
  "/fco/fco02003/login": () => ok('{"resultType":"0","secondFactorFlag":"N","isHighIpFar":false}'),
  "/fco/fco10001/home": overviewWith(LOAN_INFO),
  "/fln/fln01001/home": loanList(
    loanRow(),
    loanRow({ loanNo: PERSONAL, loanType: "個人信用貸款", loanStartDate: "114/01/15", loanEndDate: "121/01/15", loanAmt: "500,000", intRate: "2.5%", payPeriod: "第009期", payAmt: "", payDate: "" }),
  ),
  "/fao/fao01001/query": (rqData) => rqData.currency === "USD"
    ? ok(`{"list":[${row("2026/10/05", "C", "10.25", "外幣轉入")}],"tsqName":""}`)
    : ok(rqData.tsqName === ""
    ? `{"list":[${row("2026/10/03", "D", "250.00")},${row("2026/10/03", "D", "250.00")}],"tsqName":"Q2"}`
    : `{"list":[${row("20261004", "C", "1000", "薪資")}],"tsqName":""}`),
  "/fco/fco02011/logout": () => ok("{}"),
  "/fco/fco10007/home": () => jsonResponse(`{"code":"0000","rsData":{"creditCardBillInfoList":[${[
    bill("01", "202609", "TWD", '"1,000"', "200"),
    bill("01", "202608", "TWD", "900", "900"),
    bill("01", "999912", "TWD", "300.50", "0"),
    bill("05", "202609", "TWD", "200", "0"),
    bill("05", "999912", "TWD", "0", "0"),
    bill("01", "202609", "USD", '"10.25"', '"20"'),
    bill("01", "999912", "USD", '"0"', '"0"'),
  ].join(",")}]}}`, { date: "Thu, 15 Oct 2026 01:58:00 GMT" }),
  "/fao/fao01009/home": billLists(
    [statementRow("202609", "TWD", "1,000", "100", "2026/10/15"), statementRow("202608", "TWD", "900", "90", "2026/09/15"), statementRow("202609", "USD", "10.25", "1", "2026/10/15")],
    [statementRow("202609", "TWD", "200", "20", "2026/10/15")],
    [statementRow("999912", "TWD", "300", "0")],
  ),
  "/fao/fao01010/home": () => ok(`{"cardNumbers":[{"cardNo":"${CARD_A}","cardName":"測試正卡"},{"cardNo":"${CARD_B}","cardName":"測試副卡"}]}`),
  "/fao/fao01010/query": () => ok(`{"detailList":[{"cardNo":"${CARD_A}","detailList":[${[
    purchase({ purchaseDate: "2026/10/03", merchantChiName: "測試商店", destinationAmt: "300", acctMon: "999912" }),
    purchase({ purchaseDate: "2026/10/03", merchantChiName: "測試商店", destinationAmt: "300", acctMon: "999912" }),
    purchase({ purchaseDate: "2026/09/24", merchantChiName: "測試退款", destinationAmt: "-50", acctMon: "202609", postDate: "2026/09/26" }),
  ].join(",")}]},${purchase({ cardNo: CARD_B, purchaseDate: "2026/10/05", merchantChiName: "海外商店", sourceAmt: "12", sourceCurr: "USD", destinationAmt: "12.00", destinationCurr: "USD", acctMon: "999912" })}]}`),
};

function routes(overrides: Record<string, ResourceRoute> = {}, extra: Record<string, FakeRoute> = {}): Record<string, FakeRoute> {
  const table = { ...defaults, ...overrides };
  const calls = new Map<string, number>();
  const dispatch: FakeRoute = (request: PreviewHttpRequest) => {
    const body = JSON.parse(request.body!);
    const route = table[body.resource];
    if (!route) throw new Error(`Unrouted Mega resource ${body.resource}`);
    const call = calls.get(body.resource) ?? 0;
    calls.set(body.resource, call + 1);
    return route(body.rqData, call);
  };
  return {
    "POST /ixtein/oauth/token": () => jsonResponse({ access_token: "at-1" }),
    "POST /ixtein/main/init": () => jsonResponse({ statusCode: "0000" }),
    [`${ADAPTER}/ixtein-pmbinit`]: dispatch,
    [`${ADAPTER}/prelogin`]: dispatch,
    [`${ADAPTER}/megapmb`]: dispatch,
    [`${ADAPTER}/login`]: () => jsonResponse({}, { "x-auth-token": "xa-1" }),
    ...extra,
  };
}

const solveCaptcha = async () => "12345";

async function run(overrides: Record<string, ResourceRoute> = {}, extra: Record<string, FakeRoute> = {}, products: readonly PreviewProduct[] = ["deposit"]) {
  const http = fakeHttpOpener(routes(overrides, extra));
  const result = await runPreviewSource(createMegaSource({ http, solveCaptcha }), credentials, undefined, products);
  const resources = http.requests.map((request) => request.body?.startsWith("{") ? JSON.parse(request.body).resource : undefined);
  return { ...result, http, resources };
}

test("a Mega run writes each account and currency with exact amounts, DRCR directions, and paged NT-dollar history", async () => {
  const { receipt, writes, observations, http, resources } = await run();
  assert.deepEqual(receipt, { accounts: 2, balances: 2, transactions: 4, statements: 0, closedAccounts: 0 });
  const [twd, usd] = depositCollection(writes[0]!).accounts;
  assert.equal(twd!.sourceAccountKey, "MG-7788:TWD");
  assert.deepEqual(twd!.balances, [
    { kind: "available", amount: "1234.50", currency: "TWD", observedAt: { at: "2026-10-15T01:59:00.000Z", source: "reported" } },
  ], "the JSON number lexeme survives, and the HTTP Date is the as-of time");
  assert.deepEqual(twd!.transactions.map(({ sourceRowKey, amount, currency, direction, postedAt }) => ({ sourceRowKey, amount, currency, direction, postedAt })), [
    { sourceRowKey: "2026-10-03:D:250.00:轉帳#0", amount: "250.00", currency: "TWD", direction: "outflow", postedAt: { precision: "day", value: "2026-10-03" } },
    { sourceRowKey: "2026-10-03:D:250.00:轉帳#1", amount: "250.00", currency: "TWD", direction: "outflow", postedAt: { precision: "day", value: "2026-10-03" } },
    { sourceRowKey: "2026-10-04:C:1000:薪資#0", amount: "1000", currency: "TWD", direction: "inflow", postedAt: { precision: "day", value: "2026-10-04" } },
  ], "D is an outflow, C an inflow, and identical same-day rows stay distinct");
  assert.deepEqual(usd!.balances.map(({ amount, currency }) => ({ amount, currency })), [{ amount: "10.25", currency: "USD" }]);
  assert.equal(usd!.currency, "USD");

  const pages = http.requests.filter((request) => request.body?.includes("/fao/fao01001/query")).map((request) => JSON.parse(request.body!).rqData);
  assert.deepEqual(pages.map(({ tsqName, currency, startDate, endDate }) => ({ tsqName, currency, startDate, endDate })), [
    { tsqName: "", currency: "TWD", startDate: "2026/08/01", endDate: "2026/10/15" },
    { tsqName: "Q2", currency: "TWD", startDate: "2026/08/01", endDate: "2026/10/15" },
    { tsqName: "", currency: "USD", startDate: "2026/08/01", endDate: "2026/10/15" },
  ], "the NT-dollar account follows its tsqName cursor, and the foreign-currency account is queried in its own currency");
  assert.ok(observations.some((entry) => entry.endpoint === "/fco/fco10001/home" && entry.status === 200));
  assert.ok(observations.some((entry) => entry.endpoint === "/fao/fao01001/query"));
  assert.equal(resources.at(-1), "/fco/fco02011/logout", "the session is signed out after collection");
  const query = http.requests.find((request) => request.body?.includes("/fco/fco10001/home"))!;
  assert.equal(query.headers!["x-auth-token"], "xa-1", "the adapter login's x-auth-token is sent on later resources");
  assert.equal(query.headers!.Authorization, "Bearer at-1");
});

test("the password leaves only inside the RSA-wrapped 3DES envelope", async () => {
  const { http } = await run();
  assert.ok(!JSON.stringify(http.requests).includes("secret-pass"));
  const login = JSON.parse(http.requests.find((request) => request.body?.includes("/fco/fco02003/login"))!.body!);
  assert.equal(login.rqData.captchaCode, "12345");
  assert.equal(login.rqData.pxdLength, 11);
  assert.equal(login.rqData.isDeviceBinded, false);

  const plain = privateDecrypt({ key: testKey.privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(login.rqData.e2eeData.padStart(256, "0"), "hex"));
  const prefix = Buffer.from("A000000001|USER01/");
  assert.deepEqual(plain.subarray(0, prefix.length), prefix, "the identifiers are upper-cased and precede the 3DES block");
  const key = Buffer.from(SESSION_KEY, "hex");
  const des = createDecipheriv("des-ede3-cbc", Buffer.concat([key, key.subarray(0, 8)]), Buffer.alloc(8));
  const password = Buffer.concat([des.update(plain.subarray(prefix.length)), des.final()]).toString("utf8");
  assert.equal(password, "secret-pass     ", "the password is space-padded to 16 characters before 3DES");
  assert.notEqual(encryptMegaLogin("A", "B", "x", cipherToken), encryptMegaLogin("A", "B", "x", cipherToken), "PKCS#1 v1.5 padding is randomized");
});

test("the virtual device is stable per sign-in identifier and sent on every resource", async () => {
  const device = megaVirtualDevice("A000000001", "USER01");
  assert.deepEqual(device, megaVirtualDevice("A000000001", "USER01"));
  assert.notEqual(device.deviceCode, megaVirtualDevice("A000000001", "USER02").deviceCode);
  assert.match(device.deviceCode, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/u);
  const { http } = await run();
  const bodies = http.requests.filter((request) => request.url.includes("/resource/") && !request.url.endsWith("/resource/login")).map((request) => JSON.parse(request.body!));
  assert.ok(bodies.every((body) => body.deviceIxd === device.deviceCode && body.deviceUKey === device.deviceUKey && body.seed === device.seed));
});

const captchaImage = (png: Buffer): ResourceRoute => () => ok(JSON.stringify({ image: `data:image/png;base64,${png.toString("base64")}` }));
const unsure = { text: "12345", confidence: 0.84 };

async function runCalibrated(results: readonly { text: string; confidence: number }[], image = blankPng(100, 49)) {
  const recognizer = scriptedRecognizer(results);
  const http = fakeHttpOpener(routes({ "/fco/fco00001/captcha": captchaImage(image) }));
  const result = await runPreviewSource(createMegaSource({ http, solveCaptcha: calibratedCaptchaSolver(MEGA_CAPTCHA_FAMILY, recognizer) }), credentials, undefined, ["deposit"]);
  const resources = http.requests.map((request) => request.body?.startsWith("{") ? JSON.parse(request.body).resource : undefined);
  return { ...result, http, recognizer, resources };
}

const SIGN_IN_RESOURCES = new Set(["/fco/fco00001/captcha", "/fco/fco00001/e2ee", "/fco/fco02003/login"]);
const signInResources = (resources: readonly unknown[]) => resources.filter((resource) => SIGN_IN_RESOURCES.has(resource as string));

test("an unaccepted CAPTCHA is refreshed through the captcha API without a login, and e2ee follows the accepted one", async () => {
  const { receipt, recognizer, resources, http } = await runCalibrated([unsure, unsure, { text: "24680", confidence: 0.85 }]);
  assert.deepEqual(receipt, { accounts: 2, balances: 2, transactions: 4, statements: 0, closedAccounts: 0 });
  assert.equal(recognizer.calls.length, 3, "one recognition on each of three challenges");
  assert.deepEqual(signInResources(resources), [
    "/fco/fco00001/captcha", "/fco/fco00001/captcha", "/fco/fco00001/captcha", "/fco/fco00001/e2ee", "/fco/fco02003/login",
  ], "no login between refreshes, and the cipherToken is fetched after the last challenge");
  const login = JSON.parse(http.requests.find((request) => request.body?.includes("/fco/fco02003/login"))!.body!);
  assert.equal(login.rqData.captchaCode, "24680");
});

test("five unaccepted challenges end the round as verification-failed without a login", async () => {
  const { errorCode, events, resources, writes, recognizer } = await runCalibrated(Array.from({ length: 5 }, () => unsure));
  assert.equal(errorCode, "verification-failed");
  assert.ok(events.some((event) => event.code === "verification-solver-exhausted"));
  assert.deepEqual(signInResources(resources), Array.from({ length: 5 }, () => "/fco/fco00001/captcha"), "no e2ee and no login");
  assert.equal(recognizer.calls.length, 5);
  assert.equal(writes.length, 0);
});

test("a CAPTCHA outside the Mega family is refused after the captcha request and before any login", async () => {
  const http = fakeHttpOpener(routes({ "/fco/fco00001/captcha": captchaImage(blankPng(120, 40)) }));
  const result = await runPreviewSource(createMegaSource({ http }), credentials, undefined, ["deposit"]);
  assert.equal(result.errorCode, "verification-configuration-failed");
  assert.ok(result.events.some((event) => event.code === "solver-challenge-unsupported"));
  const resources = http.requests.map((request) => request.body?.startsWith("{") ? JSON.parse(request.body).resource : undefined);
  assert.deepEqual(signInResources(resources), ["/fco/fco00001/captcha"], "the production factory solves instead of refusing up front");
});

test("a rejected sign-in and a rejected CAPTCHA are typed", async () => {
  const login = (code: string) => ({ "/fco/fco02003/login": () => jsonResponse({ code, rsData: {} }) });
  const rejected = await run(login("E001"));
  assert.equal(rejected.errorCode, "authentication-failed");
  assert.equal(rejected.writes.length, 0);
  assert.equal((await run(login("0113"))).errorCode, "verification-failed");
});

test("a second factor or an SMS gate after a remote sign-in ends as device-registration-required", async () => {
  const secondFactor = await run({ "/fco/fco02003/login": () => ok('{"secondFactorFlag":"Y","isHighIpFar":false}') });
  assert.equal(secondFactor.errorCode, "device-registration-required");
  assert.equal(secondFactor.writes.length, 0);
  assert.equal(secondFactor.resources.at(-1), "/fco/fco02011/logout");

  const sms = await run({
    "/fco/fco02003/login": () => ok('{"secondFactorFlag":"N","isHighIpFar":true}'),
    "/fco/fco10001/home": () => jsonResponse({ code: "SYS014" }),
  });
  assert.equal(sms.errorCode, "device-registration-required");
  assert.ok(!sms.resources.includes("/fco/fco00001/getverifycode"), "no SMS is requested");

  const local = await run({ "/fco/fco10001/home": () => jsonResponse({ code: "SYS014" }) });
  assert.equal(local.errorCode, "source-validation-failed", "SYS014 without the remote flag is not an SMS gate");
});

test("history paging fails closed on a repeated cursor or past the page bound", async () => {
  const cases: Record<string, ResourceRoute> = {
    "repeated cursor": () => ok(`{"list":[${row("2026/10/03", "D", "1")}],"tsqName":"SAME"}`),
    "page bound": (_rqData, call) => ok(`{"list":[${row("2026/10/03", "D", "1")}],"tsqName":"Q${call + 1}"}`),
    "non-text cursor": () => ok(`{"list":[],"tsqName":5}`),
  };
  for (const [name, route] of Object.entries(cases)) {
    const result = await run({ "/fao/fao01001/query": route });
    assert.equal(result.errorCode, "source-collection-failed", name);
    assert.equal(result.writes.length, 0, `${name} writes nothing`);
    assert.ok(result.observations.length > 0, `${name} keeps observed responses for a structure report`);
    if (name === "repeated cursor") assert.equal(result.resources.filter((resource) => resource === "/fao/fao01001/query").length, 2, "a repeated cursor stops at once");
  }
});

test("a missing currency, a malformed amount, a signed amount, and an unknown DRCR are refused before write", async () => {
  const cases: Record<string, readonly [PreviewFailureReason, Record<string, ResourceRoute>]> = {
    "missing currency": ["missing-currency", { "/fco/fco10001/home": () => ok('{"depositInfoList":[{"DRACT":"MG-7788","AVLBA":"1"}]}') }],
    "malformed amount": ["malformed-amount", { "/fco/fco10001/home": () => ok('{"depositInfoList":[{"DRACT":"MG-7788","DRCUR":"TWD","AVLBA":"1.2.3"}]}') }],
    "malformed row amount": ["malformed-amount", { "/fao/fao01001/query": () => ok(`{"list":[${row("2026/10/03", "D", '"12a"')}],"tsqName":""}`) }],
    "signed amount": ["unexpected-response", { "/fao/fao01001/query": () => ok(`{"list":[${row("2026/10/03", "D", "-5")}],"tsqName":""}`) }],
    "unknown DRCR": ["unexpected-response", { "/fao/fao01001/query": () => ok(`{"list":[${row("2026/10/03", "X", "5")}],"tsqName":""}`) }],
    "conflicting duplicate account": ["unexpected-response", { "/fco/fco10001/home": () => ok('{"depositInfoList":[{"DRACT":"MG-7788","DRCUR":"TWD","AVLBA":"1"},{"DRACT":"MG-7788","DRCUR":"TWD","AVLBA":"2"}]}') }],
  };
  for (const [name, [reason, overrides]] of Object.entries(cases)) {
    const result = await run(overrides);
    assert.equal(result.errorCode, "source-validation-failed", name);
    assert.equal((result.error as PreviewSourceFailure).reason, reason, name);
    assert.equal(result.writes.length, 0, `${name} writes nothing`);
  }
});

const BOTH: readonly PreviewProduct[] = ["deposit", "credit_card"];
const creditWrites = (writes: readonly PreviewWrite[]) => writes.flatMap((write) => write.product === "credit_card" ? [write.collection] : []);
const outcomes = (output: ProductRunResult | null) =>
  Object.fromEntries((output?.products ?? []).filter((product) => product.status !== "skipped").map((product) => [product.typeId, product.status]));

test("one Mega sign-in writes deposits and a credit account per currency with an unclamped statement-minus-paid-plus-unbilled balance", async () => {
  const { writes, output, observations, http, resources } = await run({}, {}, BOTH);
  assert.deepEqual(outcomes(output), { deposit: "success", credit_card: "success" });
  assert.equal(resources.filter((resource) => resource === "/fco/fco02003/login").length, 1, "one sign-in serves both products");
  const [collection] = creditWrites(writes);
  assert.ok(collection, "a credit collection is written");
  assert.deepEqual(parsePreviewCreditCollection(collection), collection, "the collection satisfies the preview credit contract");
  assert.equal(collection.collectedAt, "2026-10-15T02:00:00.000Z");
  const [twd, usd] = collection.accounts;
  assert.equal(twd!.sourceAccountKey, "credit:TWD");
  assert.deepEqual(twd!.balances, [{
    amount: "1300.50",
    currency: "TWD",
    observedAt: { at: "2026-10-15T01:58:00.000Z", source: "reported" },
    basis: { kind: "statement-minus-paid-plus-unbilled", statementAmount: "1200", paidAmount: "200", unbilledAmount: "300.50" },
  }], "each ACCT_TYPE contributes its latest billed month and its 999912 row; the older 202608 bill is ignored");
  assert.deepEqual(usd!.balances.map(({ amount, basis }) => ({ amount, basis })), [{
    amount: "-9.75",
    basis: { kind: "statement-minus-paid-plus-unbilled", statementAmount: "10.25", paidAmount: "20", unbilledAmount: "0" },
  }], "an overpaid account stays negative");
  const statement = (billingPeriod: string, currency: string, amount: string, minimumPayment: string, dueDate: string) => ({
    statementKey: `${billingPeriod.replace("-", "")}:${currency}`, cycleStart: null, cycleEnd: null, closingDate: null, dueDate,
    amount, currency, minimumPayment, billingPeriod, paidAmount: null, paid: null, noPaymentNeeded: null,
  });
  assert.deepEqual(twd!.statements, [
    statement("2026-09", "TWD", "1200", "120", "2026-10-15"),
    statement("2026-08", "TWD", "900", "90", "2026-09-15"),
  ], "a month's rows across bill lists sum into one statement; 999912 is no statement; cycle dates and the paid amount stay unknown");
  assert.deepEqual(usd!.statements, [statement("2026-09", "USD", "10.25", "1", "2026-10-15")]);
  assert.deepEqual(twd!.cards.map(({ cardMask, displayLabel }) => ({ cardMask, displayLabel })), [
    { cardMask: "****-6789", displayLabel: "測試正卡" },
    { cardMask: "****-4321", displayLabel: "測試副卡" },
  ]);
  assert.ok(!JSON.stringify(collection).includes(CARD_A) && !JSON.stringify(collection).includes(CARD_B), "full card numbers are never written");
  const cardA = twd!.cards[0]!.sourceCardKey;
  const unbilled = { status: "posted", billing: "unbilled", postingDate: null } as const;
  assert.deepEqual(twd!.purchases.map(({ sourceRowKey, amount, direction, posting, consumedAt, sourceCardKey, description }) => ({ sourceRowKey, amount, direction, posting, consumedAt, sourceCardKey, description })), [
    { sourceRowKey: `${cardA}:2026-10-03:TWD::TWD:300:測試商店#0`, amount: "300", direction: "outflow", posting: unbilled, consumedAt: { precision: "day", value: "2026-10-03" }, sourceCardKey: cardA, description: "測試商店" },
    { sourceRowKey: `${cardA}:2026-10-03:TWD::TWD:300:測試商店#1`, amount: "300", direction: "outflow", posting: unbilled, consumedAt: { precision: "day", value: "2026-10-03" }, sourceCardKey: cardA, description: "測試商店" },
    {
      sourceRowKey: `${cardA}:2026-09-24:TWD::TWD:-50:測試退款#0`, amount: "-50", direction: "inflow",
      posting: { status: "posted", billing: "billed", postingDate: "2026-09-26" }, consumedAt: { precision: "day", value: "2026-09-24" }, sourceCardKey: cardA, description: "測試退款",
    },
  ], "999912 is unbilled, a billing month is billed, identical rows take an occurrence, and the sign is the direction because both signs occur");
  assert.deepEqual(twd!.purchases.map((row) => row.statementKey), [null, null, "202609:TWD"], "a billed purchase links to its acctMon's statement");
  assert.deepEqual(usd!.purchases.map(({ amount, currency, direction, sourceCardKey }) => ({ amount, currency, direction, sourceCardKey })), [
    { amount: "12.00", currency: "USD", direction: "outflow", sourceCardKey: twd!.cards[1]!.sourceCardKey },
  ], "a flat row is its own card group and lands in its settlement currency's account");
  const query = http.requests.map((request) => request.body?.startsWith("{") ? JSON.parse(request.body) : null).find((body) => body?.resource === "/fao/fao01010/query");
  assert.deepEqual(query.rqData, { cardNo: "0", flag: "0", startDate: "2026/08/01", endDate: "2026/10/15" });
  for (const endpoint of ["/fco/fco10007/home", "/fao/fao01009/home", "/fao/fao01010/home", "/fao/fao01010/query"])
    assert.ok(observations.some((entry) => entry.endpoint === endpoint && entry.status === 200), `observe() saw ${endpoint}`);
});

test("a status-text due date leaves its statement unwritten and its purchases unlinked", async () => {
  const { writes } = await run({
    "/fao/fao01009/home": billLists(
      [statementRow("202609", "TWD", "1000", "100", "免繳款"), statementRow("202608", "TWD", "900", "90", "2026/09/15")],
      [statementRow("202609", "TWD", "200", "20", "2026/10/15")],
    ),
  }, {}, ["credit_card"]);
  const [twd] = creditWrites(writes)[0]!.accounts;
  assert.deepEqual(twd!.statements.map((row) => row.statementKey), ["202608:TWD"], "one status-text row skips the whole 202609 statement");
  assert.deepEqual(twd!.purchases.map((row) => row.statementKey), [null, null, null], "no purchase points at an unwritten statement");
});

test("empty bill lists write no statement but keep the card product", async () => {
  const { writes, output } = await run({ "/fao/fao01009/home": billLists([]) }, {}, BOTH);
  assert.deepEqual(outcomes(output), { deposit: "success", credit_card: "success" }, "an empty bill list is not not_held");
  assert.deepEqual(creditWrites(writes)[0]!.accounts.map((account) => account.statements), [[], []]);
});

test("card row keys survive volatile sequence fields and billing", async () => {
  const keys = async (seq: string, month: string) => {
    const { writes } = await run({
      "/fao/fao01010/query": () => ok(`{"detailList":[${purchase({ purchaseDate: "2026/10/03", merchantChiName: "測試商店", destinationAmt: "300", acctMon: month, seqNo: seq, serialNo: seq })}]}`),
    }, {}, ["credit_card"]);
    return creditWrites(writes)[0]!.accounts[0]!.purchases.map((row) => row.sourceRowKey);
  };
  const unbilled = await keys("1", "999912");
  assert.equal(unbilled.length, 1);
  assert.deepEqual(await keys("7", "999912"), unbilled, "a renumbered sequence keeps the key");
  assert.deepEqual(await keys("2", "202610"), unbilled, "billing moves acctMon but keeps the key");
});

test("card directions stay unknown unless the collection holds both signs", async () => {
  const { writes } = await run({
    "/fao/fao01010/query": () => ok(`{"detailList":[${purchase({ purchaseDate: "2026/10/03", destinationAmt: "300", acctMon: "999912" })},${purchase({ purchaseDate: "2026/10/04", destinationAmt: "20", acctMon: "999912" })}]}`),
  }, {}, ["credit_card"]);
  assert.deepEqual(creditWrites(writes)[0]!.accounts[0]!.purchases.map((row) => row.direction), ["unknown", "unknown"]);
});

test("an empty card overview is not_held, while a missing list or an empty card list fails", async () => {
  const empty = await run({ "/fco/fco10007/home": () => ok('{"creditCardBillInfoList":[]}') }, {}, BOTH);
  assert.deepEqual(outcomes(empty.output), { deposit: "success", credit_card: "not_held" });
  assert.deepEqual(creditWrites(empty.writes), [], "not_held writes no credit account and no zero balance");
  assert.ok(!empty.resources.includes("/fao/fao01010/home"), "no card list is read without cards");

  for (const body of ["{}", '{"creditCardBillInfoList":null}']) {
    const missing = await run({ "/fco/fco10007/home": () => ok(body) }, {}, BOTH);
    assert.deepEqual(outcomes(missing.output), { deposit: "success", credit_card: "failed" }, body);
  }
  const noCards = await run({ "/fao/fao01010/home": () => ok('{"cardNumbers":[]}') }, {}, BOTH);
  assert.deepEqual(outcomes(noCards.output), { deposit: "success", credit_card: "failed" }, "bills without a card list are not a no-card signal");
});

const overview = (...rows: string[]): ResourceRoute => () => ok(`{"creditCardBillInfoList":[${rows.join(",")}]}`);
const query = (...rows: string[]): ResourceRoute => () => ok(`{"detailList":[${rows.join(",")}]}`);

test("card failures stop before the credit write and leave the deposit write in place", async () => {
  const cases: Record<string, readonly [PreviewFailureReason, Record<string, ResourceRoute>]> = {
    "missing overview currency": ["missing-currency", { "/fco/fco10007/home": overview(bill("01", "202609", "", "1", "0"), bill("01", "999912", "TWD", "0", "0")) }],
    "missing purchase currency": ["missing-currency", { "/fao/fao01010/query": query(purchase({ purchaseDate: "2026/10/03", destinationAmt: "5", destinationCurr: "", acctMon: "999912" })) }],
    "malformed statement amount": ["malformed-amount", { "/fco/fco10007/home": overview(bill("01", "202609", "TWD", '"1.2.3"', "0"), bill("01", "999912", "TWD", "0", "0")) }],
    "malformed purchase amount": ["malformed-amount", { "/fao/fao01010/query": query(purchase({ purchaseDate: "2026/10/03", destinationAmt: "12a", acctMon: "999912" })) }],
    "missing paid operand": ["malformed-amount", { "/fco/fco10007/home": overview('{"ACCT_TYPE":"01","ACCT_MON":"202609","CURR_CODE":"TWD","THIS_TTL_AMT":"1"}', bill("01", "999912", "TWD", "0", "0")) }],
    "missing unbilled operand": ["incomplete-data", { "/fco/fco10007/home": overview(bill("01", "202609", "TWD", "1", "0")) }],
    "missing statement operand": ["incomplete-data", { "/fco/fco10007/home": overview(bill("01", "999912", "TWD", "1", "0")) }],
    "unknown billing month": ["unexpected-response", { "/fco/fco10007/home": overview(bill("01", "2026-09", "TWD", "1", "0"), bill("01", "999912", "TWD", "0", "0")) }],
    "malformed bill thisTtlAmt": ["malformed-amount", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1.2.3", "100", "2026/10/15")]) }],
    "malformed bill minPay": ["malformed-amount", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1000", "1O0", "2026/10/15")]) }],
    "missing bill currency": ["missing-currency", { "/fao/fao01009/home": billLists([statementRow("202609", "", "1000", "100", "2026/10/15")]) }],
    "missing bill lists": ["unexpected-response", { "/fao/fao01009/home": () => ok("{}") }],
    "non-list bill list": ["unexpected-response", { "/fao/fao01009/home": () => ok('{"generalRecordList":null}') }],
    "repeated bill": ["unexpected-response", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1000", "100", "2026/10/15"), statementRow("202609", "TWD", "1000", "100", "2026/10/15")]) }],
    "conflicting bill due dates": ["unexpected-response", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1", "1", "2026/10/15")], [statementRow("202609", "TWD", "1", "1", "2026/10/16")]) }],
    "missing bill due date": ["unexpected-response", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1000", "100")]) }],
    "invalid bill due date": ["unexpected-response", { "/fao/fao01009/home": billLists([statementRow("202609", "TWD", "1000", "100", "2026/02/30")]) }],
    "bill currency without an account": ["unexpected-response", { "/fao/fao01009/home": billLists([statementRow("202609", "JPY", "1000", "100", "2026/10/15")]) }],
    "incomplete purchase list": ["unexpected-response", { "/fao/fao01010/query": () => ok("{}") }],
    "unlisted card": ["unexpected-response", { "/fao/fao01010/query": query(purchase({ cardNo: CARD_UNLISTED, purchaseDate: "2026/10/03", destinationAmt: "5", acctMon: "999912" })) }],
    "purchase currency without an account": ["unexpected-response", { "/fao/fao01010/query": query(purchase({ purchaseDate: "2026/10/03", destinationAmt: "5", destinationCurr: "JPY", acctMon: "999912" })) }],
  };
  for (const [name, [reason, overrides]] of Object.entries(cases)) {
    const result = await run(overrides, {}, BOTH);
    assert.deepEqual(outcomes(result.output), { deposit: "success", credit_card: "failed" }, name);
    assert.deepEqual(creditWrites(result.writes), [], `${name} writes no credit collection`);
    assert.equal(result.deposits.length, 1, `${name} keeps the deposit write`);
    const alone = await run(overrides, {}, ["credit_card"]);
    assert.equal((alone.error as PreviewSourceFailure).reason, reason, name);
  }
});

const DEFAULT_GROUP = [
  purchase({ purchaseDate: "2026/10/03", merchantChiName: "測試商店", destinationAmt: "300", acctMon: "999912" }),
  purchase({ purchaseDate: "2026/10/03", merchantChiName: "測試商店", destinationAmt: "300", acctMon: "999912" }),
  purchase({ purchaseDate: "2026/09/24", merchantChiName: "測試退款", destinationAmt: "-50", acctMon: "202609", postDate: "2026/09/26" }),
];
const DEFAULT_FLAT = purchase({ cardNo: CARD_B, purchaseDate: "2026/10/05", merchantChiName: "海外商店", sourceAmt: "12", sourceCurr: "USD", destinationAmt: "12.00", destinationCurr: "USD", acctMon: "999912" });
// A card-verification charge, and a foreign refund too small to round to one New Taiwan dollar.
const ZERO_CHECK = purchase({ purchaseDate: "2026/10/06", merchantChiName: "卡片驗證", destinationAmt: "0.00", acctMon: "999912" });
const ZERO_REFUND = purchase({ cardNo: CARD_B, purchaseDate: "2026/10/07", merchantChiName: "海外退款", sourceAmt: "-0.01", sourceCurr: "USD", destinationAmt: "-0", acctMon: "202609", postDate: "2026/10/08" });
const grouped = (group: readonly string[], ...flat: string[]): ResourceRoute =>
  query(`{"cardNo":"${CARD_A}","detailList":[${group.join(",")}]}`, ...flat);

test("a zero-value card row is left out, and every other row, direction, and balance stays as it was", async () => {
  const positive = [
    purchase({ purchaseDate: "2026/10/03", destinationAmt: "300", acctMon: "999912" }),
    purchase({ purchaseDate: "2026/10/04", destinationAmt: "20", acctMon: "999912" }),
  ];
  const collections: Array<[string, ResourceRoute, ResourceRoute]> = [
    ["both signs", grouped(DEFAULT_GROUP, DEFAULT_FLAT), grouped([ZERO_CHECK, ...DEFAULT_GROUP], ZERO_REFUND, DEFAULT_FLAT)],
    ["one sign", grouped(positive), grouped([ZERO_CHECK, ...positive], ZERO_REFUND)],
  ];
  for (const [name, without, withZero] of collections) {
    const expected = creditWrites((await run({ "/fao/fao01010/query": without }, {}, ["credit_card"])).writes);
    assert.equal(expected.length, 1, name);
    assert.deepEqual(creditWrites((await run({ "/fao/fao01010/query": withZero }, {}, ["credit_card"])).writes), expected, name);
  }
});

test("a zero-value card row with an unsupported field, or a malformed amount, still fails the card product", async () => {
  const zero = (fields: Record<string, string>) => query(purchase({ purchaseDate: "2026/10/06", destinationAmt: "0", acctMon: "999912", ...fields }));
  const cases: Record<string, readonly [PreviewFailureReason, RegExp, ResourceRoute]> = {
    "a card absent from cardNumbers": ["unexpected-response", /not in fao01010.cardNumbers/u, zero({ cardNo: CARD_UNLISTED })],
    "no settlement currency": ["missing-currency", /destinationCurr/u, zero({ destinationCurr: "" })],
    "a currency without an overview row": ["unexpected-response", /JPY purchase has no JPY row/u, zero({ destinationCurr: "JPY" })],
    "a malformed foreign amount": ["malformed-amount", /sourceAmt/u, zero({ sourceAmt: "0.01x", sourceCurr: "USD" })],
    "a foreign amount without its currency": ["missing-currency", /sourceCurr/u, zero({ sourceAmt: "0.01", sourceCurr: "" })],
    "an unreadable purchase date": ["unexpected-response", /purchaseDate/u, zero({ purchaseDate: "2026/02/30" })],
    "an unknown acctMon": ["unexpected-response", /acctMon/u, zero({ acctMon: "2026-10" })],
    "an unreadable posting date": ["unexpected-response", /postDate/u, zero({ acctMon: "202609", postDate: "2026/13/01" })],
    "a settlement amount that is not a decimal": ["malformed-amount", /destinationAmt/u, zero({ destinationAmt: "0.0.0" })],
  };
  for (const [name, [reason, detail, route]] of Object.entries(cases)) {
    const result = await run({ "/fao/fao01010/query": route }, {}, ["credit_card"]);
    assert.deepEqual(creditWrites(result.writes), [], `${name} writes no credit collection`);
    assert.equal((result.error as PreviewSourceFailure).reason, reason, name);
    assert.match(String(result.error), detail, name);
  }
});

test("a deposit failure leaves the credit write in place", async () => {
  const result = await run({ "/fco/fco10001/home": () => ok('{"depositInfoList":[{"DRACT":"MG-7788","AVLBA":"1"}]}') }, {}, BOTH);
  assert.deepEqual(outcomes(result.output), { deposit: "failed", credit_card: "success" });
  assert.equal(result.output!.status, "partial");
  assert.equal(creditWrites(result.writes).length, 1);
  assert.equal(result.deposits.length, 0);
});

test("a foreign-currency account's history is written in its source currency with the exact amount", async () => {
  const { deposits, http } = await run();
  const usd = deposits[0]!.accounts.find((account) => account.currency === "USD")!;
  assert.deepEqual(usd.transactions, [{
    sourceRowKey: "2026-10-05:C:10.25:外幣轉入#0", amount: "10.25", currency: "USD", direction: "inflow",
    postedAt: { precision: "day", value: "2026-10-05" }, description: "外幣轉入",
  }]);
  const usdQuery = http.requests.map((request) => request.body?.startsWith("{") ? JSON.parse(request.body) : null)
    .find((body) => body?.resource === "/fao/fao01001/query" && body.rqData.currency === "USD");
  assert.equal(usdQuery.rqData.accountNo, "MG-7788");
});

test("a refused or unreadable foreign-currency history fails the deposit product, not just that account", async () => {
  const twdPages = defaults["/fao/fao01001/query"]!;
  const cases: Record<string, ResourceRoute> = {
    "error code": (rqData, call) => rqData.currency === "USD" ? jsonResponse({ code: "E999" }) : twdPages(rqData, call),
    "missing list": (rqData, call) => rqData.currency === "USD" ? ok('{"tsqName":""}') : twdPages(rqData, call),
  };
  for (const [name, route] of Object.entries(cases)) {
    const result = await run({ "/fao/fao01001/query": route }, {}, BOTH);
    assert.deepEqual(outcomes(result.output), { deposit: "failed", credit_card: "success" }, name);
    assert.equal(result.deposits.length, 0, `${name} writes no deposit account, the TWD one included`);
    const alone = await run({ "/fao/fao01001/query": route });
    assert.equal((alone.error as PreviewSourceFailure).reason, "unexpected-response", name);
  }
});

const LOAN: readonly PreviewProduct[] = ["loan"];
const loanCollection = (writes: readonly PreviewWrite[]) => productCollections(writes, "loan")[0];

test("Mega loans map each fln01001 row to a snapshot keyed by the full loan number", async () => {
  const { writes, output, resources } = await run({}, {}, LOAN);
  assert.deepEqual(outcomes(output), { loan: "success" });
  const collection = loanCollection(writes)!;
  assert.deepEqual(parsePreviewLoanCollection(collection), collection, "the collection satisfies the preview loan contract");
  assert.equal(collection.completeness, "complete", "loanInfoList names exactly the loans fln01001 lists");
  const [mortgage, personal] = collection.loans;
  assert.deepEqual(mortgage, {
    sourceAccountKey: MORTGAGE,
    displayLabel: "兆豐銀行 長擔購置住宅放款 1111",
    currency: "TWD",
    category: "housing",
    outstandingBalance: { amount: "8000000", observedAt: { at: "2026-10-15T01:59:00.000Z", source: "reported" } },
    originalAmount: "10000000",
    interestRate: "1.7750",
    paymentAmount: "14589",
    nextPaymentDate: "2026-10-04",
    installmentsPaid: null,
    installmentsTotal: null,
    openedOn: "2025-07-04",
    maturityDate: "2065-07-04",
  }, "the balance falls back to loanInfoList; payPeriod is not read as periods paid and no total is derived from the dates");
  assert.deepEqual({ ...personal, outstandingBalance: personal!.outstandingBalance.amount }, {
    sourceAccountKey: PERSONAL,
    displayLabel: "兆豐銀行 個人信用貸款 2222",
    currency: "TWD",
    category: null,
    outstandingBalance: "300000",
    originalAmount: "500000",
    interestRate: "2.5",
    paymentAmount: null,
    nextPaymentDate: null,
    installmentsPaid: null,
    installmentsTotal: null,
    openedOn: "2025-01-15",
    maturityDate: "2032-01-15",
  }, "a non-housing type leaves the category empty, ROC dates convert, a percent sign drops, and empty terms stay null");
  assert.ok(!JSON.stringify(collection.loans.map((loan) => loan.displayLabel)).includes(MORTGAGE), "labels show only the last four digits");
  assert.equal(resources.filter((resource) => resource === "/fco/fco10001/home").length, 1);
  assert.ok(resources.includes("/fln/fln01001/home"));
});

test("a loan row's own balance and its response date win over loanInfoList", async () => {
  const { writes } = await run({ "/fln/fln01001/home": loanList(loanRow({ loanBal: "7,999,000.50" }), loanRow({ loanNo: PERSONAL, loanType: "個人信用貸款" })) }, {}, LOAN);
  assert.deepEqual(loanCollection(writes)!.loans[0]!.outstandingBalance, { amount: "7999000.50", observedAt: { at: "2026-10-15T01:57:00.000Z", source: "reported" } });
});

test("one sign-in serves deposits and loans from one overview", async () => {
  const { output, resources } = await run({}, {}, ["deposit", "loan"]);
  assert.deepEqual(outcomes(output), { deposit: "success", loan: "success" });
  assert.equal(resources.filter((resource) => resource === "/fco/fco10001/home").length, 1, "the overview is fetched once");
});

test("an empty loanInfoList is a complete empty list without a loan query", async () => {
  const { writes, output, resources } = await run({ "/fco/fco10001/home": overviewWith([]) }, {}, LOAN);
  assert.deepEqual(loanCollection(writes), { collectedAt: "2026-10-15T02:00:00.000Z", completeness: "complete", loans: [] });
  assert.equal(outcomes(output).loan, "not_held");
  assert.ok(!resources.includes("/fln/fln01001/home"));
});

test("a loan list that loanInfoList does not match exactly is unproven", async () => {
  const cases: Record<string, ResourceRoute> = {
    "no loanInfoList": overviewWith(null),
    "an extra overview loan": overviewWith([...LOAN_INFO, ...loanInfo({ loanNo: "000033333", loanCurr: "TWD", loanBal: "1" })]),
    "one overview loan": overviewWith(loanInfo({ loanNo: MORTGAGE, loanCurr: "TWD", loanBal: "1" })),
  };
  for (const [name, route] of Object.entries(cases)) {
    const { writes, output } = await run({ "/fco/fco10001/home": route, "/fln/fln01001/home": loanList(loanRow({ loanBal: "1" }), loanRow({ loanNo: PERSONAL, loanBal: "2" })) }, {}, LOAN);
    assert.equal(outcomes(output).loan, "success", name);
    assert.equal(loanCollection(writes)!.completeness, "unproven", name);
    assert.equal(loanCollection(writes)!.loans.length, 2, name);
  }
});

test("loan failures fail only the loan product", async () => {
  const cases: Record<string, readonly [PreviewFailureReason, Record<string, ResourceRoute>]> = {
    "error code": ["unexpected-response", { "/fln/fln01001/home": () => jsonResponse({ code: "E999" }) }],
    "no loan list": ["unexpected-response", { "/fln/fln01001/home": () => ok('{"loanList":[{"foo":"bar"}]}') }],
    "missing currency": ["missing-currency", { "/fco/fco10001/home": overviewWith(loanInfo({ loanNo: MORTGAGE, loanBal: "1" })), "/fln/fln01001/home": loanList(loanRow({ loanCurr: "" })) }],
    "missing balance": ["incomplete-data", { "/fco/fco10001/home": overviewWith(loanInfo({ loanNo: MORTGAGE, loanCurr: "TWD" })), "/fln/fln01001/home": loanList(loanRow()) }],
    "conflicting currency": ["unexpected-response", { "/fco/fco10001/home": overviewWith(loanInfo({ loanNo: MORTGAGE, loanCurr: "USD", loanBal: "1" })), "/fln/fln01001/home": loanList(loanRow()) }],
    "malformed rate": ["malformed-amount", { "/fln/fln01001/home": loanList(loanRow({ intRate: "1.7.7" }), loanRow({ loanNo: PERSONAL })) }],
    "malformed date": ["unexpected-response", { "/fln/fln01001/home": loanList(loanRow({ loanEndDate: "2065/02/30" }), loanRow({ loanNo: PERSONAL })) }],
    "repeated loan": ["unexpected-response", { "/fln/fln01001/home": loanList(loanRow(), loanRow()) }],
  };
  for (const [name, [reason, overrides]] of Object.entries(cases)) {
    const result = await run(overrides, {}, ["deposit", "loan"]);
    assert.deepEqual(outcomes(result.output), { deposit: "success", loan: "failed" }, name);
    assert.equal(productCollections(result.writes, "loan").length, 0, `${name} writes no loan collection`);
    assert.equal(result.deposits.length, 1, `${name} keeps the deposit write`);
    const alone = await run(overrides, {}, LOAN);
    assert.equal((alone.error as PreviewSourceFailure).reason, reason, name);
  }
});
