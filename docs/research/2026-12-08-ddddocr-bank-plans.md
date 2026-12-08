# ddddocr-only CAPTCHA plans for the twelve banks

Evidence recorded on 2026-12-08. The corpora are private and outside the repository at `~/OctopusBeakCalibration/<bank>`. The maintainer labelled every image by hand. At the maintainer's request, an agent ran `evaluate` on the corpora. No agent assigned a label or opened an image, and the agent read only counts and rates. No bank request or sign-in was sent.

The maintainer chose to ship one recognizer, the ddddocr model that [ADR 0165](../adr/0165-the-local-solver-may-run-a-pretrained-captcha-recognizer.md) describes. Each bank's plan therefore has one attempt, `{ recognizer: "ddddocr" }`, under confidence-only acceptance. This note records the threshold each plan uses. The [ddddocr experiment](2026-12-08-ddddocr-captcha-experiment.md) compares the recognizer with the earlier Tesseract plans.

## Method

Each bank was evaluated with `npm run calibrate:captcha -- evaluate <bank> --engine ddddocr`. `evaluate` replays the cached `rec=ddddocr` candidates, which `prelabel` produced with the committed `common-alnum-fp16.onnx`. The threshold is `evaluate`'s recommendation: the highest coverage with a false-accept rate (FAR) of at most 2% over at least 20 accepts, ties to the higher threshold. The full-grid `evaluation.json` of each corpus was restored afterwards.

All numbers are in-sample. The threshold was chosen on the same images it is scored on, so the coverage is optimistic and the FAR may be low. The ddddocr experiment's cross-validation shows how far the held-out numbers move.

## Result

| Bank | Labels | Image size | Threshold | Coverage | Wrong | FAR | FAR Wilson 95% upper bound |
| --- | ---: | --- | ---: | --- | ---: | ---: | ---: |
| Mega | 200 | 100×49 | 0.85 | 92.0% (184) | 1 | 0.5% | 3.0% |
| Taishin | 60 | 120×36 | 0.90 | 100% (60) | 0 | 0% | 6.0% |
| Rakuten | 183 | 152×60 | 0.65 | 96.2% (176) | 2 | 1.1% | 4.0% |
| KGI | 122 | 98×25 | 0.99 | 100% (122) | 1 | 0.8% | 4.5% |
| First Bank | 62 | 67×29 | 0.70 | 100% (62) | 0 | 0% | 5.8% |
| O-Bank | 60 | 152×60 | 0.99 | 68.3% (41) | 0 | 0% | 8.6% |
| FEIB | 60 | 100×30 | 0.99 | 100% (60) | 0 | 0% | 6.0% |
| Yuanta Bank | 80 | 180×50 | 0.99 | 66.3% (53) | 0 | 0% | 6.8% |
| Fubon | 80 | 158×30 | 0.90 | 100% (80) | 0 | 0% | 4.6% |
| SinoPac | 80 | 120×40 | 0.60 | 96.3% (77) | 1 | 1.3% | 7.0% |
| HNCB | 80 | 100×50 | 0.50 | 93.8% (75) | 0 | 0% | 4.9% |
| Chunghwa Post | 80 | 142×48 | 0.95 | 73.8% (59) | 1 | 1.7% | 9.0% |

Coverage is accepted images divided by labelled images, with the accepted count in brackets. FAR is wrong answers divided by accepted images. Every corpus has one image size, and every label has the bank's declared answer length. Two Chunghwa Post images are labelled unreadable, and neither was accepted.

## Notes

- The HNCB stage declared no answer length. All 80 HNCB labels have four digits, and `evaluate` scored the plan with that length, so the stage now declares `expectedAnswerLength: 4`.
- The HNCB and Chunghwa Post corpora hold the image at its natural size. Their solver now reads the same pixels through a source owner that refuses any other size. Before this change it read a screenshot of the image's on-screen box.
- Rakuten and O-Bank no longer need OCR Agreement, and Fubon no longer needs agreement between its preprocessing strategies. One recognizer gives one candidate, so agreement-only acceptance cannot apply.
- The Rakuten and KGI plans were earlier fixed on a selection set and checked against held-out captures. These thresholds have no held-out check. In the experiment's cross-validation, held-out FAR stayed at or below 2% for Mega, Rakuten, KGI, First Bank, Taishin, and FEIB, and exceeded it for O-Bank (4.0%) and Yuanta Bank (2.9%). Fubon, SinoPac, HNCB, and Chunghwa Post were not cross-validated.
