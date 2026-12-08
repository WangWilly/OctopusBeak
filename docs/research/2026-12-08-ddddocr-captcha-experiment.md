# ddddocr on the labelled CAPTCHA corpora

Evidence recorded on 2026-12-08. The corpora are private and outside the repository at `~/OctopusBeakCalibration/<bank>`. The maintainer labelled every image by hand. At the maintainer's request, an agent ran the scripts on the corpora. No agent assigned a label or opened an image, and the scripts reported counts. Six disagreements went to the maintainer, who corrected four labels, as Label review describes. No bank request or sign-in was sent.

[On-device recognizers for the text-CAPTCHA solver](2026-12-08-on-device-captcha-recognizers.md) lists ddddocr as the only CAPTCHA-trained candidate. This experiment measures it on the nine corpora the maintainer labelled.

## Setup

- Recognizer: the ddddocr 1.6.1 Python package, MIT licensed, run as the reference implementation. Two models: `common_old.onnx` (13.6 MB, the default) and `common.onnx` (54.1 MB, `beta=True`).
- Input: the raw captured image. ddddocr resizes it to height 64 and converts it to grayscale. No bank-specific preprocessing.
- Decoding: greedy CTC over the blank symbol and the bank's allowed characters only. For an alphanumeric bank, the upper- and lower-case probabilities of a letter are summed. Each frame is renormalized over that reduced set. A character's confidence is its highest frame probability. The answer's confidence is the minimum over its characters. The answer is normalized as `normalizeCaptchaText` does.
- Scoring: the definitions of `evaluate.ts`. Coverage is accepted / total. The false-accept rate (FAR) is wrong / accepted. A wrong-length answer is never accepted. The gate is FAR at most 2% over at least 20 accepts.
- Thresholds chosen on the scored set are optimistic. Each model was therefore also scored with two-fold cross-validation: 50 random splits, a threshold chosen on one half (at least 10 accepts, FAR at most 2%), and the other half scored.
- Baseline: the `evaluate` recommendation over the Tesseract strategy grid, rerun after the label corrections. It is the best in-sample configuration, which can differ from the family a bank ships. The survey lists shipped-family coverage.

## Result

| Bank | Labels | Tesseract coverage | Exact answers, old / beta | In-sample gate, old / beta | Cross-validated coverage (FAR), old | Cross-validated coverage (FAR), beta |
| --- | ---: | --- | --- | --- | --- | --- |
| Mega | 200 | 28.5% | 196 / 191 | 100% / 93.0% | 96.5% (1.9%) | 93.6% (1.6%) |
| Rakuten | 183 | 49.7% | 169 / 176 | 89.6% / 96.7% | 87.1% (2.3%) | 92.7% (1.5%) |
| O-Bank | 60 | 40.0% | 51 / 52 | 48.3% / 68.3% | 51.5% (4.5%) | 71.6% (4.0%) |
| Next Bank image | 60 | no configuration passes | 45 / 49 | 35.0% / 43.3% | 33.0% (7.9%) | 47.3% (5.3%) |
| Yuanta Bank | 80 | no configuration passes | 69 / 69 | 65.0% / 73.8% | 65.9% (3.9%) | 73.7% (2.9%) |
| KGI | 122 | 95.1% | 121 / 121 | 100% / 100% | 98.3% (0.7%) | 98.2% (0.0%) |
| First Bank | 62 | 91.9% | 62 / 62 | 100% / 100% | 97.4% (0.0%) | 97.1% (0.0%) |
| Taishin | 60 | 98.3% | 60 / 60 | 100% / 100% | 97.1% (0.0%) | 97.0% (0.0%) |
| FEIB | 60 | 100% | 60 / 60 | 100% / 100% | 96.9% (0.0%) | 96.1% (0.0%) |

The weak Tesseract families gain the most. At the in-sample gate, the same basis as the Tesseract column, Mega rises from 28.5% to 100% with `common_old.onnx`. With `common.onnx`, Rakuten rises from 49.7% to 96.7%, O-Bank from 40.0% to 68.3%, and Yuanta Bank from no passing configuration to 73.8%. The strong families stay at or near full coverage.

Cross-validation is stricter. The held-out false-accept rate stays at or below 2% on Mega, KGI, First Bank, Taishin, FEIB, and Rakuten with `common.onnx`. It exceeds 2% on O-Bank (4.0% with `common.onnx`), Yuanta Bank (2.9%), Next Bank (5.3%), and Rakuten with `common_old.onnx` (2.3%). Those families need more labels or a stricter rule before ddddocr alone meets the gate.

The Yuanta Bank stage declares no in-page refresh, so a round ends after one challenge whether its answer is wrong or missing. Its shipped plan, replayed from the cached Tesseract candidates, submits an answer for 65 of 80 images, and 11 of those are wrong, so 54 of 80 rounds would succeed. The replay runs the plan's two `remove-interference-lines` strategies and applies the stage's confidence-only acceptance at 0.9, which takes the eligible candidate with the highest confidence. Its third strategy, grayscale output without preprocessing, is not in the cache. ddddocr reads 69 of 80 correctly with either model.

The Wilson 95% upper bounds of the false-accept rate at the in-sample gate are 4.5% (KGI) to 15.5% (Next Bank). The samples are too small to show a true rate below 2%, which is also true of the Tesseract families.

## Findings

- `common.onnx` is better on Rakuten, O-Bank, Next Bank, and Yuanta Bank. `common_old.onnx` is better on Mega. Neither model is better everywhere.
- ddddocr's own `confidence` is the mean of the highest probability over every frame, blank frames included. With it, no threshold passes the gate on O-Bank or Next Bank, and Mega's in-sample coverage falls to 89% with `common_old.onnx`. The minimum character probability of the constrained decoding is the usable signal.
- ddddocr's `set_ranges` drops characters outside the range after choosing the best character from its 8,210-symbol set. It does not choose within the range. The constrained decoding chooses within the range, and it gives equal or more exact answers on every bank.
- Accepting whenever the two models give the same answer, with no threshold, accepts 80% to 100% of each corpus. It accepted wrong answers on six of the nine corpora: 7 on O-Bank, 4 on Next Bank, 3 each on Mega and Yuanta Bank, 2 on Rakuten, and 1 on KGI. Model agreement alone is not a safe acceptance rule.

## Label review

On six images, both models and the recommended Tesseract configuration gave the same answer, and that answer differed from the confirmed label. The maintainer reviewed all six. The maintainer marked the labels on one Taishin, one First Bank, and two Rakuten images as wrong, and the engines' reading became the confirmed answer. The two O-Bank labels were right. They differ from the engines' reading only between `Q` and `0`. The tables above use the corrected labels.

## Limits

- The Python package is the reference. The App would run a TypeScript port on `onnxruntime-web`, which needs its own per-image parity check against these results.
- No live sign-in has submitted a ddddocr answer.
- The Tesseract strategy grid for Rakuten, KGI, and First Bank includes bank-specific foreground extraction. ddddocr used the raw image.
