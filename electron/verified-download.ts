import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

/** A download that receives nothing for this long is treated as failed. */
const STALL_TIMEOUT_MS = 60_000;

/** Where a file comes from, and the size and checksum it must have. */
export type VerifiedFile = Readonly<{ url: string; size: number; sha256: string }>;

export type VerifiedDownloadOutcome = "verified" | "download-failed" | "verify-failed";

async function sha256Of(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function matches(file: string, expected: VerifiedFile) {
  try {
    return (await stat(file)).size === expected.size && await sha256Of(file) === expected.sha256;
  } catch {
    return false;
  }
}

/**
 * Streams the file to <target>.partial and renames it only once its size and sha256 match, so a file
 * without .partial is always a verified one. Node's fetch, not the session's: no cookies, and nothing
 * else the App holds goes with it.
 */
export async function downloadVerifiedFile(input: {
  target: string;
  file: VerifiedFile;
  onProgress(received: number): void;
  fetch?: typeof fetch;
}): Promise<VerifiedDownloadOutcome> {
  const { target, file: expected } = input;
  await mkdir(path.dirname(target), { recursive: true });
  if (await matches(target, expected)) {
    input.onProgress(expected.size);
    return "verified";
  }
  await rm(target, { force: true });

  const partial = `${target}.partial`;
  const controller = new AbortController();
  let stall = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
  const hash = createHash("sha256");
  let received = 0;
  let reportedPercent = -1;
  try {
    const response = await (input.fetch ?? fetch)(expected.url, {
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error(`download answered ${response.status}`);
    // Open the partial file before streaming: a write stream opens its file in the background, so a body
    // that breaks at once would let the remove below run first and the file appear after it.
    const file = await open(partial, "w");
    try {
      // pipeline() rejects on a write error (a full disk, say) instead of leaving it uncaught and the download pending.
      await pipeline(
        Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            clearTimeout(stall);
            stall = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
            received += chunk.byteLength;
            if (received > expected.size) return;
            hash.update(chunk);
            yield chunk;
            const percent = Math.floor((received / expected.size) * 100);
            if (percent !== reportedPercent) {
              reportedPercent = percent;
              input.onProgress(received);
            }
          }
        },
        file.createWriteStream(),
      );
    } finally {
      // pipeline() closes the handle however the stream ends; this also closes it when the stream never started.
      await file.close();
    }
  } catch {
    await rm(partial, { recursive: true, force: true });
    return "download-failed";
  } finally {
    clearTimeout(stall);
    controller.abort();
  }
  if (received !== expected.size || hash.digest("hex") !== expected.sha256) {
    await rm(partial, { recursive: true, force: true });
    return "verify-failed";
  }
  await rename(partial, target);
  return "verified";
}
