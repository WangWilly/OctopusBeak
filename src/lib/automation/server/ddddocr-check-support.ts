import { PNG } from "pngjs";

type ProtoField = number[];

function varint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return bytes;
}

const integer = (field: number, value: number): ProtoField => [...varint(field << 3), ...varint(value)];
const message = (field: number, payload: ArrayLike<number>): ProtoField => [
  ...varint((field << 3) | 2),
  ...varint(payload.length),
  ...Array.from(payload),
];
const text = (field: number, value: string): ProtoField => message(field, new TextEncoder().encode(value));

const FLOAT = 1;

function tensorType(dims: readonly (number | string)[]): ProtoField {
  const shape = dims.flatMap((dim) => message(1, typeof dim === "number" ? integer(1, dim) : text(2, dim)));
  return message(1, [...integer(1, FLOAT), ...message(2, shape)]);
}

const valueInfo = (name: string, dims: readonly (number | string)[]): ProtoField => [
  ...text(1, name),
  ...message(2, tensorType(dims)),
];

/**
 * A hand-encoded ONNX model for checks. It takes a float image shaped like
 * ddddocr's input under `inputName` and, ignoring it, returns `logits` shaped
 * [frames, 1, classes], the layout the ddddocr models emit.
 */
export function constantLogitsOnnxModel(inputName: string, logits: readonly (readonly number[])[]): Uint8Array {
  const classes = logits[0]?.length ?? 0;
  const dims = [logits.length, 1, classes];
  const raw = new Uint8Array(new Float32Array(logits.flat()).buffer);
  const initializer = [...dims.flatMap((dim) => integer(1, dim)), ...integer(2, FLOAT), ...text(8, "logits"), ...message(9, raw)];
  const node = [...text(1, "logits"), ...text(2, "output"), ...text(4, "Identity")];
  const graph = [
    ...message(1, node),
    ...text(2, "constant-logits"),
    ...message(5, initializer),
    ...message(11, valueInfo(inputName, [1, 1, 64, "width"])),
    ...message(12, valueInfo("output", dims)),
  ];
  return new Uint8Array([
    ...integer(1, 8),
    ...message(7, graph),
    ...message(8, integer(2, 13)),
  ]);
}

const DIGIT_GLYPHS: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};

const GLYPH_SCALE = 6;
const GLYPH_MARGIN = GLYPH_SCALE * 2;

/** A synthetic PNG of black block digits on white, which the shipped ddddocr model reads. */
export function blockDigitsPng(digits: string): Buffer {
  const width = digits.length * 6 * GLYPH_SCALE + GLYPH_MARGIN * 2;
  const png = new PNG({ width, height: 7 * GLYPH_SCALE + GLYPH_MARGIN * 2 });
  png.data.fill(255);
  [...digits].forEach((digit, position) => {
    DIGIT_GLYPHS[digit]!.forEach((row, glyphY) => {
      [...row].forEach((bit, glyphX) => {
        if (bit !== "1") return;
        const left = GLYPH_MARGIN + (position * 6 + glyphX) * GLYPH_SCALE;
        const top = GLYPH_MARGIN + glyphY * GLYPH_SCALE;
        for (let y = top; y < top + GLYPH_SCALE; y += 1) {
          png.data.fill(0, (y * width + left) * 4, (y * width + left + GLYPH_SCALE) * 4);
        }
      });
    });
  });
  for (let alpha = 3; alpha < png.data.length; alpha += 4) png.data[alpha] = 255;
  return PNG.sync.write(png);
}
