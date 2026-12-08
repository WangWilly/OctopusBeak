import { PNG } from "pngjs";

/**
 * An 8-bit image in Pillow's four-bytes-per-pixel layout. A grayscale PNG
 * decodes into equal channels, which Pillow's L and LA paths match byte for
 * byte, so two modes cover every supported PNG.
 */
export type PillowImage = {
  mode: "RGB" | "RGBA";
  width: number;
  height: number;
  data: Uint8Array;
};

/** The model input, shaped [1, 1, height, width]. */
export type InputTensor = {
  width: number;
  height: number;
  data: Float32Array;
};

const DDDDOCR_INPUT_HEIGHT = 64;

const PNG_COLOR_TYPE_MODES: Partial<Record<number, PillowImage["mode"]>> = {
  0: "RGB",
  2: "RGB",
  4: "RGBA",
  6: "RGBA",
};

/** pngjs also reports a grayscale or RGB PNG's tRNS color, which its types omit. */
type DecodedPng = ReturnType<typeof PNG.sync.read> & { transColor?: number[] };

/**
 * Decode a PNG into the mode Pillow opens it in. Pillow ignores a tRNS
 * transparent color on a grayscale or RGB PNG, so only an alpha channel makes
 * the image RGBA. Palette and non-8-bit PNGs take other Pillow paths, which
 * this port does not reproduce.
 */
export function decodeCaptchaPng(png: Buffer): PillowImage {
  const decoded: DecodedPng = PNG.sync.read(png);
  const mode = PNG_COLOR_TYPE_MODES[decoded.colorType];
  if (!mode || decoded.depth !== 8) {
    throw new Error(
      `ddddocr preprocessing supports 8-bit grayscale, RGB, and RGBA PNGs, not color type ${decoded.colorType} at depth ${decoded.depth}.`,
    );
  }
  const data = new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
  const transparent = decoded.transColor;
  if (mode === "RGB" && transparent) {
    // pngjs zeroes every pixel of the tRNS color; Pillow keeps its RGB values.
    const [red, green = red, blue = red] = transparent;
    for (let pixel = 0; pixel < data.length; pixel += 4) {
      if (data[pixel + 3] !== 0) continue;
      data[pixel] = red!;
      data[pixel + 1] = green!;
      data[pixel + 2] = blue!;
      data[pixel + 3] = 255;
    }
  }
  return { mode, width: decoded.width, height: decoded.height, data };
}

const PRECISION_BITS = 32 - 8 - 2;
const ROUNDING_HALF = 1 << (PRECISION_BITS - 1);
const LANCZOS_SUPPORT = 3;

function sinc(x: number): number {
  if (x === 0) return 1;
  const radians = x * Math.PI;
  return Math.sin(radians) / radians;
}

function lanczos(x: number): number {
  return -3 <= x && x < 3 ? sinc(x) * sinc(x / 3) : 0;
}

type ResampleCoefficients = {
  size: number;
  bounds: Int32Array;
  weights: Int32Array;
};

/** Pillow's `precompute_coeffs` and `normalize_coeffs_8bpc` for a full-image box. */
function lanczosCoefficients(inSize: number, outSize: number): ResampleCoefficients {
  const scale = inSize / outSize;
  const filterScale = scale < 1 ? 1 : scale;
  const support = LANCZOS_SUPPORT * filterScale;
  const size = Math.ceil(support) * 2 + 1;
  const bounds = new Int32Array(outSize * 2);
  const weights = new Int32Array(outSize * size);
  const kernel = new Float64Array(size);
  const inverseFilterScale = 1 / filterScale;
  for (let xx = 0; xx < outSize; xx += 1) {
    const center = (xx + 0.5) * scale;
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0);
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin;
    let total = 0;
    for (let x = 0; x < xmax; x += 1) {
      const weight = lanczos((x + xmin - center + 0.5) * inverseFilterScale);
      kernel[x] = weight;
      total += weight;
    }
    for (let x = 0; x < xmax; x += 1) {
      const weight = total === 0 ? kernel[x]! : kernel[x]! / total;
      weights[xx * size + x] = Math.trunc(
        weight < 0 ? -0.5 + weight * (1 << PRECISION_BITS) : 0.5 + weight * (1 << PRECISION_BITS),
      );
    }
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { size, bounds, weights };
}

function clip8(sum: number): number {
  const value = sum >> PRECISION_BITS;
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function resampleHorizontal(image: PillowImage, width: number): PillowImage {
  const { size, bounds, weights } = lanczosCoefficients(image.width, width);
  const data = new Uint8Array(width * image.height * 4);
  for (let y = 0; y < image.height; y += 1) {
    const rowIn = y * image.width * 4;
    const rowOut = y * width * 4;
    for (let xx = 0; xx < width; xx += 1) {
      const xmin = bounds[xx * 2]!;
      const xmax = bounds[xx * 2 + 1]!;
      let s0 = ROUNDING_HALF;
      let s1 = ROUNDING_HALF;
      let s2 = ROUNDING_HALF;
      let s3 = ROUNDING_HALF;
      for (let x = 0; x < xmax; x += 1) {
        const weight = weights[xx * size + x]!;
        const pixel = rowIn + (x + xmin) * 4;
        s0 += image.data[pixel]! * weight;
        s1 += image.data[pixel + 1]! * weight;
        s2 += image.data[pixel + 2]! * weight;
        s3 += image.data[pixel + 3]! * weight;
      }
      const out = rowOut + xx * 4;
      data[out] = clip8(s0);
      data[out + 1] = clip8(s1);
      data[out + 2] = clip8(s2);
      data[out + 3] = clip8(s3);
    }
  }
  return { mode: image.mode, width, height: image.height, data };
}

function resampleVertical(image: PillowImage, height: number): PillowImage {
  const { size, bounds, weights } = lanczosCoefficients(image.height, height);
  const data = new Uint8Array(image.width * height * 4);
  const stride = image.width * 4;
  for (let yy = 0; yy < height; yy += 1) {
    const ymin = bounds[yy * 2]!;
    const ymax = bounds[yy * 2 + 1]!;
    for (let xx = 0; xx < image.width; xx += 1) {
      let s0 = ROUNDING_HALF;
      let s1 = ROUNDING_HALF;
      let s2 = ROUNDING_HALF;
      let s3 = ROUNDING_HALF;
      for (let y = 0; y < ymax; y += 1) {
        const weight = weights[yy * size + y]!;
        const pixel = (y + ymin) * stride + xx * 4;
        s0 += image.data[pixel]! * weight;
        s1 += image.data[pixel + 1]! * weight;
        s2 += image.data[pixel + 2]! * weight;
        s3 += image.data[pixel + 3]! * weight;
      }
      const out = yy * stride + xx * 4;
      data[out] = clip8(s0);
      data[out + 1] = clip8(s1);
      data[out + 2] = clip8(s2);
      data[out + 3] = clip8(s3);
    }
  }
  return { mode: image.mode, width: image.width, height, data };
}

function mulDiv255(value: number, alpha: number): number {
  const product = value * alpha + 128;
  return ((product >> 8) + product) >> 8;
}

function premultiplyAlpha(image: PillowImage): PillowImage {
  const data = new Uint8Array(image.data.length);
  for (let pixel = 0; pixel < data.length; pixel += 4) {
    const alpha = image.data[pixel + 3]!;
    data[pixel] = mulDiv255(image.data[pixel]!, alpha);
    data[pixel + 1] = mulDiv255(image.data[pixel + 1]!, alpha);
    data[pixel + 2] = mulDiv255(image.data[pixel + 2]!, alpha);
    data[pixel + 3] = alpha;
  }
  return { ...image, data };
}

function unpremultiplyAlpha(image: PillowImage): PillowImage {
  const data = new Uint8Array(image.data);
  for (let pixel = 0; pixel < data.length; pixel += 4) {
    const alpha = data[pixel + 3]!;
    if (alpha === 0 || alpha === 255) continue;
    for (let channel = pixel; channel < pixel + 3; channel += 1) {
      data[channel] = Math.min(Math.trunc((255 * data[channel]!) / alpha), 255);
    }
  }
  return { ...image, data };
}

/**
 * Pillow's `Image.resize(size, LANCZOS)`: an RGBA image resamples
 * premultiplied, and the pass order follows `ImagingResampleInner`.
 */
export function resizeLanczos(image: PillowImage, width: number, height: number): PillowImage {
  if (width < 1 || height < 1) throw new Error("ddddocr resize needs a width and height of at least 1.");
  if (width === image.width && height === image.height) return { ...image, data: new Uint8Array(image.data) };
  let resized = image.mode === "RGBA" ? premultiplyAlpha(image) : image;
  const horizontalFirst = !(image.height - height > 0 && image.height - height > (image.width - width) * 2);
  const horizontal = () => {
    if (width !== image.width) resized = resampleHorizontal(resized, width);
  };
  const vertical = () => {
    if (height !== image.height) resized = resampleVertical(resized, height);
  };
  if (horizontalFirst) {
    horizontal();
    vertical();
  } else {
    vertical();
    horizontal();
  }
  return image.mode === "RGBA" ? unpremultiplyAlpha(resized) : resized;
}

/** Pillow's `convert("L")` (ITU-R 601-2 luma in 16-bit fixed point), which ignores alpha. */
export function convertToLuminance(image: PillowImage): Uint8Array {
  const luminance = new Uint8Array(image.width * image.height);
  for (let index = 0; index < luminance.length; index += 1) {
    const pixel = index * 4;
    luminance[index] = (
      image.data[pixel]! * 19595 + image.data[pixel + 1]! * 38470 + image.data[pixel + 2]! * 7471 + 0x8000
    ) >> 16;
  }
  return luminance;
}

/** ddddocr's default-model `_preprocess_image`: resize to height 64, convert to L, scale to [0, 1]. */
export function preprocessDdddocrImage(png: Buffer): InputTensor {
  const image = decodeCaptchaPng(png);
  const width = Math.trunc(image.width * (DDDDOCR_INPUT_HEIGHT / image.height));
  const luminance = convertToLuminance(resizeLanczos(image, width, DDDDOCR_INPUT_HEIGHT));
  const data = new Float32Array(luminance.length);
  for (let index = 0; index < luminance.length; index += 1) data[index] = luminance[index]! / 255;
  return { width, height: DDDDOCR_INPUT_HEIGHT, data };
}
