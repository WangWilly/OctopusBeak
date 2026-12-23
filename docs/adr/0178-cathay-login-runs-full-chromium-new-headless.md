# Cathay login runs full Chromium in new headless mode

Status: accepted; live Cathay sign-in confirmed.

## Context

Cathay United Bank fronts its sign-in with a Cloudflare challenge. The App's workflow browser runs headless, and `chromium.launchPersistentContext({ headless: true })` resolves to the small **headless shell** build ([ADR 0033](0033-browser-runtime-profiles.md)). In live syncs the shell always got HTTP 403 `source-access-challenged`, while a headed launch signed in. A first fix made Cathay headed — a visible window — and that signed in, but opens a window during each run.

A read-only fingerprint comparison isolated the difference. The default headless launch reports `navigator.plugins.length === 0` and `window.chrome` absent, while the full Chromium build launched in its **new headless** mode reports `navigator.plugins.length === 5`, matching a headed Chrome. Playwright reaches new headless on full Chromium via `channel: "chromium"`, not through the shell.

## Decision

- The `cathay-login` profile launches **full Chromium in new headless mode** (`channel: "chromium"`, `headless: true`), plus the `--disable-blink-features=AutomationControlled` compatibility argument and the normal Chrome User-Agent. There is no visible window. The profile revision moves to 5.
- Other profiles stay on the default headless shell.
- A headed launch for Cathay was tried and is removed in favour of new headless once the new-headless live sign-in passed.

A live Cathay sync in this mode authenticated (`authentication-completed`) and admitted statement records. New headless therefore passes the Cloudflare challenge without a window.

## Consequences

- No visible window is opened for a Cathay run; the browser stays headless.
- New headless requires the **full Chromium** build, which the development machine has but the packaged App does not ship (it ships only the headless shell). [ADR 0182](0182-the-app-downloads-the-full-browser-when-the-person-agrees.md) settles that: the App downloads it when the person agrees.

## Considered options

- **Headed, visible window.** Works, but pops a window during sync; replaced once new headless passed.
- **Headless shell plus fingerprint patching.** Rejected as the fix: the shell is the detectable build; new headless already carries the headed-like fingerprint without any injected patch.
- **Stop Cathay automation.** Not chosen; the owner wants the App to sync.
