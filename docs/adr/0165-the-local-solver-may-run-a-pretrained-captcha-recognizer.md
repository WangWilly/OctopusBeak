# The local solver may run a pretrained CAPTCHA recognizer

Status: accepted; bundling the recognizer next to Tesseract and choosing between them per CAPTCHA family superseded by [ADR 0166](0166-the-local-solver-reads-text-captchas-with-ddddocr-only.md), which makes the recognizer the only text CAPTCHA engine

The Local Verification Solver read text CAPTCHAs only with Tesseract, because no suitable neural recognizer existed when its scope was set. Tesseract plans cover under half of the Mega, Rakuten, O-Bank, and Yuanta Bank challenges at the `evaluate` gate. ddddocr's `common_old.onnx` and `common.onnx` (MIT) were trained on generated CAPTCHAs and need no labels. At the in-sample `evaluate` gate they covered 100% of Mega, 96.7% of Rakuten, 68.3% of O-Bank, and 73.8% of Yuanta Bank. Under cross-validation, the held-out false-accept rate stayed at or below 2% on Mega and Rakuten and reached 2.9% on Yuanta Bank and 4.0% on O-Bank ([experiment](../research/2026-12-08-ddddocr-captcha-experiment.md)).

## Decision

The Local Verification Solver may bundle a Pretrained CAPTCHA Recognizer next to Tesseract.

- `ddddocr-recognition.ts` ports ddddocr's preprocessing byte for byte, including Pillow's Lanczos resize and `L` conversion. It runs the model on `onnxruntime-web`'s single-threaded wasm backend, which needs no native binary. The packaged App keeps only the files that backend's Node entry loads, about 15 MB.
- The answer comes from greedy CTC restricted to the challenge's charset. Its Solve Confidence is the lowest character probability. ddddocr's own confidence averages over blank frames and does not separate right from wrong answers.
- One recognition blocks its thread for about 30 to 70 ms, so the solver must not run it on the Electron main thread.
- Each CAPTCHA family picks Tesseract strategies, the recognizer, or both by calibration against the maintainer's labels, under the same `evaluate` gate.
- Model and charset files follow [ADR 0013](0013-local-solver-model-distribution.md). The calibration tool reads them from the repository, and the packaged App ships them.

Models trained on a provider's own challenges and general-purpose heavyweight OCR stay out of the local solver. They remain in the Remote Verification Solver's scope.

## The shipped model

The repository keeps one model, `common-alnum-fp16.onnx`. It is ddddocr 1.6.1's `common.onnx` with its output cut from 8210 classes to 63: the blank, the 10 digits, and the 52 ASCII letters. Its large weight tensors are stored as float16, and the session casts them back to float32 when it loads, so inference still runs in float32. The file is 10.4 MB, against 54.1 MB for `common.onnx`. `scripts/ddddocr-model/build-common-alnum.py` builds it from the ddddocr wheel and reproduces the committed file byte for byte. The [model README](../../src/lib/automation/server/models/ddddocr/README.md) records the sources, the digests, and the command.

- Cutting the classes does not change an answer. The decoder renormalizes each frame over the blank and the answer charset's symbol classes, so the other classes cancel out. On 887 labelled images from nine banks, the cut float16 model gave the same answer as `common.onnx` on every image. Recalibrating the twelve banks on the committed file did the same on all 1147 labelled images, and each confidence stayed within 0.021 of the earlier `common.onnx` run.
- Float16 storage halves the file and changed no answer. Int8 weights gave files of about 5 MB, but they changed 1 to 11 of the 887 answers.
- The cut sets a charset limit. The model reads only digits and ASCII letters, which covers both answer charsets today. A CAPTCHA family whose answers need any other character must rebuild from `common.onnx` with that character's classes kept.
- `common_old.onnx` is no longer kept. One model leaves one file to package, load, and calibrate. `common.onnx` is the one without quantization, so the wasm backend gives the Python reference's answer on every labelled image. The cost is coverage on two banks. The full-grid recommendation fell from 100% to 92% on Mega and from 99.5% to 98.4% on Rakuten. Taishin, which also used `common_old.onnx`, keeps 100% with `common.onnx`.

## Where inference runs

The App's solver runs the recognizer in a worker thread (`ddddocr-worker-recognizer.ts`). The main process has at most one such worker, and so does each workflow worker thread that solves a preview source's CAPTCHA, because preview sources solve inside that thread. A worker starts on its thread's first ddddocr attempt and loads the model once. It stops when the App quits or when its thread ends.

- A recognition fails when the worker exits, throws, or gives no answer within 30 seconds. Every recognition waiting on that worker fails with it, and the next one starts a new worker.
- The calibration tool runs the recognizer in its own thread, because nothing else needs that thread during a calibration.
- A local solver built without a recognizer still fails a ddddocr attempt. The App's shared solver and the preview sources' calibrated solver inject the worker.

## Considered options

- **Apple Vision as a second recognizer.** Not chosen. It cannot restrict output to a charset, its confidence covers the whole string and is reported to be coarse, and its model changes with macOS. It was not measured on the corpora.
- **A small model trained per family.** Not chosen. Published results use about 500 labels per scheme, and the corpora hold 60 to 200. A model trained on one provider's challenges is also Remote Verification Solver scope.
- **`onnxruntime-node`.** Not chosen. It adds 88.9 MB on darwin-arm64, against about 15 MB for the wasm backend, and [PR #582](https://github.com/WangWilly/OctopusBeak/pull/582) removed it as unused.
- **A custom addon over the ONNX Runtime that sherpa-onnx already ships.** Not chosen. It is smaller, but it adds native code bound to each sherpa-onnx upgrade.

## Consequences

- `common_old.onnx` is 8-bit quantized. On the wasm backend, its scores differ from the native Python runtime by small rounding steps, and 1 of 887 labelled images gets a different answer. `common.onnx` has no quantization and gives identical answers.
