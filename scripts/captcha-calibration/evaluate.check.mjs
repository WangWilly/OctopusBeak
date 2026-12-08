import assert from "node:assert/strict";
import test from "node:test";
import { CALIBRATION_BANK_SPECS } from "./banks.ts";
import {
  chooseConfiguration,
  configurations,
  evaluateCorpus,
  formatEvaluation,
  THRESHOLDS,
  wilsonUpperBound,
} from "./evaluate.ts";
import { STRATEGY_GRID } from "./strategies.ts";

const [DDDDOCR] = STRATEGY_GRID;
const mega = CALIBRATION_BANK_SPECS.mega;
const RETIRED_CANDIDATES = [
  { strategy: "pre=none|psm=single-line", answer: "54321", confidence: 0.99 },
  { strategy: "rec=ddddocr-common-old", answer: "54321", confidence: 0.99 },
];

test("the grid is the ddddocr model alone", () => {
  assert.deepEqual(STRATEGY_GRID, [{ label: "rec=ddddocr", strategy: { recognizer: "ddddocr" } }]);
  assert.deepEqual(configurations().map(({ strategy, threshold }) => [strategy.label, threshold]),
    THRESHOLDS.map((threshold) => ["rec=ddddocr", threshold]), "one confidence-only configuration per threshold");
});

test("evaluate ignores cached candidates of retired strategies and prints a ddddocr declaration", async () => {
  const captures = Array.from({ length: 30 }, (_, index) => ({ id: `d-${index}`, width: 100, height: 49 }));
  const labels = { version: 1, bank: "mega", entries: Object.fromEntries(captures.map(({ id }) => [id, {
    confirmed: { answer: "12345", at: "user" },
    suggested: { at: "ocr", answer: "", agreementCount: 0, candidates: [
      ...RETIRED_CANDIDATES,
      { strategy: "rec=ddddocr", answer: "12345", confidence: 0.9 },
    ] },
  }])) };
  const evaluation = await evaluateCorpus(mega, captures, labels);
  const { recommendation } = evaluation;
  assert.equal(recommendation.status, "recommended");
  assert.deepEqual(recommendation.result.configuration, { strategy: "rec=ddddocr", threshold: 0.9 });
  assert.match(recommendation.declaration, /ocrAttemptPlan: \[\n    \{ recognizer: "ddddocr" \},\n  \],/u);
  assert.doesNotMatch(recommendation.declaration, /imagePreprocessing|undefined/u);
  assert.deepEqual(evaluation.singleStrategyAccuracy.map(({ strategy, correct }) => [strategy, correct]), [["rec=ddddocr", 30]]);
  assert.match(formatEvaluation(evaluation), /\{ recognizer: "ddddocr" \}/u);
});

test("a suggestion holding only retired candidates counts as missing", async () => {
  const captures = [{ id: "old", width: 100, height: 49 }, { id: "new", width: 100, height: 49 }];
  const labels = { version: 1, bank: "mega", entries: {
    old: { confirmed: { answer: "12345", at: "user" }, suggested: { at: "ocr", answer: "54321", agreementCount: 2, candidates: RETIRED_CANDIDATES } },
    new: { confirmed: { answer: "12345", at: "user" }, suggested: { at: "ocr", answer: "12345", agreementCount: 1, candidates: [
      { strategy: "rec=ddddocr", answer: "12345", confidence: 0.9 },
    ] } },
  } };
  const evaluation = await evaluateCorpus(mega, captures, labels);
  assert.equal(evaluation.missingSuggestions, 1);
  assert.equal(evaluation.confirmed, 1);
});

function corpus(rows) {
  const captures = [];
  const entries = {};
  rows.forEach(([truth, [answer, confidence]], index) => {
    const id = `capture-${index}`;
    captures.push({ id, file: `images/${id}.png`, capturedAt: "t", width: 100, height: 30, sourceMediaType: "image/png", method: "preview-source" });
    entries[id] = {
      suggested: { at: "t", answer: "", agreementCount: 0, candidates: [{ strategy: DDDDOCR.label, answer, confidence }] },
      confirmed: truth === null ? { unreadable: true, at: "t" } : { answer: truth, at: "t" },
    };
  });
  return { captures, labels: { version: 1, bank: "mega", entries } };
}

const SMALL = [
  ["11111", ["11111", 0.9]],
  ["33333", ["33333", 0.7]],
  [null, ["55555", 0.99]],
  ["66666", ["6666", 0.99]],
];

test("coverage, false-accept rate, and accuracy follow the production solver per threshold", async () => {
  const { captures, labels } = corpus(SMALL);
  const evaluation = await evaluateCorpus(mega, captures, labels);

  const pick = (threshold) => {
    const { accepted, correct, wrong, coverage, falseAcceptRate, wrongPerTotal, accuracyWhenAccepted } = evaluation.results
      .find(({ configuration }) => configuration.threshold === threshold);
    return { accepted, correct, wrong, coverage, falseAcceptRate, wrongPerTotal, accuracyWhenAccepted };
  };
  assert.deepEqual(pick(0.5), { accepted: 3, correct: 2, wrong: 1, coverage: 0.75, falseAcceptRate: 1 / 3, wrongPerTotal: 0.25, accuracyWhenAccepted: 2 / 3 });
  assert.deepEqual(pick(0.75), { accepted: 2, correct: 1, wrong: 1, coverage: 0.5, falseAcceptRate: 0.5, wrongPerTotal: 0.25, accuracyWhenAccepted: 0.5 });
  assert.deepEqual(pick(0.95), { accepted: 1, correct: 0, wrong: 1, coverage: 0.25, falseAcceptRate: 1, wrongPerTotal: 0.25, accuracyWhenAccepted: 0 });

  assert.deepEqual(evaluation.singleStrategyAccuracy, [{ strategy: "rec=ddddocr", correct: 2, accuracy: 0.5 }]);
  assert.deepEqual(evaluation.expectedAnswerLength, { value: 5, basis: "source" });
  assert.deepEqual(evaluation.geometry, { "100x30": 4 });
  assert.deepEqual(evaluation.answerLengths, { 5: 3 });
  assert.deepEqual(evaluation.characterClasses, ["digits"]);
  assert.equal(evaluation.unreadable, 1);
  assert.equal(evaluation.recommendation.status, "refused");
  assert.match(evaluation.recommendation.reason, /Only 4 confirmed labels/u);
});

function recommendationRows() {
  const rows = [];
  for (let index = 0; index < 30; index += 1) rows.push([String(10000 + index), [String(10000 + index), 0.96]]);
  for (let index = 0; index < 8; index += 1) rows.push([String(20000 + index), [String(20000 + index), 0.7]]);
  rows.push([null, ["12121", 0.6]]);
  rows.push([null, ["34343", 0.6]]);
  return rows;
}

test("the recommendation maximizes coverage under 2% false accepts, then takes the higher threshold", async () => {
  const { captures, labels } = corpus(recommendationRows());
  const evaluation = await evaluateCorpus(mega, captures, labels);
  const { recommendation } = evaluation;

  assert.equal(recommendation.status, "recommended");
  assert.deepEqual(recommendation.result.configuration, { strategy: "rec=ddddocr", threshold: 0.7 }, "0.65 covers as much, and 0.6 accepts both unreadable images");
  assert.deepEqual([recommendation.result.accepted, recommendation.result.wrong], [38, 0]);
  assert.ok(Math.abs(recommendation.falseAcceptUpperBound - 0.0918) < 0.0005);
  assert.match(recommendation.declaration, /solveAcceptancePolicy: \{ mode: "confidence-only" \},/u);
  assert.match(recommendation.declaration, /solverConfidenceThreshold: 0\.7,/u);
  assert.match(recommendation.declaration, /expectedAnswerLength: 5,/u);
  assert.ok(recommendation.declaration.includes("geometry: { width: 100, height: 30 }"));
  assert.ok(recommendation.declaration.includes("answerPattern: /^\\d{5}$/u"));
  assert.match(recommendation.familySentence, /^\*\*Mega Bank login CAPTCHA\*\*: .*100-by-30-pixel image whose answer is exactly five decimal digits/u);
  assert.match(recommendation.familySentence, /requires confidence at or above 0\.7 from one declared strategy/u);
  assert.match(formatEvaluation(evaluation), /Wilson 95% upper bound of the false-accept rate: 9\.2%/u);
});

test("the recommendation refuses when nothing stays under 2% false accepts", async () => {
  const rows = recommendationRows().map(([truth, candidate]) => [truth, truth === null ? candidate : ["77777", 0.99]]);
  const { captures, labels } = corpus(rows);
  const { recommendation } = await evaluateCorpus(mega, captures, labels);
  assert.equal(recommendation.status, "refused");
  assert.match(recommendation.reason, /No configuration accepts at least 20 challenges/u);
});

test("the recommendation needs enough confirmed labels and accepted samples", () => {
  const result = (accepted, wrong, total) => ({
    configuration: { strategy: DDDDOCR.label, threshold: 0.9 },
    total,
    accepted,
    correct: accepted - wrong,
    wrong,
    coverage: accepted / total,
    falseAcceptRate: wrong / accepted,
    wrongPerTotal: wrong / total,
    accuracyWhenAccepted: (accepted - wrong) / accepted,
  });
  assert.match(chooseConfiguration([result(29, 0, 29)], 29), /Only 29 confirmed labels/u);
  assert.match(chooseConfiguration([result(19, 0, 40)], 40), /No configuration/u);
  const fifty = result(50, 1, 60);
  assert.equal(chooseConfiguration([result(19, 0, 40), fifty, result(55, 2, 60)], 60), fifty, "2/55 is above 2%; 1/50 is exactly 2%");
});

test("the Wilson upper bound matches the closed form", () => {
  assert.equal(wilsonUpperBound(0, 0), 1);
  assert.ok(Math.abs(wilsonUpperBound(1, 50) - 0.1050) < 0.0005);
});
