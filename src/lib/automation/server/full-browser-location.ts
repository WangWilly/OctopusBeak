import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { FULL_BROWSER_BUILD } from "../full-browser.ts";

const EXECUTABLE = join(
  "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing",
);

/** Holds one folder per downloaded version. */
export function fullBrowsersDirectory(userDataDirectory: string) {
  return join(userDataDirectory, "browsers");
}

/**
 * The Full browser's executable, or null when this Mac has none: the one the App downloaded, else the one
 * `playwright install` left for development. A packaged App never has the second.
 */
export function findFullBrowser(
  userDataDirectory: string,
  developmentExecutable: string = chromium.executablePath(),
): string | null {
  const downloaded = join(fullBrowsersDirectory(userDataDirectory), FULL_BROWSER_BUILD.version, EXECUTABLE);
  return [downloaded, developmentExecutable].find((executable) => existsSync(executable)) ?? null;
}
