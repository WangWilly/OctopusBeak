# The solver accepts an answer by confidence alone

Status: accepted; supersedes the OCR Agreement consequence of [ADR 0166](0166-the-local-solver-reads-text-captchas-with-ddddocr-only.md)

A CAPTCHA family's Solve Acceptance Policy could accept an answer by Solve Confidence, by OCR Agreement among distinct strategies, or by both under a conflict resolution. OCR Agreement needs two distinct strategies. Since [ADR 0166](0166-the-local-solver-reads-text-captchas-with-ddddocr-only.md), a text CAPTCHA plan holds one, so no family could declare agreement. ADR 0166 kept the agreement modes for a later recognizer. Every family declared `{ mode: "confidence-only" }`.

## Decision

The solver submits the structurally valid answer with the highest Solve Confidence when that confidence reaches the family's threshold. Equal confidence goes to the earlier strategy in the plan. No other evidence admits an answer.

- `solve-acceptance-policy.ts` is removed, with the agreement modes, the conflict resolutions, and their validation.
- The Human Assistance Contract, the Verification Stage, `PreviewCaptchaFamily`, and the calibration tool's printed declaration have no `solveAcceptancePolicy` field. The threshold stays in `solverConfidenceThreshold`.

## Considered options

- **Keep the agreement modes for a later recognizer.** Not chosen. No second recognizer is planned, and the modes kept a validator, a conflict resolution table, and their checks that no plan could reach. Git keeps the code.
- **Keep the field with `confidence-only` as its one mode.** Not chosen. Every family would set it to the same value, and the field suggests a choice that does not exist.

## Consequences

- A run recorded with a `solveAcceptancePolicy` reads back without it. Its plan and threshold do not change. Every recorded agreement policy came with a plan of two or more strategies, and ADR 0166 already stopped reading such plans back.
- A later recognizer that wants agreement needs a new acceptance decision, a contract field, and a rule for reading back the runs recorded without it.
