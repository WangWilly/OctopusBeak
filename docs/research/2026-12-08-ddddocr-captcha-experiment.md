# ddddocr on the labelled CAPTCHA corpora

Evidence recorded on 2026-12-08. The corpora are private and outside the repository at `~/OctopusBeakCalibration/<bank>`. The maintainer labelled every image by hand. No agent assigned a label or opened an image. The scripts reported counts. Six disagreements went to the maintainer for review, as Label review describes. No bank request or sign-in was sent.

[On-device recognizers for the text-CAPTCHA solver](2026-12-08-on-device-captcha-recognizers.md) lists ddddocr as the only CAPTCHA-trained candidate. This experiment measures it.

## Setup

- Recognizer: the ddddocr 1.6.1 Python package, MIT licensed, run as the reference implementation. Two models: `common_old.onnx` (13.6 MB, the default) and `common.onnx` (54.1 MB, `beta=True`).
- Input: the raw captured image. ddddocr resizes it to height 64 and converts it to grayscale. No bank-specific preprocessing.
- Decoding: greedy CTC over the blank symbol and the bank's allowed characters only. For an alphanumeric bank, the upper- and lower-case probabilities of a letter are summed. Each frame is renormalized over that reduced set. A character's confidence is its highest frame probability. The answer's confidence is the minimum over its characters. The answer is normalized as `normalizeCaptchaText` does.
- Scoring: the definitions of `evaluate.ts`. Coverage is accepted / total. The false-accept rate (FAR) is wrong / accepted. A wrong-length answer is never accepted. The gate is FAR at most 2% over at least 20 accepts.
- Thresholds chosen on the scored set are optimistic. Each model was therefore also scored with two-fold cross-validation: 50 random splits, a threshold chosen on one half (at least 10 accepts, FAR at most 2%), and the other half scored.
- Baseline: the recommendation in each corpus's latest `evaluation.json`, which searches the Tesseract strategy grid.

## Result

| Bank | Labels | Tesseract coverage | Exact answers, old / beta | In-sample gate, old / beta | Cross-validated coverage (FAR), old | Cross-validated coverage (FAR), beta |
| --- | ---: | --- | --- | --- | --- | --- |
| Mega | 200 | 28.5% | 196 / 191 | 100% / 93.0% | 96.5% (1.9%) | 93.6% (1.6%) |
| Rakuten | 183 | 49.7% | 167 / 174 | 85.2% / 96.2% | 78.4% (2.7%) | 85.6% (2.0%) |
| O-Bank | 60 | 40.0% | 51 / 52 | 48.3% / 68.3% | 51.5% (4.5%) | 71.6% (4.0%) |
| Next Bank image | 60 | no configuration passes | 45 / 49 | 35.0% / 43.3% | 33.0% (7.9%) | 47.3% (5.3%) |
| KGI | 122 | 95.1% | 121 / 121 | 100% / 100% | 98.3% (0.7%) | 98.2% (0.0%) |
| First Bank | 62 | 87.1% | 61 / 61 | 100% / 100% | 48.8% (3.3%) | 48.7% (3.3%) |
| Taishin | 60 | 98.3% | 59 / 59 | 100% / 100% | 48.3% (3.4%) | 48.7% (3.4%) |
| FEIB | 60 | 100% | 60 / 60 | 100% / 100% | 96.9% (0.0%) | 96.1% (0.0%) |

The weak Tesseract families gain the most. Mega rises from 28.5% to about 96%, Rakuten from 49.7% to about 86%, and O-Bank from 40% to about 72%. The strong families stay at or near full coverage.

First Bank and Taishin each have one wrong answer, and it is the same image for both models. When that image falls in the training half, no threshold passes the gate on 31 or 30 images, so half the folds accept nothing. Their cross-validated coverage reflects that one image, not a general weakness. Both images are on the review list below.

The Wilson 95% upper bounds of the false-accept rate at the in-sample gate are 4.5% (KGI) to 15.5% (Next Bank). The samples are too small to show a true rate below 2%, which is also true of the Tesseract families.

## Findings

- `common.onnx` is better on Rakuten, O-Bank, and Next Bank. `common_old.onnx` is better on Mega. Neither model is better everywhere.
- ddddocr's own `confidence` is the mean of the highest probability over every frame, blank frames included. With it, no threshold passes the gate on O-Bank or Next Bank, and Mega's in-sample coverage falls to 89% with `common_old.onnx`. The minimum character probability of the constrained decoding is the usable signal.
- ddddocr's `set_ranges` drops characters outside the range after choosing the best character from its 8,210-symbol set. It does not choose within the range. The constrained decoding chooses within the range, and it gives equal or more exact answers on every bank.
- Accepting whenever the two models give the same answer, with no threshold, accepts 80% to 100% of each corpus. It accepted 7 wrong answers on O-Bank and 4 on Next Bank, so model agreement alone is not a safe acceptance rule.

## Label review

On six images, both models and the recommended Tesseract configuration give the same answer, and that answer differs from the confirmed label: one each for Taishin and First Bank, and two each for Rakuten and O-Bank. The two O-Bank cases differ only between `Q` and `0`. These were shown to the maintainer for review. The tables above use the labels as they stood before that review.

## Limits

- The Python package is the reference. The App would run a TypeScript port on `onnxruntime-web`, which needs its own per-image parity check against these results.
- Yuanta Bank is not included. Its 80 captures have no confirmed labels yet.
- No live sign-in has submitted a ddddocr answer.
- The Tesseract strategy grid for Rakuten, KGI, and First Bank includes bank-specific foreground extraction. ddddocr used the raw image.
