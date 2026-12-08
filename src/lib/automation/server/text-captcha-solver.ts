import type { DdddocrRecognizer } from "./ddddocr-recognition.ts";
import type { VerificationSolver, VerificationSolverResult } from "./verification-solver.ts";
import { normalizeCaptchaText } from "./captcha-text.ts";

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Reads a text CAPTCHA with the injected ddddocr recognizer; without one, every attempt fails. */
export function textCaptchaSolver(ddddocr?: DdddocrRecognizer): VerificationSolver {
  return {
    async solve({ image, challengeKind, charset, expectedAnswerLength }): Promise<VerificationSolverResult> {
      if (challengeKind !== "text-captcha") {
        throw new Error(
          `OCR solver does not support challenge kind ${challengeKind}.`,
        );
      }
      if (!image) {
        throw new Error("OCR solver requires a challenge image.");
      }
      if (!ddddocr) {
        throw new Error("This solver has no ddddocr recognizer, so it cannot read a text CAPTCHA.");
      }
      const recognition = await ddddocr.recognize(image, charset ?? "alphanumeric");
      const answer = normalizeCaptchaText(recognition.text, charset);
      if (!answer || (expectedAnswerLength !== undefined && answer.length !== expectedAnswerLength)) return { answer: "", confidence: 0 };
      return { answer, confidence: clampConfidence(recognition.confidence) };
    },
  };
}
