import assert from "node:assert/strict";
import { after, test } from "node:test";
import { calibratedCaptchaSolver, FEIB_CAPTCHA_FAMILY, FIRSTBANK_CAPTCHA_FAMILY, KGIBANK_CAPTCHA_FAMILY, MEGA_CAPTCHA_FAMILY, nextbankAudioCaptchaSolver, OBANK_CAPTCHA_FAMILY, RAKUTEN_CAPTCHA_FAMILY, TAISHIN_CAPTCHA_FAMILY, type PreviewCaptchaFamily } from "./preview-captcha.ts";
import { blankPng, scriptedRecognizer } from "./preview-source-harness.ts";
import { PreviewSourceFailure, type PreviewCaptchaChallenge } from "./source-kit.ts";
import type { SpeechRecognitionEngine } from "../automation/server/audio-captcha-solver.ts";
import { appDdddocrRecognizer } from "../automation/server/ddddocr-worker-recognizer.ts";
import type { PreviewWorkflowContext } from "./workflow.ts";

after(() => appDdddocrRecognizer.close());

function captchaContext() {
  const events: string[] = [];
  const context = {
    event: async (_stage: string, _outcome: string, code: string) => { events.push(code); },
    signalEvent: async (signal: string) => { events.push(signal); },
  } as unknown as PreviewWorkflowContext;
  return { context, events };
}

function solve(family: PreviewCaptchaFamily, challenge: PreviewCaptchaChallenge, results: readonly { text: string; confidence: number }[] = []) {
  const recognizer = scriptedRecognizer(results);
  const { context, events } = captchaContext();
  return { recognizer, events, answer: calibratedCaptchaSolver(family, recognizer)(context, challenge) };
}

const mega = (overrides: Partial<PreviewCaptchaChallenge> = {}): PreviewCaptchaChallenge =>
  ({ image: blankPng(100, 49), charset: "digits", expectedLength: 5, ...overrides });
const taishin = (overrides: Partial<PreviewCaptchaChallenge> = {}): PreviewCaptchaChallenge =>
  ({ image: blankPng(120, 36), charset: "digits", expectedLength: 6, ...overrides });

const CALIBRATED = [
  [TAISHIN_CAPTCHA_FAMILY, { width: 120, height: 36 }, "digits", 6, 0.9],
  [MEGA_CAPTCHA_FAMILY, { width: 100, height: 49 }, "digits", 5, 0.85],
  [RAKUTEN_CAPTCHA_FAMILY, { width: 152, height: 60 }, "alphanumeric", 4, 0.65],
  [KGIBANK_CAPTCHA_FAMILY, { width: 98, height: 25 }, "digits", 6, 0.99],
  [FEIB_CAPTCHA_FAMILY, { width: 100, height: 30 }, "digits", 6, 0.99],
  [OBANK_CAPTCHA_FAMILY, { width: 152, height: 60 }, "alphanumeric", 4, 0.99],
  [FIRSTBANK_CAPTCHA_FAMILY, { width: 67, height: 29 }, "alphanumeric", 4, 0.7],
] as const;

test("each preview family runs one ddddocr attempt, confidence only, at its calibrated threshold", () => {
  for (const [family, geometry, charset, length, threshold] of CALIBRATED) {
    assert.deepEqual({
      geometry: family.geometry,
      charset: family.charset,
      expectedAnswerLength: family.expectedAnswerLength,
      answerPattern: family.answerPattern.source,
      ocrAttemptPlan: family.ocrAttemptPlan,
      solveAcceptancePolicy: family.solveAcceptancePolicy,
      solverConfidenceThreshold: family.solverConfidenceThreshold,
    }, {
      geometry,
      charset,
      expectedAnswerLength: length,
      answerPattern: charset === "digits" ? `^\\d{${length}}$` : `^[0-9A-Z]{${length}}$`,
      ocrAttemptPlan: [{ recognizer: "ddddocr" }],
      solveAcceptancePolicy: { mode: "confidence-only" },
      solverConfidenceThreshold: threshold,
    }, family.name);
  }
});

test("each preview family submits an answer at its threshold and nothing just below it", async () => {
  for (const [family, geometry, charset, length, threshold] of CALIBRATED) {
    const challenge: PreviewCaptchaChallenge = { image: blankPng(geometry.width, geometry.height), charset, expectedLength: length };
    const answer = (charset === "digits" ? "135792" : "A1B2C3").slice(0, length);
    const accepted = solve(family, challenge, [{ text: answer, confidence: threshold }]);
    assert.equal(await accepted.answer, answer, family.name);
    assert.deepEqual(accepted.recognizer.calls, [{ image: challenge.image, charset }], `${family.name} reads the captured image once`);
    assert.equal(await solve(family, challenge, [{ text: answer, confidence: threshold - 0.001 }]).answer, null, family.name);
  }
});

test("the default solver runs a family's plan on the App's ddddocr worker", async () => {
  const { context } = captchaContext();
  const answer = await calibratedCaptchaSolver(MEGA_CAPTCHA_FAMILY)(context, mega());
  assert.ok(answer === null || MEGA_CAPTCHA_FAMILY.answerPattern.test(answer));
});

test("a capture outside the family is refused as unsupported before any recognition runs", async () => {
  const cases: Record<string, readonly [PreviewCaptchaFamily, PreviewCaptchaChallenge]> = {
    "Mega at another width": [MEGA_CAPTCHA_FAMILY, mega({ image: blankPng(101, 49) })],
    "Mega at Taishin's size": [MEGA_CAPTCHA_FAMILY, mega({ image: blankPng(120, 36) })],
    "Mega with a six-digit answer": [MEGA_CAPTCHA_FAMILY, mega({ expectedLength: 6 })],
    "Mega with letters": [MEGA_CAPTCHA_FAMILY, mega({ charset: "alphanumeric" })],
    "Mega as undecoded JPEG": [MEGA_CAPTCHA_FAMILY, mega({ image: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]) })],
    "Taishin at another height": [TAISHIN_CAPTCHA_FAMILY, taishin({ image: blankPng(120, 40) })],
    "Taishin with a page that declares four digits": [TAISHIN_CAPTCHA_FAMILY, taishin({ expectedLength: 4 })],
    "Rakuten at another width": [RAKUTEN_CAPTCHA_FAMILY, { image: blankPng(151, 60), charset: "alphanumeric", expectedLength: 4 }],
    "Rakuten with another length": [RAKUTEN_CAPTCHA_FAMILY, { image: blankPng(152, 60), charset: "alphanumeric", expectedLength: 5 }],
    "Rakuten with digits-only charset": [RAKUTEN_CAPTCHA_FAMILY, { image: blankPng(152, 60), charset: "digits", expectedLength: 4 }],
    "KGI at another width": [KGIBANK_CAPTCHA_FAMILY, { image: blankPng(99, 25), charset: "digits", expectedLength: 6 }],
    "KGI with another length": [KGIBANK_CAPTCHA_FAMILY, { image: blankPng(98, 25), charset: "digits", expectedLength: 4 }],
    "KGI with letters": [KGIBANK_CAPTCHA_FAMILY, { image: blankPng(98, 25), charset: "alphanumeric", expectedLength: 6 }],
    "FEIB at another size": [FEIB_CAPTCHA_FAMILY, { image: blankPng(100, 31), charset: "digits", expectedLength: 6 }],
    "First Bank at another size": [FIRSTBANK_CAPTCHA_FAMILY, { image: blankPng(68, 29), charset: "alphanumeric", expectedLength: 4 }],
    "First Bank with another length": [FIRSTBANK_CAPTCHA_FAMILY, { image: blankPng(67, 29), charset: "alphanumeric", expectedLength: 5 }],
    "First Bank with digits only": [FIRSTBANK_CAPTCHA_FAMILY, { image: blankPng(67, 29), charset: "digits", expectedLength: 4 }],
    "O-Bank at another size": [OBANK_CAPTCHA_FAMILY, { image: blankPng(152, 61), charset: "alphanumeric", expectedLength: 4 }],
    "O-Bank with another length": [OBANK_CAPTCHA_FAMILY, { image: blankPng(152, 60), charset: "alphanumeric", expectedLength: 5 }],
    "O-Bank with digits only": [OBANK_CAPTCHA_FAMILY, { image: blankPng(152, 60), charset: "digits", expectedLength: 4 }],
  };
  for (const [name, [family, challenge]] of Object.entries(cases)) {
    const { recognizer, events, answer } = solve(family, challenge);
    await assert.rejects(answer, (error) => error instanceof PreviewSourceFailure && error.reason === "verification-unsupported", name);
    assert.deepEqual(events, ["solver-challenge-unsupported"], name);
    assert.equal(recognizer.calls.length, 0, `${name} runs no recognition`);
  }
});

test("an answer of the wrong length or with letters is not accepted at full confidence", async () => {
  for (const text of ["1234", "123456", "ABCDE"]) {
    assert.equal(await solve(MEGA_CAPTCHA_FAMILY, mega(), [{ text, confidence: 1 }]).answer, null, text);
  }
});

test("a Taishin page without a declared length still needs six digits", async () => {
  assert.equal(await solve(TAISHIN_CAPTCHA_FAMILY, taishin({ expectedLength: undefined }), [
    { text: "1234567", confidence: 1 },
  ]).answer, null);
});

function scriptedSpeechEngine(texts: readonly string[]): SpeechRecognitionEngine {
  let index = 0;
  return {
    async transcribe() {
      const text = texts[index] ?? texts[texts.length - 1] ?? "";
      index += 1;
      return { text };
    },
  };
}

const audioChallenge = (expectedLength = 5): PreviewCaptchaChallenge =>
  ({ audio: [Buffer.from("clip-1"), Buffer.from("clip-2"), Buffer.from("clip-3"), Buffer.from("clip-4"), Buffer.from("clip-5")], expectedLength });

function audioContext(): PreviewWorkflowContext & { events: string[] } {
  const events: string[] = [];
  const context = {
    event: async (_stage: string, _outcome: string, code: string) => { events.push(code); },
    signalEvent: async (signal: string) => { events.push(signal); },
  } as unknown as PreviewWorkflowContext & { events: string[] };
  context.events = events;
  return context;
}

test("the NextBank audio solver maps each spoken clip to one digit", async () => {
  const answer = await nextbankAudioCaptchaSolver(scriptedSpeechEngine(["一", "二", "三", "四", "五"]))(audioContext(), audioChallenge());
  assert.equal(answer, "12345");
});

test("the NextBank audio solver recovers the digit 二 from the 嗯 confusion", async () => {
  const answer = await nextbankAudioCaptchaSolver(scriptedSpeechEngine(["八", "嗯", "四", "八", "九"]))(audioContext(), audioChallenge());
  assert.equal(answer, "82489");
});

test("a clip that does not map to exactly one digit is not accepted", async () => {
  const answer = await nextbankAudioCaptchaSolver(scriptedSpeechEngine(["一", "二", "三", "四 五"]))(audioContext(), audioChallenge());
  assert.equal(answer, null, "one clip speaking two digits fails closed");
});

test("an empty clip transcription is not accepted", async () => {
  const answer = await nextbankAudioCaptchaSolver(scriptedSpeechEngine(["一", "二", "三", "四", ""]))(audioContext(), audioChallenge());
  assert.equal(answer, null);
});

test("the NextBank audio solver refuses an image challenge as unsupported", async () => {
  const context = audioContext();
  const challenge: PreviewCaptchaChallenge = { image: blankPng(302, 96), charset: "digits", expectedLength: 5 };
  await assert.rejects(
    nextbankAudioCaptchaSolver(scriptedSpeechEngine(["一", "二", "三", "四", "五"]))(context, challenge),
    (error) => error instanceof PreviewSourceFailure && error.reason === "verification-unsupported",
  );
  assert.deepEqual(context.events, ["solver-challenge-unsupported"]);
});
