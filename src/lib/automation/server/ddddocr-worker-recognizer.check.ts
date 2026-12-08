import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { blockDigitsPng } from "./ddddocr-check-support.ts";
import { createDdddocrRecognizer, ddddocrModelFiles } from "./ddddocr-recognition.ts";
import {
  createDdddocrWorkerRecognizer,
  ddddocrModelDirectory,
  type DdddocrWorkerRecognizer,
} from "./ddddocr-worker-recognizer.ts";

function withRecognizer(
  options: Parameters<typeof createDdddocrWorkerRecognizer>[0],
  body: (recognizer: DdddocrWorkerRecognizer) => Promise<void>,
): () => Promise<void> {
  return async () => {
    const recognizer = createDdddocrWorkerRecognizer(options);
    try {
      await body(recognizer);
    } finally {
      await recognizer.close();
    }
  };
}

const scriptWorker = (script: string) => new Worker(script, { eval: true });
const EXITS_ON_REQUEST = `require("node:worker_threads").parentPort.on("message", () => process.exit(3));`;
const THROWS_ON_REQUEST = `require("node:worker_threads").parentPort.on("message", () => { throw new Error("boom"); });`;
const NEVER_ANSWERS = `require("node:worker_threads").parentPort.on("message", () => {});`;

test("the worker reads a synthetic image with the shipped model, as the in-process recognizer does", withRecognizer({}, async (recognizer) => {
  const image = blockDigitsPng("1234");
  const inProcess = await createDdddocrRecognizer(ddddocrModelFiles(ddddocrModelDirectory())).recognize(image, "digits");
  assert.equal(inProcess.text, "1234");
  assert.deepEqual(await recognizer.recognize(image, "digits"), inProcess);
}));

test("concurrent requests share one worker and resolve to their own results", async () => {
  let started = 0;
  const startWorker = () => {
    started += 1;
    return new Worker(new URL("./ddddocr-worker-entry.ts", import.meta.url), {
      workerData: { modelDirectory: ddddocrModelDirectory() },
    });
  };
  await withRecognizer({ startWorker }, async (recognizer) => {
    const answers = ["1234", "5678", "9012", "3456", "7890", "2468"];
    const readings = await Promise.all(answers.map((answer) => recognizer.recognize(blockDigitsPng(answer), "digits")));
    assert.deepEqual(readings.map(({ text }) => text), answers);
    assert.equal(started, 1);
  })();
});

for (const [name, script, message] of [
  ["exits", EXITS_ON_REQUEST, /exited with code 3/u],
  ["throws", THROWS_ON_REQUEST, /worker failed: boom/u],
] as const) {
  test(`a worker that ${name} rejects every pending request, and the next request starts a new worker`, async () => {
    const workers = [() => scriptWorker(script)];
    let started = 0;
    const startWorker = () => {
      started += 1;
      return workers.shift()?.() ?? new Worker(new URL("./ddddocr-worker-entry.ts", import.meta.url), {
        workerData: { modelDirectory: ddddocrModelDirectory() },
      });
    };
    await withRecognizer({ startWorker }, async (recognizer) => {
      const image = blockDigitsPng("1234");
      const pending = await Promise.allSettled([recognizer.recognize(image, "digits"), recognizer.recognize(image, "digits")]);
      for (const outcome of pending) {
        assert.equal(outcome.status, "rejected");
        assert.match(String(outcome.reason), message);
      }
      assert.equal((await recognizer.recognize(image, "digits")).text, "1234");
      assert.equal(started, 2);
    })();
  });
}

test("a late exit of a replaced worker leaves the new worker's requests alone", async () => {
  const first = scriptWorker(NEVER_ANSWERS);
  const workers = [first, scriptWorker(NEVER_ANSWERS)];
  await withRecognizer({ startWorker: () => workers.shift()!, timeoutMs: 60_000 }, async (recognizer) => {
    const image = blockDigitsPng("1");
    const firstExit = once(first, "exit");
    const firstRejected = assert.rejects(recognizer.recognize(image, "digits"), /was closed/u);
    await recognizer.close();
    await firstRejected;
    let secondSettled = false;
    const secondRejected = assert.rejects(
      recognizer.recognize(image, "digits").finally(() => { secondSettled = true; }),
      /was closed/u,
    );
    await firstExit;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(secondSettled, false);
    await recognizer.close();
    await secondRejected;
  })();
});

test("a request the worker does not answer in time rejects, and its worker is stopped", async () => {
  const silent = scriptWorker(NEVER_ANSWERS);
  const exited = once(silent, "exit");
  await withRecognizer({ startWorker: () => silent, timeoutMs: 50 }, async (recognizer) => {
    await assert.rejects(recognizer.recognize(blockDigitsPng("1"), "digits"), /no answer within 50 ms/u);
    await exited;
  })();
});

test("the calling thread keeps serving its event loop while the worker recognizes", withRecognizer({}, async (recognizer) => {
  await recognizer.recognize(blockDigitsPng("1"), "digits");
  // About 4000 pixels wide, so that one inference takes hundreds of milliseconds.
  const wide = blockDigitsPng("1234567890".repeat(11));
  let longestGap = 0;
  let lastTick = performance.now();
  const tick = () => {
    const now = performance.now();
    longestGap = Math.max(longestGap, now - lastTick);
    lastTick = now;
  };
  const ticker = setInterval(tick, 2);
  const startedAt = performance.now();
  try {
    await recognizer.recognize(wide, "digits");
  } finally {
    clearInterval(ticker);
  }
  // A blocked loop resumes this function before its overdue timer, so count the gap still open.
  tick();
  const elapsed = performance.now() - startedAt;
  assert.ok(elapsed >= 100, `the wide image took only ${elapsed.toFixed(0)} ms, too short to show blocking`);
  assert.ok(longestGap < elapsed / 4, `the event loop stalled ${longestGap.toFixed(0)} ms of a ${elapsed.toFixed(0)} ms recognition`);
}));

test("an idle worker does not keep a script alive", () => {
  const directory = mkdtempSync(join(tmpdir(), "octopusbeak-ddddocr-idle-worker-"));
  try {
    const script = join(directory, "recognize.ts");
    writeFileSync(script, `
      import { blockDigitsPng } from ${JSON.stringify(new URL("./ddddocr-check-support.ts", import.meta.url).href)};
      import { appDdddocrRecognizer } from ${JSON.stringify(new URL("./ddddocr-worker-recognizer.ts", import.meta.url).href)};
      console.log((await appDdddocrRecognizer.recognize(blockDigitsPng("1234"), "digits")).text);
    `);
    const run = spawnSync(process.execPath, ["--no-warnings", script], { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.signal, null, "the script exits by itself");
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "1234");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
