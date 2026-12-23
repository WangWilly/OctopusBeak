# Cathay United Bank CAPTCHA calibration

Evidence recorded on 2026-12-22. The corpus is private and outside the repository at `~/OctopusBeakCalibration/cathay`. No account credentials or sign-in requests were sent during calibration.

## Login page

Cathay's login page (`/MyBank/`) asks for a five-digit image CAPTCHA. The findings below come from the page's own script and from tests on the live page with synthetic input.

- **Blank answer:** the page shows 「請輸入圖形驗證碼」, clears every field, changes the image, and submits nothing.
- **Wrong answer:** the page posts the answer to `/MyBank/Home/ChkImgCode` first. The reply is `False`, the page shows 「圖形驗證碼輸入錯誤」 in the field's `.error-msg`, clears every field, changes the image, and sends no sign-in. A wrong answer therefore never counts as a failed sign-in.
- **Refresh:** a click on the image calls `RefreshImgChkCode()`. It clears only the CAPTCHA field and assigns a new image source, so the sign-in details stay. This is the evidence [ADR 0046](../adr/0046-in-page-captcha-refresh.md) requires for an in-page refresh.
- **Switch:** the server renders the condition that turns the check on. Runs before 2026-12-21 signed in without an answer, so the workflow also accepts a form that has no CAPTCHA field.

## Corpus

The corpus has 80 images, each 70×22. An agent's script read them from the login page's image address and imported them. It did not use `collect`. The script requested about 120 images at about three a second, which is faster than the 2-second minimum in [the calibration guide](../agents/captcha-calibration.md). Use `collect` for any further images.

The maintainer labelled all 80 by hand. None was marked unreadable, and every answer is five decimal digits. No agent assigned or inferred labels.

## Result

The raw ddddocr reading is right on 46 of 80 images (57.5%). The table shows what the solver would submit at each threshold.

| Threshold | Accepted | Wrong | Coverage | FAR |
| ---: | ---: | ---: | ---: | ---: |
| 0.50 | 55 | 12 | 68.8% | 21.8% |
| 0.70 | 37 | 5 | 46.3% | 13.5% |
| 0.75 | 35 | 3 | 43.8% | 8.6% |
| **0.80** | **27** | **0** | **33.8%** | **0%** |
| 0.85 | 22 | 0 | 27.5% | 0% |
| 0.90 | 19 | 0 | 23.8% | 0% |
| 0.99 | 7 | 0 | 8.8% | 0% |

The workflow uses 0.8, the `evaluate` recommendation. It has the highest coverage that meets the gate of FAR at most 2% over at least 20 accepts. The Wilson 95% upper bound of its false-accept rate is 12.5%.

At 33.8% coverage, and if images are independent, a round of five images yields an answer 87% of the time, and a campaign of three rounds 99.8%. With one image a round, a campaign would yield an answer 71% of the time.

## Replay on a fixture page

A script ran the workflow's sign-in with the App's solver against a local page that behaves like Cathay's form. The page served images from the corpus at random and checked each answer against the maintainer's label. In 80 simulated syncs of up to three rounds, 79 signed in, 69 of them in the first round. The page refused no answer. The solver read all 80 images the same from the page's canvas as from the corpus file.

This replay uses the images that chose the threshold, so it shows that the parts work together. It does not measure accuracy on new images.

## Live syncs

The first live sync ran on 2026-12-23 at 08:11, after Cathay's overnight maintenance. The solver answered the first image, and `/MyBank/Home/ChkImgCode` replied `True`. The page then posted the sign-in to `/MyBank/Quicklinks/Home/NormalSignin`, and Cloudflare answered HTTP 403 with the page 「存取已被封鎖 | Access Blocked」. The bank therefore never judged the sign-in details.

The page lists three possible reasons and does not say which one applied: too many attempts in a short time, automated or unusual traffic, or a network location that is not permitted. The login page served that morning carries Cloudflare's JavaScript detection script. The page saved before the maintenance does not. An ordinary browser on the same network signed in later that morning, so the network location is not the reason.

A second sync at 09:25, with no debugging tool attached to its browser, also ended at the firewall. Cathay therefore appears to refuse the App's automated browser, although the page does not confirm it. The workflow reports this page as `source-access-challenged` and does not try again.

## Limits

- The threshold was chosen on the same images that measure it. There is no held-out set.
- The live evidence for the solver is two syncs that got past the CAPTCHA. No live sync has finished, because Cathay's firewall refuses the sign-in that follows.
