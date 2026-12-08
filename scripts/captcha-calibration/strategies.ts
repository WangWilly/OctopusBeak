import {
  CAPTCHA_IMAGE_PREPROCESSING_MODES,
  CAPTCHA_OCR_PAGE_SEGMENTATION_MODES,
  DDDDOCR_MODELS,
  type CaptchaOcrAttemptStrategy,
  type DdddocrModel,
} from "../../src/lib/automation/human-assistance.ts";

export type CalibrationStrategy = Readonly<{ label: string; strategy: CaptchaOcrAttemptStrategy }>;

const PREPROCESSING_OPTIONS = [[], ...CAPTCHA_IMAGE_PREPROCESSING_MODES.map((mode) => [mode])] as const;

/**
 * Tesseract's whole-image grid in stable order, then the fixed held-out
 * Rakuten character pipeline, then each ddddocr model on the raw image.
 */
export const STRATEGY_GRID: readonly CalibrationStrategy[] = [...PREPROCESSING_OPTIONS.flatMap((imagePreprocessing) =>
  CAPTCHA_OCR_PAGE_SEGMENTATION_MODES.map((ocrPageSegmentationMode) => ({
    label: `pre=${imagePreprocessing[0] ?? "none"}|psm=${ocrPageSegmentationMode}`,
    strategy: { imagePreprocessing, ocrPageSegmentationMode },
  }))), {
    label: "pre=rakuten-teal-foreground|split=rakuten-four-slots",
    strategy: { imagePreprocessing: ["rakuten-teal-foreground"], ocrCharacterSegmentation: "rakuten-four-slots" },
  }, ...DDDDOCR_MODELS.map((ddddocrModel): CalibrationStrategy => ({
    label: `rec=ddddocr-${ddddocrModel}`,
    strategy: { recognizer: "ddddocr", ddddocrModel },
  }))];

/** The recognizer a strategy runs: Tesseract, or one ddddocr model. */
export type CalibrationEngine = "tesseract" | `ddddocr-${DdddocrModel}`;

export const CALIBRATION_ENGINES: readonly CalibrationEngine[] = [
  "tesseract",
  ...DDDDOCR_MODELS.map((model) => `ddddocr-${model}` as const),
];

export function isCalibrationEngine(value: string): value is CalibrationEngine {
  return (CALIBRATION_ENGINES as readonly string[]).includes(value);
}

export function engineOf({ strategy }: CalibrationStrategy): CalibrationEngine {
  return strategy.recognizer === "ddddocr" ? `ddddocr-${strategy.ddddocrModel}` : "tesseract";
}

/** The strategy grid restricted to one engine, in grid order. */
export function engineGrid(engine: CalibrationEngine): readonly CalibrationStrategy[] {
  return STRATEGY_GRID.filter((strategy) => engineOf(strategy) === engine);
}
