# The local solver may run a pretrained CAPTCHA recognizer

Status: accepted

The Local Verification Solver read text CAPTCHAs only with Tesseract, because no suitable neural recognizer existed when its scope was set. Tesseract plans cover under half of the Mega, Rakuten, O-Bank, and Yuanta Bank challenges at the `evaluate` gate. ddddocr's `common_old.onnx` and `common.onnx` (MIT) were trained on generated CAPTCHAs and need no labels. At the in-sample `evaluate` gate they covered 100% of Mega, 96.7% of Rakuten, 68.3% of O-Bank, and 73.8% of Yuanta Bank. Under cross-validation, the held-out false-accept rate stayed at or below 2% on Mega and Rakuten and reached 2.9% on Yuanta Bank and 4.0% on O-Bank ([experiment](../research/2026-12-08-ddddocr-captcha-experiment.md)).

## Decision

The Local Verification Solver may bundle a Pretrained CAPTCHA Recognizer next to Tesseract.

- `ddddocr-recognition.ts` ports ddddocr's preprocessing byte for byte, including Pillow's Lanczos resize and `L` conversion. It runs the model on `onnxruntime-web`'s single-threaded wasm backend, which needs no native binary. The packaged App keeps only the files that backend's Node entry loads, about 15 MB.
- The answer comes from greedy CTC restricted to the challenge's charset. Its Solve Confidence is the lowest character probability. ddddocr's own confidence averages over blank frames and does not separate right from wrong answers.
- One recognition blocks its thread for about 30 to 70 ms, so the solver must not run it on the Electron main thread.
- Each CAPTCHA family picks Tesseract strategies, recognizer models, or both by calibration against the maintainer's labels, under the same `evaluate` gate.
- Model and charset files follow [ADR 0013](0013-local-solver-model-distribution.md). The calibration tool reads them from the repository. A Forge ignore rule keeps each model out of the packaged App until a family's plan uses it.

Models trained on a provider's own challenges and general-purpose heavyweight OCR stay out of the local solver. They remain in the Remote Verification Solver's scope.

## Considered options

- **Apple Vision as a second recognizer.** Not chosen. It cannot restrict output to a charset, its confidence covers the whole string and is reported to be coarse, and its model changes with macOS. It was not measured on the corpora.
- **A small model trained per family.** Not chosen. Published results use about 500 labels per scheme, and the corpora hold 60 to 200. A model trained on one provider's challenges is also Remote Verification Solver scope.
- **`onnxruntime-node`.** Not chosen. It adds 88.9 MB on darwin-arm64, against about 15 MB for the wasm backend, and [PR #582](https://github.com/WangWilly/OctopusBeak/pull/582) removed it as unused.
- **A custom addon over the ONNX Runtime that sherpa-onnx already ships.** Not chosen. It is smaller, but it adds native code bound to each sherpa-onnx upgrade.

## Consequences

- `common_old.onnx` is 8-bit quantized. On the wasm backend, its scores differ from the native Python runtime by small rounding steps, and 1 of 887 labelled images gets a different answer. `common.onnx` has no quantization and gives identical answers.
