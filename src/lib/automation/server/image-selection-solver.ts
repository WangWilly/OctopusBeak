import type {
  VerificationSelectionPoint,
  VerificationSolver,
  VerificationSolverResult,
} from "./verification-solver.ts";

export type VisionSelectionEngine = {
  select(input: {
    image: Buffer;
    prompt: string;
  }): Promise<{
    selections: readonly VerificationSelectionPoint[];
    confidence: number;
  }>;
};

export function imageSelectionSolver(
  engine: VisionSelectionEngine,
): VerificationSolver {
  return {
    async solve({ image, challengeKind, prompt }): Promise<VerificationSolverResult> {
      if (challengeKind !== "image-selection") {
        throw new Error(
          `Image-selection solver does not support challenge kind ${challengeKind}.`,
        );
      }
      if (!image) {
        throw new Error("Image-selection solver requires a challenge image.");
      }
      if (!prompt) {
        throw new Error("Image-selection solver requires a challenge prompt.");
      }
      const { selections, confidence } = await engine.select({ image, prompt });
      return { selections, confidence };
    },
  };
}
