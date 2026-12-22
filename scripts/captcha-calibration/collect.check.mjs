import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { browserHttp } from "../../src/lib/preview-sources/browser-http.ts";
import { CALIBRATION_BANK_SPECS, deniedBy } from "./banks.ts";
import { DeniedRequestError, collectCorpus, guardedBrowser } from "./collect.ts";
import { readCaptures } from "./corpus.ts";
import { patternPng, solidPng } from "./check-fixtures.mjs";

const LOGIN_REQUEST = [
  /\/resource\/login$/u,
  /\/membership\/CaptchaLogin$/u,
  /\/CGNOT0001\/login/iu,
  /\/web\/login\/login$/u,
  /\/gateway\/prod-oidc\/connect\/token$/u,
  /\/NetBank\/login\.html$/iu,
  /\/AuthenticationAdapter\/submitCredentials$/u,
  /\/AuthenticationAdapter\/sendAndReceive$/u,
  /\/nib\/cardctl\/BeforeAX\.jsp$/iu,
  /\/B2C\/B2CLoginServlet$/u,
  /\/ws\/member\/login\/ws_validatecaptcha\.ashx$/iu,
];

let browser;

before(async () => {
  browser = await chromium.launch({ headless: true });
});

after(async () => { await browser?.close(); });

const json = (body, headers = {}) => ({ status: 200, contentType: "application/json", headers, body: JSON.stringify(body) });
const html = (body) => ({ status: 200, contentType: "text/html; charset=utf-8", body });

function megaSite(image) {
  return (method, url, body) => {
    if (url.host !== "mobile.megabank.com.tw") return null;
    if (method === "GET" && url.pathname === "/") return html("<html><body>mega</body></html>");
    if (url.pathname === "/ixtein/oauth/token") return json({ access_token: "public-token" });
    if (url.pathname === "/ixtein/main/init") return json({ statusCode: "0000" });
    if (url.pathname.endsWith("/resource/ixtein-pmbinit")) return json({ code: "0000", rsData: {} });
    if (url.pathname.endsWith("/resource/prelogin") && JSON.parse(body).resource === "/fco/fco00001/captcha") {
      return json({ code: "0000", rsData: { image: `data:image/png;base64,${image.toString("base64")}` } });
    }
    return null;
  };
}

function rakutenSite(image) {
  return (method, url) => {
    if (url.host !== "www.rakuten-bank.com.tw" || method !== "GET" || url.pathname !== "/ebank/cgn/cgnot0001/010") return null;
    return html(`<html><body><div class="login-box">
      <div class="pic_veri"><captcha-image><img src="data:image/png;base64,${image.toString("base64")}"></captcha-image></div>
      <input id="custNo"><input id="userNo"><input id="pcode" type="password"><input id="captcha">
      <a class="btn btn-primary w-100" href="#">登入</a></div></body></html>`);
  };
}

function taishinSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "my.taishinbank.com.tw" || method !== "GET") return null;
    if (url.pathname === "/TIBNetBank/svc/rwd/index.html") {
      return html(`<html><body>
        <input name="verifyCode" placeholder="驗證碼" maxlength="6">
        <img class="_field_item__verify-code">
        <script>${beforeImage}.finally(() => {
          document.querySelector("img").src = "/TIBNetBank/svc/web/shuffle/NonSessionShuffle?t=1";
        });</script></body></html>`);
    }
    if (url.pathname === "/TIBNetBank/svc/web/shuffle/NonSessionShuffle") {
      return { status: 200, contentType: "image/png", body: image };
    }
    return null;
  };
}

function kgibankSite(image) {
  return (method, url) => {
    if (url.host !== "ib.kgibank.com.tw" || method !== "GET" || url.pathname !== "/ibank/") return null;
    return html(`<html><body>
      <input id="loginInputIdNo"><input id="loginInputUserNo"><input id="loginInputPassword"><input formcontrolname="verifyCode">
      <img src="data:image/png;base64,${image.toString("base64")}">
      <button class="btn btn-primary w-100">登入</button></body></html>`);
  };
}

function firstbankSite(image) {
  return (method, url) => {
    if (url.host !== "ibank.firstbank.com.tw" || method !== "GET") return null;
    if (url.pathname === "/NetBank/index103.html") {
      return html(`<html><body>
        <input id="loginCustIdFake"><input id="usrIdInput"><input id="pwd" type="password"><input id="vrfyCode" maxlength="4">
        <img id="code_verify" src="/NetBank/code_verify1.jpg"></body></html>`);
    }
    if (url.pathname === "/NetBank/code_verify1.jpg") {
      return { status: 200, contentType: "image/png", body: image };
    }
    return null;
  };
}

function feibSite(image) {
  return (method, url) => {
    if (url.host !== "ebank.feib.com.tw" || method !== "GET") return null;
    if (url.pathname === "/netbank/html/pages/jsp/Logon/mainIndex6.jsp") {
      return html(`<html><body>
        <input id="cid0" name="CUSTID"><input id="uid0" name="USERID"><input id="pad0" name="LGNPWD" type="password"><input id="VERCODE0">
        <div id="vercode0area"><img data-role="vercode" src="/netbank/servlet/VerifyCodeServlet?t=1"></div>
        <button id="submitbtn">登入</button></body></html>`);
    }
    if (url.pathname === "/netbank/servlet/VerifyCodeServlet") {
      return { status: 200, contentType: "image/png", body: image };
    }
    return null;
  };
}

function yuantabankSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "ebank.yuantabank.com.tw" || method !== "GET") return null;
    if (url.pathname === "/nib/ibanc.jsp") {
      return html(`<html><frameset rows="*"><frame name="main" src="/nib/ibanc_b.jsp"></frameset></html>`);
    }
    if (url.pathname === "/nib/ibanc_b.jsp") {
      return html(`<html><body>
        <div id="commonPopup" style="position: fixed; inset: 0; background: #fffc">公告</div>
        <form name="frmBeforeAX" method="post" action="/nib/cardctl/BeforeAX.jsp">
          <input id="custidMask"><input id="custnoInput"><input id="custcode"><input id="gcode">
          <img id="gotp" width="107" height="30">
          <a href="javascript:doPreLogin();">登入</a>
        </form>
        <script>
          function doPreLogin() { document.frmBeforeAX.submit(); }
          ${beforeImage}.finally(() => { document.getElementById("gotp").src = "/nib/images/gotp/GOTP1765080000000_1.jpg"; });
        </script></body></html>`);
    }
    // The delay leaves the image visible at its CSS size before its pixels load.
    if (url.pathname.startsWith("/nib/images/gotp/GOTP")) {
      return { status: 200, contentType: isPng(image) ? "image/png" : "image/jpeg", body: image, delayMs: 300 };
    }
    return null;
  };
}

function fubonSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "ebank.taipeifubon.com.tw" || method !== "GET") return null;
    if (url.pathname === "/B2C/common/Index.faces") {
      return html(`<html><body><iframe name="frame1" src="/B2C/common/ContextFrame.faces" width="800" height="60"></iframe></body></html>`);
    }
    if (url.pathname === "/B2C/common/ContextFrame.faces") {
      return html(`<html><body>
        <a id="header_form:header_login" href="#" onclick="doLogin();return false;">登入</a>
        <script>
          function doLogin() {
            const frame = parent.document.createElement("iframe");
            Object.assign(frame, { name: "txnFrame", id: "txnFrame", width: 800, height: 400, src: "/B2C/common/PreLogin.faces?ts=1" });
            parent.document.body.append(frame);
          }
        </script></body></html>`);
    }
    if (url.pathname === "/B2C/common/PreLogin.faces") {
      return html(`<html><body><form id="form1" method="post" action="/B2C/common/PreLogin.faces">
        <input id="m1_DWXUIVIJCC" type="password"><input id="m1_SARBBXEKMJ" type="password"><input id="m1_IODAFTXXCC" type="password">
        <input id="m1_userCaptcha" type="text"><img id="captcha" width="120" height="24">
        <a id="btnLogin2" href="#" onclick="fetch('/B2C/B2CLoginServlet', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'loginType=m1&action=login' }); return false;">登入</a>
        <script>${beforeImage}.finally(() => { document.getElementById("captcha").src = "/B2C/captchaImage?timestamp=1"; });</script>
      </form></body></html>`);
    }
    // The delay leaves the image visible at its CSS size before its pixels load.
    if (url.pathname === "/B2C/captchaImage") {
      return { status: 200, contentType: isPng(image) ? "image/png" : "image/jpeg", body: image, delayMs: 300 };
    }
    return null;
  };
}

function sinopacSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "mma.sinopac.com" || method !== "GET") return null;
    if (url.pathname === "/MemberPortal/Member/MMALogin.aspx") {
      return html(`<html><body><form name="aspnetForm" id="aspnetForm" method="post" action="MMALogin.aspx">
        <input class="selectable"><input class="selectable"><input class="selectable" type="password">
        <input id="ctl00_ctl00_ContentPlaceHolder1_DefaultContent_sino_keyword3">
        <img id="imgCode" name="imgCode" width="100" height="35">
        <a id="MMA_Login" onclick="fetch('/ws/member/login/ws_validatecaptcha.ashx', { method: 'POST', body: 'Captcha=000000' }); return false;">登入</a>
        <script>${beforeImage}.finally(() => { document.getElementById("imgCode").src = "/Share/OnlineService/ValidateNumber.ashx?1"; });</script>
      </form></body></html>`);
    }
    if (url.pathname === "/Share/OnlineService/ValidateNumber.ashx") {
      return { status: 200, contentType: isPng(image) ? "image/png" : "image/jpeg", body: image, delayMs: 300 };
    }
    return null;
  };
}

function hncbSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "netbank.hncb.com.tw" || method !== "GET") return null;
    if (url.pathname === "/netbank/servlet/TrxDispatcher") {
      return html(`<html><body><form name="LoginForm" id="LoginForm_post" method="post" action="/netbank/servlet/TrxDispatcher">
        <input id="USERIDTEXT"><input id="NICKNAME"><input id="password" type="password"><input id="TrxCaptchaKey">
        <img id="code_Cap" width="80" height="30">
        <ul><li id="WannaLogin"><a href="javascript:void( 0 )" onclick="document.getElementById('LoginForm_post').submit(); return false;">登入</a></li></ul>
        <script>${beforeImage}.finally(() => { document.getElementById("code_Cap").src = "/netbank/pages/jsp/html/CaptchaImage_2.jsp"; });</script>
      </form></body></html>`);
    }
    if (url.pathname === "/netbank/pages/jsp/html/CaptchaImage_2.jsp") {
      return { status: 200, contentType: "image/png", body: image, delayMs: 300 };
    }
    return null;
  };
}

function cathaySite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "www.cathaybk.com.tw" || method !== "GET") return null;
    if (url.pathname === "/MyBank/") {
      return html(`<html><body><form id="CUBLogin" method="post" action="/MyBank/Quicklinks/Home/NormalSignin">
        <input id="CustID"><input id="UserIdKeyin"><input id="PasswordKeyin" type="password"><input id="ImageCheckCode" maxlength="5">
        <img id="ChkCodeImg" width="80" height="32">
        <button class="js-login" type="submit">登入</button>
        <script>${beforeImage}.finally(() => { document.getElementById("ChkCodeImg").src = "/MyBank/Quicklinks/Home/ShowImage?code=1"; });</script>
      </form></body></html>`);
    }
    if (url.pathname === "/MyBank/Quicklinks/Home/ShowImage") {
      return { status: 200, contentType: "image/png", body: image, delayMs: 300 };
    }
    return null;
  };
}

function postSite(image, { beforeImage = "Promise.resolve()" } = {}) {
  return (method, url) => {
    if (url.host !== "ipost.post.gov.tw" || method !== "GET") return null;
    // Like iPost's Angular page, the image is visible before its source is assigned.
    if (url.pathname === "/pst/home.html") {
      return html(`<html><body>
        <div id="tab1"><input id="cifID"><div id="userID_1_Input"><input></div><div id="userPWD_1_Input"><input type="password"></div>
          <input name="captcha" type="tel" maxlength="4">
          <div class="codes_img"><img width="200" height="45"><a href="#" class="codes_replace">更換</a></div>
          <div class="loginbtn"><a onclick="fetch('/pst/EsoafDispatcher', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ header: { InputVOClass: 'LOGIN', TxnCode: 'loginInquire' } }) })">登入</a></div></div>
        <div style="position: fixed; inset: 0; background: #fffc"><button class="css_btn_class" ng-click="closeBox()">關閉</button></div>
        <script>${beforeImage}.finally(() => setTimeout(() => { document.querySelector(".codes_img img").src = "jcaptcha?uuid=1"; }, 300));</script>
      </body></html>`);
    }
    if (url.pathname === "/pst/jcaptcha") {
      return { status: 200, contentType: isPng(image) ? "image/png" : "image/jpeg", body: image, delayMs: 300 };
    }
    return null;
  };
}

function obankSite(image) {
  return (method, url, body) => {
    if (url.host !== "www.o-bank.com") return null;
    if (method === "GET" && url.pathname.endsWith("/default/index.html")) return html("<html><body>obank</body></html>");
    if (url.pathname.endsWith("/ChannelAdapter/getChannel")) return json({ channel: "" });
    if (url.pathname.endsWith("/oauth/token")) return json({ access_token: "public-token" });
    if (url.pathname.endsWith("/AuthenticationAdapter/emptyLogin")) return json({ authStatus: "required" });
    if (url.pathname.endsWith("/AuthenticationAdapter/sendAndReceiveNoSec")) {
      const [resource] = JSON.parse(body);
      const rsData = resource === "common/CMN01003/010" ? { params: { e2e: "unused-before-capture" } }
        : resource === "common/CMN01001/010" ? { img: `data:image/png;base64,${image.toString("base64")}` } : {};
      return json({ isSuccessful: true, statusCode: "0000", rsData });
    }
    return null;
  };
}

function fakeBrowserPort(site, contextOptions = {}) {
  const sent = [];
  const served = [];
  const unexpected = [];
  return {
    sent,
    served,
    unexpected,
    async withPage(run) {
      const context = await browser.newContext(contextOptions);
      context.on("request", (request) => sent.push({ method: request.method(), url: request.url(), body: request.postData() }));
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = site(request.method(), url, request.postData() ?? "");
        if (!reply) {
          unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
          await route.abort();
          return;
        }
        served.push(`${request.method()} ${url.origin}${url.pathname}`);
        const { delayMs, ...response } = reply;
        if (delayMs) await delay(delayMs);
        await route.fulfill(response);
      });
      try {
        return await run(await context.newPage());
      } finally {
        await context.close();
      }
    },
  };
}

function isPng(bytes) {
  return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

async function jpeg(width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  try { return await page.screenshot({ type: "jpeg" }); } finally { await page.close(); }
}

const BANK_CASES = [
  { bank: "mega", site: megaSite, image: () => solidPng(100, 30), size: [100, 30], mediaType: "image/png" },
  { bank: "rakuten", site: rakutenSite, image: () => solidPng(80, 30), size: [80, 30], mediaType: "image/png" },
  { bank: "rakuten", inputFormat: "JPEG", site: rakutenSite, image: () => jpeg(152, 60), size: [152, 60], mediaType: "image/png" },
  { bank: "taishin", site: taishinSite, image: () => solidPng(90, 35), size: [90, 35], mediaType: "image/png", declaredLength: 6 },
  { bank: "kgibank", site: kgibankSite, image: () => solidPng(120, 40), size: [120, 40], mediaType: "image/png" },
  { bank: "firstbank", site: firstbankSite, image: () => solidPng(100, 30), size: [100, 30], mediaType: "image/png" },
  { bank: "feib", site: feibSite, image: () => solidPng(90, 30), size: [90, 30], mediaType: "image/png" },
  { bank: "obank", site: obankSite, image: () => solidPng(100, 30), size: [100, 30], mediaType: "image/png" },
  { bank: "yuantabank", inputFormat: "JPEG", site: yuantabankSite, image: () => jpeg(180, 50), size: [180, 50], mediaType: "image/png" },
  { bank: "yuantabank", inputFormat: "patterned PNG", site: yuantabankSite, image: () => patternPng(180, 50), size: [180, 50], mediaType: "image/png", exactPixels: true },
  { bank: "fubon", inputFormat: "patterned PNG", site: fubonSite, image: () => patternPng(158, 30), size: [158, 30], mediaType: "image/png", exactPixels: true },
  { bank: "sinopac", inputFormat: "patterned PNG", site: sinopacSite, image: () => patternPng(120, 40), size: [120, 40], mediaType: "image/png", exactPixels: true },
  { bank: "hncb", inputFormat: "patterned PNG", site: hncbSite, image: () => patternPng(100, 50), size: [100, 50], mediaType: "image/png", exactPixels: true },
  { bank: "post", inputFormat: "patterned PNG", site: postSite, image: () => patternPng(142, 48), size: [142, 48], mediaType: "image/png", exactPixels: true },
  { bank: "cathay", inputFormat: "patterned PNG", site: cathaySite, image: () => patternPng(70, 22), size: [70, 22], mediaType: "image/png", exactPixels: true },
];

for (const { bank: id, site, image, size, mediaType, declaredLength, inputFormat, exactPixels } of BANK_CASES) {
  test(`${id}${inputFormat ? ` (${inputFormat})` : ""}: collects two PNG captures and sends no sign-in request`, async () => {
    const bank = CALIBRATION_BANK_SPECS[id];
    const source = await image();
    const port = fakeBrowserPort(site(source), bank.contextOptions);
    const corpusDirectory = await mkdtemp(join(tmpdir(), `captcha-collect-${id}-`));
    const log = [];
    const sleeps = [];

    const result = await collectCorpus({
      bank,
      count: 2,
      delayMs: 0,
      corpusDirectory,
      browser: port,
      signal: new AbortController().signal,
      sleep: async (ms) => { sleeps.push(ms); },
      now: () => "2026-10-15T03:00:00.000Z",
      log: (line) => log.push(line),
    });

    assert.deepEqual(result, { captured: 2, failed: 0 }, log.join("\n"));
    assert.deepEqual(sleeps, [0], "sleeps between captures only");
    const captures = await readCaptures(corpusDirectory);
    assert.equal(captures.length, 2);
    for (const capture of captures) {
      assert.deepEqual(
        { ...capture, id: undefined, file: undefined },
        {
          id: undefined,
          file: undefined,
          capturedAt: "2026-10-15T03:00:00.000Z",
          width: size[0],
          height: size[1],
          sourceMediaType: mediaType,
          method: bank.method,
          ...(declaredLength === undefined ? {} : { declaredLength }),
        },
      );
      const png = PNG.sync.read(await readFile(join(corpusDirectory, capture.file)));
      assert.deepEqual([png.width, png.height], size, "the stored file is a decodable PNG of the source size");
      if (exactPixels) assert.ok(png.data.equals(PNG.sync.read(source).data), "the stored pixels are the served image's pixels");
    }
    assert.deepEqual(port.unexpected, [], "every request went to a faked pre-login endpoint");
    const allRules = Object.values(CALIBRATION_BANK_SPECS).flatMap((spec) => spec.denyRules);
    for (const request of port.sent.filter(({ url }) => !url.startsWith("data:"))) {
      assert.equal(deniedBy(allRules, request), null, `${request.method} ${request.url} matches a deny rule`);
      const { pathname } = new URL(request.url);
      assert.ok(!LOGIN_REQUEST.some((pattern) => pattern.test(pathname)), `${pathname} is a login path`);
      assert.doesNotMatch(request.body ?? "", /"resource":"\/fco\/fco02003\/login"/u, "no Mega login body");
    }
  });
}

function esoafBody(txnCode, bizCode) {
  return JSON.stringify({
    header: { InputVOClass: "com.systex.jbranch.app.server.post.login.LOGINInputVO", TxnCode: txnCode, BizCode: bizCode, StampTime: true, BranchID: "000" },
    body: { pageCount: 50 },
  });
}

const DENIED_CASES = [
  { bank: "taishin", rule: "taishin-login", path: "/TIBNetBank/svc/web/login/login",
    site: async (beforeImage) => taishinSite(solidPng(90, 35), { beforeImage }) },
  { bank: "yuantabank", rule: "yuantabank-nib-post", path: "/nib/cardctl/BeforeAX.jsp",
    site: async (beforeImage) => yuantabankSite(await jpeg(180, 50), { beforeImage }) },
  { bank: "fubon", rule: "fubon-login-servlet", path: "/B2C/B2CLoginServlet", body: "loginType=m1&action=login&userCaptcha=000000",
    site: async (beforeImage) => fubonSite(patternPng(158, 30), { beforeImage }) },
  { bank: "sinopac", rule: "sinopac-mma-post", path: "/ws/member/login/ws_validatecaptcha.ashx", body: "CustId=A&UserCode=B&UserPWD=C&Captcha=000000&source=NETBANK",
    site: async (beforeImage) => sinopacSite(patternPng(120, 40), { beforeImage }) },
  { bank: "sinopac", rule: "sinopac-mma-post", path: "/MemberPortal/Member/MMALogin.aspx", body: "__VIEWSTATE=v&ctl00%24ctl00%24ContentPlaceHolder1%24DefaultContent%24sino_keyword3=",
    site: async (beforeImage) => sinopacSite(patternPng(120, 40), { beforeImage }) },
  { bank: "hncb", rule: "hncb-netbank-post", path: "/netbank/servlet/TrxDispatcher", body: "trx=com.lb.wibc.trx.Login&state=login&TrxCaptchaKey=0000",
    site: async (beforeImage) => hncbSite(patternPng(100, 50), { beforeImage }) },
  { bank: "post", rule: "post-esoaf-transaction", path: "/pst/EsoafDispatcher", body: esoafBody("LOGIN", "loginInquire"),
    site: async (beforeImage) => postSite(patternPng(142, 48), { beforeImage }) },
  { bank: "cathay", rule: "cathay-mybank-post", path: "/MyBank/Quicklinks/Home/NormalSignin", body: "CustID=A&ImageCheckCode=00000",
    site: async (beforeImage) => cathaySite(patternPng(70, 22), { beforeImage }) },
];

for (const { bank: id, rule, path, body = "x", site } of DENIED_CASES) {
  test(`${id}: a denied POST ${path} is aborted before it leaves the browser and stops the collection`, async () => {
    const bank = CALIBRATION_BANK_SPECS[id];
    const port = fakeBrowserPort(await site(`fetch('${path}', { method: 'POST', body: ${JSON.stringify(body)} })`), bank.contextOptions);
    const corpusDirectory = await mkdtemp(join(tmpdir(), "captcha-collect-denied-"));

    await assert.rejects(
      collectCorpus({
        bank,
        count: 2,
        delayMs: 0,
        corpusDirectory,
        browser: port,
        signal: new AbortController().signal,
        sleep: async () => {},
      }),
      (error) => error instanceof DeniedRequestError && error.denied.rule === rule && error.denied.path === path,
    );
    assert.ok(port.sent.some(({ method, url }) => method === "POST" && url.endsWith(path)), "the page attempted the login post");
    assert.ok(![...port.served, ...port.unexpected].some((line) => line.startsWith("POST ") && line.endsWith(path)),
      "the guard aborted it before any other route saw it");
    assert.deepEqual(await readCaptures(corpusDirectory), []);
  });
}

test("yuantabank: sign-in and CAPTCHA-check posts are denied while the announcement lookup is allowed", () => {
  const rules = CALIBRATION_BANK_SPECS.yuantabank.denyRules;
  const post = (path) => deniedBy(rules, { method: "POST", url: `https://ebank.yuantabank.com.tw${path}`, body: null })?.name ?? null;
  for (const path of ["/nib/tx/login", "/nib/tx/loginCheck", "/nib/cardctl/BeforeAX.jsp", "/nib/cardctl/AfterAX.jsp", "/nib/tx/announcementAction/x"])
    assert.equal(post(path), "yuantabank-nib-post", `${path} is denied`);
  assert.equal(post("/nib/tx/announcementAction"), null, "the login page's announcement lookup is allowed");
});

function deniedRule(id, host, method, path, body = null) {
  return deniedBy(CALIBRATION_BANK_SPECS[id].denyRules, { method, url: `https://${host}${path}`, body })?.name ?? null;
}

test("fubon: sign-in posts are denied while the login-state check and the session resume are allowed", () => {
  const post = (path, body) => deniedRule("fubon", "ebank.taipeifubon.com.tw", "POST", path, body);
  assert.equal(post("/B2C/B2CLoginServlet", "action=checkLogin&menuId="), null, "the login page's login-state check is allowed");
  assert.equal(post("/B2C/common/ContextFrame.faces", "autoResume=true&checkType=true&ajaxAction=doResumeAction&javax.faces.ViewState=v"), null,
    "the header frame's session resume is allowed");
  assert.equal(post("/B2C/B2CLoginServlet", "loginType=m1&action=login&userCaptcha=000000"), "fubon-login-servlet");
  assert.equal(post("/B2C/B2CLoginServlet", "action=checkLogin&menuId=&action=login"), "fubon-login-servlet");
  assert.equal(post("/B2C/common/PreLogin.faces", "ajaxAction=celebrusEncryptUserId&encryptUid=x"), "fubon-b2c-post");
  assert.equal(post("/B2C/common/ContextFrame.faces", "header_form%3Aheader_logout=1"), "fubon-context-frame-post");
  assert.equal(post("/B2C/common/ContextFrame.faces", "ajaxAction=celebrusEncryptUserId&ajaxAction=doResumeAction"), "fubon-context-frame-post",
    "a second ajaxAction cannot ride on the session resume");
  assert.equal(deniedRule("fubon", "ebank.taipeifubon.com.tw", "GET", "/B2C/captchaImage"), null);
});

test("sinopac: sign-in and CAPTCHA-validation posts are denied while the menu and advert lookups are allowed", () => {
  const post = (host, path) => deniedRule("sinopac", host, "POST", path, "x");
  for (const path of ["/MemberPortal/Member/MMALogin.aspx", "/ws/member/login/ws_validatecaptcha.ashx", "/Share/OnlineService/ValidateNumber.ashx",
    "/memberportal/member/mmalogin.aspx", "/WS/member/login/ws_validatecaptcha.ashx"])
    assert.equal(post("mma.sinopac.com", path), "sinopac-mma-post", `${path} is denied`);
  for (const [host, path] of [["mma.sinopac.com", "/Shared/ws_WebMenu.ashx"], ["mma.sinopac.com", "/Shared/ws_Adv.ashx"], ["dmp.sinopac.com", "/DMP_SA/API/"]])
    assert.equal(post(host, path), null, `${path} is allowed`);
});

test("hncb: the sign-in post is denied while the login page's Login.json lookup is allowed", () => {
  const post = (path) => deniedRule("hncb", "netbank.hncb.com.tw", "POST", path, "x");
  for (const path of ["/netbank/servlet/TrxDispatcher", "/netbank/pages/jsp/Login/html/Login.json/x", "/netbank/servlet/Other"])
    assert.equal(post(path), "hncb-netbank-post", `${path} is denied`);
  assert.equal(post("/netbank/pages/jsp/Login/html/Login.json"), null, "the login page's Login.json lookup is allowed");
  assert.equal(deniedRule("hncb", "netbank.hncb.com.tw", "GET", "/netbank/servlet/TrxDispatcher"), null, "the login page itself is a GET");
});

test("post: the sign-in transaction is denied while the home page's own transactions are allowed", () => {
  const post = (path, body) => deniedRule("post", "ipost.post.gov.tw", "POST", path, body);
  for (const [txn, biz] of [["I18N", "inquireAll"], ["LOGIN", "getPublicKey"], ["LOGIN", "getHomeAnnouncement"], ["SITEMAP", "inquireInfoConfList"],
    ["ANNOUNCEMENT", "getAdvertise"], ["ANNOUNCEMENT", "getAnnouncement"], ["CMFPG000", "getServerTime"]])
    assert.equal(post("/pst/EsoafDispatcher", esoafBody(txn, biz)), null, `${txn}/${biz} is allowed`);
  for (const [txn, biz] of [["LOGIN", "loginInquire"], ["LOGIN", "getServerTime"], ["CMFPG000", "getPublicKey"]])
    assert.equal(post("/pst/EsoafDispatcher", esoafBody(txn, biz)), "post-esoaf-transaction", `${txn}/${biz} is denied`);
  assert.equal(post("/pst/EsoafDispatcher", "x"), "post-esoaf-transaction");
  assert.equal(post("/pst/SessionServlet", "x"), "post-pst-post");
});

test("cathay: the CAPTCHA check and the sign-in post are denied while the login page and its image are GETs", () => {
  const rule = (method, path) => deniedRule("cathay", "www.cathaybk.com.tw", method, path);
  for (const path of ["/MyBank/Home/ChkImgCode", "/MyBank/Quicklinks/Home/NormalSignin", "/mybank/home/chkimgcode"])
    assert.equal(rule("POST", path), "cathay-mybank-post", `${path} is denied`);
  for (const path of ["/MyBank/", "/MyBank/Quicklinks/Home/ShowImage"])
    assert.equal(rule("GET", path), null, `${path} is allowed`);
});

for (const { bank: id, site, size } of [
  { bank: "fubon", site: fubonSite, size: [160, 30] },
  { bank: "sinopac", site: sinopacSite, size: [120, 41] },
  { bank: "hncb", site: hncbSite, size: [80, 30] },
  { bank: "post", site: postSite, size: [200, 45] },
  { bank: "cathay", site: cathaySite, size: [80, 32] },
]) {
  test(`${id}: an image of another natural size fails the capture, as the production source owner refuses it`, async () => {
    const log = [];
    const result = await collectCorpus({
      bank: CALIBRATION_BANK_SPECS[id], count: 1, delayMs: 0,
      corpusDirectory: await mkdtemp(join(tmpdir(), `captcha-collect-${id}-size-`)),
      browser: fakeBrowserPort(site(patternPng(...size))),
      signal: new AbortController().signal,
      sleep: async () => {}, log: (line) => log.push(line),
    });
    assert.deepEqual(result, { captured: 0, failed: 1 });
    assert.match(log.join("\n"), /failed: UnexpectedCaptchaSizeError/u);
  });
}

test("three consecutive capture failures stop the collection", async () => {
  const bank = CALIBRATION_BANK_SPECS.mega;
  const port = fakeBrowserPort(() => null);
  const log = [];
  const result = await collectCorpus({
    bank,
    count: 10,
    delayMs: 0,
    corpusDirectory: await mkdtemp(join(tmpdir(), "captcha-collect-failing-")),
    browser: port,
    signal: new AbortController().signal,
    sleep: async () => {},
    log: (line) => log.push(line),
  });
  assert.deepEqual(result, { captured: 0, failed: 3 });
  assert.equal(log.filter((line) => line.includes("failed")).length, 3);
});

test("capture failures log their class without raw error messages", async () => {
  const log = [];
  const detail = "raw challenge payload must not enter the log";
  const result = await collectCorpus({
    bank: { ...CALIBRATION_BANK_SPECS.rakuten, capture: async () => { throw new Error(detail); } },
    count: 3, delayMs: 0,
    corpusDirectory: await mkdtemp(join(tmpdir(), "captcha-collect-private-error-")),
    browser: { withPage: async () => { throw new Error("unexpected browser use"); } },
    signal: new AbortController().signal,
    sleep: async () => {}, log: (line) => log.push(line),
  });
  assert.deepEqual(result, { captured: 0, failed: 3 });
  const failures = log.filter((line) => line.includes("failed:"));
  assert.equal(failures.length, 3);
  assert.ok(failures.every((line) => line.includes("Error")));
  assert.ok(log.every((line) => !line.includes(detail)));
});

test("the guard route lets the CDP origin strip still apply to allowed requests", async () => {
  const origins = [];
  const server = createServer((request, response) => {
    origins.push([request.method, request.url, request.headers.origin ?? null]);
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<html></html>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  const denials = [];
  const port = guardedBrowser({
    async withPage(run) {
      const context = await browser.newContext();
      try { return await run(await context.newPage()); } finally { await context.close(); }
    },
  }, [{ name: "local-login", path: /\/login$/u }], (denied) => denials.push(denied));
  try {
    const context = { browser: port, signal: new AbortController().signal };
    await browserHttp(context, { pageUrl: `${root}/`, stripOriginFor: `${root}/*` }, async (http) => {
      assert.equal((await http({ method: "POST", url: `${root}/allowed`, body: "{}" })).status, 200);
      await assert.rejects(http({ method: "POST", url: `${root}/login`, body: "{}" }), { name: "SourceUnavailableError" });
    });
  } finally {
    server.close();
  }
  assert.deepEqual(origins, [["GET", "/", null], ["POST", "/allowed", null]], "allowed POST arrived without Origin; the denied one never arrived");
  assert.equal(denials[0]?.rule, "local-login");
});
