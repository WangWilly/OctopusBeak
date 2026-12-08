import assert from "node:assert/strict";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { constantLogitsOnnxModel } from "../../src/lib/automation/server/ddddocr-check-support.ts";
import { createDdddocrRecognizer, ddddocrModelFiles } from "../../src/lib/automation/server/ddddocr-recognition.ts";
import { CALIBRATION_BANK_SPECS } from "./banks.ts";
import { DDDDOCR_MODEL_DIRECTORY, prelabelCorpus, suggestAnswer } from "./prelabel.ts";
import { temporaryCorpus } from "./check-fixtures.mjs";

const noTesseract = { recognize: async () => assert.fail("no grid strategy runs Tesseract") };

/** A synthetic ddddocr model, laid out like the repository's, that always reads `answer`. */
async function syntheticDdddocrModel(answer) {
  const directory = await mkdtemp(join(tmpdir(), "captcha-calibration-ddddocr-"));
  const charset = ["", "1", "2", "3", "4", "5"];
  const frames = [...answer].flatMap((character) => [character, ""]);
  const logits = frames.map((entry) => charset.map((candidate) => candidate === entry ? 2 : 0));
  const files = ddddocrModelFiles(directory);
  await writeFile(files.modelPath, constantLogitsOnnxModel("pixels", logits));
  await writeFile(files.charsetPath, JSON.stringify(charset));
  return directory;
}

function scriptedDdddocr(text, confidence) {
  const calls = [];
  return {
    calls,
    async recognize(_image, charset) {
      calls.push(charset);
      return { text, confidence, characterConfidences: [] };
    },
  };
}

test("prelabel records the ddddocr candidate and keeps confirmed labels", async () => {
  const confirmed = { answer: "54321", at: "2026-10-01T00:00:00.000Z" };
  const directory = await temporaryCorpus(["one", "two"], {
    version: 1,
    bank: "mega",
    entries: { one: { suggested: { at: "old", answer: "00000", candidates: [], agreementCount: 0 }, confirmed } },
  });
  const ddddocr = scriptedDdddocr("12 345", 0.6);
  const run = () => prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.mega, engine: noTesseract, ddddocr, now: () => "2026-10-15T00:00:00.000Z" });

  assert.deepEqual(await run(), { labelled: 2 });
  await run();

  assert.deepEqual(ddddocr.calls, ["digits", "digits", "digits", "digits"]);
  const labels = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.deepEqual(labels.entries.one.confirmed, confirmed);
  assert.equal(labels.entries.two.confirmed, undefined);
  for (const id of ["one", "two"]) {
    assert.deepEqual(labels.entries[id].suggested, {
      at: "2026-10-15T00:00:00.000Z",
      answer: "12345",
      agreementCount: 1,
      candidates: [{ strategy: "rec=ddddocr", answer: "12345", confidence: 0.6 }],
    });
  }
});

test("a prelabel rerun adds the ddddocr candidate to existing entries and keeps every confirmed label", async () => {
  const confirmed = { answer: "54321", at: "user-confirmed" };
  const unreadable = { unreadable: true, at: "user-unreadable" };
  const tesseract = { strategy: "pre=none|psm=single-line", answer: "00000", confidence: 0.2 };
  const retired = { strategy: "rec=ddddocr-common-old", answer: "11111", confidence: 0.7 };
  const directory = await temporaryCorpus(["one", "two", "three"], {
    version: 1,
    bank: "mega",
    entries: {
      one: { confirmed, suggested: { at: "old", answer: "00000", agreementCount: 1, candidates: [
        tesseract,
        retired,
      ] } },
      two: { confirmed: unreadable },
    },
  });
  const model = await syntheticDdddocrModel("12345");
  // The synthetic files are not the shipped ones, so they load without the shipped digests.
  const ddddocr = createDdddocrRecognizer({ ...ddddocrModelFiles(model), sha256: undefined });
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.mega, engine: noTesseract, ddddocr });

  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.deepEqual(entries.one.confirmed, confirmed);
  assert.deepEqual(entries.two.confirmed, unreadable);
  assert.equal(entries.three.confirmed, undefined);
  for (const id of ["one", "two", "three"]) {
    const candidates = entries[id].suggested.candidates.filter(({ strategy }) => strategy === "rec=ddddocr");
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].answer, "12345");
    assert.ok(candidates[0].confidence > 0.5);
  }
  assert.deepEqual(entries.one.suggested.candidates.slice(1), [tesseract, retired], "retired strategies' cached candidates stay");
});

test("the ddddocr model and charset come from the repository", async () => {
  const files = ddddocrModelFiles(DDDDOCR_MODEL_DIRECTORY);
  assert.deepEqual({ modelPath: files.modelPath, charsetPath: files.charsetPath }, {
    modelPath: join(DDDDOCR_MODEL_DIRECTORY, "common-alnum-fp16.onnx"),
    charsetPath: join(DDDDOCR_MODEL_DIRECTORY, "common-alnum.charset.json"),
  });
  assert.match(`${files.sha256.model} ${files.sha256.charset}`, /^[0-9a-f]{64} [0-9a-f]{64}$/, "both files are pinned");
  await access(files.modelPath);
  await access(files.charsetPath);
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
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.rakuten, engine: noTesseract, ddddocr: scriptedDdddocr("ABCDE", 0.99) });
  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.equal(entries.one.suggested.answer, "");
  assert.deepEqual(entries.one.suggested.candidates, [{ strategy: "rec=ddddocr", answer: "ABCDE", confidence: 0.99 }]);
  assert.deepEqual(entries.one.confirmed, confirmed);
  assert.deepEqual(suggestAnswer([{ strategy: "a", answer: "ABCDE", confidence: 1 }], 4), { answer: "", agreementCount: 0 });
});

test("a bank length hint does not filter suggestions", async () => {
  const directory = await temporaryCorpus(["one"], { version: 1, bank: "taishin", entries: {} });
  await prelabelCorpus({ corpusDirectory: directory, bank: CALIBRATION_BANK_SPECS.taishin,
    engine: noTesseract, ddddocr: scriptedDdddocr("12345", 0.9) });
  const { entries } = JSON.parse(await readFile(join(directory, "labels.json"), "utf8"));
  assert.equal(entries.one.suggested.answer, "12345");
});

