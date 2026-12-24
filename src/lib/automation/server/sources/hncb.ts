import { field, link, localized, signedInBrowser, type VerifiedSource, verifiedWorkflow } from "./verified-source.ts";
import { ATTACHED_PREVIEW_PRODUCTS } from "../../../preview-sources/attached-products.ts";

/** ADR 0097: the HNCB workflow types its credentials and selection from these lists. */
export const HNCB_CREDENTIAL_FIELDS = [
  field(
    "LIBRETTO_CLOUD_HNCB_USER_ID",
    "Taiwan ID number",
    "台灣身分證字號",
    "text",
    "partial",
  ),
  field(
    "LIBRETTO_CLOUD_HNCB_ACCOUNT",
    "Online banking code",
    "網路銀行代碼",
    "password",
    "full",
  ),
  field(
    "LIBRETTO_CLOUD_HNCB_PASSWORD",
    "Online banking password",
    "網路銀行密碼",
    "password",
  ),
] as const;

export const HNCB_PRODUCTS = [
  // Two years and one day, both ends inclusive, in one request.
  { id: "deposit", stream: "domestic-deposit", collectionPeriod: { lookBack: { years: 2, days: 1 } } },
] as const;

/** Only a signed-in page shows this link. */
export const HNCB_SIGNED_IN = { selector: 'a[href*="Logout"]', text: "登出" } as const;

export const HNCB_SOURCE: VerifiedSource = {
  id: "hncb",
  label: "HNCB",
  enabledKey: "LIBRETTO_CLOUD_HNCB_ENABLED",
  displayName: localized("Hua Nan Bank", "華南銀行（Hua Nan Bank）"),
  searchAliases: ["HNCB", "Hua Nan", "華南"],
  credentialFields: HNCB_CREDENTIAL_FIELDS,
  setupGuide: {
    summary: localized(
      "Use the ID number, user code, and password registered for Hua Nan Bank online banking.",
      "請使用華南銀行網路銀行已註冊的身分證字號、使用者代碼與密碼。",
    ),
    requirements: [
      localized(
        "An active Hua Nan Bank online banking account",
        "已啟用的華南銀行網路銀行服務",
      ),
      localized(
        "Your online banking user code and password",
        "網路銀行使用者代碼與密碼",
      ),
    ],
    steps: [
      localized(
        "Open Hua Nan Bank online banking and verify your sign-in details.",
        "先前往華南銀行網路銀行確認登入資料。",
      ),
      localized(
        "Return here and enter those details.",
        "回到這裡輸入相同資料。",
      ),
    ],
    links: [
      link(
        "service",
        "Open online banking (Chinese)",
        "前往網路銀行",
        "https://netbank.hncb.com.tw/netbank/servlet/TrxDispatcher?trx=com.lb.wibc.trx.Login&state=prompt&Recognition=private",
        ["netbank.hncb.com.tw"],
      ),
      link(
        "guide",
        "View online banking help (Chinese)",
        "查看申請／取得說明",
        "https://www.hncb.com.tw/ibankqa/index.shtml",
        ["www.hncb.com.tw"],
      ),
    ],
  },
  integrationNamespace: "hncb",
  coverage: [{ institution: "hncb", product: "deposit" }],
  statementSelection: {
    key: "LIBRETTO_CLOUD_HNCB_STATEMENT_TYPES",
    products: HNCB_PRODUCTS,
  },
  task: {
    id: "hncb-statements",
    label: "HNCB statements",
    kind: "crawler",
  },
  workflow: verifiedWorkflow({
    requiresFinancialCommit: true,
    requiresProductCollection: true,
    attachedPreviewProducts: ATTACHED_PREVIEW_PRODUCTS.hncb,
    // Since 2026-12-22 the form carries Cloudflare Turnstile, which does not accept the collecting browser.
    runtime: signedInBrowser({
      url: "https://netbank.hncb.com.tw/netbank/servlet/TrxDispatcher?trx=com.lb.wibc.trx.Login&state=prompt&Recognition=private",
      fields: [
        { selector: "#USERIDTEXT", key: "LIBRETTO_CLOUD_HNCB_USER_ID" },
        { selector: "#NICKNAME", key: "LIBRETTO_CLOUD_HNCB_ACCOUNT" },
        { selector: "#password", key: "LIBRETTO_CLOUD_HNCB_PASSWORD" },
      ],
      checkAnswer: '[name="verifyResponse"]',
      submit: "li#WannaLogin a",
      signedIn: HNCB_SIGNED_IN,
    }),
    input: { statementTypes: true },
    async load() {
      return (await import("../../../../workflows/hncb-statements.ts")).hncbWorkflow;
    },
  }),
};
