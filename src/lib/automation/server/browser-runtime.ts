import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { CATHAY_TRUSTED_DEVICE_COOKIE } from "../../../workflows/cathay-login.ts";

export type BrowserRuntimeProfileId =
  | "default"
  | "ctbc-login"
  | "cathay-login"
  | "esun-login";

export type BrowserRuntimeIdentity = Readonly<{
  profileId: string;
  profileRevision: number;
  chromiumVersion: string;
}>;

export type BrowserCookieReset = Readonly<{
  domain: string;
  retainedNames: readonly string[];
}>;

export type BrowserRuntimeConfiguration = Readonly<{
  identity: BrowserRuntimeIdentity;
  userAgent: string;
  args: readonly string[];
  /** Launch the browser headed (a visible window) instead of headless. */
  headless: boolean;
  /**
   * True for the Full browser, whose headless mode has the fingerprint of a
   * visible one; false for the smaller headless shell the installer carries.
   */
  requiresFullBrowser: boolean;
  cookieReset: BrowserCookieReset | null;
}>;

export type BrowserRuntimeDependencies = Readonly<{
  getChromiumVersion?: () => Promise<string>;
  platform?: NodeJS.Platform;
}>;

export type BrowserRuntime = Readonly<{
  resolve(profile?: BrowserRuntimeProfileId): Promise<BrowserRuntimeConfiguration>;
}>;

export type BrowserRuntimeConfigurationErrorCode =
  | "unsupported-profile"
  | "chromium-version-unavailable"
  | "unsupported-platform"
  | "request-header-rewrite-failed"
  /** The built-in browser did not start, for example because its executable is missing. */
  | "launch-failed";

export class BrowserRuntimeConfigurationError extends Error {
  readonly code: BrowserRuntimeConfigurationErrorCode;

  constructor(code: BrowserRuntimeConfigurationErrorCode, options?: ErrorOptions) {
    super(`browser-runtime/${code}`, options);
    this.name = "BrowserRuntimeConfigurationError";
    this.code = code;
  }
}

type ProfileSettings = Readonly<{
  revision: number;
  compatibilityArgs: readonly string[];
  headless: boolean;
  requiresFullBrowser?: true;
  cookieReset: BrowserCookieReset | null;
}>;

const profileSettings: Readonly<Record<BrowserRuntimeProfileId, ProfileSettings>> = {
  default: {
    revision: 1,
    compatibilityArgs: [],
    headless: true,
    cookieReset: null,
  },
  "ctbc-login": {
    revision: 1,
    compatibilityArgs: ["--disable-blink-features=AutomationControlled"],
    headless: true,
    cookieReset: { domain: "ctbcbank.com", retainedNames: [] },
  },
  "cathay-login": {
    revision: 5,
    compatibilityArgs: ["--disable-blink-features=AutomationControlled"],
    headless: true,
    requiresFullBrowser: true,
    cookieReset: { domain: "cathaybk.com.tw", retainedNames: [CATHAY_TRUSTED_DEVICE_COOKIE] },
  },
  "esun-login": {
    revision: 1,
    compatibilityArgs: [],
    headless: true,
    cookieReset: { domain: "esunbank.com.tw", retainedNames: [] },
  },
};

const CHROMIUM_VERSION_PATTERN = /^\d{2,3}\.\d+\.\d+\.\d+$/u;
const require = createRequire(import.meta.url);
let installedChromiumVersion: Promise<string> | null = null;

async function readPlaywrightChromiumVersion(): Promise<string> {
  const packageJsonPath = require.resolve("playwright-core/package.json");
  const browsersJsonPath = join(dirname(packageJsonPath), "browsers.json");
  const metadata = JSON.parse(await readFile(browsersJsonPath, "utf8")) as {
    browsers?: Array<{ name?: unknown; browserVersion?: unknown }>;
  };
  const version = metadata.browsers?.find((browser) => browser.name === "chromium")?.browserVersion;
  if (typeof version !== "string" || !CHROMIUM_VERSION_PATTERN.test(version)) {
    throw new BrowserRuntimeConfigurationError("chromium-version-unavailable");
  }
  return version;
}

async function bundledChromiumVersion(): Promise<string> {
  if (!installedChromiumVersion) {
    installedChromiumVersion = readPlaywrightChromiumVersion().catch((error: unknown) => {
      installedChromiumVersion = null;
      if (error instanceof BrowserRuntimeConfigurationError) throw error;
      throw new BrowserRuntimeConfigurationError("chromium-version-unavailable");
    });
  }
  return await installedChromiumVersion;
}

function chromePlatformToken(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin": return "Macintosh; Intel Mac OS X 10_15_7";
    case "win32": return "Windows NT 10.0; Win64; x64";
    case "linux": return "X11; Linux x86_64";
    default: throw new BrowserRuntimeConfigurationError("unsupported-platform");
  }
}

export function cookieResetForBrowserProfile(
  profile: BrowserRuntimeProfileId | undefined,
): BrowserCookieReset | null {
  const profileId = profile ?? "default";
  if (!Object.hasOwn(profileSettings, profileId)) {
    throw new BrowserRuntimeConfigurationError("unsupported-profile");
  }
  return profileSettings[profileId].cookieReset;
}

export function browserProfileRequiresFullBrowser(profile: BrowserRuntimeProfileId | undefined): boolean {
  return profileSettings[profile ?? "default"].requiresFullBrowser ?? false;
}

export function createBrowserRuntime(dependencies: BrowserRuntimeDependencies = {}): BrowserRuntime {
  const getChromiumVersion = dependencies.getChromiumVersion ?? bundledChromiumVersion;
  const platform = dependencies.platform ?? process.platform;

  return {
    async resolve(profile?: BrowserRuntimeProfileId): Promise<BrowserRuntimeConfiguration> {
      const profileId = profile ?? "default";
      if (!Object.hasOwn(profileSettings, profileId)) {
        throw new BrowserRuntimeConfigurationError("unsupported-profile");
      }

      let chromiumVersion: string;
      try {
        chromiumVersion = await getChromiumVersion();
      } catch {
        throw new BrowserRuntimeConfigurationError("chromium-version-unavailable");
      }
      if (!CHROMIUM_VERSION_PATTERN.test(chromiumVersion)) {
        throw new BrowserRuntimeConfigurationError("chromium-version-unavailable");
      }

      const settings = profileSettings[profileId];
      const platformToken = chromePlatformToken(platform);
      return {
        identity: {
          profileId,
          profileRevision: settings.revision,
          chromiumVersion,
        },
        userAgent: `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumVersion} Safari/537.36`,
        args: [...settings.compatibilityArgs],
        headless: settings.headless,
        requiresFullBrowser: settings.requiresFullBrowser ?? false,
        cookieReset: settings.cookieReset,
      };
    },
  };
}

export const browserRuntime = createBrowserRuntime();
