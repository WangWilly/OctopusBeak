# The local solver reads text CAPTCHAs with ddddocr only

Status: accepted; supersedes the Tesseract parts of [ADR 0013](0013-local-solver-model-distribution.md) and [ADR 0165](0165-the-local-solver-may-run-a-pretrained-captcha-recognizer.md), and amends [ADR 0012](0012-automatic-captcha-verification.md) by naming its one local OCR model. [ADR 0167](0167-the-solver-accepts-an-answer-by-confidence-alone.md) supersedes its OCR Agreement consequence.

[ADR 0165](0165-the-local-solver-may-run-a-pretrained-captcha-recognizer.md) let the Local Verification Solver bundle the ddddocr Pretrained CAPTCHA Recognizer next to Tesseract. Each CAPTCHA family then picked Tesseract strategies, the recognizer, or both by calibration. The maintainer evaluated every bank with the recognizer alone. All twelve text CAPTCHA banks passed the `evaluate` gate with one ddddocr attempt under confidence-only acceptance, and [PR #590](https://github.com/WangWilly/OctopusBeak/pull/590) gave each bank that plan ([plan record](../research/2026-12-08-ddddocr-bank-plans.md)). In the nine corpora that the [ddddocr experiment](../research/2026-12-08-ddddocr-captcha-experiment.md) compared, no Tesseract configuration covered more images than ddddocr at the same gate. FEIB was the only tie, at 100%. After PR #590, no plan declared a Tesseract strategy.

## Decision

The Local Verification Solver reads text CAPTCHAs with the ddddocr recognizer only.

- An OCR attempt strategy is `{ recognizer: "ddddocr" }` and carries no other setting. The Human Assistance Contract has no `imagePreprocessing` or `ocrPageSegmentationMode` field.
- A text CAPTCHA attempt runs the recognizer that the solver was built with. A solver built without one fails every text CAPTCHA attempt.
- The calibration tool's strategy grid holds `rec=ddddocr` alone. One strategy cannot reach OCR Agreement, so `evaluate` searches confidence-only thresholds.

The following were removed:

- The `tesseract.js` dependency. Nine packages left the production dependency tree, about 51 MB on disk, and seven more became development-only.
- The Tesseract engine in `text-captcha-solver.ts`, with its worker, its language-model cache, its character whitelists, and its page segmentation mapping.
- `captcha-preprocess.ts` and `character-captcha.ts`: the per-bank image preprocessing modes, the Rakuten four-slot character segmentation, the output stages, and the line-removal fallback.
- The Tesseract strategy variant, the contract-level Tesseract settings, and their validation and copying.
- From the calibration tool: the Tesseract strategies, `evaluate --engine`, the agreement policies and the pair agreement report, and the label page's preprocessed image.
- The traineddata boundary check, its `.gitignore` rules, and its pre-commit rule. They kept downloaded Tesseract language models out of the repository.
- The Tesseract half of the packaged recognition smoke, with its `eng.traineddata` assertion.

## Why one engine

- Per-bank evaluation chose ddddocr for every bank. Tesseract kept a dependency, a worker, and preprocessing code that no plan used.
- One engine keeps the installer small. The packaged App no longer carries `tesseract.js-core`, which alone is about 45 MB.
- Tesseract downloaded its English language model on first use, so the first text CAPTCHA could need network access. The ddddocr model ships in the package under [ADR 0013](0013-local-solver-model-distribution.md), so no solver model downloads at run time.

## Considered options

- **Keep Tesseract as a fallback where ddddocr coverage is low.** Not chosen. O-Bank and Yuanta Bank have the lowest ddddocr coverage, at 68.3% and 66.3%. Tesseract's best configuration covered 40.0% of O-Bank, and none passed the gate on Yuanta Bank. A fallback would keep the dependency and the calibration grid without a measured gain.
- **Keep the preprocessing code for a later engine.** Not chosen. The ddddocr recognizer reads the raw image and owns its own preprocessing. Git keeps the removed code.

## Consequences

- OCR Agreement can no longer be declared. Agreement needs two distinct strategies, and a plan can hold only one. The agreement modes stay in the Solve Acceptance Policy for a later recognizer.
- A task run stores its Human Assistance Contract, and the operational store parses it again on every read. A run recorded before this decision reads back without its contract-level Tesseract settings. A recorded plan that holds any Tesseract strategy is dropped together with the acceptance policy that combined it. The run's status, events, and outcome do not change. A finished run's stored record is never rewritten. A run that an older build left running or waiting is rewritten once, when the next start marks it interrupted, and that rewrite drops its Tesseract plan from the stored record.
- Existing calibration corpora keep their Tesseract candidates in `labels.json`. `evaluate` ignores them, and counts a confirmed image without a `rec=ddddocr` candidate as confirmed without OCR suggestions.
- A new CAPTCHA family that ddddocr cannot read at the gate has no local fallback. It needs another recognizer decision, or it stays unsupported under [ADR 0039](0039-solver-only-verification.md).
