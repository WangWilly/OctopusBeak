# Desktop Release

OctopusBeak desktop releases use Electron Forge.

Current automated release target: macOS arm64. The workflow produces a DMG and ZIP, signs and notarizes the app, verifies the bundle, uploads both installers with a SHA-256 checksum file, and publishes the GitHub Release only after the build succeeds. Windows x64 and Linux x64 are future targets and are not enabled yet.

Each release also carries `OctopusBeak-arm64.dmg`, an unversioned copy of its DMG listed in `SHA256SUMS.txt`. The website's download buttons link to `releases/latest/download/OctopusBeak-arm64.dmg`, which GitHub redirects to that file in the newest published release, so a release without it breaks every download button on the site.

Each release also carries `update-feed-darwin-arm64.json`, listed in `SHA256SUMS.txt`. Installed Apps read it from `releases/latest/download/update-feed-darwin-arm64.json` to find a newer version and, when the person asks, download the release's `OctopusBeak-darwin-arm64-<version>.zip` (ADR 0083). The feed is the App's own format, `{ "schema": 1, "version", "name", "pubDate", "url", "size", "sha256" }`; the App refuses a ZIP whose size or sha256 differs. `scripts/update-feed.mjs` writes it from the package version and the built ZIP, and fails when that ZIP is missing from `out/make`. A ZIP replaced after the feed was written fails every download until the feed is written again. A release without the feed leaves every installed App on its current version. Because `releases/latest` skips drafts and prereleases, an App is offered a version only once its release is published.

## Automated GitHub Release

Use the `Release Electron` workflow from the `main` branch. The `new-release` operation runs the release preflight, then accepts a `patch`, `minor`, or `major` version increment. The workflow uses npm's default version commit and `vX.Y.Z` tag, pushes both to `main`, builds the signed macOS arm64 artifacts, creates a Draft GitHub Release with generated notes, uploads the installers, the update feed, and `SHA256SUMS.txt`, and publishes the Draft only after all checks pass.

The `retry` operation accepts an existing `vX.Y.Z` tag. It validates that the tag is unchanged, matches the package version, and is reachable from `main`, then rebuilds that exact version without creating another commit or tag. A published Release cannot be retried; a Draft Release is reused and same-named assets are replaced.

The workflow references the protected `release` Environment. Configure it with required reviewer approval and these secrets:

```text
MACOS_CERTIFICATE_BASE64
MACOS_CERTIFICATE_PASSWORD
APPLE_ID
APPLE_APP_SPECIFIC_PASSWORD
APPLE_TEAM_ID
OCTOPUSBEAK_USAGE_PING_URL
```

`OCTOPUSBEAK_USAGE_PING_URL` is the usage statistics endpoint of [ADR 0078](adr/0078-opt-in-anonymous-daily-usage-ping.md), `https://<worker host>/v1/ping`. The build embeds it in the main process; the source never names it. The release fails when it is missing, because an app built without it never asks for or sends usage statistics. Local builds without the variable behave the same way.

The repository's `main` branch policy must allow this workflow's `GITHUB_TOKEN` to push the version commit and tag. If branch protection requires pull requests for every change, this direct-release workflow will stop at the push step without creating a remote version.

The previous tag-triggered `release-macos.yml` workflow was retired so a release tag cannot start a second competing release process.

Desktop app runtime state lives in:

```text
~/Library/Application Support/OctopusBeak/
```

## Local Unsigned Build

```bash
npm run desktop:package
open out/*/OctopusBeak.app
```

Use this for local smoke testing only.

The unpacked app is created under:

```text
out/OctopusBeak-darwin-arm64/OctopusBeak.app
```

The production package includes Playwright's Chromium headless shell and FFmpeg support files. The browser preparation command installs with `--only-shell` into Playwright's project-local payload directory, then removes leftover full Chromium, Firefox, WebKit, and stale entries from that directory. Electron Forge also excludes those entries if a package is built from a directory containing them. The cleanup is limited to `node_modules/playwright-core/.local-browsers`; it does not touch the developer's default Playwright cache.

A source that requires the Full browser uses one the App downloads from Google ([ADR 0182](adr/0182-the-app-downloads-the-full-browser-when-the-person-agrees.md)). After a Playwright update that changes Chromium, `electron/full-browser-install.check.ts` fails until `FULL_BROWSER_BUILD` in `src/lib/automation/full-browser.ts` holds the new build. This prints it:

```bash
node --experimental-strip-types scripts/full-browser-build.ts
```

Before packaging, verify payload selection and the install locator:

```bash
npm run check:desktop-browser-payload
npm run desktop:install-browsers
```

After packaging, run `npm run desktop:packaged-browser-smoke -- --app-root <app-or-resources-app-path>` to launch both the bundled Playwright browser and the packaged App's workflow worker against a local fixture. The App fixture checks one completed run and one cancelled run through the real browser host, validates the browser profile identity, and confirms page, runtime profile, and temporary user data cleanup. On macOS, pass `out/OctopusBeak-darwin-arm64/OctopusBeak.app`; on Linux or Windows, pass the unpacked `resources/app` directory. This smoke uses only a temporary local HTTP server and never contacts a financial source.

The release workflow additionally runs:

```bash
node scripts/check-packaged-assets.mjs --app-root out/OctopusBeak-darwin-arm64/OctopusBeak.app/Contents/Resources/app
npm run desktop:packaged-browser-smoke -- --app-root out/OctopusBeak-darwin-arm64/OctopusBeak.app --recognition
```

The asset check compares every app LFS asset's size and SHA-256 with Git's LFS manifest; website-only `site/` assets are excluded. The recognition option checks that the package ships the ddddocr worker, model, and charset. Inside the actual packaged automation worker, it then reads synthetic digits with the ddddocr worker, runs speech-model inference on silence, and initializes the MPEG decoder. It checks model/native-runtime availability, not speech transcription accuracy. All these checks must pass before installer upload and publication.

The macOS arm64 package passed this smoke on 2026-09-29. It verified Chromium 151.0.7922.34, the actual shell executable inside the packaged browser root, and normal packaged-App worker success and cancellation. Linux and Windows package artifacts were not built in this phase.

## macOS Signing Identity

List installed signing identities:

```bash
security find-identity -p codesigning -v
```

The signing identity must include a `Developer ID Application` certificate for distribution outside the Mac App Store.

## Notarization Credentials

Store notarization credentials in the local keychain profile used by Forge:

```bash
xcrun notarytool store-credentials OctopusBeakNotary \
  --apple-id "$APPLE_ID" \
  --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_PASSWORD"
```

`APPLE_PASSWORD` is an app-specific password, not the normal Apple ID password.

## Signed Build

```bash
OCTOPUSBEAK_SIGN=1 OCTOPUSBEAK_NOTARY_PROFILE=OctopusBeakNotary npm run desktop:make
```

Forge signs and notarizes during packaging when `OCTOPUSBEAK_SIGN=1`.

Release artifacts are written to:

```text
out/make/OctopusBeak-0.1.0-arm64.dmg
out/make/zip/darwin/arm64/OctopusBeak-darwin-arm64-0.1.0.zip
```

## Verification

Run code checks before packaging:

```bash
npm run typecheck
node electron/runtime.check.cjs
node --no-warnings --experimental-strip-types src/lib/automation/server/runner.check.ts
npm run desktop:runtime-probe
npm run desktop:strip-types-probe
```

Verify the signed app:

```bash
codesign --verify --deep --strict --verbose=2 out/OctopusBeak-darwin-arm64/OctopusBeak.app
spctl --assess --type execute --verbose=4 out/OctopusBeak-darwin-arm64/OctopusBeak.app
```

Expected Gatekeeper source:

```text
source=Notarized Developer ID
```

## Smoke Test

1. Install the generated DMG on a clean macOS account or a clean `/Applications/OctopusBeak.app` path.
2. Launch OctopusBeak from `/Applications`.
3. Open `/overview`, `/assets`, `/liabilities`, and `/automation`.
4. Save credentials in the automation panel.
5. Run the mock ledger seed flow from a developer build, or import known-safe CSV files.
6. Confirm new files appear under `~/Library/Application Support/OctopusBeak/`.
7. Confirm Gatekeeper accepts the installed app:

```bash
spctl --assess --type execute --verbose=4 /Applications/OctopusBeak.app
```

Do not run real bank workflows in automated checks.
