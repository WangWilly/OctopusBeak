/**
 * ADR 0182: the full Chromium build a Browser Execution Profile may require. The installer does not carry
 * it; the App downloads it from Google, and uses it only when its size and sha256 match these. The version
 * must be the one Playwright drives: after a Playwright update, run
 * `node --experimental-strip-types scripts/full-browser-build.ts` and copy its output here.
 */
export const FULL_BROWSER_BUILD = {
  version: "151.0.7922.34",
  size: 187_406_357,
  sha256: "01a23ef9501b2745e0c2944c2e583207e6f6132d8d91c3a87ff65b5079e438ef",
  unpackedSize: 372_014_756,
} as const;

/** The App ships for Apple silicon only. */
export function fullBrowserUrl(version: string) {
  return `https://storage.googleapis.com/chrome-for-testing-public/${version}/mac-arm64/chrome-mac-arm64.zip`;
}

export type FullBrowserFailure = "download-failed" | "verify-failed" | "install-failed";

export type FullBrowserState =
  | { status: "missing" }
  | { status: "downloading"; received: number }
  /** The verified ZIP is being unpacked. */
  | { status: "installing" }
  | { status: "ready" }
  /** Downloading again is the person's choice. */
  | { status: "failed"; code: FullBrowserFailure };
