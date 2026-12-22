import { randomUUID } from "node:crypto";
import type { BrowserContextOptions, Locator } from "playwright";
import {
  CATHAY_CAPTCHA_IMAGE_SELECTOR,
  CATHAY_CAPTCHA_NATURAL_HEIGHT,
  CATHAY_CAPTCHA_NATURAL_WIDTH,
} from "../../src/lib/automation/cathay-captcha.ts";
import {
  FUBON_CAPTCHA_IMAGE_SELECTOR,
  FUBON_CAPTCHA_NATURAL_HEIGHT,
  FUBON_CAPTCHA_NATURAL_WIDTH,
} from "../../src/lib/automation/fubon-captcha.ts";
import {
  HNCB_CAPTCHA_IMAGE_SELECTOR,
  HNCB_CAPTCHA_NATURAL_HEIGHT,
  HNCB_CAPTCHA_NATURAL_WIDTH,
} from "../../src/lib/automation/hncb-captcha.ts";
import type { ChallengeCharacterSet } from "../../src/lib/automation/human-assistance.ts";
import {
  POST_CAPTCHA_IMAGE_SELECTOR,
  POST_CAPTCHA_NATURAL_HEIGHT,
  POST_CAPTCHA_NATURAL_WIDTH,
} from "../../src/lib/automation/post-captcha.ts";
import {
  SINOPAC_CAPTCHA_IMAGE_SELECTOR,
  SINOPAC_CAPTCHA_NATURAL_HEIGHT,
  SINOPAC_CAPTCHA_NATURAL_WIDTH,
} from "../../src/lib/automation/sinopac-captcha.ts";
import { strictSourceText } from "../../src/lib/automation/source-text.ts";
import type { WorkflowBrowserPort } from "../../src/lib/automation/workflow-executor.ts";
import {
  YUANTA_BANK_CAPTCHA_IMAGE_SELECTOR,
  YUANTA_BANK_CAPTCHA_NATURAL_HEIGHT,
  YUANTA_BANK_CAPTCHA_NATURAL_WIDTH,
  YUANTA_BANK_MAIN_FRAME_NAME,
} from "../../src/lib/automation/yuanta-captcha.ts";
import { createFeibSource } from "../../src/lib/preview-sources/feib-source.ts";
import { createFirstbankSource } from "../../src/lib/preview-sources/firstbank-source.ts";
import { createKgibankSource } from "../../src/lib/preview-sources/kgibank-source.ts";
import { createMegaSource } from "../../src/lib/preview-sources/mega-source.ts";
import { createObankSource } from "../../src/lib/preview-sources/obank-source.ts";
import { browserHttp } from "../../src/lib/preview-sources/browser-http.ts";
import { createRakutenSource } from "../../src/lib/preview-sources/rakuten-source.ts";
import type { PreviewSource } from "../../src/lib/preview-sources/registry.ts";
import type { PreviewCaptchaChallenge, PreviewCaptchaSolver } from "../../src/lib/preview-sources/source-kit.ts";
import { taishinBrowserSession } from "../../src/lib/preview-sources/taishin-login-form.ts";
import { TAISHIN_PREVIEW_SOURCE } from "../../src/lib/preview-sources/taishin-source.ts";
import type { PreviewWorkflowContext } from "../../src/lib/preview-sources/workflow.ts";
import { CATHAY_BANK_ENTRY_URL } from "../../src/workflows/cathay-login.ts";
import { frameScope } from "../../src/workflows/frame-scope.ts";
import { openFubonLoginForm, prepareFubonLoginDocument } from "../../src/workflows/fubon-auth.ts";
import { HNCB_ENTRY_URL } from "../../src/workflows/hncb-statements.ts";
import { POST_HOME_URL } from "../../src/workflows/post-statements.ts";
import { SINOPAC_LOGIN_URL } from "../../src/workflows/sinopac-statements.ts";
import { YUANTA_ENTRY_URL } from "../../src/workflows/yuanta-auth.ts";

export const CALIBRATION_BANKS = ["mega", "taishin", "rakuten", "kgibank", "firstbank", "obank", "feib", "yuantabank", "fubon", "sinopac", "hncb", "post", "cathay"] as const;
export type CalibrationBank = typeof CALIBRATION_BANKS[number];

export function isCalibrationBank(value: string): value is CalibrationBank {
  return (CALIBRATION_BANKS as readonly string[]).includes(value);
}

export type CaptureMethod = "preview-source" | "calibration-reader";

/** A request a capture must never send. Matching is on the URL path and, when set, the request body. */
export type DenyRule = Readonly<{ name: string; method?: "GET" | "POST"; path: RegExp; body?: RegExp }>;

export type ObservedRequest = Readonly<{ method: string; url: string; body: string | null }>;

export type CapturedChallenge = Readonly<{ image: Buffer; declaredLength?: number }>;

export type DeclaredLength = Readonly<{ value: number; authority: "source" | "hint" }>;

export type CalibrationBankSpec = Readonly<{
  id: CalibrationBank;
  displayName: string;
  charset: ChallengeCharacterSet;
  declaredLength?: DeclaredLength;
  method: CaptureMethod;
  contextOptions?: BrowserContextOptions;
  denyRules: readonly DenyRule[];
  capture(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge>;
}>;

export function deniedBy(rules: readonly DenyRule[], request: ObservedRequest): DenyRule | null {
  const path = new URL(request.url).pathname;
  return rules.find((rule) =>
    (rule.method === undefined || rule.method === request.method)
    && rule.path.test(path)
    && (rule.body === undefined || rule.body.test(request.body ?? ""))) ?? null;
}

class ChallengeCaptured extends Error {
  readonly image: Buffer;

  constructor(image: Buffer) {
    super("CAPTCHA challenge captured; the calibration run stops before sign-in.");
    this.name = "ChallengeCaptured";
    this.image = image;
  }
}

function imageChallenge(challenge: PreviewCaptchaChallenge): Extract<PreviewCaptchaChallenge, { image: Buffer }> {
  if (!("image" in challenge)) throw new Error("CAPTCHA calibration labels image challenges only; the source presented audio.");
  return challenge;
}

const recordAndStop: PreviewCaptchaSolver = async (_context, challenge) => {
  throw new ChallengeCaptured(Buffer.from(imageChallenge(challenge).image));
};

function calibrationContext(browser: WorkflowBrowserPort, signal: AbortSignal): PreviewWorkflowContext {
  return {
    runId: `captcha-calibration-${randomUUID()}`,
    signal,
    now: () => new Date().toISOString(),
    browser,
    text: strictSourceText,
    verification: { complete: async () => { throw new Error("CAPTCHA calibration has no verification route."); } },
    event: async () => {},
    signalEvent: async () => {},
    preview: {
      collect: async () => { throw new Error("CAPTCHA calibration never collects preview data."); },
      observe: () => {},
    },
  };
}

/**
 * Runs the production source with a solver that records the challenge image
 * and throws, so the source's own pre-login requests fetch the image and the
 * run ends before any sign-in request.
 */
async function captureThroughSource(
  create: (options: { solveCaptcha: PreviewCaptchaSolver }) => PreviewSource,
  browser: WorkflowBrowserPort,
  signal: AbortSignal,
): Promise<CapturedChallenge> {
  const source = create({ solveCaptcha: recordAndStop });
  try {
    await source.run(calibrationContext(browser, signal), { startUrl: source.startUrl, credentials: {}, products: source.products });
  } catch (error) {
    if (error instanceof ChallengeCaptured) return { image: error.image };
    throw error;
  }
  throw new Error(`${source.id} finished without presenting a CAPTCHA.`);
}

async function captureTaishin(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return taishinBrowserSession(calibrationContext(browser, signal), TAISHIN_PREVIEW_SOURCE.startUrl, async ({ form }) => {
    const { image, expectedLength } = imageChallenge(await form.captcha());
    return expectedLength === undefined ? { image } : { image, declaredLength: expectedLength };
  });
}

async function captureObank(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  // Only the API bootstrap is needed. The site's app redirects while it loads,
  // destroying the fetch context; a same-origin inert page avoids that race.
  const inertBrowser: WorkflowBrowserPort = {
    withPage: (run) => browser.withPage(async (page) => {
      await page.route("https://www.o-bank.com/ebank/apps/services/www/ibmb/desktopbrowser/default/index.html", (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>CAPTCHA calibration</title>" }));
      return run(page);
    }),
  };
  return captureThroughSource((options) => createObankSource({ ...options, http: browserHttp }), inertBrowser, signal);
}

const CAPTCHA_IMAGE_LOAD_WAIT_MS = 5_000;

/** Reads the pixels the way the production source owner does (inspectCaptchaImageSource), so the corpus holds what the solver sees. */
async function loadedImagePng(node: SVGElement | HTMLElement, waitMs: number) {
  if (!(node instanceof HTMLImageElement)) return null;
  // A page can show the image before assigning its source; decode() rejects at once then, so wait for pixels instead.
  const deadline = Date.now() + waitMs;
  while (!(node.complete && node.naturalWidth > 0) && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
  if (!node.complete || node.naturalWidth === 0 || node.naturalHeight === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = node.naturalWidth;
  canvas.height = node.naturalHeight;
  canvas.getContext("2d")!.drawImage(node, 0, 0, node.naturalWidth, node.naturalHeight);
  return { base64: canvas.toDataURL("image/png").split(",")[1]!, width: node.naturalWidth, height: node.naturalHeight };
}

type NaturalSize = Readonly<{ width: number; height: number }>;

class UnexpectedCaptchaSizeError extends Error {
  constructor(bank: string) {
    super(`The ${bank} CAPTCHA image is not the natural size its production source owner accepts.`);
    this.name = "UnexpectedCaptchaSizeError";
  }
}

/** The image at its natural size; a size other than the one its source owner declares fails, as it does in production. */
async function naturalSizePng(image: Locator, bank: string, signal: AbortSignal, declared?: NaturalSize): Promise<Buffer> {
  await image.waitFor({ signal });
  const png = await image.evaluate(loadedImagePng, CAPTCHA_IMAGE_LOAD_WAIT_MS, { signal });
  if (!png) throw new Error(`The ${bank} CAPTCHA image did not load.`);
  if (declared && (png.width !== declared.width || png.height !== declared.height)) throw new UnexpectedCaptchaSizeError(bank);
  return Buffer.from(png.base64, "base64");
}

async function captureYuantaBank(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    await page.goto(YUANTA_ENTRY_URL, { waitUntil: "domcontentloaded", signal });
    const image = page.frameLocator(`frame[name="${YUANTA_BANK_MAIN_FRAME_NAME}"]`).locator(YUANTA_BANK_CAPTCHA_IMAGE_SELECTOR);
    const size = { width: YUANTA_BANK_CAPTCHA_NATURAL_WIDTH, height: YUANTA_BANK_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(image, "Yuanta Bank", signal, size) };
  });
}

/** Opens the login form and waits for it to settle as the workflow does before typing credentials, then reads the image. */
async function captureFubon(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    const scope = frameScope(page, signal);
    await openFubonLoginForm(scope);
    const { frame } = await prepareFubonLoginDocument(scope);
    const size = { width: FUBON_CAPTCHA_NATURAL_WIDTH, height: FUBON_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(frame.locator(FUBON_CAPTCHA_IMAGE_SELECTOR), "Fubon", signal, size) };
  });
}

async function captureSinopac(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    await page.goto(SINOPAC_LOGIN_URL, { waitUntil: "domcontentloaded", signal });
    const size = { width: SINOPAC_CAPTCHA_NATURAL_WIDTH, height: SINOPAC_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(page.locator(SINOPAC_CAPTCHA_IMAGE_SELECTOR), "SinoPac", signal, size) };
  });
}

async function captureHncb(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    await page.goto(HNCB_ENTRY_URL, { waitUntil: "domcontentloaded", signal });
    const size = { width: HNCB_CAPTCHA_NATURAL_WIDTH, height: HNCB_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(page.locator(HNCB_CAPTCHA_IMAGE_SELECTOR), "HNCB", signal, size) };
  });
}

/** The notice the workflow closes before typing covers the image on screen only, so the capture leaves it open. */
async function capturePost(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    await page.goto(POST_HOME_URL, { waitUntil: "domcontentloaded", signal });
    const size = { width: POST_CAPTCHA_NATURAL_WIDTH, height: POST_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(page.locator(POST_CAPTCHA_IMAGE_SELECTOR).first(), "Chunghwa Post", signal, size) };
  });
}

/** The announcements the workflow closes before typing cover the image on screen only, so the capture leaves them open. */
async function captureCathay(browser: WorkflowBrowserPort, signal: AbortSignal): Promise<CapturedChallenge> {
  return browser.withPage(async (page) => {
    await page.goto(CATHAY_BANK_ENTRY_URL, { waitUntil: "domcontentloaded", signal });
    const size = { width: CATHAY_CAPTCHA_NATURAL_WIDTH, height: CATHAY_CAPTCHA_NATURAL_HEIGHT };
    return { image: await naturalSizePng(page.locator(CATHAY_CAPTCHA_IMAGE_SELECTOR), "Cathay", signal, size) };
  });
}

/** The EsoafDispatcher transactions iPost's home page sends before sign-in, as TxnCode and BizCode pairs. */
const POST_PRE_LOGIN_TRANSACTIONS = [
  ["I18N", "inquireAll"],
  ["LOGIN", "getPublicKey"],
  ["LOGIN", "getHomeAnnouncement"],
  ["SITEMAP", "inquireInfoConfList"],
  ["ANNOUNCEMENT", "getAdvertise"],
  ["ANNOUNCEMENT", "getAnnouncement"],
  ["CMFPG000", "getServerTime"],
] as const;

const POST_PRE_LOGIN_TRANSACTION = new RegExp(`^(?![\\s\\S]*"TxnCode":"(?:${
  POST_PRE_LOGIN_TRANSACTIONS.map(([txn, biz]) => `${txn}","BizCode":"${biz}`).join("|")
})")`, "u");

export const CALIBRATION_BANK_SPECS: Readonly<Record<CalibrationBank, CalibrationBankSpec>> = {
  mega: {
    id: "mega",
    displayName: "Mega Bank",
    charset: "digits",
    // mega-source signIn asks for five digits.
    declaredLength: { value: 5, authority: "source" },
    method: "preview-source",
    denyRules: [
      { name: "mega-login", method: "POST", path: /\/resource\/prelogin$/u, body: /\/fco\/fco02003\/login/u },
      { name: "mega-adapter-login", path: /\/resource\/login$/u },
    ],
    capture: (browser, signal) => captureThroughSource(createMegaSource, browser, signal),
  },
  taishin: {
    id: "taishin",
    displayName: "Taishin Bank",
    charset: "digits",
    // all-set-tw's default when the CAPTCHA input declares no usable maxLength.
    declaredLength: { value: 6, authority: "hint" },
    method: "preview-source",
    contextOptions: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    denyRules: [{ name: "taishin-login", method: "POST", path: /^\/TIBNetBank\/svc\/web\/login\/login$/u }],
    capture: captureTaishin,
  },
  rakuten: {
    id: "rakuten",
    displayName: "Rakuten Bank",
    charset: "alphanumeric",
    // rakuten-source CAPTCHA_LENGTH.
    declaredLength: { value: 4, authority: "source" },
    method: "preview-source",
    denyRules: [{ name: "rakuten-login", path: /\/channel-cgn\/CGNOT0001\/login/iu }],
    capture: (browser, signal) => captureThroughSource(createRakutenSource, browser, signal),
  },
  kgibank: {
    id: "kgibank",
    displayName: "KGI Bank",
    charset: "digits",
    // kgibank-login-form CAPTCHA_LENGTH.
    declaredLength: { value: 6, authority: "source" },
    method: "preview-source",
    denyRules: [{ name: "kgibank-login", method: "POST", path: /\/gateway\/prod-oidc\/connect\/token$/u }],
    capture: (browser, signal) => captureThroughSource(createKgibankSource, browser, signal),
  },
  firstbank: {
    id: "firstbank",
    displayName: "First Bank",
    charset: "alphanumeric",
    // firstbank-source CAPTCHA_LENGTH.
    declaredLength: { value: 4, authority: "source" },
    method: "preview-source",
    denyRules: [{ name: "firstbank-login", method: "POST", path: /\/NetBank\/login\.html$/iu }],
    capture: (browser, signal) => captureThroughSource(createFirstbankSource, browser, signal),
  },
  obank: {
    id: "obank",
    displayName: "O-Bank",
    charset: "alphanumeric",
    declaredLength: { value: 4, authority: "source" },
    method: "preview-source",
    denyRules: [
      { name: "obank-login", path: /\/AuthenticationAdapter\/submitCredentials$/u },
      { name: "obank-authenticated-resource", path: /\/AuthenticationAdapter\/sendAndReceive$/u },
    ],
    // Use the guarded browser transport for calibration, including API calls.
    capture: captureObank,
  },
  feib: {
    id: "feib",
    displayName: "Far Eastern International Bank",
    charset: "digits",
    // feib-source CAPTCHA_LENGTH.
    declaredLength: { value: 6, authority: "source" },
    method: "preview-source",
    denyRules: [{ name: "feib-login", method: "POST", path: /^\/netbank\/servlet\/TrxDispatcher$/u, body: /(?:^|&)state=login(?:&|$)/u }],
    capture: (browser, signal) => captureThroughSource(createFeibSource, browser, signal),
  },
  yuantabank: {
    id: "yuantabank",
    displayName: "Yuanta Bank",
    charset: "digits",
    // yuantaBankCaptchaAssistanceStage expectedAnswerLength.
    declaredLength: { value: 6, authority: "source" },
    method: "calibration-reader",
    // The page's only POST before sign-in is its announcement lookup; sign-in (tx/login), the AJAX CAPTCHA check
    // (tx/loginCheck), and the card sign-in (cardctl/*.jsp) are POSTs under /nib/ like any POST seen later.
    denyRules: [{ name: "yuantabank-nib-post", method: "POST", path: /^\/nib\/(?!tx\/announcementAction$)/u }],
    capture: captureYuantaBank,
  },
  fubon: {
    id: "fubon",
    displayName: "Taipei Fubon Bank",
    charset: "digits",
    // fubonCaptchaAssistanceStage expectedAnswerLength.
    declaredLength: { value: 6, authority: "source" },
    method: "calibration-reader",
    // Before sign-in the pages post only the login-state check and the header frame's session resume. Sign-in
    // (action=login) and its user-ID encryption call (ajaxAction=celebrusEncryptUserId) post under /B2C/ like any later POST.
    denyRules: [
      { name: "fubon-b2c-post", method: "POST", path: /^\/B2C\/(?!B2CLoginServlet$|common\/ContextFrame\.faces$)/u },
      { name: "fubon-login-servlet", method: "POST", path: /^\/B2C\/B2CLoginServlet$/u, body: /^(?!action=checkLogin&menuId=[^&]*$)/u },
      {
        name: "fubon-context-frame-post",
        method: "POST",
        path: /^\/B2C\/common\/ContextFrame\.faces$/u,
        // A servlet reads the first ajaxAction, so any other ajaxAction value is denied too.
        body: /^(?![\s\S]*(?:^|&)ajaxAction=doResumeAction(?:&|$))|(?:^|&)ajaxAction=(?!doResumeAction(?:&|$))/u,
      },
    ],
    capture: captureFubon,
  },
  sinopac: {
    id: "sinopac",
    displayName: "Bank SinoPac",
    charset: "digits",
    // sinopacCaptchaAssistanceStage expectedAnswerLength.
    declaredLength: { value: 6, authority: "source" },
    method: "calibration-reader",
    // The page's own POSTs before sign-in go to /Shared/ (menu and adverts) and third-party analytics. Sign-in posts the
    // form back to /MemberPortal/Member/MMALogin.aspx after sending the credentials and CAPTCHA to /ws/member/login/ws_validatecaptcha.ashx.
    // ASP.NET matches paths case-insensitively, so the rule does too.
    denyRules: [{ name: "sinopac-mma-post", method: "POST", path: /^\/(?:MemberPortal|ws|Share)\//iu }],
    capture: captureSinopac,
  },
  hncb: {
    id: "hncb",
    displayName: "Hua Nan Commercial Bank",
    charset: "digits",
    // hncbCaptchaAssistanceStage expectedAnswerLength.
    declaredLength: { value: 4, authority: "source" },
    method: "calibration-reader",
    // The page's only POST before sign-in is its Login.json lookup; sign-in posts LoginForm to /netbank/servlet/TrxDispatcher.
    denyRules: [{ name: "hncb-netbank-post", method: "POST", path: /^\/netbank\/(?!pages\/jsp\/Login\/html\/Login\.json$)/u }],
    capture: captureHncb,
  },
  post: {
    id: "post",
    displayName: "Chunghwa Post",
    charset: "digits",
    // postCaptchaAssistanceStage expectedAnswerLength.
    declaredLength: { value: 4, authority: "source" },
    method: "calibration-reader",
    // Sign-in is the LOGIN/loginInquire transaction, so every other transaction and every other POST under /pst/ is denied.
    denyRules: [
      { name: "post-esoaf-transaction", method: "POST", path: /^\/pst\/EsoafDispatcher$/u, body: POST_PRE_LOGIN_TRANSACTION },
      { name: "post-pst-post", method: "POST", path: /^\/pst\/(?!EsoafDispatcher$)/u },
    ],
    capture: capturePost,
  },
  cathay: {
    id: "cathay",
    displayName: "Cathay United Bank",
    charset: "digits",
    // cathayCaptchaStage expectedAnswerLength.
    declaredLength: { value: 5, authority: "source" },
    method: "calibration-reader",
    // The page posts nothing under /MyBank/ before sign-in. The sign-in button sends the CAPTCHA to /MyBank/Home/ChkImgCode,
    // then posts the form to /MyBank/Quicklinks/Home/NormalSignin. ASP.NET matches paths case-insensitively, so the rule does too.
    denyRules: [{ name: "cathay-mybank-post", method: "POST", path: /^\/MyBank\//iu }],
    capture: captureCathay,
  },
};
