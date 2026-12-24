# The App signs in to Hua Nan Bank on its own page

Status: accepted

On 2026-12-22 Hua Nan Bank replaced the image CAPTCHA on its sign-in page with Cloudflare Turnstile. The field the workflow typed the CAPTCHA answer into is gone, so every sync waited for it and ended as `authentication-timeout` before the form was submitted. There is no image left for the Local verification solver of [ADR 0039](0039-solver-only-verification.md) to read.

Turnstile looks at the browser, not at an answer. The Chromium that Playwright drives did not pass it. An ordinary Electron page did, within seconds and without a click, whether a window showed it or not.

**The App signs in to Hua Nan Bank on an Electron page of its own, with the person's saved Sign-in details, and hands the signed-in session to the page that collects.**

- **The source declares the page.** An App sign-in is data on the Verified source's runtime: the address, which Sign-in detail fills which input, the input Turnstile answers in, the submit control, and what only a signed-in page shows. `electron/app-sign-in.ts` carries it out and knows no bank.
- **The page hides nothing about itself.** It keeps Electron's default User-Agent, which names OctopusBeak and Electron, and changes no browser property. No window shows it.
- **Without Turnstile's answer nothing is filled in.** The App does not click the widget. If no answer comes within a minute, or the bank answers 403 instead of its form, the run ends as `source-access-challenged` and the bank has received no Sign-in details.
- **One submission per run.** A form that comes back after it is `authentication-failed`. The App does not try again, because a bank may lock an account after repeated wrong passwords.
- **The hand-over is the cookies and the page the bank showed after sign-in.** The App signs in only when the collecting browser is up. It adds the cookies to that browser, shows the kept page there at the bank's address, and closes its own page. Only the frames of the kept page load from the bank. Closing it runs no unload handler, so the page cannot sign out. From there the workflow collects as before, and Source sign-in waits for the signed-in page instead of filling a form.
- **The Sign-in details stay in the main process.** The collecting worker no longer receives them. The App's page cannot navigate to another site, so a form or a redirect that leaves the bank does not carry them there. What the bank's own scripts do with them stays the bank's concern, as in any browser. The page's cookies live in memory and are cleared after each use, and the collecting page of this source keeps none between runs.

Hua Nan Bank's CAPTCHA stage, its image source owner and its calibration entry are removed.

## Considered options

- **Hide that Playwright drives the browser, or solve Turnstile through a service.** Rejected. Both defeat a check the bank chose. The App signs in for the person with their own details, and does not pretend to be another browser to do it.
- **Show the page and let the person sign in or press the button.** Rejected. The person has already authorised the sync and saved the details, and Turnstile passes without them. A click would add a step to every sync and stop scheduled collection.
- **Collect on the Electron page as well.** Rejected. The workflow drives its page through Playwright, which would need a debugging port on the App itself.
- **Use the Full browser of [ADR 0182](0182-the-app-downloads-the-full-browser-when-the-person-agrees.md).** Rejected. It did not pass Turnstile either.
- **Hand over the address instead of the page.** Rejected. The bank answers 500 to that address when the request names no referrer, and a newly opened address has none. Setting a referrer by hand worked, but would rest on that detail of the bank's site.

## Consequences

- Cloudflare decides whether the page passes and can change its mind. The run then says that site verification blocked it, and the person can still use the bank's site.
- The bank could tie a session to the browser that opened it. It did not when this was written. If it does, the collecting page shows no signed-in page and the run ends as `authentication-timeout`.
- `npm run workflow:dev -- run-app hncb-statements` ends with `app-sign-in-required`, because only the Electron main process can sign in.
- Another source whose check refuses the collecting browser can declare the same sign-in. None does now.
- The page's `WebContentsView` must stay referenced until it closes, because Electron ends the page of a collected view. The bundler inlines a variable that is read once, so the check runs the bundled code and forces garbage collection.
