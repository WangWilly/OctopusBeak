import assert from "node:assert/strict";
import test from "node:test";
import { launchCheckBrowser } from "../check-browser.fixtures.ts";
import { strictSourceText } from "../source-text.ts";
import { keepEsunTimelineReplies, loadNextEsunTimelinePage } from "../../../workflows/esun-credit-card-statements.ts";
import { frameScope } from "../../../workflows/frame-scope.ts";
import type { ProviderResponseDeclaration } from "../../../workflows/provider-response.ts";
import { sourceReader } from "../../../workflows/provider-response-reader.ts";

const CANCELLED = new Error("synthetic cancellation");

const TIMELINE: ProviderResponseDeclaration<"optional"> = {
  label: "E.SUN timeline",
  host: "ebank.esunbank.com.tw",
  endpoints: [{ path: "/GW/creditLastYear/getFilterResult", method: "POST", search: /^(?:\?.*)?$/su }],
  cacheControl: [],
  providerDate: "optional",
};

const reader = sourceReader({
  now: () => new Date().toISOString(),
  text: strictSourceText,
});

test("E.SUN timeline still loads the next page when content grows after the first scroll", async () => {
  const browser = await launchCheckBrowser();
  try {
    const page = await browser.newPage();
    let requests = 0;
    await page.route("https://ebank.esunbank.com.tw/GW/**", async (route) => {
      requests += 1;
      await route.fulfill({ contentType: "application/json", body: "{\"page\":2}" });
    });
    await page.setContent(`
      <div class="timeline-query-continer" style="height:100px;overflow:auto">
        <div id="content" style="height:500px"></div>
      </div>
      <script>
        const container = document.querySelector('.timeline-query-continer');
        let growing = true;
        let requested = false;
        container.addEventListener('scroll', () => {
          if (growing) {
            growing = false;
            document.querySelector('#content').style.height = '800px';
            return;
          }
          if (!requested && container.scrollTop + container.clientHeight >= container.scrollHeight) {
            requested = true;
            fetch('https://ebank.esunbank.com.tw/GW/creditLastYear/getFilterResult', {method: 'POST'});
          }
        });
      </script>
    `);
    const popup = frameScope(page, new AbortController().signal);
    const next = await loadNextEsunTimelinePage(popup, keepEsunTimelineReplies(popup, reader, TIMELINE), 1_000);
    assert.deepEqual(next, { page: 2 });
    assert.equal(requests, 1);
  } finally {
    await browser.close();
  }
});

test("E.SUN timeline parts the page asks for by itself are read in order, not missed", async () => {
  const browser = await launchCheckBrowser();
  try {
    const page = await browser.newPage();
    await page.route("https://ebank.esunbank.com.tw/GW/**", async (route) => {
      await route.fulfill({ contentType: "application/json", body: route.request().postData()! });
    });
    await page.setContent(`
      <div class="timeline-query-continer" style="height:100px;overflow:auto">
        <div style="height:500px"></div>
      </div>
      <script>
        const ask = (cursor) => fetch('https://ebank.esunbank.com.tw/GW/creditLastYear/getFilterResult', {
          method: 'POST',
          body: JSON.stringify({cursor}),
        });
        async function open() { for (const cursor of [1, 2, 3]) await (await ask(cursor)).text(); }
        document.querySelector('.timeline-query-continer').addEventListener('scroll', () => ask(4), {once: true});
      </script>
    `);
    const popup = frameScope(page, new AbortController().signal);
    const replies = keepEsunTimelineReplies(popup, reader, TIMELINE);
    await page.evaluate("open()");
    const parts = [await replies.next(1_000)];
    while (parts.length < 4) parts.push(await loadNextEsunTimelinePage(popup, replies, 1_000));
    assert.deepEqual(parts, [{ cursor: 1 }, { cursor: 2 }, { cursor: 3 }, { cursor: 4 }]);
  } finally {
    await browser.close();
  }
});

test("cancelling the run stops a timeline scroll still waiting for its container", async () => {
  const browser = await launchCheckBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent("<p>載入中</p>");
    const controller = new AbortController();
    setTimeout(() => controller.abort(CANCELLED), 300);
    const started = Date.now();
    const popup = frameScope(page, controller.signal);
    await assert.rejects(
      loadNextEsunTimelinePage(popup, keepEsunTimelineReplies(popup, reader, TIMELINE)),
      (error: unknown) => error === CANCELLED,
    );
    assert.ok(Date.now() - started < 2_000);

    await page.evaluate(() => {
      document.body.innerHTML = `
        <div class="timeline-query-continer" style="height:100px;overflow:auto">
          <div style="height:500px"></div>
        </div>`;
    });
    await page.waitForTimeout(500);
    const scrolled = await page.locator(".timeline-query-continer").evaluate((element) => element.scrollTop);
    assert.equal(scrolled, 0, "a scroll still pending after the abort would follow the bank's page after the run ended");
  } finally {
    await browser.close();
  }
});
