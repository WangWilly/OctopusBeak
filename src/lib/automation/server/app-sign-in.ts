import type { BrowserContext } from "playwright";

/**
 * A provider's sign-in page that the App signs in on itself, because the
 * check on it does not accept the browser that collects (ADR 0183).
 */
export type AppSignInPage = Readonly<{
  url: string;
  /** Each input, and the key of the Sign-in detail that fills it. */
  fields: readonly Readonly<{ selector: string; key: string }>[];
  /** The input the provider's check answers in once it accepts the page. */
  checkAnswer: string;
  submit: string;
  /** What only a signed-in page shows, in any of its frames. */
  signedIn: Readonly<{ selector: string; text: string }>;
}>;

/** One App sign-in: the page with the Sign-in details the run launched with. */
export type AppSignInRequest = Readonly<Omit<AppSignInPage, "fields"> & {
  fields: readonly Readonly<{ selector: string; value: string }>[];
}>;

/** A signed-in session the App hands to the page that collects. */
export type HandedOverSession = Readonly<{
  cookies: Parameters<BrowserContext["addCookies"]>[0];
  /** The page the provider showed once signed in, kept because a provider may refuse its address when it is opened on its own. */
  document: Readonly<{ url: string; html: string }>;
}>;

/** Signs in once and returns the session, or rejects with the failure that names why it could not. */
export type AppSignIn = (request: AppSignInRequest, signal: AbortSignal) => Promise<HandedOverSession>;
