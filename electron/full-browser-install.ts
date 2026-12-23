import { execFile } from "node:child_process";
import { readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { FullBrowserFailure, FullBrowserState } from "../src/lib/automation/full-browser.ts";
import { downloadVerifiedFile, type VerifiedFile } from "./verified-download.ts";

/** ditto comes with macOS and keeps the bundle's symbolic links and permissions. */
async function unpackWithDitto(zip: string, directory: string) {
  await promisify(execFile)("/usr/bin/ditto", ["-x", "-k", zip, directory]);
}

/**
 * Downloads the build and unpacks it to <directory>/<version>. The folder gets that name only once it is
 * whole. A ZIP that could not be unpacked stays, so trying again does not download it again.
 */
export async function installFullBrowser(input: {
  directory: string;
  build: VerifiedFile & { version: string };
  onProgress(received: number): void;
  onUnpacking(): void;
  fetch?: typeof fetch;
  unpack?: (zip: string, directory: string) => Promise<void>;
}): Promise<"installed" | FullBrowserFailure> {
  const target = path.join(input.directory, input.build.version);
  const zip = `${target}.zip`;
  const partial = `${target}.partial`;
  const downloaded = await downloadVerifiedFile({
    target: zip, file: input.build, onProgress: input.onProgress, fetch: input.fetch,
  });
  if (downloaded !== "verified") return downloaded;
  input.onUnpacking();
  try {
    await rm(partial, { recursive: true, force: true });
    await (input.unpack ?? unpackWithDitto)(zip, partial);
    await rm(target, { recursive: true, force: true });
    await rename(partial, target);
  } catch {
    await rm(partial, { recursive: true, force: true });
    return "install-failed";
  }
  await rm(zip, { force: true });
  return "installed";
}

/** Keeps only the version this App uses, so older browsers and unfinished downloads never pile up. */
export async function pruneFullBrowsers(directory: string, version: string) {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return;
  }
  await Promise.all(entries
    .filter((name) => name !== version)
    .map((name) => rm(path.join(directory, name), { recursive: true, force: true })));
}

/**
 * One download at a time, started only by the person; what it is doing is what the page shows. A browser that
 * is already there is replaced, which repairs one that no longer starts.
 */
export function createFullBrowserDownloader(deps: {
  /** Read whenever nothing is under way, so a browser removed from disk is offered again. */
  installed(): boolean;
  install(report: Pick<Parameters<typeof installFullBrowser>[0], "onProgress" | "onUnpacking">):
    ReturnType<typeof installFullBrowser>;
  onChange(state: FullBrowserState): void;
  reportError(code: string): void;
}) {
  let activity: Exclude<FullBrowserState, { status: "missing" | "ready" }> | null = null;
  const state = (): FullBrowserState => activity ?? { status: deps.installed() ? "ready" : "missing" };

  function become(next: typeof activity) {
    activity = next;
    deps.onChange(state());
  }

  return {
    state,
    async download() {
      if (activity && activity.status !== "failed") return;
      become({ status: "downloading", received: 0 });
      let outcome: Awaited<ReturnType<typeof installFullBrowser>>;
      try {
        outcome = await deps.install({
          onProgress: (received) => become({ status: "downloading", received }),
          onUnpacking: () => become({ status: "installing" }),
        });
      } catch {
        outcome = "download-failed";
      }
      if (outcome !== "installed") deps.reportError(`full-browser-${outcome}`);
      become(outcome === "installed" ? null : { status: "failed", code: outcome });
    },
  };
}
