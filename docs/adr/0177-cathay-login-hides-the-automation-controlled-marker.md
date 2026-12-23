# Cathay login hides the automation-controlled marker

Status: accepted; live Cathay sign-in pending confirmation.

## Context

Cathay United Bank's sign-in form gained a five-digit image CAPTCHA near 2026-12-21, and its login submission is then guarded by a Cloudflare challenge. In two live syncs run from the owner's App on 2026-12-23 the browser answered the CAPTCHA correctly but the login POST came back HTTP 403 "存取已被封鎖" (Access Blocked). An ordinary browser on the same network signed in the same day, so the block targets the App's browser rather than the network position.

The App runs its workflow browser headlessly through [Browser Runtime](../specs/browser-runtime-design.md). The `cathay-login` profile ([ADR 0033](0033-browser-runtime-profiles.md) and [ADR 0050](0050-cathay-trusted-device-registration.md)) launches with no compatibility arguments, so page JavaScript observes `navigator.webdriver === true`, the standard automation marker. The `ctbc-login` profile already disables the Blink `AutomationControlled` feature, which removes that marker, and that is the only compatibility setting any source profile carries.

## Decision

- The `cathay-login` profile adds the same tested compatibility argument as `ctbc-login`: `--disable-blink-features=AutomationControlled`. The profile revision moves to 3.
- No User-Agent change and no other launch flag are added. The profile already derives a normal Chrome User-Agent from the bundled Chromium version.
- Nothing further past hiding the automation marker — no spoofed `plugins`/`chrome` objects, no engine or TLS impersonation — is introduced, and none is added without live evidence that this minimal change is insufficient.

A run that still meets Cloudflare's challenge reports `source-access-challenged` rather than a misleading CAPTCHA failure ([ADR 0068](0068-one-failure-classification.md)).

## Considered options

- **Masquerade the browser more aggressively** (fake navigator properties, impersonate a headed browser). Rejected for now: it exceeds the one marker change that a peer source already proved sufficient groundwork carries, and each added deception raises the chance Cathay flags or locks the account before anything is learned.
- **Stop Cathay automation.** Rejected: the owner wants the App's browser to pass rather than disable the source.
