# Cathay login runs its browser headed

Status: accepted; live Cathay sign-in pending confirmation.

## Context

The minimal change in [ADR 0177](0177-cathay-login-hides-the-automation-controlled-marker.md) — replacing the empty `cathay-login` profile with the same `--disable-blink-features=AutomationControlled` compatibility argument CTBC already uses — did not get Cathay past its Cloudflare challenge. A third live sync on 2026-12-23 (~11:00) still ended `source-access-challenged`; this time the login form itself was refused (HTTP 403) before a CAPTCHA ever appeared.

The App's workflow browser runs headless ([ADR 0033](0033-browser-runtime-profiles.md)). Headless Chromium is the remaining obvious automation signal after the marker flag, and it is now the likeliest reason Cathay refuses the run while an ordinary browser on the same network signs in. The owner asked to step the browser toward a normal, visible session rather than disable the source.

The development machine has full Playwright Chromium installed beside the headless shell. The packaged App intentionally ships only the Chromium headless shell; a headed browser needs full Chromium.

## Decision

- The `cathay-login` profile launches its browser **headed** — a visible window — while every other profile stays headless. The profile revision moves to 4.
- No fingerprint spoofing script is added yet. The only changes are: the existing automation-marker flag, and headed launch. If a headed live run still fails, further spoofing is considered only with that live evidence, one signal at a time.
- Development live testing uses the installed full Chromium. Packaging is unchanged for now: the release still ships only the headless shell. Shipping or installing full Chromium for a released headful Cathay browser is a separate decision left until a headed run passes.

## Consequences

- Each Cathay sync and device registration opens a visible Chromium window, including the daily scheduled collection.
- A passed headed run still needs the full-Chromium packaging question answered before it can ship that way.

## Considered options

- **Keep headless and mask more fingerprints speculatively.** Rejected as the first escalation: headed launch is a single, explainable step that removes most headless tells at once, and further spoofing should follow live evidence.
- **Stop Cathay automation.** On hold; the owner wants the browser to pass.
