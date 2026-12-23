import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { FULL_BROWSER_BUILD, fullBrowserUrl, type FullBrowserState } from "../src/lib/automation/full-browser.ts";
import { browserRuntime } from "../src/lib/automation/server/browser-runtime.ts";
import { findFullBrowser, fullBrowsersDirectory } from "../src/lib/automation/server/full-browser-location.ts";
import { createFullBrowserDownloader, installFullBrowser, pruneFullBrowsers } from "./full-browser-install.ts";

const ZIP = Buffer.alloc(300_000, 7);
const BUILD = {
  version: "1.2.3.4",
  url: "https://browser.test/browser.zip",
  size: ZIP.length,
  sha256: createHash("sha256").update(ZIP).digest("hex"),
};

function temporaryDirectory(t: { after(run: () => void): void }) {
  const directory = mkdtempSync(path.join(tmpdir(), "full-browser-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Answers every request with `body` and counts them. */
function server(body: Buffer) {
  const requested: string[] = [];
  const fetch = (async (url: string) => {
    requested.push(url);
    return new Response(new Uint8Array(body));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requested };
}

async function unpack(zip: string, directory: string) {
  assert.deepEqual(readFileSync(zip), ZIP, "only a verified ZIP is unpacked");
  mkdirSync(directory);
  writeFileSync(path.join(directory, "browser"), "unpacked");
}

test("the pinned build is the Chromium version Playwright drives", async () => {
  assert.equal(
    FULL_BROWSER_BUILD.version,
    (await browserRuntime.resolve()).identity.chromiumVersion,
    "after a Playwright update, run scripts/full-browser-build.ts and update FULL_BROWSER_BUILD",
  );
  assert.equal(new URL(fullBrowserUrl(FULL_BROWSER_BUILD.version)).protocol, "https:");
});

test("a verified download becomes the version's folder and leaves nothing else", async (t) => {
  const directory = path.join(temporaryDirectory(t), "browsers");
  const { fetch, requested } = server(ZIP);
  const steps: string[] = [];
  assert.equal(await installFullBrowser({
    directory, build: BUILD, fetch, unpack,
    onProgress: () => steps.at(-1) === "progress" || steps.push("progress"),
    onUnpacking: () => steps.push("unpacking"),
  }), "installed");
  assert.deepEqual(steps, ["progress", "unpacking"]);
  assert.deepEqual(requested, [BUILD.url]);
  assert.deepEqual(readdirSync(directory), [BUILD.version]);
  assert.equal(readFileSync(path.join(directory, BUILD.version, "browser"), "utf8"), "unpacked");
});

test("a file that is not the pinned build is never unpacked", async (t) => {
  const directory = temporaryDirectory(t);
  const other = Buffer.from(ZIP);
  other[0] = 8;
  assert.equal(await installFullBrowser({
    directory, build: BUILD, fetch: server(other).fetch, onProgress: () => {},
    onUnpacking: () => assert.fail("nothing to unpack"),
    unpack: async () => assert.fail("nothing to unpack"),
  }), "verify-failed");
  assert.deepEqual(readdirSync(directory), []);
});

test("a browser that did not unpack is not installed, and trying again reuses the download", async (t) => {
  const directory = temporaryDirectory(t);
  const { fetch, requested } = server(ZIP);
  const install = (unpackZip: typeof unpack) => installFullBrowser({
    directory, build: BUILD, fetch, unpack: unpackZip, onProgress: () => {}, onUnpacking: () => {},
  });
  assert.equal(await install(async (zip, target) => {
    await unpack(zip, target);
    throw new Error("no space left on device");
  }), "install-failed");
  assert.deepEqual(readdirSync(directory), [`${BUILD.version}.zip`]);
  assert.equal(await install(unpack), "installed");
  assert.deepEqual(readdirSync(directory), [BUILD.version]);
  assert.equal(requested.length, 1);
});

test("macOS unpacks a browser with its links and permissions, and replaces a damaged one", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const root = temporaryDirectory(t);
  const source = path.join(root, "source");
  mkdirSync(path.join(source, "Browser.app"), { recursive: true });
  writeFileSync(path.join(source, "Browser.app", "browser"), "whole", { mode: 0o755 });
  symlinkSync("browser", path.join(source, "Browser.app", "current"));
  execFileSync("/usr/bin/ditto", ["-c", "-k", source, path.join(root, "source.zip")]);
  const zip = readFileSync(path.join(root, "source.zip"));

  const directory = path.join(root, "Application Support", "browsers");
  const installed = path.join(directory, BUILD.version, "Browser.app");
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, "browser"), "damaged");
  assert.equal(await installFullBrowser({
    directory, fetch: server(zip).fetch, onProgress: () => {}, onUnpacking: () => {},
    build: { ...BUILD, size: zip.length, sha256: createHash("sha256").update(zip).digest("hex") },
  }), "installed");
  assert.equal(readFileSync(path.join(installed, "browser"), "utf8"), "whole");
  assert.equal(statSync(path.join(installed, "browser")).mode & 0o777, 0o755);
  assert.equal(readlinkSync(path.join(installed, "current")), "browser");
});

test("startup removes other versions and unfinished downloads", async (t) => {
  const directory = temporaryDirectory(t);
  for (const name of ["1.2.3.3", "1.2.3.4", "1.2.3.4.partial"]) mkdirSync(path.join(directory, name));
  for (const name of ["1.2.3.4.zip", "1.2.3.4.zip.partial"]) writeFileSync(path.join(directory, name), "");
  await pruneFullBrowsers(directory, "1.2.3.4");
  assert.deepEqual(readdirSync(directory), ["1.2.3.4"]);
  await pruneFullBrowsers(path.join(directory, "absent"), "1.2.3.4");
});

test("the downloaded browser is used before a development one, and neither is null", (t) => {
  const userData = temporaryDirectory(t);
  const development = path.join(userData, "development-browser");
  assert.equal(findFullBrowser(userData, development), null);
  writeFileSync(development, "");
  assert.equal(findFullBrowser(userData, development), development);
  const downloaded = path.join(
    fullBrowsersDirectory(userData), FULL_BROWSER_BUILD.version,
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  );
  mkdirSync(path.dirname(downloaded), { recursive: true });
  writeFileSync(downloaded, "");
  assert.equal(findFullBrowser(userData, development), downloaded);
});

test("the person starts one download at a time and may try again after a failure", async (t) => {
  const directory = temporaryDirectory(t);
  const installed = path.join(directory, "installed");
  const seen: FullBrowserState[] = [];
  const reported: string[] = [];
  const outcomes = ["download-failed", "installed", "installed"] as const;
  let installs = 0;
  const downloader = createFullBrowserDownloader({
    installed: () => existsSync(installed),
    install: async (report) => {
      const outcome = outcomes[installs++]!;
      report.onProgress(10);
      if (outcome === "installed") {
        report.onUnpacking();
        writeFileSync(installed, "");
      }
      return outcome;
    },
    onChange: (state) => seen.push(state),
    reportError: (code) => reported.push(code),
  });
  assert.deepEqual(downloader.state(), { status: "missing" });
  assert.equal(installs, 0, "nothing downloads until the person asks");

  await Promise.all([downloader.download(), downloader.download()]);
  assert.equal(installs, 1);
  assert.deepEqual(downloader.state(), { status: "failed", code: "download-failed" });
  assert.deepEqual(reported, ["full-browser-download-failed"]);

  seen.length = 0;
  await downloader.download();
  assert.deepEqual(seen, [
    { status: "downloading", received: 0 },
    { status: "downloading", received: 10 },
    { status: "installing" },
    { status: "ready" },
  ]);
  await downloader.download();
  assert.equal(installs, 3, "a browser that no longer starts can be replaced");

  rmSync(installed);
  assert.deepEqual(downloader.state(), { status: "missing" }, "a browser removed from disk is offered again");
});
