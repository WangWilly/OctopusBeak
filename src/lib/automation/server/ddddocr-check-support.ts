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
