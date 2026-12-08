import assert from "node:assert/strict";
import test from "node:test";
import {
  createHumanAssistanceContract,
  parseHumanAssistanceContract,
  projectHumanAssistanceContract,
  transformHumanAssistanceContract,
  type CaptchaOcrAttemptStrategy,
  type HumanAssistanceContractInput,
} from "./human-assistance.ts";

const base: HumanAssistanceContractInput = {
  stageId: "yuanta-bank-captcha",
  title: "Complete the CAPTCHA",
  targets: [
    {
      id: "captcha-input",
      label: "CAPTCHA input",
      semanticId: "yuanta-bank.login.captcha-input",
      modes: ["type"],
      rect: { x: 10, y: 20, width: 120, height: 24 },
    },
  ],
  contextRegions: [
    {
      id: "captcha-challenge",
      label: "CAPTCHA challenge",
      semanticId: "yuanta-bank.login.captcha-challenge",
      rect: { x: 0, y: 0, width: 200, height: 80 },
    },
  ],
  completion: { mode: "inline", targetIds: ["captcha-input"] },
  focus: { targetId: "captcha-input", contextRegionIds: ["captcha-challenge"] },
};

test("a ddddocr strategy survives projection and transforms, and repeating it is not a distinct strategy", () => {
  const contract = createHumanAssistanceContract({ ...base, challengeKind: "text-captcha", ocrAttemptPlan: [
    { recognizer: "ddddocr" },
  ] }, 1);
  assert.deepEqual(contract.ocrAttemptPlan, [{ recognizer: "ddddocr" }]);
  assert.deepEqual(projectHumanAssistanceContract(contract).ocrAttemptPlan, contract.ocrAttemptPlan);
  assert.deepEqual(transformHumanAssistanceContract(contract, (input) => input).ocrAttemptPlan, contract.ocrAttemptPlan);
  assert.throws(() => createHumanAssistanceContract({ ...base, challengeKind: "text-captcha", ocrAttemptPlan: [
    { recognizer: "ddddocr" },
    { recognizer: "ddddocr" },
  ] }, 1), /strategies must be distinct/);
});

test("a strategy names the ddddocr recognizer and carries nothing else", () => {
  for (const [strategy, error] of [
    [{ recognizer: "ddddocr", imagePreprocessing: [] }, /strategy 1 has unknown setting imagePreprocessing\./],
    [{ recognizer: "ddddocr", imagePreprocessing: undefined }, /strategy 1 has unknown setting imagePreprocessing\./],
    [{ recognizer: "ddddocr", ddddocrModel: "common" }, /strategy 1 has unknown setting ddddocrModel\./],
    [{ ocrPageSegmentationMode: "single-line" }, /unknown OCR attempt recognizer undefined/],
    [{ recognizer: "tesseract" }, /unknown OCR attempt recognizer tesseract/],
  ] as const) {
    assert.throws(() => createHumanAssistanceContract({ ...base, challengeKind: "text-captcha",
      ocrAttemptPlan: [strategy] } as unknown as HumanAssistanceContractInput, 1), error);
  }
});

test("the strategy type rejects Tesseract settings and model names at compile time", () => {
  const rejected: readonly CaptchaOcrAttemptStrategy[] = [
    // @ts-expect-error A strategy cannot carry a Tesseract setting.
    { recognizer: "ddddocr", imagePreprocessing: [] },
    // @ts-expect-error A strategy must name the ddddocr recognizer.
    { ocrPageSegmentationMode: "single-line" },
    // @ts-expect-error The one ddddocr model takes no model name.
    { recognizer: "ddddocr", ddddocrModel: "common" },
  ];
  assert.equal(rejected.length, 3);
});

test("a recorded contract with Tesseract settings reads back without them", () => {
  const recorded = (fields: Record<string, unknown>) => JSON.stringify({
    humanAssistanceContract: {
      ...createHumanAssistanceContract({ ...base, challengeKind: "text-captcha", charset: "digits", expectedAnswerLength: 6 }, 3),
      completion: { mode: "inline", targetIds: ["captcha-input"], status: "verified" },
      ...fields,
    },
  });
  const expected = {
    ...createHumanAssistanceContract({ ...base, challengeKind: "text-captcha", charset: "digits", expectedAnswerLength: 6 }, 3),
    completion: { mode: "inline", targetIds: ["captcha-input"], status: "verified" },
  };
  assert.deepEqual(parseHumanAssistanceContract(recorded({
    imagePreprocessing: ["remove-interference-lines"],
    ocrPageSegmentationMode: "single-word",
    ocrAttemptPlan: [{ ocrPageSegmentationMode: "single-line" }, { imagePreprocessing: ["mask-bottom-interference-band"] }],
    solveAcceptancePolicy: { mode: "agreement-only" },
  })), expected, "a Tesseract plan is dropped with the policy that combined it");
  assert.deepEqual(parseHumanAssistanceContract(recorded({
    ocrAttemptPlan: [{ recognizer: "ddddocr" }, { imagePreprocessing: [] }],
    solveAcceptancePolicy: { mode: "confidence-or-agreement", conflictResolution: "reject" },
  })), expected, "a plan mixing ddddocr and Tesseract is dropped too");
  assert.deepEqual(parseHumanAssistanceContract(recorded({
    ocrAttemptPlan: [{ recognizer: "ddddocr" }],
    solveAcceptancePolicy: { mode: "confidence-only" },
  })), { ...expected, ocrAttemptPlan: [{ recognizer: "ddddocr" }], solveAcceptancePolicy: { mode: "confidence-only" } });
});

test("a challenge declaration carries its challenge kind and solver image region", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    challengeKind: "text-captcha",
    challengeImageRegion: {
      id: "captcha-image",
      label: "CAPTCHA image",
      semanticId: "yuanta-bank.login.captcha-image",
      rect: { x: 0, y: 0, width: 200, height: 80 },
    },
  }, 1);

  assert.equal(contract.challengeKind, "text-captcha");
  assert.deepEqual(contract.challengeImageRegion, {
    id: "captcha-image",
    label: "CAPTCHA image",
    semanticId: "yuanta-bank.login.captcha-image",
    rect: { x: 0, y: 0, width: 200, height: 80 },
  });
});

test("a declaration that omits the challenge fields is still accepted", () => {
  const contract = createHumanAssistanceContract(base, 1);
  assert.equal(contract.challengeKind, undefined);
  assert.equal(contract.challengeImageRegion, undefined);
});

test("an unknown challenge kind is rejected with a clear error", () => {
  assert.throws(
    () => createHumanAssistanceContract({ ...base, challengeKind: "slider" as never }, 1),
    /unknown challenge kind slider/,
  );
});

test("an unresolvable solver image region is rejected with a clear error", () => {
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeImageRegion: {
        id: "captcha-image",
        label: "CAPTCHA image",
        semanticId: "yuanta-bank.login.captcha-image",
        rect: { x: 0, y: 0, width: 0, height: 0 },
      },
    }, 1),
    /challenge image region yuanta-bank\.login\.captcha-image cannot be resolved/,
  );
});

test("a challenge declaration carries its character set", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    charset: "digits",
  }, 1);
  assert.equal(contract.charset, "digits");
});

test("a challenge declaration carries its solver confidence threshold", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    challengeKind: "text-captcha",
    solverConfidenceThreshold: 0.8,
  }, 1);
  assert.equal(contract.solverConfidenceThreshold, 0.8);
});

test("a challenge declaration carries its expected answer length", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    expectedAnswerLength: 5,
  }, 1);
  assert.equal(contract.expectedAnswerLength, 5);
});

test("invalid expected answer lengths are rejected", () => {
  for (const length of [0, -1, 1.5, 33, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => createHumanAssistanceContract({
        ...base,
        expectedAnswerLength: length,
      }, 1),
      /expected answer length must be a positive integer no greater than 32/,
    );
  }
});

test("unsafe solver thresholds are rejected", () => {
  for (const threshold of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => createHumanAssistanceContract({
        ...base,
        solverConfidenceThreshold: threshold,
      }, 1),
      /solver confidence threshold must be finite and between 0 and 1/,
    );
  }
});

test("an unknown challenge character set is rejected with a clear error", () => {
  assert.throws(
    () => createHumanAssistanceContract({ ...base, charset: "hex" as never }, 1),
    /unknown challenge character set hex/,
  );
});

test("a challenge declaration carries an OCR attempt plan and its solve acceptance policy", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    challengeKind: "text-captcha",
    ocrAttemptPlan: [{ recognizer: "ddddocr" }],
    solveAcceptancePolicy: { mode: "confidence-only" },
  }, 1);
  assert.deepEqual(contract.ocrAttemptPlan, [{ recognizer: "ddddocr" }]);
  assert.deepEqual(contract.solveAcceptancePolicy, { mode: "confidence-only" });
});

test("invalid OCR agreement policies are rejected", () => {
  for (const mode of ["agreement-only", "confidence-or-agreement"] as const) {
    assert.throws(
      () => createHumanAssistanceContract({
        ...base,
        challengeKind: "text-captcha",
        ocrAttemptPlan: [{ recognizer: "ddddocr" }],
        solveAcceptancePolicy: mode === "agreement-only" ? { mode } : { mode, conflictResolution: "reject" },
      }, 1),
      /OCR agreement requires at least two distinct strategies/,
      "the one ddddocr strategy cannot reach OCR Agreement",
    );
  }
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeKind: "text-captcha",
      ocrAttemptPlan: [{ recognizer: "ddddocr" }],
      solveAcceptancePolicy: {
        mode: "confidence-or-agreement",
        conflictResolution: "provider-default" as never,
      },
    }, 1),
    /unknown solve conflict resolution provider-default/,
  );
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      solveAcceptancePolicy: {
        mode: "confidence-only",
        conflictResolution: "reject",
      } as never,
    }, 1),
    /confidence-only policy cannot declare conflict resolution/,
  );
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeKind: "text-captcha",
      ocrAttemptPlan: [{ recognizer: "ddddocr" }],
      solveAcceptancePolicy: {
        mode: "agreement-only",
        conflictResolution: "reject",
      } as never,
    }, 1),
    /agreement-only policy cannot declare conflict resolution/,
  );
});

test("misplaced, empty, or oversized OCR attempt plans are rejected", () => {
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      ocrAttemptPlan: [{ recognizer: "ddddocr" }],
    }, 1),
    /OCR attempt plan requires a text CAPTCHA challenge/,
  );
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeKind: "text-captcha",
      ocrAttemptPlan: [],
    }, 1),
    /OCR attempt plan must contain at least one strategy/,
  );
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeKind: "text-captcha",
      ocrAttemptPlan: Array.from({ length: 4 }, () => ({ recognizer: "ddddocr" as const })),
    }, 1),
    /OCR attempt plan cannot contain more than 3 strategies/,
  );
});

test("a challenge declaration carries its prompt", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    prompt: "選取包含紅綠燈的圖片",
  }, 1);
  assert.equal(contract.prompt, "選取包含紅綠燈的圖片");
});

test("contract projection preserves all actor-neutral metadata through transforms", () => {
  const contract = createHumanAssistanceContract({
    ...base,
    challengeKind: "text-captcha",
    challengeImageRegion: {
      id: "captcha-image",
      label: "CAPTCHA image",
      semanticId: "captcha.image",
      rect: { x: 0, y: 0, width: 120, height: 40 },
    },
    charset: "digits",
    ocrAttemptPlan: [{ recognizer: "ddddocr" }],
    solveAcceptancePolicy: { mode: "confidence-only" },
    solverConfidenceThreshold: 0.9,
    expectedAnswerLength: 6,
    prompt: "Enter six digits.",
  }, 3);

  const projected = projectHumanAssistanceContract(contract);
  assert.equal("schemaVersion" in projected, false);
  assert.equal("version" in projected, false);
  assert.deepEqual(projected.challengeImageRegion, contract.challengeImageRegion);
  assert.deepEqual(projected.ocrAttemptPlan, contract.ocrAttemptPlan);
  assert.deepEqual(projected.solveAcceptancePolicy, { mode: "confidence-only" });
  assert.equal(projected.expectedAnswerLength, 6);

  const transformed = transformHumanAssistanceContract(contract, (input) => ({
    ...input,
    targets: input.targets.map((target) => ({
      ...target,
      rect: { x: 99, y: 88, width: 77, height: 24 },
    })),
  }));
  assert.deepEqual(transformed.targets[0]?.rect, {
    x: 99,
    y: 88,
    width: 77,
    height: 24,
  });
  assert.deepEqual(transformed.challengeImageRegion, contract.challengeImageRegion);
  assert.deepEqual(transformed.ocrAttemptPlan, contract.ocrAttemptPlan);
  assert.deepEqual(transformed.solveAcceptancePolicy, contract.solveAcceptancePolicy);
});

test("an empty prompt is rejected with a clear error", () => {
  assert.throws(
    () => createHumanAssistanceContract({ ...base, prompt: "  " }, 1),
    /prompt must be non-empty/,
  );
});

test("a solver image region missing its geometry is rejected with a clear error", () => {
  assert.throws(
    () => createHumanAssistanceContract({
      ...base,
      challengeImageRegion: {
        id: "captcha-image",
        label: "CAPTCHA image",
        semanticId: "yuanta-bank.login.captcha-image",
        rect: null as never,
      },
    }, 1),
    /challenge image region yuanta-bank\.login\.captcha-image cannot be resolved/,
  );
});
