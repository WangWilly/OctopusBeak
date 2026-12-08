import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  createTesseractWorker,
  meanSymbolConfidence,
  TESSERACT_CACHE_PATH,
  tesseractPageSegmentationMode,
  tesseractWhitelist,
  textCaptchaSolver,
  type TextRecognitionEngine,
} from "./text-captcha-solver.ts";
import type { DdddocrRecognizer } from "./ddddocr-recognition.ts";
import { solveVerificationChallenge } from "./verification-solver.ts";

const fixtureImage = Buffer.from("known-captcha-image-bytes");

function engineReturning(
  text: string,
  confidence: number,
): TextRecognitionEngine & { received: Buffer[] } {
  const received: Buffer[] = [];
  return {
    received,
    async recognize(image) {
      received.push(image);
      return { text, confidence };
    },
  };
}

test("the OCR solver returns a normalized answer and confidence", async () => {
  const engine = engineReturning("a 1 b-2", 0.95);
  const result = await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
  });
  assert.deepEqual(result, { answer: "A1B2", confidence: 0.95 });
  assert.equal(engine.received.length, 1);
  assert.equal(engine.received[0], fixtureImage);
});

test("the OCR solver rejects a non-text challenge kind", async () => {
  await assert.rejects(
    textCaptchaSolver(engineReturning("x", 1)).solve({
      image: fixtureImage,
      challengeKind: "image-selection",
    }),
    /does not support challenge kind image-selection/,
  );
});

test("an empty OCR result yields a zero-confidence answer", async () => {
  const result = await textCaptchaSolver(engineReturning(" -_ ", 0.9)).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
  });
  assert.deepEqual(result, { answer: "", confidence: 0 });
});

test("tesseractWhitelist maps a named set to tesseract's whitelist string", () => {
  assert.equal(tesseractWhitelist("digits"), "0123456789");
  assert.equal(
    tesseractWhitelist("alphanumeric"),
    "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  );
});

test("tesseractPageSegmentationMode keeps the default and provider modes explicit", () => {
  assert.equal(tesseractPageSegmentationMode(), "7");
  assert.equal(tesseractPageSegmentationMode("single-word"), "8");
  assert.equal(tesseractPageSegmentationMode("raw-line"), "13");
});

test("meanSymbolConfidence averages per-symbol confidences", () => {
  const page = {
    blocks: [
      {
        paragraphs: [
          {
            lines: [
              {
                words: [
                  {
                    symbols: [
                      { text: "8", confidence: 56 },
                      { text: "2", confidence: 90 },
                      { text: "1", confidence: 92 },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  } as unknown as Parameters<typeof meanSymbolConfidence>[0];
  assert.equal(meanSymbolConfidence(page), (56 + 90 + 92) / 3);
});

test("meanSymbolConfidence returns null without any symbols", () => {
  assert.equal(meanSymbolConfidence({ blocks: null } as never), null);
});

test("the OCR solver forwards the character set to the engine", async () => {
  let receivedCharset: unknown;
  const engine: TextRecognitionEngine = {
    async recognize(_image, charset) {
      receivedCharset = charset;
      return { text: "123", confidence: 0.9 };
    },
  };
  await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
  });
  assert.equal(receivedCharset, "digits");
});

test("the OCR solver forwards image preprocessing modes to the engine", async () => {
  let receivedModes: unknown;
  const engine: TextRecognitionEngine = {
    async recognize(_image, _charset, imagePreprocessing) {
      receivedModes = imagePreprocessing;
      return { text: "123", confidence: 0.9 };
    },
  };
  await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
  });
  assert.deepEqual(receivedModes, ["remove-interference-lines"]);
});

test("the OCR solver forwards the provider-declared page segmentation mode", async () => {
  let receivedMode: unknown;
  const engine: TextRecognitionEngine = {
    async recognize(_image, _charset, _imagePreprocessing, ocrPageSegmentationMode) {
      receivedMode = ocrPageSegmentationMode;
      return { text: "2038", confidence: 0.85 };
    },
  };
  await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    ocrPageSegmentationMode: "single-word",
  });
  assert.equal(receivedMode, "single-word");
});

test("the OCR solver falls back without line removal when the processed answer has the wrong length", async () => {
  const receivedModes: Array<readonly string[] | undefined> = [];
  const engine: TextRecognitionEngine = {
    async recognize(_image, _charset, imagePreprocessing) {
      receivedModes.push(imagePreprocessing);
      return imagePreprocessing?.includes("remove-interference-lines")
        ? { text: "2", confidence: 0.54 }
        : { text: "32770", confidence: 0.964 };
    },
  };
  const result = await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
    expectedAnswerLength: 5,
  });
  assert.deepEqual(result, { answer: "32770", confidence: 0.964 });
  assert.deepEqual(receivedModes, [["remove-interference-lines"], undefined]);
});

test("the OCR solver rejects malformed primary and fallback answers", async () => {
  const result = await textCaptchaSolver({
    async recognize(_image, _charset, imagePreprocessing) {
      return imagePreprocessing?.includes("remove-interference-lines")
        ? { text: "0748", confidence: 0.94 }
        : { text: "748", confidence: 0.95 };
    },
  }).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
    expectedAnswerLength: 6,
  });
  assert.deepEqual(result, { answer: "", confidence: 0 });
});

function ddddocrReturning(text: string, confidence: number): DdddocrRecognizer & { received: unknown[][] } {
  const received: unknown[][] = [];
  return {
    received,
    async recognize(...args) {
      received.push(args);
      return { text, confidence, characterConfidences: [] };
    },
  };
}

function engineThatMustNotRun(): TextRecognitionEngine {
  return {
    async recognize() {
      throw new Error("A ddddocr attempt reached Tesseract.");
    },
  };
}

test("a ddddocr attempt runs on the recognizer injected for its model", async () => {
  const common = ddddocrReturning("12a45", 0.91);
  const commonOld = ddddocrReturning("99999", 0.99);
  const solver = textCaptchaSolver(engineThatMustNotRun(), { common, "common-old": commonOld });
  const result = await solver.solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    expectedAnswerLength: 4,
    strategy: { recognizer: "ddddocr", ddddocrModel: "common" },
  });
  assert.deepEqual(result, { answer: "1245", confidence: 0.91 });
  assert.deepEqual(common.received, [[fixtureImage, "digits"]]);
  assert.deepEqual(commonOld.received, []);
  assert.deepEqual(await solver.solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    expectedAnswerLength: 4,
    strategy: { recognizer: "ddddocr", ddddocrModel: "common-old" },
  }), { answer: "", confidence: 0 }, "a wrong-length answer yields nothing");
});

test("a ddddocr attempt without a recognizer for its model fails and never reaches Tesseract", async () => {
  const strategy = { recognizer: "ddddocr", ddddocrModel: "common-old" } as const;
  for (const ddddocr of [undefined, { common: ddddocrReturning("1234", 0.99) }]) {
    await assert.rejects(textCaptchaSolver(engineThatMustNotRun(), ddddocr).solve({
      image: fixtureImage,
      challengeKind: "text-captcha",
      charset: "digits",
      strategy,
    }), /no ddddocr recognizer for common-old/);
  }
});

test("a mixed plan fails instead of solving with only its Tesseract attempts", async () => {
  const outcome = solveVerificationChallenge({
    challengeKind: "text-captcha",
    confidenceThreshold: 0.99,
    solver: textCaptchaSolver(engineReturning("11111", 0.995)),
    captureChallengeImage: async () => fixtureImage,
    captureChallengeAudio: async () => null,
    injectAnswer: async () => assert.fail("no answer may be submitted"),
    injectSelections: async () => {},
    charset: "digits",
    expectedAnswerLength: 5,
    ocrAttemptPlan: [
      { ocrPageSegmentationMode: "single-line" },
      { ocrPageSegmentationMode: "single-word" },
      { recognizer: "ddddocr", ddddocrModel: "common" },
    ],
    solveAcceptancePolicy: { mode: "confidence-or-agreement", conflictResolution: "reject" },
  });
  await assert.rejects(outcome, /no ddddocr recognizer for common/);
});

test("a Tesseract attempt never reaches an injected ddddocr recognizer", async () => {
  const common = ddddocrReturning("9999", 0.99);
  const result = await textCaptchaSolver(engineReturning("1234", 0.8), { common }).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    strategy: { imagePreprocessing: [] },
  });
  assert.deepEqual(result, { answer: "1234", confidence: 0.8 });
  assert.deepEqual(common.received, []);
});

test("the OCR solver applies a planned strategy over the base metadata", async () => {
  let received: unknown[] = [];
  const engine: TextRecognitionEngine = {
    async recognize(...args) {
      received = args;
      return { text: "123456", confidence: 0.95 };
    },
  };
  const result = await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
    ocrPageSegmentationMode: "single-word",
    expectedAnswerLength: 6,
    strategy: {
      imagePreprocessing: [],
      ocrPageSegmentationMode: "single-line",
      ocrOutputStage: "grayscale",
    },
  });
  assert.deepEqual(result, { answer: "123456", confidence: 0.95 });
  assert.deepEqual(received.slice(2), [[], "single-line", "grayscale", undefined]);
});

test("a character strategy reaches the engine without inheriting the whole-image page mode", async () => {
  let received: unknown[] = [];
  const result = await textCaptchaSolver({ recognize: async (...args) => {
    received = args;
    return { text: "ab29", confidence: 0.7 };
  } }).solve({ image: fixtureImage, challengeKind: "text-captcha", charset: "alphanumeric", expectedAnswerLength: 4,
    ocrPageSegmentationMode: "single-word",
    strategy: { imagePreprocessing: ["rakuten-teal-foreground"], ocrCharacterSegmentation: "rakuten-four-slots" } });
  assert.deepEqual(received.slice(2), [["rakuten-teal-foreground"], undefined, undefined, "rakuten-four-slots"]);
  assert.deepEqual(result, { answer: "AB29", confidence: 0.7 });
});

test("a planned wrong-length strategy does not run an undeclared fallback pipeline", async () => {
  let calls = 0;
  const result = await textCaptchaSolver({
    async recognize() {
      calls += 1;
      return { text: "36951", confidence: 0.96 };
    },
  }).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
    expectedAnswerLength: 6,
    strategy: { ocrPageSegmentationMode: "single-line" },
  });
  assert.deepEqual(result, { answer: "", confidence: 0 });
  assert.equal(calls, 1);
});

test("the OCR solver does not run a fallback when the processed answer has the expected length", async () => {
  let calls = 0;
  const engine: TextRecognitionEngine = {
    async recognize() {
      calls += 1;
      return { text: "5241", confidence: 0.97 };
    },
  };
  const result = await textCaptchaSolver(engine).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    imagePreprocessing: ["remove-interference-lines"],
    expectedAnswerLength: 4,
  });
  assert.deepEqual(result, { answer: "5241", confidence: 0.97 });
  assert.equal(calls, 1);
});

test("the OCR solver reads the image in memory without persisting or logging it", () => {
  const source = readFileSync(
    new URL("./text-captcha-solver.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /writeFile|appendFile|createWriteStream|from\("node:fs"\)/);
  assert.doesNotMatch(source, /console\.(log|info|debug|warn)/);
  assert.doesNotMatch(source, /captcha-debug|openCaptchaDebugSession/u);
});

test("the debug environment flag cannot persist or log raw CAPTCHA results", async () => {
  const previousFlag = process.env.OCTOPUSBEAK_CAPTCHA_DEBUG;
  const originalError = console.error;
  const output: unknown[][] = [];
  process.env.OCTOPUSBEAK_CAPTCHA_DEBUG = "true";
  console.error = (...args: unknown[]) => output.push(args);
  try {
    const result = await textCaptchaSolver(engineReturning("A1B2", 0.93)).solve({
      image: fixtureImage,
      challengeKind: "text-captcha",
    });
    assert.deepEqual(result, { answer: "A1B2", confidence: 0.93 });
    assert.deepEqual(output, []);
  } finally {
    console.error = originalError;
    if (previousFlag === undefined) delete process.env.OCTOPUSBEAK_CAPTCHA_DEBUG;
    else process.env.OCTOPUSBEAK_CAPTCHA_DEBUG = previousFlag;
  }
});

test("Tesseract language models are cached outside the repository", () => {
  assert.equal(isAbsolute(TESSERACT_CACHE_PATH), true);
  const relativeCachePath = relative(resolve("."), TESSERACT_CACHE_PATH);
  assert.ok(
    relativeCachePath === ".." || relativeCachePath.startsWith(`..${sep}`),
    `expected the Tesseract cache to stay outside the repository, got ${TESSERACT_CACHE_PATH}`,
  );
});

async function modelServer(respond: boolean): Promise<{ langPath: string; server: Server }> {
  const server = createServer((_request, response) => {
    if (!respond) return;
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address() as { port: number };
  return { langPath: `http://127.0.0.1:${address.port}`, server };
}

test("an unavailable OCR model fails worker startup instead of hanging", async () => {
  const { langPath, server } = await modelServer(true);
  try {
    await assert.rejects(
      createTesseractWorker({
        cachePath: mkdtempSync(join(tmpdir(), "ocr-model-missing-")),
        langPath,
        readyTimeoutMs: 20_000,
      }),
      /404/,
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("an OCR model download that never answers fails at the ready deadline", async () => {
  const { langPath, server } = await modelServer(false);
  try {
    const started = Date.now();
    await assert.rejects(
      createTesseractWorker({
        cachePath: mkdtempSync(join(tmpdir(), "ocr-model-stalled-")),
        langPath,
        readyTimeoutMs: 1_000,
      }),
      /did not become ready/,
    );
    assert.ok(Date.now() - started < 10_000);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
