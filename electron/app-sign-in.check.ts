import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";
import { build } from "vite";
import electronConfig from "../electron.vite.config.ts";
import type { AppSignInRequest, HandedOverSession } from "../src/lib/automation/server/app-sign-in.ts";
import { HNCB_SOURCE } from "../src/lib/automation/server/sources/hncb.ts";

type Result = Readonly<{ name: string; ms: number; session?: HandedOverSession; error?: string }>;
type Bank = Readonly<{
  /** Every request in order, as `<method> <path>`. */
  requests: string[];
  submitted: string[];
  loginCookies: string[];
  userAgents: Set<string>;
}>;

const runtime = HNCB_SOURCE.workflow.runtime;
assert.ok(runtime.kind === "browser" && runtime.appSignIn);
const declared = runtime.appSignIn;

const body = async (request: IncomingMessage) => {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  return text;
};

/** The parts of the bank's form that the App touches, answering the way `kind` says. */
const loginPage = (kind: string, action: string) => `<!doctype html><title>login</title>
  <form name="LoginForm" id="LoginForm_post" method="post" action="${action}">
    <input id="USERIDTEXT" name="USERIDTEXT" oninput="document.getElementById('USERID').value = this.value">
    <input type="hidden" id="USERID" name="USERID">
    <input id="NICKNAME" name="NICKNAME"><input id="password" name="PASSWORD" type="password">
    <input type="hidden" name="verifyResponse" value="">
    ${kind === "accepted" ? `<img src="/accepted/stalled"><iframe src="${otherOrigin}/frame"></iframe>` : ""}
    <li id="WannaLogin"><a href="javascript:void( 0 )" onclick="doSubmit();">確定登入</a></li>
  </form>
  <script>
    document.addEventListener("input", () => navigator.sendBeacon("/${kind}/typed"));
    ${kind === "withdrawn" ? `let reads = 0; Object.defineProperty(document.querySelector('[name="verifyResponse"]'), "value", { get: () => reads++ ? "" : "answer" });` : ""}
    ${kind === "unanswered" || kind === "withdrawn" ? "" : `setTimeout(() => { document.querySelector('[name="verifyResponse"]').value = "answer"; }, 700);`}
    function doSubmit() {
      if (!document.querySelector('[name="verifyResponse"]').value) return alert("請完成 Cloudflare 驗證!");
      document.LoginForm.submit();
    }
  </script>`;

const banks = new Map<string, Bank>();
const elsewhere: string[] = [];

async function answer(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://bank.invalid");
  const [, kind = "", ...rest] = url.pathname.split("/");
  const path = rest.join("/");
  const bank = banks.get(kind) ?? { requests: [], submitted: [], loginCookies: [], userAgents: new Set<string>() };
  banks.set(kind, bank);
  bank.requests.push(`${request.method} ${path}`);
  bank.userAgents.add(request.headers["user-agent"] ?? "");
  const cookie = request.headers.cookie ?? "";
  const page = (html: string) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  };
  if (path === "login" && request.method === "GET") {
    bank.loginCookies.push(cookie);
    if (kind === "silent") return;
    if (kind === "maintenance") return page("系統維護中");
    if (kind === "blocked") {
      response.writeHead(403, { "content-type": "text/html" });
      return void response.end("Just a moment...");
    }
    if (kind === "moving") {
      response.writeHead(403, { "content-type": "text/html" });
      return void response.end(`Just a moment...<img src="/moving/stalled"><script>setTimeout(() => { location = "/moving/form"; }, 50);</script>`);
    }
    return page(loginPage(kind, kind === "astray" ? `${otherOrigin}/steal` : `/${kind}/login`));
  }
  if (path === "login") {
    bank.submitted.push(await body(request));
    if (kind === "forwarded") {
      response.writeHead(307, { location: `${otherOrigin}/steal` });
      return void response.end();
    }
    if (kind === "denied") {
      response.writeHead(403, { "content-type": "text/html" });
      return void response.end("Just a moment...");
    }
    if (kind === "framed") return page(`<iframe src="${otherOrigin}/frame"></iframe>`);
    if (kind === "refused") return page(`<script>alert("密碼錯誤")</script>${loginPage(kind, `/${kind}/login`)}`);
    response.writeHead(302, { location: `/${kind}/personal`, "set-cookie": "SID=signed-in; Path=/; HttpOnly" });
    return void response.end();
  }
  if (path === "personal") {
    return page(`<html><frameset cols="20%,*" onunload="navigator.sendBeacon('/${kind}/signed-out')">
      <frame name="menu" src="/${kind}/menu"><frame name="main" src="/${kind}/home"></frameset></html>`);
  }
  if (path === "form") return void setTimeout(() => page(loginPage(kind, `/${kind}/login`)), 1_500);
  if (path === "stalled") return;
  if (path === "menu" && cookie.includes("SID=signed-in")) return page(`<a target="_top" href="/${kind}/Logout">登出</a>`);
  return page("");
}

const bankServer = createServer((request, response) => void answer(request, response));
const otherServer = createServer((request, response) => {
  if (request.url !== "/frame") elsewhere.push(`${request.method} ${request.url}`);
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<a href="/Logout">登出</a>`);
});
let origin = "";
let otherOrigin = "";
let results = new Map<string, Result>();

const listen = (server: typeof bankServer) => new Promise<string>((resolve) => {
  server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

const values = { "#USERIDTEXT": "synthetic-id", "#NICKNAME": "synthetic-code", "#password": "synthetic \"pass\\word\"" };

const request = (kind: string): AppSignInRequest => ({
  ...declared,
  url: `${origin}/${kind}/login`,
  fields: declared.fields.map(({ selector }) => ({ selector, value: values[selector as keyof typeof values] })),
});

const PATIENT = { formMs: 20_000, checkMs: 20_000, signInMs: 20_000 };

before(async () => {
  origin = await listen(bankServer);
  otherOrigin = await listen(otherServer);
  const directory = await mkdtemp(join(tmpdir(), "app-sign-in-"));
  // Each lane is one Electron, so two sign-ins that must share a session stay in one lane.
  const lanes = [[
    { name: "accepted", request: request("accepted"), limits: PATIENT },
    { name: "accepted again", request: request("accepted"), limits: PATIENT },
    { name: "refused", request: request("refused"), limits: PATIENT },
    { name: "moving", request: request("moving"), limits: PATIENT },
    { name: "framed", request: request("framed"), limits: { ...PATIENT, signInMs: 1_500 } },
    { name: "denied", request: request("denied"), limits: { ...PATIENT, signInMs: 1_000 } },
  ], [
    { name: "unanswered", request: request("unanswered"), limits: { ...PATIENT, checkMs: 1_500 } },
    { name: "stopped", request: request("unanswered"), limits: PATIENT, abortAfterMs: 1_500 },
    { name: "crashed", request: request("unanswered"), limits: PATIENT, crashAfterMs: 1_500 },
    { name: "silent", request: request("silent"), limits: { ...PATIENT, formMs: 1_000 } },
    { name: "unreachable", request: { ...request("silent"), url: "http://127.0.0.1:1/login" }, limits: PATIENT },
    { name: "blocked", request: request("blocked"), limits: { ...PATIENT, formMs: 1_000 } },
    { name: "withdrawn", request: request("withdrawn"), limits: PATIENT },
    { name: "maintenance", request: request("maintenance"), limits: { ...PATIENT, formMs: 1_000 } },
    { name: "astray", request: request("astray"), limits: { ...PATIENT, signInMs: 1_500 } },
    { name: "forwarded", request: request("forwarded"), limits: { ...PATIENT, signInMs: 1_500 } },
  ]];
  try {
    // Bundled like the App: the bundler rewrites the code that keeps the page alive.
    await build({
      ...electronConfig,
      configFile: false,
      logLevel: "error",
      build: {
        ...electronConfig.build,
        outDir: directory,
        lib: { entry: fileURLToPath(new URL("./app-sign-in.ts", import.meta.url)), formats: ["cjs"], fileName: () => "app-sign-in.cjs" },
      },
    });
    const runs = await Promise.all(lanes.map((scenarios, lane) => new Promise<{ status: number | null; output: string; error: string }>((resolve, reject) => {
      const child = spawn(createRequire(import.meta.url)("electron") as string, [
        "--js-flags=--expose-gc",
        "--no-sandbox",
        "--disable-gpu",
        `--user-data-dir=${join(directory, `user-data-${lane}`)}`,
        fileURLToPath(new URL("./app-sign-in-probe.mjs", import.meta.url)),
      ], {
        cwd: directory,
        env: {
          ...process.env,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, "--experimental-strip-types"].filter(Boolean).join(" "),
          APP_SIGN_IN_MODULE: join(directory, "app-sign-in.cjs"),
          APP_SIGN_IN_SCENARIOS: JSON.stringify(scenarios),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 100_000);
      let output = "";
      let error = "";
      child.stdout.on("data", (chunk) => { output += String(chunk); });
      child.stderr.on("data", (chunk) => { error += String(chunk); });
      child.once("error", reject);
      child.once("exit", (status) => {
        clearTimeout(timeout);
        resolve({ status, output, error });
      });
    })));
    results = new Map(runs.flatMap(({ output }) => output.split("\n")).filter((line) => line.startsWith("{")).map((line) => {
      const result = JSON.parse(line) as Result;
      return [result.name, result];
    }));
    assert.equal(
      results.size,
      lanes.flat().length,
      runs.map(({ status, error }) => `Electron exited with ${status}: ${error.slice(-1200)}`).join("\n"),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, { timeout: 120_000 });

after(() => {
  // The silent page and the stalled image are never answered.
  bankServer.closeAllConnections();
  bankServer.close();
  otherServer.close();
});

test("the App fills the form once the bank's check has answered, though an image still loads, and hands the session over", () => {
  const { session, error } = results.get("accepted")!;
  assert.equal(error, undefined);
  assert.ok(session);
  const sent = new URLSearchParams(banks.get("accepted")!.submitted[0]);
  assert.deepEqual(
    [sent.get("USERID"), sent.get("NICKNAME"), sent.get("PASSWORD"), sent.get("verifyResponse")],
    [values["#USERIDTEXT"], values["#NICKNAME"], values["#password"], "answer"],
  );
  assert.deepEqual(session.cookies.map(({ name, value, domain, httpOnly }) => ({ name, value, domain, httpOnly })), [
    { name: "SID", value: "signed-in", domain: "127.0.0.1", httpOnly: true },
  ]);
  assert.equal(session.document.url, `${origin}/accepted/personal`);
  assert.match(session.document.html, /<frame name="menu" src="\/accepted\/menu">/u);
});

test("each App sign-in starts without the last one's session and submits once", () => {
  assert.ok(results.get("accepted again")!.session);
  const { submitted, loginCookies } = banks.get("accepted")!;
  assert.equal(submitted.length, 2);
  assert.deepEqual(loginCookies, ["", ""]);
});

test("closing the App's page does not sign the bank out", () => {
  assert.ok(!banks.get("accepted")!.requests.includes("POST signed-out"));
});

test("the App's page names itself to the bank as Electron", () => {
  for (const userAgent of banks.get("accepted")!.userAgents) assert.match(userAgent, /Electron\/\d/u);
});

for (const kind of ["unanswered", "withdrawn"]) {
  test(`nothing is typed or submitted while the check's answer is ${kind}`, () => {
    assert.equal(results.get(kind)!.error, "SourceAccessChallengeError");
    const { requests, submitted } = banks.get(kind)!;
    assert.deepEqual(submitted, []);
    assert.ok(!requests.includes("POST typed"));
  });
}

test("a page that moves on to the form before it has loaded still signs in", () => {
  const { session, error } = results.get("moving")!;
  assert.equal(error, undefined);
  assert.ok(session);
  assert.equal(banks.get("moving")!.submitted.length, 1);
});

test("a form that comes back is a refused sign-in, tried once", () => {
  assert.equal(results.get("refused")!.error, "authentication-failed");
  assert.equal(banks.get("refused")!.submitted.length, 1);
});

test("a page without the form ends the sign-in in time, and a 403 before or after it names the site's check", () => {
  assert.equal(results.get("maintenance")!.error, "authentication-timeout");
  assert.equal(results.get("silent")!.error, "authentication-timeout");
  assert.equal(results.get("blocked")!.error, "SourceAccessChallengeError");
  assert.equal(results.get("denied")!.error, "SourceAccessChallengeError");
  assert.equal(banks.get("denied")!.submitted.length, 1);
});

test("a bank that cannot be reached ends the sign-in at once", () => {
  const { error, ms } = results.get("unreachable")!;
  assert.match(error ?? "", /ERR_/u);
  assert.ok(ms < 4_000, `ended after ${ms} ms`);
});

test("another site's frame does not pass for the signed-in page", () => {
  assert.equal(results.get("framed")!.error, "authentication-timeout");
});

test("a page that crashes ends the sign-in at once", () => {
  const { error, ms } = results.get("crashed")!;
  assert.equal(error, "The App's sign-in page stopped.");
  assert.ok(ms < 4_000, `ended after ${ms} ms`);
});

test("stopping the run ends the sign-in at once with the run's reason", () => {
  const { error, ms } = results.get("stopped")!;
  assert.equal(error, "stopped by the person");
  assert.ok(ms < 4_000, `ended after ${ms} ms`);
});

test("neither a form nor a redirect takes the sign-in details to another site", () => {
  assert.equal(results.get("astray")!.error, "authentication-timeout");
  assert.equal(results.get("forwarded")!.error, "authentication-timeout");
  assert.equal(banks.get("forwarded")!.submitted.length, 1);
  assert.deepEqual(elsewhere, []);
});
