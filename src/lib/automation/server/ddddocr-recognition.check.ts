import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import test from "node:test";
import { PNG, type ColorType } from "pngjs";
import {
  convertToLuminance,
  decodeCaptchaPng,
  preprocessDdddocrImage,
  resizeLanczos,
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
