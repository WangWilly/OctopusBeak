import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  imageSelectionSolver,
  type VisionSelectionEngine,
} from "./image-selection-solver.ts";

const image = Buffer.from("challenge-image");

test("the image-selection solver returns a selection answer with the prompt", async () => {
  const engine: VisionSelectionEngine = {
    async select({ prompt }) {
      assert.equal(prompt, "traffic lights");
      return { selections: [{ x: 10, y: 20 }], confidence: 0.88 };
    },
  };
  const result = await imageSelectionSolver(engine).solve({
    image,
    challengeKind: "image-selection",
    prompt: "traffic lights",
  });
  assert.deepEqual(result, {
    selections: [{ x: 10, y: 20 }],
    confidence: 0.88,
  });
});

test("the image-selection solver rejects other kinds and a missing prompt", async () => {
  const solver = imageSelectionSolver({
    async select() {
      return { selections: [], confidence: 0 };
    },
  });
  await assert.rejects(
    solver.solve({ image, challengeKind: "text-captcha" }),
    /does not support challenge kind text-captcha/,
  );
  await assert.rejects(
    solver.solve({ image, challengeKind: "image-selection" }),
    /requires a challenge prompt/,
  );
});

test("the image-selection solver reads the image on-device only", () => {
  const source = readFileSync(
    new URL("./image-selection-solver.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /writeFile|appendFile|createWriteStream|from\("node:fs"\)/,
  );
  assert.doesNotMatch(
    source,
    /from\("node:http"\)|from\("node:https"\)|from\("node:net"\)|fetch\(/,
  );
  assert.doesNotMatch(source, /console\.(log|info|debug|warn)/);
});
