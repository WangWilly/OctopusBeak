import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PNG, type ColorType } from "pngjs";
import { CHALLENGE_CHARACTER_SETS, type ChallengeCharacterSet } from "../human-assistance.ts";
import { constantLogitsOnnxModel } from "./ddddocr-check-support.ts";
import {
  convertToLuminance,
  createDdddocrRecognizer,
  ddddocrModelFiles,
  ddddocrSymbolGroups,
  decodeCaptchaPng,
  decodeConstrained,
  preprocessDdddocrImage,
  resizeLanczos,
  softmaxFrames,
  type FrameProbabilities,
} from "./ddddocr-recognition.ts";

type PillowCase = {
  name: string;
  colorType: ColorType;
  width: number;
  height: number;
  expectedWidth: number;
  luminance: string;
  tensorFloat32LE?: string;
};

/** Expected bytes from ddddocr's `_preprocess_image` on Pillow; the images are the synthetic pattern below. */
const pillowFixture: { source: string; cases: PillowCase[] } = JSON.parse(
  readFileSync(new URL("./ddddocr-recognition.pillow-fixture.json", import.meta.url), "utf8"),
);

const channel = (x: number, y: number, c: number) => ((x * 73 + y * 151 + c * 47) ^ (x * y * 29)) & 255;
const alpha = (x: number, y: number) => [0, 255, (x * 41 + y * 13) & 255][(x + 2 * y) % 3]!;

function syntheticPng(colorType: ColorType, width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  const gray = colorType === 0 || colorType === 4;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) png.data[pixel + c] = channel(x, y, gray ? 0 : c);
      png.data[pixel + 3] = colorType & 4 ? alpha(x, y) : 255;
    }
  }
  return PNG.sync.write(png, { colorType, inputColorType: 6, inputHasAlpha: true });
}

for (const pillowCase of pillowFixture.cases) {
  test(`${pillowCase.name} preprocesses to the bytes Pillow produces`, () => {
    const png = syntheticPng(pillowCase.colorType, pillowCase.width, pillowCase.height);
    const expected = Buffer.from(pillowCase.luminance, "base64");

    const tensor = preprocessDdddocrImage(png);
    assert.deepEqual([tensor.width, tensor.height], [pillowCase.expectedWidth, 64]);
    const luminance = convertToLuminance(resizeLanczos(decodeCaptchaPng(png), tensor.width, 64));
    assert.deepEqual(Buffer.from(luminance), expected);
    assert.deepEqual(tensor.data, Float32Array.from(expected, (value) => value / 255));
    if (pillowCase.tensorFloat32LE) {
      assert.deepEqual(
        Buffer.from(tensor.data.buffer, tensor.data.byteOffset, tensor.data.byteLength),
        Buffer.from(pillowCase.tensorFloat32LE, "base64"),
        "the float32 tensor matches numpy's bytes",
      );
    }
  });
}

function withTransparentColor(png: Buffer, [red, green, blue]: readonly number[]): Buffer {
  const type = Buffer.from("tRNS");
  const data = Buffer.alloc(6);
  [red, green, blue].forEach((value, index) => data.writeUInt16BE(value!, index * 2));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  const afterHeader = 8 + 25;
  return Buffer.concat([png.subarray(0, afterHeader), length, type, data, crc, png.subarray(afterHeader)]);
}

test("an RGB PNG's transparent color is ignored, as Pillow ignores it", () => {
  const rgb = pillowFixture.cases.find((pillowCase) => pillowCase.colorType === 2)!;
  const png = withTransparentColor(syntheticPng(2, rgb.width, rgb.height), [0, 1, 2].map((c) => channel(0, 0, c)));
  assert.equal(PNG.sync.read(png).data[3], 0, "pngjs reads the tRNS color as transparent");
  const tensor = preprocessDdddocrImage(png);
  assert.deepEqual(tensor.data, Float32Array.from(Buffer.from(rgb.luminance, "base64"), (value) => value / 255));
});

test("a PNG Pillow would not open as 8-bit L, LA, RGB, or RGBA is refused", () => {
  const png = new PNG({ width: 3, height: 2 });
  png.data.fill(200);
  const sixteenBit = PNG.sync.write(png, { colorType: 2, inputColorType: 6, inputHasAlpha: true, bitDepth: 16 });
  assert.throws(() => preprocessDdddocrImage(sixteenBit), /color type 2 at depth 16/);
});

const MODEL_CHARSET = ["", "1", "a", "A", "中", "7", "a\u0301", "ab"];

function frames(...rows: Record<string, number>[]): FrameProbabilities {
  const classes = MODEL_CHARSET.length;
  const values = new Float64Array(rows.length * classes);
  rows.forEach((row, frame) => {
    for (const [entry, probability] of Object.entries(row)) {
      const index = entry === "blank" ? 0 : MODEL_CHARSET.indexOf(entry);
      assert.ok(index > 0 || entry === "blank", `${entry} is in the test charset`);
      values[frame * classes + index] = probability;
    }
  });
  return { frames: rows.length, classes, values };
}

const ALPHANUMERIC = ddddocrSymbolGroups(MODEL_CHARSET, "alphanumeric");
const DIGITS = ddddocrSymbolGroups(MODEL_CHARSET, "digits");

test("symbol groups merge letter cases and skip the blank and multi-character entries", () => {
  assert.deepEqual(ALPHANUMERIC, [
    { symbol: "1", indices: [1] },
    { symbol: "7", indices: [5] },
    { symbol: "A", indices: [2, 3] },
  ]);
  assert.deepEqual(DIGITS, [
    { symbol: "1", indices: [1] },
    { symbol: "7", indices: [5] },
  ]);
});

test("blanks and repeats collapse, and a blank between repeats keeps both", () => {
  const recognition = decodeConstrained(
    frames(
      { blank: 1 },
      { "1": 0.75, blank: 0.25 },
      { "1": 0.875, blank: 0.125 },
      { blank: 1 },
      { "1": 0.5, blank: 0.25, "7": 0.25 },
      { "7": 0.625, blank: 0.375 },
      { "7": 1 },
    ),
    DIGITS,
  );
  assert.deepEqual(recognition, { text: "117", confidence: 0.5, characterConfidences: [0.875, 0.5, 1] });
});

test("upper and lower case share one group under alphanumeric", () => {
  const frame = { blank: 0.375, a: 0.25, A: 0.25, "中": 0.125 };
  assert.deepEqual(decodeConstrained(frames(frame), ALPHANUMERIC), {
    text: "A",
    confidence: 0.5 / 0.875,
    characterConfidences: [0.5 / 0.875],
  });
  assert.equal(decodeConstrained(frames(frame), DIGITS).text, "");
});

test("each frame renormalizes over the blank and the allowed groups", () => {
  const recognition = decodeConstrained(frames({ blank: 0.125, "1": 0.25, "中": 0.625 }), DIGITS);
  assert.deepEqual(recognition, { text: "1", confidence: 0.25 / 0.375, characterConfidences: [0.25 / 0.375] });
});

test("a tie between the blank and a symbol reads as blank", () => {
  assert.equal(decodeConstrained(frames({ blank: 0.5, "1": 0.5 }), DIGITS).text, "");
});

test("an all-blank reading is empty with zero confidence", () => {
  assert.deepEqual(decodeConstrained(frames({ blank: 1 }, { blank: 0.75, "中": 0.25 }), ALPHANUMERIC), {
    text: "",
    confidence: 0,
    characterConfidences: [],
  });
});

test("softmax runs per frame and refuses output that does not split into frames", () => {
  const probabilities = softmaxFrames(new Float32Array([0, Math.log(3), 5, 5]), 2);
  assert.equal(probabilities.frames, 2);
  [0.25, 0.75, 0.5, 0.5].forEach((expected, index) => {
    const actual = probabilities.values[index]!;
    assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} is close to ${expected}`);
  });
  assert.throws(() => softmaxFrames(new Float32Array(5), 2), /does not split into frames of 2 classes/);
});

const LOGIT = 10;
const oneHot = (entry: string) => MODEL_CHARSET.map((candidate, index) =>
  (entry === "blank" ? index === 0 : candidate === entry) ? LOGIT : 0);

function modelFiles(directory: string, charset: readonly string[]) {
  const files = { modelPath: join(directory, "model.onnx"), charsetPath: join(directory, "charset.json") };
  const logits = ["blank", "1", "1", "blank", "a", "A", "7", "blank"].map(oneHot);
  writeFileSync(files.modelPath, constantLogitsOnnxModel("pixels", logits));
  writeFileSync(files.charsetPath, JSON.stringify(charset));
  return files;
}

function withDirectory(run: (directory: string) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "octopusbeak-ddddocr-"));
    try {
      await run(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test("the recognizer feeds the session's own input name and decodes its output", withDirectory(async (directory) => {
  const recognizer = createDdddocrRecognizer(modelFiles(directory, MODEL_CHARSET));
  const image = syntheticPng(6, 12, 8);
  const [alphanumeric, digits] = await Promise.all([
    recognizer.recognize(image, "alphanumeric"),
    recognizer.recognize(image, "digits"),
  ]);
  assert.equal(alphanumeric.text, "1A7");
  assert.equal(digits.text, "17");
  for (const recognition of [alphanumeric, digits]) {
    assert.equal(recognition.confidence, Math.min(...recognition.characterConfidences));
    assert.ok(recognition.confidence > 0.99);
  }
}));

test("a charset that does not match the model's classes is refused", withDirectory(async (directory) => {
  const recognizer = createDdddocrRecognizer(modelFiles(directory, MODEL_CHARSET.slice(0, -1)));
  await assert.rejects(recognizer.recognize(syntheticPng(2, 4, 4), "digits"), /8 classes for a charset of 7/);
}));

test("a charset file that is not a JSON array of strings is refused", withDirectory(async (directory) => {
  const files = modelFiles(directory, MODEL_CHARSET);
  writeFileSync(files.charsetPath, JSON.stringify({ charset: MODEL_CHARSET }));
  await assert.rejects(
    createDdddocrRecognizer(files).recognize(syntheticPng(2, 4, 4), "digits"),
    /JSON array of strings/,
  );
}));

test("a failed model load is retried on the next recognition", withDirectory(async (directory) => {
  const files = { modelPath: join(directory, "late.onnx"), charsetPath: modelFiles(directory, MODEL_CHARSET).charsetPath };
  const recognizer = createDdddocrRecognizer(files);
  await assert.rejects(recognizer.recognize(syntheticPng(2, 4, 4), "digits"), { code: "ENOENT" });
  writeFileSync(files.modelPath, readFileSync(join(directory, "model.onnx")));
  assert.equal((await recognizer.recognize(syntheticPng(2, 4, 4), "digits")).text, "17");
}));

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const SHIPPED_MODELS = fileURLToPath(new URL("./models/ddddocr", import.meta.url));

test("files whose digests differ from the declared pairing are refused before a session starts", withDirectory(async (directory) => {
  const files = modelFiles(directory, MODEL_CHARSET);
  const digests = { model: sha256(readFileSync(files.modelPath)), charset: sha256(readFileSync(files.charsetPath)) };
  const image = syntheticPng(2, 4, 4);
  assert.equal((await createDdddocrRecognizer({ ...files, sha256: digests }).recognize(image, "digits")).text, "17");
  await assert.rejects(
    createDdddocrRecognizer({ ...files, sha256: { ...digests, model: "0".repeat(64) } }).recognize(image, "digits"),
    /model\.onnx has SHA-256/,
  );
  await assert.rejects(
    createDdddocrRecognizer({ ...files, sha256: { ...digests, charset: "0".repeat(64) } }).recognize(image, "digits"),
    /charset\.json has SHA-256/,
  );
}));

test("the shipped ddddocr model and charset match their pins", () => {
  const files = ddddocrModelFiles(SHIPPED_MODELS);
  assert.equal(sha256(readFileSync(files.modelPath)), files.sha256!.model, `${files.modelPath} matches its pin`);
  assert.equal(sha256(readFileSync(files.charsetPath)), files.sha256!.charset, `${files.charsetPath} matches its pin`);
});

const ANSWER_SYMBOLS: Record<ChallengeCharacterSet, string> = {
  digits: "0123456789",
  alphanumeric: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ",
};

test("the shipped charset is exactly the blank and the 62 ASCII letters and digits, so it reads every answer symbol", () => {
  const charset: string[] = JSON.parse(readFileSync(ddddocrModelFiles(SHIPPED_MODELS).charsetPath, "utf8"));
  assert.equal(charset[0], "", "the blank stays at index 0");
  assert.deepEqual([...charset.slice(1)].sort(), [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"].sort(),
    "a lost case changes answers even though every answer symbol still has a class");
  for (const answerCharset of CHALLENGE_CHARACTER_SETS) {
    const symbols = ddddocrSymbolGroups(charset, answerCharset).map(({ symbol }) => symbol).join("");
    assert.equal(symbols, ANSWER_SYMBOLS[answerCharset], `${answerCharset} needs the model to keep these classes`);
  }
});

test("the shipped model runs on the wasm backend with one class per charset entry", async () => {
  const recognizer = createDdddocrRecognizer(ddddocrModelFiles(SHIPPED_MODELS));
  const image = syntheticPng(2, 120, 40);
  const [digits, alphanumeric] = [await recognizer.recognize(image, "digits"), await recognizer.recognize(image, "alphanumeric")];
  assert.match(digits.text, /^[0-9]*$/u);
  assert.match(alphanumeric.text, /^[0-9A-Z]*$/u);
  for (const { confidence } of [digits, alphanumeric]) assert.ok(confidence >= 0 && confidence <= 1);
});
