import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DDDDOCR_MODELS, type DdddocrModel } from "../../src/lib/automation/human-assistance.ts";
import {
  createDdddocrRecognizer,
  ddddocrModelFiles,
  type DdddocrModelFiles,
  type DdddocrRecognizer,
} from "../../src/lib/automation/server/ddddocr-recognition.ts";
import {
  textCaptchaSolver,
  type DdddocrRecognizers,
  type TextRecognitionEngine,
} from "../../src/lib/automation/server/text-captcha-solver.ts";
import type { CalibrationBankSpec } from "./banks.ts";
import {
  imagePath,
  readCaptures,
  REPOSITORY_ROOT,
  updateLabels,
  withSuggestion,
  type StrategyCandidate,
  type Suggestion,
} from "./corpus.ts";
import { STRATEGY_GRID } from "./strategies.ts";

export const DDDDOCR_MODEL_DIRECTORY = join(REPOSITORY_ROOT, "src", "lib", "automation", "server", "models", "ddddocr");

/** One recognizer per ddddocr model, each loading its session on first use. */
export function ddddocrRecognizers(
  directory = DDDDOCR_MODEL_DIRECTORY,
  create: (files: DdddocrModelFiles) => DdddocrRecognizer = createDdddocrRecognizer,
): DdddocrRecognizers {
  const recognizers: Partial<Record<DdddocrModel, DdddocrRecognizer>> = {};
  for (const model of DDDDOCR_MODELS) recognizers[model] = create(ddddocrModelFiles(directory, model));
  return recognizers;
}

/** The most confident answer of the known length, if any; ties go to higher agreement, then grid order. Confidence first avoids a blank-image artifact outvoting the real answer. */
export function suggestAnswer(candidates: readonly StrategyCandidate[], expectedAnswerLength?: number): Pick<Suggestion, "answer" | "agreementCount"> {
  const groups = new Map<string, { count: number; confidence: number }>();
  for (const { answer, confidence } of candidates) {
    if (!answer || (expectedAnswerLength !== undefined && answer.length !== expectedAnswerLength)) continue;
    const group = groups.get(answer) ?? { count: 0, confidence: 0 };
    groups.set(answer, { count: group.count + 1, confidence: Math.max(group.confidence, confidence) });
  }
  let best: { answer: string; count: number; confidence: number } | null = null;
  for (const [answer, group] of groups) {
    if (!best || group.confidence > best.confidence || (group.confidence === best.confidence && group.count > best.count)) {
      best = { answer, ...group };
    }
  }
  return best ? { answer: best.answer, agreementCount: best.count } : { answer: "", agreementCount: 0 };
}

export async function prelabelCorpus(options: Readonly<{
  corpusDirectory: string;
  bank: CalibrationBankSpec;
  engine: TextRecognitionEngine;
  ddddocr: DdddocrRecognizers;
  now?: () => string;
  log?: (line: string) => void;
}>): Promise<Readonly<{ labelled: number }>> {
  const now = options.now ?? (() => new Date().toISOString());
  const solver = textCaptchaSolver(options.engine, options.ddddocr);
  // Hints and inferred label lengths are not authoritative enough to filter suggestions.
  const expectedLength = options.bank.declaredLength?.authority === "source"
    ? options.bank.declaredLength.value
    : undefined;
  const captures = await readCaptures(options.corpusDirectory);
  for (const [index, capture] of captures.entries()) {
    const image = await readFile(imagePath(options.corpusDirectory, capture));
    const candidates: StrategyCandidate[] = [];
    for (const { label, strategy } of STRATEGY_GRID) {
      // No expected length: evaluate applies the length the labels show.
      const result = await solver.solve({
        image,
        challengeKind: "text-captcha",
        charset: options.bank.charset,
        strategy,
        expectedAnswerLength: undefined,
      });
      if (!("answer" in result)) throw new Error("The OCR solver returned a selection answer.");
      candidates.push({ strategy: label, answer: result.answer, confidence: result.confidence });
    }
    const suggestion: Suggestion = { at: now(), ...suggestAnswer(candidates, expectedLength), candidates };
    await updateLabels(options.corpusDirectory, options.bank.id, (entries) => withSuggestion(entries, capture.id, suggestion));
    options.log?.(`prelabel ${index + 1}/${captures.length} ${capture.id}`);
  }
  return { labelled: captures.length };
}
