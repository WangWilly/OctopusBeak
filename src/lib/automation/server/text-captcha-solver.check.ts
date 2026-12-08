import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { textCaptchaSolver } from "./text-captcha-solver.ts";
import type { DdddocrRecognizer } from "./ddddocr-recognition.ts";

const fixtureImage = Buffer.from("known-captcha-image-bytes");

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

test("the OCR solver returns the recognizer's normalized answer and confidence", async () => {
  const ddddocr = ddddocrReturning("a 1 b-2", 0.95);
  const result = await textCaptchaSolver(ddddocr).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
  });
  assert.deepEqual(result, { answer: "A1B2", confidence: 0.95 });
  assert.deepEqual(ddddocr.received, [[fixtureImage, "alphanumeric"]]);
});

test("the OCR solver reads the declared character set and answer length", async () => {
  const ddddocr = ddddocrReturning("12a45", 0.91);
  const solver = textCaptchaSolver(ddddocr);
  const solve = (expectedAnswerLength: number) => solver.solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    expectedAnswerLength,
    strategy: { recognizer: "ddddocr" },
  });
  assert.deepEqual(await solve(4), { answer: "1245", confidence: 0.91 });
  assert.deepEqual(await solve(5), { answer: "", confidence: 0 }, "a wrong-length answer yields nothing");
  assert.deepEqual(ddddocr.received.map(([, charset]) => charset), ["digits", "digits"]);
});

test("the OCR solver rejects a non-text challenge kind", async () => {
  await assert.rejects(
    textCaptchaSolver(ddddocrReturning("x", 1)).solve({
      image: fixtureImage,
      challengeKind: "image-selection",
    }),
    /does not support challenge kind image-selection/,
  );
});

test("an empty OCR result yields a zero-confidence answer", async () => {
  const result = await textCaptchaSolver(ddddocrReturning(" -_ ", 0.9)).solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
  });
  assert.deepEqual(result, { answer: "", confidence: 0 });
});

test("a solver without a recognizer fails every text CAPTCHA attempt", async () => {
  await assert.rejects(textCaptchaSolver().solve({
    image: fixtureImage,
    challengeKind: "text-captcha",
    charset: "digits",
    strategy: { recognizer: "ddddocr" },
  }), /no ddddocr recognizer, so it cannot read a text CAPTCHA/);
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
    const result = await textCaptchaSolver(ddddocrReturning("A1B2", 0.93)).solve({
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
