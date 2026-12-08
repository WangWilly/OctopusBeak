import {
  CAPTCHA_IMAGE_PREPROCESSING_MODES,
  CAPTCHA_OCR_PAGE_SEGMENTATION_MODES,
  type CaptchaOcrAttemptStrategy,
} from "../../src/lib/automation/human-assistance.ts";

export type CalibrationStrategy = Readonly<{ label: string; strategy: CaptchaOcrAttemptStrategy }>;

const PREPROCESSING_OPTIONS = [[], ...CAPTCHA_IMAGE_PREPROCESSING_MODES.map((mode) => [mode])] as const;

/**
 * Tesseract's whole-image grid in stable order, then the fixed held-out
 * Rakuten character pipeline, then the ddddocr model on the raw image.
 */
export const STRATEGY_GRID: readonly CalibrationStrategy[] = [...PREPROCESSING_OPTIONS.flatMap((imagePreprocessing) =>
  CAPTCHA_OCR_PAGE_SEGMENTATION_MODES.map((ocrPageSegmentationMode) => ({
    label: `pre=${imagePreprocessing[0] ?? "none"}|psm=${ocrPageSegmentationMode}`,
    strategy: { imagePreprocessing, ocrPageSegmentationMode },
  }))), {
    label: "pre=rakuten-teal-foreground|split=rakuten-four-slots",
    strategy: { imagePreprocessing: ["rakuten-teal-foreground"], ocrCharacterSegmentation: "rakuten-four-slots" },
  }, {
    label: "rec=ddddocr",
    strategy: { recognizer: "ddddocr" },
  }];

/** The recognizer a strategy runs. */
export type CalibrationEngine = "tesseract" | "ddddocr";

export const CALIBRATION_ENGINES: readonly CalibrationEngine[] = ["tesseract", "ddddocr"];

export function isCalibrationEngine(value: string): value is CalibrationEngine {
  return (CALIBRATION_ENGINES as readonly string[]).includes(value);
}

export function engineOf({ strategy }: CalibrationStrategy): CalibrationEngine {
  return strategy.recognizer ?? "tesseract";
}

/** The strategy grid restricted to one engine, in grid order. */
export function engineGrid(engine: CalibrationEngine): readonly CalibrationStrategy[] {
  return STRATEGY_GRID.filter((strategy) => engineOf(strategy) === engine);
}
