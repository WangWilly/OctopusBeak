import {
  assertSolveAcceptancePolicy,
  type SolveAcceptancePolicy,
} from "./solve-acceptance-policy.ts";

export {
  SOLVE_CONFLICT_RESOLUTIONS,
  type SolveAcceptancePolicy,
  type SolveConflictResolution,
} from "./solve-acceptance-policy.ts";

export const HUMAN_ASSISTANCE_SCHEMA_VERSION = 1 as const;

// CAPTCHA answers are intentionally bounded to keep the workflow contract
// descriptive rather than allowing an unbounded solver hint.
export const MAX_EXPECTED_ANSWER_LENGTH = 32;
export const MAX_OCR_ATTEMPT_STRATEGIES = 3;

export const HUMAN_VERIFICATION_INTERACTION_MODES = [
  "click",
  "type",
  "press",
  "drag",
] as const;

export const HUMAN_ASSISTANCE_COMPLETION_STATUSES = [
  "pending",
  "entered",
  "verified",
  "failed",
] as const;

export const VERIFICATION_CHALLENGE_KINDS = [
  "text-captcha",
  "image-selection",
  "audio-captcha",
  "checkbox",
] as const;

export type VerificationInteractionMode = typeof HUMAN_VERIFICATION_INTERACTION_MODES[number];
export type HumanAssistanceCompletionStatus = typeof HUMAN_ASSISTANCE_COMPLETION_STATUSES[number];
export type VerificationChallengeKind = typeof VERIFICATION_CHALLENGE_KINDS[number];

export const CHALLENGE_CHARACTER_SETS = ["digits", "alphanumeric"] as const;

export type ChallengeCharacterSet = typeof CHALLENGE_CHARACTER_SETS[number];

export const CAPTCHA_OCR_PAGE_SEGMENTATION_MODES = [
  "single-line",
  "single-word",
  "raw-line",
] as const;

export type CaptchaOcrPageSegmentationMode =
  typeof CAPTCHA_OCR_PAGE_SEGMENTATION_MODES[number];

export const CAPTCHA_OCR_OUTPUT_STAGES = [
  "grayscale",
  "final",
] as const;

export type CaptchaOcrOutputStage = typeof CAPTCHA_OCR_OUTPUT_STAGES[number];

export type CaptchaOcrCharacterSegmentation = "rakuten-four-slots";

export const CAPTCHA_IMAGE_PREPROCESSING_MODES = [
  "remove-interference-lines",
  "mask-bottom-interference-band",
  "suppress-horizontal-interference",
  "fubon-luminance-foreground",
  "fubon-min-channel-foreground",
  "rakuten-teal-foreground",
  "rakuten-teal-closed",
  "firstbank-dark-foreground",
  "kgibank-dark-foreground",
  "kgibank-dark-padded",
] as const;

export type CaptchaImagePreprocessingMode =
  typeof CAPTCHA_IMAGE_PREPROCESSING_MODES[number];

export const DDDDOCR_MODELS = ["common", "common-old"] as const;

export type DdddocrModel = typeof DDDDOCR_MODELS[number];

export type HumanVerificationRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type HumanVerificationTarget = {
  id: string;
  label: string;
  semanticId: string;
  modes: readonly VerificationInteractionMode[];
  rect?: HumanVerificationRect | null;
};

export type VerificationContextRegion = {
  id: string;
  label: string;
  semanticId: string;
  rect?: HumanVerificationRect | null;
};

export type VerificationChallengeImageRegion = {
  id: string;
  label: string;
  semanticId: string;
  rect: HumanVerificationRect;
};

export type VerificationChallengeAudioSource = {
  id: string;
  label: string;
  semanticId: string;
};

export type HumanAssistanceCompletion = {
  mode: "independent" | "inline";
  targetIds: readonly string[];
  status: HumanAssistanceCompletionStatus;
};

export type HumanAssistanceCompletionInput = Omit<HumanAssistanceCompletion, "status"> & {
  status?: HumanAssistanceCompletionStatus;
};

export type HumanAssistanceFocus = {
  targetId: string;
  contextRegionIds: readonly string[];
  initialZoom?: number;
};

export type HumanAssistanceContractInput = {
  stageId: string;
  title: string;
  targets: readonly HumanVerificationTarget[];
  contextRegions: readonly VerificationContextRegion[];
  completion: HumanAssistanceCompletionInput;
  focus: HumanAssistanceFocus;
  challengeKind?: VerificationChallengeKind;
  challengeImageRegion?: VerificationChallengeImageRegion;
  challengeAudioSource?: VerificationChallengeAudioSource;
  charset?: ChallengeCharacterSet;
  imagePreprocessing?: readonly CaptchaImagePreprocessingMode[];
  ocrPageSegmentationMode?: CaptchaOcrPageSegmentationMode;
  ocrAttemptPlan?: readonly CaptchaOcrAttemptStrategy[];
  solveAcceptancePolicy?: SolveAcceptancePolicy;
  solverConfidenceThreshold?: number;
  expectedAnswerLength?: number;
  prompt?: string;
};

/** A strategy without `recognizer` runs Tesseract. */
export type TesseractOcrAttemptStrategy = {
  recognizer?: never;
  /** Provider-calibrated overrides for one OCR view of the same image. */
  imagePreprocessing?: readonly CaptchaImagePreprocessingMode[];
  ocrPageSegmentationMode?: CaptchaOcrPageSegmentationMode;
  ocrOutputStage?: CaptchaOcrOutputStage;
  /** Fixed per-character pipeline; owns its page segmentation and output stage. */
  ocrCharacterSegmentation?: CaptchaOcrCharacterSegmentation;
  ddddocrModel?: never;
};

/** A pretrained ddddocr model reads the raw image (ADR 0165). */
export type DdddocrOcrAttemptStrategy = {
  recognizer: "ddddocr";
  ddddocrModel: DdddocrModel;
  imagePreprocessing?: never;
  ocrPageSegmentationMode?: never;
  ocrOutputStage?: never;
  ocrCharacterSegmentation?: never;
};

export type CaptchaOcrAttemptStrategy = TesseractOcrAttemptStrategy | DdddocrOcrAttemptStrategy;

function copyOcrAttemptStrategy(strategy: CaptchaOcrAttemptStrategy): CaptchaOcrAttemptStrategy {
  if (strategy.recognizer === "ddddocr") return { recognizer: "ddddocr", ddddocrModel: strategy.ddddocrModel };
  return {
    ...(strategy.imagePreprocessing === undefined
      ? {}
      : { imagePreprocessing: [...strategy.imagePreprocessing] }),
    ...(strategy.ocrPageSegmentationMode === undefined
      ? {}
      : { ocrPageSegmentationMode: strategy.ocrPageSegmentationMode }),
    ...(strategy.ocrOutputStage === undefined
      ? {}
      : { ocrOutputStage: strategy.ocrOutputStage }),
    ...(strategy.ocrCharacterSegmentation === undefined
      ? {}
      : { ocrCharacterSegmentation: strategy.ocrCharacterSegmentation }),
  };
}

/** Identifies the recognition a strategy runs once the contract-level OCR settings fill in its omissions. */
export function ocrAttemptFingerprint(
  strategy: CaptchaOcrAttemptStrategy,
  defaults: Readonly<{
    imagePreprocessing?: readonly CaptchaImagePreprocessingMode[];
    ocrPageSegmentationMode?: CaptchaOcrPageSegmentationMode;
  }>,
): string {
  if (strategy.recognizer === "ddddocr") {
    return JSON.stringify({ recognizer: "ddddocr", ddddocrModel: strategy.ddddocrModel });
  }
  return JSON.stringify({
    imagePreprocessing: strategy.imagePreprocessing
      ?? defaults.imagePreprocessing
      ?? [],
    ocrPageSegmentationMode: strategy.ocrCharacterSegmentation ? "single-character" : strategy.ocrPageSegmentationMode
      ?? defaults.ocrPageSegmentationMode
      ?? "single-line",
    ocrOutputStage: strategy.ocrOutputStage ?? "final",
    ocrCharacterSegmentation: strategy.ocrCharacterSegmentation,
  });
}

export type HumanAssistanceContract = HumanAssistanceContractInput & {
  schemaVersion: typeof HUMAN_ASSISTANCE_SCHEMA_VERSION;
  version: number;
  completion: HumanAssistanceCompletion;
};

/**
 * Project a validated contract back to its actor-neutral input shape.
 *
 * Runtime adapters use this projection when they need to change geometry or
 * add a target. Keeping the projection here means new contract metadata is
 * preserved by every transformation without another caller-owned copy list.
 */
export function projectHumanAssistanceContract(
  contract: HumanAssistanceContract,
): HumanAssistanceContractInput {
  const {
    schemaVersion: _schemaVersion,
    version: _version,
    ...input
  } = contract;
  return {
    ...input,
    targets: contract.targets.map((target) => ({
      ...target,
      modes: [...target.modes],
      ...(target.rect === undefined
        ? {}
        : { rect: target.rect ? { ...target.rect } : null }),
    })),
    contextRegions: contract.contextRegions.map((region) => ({
      ...region,
      ...(region.rect === undefined
        ? {}
        : { rect: region.rect ? { ...region.rect } : null }),
    })),
    completion: {
      mode: contract.completion.mode,
      targetIds: [...contract.completion.targetIds],
      status: contract.completion.status,
    },
    focus: {
      targetId: contract.focus.targetId,
      contextRegionIds: [...contract.focus.contextRegionIds],
      ...(contract.focus.initialZoom === undefined
        ? {}
        : { initialZoom: contract.focus.initialZoom }),
    },
    ...(contract.challengeImageRegion === undefined
      ? {}
      : {
        challengeImageRegion: {
          ...contract.challengeImageRegion,
          rect: { ...contract.challengeImageRegion.rect },
        },
      }),
    ...(contract.imagePreprocessing === undefined
      ? {}
      : { imagePreprocessing: [...contract.imagePreprocessing] }),
    ...(contract.ocrAttemptPlan === undefined
      ? {}
      : {
        ocrAttemptPlan: contract.ocrAttemptPlan.map(copyOcrAttemptStrategy),
      }),
    ...(contract.solveAcceptancePolicy === undefined
      ? {}
      : { solveAcceptancePolicy: { ...contract.solveAcceptancePolicy } }),
  };
}

/** Transform a validated contract while preserving all of its metadata. */
export function transformHumanAssistanceContract(
  contract: HumanAssistanceContract,
  transform: (input: HumanAssistanceContractInput) => HumanAssistanceContractInput,
): HumanAssistanceContractInput {
  return transform(projectHumanAssistanceContract(contract));
}

export type HumanAssistanceSolverMetadata = Pick<
  HumanAssistanceContractInput,
  | "prompt"
  | "charset"
  | "imagePreprocessing"
  | "ocrPageSegmentationMode"
  | "ocrAttemptPlan"
  | "solveAcceptancePolicy"
  | "expectedAnswerLength"
>;

/** Project only the solver-facing metadata without letting routing rebuild it. */
export function projectHumanAssistanceSolverMetadata(
  contract: HumanAssistanceContract,
): HumanAssistanceSolverMetadata {
  return {
    ...(contract.prompt === undefined ? {} : { prompt: contract.prompt }),
    ...(contract.charset === undefined ? {} : { charset: contract.charset }),
    ...(contract.imagePreprocessing === undefined
      ? {}
      : { imagePreprocessing: [...contract.imagePreprocessing] }),
    ...(contract.ocrPageSegmentationMode === undefined
      ? {}
      : { ocrPageSegmentationMode: contract.ocrPageSegmentationMode }),
    ...(contract.ocrAttemptPlan === undefined
      ? {}
      : {
        ocrAttemptPlan: contract.ocrAttemptPlan.map(copyOcrAttemptStrategy),
      }),
    ...(contract.solveAcceptancePolicy === undefined
      ? {}
      : { solveAcceptancePolicy: { ...contract.solveAcceptancePolicy } }),
    ...(contract.expectedAnswerLength === undefined
      ? {}
      : { expectedAnswerLength: contract.expectedAnswerLength }),
  };
}

/**
 * Merge legacy/direct-call compatibility metadata behind a contract. A
 * contract value always wins, while omitted optional contract fields retain
 * the compatibility value supplied by the caller.
 */
export function resolveHumanAssistanceSolverMetadata(
  contract: HumanAssistanceContract | null,
  fallback: HumanAssistanceSolverMetadata,
): HumanAssistanceSolverMetadata {
  return {
    ...fallback,
    ...(contract ? projectHumanAssistanceSolverMetadata(contract) : {}),
  };
}

function nonEmpty(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid human assistance contract: ${field} must be non-empty.`);
  }
}

function uniqueIds(values: readonly string[], field: string) {
  if (new Set(values).size !== values.length) {
    throw new Error(`Invalid human assistance contract: ${field} must contain unique ids.`);
  }
}

function assertTarget(target: HumanVerificationTarget) {
  nonEmpty(target.id, "target id");
  nonEmpty(target.label, `target ${target.id} label`);
  nonEmpty(target.semanticId, `target ${target.id} semanticId`);
  if (target.modes.length === 0) {
    throw new Error(`Invalid human assistance contract: target ${target.id} needs an interaction mode.`);
  }
  for (const mode of target.modes) {
    if (!HUMAN_VERIFICATION_INTERACTION_MODES.includes(mode)) {
      throw new Error(`Invalid human assistance contract: target ${target.id} has mode ${mode}.`);
    }
  }
}

function assertChallengeImageRegion(region: VerificationChallengeImageRegion) {
  nonEmpty(region.id, "challenge image region id");
  nonEmpty(region.label, `challenge image region ${region.id} label`);
  nonEmpty(region.semanticId, `challenge image region ${region.id} semanticId`);
  const rect = region.rect;
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    throw new Error(`Invalid human assistance contract: challenge image region ${region.semanticId} cannot be resolved.`);
  }
}

export function createHumanAssistanceContract(
  input: HumanAssistanceContractInput,
  version: number,
): HumanAssistanceContract {
  nonEmpty(input.stageId, "stageId");
  nonEmpty(input.title, "title");
  if (!Number.isInteger(version) || version < 1) {
    throw new Error("Invalid human assistance contract: version must be a positive integer.");
  }
  if (input.targets.length === 0) {
    throw new Error("Invalid human assistance contract: at least one target is required.");
  }
  uniqueIds(input.targets.map((target) => target.id), "targets");
  uniqueIds(input.contextRegions.map((region) => region.id), "context regions");
  input.targets.forEach(assertTarget);
  input.contextRegions.forEach((region) => {
    nonEmpty(region.id, "context region id");
    nonEmpty(region.label, `context region ${region.id} label`);
    nonEmpty(region.semanticId, `context region ${region.id} semanticId`);
  });
  if (input.completion.targetIds.length === 0) {
    throw new Error("Invalid human assistance contract: completion needs a target.");
  }
  if (
    input.completion.status !== undefined
    && !HUMAN_ASSISTANCE_COMPLETION_STATUSES.includes(input.completion.status)
  ) {
    throw new Error(`Invalid human assistance contract: unknown completion status ${input.completion.status}.`);
  }
  if (input.completion.targetIds.some((id) => !input.targets.some((target) => target.id === id))) {
    throw new Error("Invalid human assistance contract: completion references an unknown target.");
  }
  if (!input.targets.some((target) => target.id === input.focus.targetId)) {
    throw new Error("Invalid human assistance contract: focus references an unknown target.");
  }
  if (input.focus.contextRegionIds.some((id) => !input.contextRegions.some((region) => region.id === id))) {
    throw new Error("Invalid human assistance contract: focus references an unknown context region.");
  }
  if (input.focus.initialZoom !== undefined && (!Number.isFinite(input.focus.initialZoom) || input.focus.initialZoom <= 0)) {
    throw new Error("Invalid human assistance contract: initialZoom must be positive.");
  }
  if (input.challengeKind !== undefined && !VERIFICATION_CHALLENGE_KINDS.includes(input.challengeKind)) {
    throw new Error(`Invalid human assistance contract: unknown challenge kind ${input.challengeKind}.`);
  }
  if (input.charset !== undefined && !CHALLENGE_CHARACTER_SETS.includes(input.charset)) {
    throw new Error(`Invalid human assistance contract: unknown challenge character set ${input.charset}.`);
  }
  if (input.imagePreprocessing !== undefined) {
    uniqueIds(input.imagePreprocessing, "image preprocessing modes");
    for (const mode of input.imagePreprocessing) {
      if (!CAPTCHA_IMAGE_PREPROCESSING_MODES.includes(mode)) {
        throw new Error(
          `Invalid human assistance contract: unknown image preprocessing mode ${mode}.`,
        );
      }
    }
  }
  if (
    input.ocrPageSegmentationMode !== undefined
    && !CAPTCHA_OCR_PAGE_SEGMENTATION_MODES.includes(input.ocrPageSegmentationMode)
  ) {
    throw new Error(
      `Invalid human assistance contract: unknown OCR page segmentation mode ${input.ocrPageSegmentationMode}.`,
    );
  }
  if (input.ocrAttemptPlan !== undefined) {
    if (input.challengeKind !== "text-captcha") {
      throw new Error(
        "Invalid human assistance contract: OCR attempt plan requires a text CAPTCHA challenge.",
      );
    }
    if (input.ocrAttemptPlan.length === 0) {
      throw new Error(
        "Invalid human assistance contract: OCR attempt plan must contain at least one strategy.",
      );
    }
    if (input.ocrAttemptPlan.length > MAX_OCR_ATTEMPT_STRATEGIES) {
      throw new Error(
        `Invalid human assistance contract: OCR attempt plan cannot contain more than ${MAX_OCR_ATTEMPT_STRATEGIES} strategies.`,
      );
    }
    const fingerprints = new Set<string>();
    for (const [index, strategy] of input.ocrAttemptPlan.entries()) {
      if (!strategy || typeof strategy !== "object") {
        throw new Error(
          `Invalid human assistance contract: OCR attempt strategy ${index + 1} must be an object.`,
        );
      }
      const recognizer: unknown = strategy.recognizer;
      if (recognizer !== undefined && recognizer !== "ddddocr") {
        throw new Error(
          `Invalid human assistance contract: unknown OCR attempt recognizer ${String(recognizer)}.`,
        );
      }
      if (strategy.recognizer === "ddddocr") {
        if (!DDDDOCR_MODELS.includes(strategy.ddddocrModel)) {
          throw new Error(
            `Invalid human assistance contract: unknown ddddocr model ${String(strategy.ddddocrModel)}.`,
          );
        }
        if (
          strategy.imagePreprocessing !== undefined
          || strategy.ocrPageSegmentationMode !== undefined
          || strategy.ocrOutputStage !== undefined
          || strategy.ocrCharacterSegmentation !== undefined
        ) {
          throw new Error(
            `Invalid human assistance contract: OCR attempt strategy ${index + 1} runs ddddocr and cannot carry Tesseract settings.`,
          );
        }
      } else if (strategy.ddddocrModel !== undefined) {
        throw new Error(
          `Invalid human assistance contract: OCR attempt strategy ${index + 1} declares a ddddocr model without the ddddocr recognizer.`,
        );
      } else if (
        strategy.imagePreprocessing === undefined
        && strategy.ocrPageSegmentationMode === undefined
        && strategy.ocrOutputStage === undefined
        && strategy.ocrCharacterSegmentation === undefined
      ) {
        throw new Error(
          `Invalid human assistance contract: OCR attempt strategy ${index + 1} must override at least one OCR setting.`,
        );
      }
      if (strategy.imagePreprocessing !== undefined) {
        uniqueIds(strategy.imagePreprocessing, `OCR attempt strategy ${index + 1} preprocessing modes`);
        for (const mode of strategy.imagePreprocessing) {
          if (!CAPTCHA_IMAGE_PREPROCESSING_MODES.includes(mode)) {
            throw new Error(
              `Invalid human assistance contract: unknown OCR attempt preprocessing mode ${mode}.`,
            );
          }
        }
      }
      if (
        strategy.ocrPageSegmentationMode !== undefined
        && !CAPTCHA_OCR_PAGE_SEGMENTATION_MODES.includes(strategy.ocrPageSegmentationMode)
      ) {
        throw new Error(
          `Invalid human assistance contract: unknown OCR attempt page segmentation mode ${strategy.ocrPageSegmentationMode}.`,
        );
      }
      if (
        strategy.ocrOutputStage !== undefined
        && !CAPTCHA_OCR_OUTPUT_STAGES.includes(strategy.ocrOutputStage)
      ) {
        throw new Error(
          `Invalid human assistance contract: unknown OCR attempt output stage ${strategy.ocrOutputStage}.`,
        );
      }
      if (strategy.ocrCharacterSegmentation !== undefined) {
        if (strategy.ocrCharacterSegmentation !== "rakuten-four-slots") {
          throw new Error("Invalid human assistance contract: unknown OCR character segmentation.");
        }
        if (strategy.ocrPageSegmentationMode !== undefined || strategy.ocrOutputStage !== undefined) {
          throw new Error("Invalid human assistance contract: character segmentation owns its page segmentation and output stage.");
        }
      }
      const fingerprint = ocrAttemptFingerprint(strategy, input);
      if (fingerprints.has(fingerprint)) {
        throw new Error(
          "Invalid human assistance contract: OCR attempt plan strategies must be distinct.",
        );
      }
      fingerprints.add(fingerprint);
    }
  }
  if (input.solveAcceptancePolicy !== undefined) {
    assertSolveAcceptancePolicy(input.solveAcceptancePolicy, {
      challengeKind: input.challengeKind,
      strategyCount: input.ocrAttemptPlan?.length ?? 0,
      errorPrefix: "Invalid human assistance contract",
    });
  }
  if (
    input.solverConfidenceThreshold !== undefined
    && (
      !Number.isFinite(input.solverConfidenceThreshold)
      || input.solverConfidenceThreshold < 0
      || input.solverConfidenceThreshold > 1
    )
  ) {
    throw new Error(
      "Invalid human assistance contract: solver confidence threshold must be finite and between 0 and 1.",
    );
  }
  if (
    input.expectedAnswerLength !== undefined
    && (
      !Number.isInteger(input.expectedAnswerLength)
      || input.expectedAnswerLength <= 0
      || input.expectedAnswerLength > MAX_EXPECTED_ANSWER_LENGTH
    )
  ) {
    throw new Error(
      `Invalid human assistance contract: expected answer length must be a positive integer no greater than ${MAX_EXPECTED_ANSWER_LENGTH}.`,
    );
  }
  if (input.prompt !== undefined) {
    nonEmpty(input.prompt, "prompt");
  }
  if (input.challengeImageRegion !== undefined) {
    assertChallengeImageRegion(input.challengeImageRegion);
  }
  if (input.challengeAudioSource !== undefined) {
    nonEmpty(input.challengeAudioSource.id, "challenge audio source id");
    nonEmpty(input.challengeAudioSource.label, "challenge audio source label");
    nonEmpty(input.challengeAudioSource.semanticId, "challenge audio source semanticId");
  }
  if (input.challengeKind === "audio-captcha" && input.challengeAudioSource === undefined) {
    throw new Error(
      "Invalid human assistance contract: an audio CAPTCHA challenge requires a challenge audio source.",
    );
  }
  if (input.challengeKind !== undefined && input.challengeKind !== "audio-captcha" && input.challengeAudioSource !== undefined) {
    throw new Error(
      "Invalid human assistance contract: a challenge audio source requires an audio CAPTCHA challenge.",
    );
  }

  return {
    schemaVersion: HUMAN_ASSISTANCE_SCHEMA_VERSION,
    version,
    stageId: input.stageId,
    title: input.title,
    targets: input.targets.map((target) => ({ ...target, modes: [...target.modes] })),
    contextRegions: input.contextRegions.map((region) => ({ ...region })),
    completion: {
      mode: input.completion.mode,
      targetIds: [...input.completion.targetIds],
      status: input.completion.status ?? "pending",
    },
    focus: {
      targetId: input.focus.targetId,
      contextRegionIds: [...input.focus.contextRegionIds],
      ...(input.focus.initialZoom === undefined ? {} : { initialZoom: input.focus.initialZoom }),
    },
    ...(input.challengeKind === undefined ? {} : { challengeKind: input.challengeKind }),
    ...(input.challengeImageRegion === undefined ? {} : { challengeImageRegion: { ...input.challengeImageRegion } }),
    ...(input.challengeAudioSource === undefined ? {} : { challengeAudioSource: { ...input.challengeAudioSource } }),
    ...(input.charset === undefined ? {} : { charset: input.charset }),
    ...(input.imagePreprocessing === undefined
      ? {}
      : { imagePreprocessing: [...input.imagePreprocessing] }),
    ...(input.ocrPageSegmentationMode === undefined
      ? {}
      : { ocrPageSegmentationMode: input.ocrPageSegmentationMode }),
    ...(input.ocrAttemptPlan === undefined
      ? {}
      : {
        ocrAttemptPlan: input.ocrAttemptPlan.map(copyOcrAttemptStrategy),
      }),
    ...(input.solveAcceptancePolicy === undefined
      ? {}
      : { solveAcceptancePolicy: { ...input.solveAcceptancePolicy } }),
    ...(input.solverConfidenceThreshold === undefined
      ? {}
      : { solverConfidenceThreshold: input.solverConfidenceThreshold }),
    ...(input.expectedAnswerLength === undefined
      ? {}
      : { expectedAnswerLength: input.expectedAnswerLength }),
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
  };
}

export function parseHumanAssistanceContract(recordJson: string): HumanAssistanceContract | null {
  try {
    const record = JSON.parse(recordJson) as { humanAssistanceContract?: unknown };
    const value = record.humanAssistanceContract;
    if (!value || typeof value !== "object") return null;
    const candidate = value as HumanAssistanceContract;
    if (candidate.schemaVersion !== HUMAN_ASSISTANCE_SCHEMA_VERSION) return null;
    return createHumanAssistanceContract(candidate, candidate.version);
  } catch {
    return null;
  }
}
