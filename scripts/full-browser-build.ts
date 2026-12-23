import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fullBrowserUrl } from "../src/lib/automation/full-browser.ts";
import { browserRuntime } from "../src/lib/automation/server/browser-runtime.ts";

/** Prints FULL_BROWSER_BUILD (ADR 0182) for the Chromium version the installed Playwright drives. */
const version = (await browserRuntime.resolve()).identity.chromiumVersion;
const response = await fetch(fullBrowserUrl(version));
if (!response.ok) throw new Error(`Google answered ${response.status} for Chrome for Testing ${version}.`);
const zip = Buffer.from(await response.arrayBuffer());
const directory = mkdtempSync(join(tmpdir(), "full-browser-build-"));
try {
  const file = join(directory, "browser.zip");
  writeFileSync(file, zip);
  const total = execFileSync("unzip", ["-l", file], { encoding: "utf8" }).trimEnd().split("\n").at(-1)!;
  console.log({
    version,
    size: zip.length,
    sha256: createHash("sha256").update(zip).digest("hex"),
    unpackedSize: Number.parseInt(total, 10),
  });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
