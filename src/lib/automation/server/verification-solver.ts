import type {
  CaptchaOcrAttemptStrategy,
  ChallengeCharacterSet,
  HumanAssistanceContract,
} from "../human-assistance.ts";
import {
  isSolverChallengeKind,
  type SolverChallengeKind,
} from "../verification-config.ts";

export const MAX_SOLVE_ATTEMPTS = 3;

export type VerificationSelectionPoint = {
  x: number;
  y: number;
};

export type TextVerificationAnswer = {
  answer: string;
  confidence: number;
};

export type SelectionVerificationAnswer = {
  selections: readonly VerificationSelectionPoint[];
  confidence: number;
};

export type VerificationSolverResult =
  | TextVerificationAnswer
  | SelectionVerificationAnswer;

export type VerificationSolver = {
  solve(input: {
    image?: Buffer;
    audio?: Buffer;
    attempt?: number;
    strategy?: CaptchaOcrAttemptStrategy;
    challengeKind: SolverChallengeKind;
    prompt?: string;
    charset?: ChallengeCharacterSet;
    expectedAnswerLength?: number;
  }): Promise<VerificationSolverResult>;
};

export type VerificationPlan =
  | { kind: "solve"; challengeKind: SolverChallengeKind }
  | { kind: "click"; targetId: string }
  | { kind: "unsolvable" }
  | { kind: "proceed" };

export function verificationPlanForContract(
  contract: HumanAssistanceContract | null,
): VerificationPlan {
  if (!contract) return { kind: "proceed" };
  const kind = contract.challengeKind;
  if (kind === "checkbox") {
    const target = contract.targets.find((candidate) =>
      candidate.modes.includes("click"),
    );
    return target ? { kind: "click", targetId: target.id } : { kind: "proceed" };
  }
  if (isSolverChallengeKind(kind)) {
    if (kind === "audio-captcha") {
      return contract.challengeAudioSource
        ? { kind: "solve", challengeKind: kind }
        : { kind: "unsolvable" };
    }
    return contract.challengeImageRegion
      ? { kind: "solve", challengeKind: kind }
      : { kind: "unsolvable" };
  }
  return { kind: "proceed" };
}

export type SolveDependencies = {
  challengeKind: SolverChallengeKind;
  confidenceThreshold: number;
  solver: VerificationSolver;
  captureChallengeImage: () => Promise<Buffer | null>;
  captureChallengeAudio?: () => Promise<Buffer | null>;
  /** Re-checks provider-owned source pixels immediately before injection. */
  validateChallengeImage?: () => Promise<boolean>;
  injectAnswer: (answer: string) => Promise<void>;
  injectSelections?: (
    selections: readonly VerificationSelectionPoint[],
  ) => Promise<void>;
  prompt?: string;
  charset?: ChallengeCharacterSet;
  ocrAttemptPlan?: readonly CaptchaOcrAttemptStrategy[];
  expectedAnswerLength?: number;
};

export type SolveOutcome =
  | { status: "solved" }
  | { status: "absent" }
  | { status: "exhausted" };

function isStructurallyValid(
  result: VerificationSolverResult,
  deps: Pick<SolveDependencies, "charset" | "expectedAnswerLength">,
): boolean {
  if (!Number.isFinite(result.confidence)) return false;
  if ("selections" in result) return result.selections.length > 0;
  if (!result.answer) return false;
  if (
    deps.expectedAnswerLength !== undefined
    && result.answer.length !== deps.expectedAnswerLength
  ) return false;
  if (deps.charset === "digits" && !/^\d+$/.test(result.answer)) return false;
  return true;
}

export async function solveVerificationChallenge(
  deps: SolveDependencies,
): Promise<SolveOutcome> {
  const plannedAttempts = deps.ocrAttemptPlan;
  let capturedImage: Buffer | null = null;
  if (plannedAttempts) {
    // Every attempt in a declared plan reads one captured challenge. The
    // generic host has no safe way to refresh a provider CAPTCHA, so reuse the
    // captured bytes and never pretend a repeated screenshot is a new puzzle.
    capturedImage = await deps.captureChallengeImage();
    if (capturedImage === null) return { status: "absent" };
  }
  const attemptCount = Math.min(
    plannedAttempts?.length ?? MAX_SOLVE_ATTEMPTS,
    MAX_SOLVE_ATTEMPTS,
  );

  const isEligible = (result: VerificationSolverResult) =>
    isStructurallyValid(result, deps)
    && result.confidence >= deps.confidenceThreshold;

  if (deps.challengeKind === "audio-captcha") {
    if (!deps.captureChallengeAudio) {
      throw new Error(
        "Audio verification challenge requires an audio capture capability.",
      );
    }
    const audio = await deps.captureChallengeAudio();
    if (audio === null) return { status: "absent" };
    const result = await deps.solver.solve({
      audio,
      challengeKind: deps.challengeKind,
      prompt: deps.prompt,
      charset: deps.charset,
      expectedAnswerLength: deps.expectedAnswerLength,
    });
    if (!isEligible(result)) return { status: "exhausted" };
    if ("selections" in result) {
      throw new Error(
        "Audio solver returned a selection answer; expected a text answer.",
      );
    }
    await deps.injectAnswer(result.answer);
    return { status: "solved" };
  }

  if (plannedAttempts) {
    let winner: VerificationSolverResult | undefined;
    for (let attempt = 1; attempt <= attemptCount; attempt += 1) {
      const result = await deps.solver.solve({
        image: capturedImage!,
        attempt,
        strategy: plannedAttempts[attempt - 1]!,
        challengeKind: deps.challengeKind,
        prompt: deps.prompt,
        charset: deps.charset,
        expectedAnswerLength: deps.expectedAnswerLength,
      });
      // Equal confidence keeps the earlier strategy, so declaration order breaks ties.
      if (isEligible(result) && (!winner || result.confidence > winner.confidence)) {
        winner = result;
      }
    }
    if (!winner) return { status: "exhausted" };
    if (deps.validateChallengeImage && !await deps.validateChallengeImage()) {
      return { status: "exhausted" };
    }
    if ("selections" in winner) {
      if (!deps.injectSelections) {
        throw new Error(
          "Verification solver returned a selection answer but no selection injection is available.",
        );
      }
      await deps.injectSelections(winner.selections);
    } else {
      await deps.injectAnswer(winner.answer);
    }
    return { status: "solved" };
  }

  for (let attempt = 1; attempt <= attemptCount; attempt += 1) {
    const image = await deps.captureChallengeImage();
    if (image === null) return { status: "absent" };
    const result = await deps.solver.solve({
      image,
      attempt,
      challengeKind: deps.challengeKind,
      prompt: deps.prompt,
      charset: deps.charset,
      expectedAnswerLength: deps.expectedAnswerLength,
    });
    if (!isEligible(result)) continue;
    if ("selections" in result) {
      if (!deps.injectSelections) {
        throw new Error(
          "Verification solver returned a selection answer but no selection injection is available.",
        );
      }
      await deps.injectSelections(result.selections);
    } else {
      await deps.injectAnswer(result.answer);
    }
    return { status: "solved" };
  }
  return { status: "exhausted" };
}
