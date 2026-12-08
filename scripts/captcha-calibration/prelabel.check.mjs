import assert from "node:assert/strict";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { constantLogitsOnnxModel } from "../../src/lib/automation/server/ddddocr-check-support.ts";
import { createDdddocrRecognizer, ddddocrModelFiles } from "../../src/lib/automation/server/ddddocr-recognition.ts";
import { CALIBRATION_BANK_SPECS } from "./banks.ts";
import { DDDDOCR_MODEL_DIRECTORY, ddddocrRecognizers, prelabelCorpus, suggestAnswer } from "./prelabel.ts";
import { STRATEGY_GRID } from "./strategies.ts";
import { temporaryCorpus } from "./check-fixtures.mjs";

const blankRecognizer = { recognize: async () => ({ text: "", confidence: 0, characterConfidences: [] }) };
const blankDdddocr = { common: blankRecognizer, "common-old": blankRecognizer };

const TESSERACT_STRATEGIES = STRATEGY_GRID.filter(({ strategy }) => strategy.recognizer === undefined);

/** Synthetic ddddocr models, laid out like the repository's, that always read `answers[model]`. */
async function syntheticDdddocrModels(answers) {
  const directory = await mkdtemp(join(tmpdir(), "captcha-calibration-ddddocr-"));
  const charset = ["", "1", "2", "3", "4", "5"];
  for (const [model, answer] of Object.entries(answers)) {
    const frames = [...answer].flatMap((character) => [character, ""]);
    const logits = frames.map((entry) => charset.map((candidate) => candidate === entry ? 2 : 0));
    const files = ddddocrModelFiles(directory, model);
    await writeFile(files.modelPath, constantLogitsOnnxModel("pixels", logits));
    await writeFile(files.charsetPath, JSON.stringify(charset));
  }
  return directory;
}

function fakeEngine() {
  const calls = [];
  return {
    calls,
    async recognize(_image, charset, preprocessing, psm) {
      calls.push(`${charset}|${preprocessing?.[0] ?? "none"}|${psm}`);
      if (psm === "raw-line") return { text: "", confidence: 0.4 };
      if (preprocessing?.[0] === "mask-bottom-interference-band") return { text: "99999", confidence: 0.99 };
      return { text: "12 345", confidence: 0.6 };
    },
  };
}

test("prelabel records every grid strategy and keeps confirmed labels", async () => {
  const confirmed = { answer: "54321", at: "2026-10-01T00:00:00.000Z" };
  const directory = await temporaryCorpus(["one", "two"], {
    version: 1,
    bank: "mega",
    entries: { one: { suggested: { at: "old", answer: "00000", candidates: [], agreementCount: 0 }, confirmed } },
  });
  const engine = fakeEngine();
  const run = () => prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.mega, engine, ddddocr: blankDdddocr, now: () => "2026-10-15T00:00:00.000Z" });

  assert.deepEqual(await run(), { labelled: 2 });
  await run();

  assert.equal(STRATEGY_GRID.length, 36);
  assert.equal(TESSERACT_STRATEGIES.length, 34);
  assert.equal(new Set(engine.calls).size, 34, "each Tesseract strategy reaches the engine, and no ddddocr strategy does");
  assert.equal(engine.calls.length, 34 * 2 * 2);
  assert.ok(engine.calls.every((call) => call.startsWith("digits|")));
  const labels = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.deepEqual(labels.entries.one.confirmed, confirmed);
  assert.equal(labels.entries.two.confirmed, undefined);
  for (const id of ["one", "two"]) {
    const { suggested } = labels.entries[id];
    assert.equal(suggested.at, "2026-10-15T00:00:00.000Z");
    assert.deepEqual(suggested.candidates.map(({ strategy }) => strategy), STRATEGY_GRID.map(({ label }) => label));
    assert.deepEqual(suggested.candidates.find(({ strategy }) => strategy === "pre=none|psm=raw-line"), { strategy: "pre=none|psm=raw-line", answer: "", confidence: 0 });
    assert.deepEqual(suggested.candidates.find(({ strategy }) => strategy === "pre=mask-bottom-interference-band|psm=single-word"), { strategy: "pre=mask-bottom-interference-band|psm=single-word", answer: "99999", confidence: 0.99 });
    assert.equal(suggested.answer, "99999");
    assert.equal(suggested.agreementCount, 2);
  }
});

test("a prelabel rerun adds each ddddocr model's candidate to existing entries and keeps every confirmed label", async () => {
  const confirmed = { answer: "54321", at: "user-confirmed" };
  const unreadable = { unreadable: true, at: "user-unreadable" };
  const retired = { strategy: "pre=retired|psm=single-line", answer: "11111", confidence: 0.7 };
  const directory = await temporaryCorpus(["one", "two", "three"], {
    version: 1,
    bank: "mega",
    entries: {
      one: { confirmed, suggested: { at: "old", answer: "00000", agreementCount: 1, candidates: [
        { strategy: "pre=none|psm=single-line", answer: "00000", confidence: 0.2 },
        retired,
      ] } },
      two: { confirmed: unreadable },
    },
  });
  const models = await syntheticDdddocrModels({ common: "12345", "common-old": "54321" });
  // The synthetic files are not the shipped ones, so they load without the shipped digests.
  const ddddocr = Object.fromEntries(["common", "common-old"].map((model) =>
    [model, createDdddocrRecognizer({ ...ddddocrModelFiles(models, model), sha256: undefined })]));
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.mega, engine: fakeEngine(), ddddocr });

  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.deepEqual(entries.one.confirmed, confirmed);
  assert.deepEqual(entries.two.confirmed, unreadable);
  assert.equal(entries.three.confirmed, undefined);
  for (const id of ["one", "two", "three"]) {
    const candidates = new Map(entries[id].suggested.candidates.map((candidate) => [candidate.strategy, candidate]));
    assert.equal(candidates.get("rec=ddddocr-common").answer, "12345");
    assert.equal(candidates.get("rec=ddddocr-common-old").answer, "54321");
    assert.ok(candidates.get("rec=ddddocr-common").confidence > 0.5);
    assert.equal(candidates.get("pre=none|psm=single-line").answer, "12345");
    for (const { label } of STRATEGY_GRID) {
      assert.equal(entries[id].suggested.candidates.filter(({ strategy }) => strategy === label).length, 1, `${label} has one candidate`);
    }
  }
  assert.deepEqual(entries.one.suggested.candidates.at(-1), retired, "a cached candidate outside the grid stays");
});

test("each ddddocr model reads its own file and charset from the repository", async () => {
  for (const [model, stem] of [["common", "common"], ["common-old", "common_old"]]) {
    const files = ddddocrModelFiles(DDDDOCR_MODEL_DIRECTORY, model);
    assert.deepEqual({ modelPath: files.modelPath, charsetPath: files.charsetPath }, {
      modelPath: join(DDDDOCR_MODEL_DIRECTORY, `${stem}.onnx`),
      charsetPath: join(DDDDOCR_MODEL_DIRECTORY, `${stem}.charset.json`),
    });
    assert.match(`${files.sha256.model} ${files.sha256.charset}`, /^[0-9a-f]{64} [0-9a-f]{64}$/, "both files are pinned");
    await access(files.modelPath);
    await access(files.charsetPath);
  }
});

test("the suggested answer is the most confident one, ties broken by agreement", () => {
  const candidate = (strategy, answer, confidence) => ({ strategy, answer, confidence });
  assert.deepEqual(suggestAnswer([candidate("a", "11", 0.9), candidate("b", "22", 0.5), candidate("c", "22", 0.4)]), { answer: "11", agreementCount: 1 });
  assert.deepEqual(suggestAnswer([candidate("a", "11", 0.5), candidate("b", "22", 0.9)]), { answer: "22", agreementCount: 1 });
  assert.deepEqual(suggestAnswer([candidate("a", "11", 0.9), candidate("b", "22", 0.9)]), { answer: "11", agreementCount: 1 });
  assert.deepEqual(suggestAnswer([candidate("a", "", 0)]), { answer: "", agreementCount: 0 });
});

test("a source-declared length filters suggestions without discarding OCR candidates or confirmations", async () => {
  const confirmed = { answer: "AB12", at: "user-confirmed" };
  const directory = await temporaryCorpus(["one"], { version: 1, bank: "rakuten", entries: { one: { confirmed } } });
  const engine = { recognize: async (_image, _charset, _pre, psm) => psm === "single-line"
    ? { text: "ABCDE", confidence: 0.99 }
    : { text: "AB12", confidence: 0.8 } };
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.rakuten, engine, ddddocr: blankDdddocr });
  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.equal(entries.one.suggested.answer, "AB12");
  assert.ok(entries.one.suggested.candidates.some(({ answer }) => answer === "ABCDE"));
  assert.deepEqual(entries.one.confirmed, confirmed);
  assert.deepEqual(suggestAnswer([{ strategy: "a", answer: "ABCDE", confidence: 1 }], 4), { answer: "", agreementCount: 0 });
});

test("a bank length hint does not filter suggestions", async () => {
  const directory = await temporaryCorpus(["one"], { version: 1, bank: "taishin", entries: {} });
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.taishin,
    engine: { recognize: async () => ({ text: "12345", confidence: 0.9 }) }, ddddocr: blankDdddocr });
  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.equal(entries.one.suggested.answer, "12345");
});

test("the calibration recognizers load each model's own pinned files", () => {
  const loaded = [];
  const recognizers = ddddocrRecognizers("/models", (files) => { loaded.push(files); return { files }; });
  assert.deepEqual(Object.keys(recognizers), ["common", "common-old"]);
  for (const model of ["common", "common-old"]) {
    assert.deepEqual(recognizers[model].files, ddddocrModelFiles("/models", model), `${model} loads its own files and digests`);
  }
  assert.notDeepEqual(loaded[0], loaded[1]);
});
