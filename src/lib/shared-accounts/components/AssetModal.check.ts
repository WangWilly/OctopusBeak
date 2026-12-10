import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Component } from "svelte";
import { createServer, type ViteDevServer } from "vite";

const source = readFileSync(new URL("./AssetModal.svelte", import.meta.url), "utf8");

test("position values preserve canonical exact values when present", () => {
  assert.match(source, /row\.valueExact/);
  assert.match(source, /formatPositionValue\(row\)/);
  assert.match(source, /exact: row\.valueExact \?\? undefined/);
});

test("quantity-only positions keep their explicit awaiting valuation state", () => {
  assert.match(source, /row\.value === null && !row\.valueExact/);
  assert.match(source, /positions\.valueAwaiting/);
});

test("a holding's return shows its sign in neutral ink, never a gain or loss colour", async () => {
  const server: ViteDevServer = await createServer({
    configFile: new URL("../../../../vite.config.ts", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  try {
    const { render } = await server.ssrLoadModule("svelte/server") as { render: typeof import("svelte/server").render };
    const modal = await server.ssrLoadModule("/src/lib/shared-accounts/components/AssetModal.svelte") as {
      default: Component<Record<string, unknown>>;
    };
    const position = (symbol: string, value: number, cost: number) => ({
      symbol, name: symbol, units: "1", value, valueExact: { coefficient: String(value), scale: 0 }, currency: "TWD",
      cost: { currency: "TWD", value: cost, exact: { coefficient: String(cost), scale: 0 } },
    });
    const body = render(modal.default, {
      props: { open: true, account: null, rows: [position("GAIN", 10500, 10000), position("LOSS", 9400, 10000), position("FLAT", 10000, 10000)] },
    }).body;
    const returns = [...body.matchAll(/<td\b[^>]*data-position-return[^>]*>([\s\S]*?)<\/td>/gu)].map(([, cell]) => cell!);
    assert.equal(returns.length, 3);
    const text = returns.map((cell) => cell.replace(/<!--[\s\S]*?-->/gu, "").replace(/<[^>]+>/gu, "").trim());
    assert.deepEqual(text, ["+5.0%", "0.0%", "−6.0%"], "the sign alone tells a gain from a loss");
    for (const cell of returns) assert.doesNotMatch(cell, /\b(positive|negative|good|bad|success|danger)\b/u);
    assert.doesNotMatch(body, /class="[^"]*\b(positive|negative)\b/u, "the stacked return under the cost is neutral too");
  } finally {
    await server.close();
  }
});
