# The App downloads the Full browser when the person agrees

Status: accepted

Settles the packaging follow-up that [ADR 0178](0178-cathay-login-runs-full-chromium-new-headless.md) left open. The installer payload of [ADR 0033](0033-browser-runtime-profiles.md) does not change.

Cathay's sign-in needs full Chromium in new headless mode, and the packaged App ships only the headless shell. A development build finds the full browser in Playwright's cache, so Cathay syncs there and nowhere else: in a packaged App every Cathay sync and device registration would stop because the browser is not there.

**The App downloads the Full browser from Google the first time a source needs it, only after the person agrees, and uses it only when it is exactly the build this version of the App pins.**

- **What is downloaded.** Playwright's full Chromium for macOS arm64 is Google's Chrome for Testing. The App downloads that ZIP from Google's public bucket, 187 MB, 372 MB unpacked. `FULL_BROWSER_BUILD` pins the version, size and sha256. The version is the one Playwright drives, and a check fails when they differ, so a Playwright update that forgets the browser does not pass CI. `scripts/full-browser-build.ts` prints the new values.
- **Only the person starts it.** Sign-in settings show what is downloaded, from where, and both sizes, above a Download browser button. While the browser is missing, a sync started from a source's own button opens that panel instead, and Source device registration waits for it. The first-run guide goes back to its sign-in step, where the panel is. Nothing else downloads. Sync all and a Scheduled collection still start the source's run, which ends as `browser-download-required`, a User-action failure that leads to the same panel.
- **Only the pinned build runs.** The download uses the App update's streaming code ([ADR 0083](0083-automatic-updates-from-github-releases.md)): Node's `fetch`, a 60-second stall limit, whole-percent progress, and a `.partial` name until size and sha256 match. `ditto` then unpacks into another `.partial` folder, and only a whole browser gets the version's name, `<userData>/browsers/<version>`. A ZIP that did not unpack stays until the next launch, so trying again does not download it again. The App does not check the unpacked files again; when a run cannot start the browser, sign-in settings offer the same download to replace it.
- **One version on disk.** At launch the App deletes everything in that folder except the pinned version. An App update that brings a new Chromium therefore asks for the download again.
- **Where the browser comes from is not the profile's concern.** The Browser execution profile says that it requires the Full browser. The browser host finds the executable: the App's own download first, then Playwright's, which exists only in development. The launch passes that path instead of Playwright's `chromium` channel; Playwright uses the channel only to choose the executable, so the launched browser and its arguments are the same and the `cathay-login` profile stays at revision 5.

## Considered options

- **Ship it in the installer.** Rejected. The compressed build adds about 170 MB to a 330 MB installer and to every update, for people who never sync Cathay. Google's Terms of Service do not permit distributing part of its software, and we found no licence for Chrome for Testing that does. This is our reading, not legal advice.
- **Use the Google Chrome that is already installed.** Rejected. Not everyone has it, and it updates itself, so it would drift from the version Playwright is tested with and from the User-Agent the profile derives.
- **Download without asking, at first launch or before a scheduled sync.** Rejected. It spends the person's bandwidth and disk on something they may not use, and adds a request to Google that they did not agree to.
- **Run `playwright install` from the App.** Rejected. The packaged App has Electron's RunAsNode fuse off, so it cannot run Playwright's command line, and that command reports no progress the page could show.
- **Make the headless shell pass.** Already rejected in ADR 0178.

## Consequences

- A person who syncs Cathay downloads 187 MB once, and again after an App update that changes Chromium. Until they do, scheduled Cathay syncs do not run and say why.
- The App makes a new kind of request, to `storage.googleapis.com`. It carries no data and no identifier. Google sees the connecting address, as for any download. `PRODUCT.md`, `README.md` and `README.en.md` name it.
- The browser contacts Google by itself every time it runs, a Scheduled collection included. The headless shell does not. With Playwright's default switches and every connection refused, Chromium 151 asked for `android.clients.google.com/checkin`, `accounts.google.com/ListAccounts`, `www.google.com/async/folae` and `clients2.google.com/time`. We did not read what those requests carry, so the documents say only that they happen. More switches could stop them, but they would change the `cathay-login` profile and need a new sign-in check against Cathay.
- `browser-download-required` is a new Failure code. The receiver of [ADR 0078](0078-opt-in-anonymous-daily-usage-ping.md) and [ADR 0081](0081-error-reports-sent-by-hand.md) stores a Failure code it does not know as `other` and refuses nothing, so a release does not wait for it. Its list needs the code only to show it by name.
- If Google removes a pinned build, the download fails for people who do not have it yet, and a new App version must pin another.
- The pin covers macOS arm64, the only platform the App ships for. Development on another platform uses Playwright's own full Chromium.
