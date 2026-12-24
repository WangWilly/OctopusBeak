import { WebContentsView, type Cookie, type WebFrameMain } from "electron";
import type { AppSignInRequest, HandedOverSession } from "../src/lib/automation/server/app-sign-in.ts";
import { SourceAccessChallengeError } from "../src/lib/automation/source-access.ts";
import { FailureCodeError } from "../src/lib/automation/workflow-failures.ts";
import { withAbort } from "../src/workflows/abort.ts";

const LIMITS = { formMs: 30_000, checkMs: 60_000, signInMs: 60_000 };
const POLL_MS = 500;
const PROBE_MS = 5_000;

const js = JSON.stringify;

const SAME_SITE = { strict: "Strict", lax: "Lax", no_restriction: "None", unspecified: "Lax" } as const;

const handedOver = ({ name, value, domain = "", path = "/", secure = false, httpOnly = false, expirationDate, sameSite }: Cookie) => ({
  name,
  value,
  domain,
  path,
  secure,
  httpOnly,
  sameSite: SAME_SITE[sameSite],
  ...(expirationDate === undefined ? {} : { expires: expirationDate }),
});

function sameOrigin(url: string, origin: string) {
  return URL.canParse(url) && new URL(url).origin === origin;
}

/**
 * Signs in on a page of the App's own that no window shows (ADR 0183). The
 * page keeps the App's own User-Agent and does not click the provider's
 * check: without the check's answer nothing is filled in. The form is
 * submitted at most once, so a wrong password costs one attempt.
 */
export async function signInOnAppPage(
  request: AppSignInRequest,
  signal: AbortSignal,
  limits: typeof LIMITS = LIMITS,
): Promise<HandedOverSession> {
  signal.throwIfAborted();
  const { origin, host } = new URL(request.url);
  const view = new WebContentsView({
    webPreferences: {
      partition: `app-sign-in-${host}`,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
    },
  });
  const contents = view.webContents;
  const { session } = contents;
  const gone = new AbortController();
  const live = AbortSignal.any([signal, gone.signal]);

  const evaluate = async <T>(frame: WebFrameMain, script: string): Promise<T | undefined> => {
    try {
      return await withAbort(frame.executeJavaScript(script), AbortSignal.any([live, AbortSignal.timeout(PROBE_MS)])) as T;
    } catch {
      // A frame that navigates away never answers; the next poll asks the page that replaced it.
      live.throwIfAborted();
      return undefined;
    }
  };
  const until = async (probe: () => Promise<boolean | undefined>, timeoutMs: number, failure: () => Error) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await probe())) {
      if (Date.now() >= deadline) throw failure();
      await withAbort(new Promise((resolve) => setTimeout(resolve, POLL_MS)), live);
    }
  };

  const controls = [...request.fields.map(({ selector }) => selector), request.submit];
  const showsForm = () => evaluate<boolean>(
    contents.mainFrame,
    `${js(controls)}.every((selector) => document.querySelector(selector) !== null)`,
  );
  const checkAnswered = () => evaluate<boolean>(
    contents.mainFrame,
    `Boolean(document.querySelector(${js(request.checkAnswer)})?.value)`,
  );
  const isSignedIn = async () => {
    // The provider's own frames only: another site's says nothing about the sign-in, and Turnstile's is not the App's to read.
    // Picked before anything is awaited: a frame that is gone by then throws when its origin is read.
    for (const frame of contents.mainFrame.framesInSubtree.filter((candidate) => candidate.origin === origin)) {
      if (await evaluate<boolean>(
        frame,
        `[...document.querySelectorAll(${js(request.signedIn.selector)})].some((element) => element.textContent.includes(${js(request.signedIn.text)}))`,
      )) return true;
    }
    return false;
  };

  try {
    session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    session.removeAllListeners("will-download");
    session.on("will-download", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => { if (!sameOrigin(event.url, origin)) event.preventDefault(); });
    contents.on("will-redirect", (event) => { if (event.isMainFrame && !sameOrigin(event.url, origin)) event.preventDefault(); });
    contents.once("render-process-gone", () => gone.abort(new Error("The App's sign-in page stopped.")));

    let status = 0;
    contents.on("did-navigate", (_event, _url, httpStatus) => { status = httpStatus; });
    const overdue = () => status === 403 ? new SourceAccessChallengeError() : new FailureCodeError("authentication-timeout");
    let loadFailure: unknown;
    // A request still in flight when the last page closed can store its cookie after that page was cleared.
    await withAbort(session.clearStorageData(), live);
    // Not awaited: it settles only once every image and script has, which one stalled request can prevent.
    contents.loadURL(request.url).catch((error: NodeJS.ErrnoException) => {
      // The page moved on by itself before it had loaded, so the form may still come.
      if (error.code !== "ERR_ABORTED") loadFailure = error;
    });
    await until(async () => {
      if (await showsForm()) return true;
      if (loadFailure) throw loadFailure;
      return false;
    }, limits.formMs, overdue);
    await until(checkAnswered, limits.checkMs, () => new SourceAccessChallengeError());

    let answered = false;
    contents.once("did-navigate", () => { answered = true; });
    const filled = await evaluate<boolean>(contents.mainFrame, `(() => {
      if (!document.querySelector(${js(request.checkAnswer)})?.value) return false;
      for (const { selector, value } of ${js(request.fields)}) {
        const input = document.querySelector(selector);
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      document.querySelector(${js(request.submit)}).click();
      return true;
    })()`);
    if (filled === false) throw new SourceAccessChallengeError();
    await until(async () => {
      if (await isSignedIn()) return true;
      if (answered && await showsForm()) throw new FailureCodeError("authentication-failed");
      return false;
    }, limits.signInMs, overdue);

    const html = await evaluate<string>(contents.mainFrame, "document.documentElement.outerHTML");
    if (html === undefined) throw new FailureCodeError("authentication-timeout");
    const cookies = await withAbort(session.cookies.get({}), live);
    return { cookies: cookies.map(handedOver), document: { url: contents.getURL(), html } };
  } finally {
    // Closing through the view keeps it referenced until here: Electron ends the page of a view that is collected.
    // No unload handler runs, so the page cannot sign out of the session handed over.
    if (!contents.isDestroyed()) view.webContents.close();
    await session.clearStorageData();
  }
}
