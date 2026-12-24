import { createRequire } from "node:module";
import { app, webContents } from "electron";

/** Runs each scenario from the check on the real Electron page and prints what the App would hand over. */
const { signInOnAppPage } = createRequire(import.meta.url)(process.env.APP_SIGN_IN_MODULE);
const scenarios = JSON.parse(process.env.APP_SIGN_IN_SCENARIOS ?? "[]");

app.whenReady().then(async () => {
  // A sign-in takes long enough for Electron to collect a page that nothing holds.
  setInterval(() => globalThis.gc(), 100);
  for (const { name, request, limits, abortAfterMs, crashAfterMs } of scenarios) {
    const stop = new AbortController();
    if (abortAfterMs !== undefined) setTimeout(() => stop.abort(new Error("stopped by the person")), abortAfterMs);
    if (crashAfterMs !== undefined) setTimeout(() => webContents.getAllWebContents().at(0)?.forcefullyCrashRenderer(), crashAfterMs);
    const startedAt = Date.now();
    const result = await signInOnAppPage(request, stop.signal, limits).then(
      (session) => ({ session }),
      (error) => ({ error: error.errorCode ?? (error.name === "Error" ? error.message : error.name) }),
    );
    process.stdout.write(`${JSON.stringify({ name, ms: Date.now() - startedAt, ...result })}\n`);
  }
  app.exit(0);
});
