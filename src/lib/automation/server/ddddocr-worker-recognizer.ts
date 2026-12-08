import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { ChallengeCharacterSet } from "../human-assistance.ts";
import type { DdddocrRecognition, DdddocrRecognizer } from "./ddddocr-recognition.ts";

export type DdddocrWorkerData = { modelDirectory: string };

export type DdddocrWorkerRequest = {
  id: number;
  image: Uint8Array;
  charset: ChallengeCharacterSet;
};

export type DdddocrWorkerReply =
  | { id: number; ok: true; recognition: DdddocrRecognition }
  | { id: number; ok: false; message: string };

export type DdddocrWorkerRecognizer = DdddocrRecognizer & {
  /** Stop the worker and reject its pending requests. A later recognition starts a new worker. */
  close(): Promise<void>;
};

const DDDDOCR_MODEL_DIR_ENV = "OCTOPUSBEAK_DDDDOCR_MODEL_DIR";

/**
 * The shipped model's folder. The desktop host sets
 * OCTOPUSBEAK_DDDDOCR_MODEL_DIR to an app-root-anchored path, and its worker
 * threads inherit it. Under type stripping (tests, `workflow:dev`) the folder
 * beside this module is the right one; a bundled build has no such folder.
 */
export function ddddocrModelDirectory(): string {
  const configured = process.env[DDDDOCR_MODEL_DIR_ENV];
  if (configured) return configured;
  if (typeof __dirname === "string") {
    throw new Error(`${DDDDOCR_MODEL_DIR_ENV} is not set, so the bundled App cannot find the ddddocr model.`);
  }
  return join(dirname(fileURLToPath(import.meta.url)), "models", "ddddocr");
}

/** The built bundle beside a bundled caller, or the source entry under Node's type stripping. */
function workerEntryPath(): string {
  return typeof __dirname === "string"
    ? join(__dirname, "ddddocr-worker.cjs")
    : join(dirname(fileURLToPath(import.meta.url)), "ddddocr-worker-entry.ts");
}

function startShippedModelWorker(): Worker {
  const workerData: DdddocrWorkerData = { modelDirectory: ddddocrModelDirectory() };
  return new Worker(workerEntryPath(), { workerData });
}

// Covers the first request's model load, which takes well under a second.
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

type PendingRequest = {
  resolve: (recognition: DdddocrRecognition) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type RunningWorker = {
  worker: Worker;
  pending: Map<number, PendingRequest>;
};

/**
 * A ddddocr recognizer that runs in one worker thread, so a recognition never
 * blocks the caller's event loop (ADR 0165). The worker starts on the first
 * recognition and keeps the model loaded. When it exits, fails, or leaves a
 * request unanswered past the timeout, its pending requests reject and the
 * next recognition starts a new worker.
 */
export function createDdddocrWorkerRecognizer(options: {
  startWorker?: () => Worker;
  timeoutMs?: number;
} = {}): DdddocrWorkerRecognizer {
  const startWorker = options.startWorker ?? startShippedModelWorker;
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let running: RunningWorker | null = null;
  let nextId = 0;

  async function stop(target: RunningWorker, reason: Error): Promise<void> {
    if (running === target) running = null;
    for (const request of target.pending.values()) {
      clearTimeout(request.timer);
      request.reject(reason);
    }
    target.pending.clear();
    await target.worker.terminate().catch(() => undefined);
  }

  function start(): RunningWorker {
    const worker = startWorker();
    const started: RunningWorker = { worker, pending: new Map() };
    worker.on("message", (reply: DdddocrWorkerReply) => {
      const request = started.pending.get(reply.id);
      if (!request) return;
      started.pending.delete(reply.id);
      clearTimeout(request.timer);
      if (reply.ok) request.resolve(reply.recognition);
      else request.reject(new Error(reply.message));
    });
    worker.on("error", (error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      void stop(started, new Error(`The ddddocr worker failed: ${detail}`));
    });
    worker.on("exit", (code) => {
      void stop(started, new Error(`The ddddocr worker exited with code ${code} before it answered.`));
    });
    // An idle worker must not keep a script alive; a pending request's timer
    // does. Adding a message listener refs the worker again, so this goes last.
    worker.unref();
    return started;
  }

  return {
    async recognize(image, charset) {
      const current = running ??= start();
      const id = nextId;
      nextId += 1;
      return await new Promise<DdddocrRecognition>((resolve, reject) => {
        // A wasm run cannot be cancelled, so a late answer costs the worker.
        const timer = setTimeout(() => {
          void stop(current, new Error(`The ddddocr worker gave no answer within ${timeoutMs} ms.`));
        }, timeoutMs);
        current.pending.set(id, { resolve, reject, timer });
        const bytes = new Uint8Array(image);
        const request: DdddocrWorkerRequest = { id, image: bytes, charset };
        current.worker.postMessage(request, [bytes.buffer]);
      });
    },
    async close() {
      if (running) await stop(running, new Error("The ddddocr worker was closed."));
    },
  };
}

/** The process's one ddddocr worker, shared by every solver that runs a ddddocr attempt. */
export const appDdddocrRecognizer: DdddocrWorkerRecognizer = createDdddocrWorkerRecognizer();
