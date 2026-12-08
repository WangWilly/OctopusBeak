# On-device recognizers for the text-CAPTCHA solver

Desk research recorded on 2026-12-08. No CAPTCHA image was opened, labelled, or passed to a model. No bank request was sent. Package sizes come from registry tarballs unpacked outside the repository or from the installed `node_modules`, for darwin-arm64 only.

This survey predates the [ddddocr experiment](2026-12-08-ddddocr-captcha-experiment.md), which ran ddddocr on the labelled corpora, including Yuanta Bank, and found `common.onnx` better than `common_old.onnx` on most weak families. Where the two notes differ, the experiment's measurements replace this note's expectations.

Each claim carries a tag. **[M]** is measured on this machine. **[R]** is reported by the linked source. **[I]** is inferred.

## Question

Which on-device recognizers could raise coverage of the Local Verification Solver, and what would each cost in size, labels, and fit with the current constraint?

## Constraint and baseline

The **Local verification solver** entry in `CONTEXT.md` allows deterministic preprocessing, the bundled Tesseract OCR runtime, and a local speech recogniser. It says the solver "does not ship provider-trained models, custom neural recognizers, PaddleOCR, or another heavyweight OCR runtime". The **Remote verification solver** entry names "provider-specific trained models, heavyweight OCR, calibrated ensembles" as its scope. This note reports fit against both entries and takes no position on the constraint.

The current pipeline is tesseract.js 7.0.0 running `OEM.LSTM_ONLY` with `eng` [M]. Confidence is the mean of Tesseract's per-symbol confidences (`meanSymbolConfidence` in `text-captcha-solver.ts`) [M]. Calibrated results so far, from the existing research notes [M]:

| Bank | Confirmed labels | Best single strategy, any confidence | Coverage at the shipped family |
| --- | ---: | --- | --- |
| FEIB | 60 | 60/60 | 100% |
| Taishin | 60 | 58/60 | 96.7% |
| KGI | 122 | 58/62 on the first set | 90.2% |
| First Bank | 62 | 54/62 | 87.1% |
| Rakuten | 183 | 18/60 at first calibration | 48.6% |
| O-Bank | 60 | not recorded | 40.0% |
| Mega | 200 | 104/200 | 28% |
| Next Bank (image) | 60 | 10/60 | not calibrated, moved to audio |

An earlier offline sample of 30 Yuanta Bank captures returned an answer on 24, with accuracy unknown until labels existed. The weak families are Mega, Rakuten, O-Bank, and Next Bank's image challenge. Those are where another recognizer could matter.

## Comparison

| Candidate | License | Model size | Added runtime, darwin-arm64 | Offline | Confidence | Labels to use it | Latest release | Fit with constraint |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tesseract, bundled `eng` | Apache-2.0 | 5.2 MB best_int | none, 45 MB already shipped | yes once bundled | per symbol | none | tesseract.js 7.0.0, 2025-12-15 | fits |
| Tesseract legacy engine | Apache-2.0 | 23.5 MB `tessdata` eng | none | yes once bundled | per symbol | none | Tesseract 5.5.5, 2026-11-26 | fits |
| Tesseract fine-tuned per family | Apache-2.0 | about 4 to 15 MB [I] | none | yes | per symbol | per-family lines | tesstrain | conflicts: provider-trained |
| Apple Vision `VNRecognizeTextRequest` | part of macOS | 0 shipped | 0.8 MB addon or 2.5 MB helper | yes | per string, coarse | none | OS | fits "does not ship"; not an enumerated method |
| ddddocr `common_old.onnx` | MIT | 13.6 MB | 0.3 to 89 MB, see runtimes | yes | per CTC frame | none | 1.6.1, 2026-03-11 | conflicts: neural recognizer plus ONNX runtime |
| PP-OCRv5 mobile rec | Apache-2.0 | 7.8 MB en, 16.5 MB multi | same as ddddocr | yes | per char, mean | none | PaddleOCR 3.8.0, 2026-12-03 | conflicts: PaddleOCR is named |
| PARSeq-tiny | Apache-2.0 | 24.1 MB checkpoint | ONNX runtime plus own export | yes | per char | none | v1.0.0, 2022-07-15 | conflicts |
| TrOCR-small-printed | MIT | 63.6 MB int8 ONNX | ONNX runtime or transformers.js | yes | per token | none | card 2024-05-27 | conflicts: heavyweight |
| MGP-STR base | Apache-2.0 | 85 to 592 MB ONNX | ONNX runtime | yes | per char | none | card 2023-12-11 | conflicts: heavyweight |
| EasyOCR `english_g2` CRNN | Apache-2.0 | 14.0 MB zip | PyTorch, no official ONNX | yes | per sequence | none | 1.7.2, 2024-09-24 | conflicts |
| Small CNN per family | own | under a few MB [I] | 0 to 15 MB, see runtimes | yes | per char softmax | hundreds per family | n/a | conflicts: provider-trained |

Sources for each cell are in the sections below.

## OS-provided OCR on macOS

`VNRecognizeTextRequest` is available from macOS 10.15 [R](https://developer.apple.com/documentation/vision/vnrecognizedtext/confidence). Apple states that "all of Vision's processing happens on the user's device" [R](https://developer.apple.com/documentation/vision/recognizing-text-in-images). The accurate path, the default, "uses a neural network to find text in terms of strings and lines". The fast path finds characters and uses "a small machine learning model" [R](https://developer.apple.com/documentation/vision/recognizing-text-in-images). A Swift-only `RecognizeTextRequest` exists from macOS 15 [R](https://developer.apple.com/documentation/vision/recognizetextrequest).

Results are `VNRecognizedTextObservation` objects. `topCandidates(_:)` returns up to 10 strings sorted by confidence [R](https://developer.apple.com/documentation/vision/vnrecognizedtextobservation/topcandidates(_:)). Each `VNRecognizedText` has one `confidence` in 0.0 to 1.0 for the whole string [R](https://developer.apple.com/documentation/vision/vnrecognizedtext). Per-character confidence is not exposed; only a per-range bounding box is [R](https://developer.apple.com/documentation/vision/vnrecognizedtext). Apple also says 1.0 can mean the observation "doesn't support or assign meaning to confidence" [R](https://developer.apple.com/documentation/vision/vnobservation/confidence). A developer forum post reports that `.accurate` confidences are "generally either 0.5 or 1.0, and rarely 0.3", and that `.fast` gives varied values with lower accuracy [R](https://developer.apple.com/forums/thread/695693). No Apple reply confirms it.

Short digit strings:

- There is no character whitelist. The request has `recognitionLanguages`, `usesLanguageCorrection`, `customWords`, `minimumTextHeight`, and `recognitionLevel` only [R](https://developer.apple.com/documentation/vision/vnrecognizetextrequest).
- `customWords` is ignored when `usesLanguageCorrection` is false [R](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/customwords). Random digits need language correction off, so there is no way to bias toward a digit set [I].
- `minimumTextHeight` defaults to 1/32 of the image height [R](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/minimumtextheight). CAPTCHA glyphs fill most of the height, so this is not a limit [I].
- The solver already normalizes to the charset and rejects a wrong length (`normalizeCaptchaText`, `isStructurallyValid`) [M]. That post-filter would apply to Vision output unchanged.
- No primary-source evaluation of Vision on CAPTCHAs or noisy digit strings was found. Accuracy is unknown until it runs on the labelled corpora.
- The model is versioned by the OS. `VNRecognizeTextRequestRevision1` to `Revision3` exist [R](https://developer.apple.com/documentation/vision/vnrecognizetextrequest). A calibration could drift after a macOS update unless the request pins a revision [I].

The Electron main process cannot call Objective-C or Swift directly. Three routes exist:

- `@napi-rs/system-ocr` 1.2.0, MIT, published 2026-09-14. Its darwin-arm64 package is a 612 KB `.node` plus a 231 KB `librecognize_documents.dylib` [M]. It uses `RecognizeDocumentsRequest` on macOS 26 and later, else `VNRecognizeTextRequest` [M, `index.d.ts`]. It exposes only accuracy and languages. The binary sets `usesLanguageCorrection` and `minimumTextHeight` itself [M, symbol strings]. Its `confidence` is the average over observations [M].
- `mac-ocr` 1.2.1, MIT, published 2026-10-17. It wraps a 2.49 MB universal Swift binary [M]. It exposes `languageCorrection: false` and per-observation confidence [M].
- An in-repository Objective-C++ N-API addon or Swift helper. This gives control of `usesLanguageCorrection`, `recognitionLevel`, the revision, and `topCandidates(10)` [I]. Release builds are signed and notarized through `osxSign` and `osxNotarize` in `forge.config.cjs` [M], so a new binary joins that signing path [I].

`@cherrystudio/mac-system-ocr` 0.2.7 is an N-API module that builds from source and returns per-observation confidence [M]. Its last publish was 2025-11-11 [M].

Fit: Vision ships no model and no runtime, so it does not hit the "does not ship" clause. It is a neural recognizer, though not custom, and it is not one of the methods the entry enumerates [I].

Two related paths do not help. Chromium's `TextDetector` on macOS uses `CIDetectorTypeText` and returns bounding boxes with no text [M](https://chromium.googlesource.com/chromium/src/+/HEAD/services/shape_detection/text_detection_impl_mac.mm). Vision can also run a Core ML model through `VNCoreMLRequest`, and Vision forwards that model's confidence unnormalized [R](https://developer.apple.com/documentation/vision/vnobservation/confidence). That is a zero-runtime host for a per-family model (see below) [I].

## Pretrained CAPTCHA models: ddddocr

ddddocr is an offline CAPTCHA recognition SDK, MIT licensed [R](https://github.com/sml2h3/ddddocr). Its README says it was trained "通过大批量生成随机数据" (on large volumes of randomly generated data) with `dddd_trainer` and PyTorch, and runs on onnxruntime [R](https://github.com/sml2h3/ddddocr). The 1.6.1 wheel, published 2026-03-11 [R](https://pypi.org/project/ddddocr/1.6.1/), contains [M]:

- `common_old.onnx`, 13.6 MB, the default model.
- `common.onnx`, 54.1 MB, used with `beta=True`.
- `common_det.onnx`, 20.1 MB, a detector not needed here.
- A charset of 8210 symbols for each model.

Preprocessing is grayscale, height 64, width scaled to keep the aspect ratio [M, `core/ocr_engine.py`]. Decoding is CTC [M]. `set_ranges("0123456789")` restricts the decoded characters [R](https://github.com/sml2h3/ddddocr). With `probability=True` the library returns the per-frame softmax matrix. Its own `confidence` is the mean of the per-frame maximum over all frames, blanks included [M, `_process_probability_output`]. That value is a weak acceptance signal. A port would compute its own score from the non-blank frames, such as the minimum per-character probability [I].

The README gives no accuracy figure. Its FAQ entry for low accuracy suggests the beta model or a narrower charset [R](https://github.com/sml2h3/ddddocr). No independent benchmark was found. Accuracy on these bank families is unknown.

Node ports exist. `ddddocr-node` 2.3.0 depends on `onnxruntime-node` 1.15, `onnxruntime-web`, and `@tensorflow/tfjs`, 88 MB unpacked [M](https://www.npmjs.com/package/ddddocr-node). Running the `.onnx` file directly on a chosen runtime is lighter [I]. `dddd_trainer` can fine-tune a custom model; its last commit is 2025-03-06 [M](https://github.com/sml2h3/dddd_trainer). The README notes that custom models do not return probabilities through the library [R](https://github.com/sml2h3/ddddocr).

Fit: no provider-specific training is needed to use it. It is a shipped third-party neural recognizer and needs an ONNX runtime, so it conflicts with the constraint as written [I].

## General text-recognition models

All of these target natural scene or document text. None reports CAPTCHA results. Transfer to interference lines and grids is unknown [I].

- **PP-OCRv5 mobile rec.** Apache-2.0 [R](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec). PaddlePaddle publishes ONNX exports: `en_PP-OCRv5_mobile_rec_onnx` at 7.8 MB and the multilingual `PP-OCRv5_mobile_rec_onnx` at 16.5 MB [M](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx). The English model reports 85.3% line accuracy on PaddleOCR's own set, where one wrong character fails the line [R](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec). `CTCLabelDecode` keeps per-character probabilities and returns their mean as the line score [M](https://github.com/PaddlePaddle/PaddleOCR/blob/main/ppocr/postprocess/rec_postprocess.py). PaddleOCR 3.8.0 was released 2026-12-03 [M](https://github.com/PaddlePaddle/PaddleOCR/releases). The constraint names PaddleOCR.
- **PARSeq.** Apache-2.0 for most code [R](https://github.com/baudm/parseq). It reports 91.9% on STR benchmarks trained on synthetic data and 96.0% trained on real data [R](https://arxiv.org/abs/2207.06966). The `parseq_tiny` checkpoint is 24.1 MB [M](https://github.com/baudm/parseq/releases/tag/v1.0.0). There is no published ONNX file; the FAQ points to an export recipe in issue #12 [R](https://github.com/baudm/parseq). `tokenizer.decode` returns per-character probabilities [R](https://github.com/baudm/parseq). The last commit is 2024-04-24 [M].
- **TrOCR-small-printed.** The model card states no license; the source repository `microsoft/unilm` is MIT [M](https://github.com/microsoft/unilm). It is fine-tuned on SROIE receipts [R](https://huggingface.co/microsoft/trocr-small-printed). The int8 ONNX export is a 23.1 MB encoder plus a 40.5 MB merged decoder [M](https://huggingface.co/Xenova/trocr-small-printed). It decodes word pieces autoregressively, so confidence is per token, not per character [R](https://arxiv.org/abs/2109.10282).
- **MGP-STR base.** Apache-2.0 repository [M](https://github.com/AlibabaResearch/AdvancedLiterateMachinery). It reports 93.35% average on standard benchmarks [R](https://arxiv.org/abs/2209.03592). ONNX files range from 84.8 MB (q4f16) to 592 MB (fp32) [M](https://huggingface.co/onnx-community/mgp-str-base). Too large for the benefit.
- **EasyOCR `english_g2`.** Apache-2.0. A CRNN with CTC decoding, trained on synthetic text [R](https://github.com/JaidedAI/EasyOCR). The weights are a 14.0 MB zip of a PyTorch `.pth` [M](https://github.com/JaidedAI/EasyOCR/blob/master/easyocr/config.py). There is no official ONNX export. The last release is 1.7.2, 2024-09-24 [M].

All five conflict with "another heavyweight OCR runtime" or name PaddleOCR directly [I].

## Small models trained per family

A fixed-length multi-head CNN or a CRNN with CTC fits one family. Published label needs:

- Ye et al., CCS 2018, train a base solver on GAN-synthesized CAPTCHAs, then fine-tune it "on a small set of real captchas", across 33 schemes [R](https://eprints.whiterose.ac.uk/151526). The 3E-Solver paper states that this work used 500 labelled samples [R](https://www.ijcai.org/proceedings/2022/530).
- 3E-Solver, IJCAI 2022, uses 500 labelled plus 5000 unlabelled images per scheme. Supervised only, 500 labels gave 22.4% (Google) and 45.1% (Microsoft). Adding 5000 unlabelled images raised them to 76.4% and 96.4% [R](https://www.ijcai.org/proceedings/2022/530). These schemes overlap and occlude glyphs, which is harder than digit-only bank images [I].
- Deep-CAPTCHA trains on 500,000 generated CAPTCHAs and reports 98.94% on its numeric test set [R](https://arxiv.org/abs/2006.08296). The test set appears to come from the same generator, so this is in-distribution accuracy [I].
- Le, Baydin, and Wood train on synthetic data only and report breaking real Facebook and Wikipedia CAPTCHAs [R](https://arxiv.org/abs/1703.00868).
- The Keras CRNN-CTC example uses 1040 labelled images with a 90/10 split and reports no accuracy figure [M](https://github.com/keras-team/keras-io/blob/master/examples/vision/captcha_ocr.py).

Synthetic data is credible when a generator reproduces the family's font, noise, and geometry. Ye et al. then fine-tune on 500 real labels [R](https://www.ijcai.org/proceedings/2022/530). Here, building a generator means studying the images. The project forbids agents from doing that, so the maintainer would design each generator [I]. Current corpora hold 60 to 200 labels per bank [M], below the 500 these papers use.

Confidence is a per-character softmax, which suits the threshold policies [I]. Runtime options are in the next section. A tiny model can also run through Core ML in the Vision helper with no added runtime [I].

Fit: this is a provider-trained model, which the constraint excludes. It matches the Remote Verification Solver's stated scope [I].

## Better use of Tesseract

- **Bundle the traineddata.** tesseract.js downloads `eng` from `cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int` when `langPath` is unset [M, `src/worker-script/index.js`](https://github.com/naptha/tesseract.js/blob/master/src/worker-script/index.js). In Node, `langPath` may be a local directory [M]. ADR 0013 rejects first-run CDN download for models. Bundling 5.2 MB under ADR 0013's Git LFS rule removes the network dependency and the 60-second worker-ready timeout path [I].
- **Alternative `eng` models.** `tessdata_fast` eng is 4.1 MB, `tessdata_best` eng is 15.4 MB, and `tessdata` eng (legacy plus LSTM) is 23.5 MB [M](https://github.com/tesseract-ocr/tessdata_fast). The fast and best files were last changed in 2017 [M]. Each is a distinct recognizer weight set, so each can serve as a distinct strategy for OCR Agreement [I].
- **Legacy engine.** It needs `legacyCore: true` and `legacyLang: true` in `createWorker` [R](https://github.com/naptha/tesseract.js/blob/master/docs/api.md). `tesseract.js-core` already ships the non-LSTM wasm variants (3.45 MB each) [M], so only the legacy traineddata is new. The legacy classifier differs from the LSTM, which makes agreement between them more informative than agreement between two page-segmentation modes [I].
- **Digit models.** No official digit traineddata exists. A third-party `digits.traineddata` (11.3 MB) in `Shreeshrii/tessdata_shreetest` was last pushed in 2019 and has no license field [M](https://github.com/Shreeshrii/tessdata_shreetest). It is not CAPTCHA-trained.
- **Fine-tune per family.** Tesseract's guide says fine-tuning "may work with even a small amount of training data" for an unusual font [R](https://github.com/tesseract-ocr/tessdoc/blob/main/tess5/TrainingTesseract-5.md). `tesstrain` takes line images with `.gt.txt` transcriptions and `START_MODEL` to fine-tune [R](https://github.com/tesseract-ocr/tesstrain). The calibration corpus already pairs images with confirmed answers [M]. This adds no runtime, but the result is a provider-trained model [I].

## Runtimes for the Electron main process

| Runtime | Version | darwin-arm64 cost | Notes |
| --- | --- | --- | --- |
| `sherpa-onnx-node` | 1.13.7 installed, 2.0.3 latest | already shipped | no generic model API [M] |
| `libonnxruntime.dylib` from sherpa, custom addon | ORT 1.28.1 | about 0.3 MB addon [I] | needs own N-API code [I] |
| `onnxruntime-node` | 1.31.1 | 88.9 MB | dylib shipped twice [M] |
| `onnxruntime-web` wasm | 1.31.1 | 14.9 MB | single-threaded in Node [M] |
| `@huggingface/transformers` | 4.3.2 | ORT-node plus ORT-web plus `sharp` | downloads models by default [M] |
| TensorFlow.js | 4.22.0 | 0.3 to 0.4 MB wasm plus `tfjs-core` | last release 2024-10-21 [M] |
| `@techstark/opencv-js` | 5.0.0-release.1 | 13.3 MB | no `dnn` in this build [M] |
| Vision and Core ML | macOS | 0 MB | needs an addon or helper [I] |

- **sherpa-onnx-node.** Version 1.13.7 exports speech, TTS, VAD, diarization, and resampler classes only. Version 2.0.3 adds `ForcedAligner` and `OfflineSourceSeparation` [M]. Neither runs an arbitrary ONNX model through its public API [M]. Its `libonnxruntime.dylib` (ORT 1.28.1, 29 MB) exports `OrtGetApiBase` and the CoreML execution provider symbol [M]. `OrtApiBase::GetApi` returns null when the runtime is older than the header version [R](https://github.com/microsoft/onnxruntime/blob/main/include/onnxruntime/core/session/onnxruntime_c_api.h). A small addon built against ORT 1.28 headers could load an extra model with no new runtime, but it ties the addon to each sherpa upgrade [I].
- **onnxruntime-node.** The darwin-arm64 folder holds `libonnxruntime.1.31.1.dylib` and `libonnxruntime.1.dylib`, both 45.3 MB, plus a 0.32 MB binding [M]. The registry lists 307.6 MB unpacked across platforms [M](https://www.npmjs.com/package/onnxruntime-node).
- **onnxruntime-web.** The README says Node.js supports only the single-threaded `wasm` execution provider [M](https://www.npmjs.com/package/onnxruntime-web). The `node` export, `ort.node.min.mjs` (29 KB), loads `ort-wasm-simd-threaded.mjs` and its 14.8 MB `.wasm` from its own directory [M]. No native code to sign. The full package is 150.6 MB unpacked, so packaging would keep only those files [I].
- **transformers.js.** It depends on `onnxruntime-node` 1.30.0, an `onnxruntime-web` dev build, and `sharp` [M](https://www.npmjs.com/package/@huggingface/transformers). In Node it uses `onnxruntime-node` [M, `src/backends/onnx.js`]. `env.allowRemoteModels` defaults to true and `remoteHost` defaults to the Hugging Face Hub [M, `src/env.js`]. It supports TrOCR and MGP-STR [M]. It adds cost over plain ORT with no benefit for a CTC model [I].
- **TensorFlow.js.** `@tensorflow/tfjs-node` downloads `libtensorflow_r2_7_darwin_arm64_cpu.tar.gz` from `storage.googleapis.com` at install [M](https://github.com/tensorflow/tfjs/blob/master/tfjs-node/scripts/install.js). `tfjs-backend-wasm` ships 0.31 to 0.44 MB wasm files [M], but `tfjs-core` is 37.1 MB unpacked [M]. Models use the TF.js format, so an ONNX model needs conversion [I]. No release since 4.22.0 on 2024-10-21 [M].
- **OpenCV.js.** The popular npm build is one 13.3 MB `opencv.js` with no `readNet` symbols, so it has no `dnn` module [M](https://www.npmjs.com/package/@techstark/opencv-js).

## Recommendation

1. **Apple Vision as a second, distinct recognizer. Top recommendation.** It adds under 1 MB, ships no model, and runs offline. Its main value is OCR Agreement with Tesseract: two unrelated engines agreeing is stronger evidence than two Tesseract page-segmentation modes agreeing [I]. The policies for Fubon, Rakuten, O-Bank, and KGI already accept on agreement [M]. Its confidence is per string and reportedly coarse, so confidence-only acceptance on Vision alone needs calibration before use. Prefer an in-repository addon that turns off `usesLanguageCorrection` and pins the request revision.
2. **ddddocr `common_old.onnx` on `onnxruntime-web`. Second.** It is the only candidate trained for CAPTCHAs, and it needs no labels. With `onnxruntime-web` the cost is 13.6 MB model plus 14.9 MB runtime and no new native binary [M]. The sherpa dylib route costs less in size but adds native code [I]. It needs the constraint to change, so adopt it only if the experiment shows a clear gain over option 1.
3. **Tesseract hygiene. Do regardless.** Bundle the `eng` traineddata through `langPath` to remove the CDN dependency. Add the legacy engine or `tessdata_best` as extra distinct strategies for agreement. No runtime or constraint change.

Defer the general models, which are larger with no CAPTCHA evidence, and per-family training, which needs hundreds of labels per family and the constraint change. Revisit per-family training only for a high-value family where options 1 and 2 both fail the gate.

## Deciding experiment

Use the corpora that already hold confirmed labels: `mega` (200), `rakuten` (183), `kgibank` (122), `firstbank` (62), `taishin` (60), `obank` (60), `feib` (60), and the Next Bank image set (60). Add `yuantabank` when its labels exist.

1. Extend the development-only `prelabel` to record extra cached candidates under new strategy labels. Suggested labels are `engine=vision-accurate`, `engine=vision-fast`, `engine=ddddocr-common-old`, `engine=tesseract-legacy`, and `engine=tesseract-best`. Each runs on the raw image and on the existing grid's preprocessed image. `evaluate` currently maps labels back to `STRATEGY_GRID` entries [M, `evaluate.ts`], so it needs the same extension. The installer does not include this tool, so the experiment needs no production change or constraint change.
2. Run `npm run calibrate:captcha -- prelabel <bank>`, by the maintainer or by an agent at the maintainer's request. No agent opens an image or assigns a label.
3. Freeze the engine settings before scoring. Run `npm run calibrate:captcha -- evaluate <bank>`. It replays cached candidates through `solveVerificationChallenge` for singles, pairs, and triples under each policy and threshold [M].
4. Compare coverage at the existing gate: observed FAR at most 2% over at least 20 accepts. Report it for each new engine alone and for each new engine paired with the shipped family's strategies. Confirm the winner on the held-out Rakuten (60) and KGI (60) subsets.

Decision rule:

- Choose Vision if a Vision plus Tesseract pair raises coverage at the gate on at least two of Mega, Rakuten, O-Bank, and Yuanta Bank.
- Choose ddddocr if it beats the best Vision configuration at the gate by a clear margin on those families. A margin of 10 points of coverage is a reasonable bar [I].
- If neither passes the gate on a family, that family stays where it is. Consider per-family training for it only, sized at 500 or more labels.

## Limits

- This survey ran no candidate on any CAPTCHA. The experiment note has the measurements.
- The Vision confidence quantization comes from one forum report, not from Apple.
- Model sizes are file sizes. Runtime memory and latency were not measured.
- `onnxruntime-node` sizes are for 1.31.1. PR #582 removed 1.27.0, whose package held 259 MB for all platforms and 74 MB for darwin-arm64.
