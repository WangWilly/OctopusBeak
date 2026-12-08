import type { CaptchaOcrAttemptStrategy } from "../../src/lib/automation/human-assistance.ts";

export type CalibrationStrategy = Readonly<{ label: string; strategy: CaptchaOcrAttemptStrategy }>;

export const STRATEGY_GRID: readonly CalibrationStrategy[] = [{
  label: "rec=ddddocr",
  strategy: { recognizer: "ddddocr" },
}];
