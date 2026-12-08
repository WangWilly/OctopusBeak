import assert from "node:assert/strict";
import test from "node:test";
import { blockDigitsPng } from "./ddddocr-check-support.ts";
import { localVerificationSolver } from "./local-verification-solver.ts";
import { appVerificationSolver } from "./verification-routing.ts";
import type { DdddocrRecognizer } from "./ddddocr-recognition.ts";
import type { VisionSelectionEngine } from "./image-selection-solver.ts";
import type { SpeechRecognitionEngine } from "./audio-captcha-solver.ts";

const image = Buffer.from("challenge-image");
const audio = Buffer.from("challenge-audio");

const ddddocr: DdddocrRecognizer = {
  async recognize() {
    return { text: "A1B2", confidence: 0.8, characterConfidences: [] };
  },
};

const visionEngine: VisionSelectionEngine = {
  async select({ prompt }) {
    assert.equal(prompt, "traffic lights");
    return { selections: [{ x: 1, y: 2 }], confidence: 0.9 };
  },
};

const audioEngine: SpeechRecognitionEngine = {
  async transcribe(received) {
    assert.equal(received, audio);
    return { text: "开始 播放 一 二 三 四 五 六" };
  },
};

test("the local solver routes text-captcha to the ddddocr recognizer", async () => {
  const solver = localVerificationSolver({ ddddocr });
  assert.deepEqual(
    await solver.solve({ image, challengeKind: "text-captcha" }),
    { answer: "A1B2", confidence: 0.8 },
  );
});

test("a local solver given no ddddocr recognizer fails a text CAPTCHA attempt", async () => {
  await assert.rejects(
    localVerificationSolver().solve({ image, challengeKind: "text-captcha", strategy: { recognizer: "ddddocr" } }),
    /no ddddocr recognizer/,
  );
});

test("the App's solver runs a ddddocr attempt on the shipped model", async () => {
  const result = await appVerificationSolver.solve({
    image: blockDigitsPng("1234"),
    challengeKind: "text-captcha",
    charset: "digits",
    expectedAnswerLength: 4,
    strategy: { recognizer: "ddddocr" },
  });
  assert.equal("answer" in result && result.answer, "1234");
});

test("the local solver routes image-selection to the vision engine", async () => {
  const solver = localVerificationSolver({ visionEngine });
  assert.deepEqual(
    await solver.solve({
      image,
      challengeKind: "image-selection",
      prompt: "traffic lights",
    }),
    { selections: [{ x: 1, y: 2 }], confidence: 0.9 },
  );
});

test("the local solver routes image-selection to the stub vision engine by default", async () => {
  const solver = localVerificationSolver();
  assert.deepEqual(
    await solver.solve({
      image,
      challengeKind: "image-selection",
      prompt: "traffic lights",
    }),
    { selections: [], confidence: 0 },
  );
});

test("the local solver routes audio-captcha to the speech engine", async () => {
  const solver = localVerificationSolver({ audioEngine });
  assert.deepEqual(
    await solver.solve({
      audio,
      challengeKind: "audio-captcha",
      charset: "digits",
      expectedAnswerLength: 6,
    }),
    { answer: "123456", confidence: 1 },
  );
});
