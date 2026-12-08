import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { constantLogitsOnnxModel } from "../src/lib/automation/server/ddddocr-check-support.ts";
import { isPackagedLfsAsset } from "./packaged-lfs-assets.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(scriptsRoot);
const require = createRequire(import.meta.url);
const forgeConfig = require(join(repoRoot, "forge.config.cjs"));
const { populateIgnoredPaths, userPathFilter } = require("@electron/packager/dist/copy-filter.js");

function isIgnored(path) {
  const normalized = `/${path.replaceAll("\\", "/").replace(/^\/+/, "")}`;
  return forgeConfig.packagerConfig.ignore.some((pattern) =>
    pattern instanceof RegExp ? pattern.test(normalized) : normalized.includes(pattern),
  );
}

test("Forge leaves local app data out of the installer", () => {
  for (const path of ["/data", "/data/ledger/ledger.sqlite"]) {
    assert.equal(isIgnored(path), true, `${path} must not enter the installer`);
  }
});

test("Forge leaves the development probes and local reports out of the installer", () => {
  for (const path of [
    "/scripts/tdcc-probe.mjs",
    "/scripts/esun-deposit-probe.ts",
    "/scripts/esun-deposit-probe",
    "/scripts/esun-deposit-probe/probe.ts",
    "/scripts/tdcc-probe",
    "/scripts/tdcc-probe/probe.ts",
    "/reports",
    "/reports/tdcc-probe/session-log.jsonl",
  ]) {
    assert.equal(isIgnored(path), true, `${path} must not enter the installer`);
  }
  assert.equal(isIgnored("/scripts/desktop-browser-payload.cjs"), false);
  assert.equal(isIgnored("/src/workflows/tdcc-epassbook-client.ts"), false);
});

test("Forge keeps only Chromium headless-shell and FFmpeg payload directories", () => {
  const localBrowserRoot = "/node_modules/playwright-core/.local-browsers";
  for (const relativePath of [
    `${localBrowserRoot}/chromium-1234/chrome-mac/Chromium.app`,
    `${localBrowserRoot}/firefox-1538/firefox/firefox`,
    `${localBrowserRoot}/webkit-2336/pw_run.sh`,
    `${localBrowserRoot}/chromium_headless_shell-9999/stale-shell`,
    `${localBrowserRoot}/.links`,
  ]) {
    assert.equal(isIgnored(relativePath), true, `${relativePath} must not enter the installer`);
  }
  assert.equal(isIgnored(`${localBrowserRoot}/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64`), false);
  assert.equal(isIgnored(`${localBrowserRoot}/ffmpeg-1011/ffmpeg-mac`), false);
  assert.equal(isIgnored(localBrowserRoot), false, "Forge must still descend into the local browser root");
  const windowsPath = "\\node_modules\\playwright-core\\.local-browsers\\firefox-1538\\firefox.exe";
  assert.ok(
    forgeConfig.packagerConfig.ignore.some((pattern) => pattern instanceof RegExp && pattern.test(windowsPath)),
    "Windows path separators must not bypass the exclusion",
  );
});

test("Electron Packager's copy filter keeps the exact shell payload from a residue fixture", async () => {
  const temp = mkdtempSync(join(tmpdir(), "octopusbeak-packager-browser-fixture-"));
  try {
    const appRoot = join(temp, "source");
    const browserRoot = join(appRoot, "node_modules", "playwright-core", ".local-browsers");
    const kept = ["chromium_headless_shell-1234", "ffmpeg-1011"];
    const excluded = ["chromium-1234", "firefox-1538", "webkit-2336", "chromium_headless_shell-9999", ".links"];
    for (const name of [...kept, ...excluded]) {
      const directory = join(browserRoot, name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "fixture-file"), name);
    }

    const options = {
      dir: appRoot,
      out: join(temp, "out"),
      name: "OctopusBeak",
      platform: process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux",
      arch: process.arch === "arm64" ? "arm64" : "x64",
      ignore: forgeConfig.packagerConfig.ignore,
      prune: false,
      junk: false,
    };
    populateIgnoredPaths(options);
    const include = await userPathFilter(options);
    assert.equal(await include(browserRoot), true, "Packager must descend into the browser root");
    for (const name of kept) {
      assert.equal(await include(join(browserRoot, name)), true, `${name} directory should be packaged`);
      assert.equal(await include(join(browserRoot, name, "fixture-file")), true, `${name} runtime asset should be packaged`);
    }
    for (const name of excluded) {
      assert.equal(await include(join(browserRoot, name)), false, `${name} residue must be excluded`);
      assert.equal(await include(join(browserRoot, name, "fixture-file")), false, `${name} contents must be excluded`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

async function packagedFilesUnder(packageNames, base = "node_modules") {
  const options = {
    dir: repoRoot,
    out: join(tmpdir(), "octopusbeak-packager-out"),
    name: "OctopusBeak",
    platform: process.platform,
    arch: process.arch,
    ignore: forgeConfig.packagerConfig.ignore,
    prune: false,
  };
  populateIgnoredPaths(options);
  const include = await userPathFilter(options);
  const kept = [];
  async function walk(relativePath) {
    const absolutePath = join(repoRoot, base, relativePath);
    if (!(await include(absolutePath))) return;
    if (!statSync(absolutePath).isDirectory()) {
      kept.push(relativePath);
      return;
    }
    for (const entry of readdirSync(absolutePath).sort()) await walk(`${relativePath}/${entry}`);
  }
  for (const name of packageNames) await walk(name);
  return kept;
}

test("Forge keeps only the onnxruntime-web files its Node entry loads, and they run a session", async () => {
  const kept = await packagedFilesUnder(["onnxruntime-web", "onnxruntime-common"]);
  assert.deepEqual(kept.filter((path) => path.startsWith("onnxruntime-web/")), [
    "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
    "onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
    "onnxruntime-web/dist/ort.node.min.js",
    "onnxruntime-web/dist/ort.node.min.mjs",
    "onnxruntime-web/package.json",
  ]);
  const common = kept.filter((path) => path.startsWith("onnxruntime-common/"));
  for (const flavor of ["cjs", "esm"]) {
    const scripts = readdirSync(join(repoRoot, "node_modules", "onnxruntime-common", "dist", flavor))
      .filter((name) => name.endsWith(".js") || name === "package.json")
      .map((name) => `onnxruntime-common/dist/${flavor}/${name}`);
    assert.ok(scripts.length > 1 && scripts.every((path) => common.includes(path)), `every ${flavor} script is packaged`);
  }
  assert.deepEqual(
    common.filter((path) => !/^onnxruntime-common\/(?:package\.json|dist\/(?:cjs|esm)\/(?:[^/]+\.js|package\.json))$/u.test(path)),
    [],
    "only scripts and manifests of onnxruntime-common are packaged",
  );

  const temp = mkdtempSync(join(tmpdir(), "octopusbeak-onnxruntime-web-payload-"));
  try {
    for (const path of kept) {
      mkdirSync(dirname(join(temp, "node_modules", path)), { recursive: true });
      copyFileSync(join(repoRoot, "node_modules", path), join(temp, "node_modules", path));
    }
    const logits = [[0.5, 1.5], [2.5, 3.5]];
    writeFileSync(join(temp, "model.onnx"), constantLogitsOnnxModel("pixels", logits));
    const session = `
      ort.env.wasm.numThreads = 1;
      const model = await ort.InferenceSession.create(readFileSync("model.onnx"), { executionProviders: ["wasm"] });
      const outputs = await model.run({ pixels: new ort.Tensor("float32", new Float32Array(64 * 3), [1, 1, 64, 3]) });
      process.stdout.write(JSON.stringify({ dims: outputs.output.dims, values: Array.from(outputs.output.data) }));
    `;
    writeFileSync(join(temp, "probe.cjs"), `const ort = require("onnxruntime-web");
      const { readFileSync } = require("node:fs");
      (async () => { ${session} })().catch((error) => { console.error(error); process.exit(1); });`);
    writeFileSync(join(temp, "probe.mjs"), `import * as ort from "onnxruntime-web";
      import { readFileSync } from "node:fs";
      ${session}`);
    const env = { ...process.env };
    delete env.NODE_PATH;
    for (const probe of ["probe.cjs", "probe.mjs"]) {
      const run = spawnSync(process.execPath, [probe], { cwd: temp, env, encoding: "utf8" });
      assert.equal(run.status, 0, `${probe} loads the packaged files: ${run.stderr}`);
      assert.deepEqual(JSON.parse(run.stdout), { dims: [2, 1, 2], values: logits.flat() }, `${probe} runs a session`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("Forge drops onnxruntime-web's unused dependencies, which no other production package needs", async () => {
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")).packages;
  const production = Object.entries(lock).filter(([path, meta]) => path.startsWith("node_modules/") && !meta.dev);
  const rules = forgeConfig.packagerConfig.ignore.filter((rule) => rule instanceof RegExp);
  const dropped = production
    .map(([path]) => path.slice("node_modules/".length))
    .filter((name) => rules.some((rule) => rule.test(`/node_modules/${name}/package.json`)));
  assert.deepEqual(dropped.filter((name) => !name.startsWith("@protobufjs/")).sort(), [
    "@types/node", "flatbuffers", "guid-typescript", "long", "platform", "protobufjs", "undici-types",
  ]);
  assert.ok(dropped.some((name) => name.startsWith("@protobufjs/")), "protobufjs helpers are dropped");
  for (const name of dropped) {
    const dependents = production
      .filter(([, meta]) => name in { ...meta.dependencies, ...meta.optionalDependencies, ...meta.peerDependencies })
      .map(([path]) => path.slice("node_modules/".length));
    assert.deepEqual(
      dependents.filter((dependent) => dependent !== "onnxruntime-web" && !dropped.includes(dependent)),
      [],
      `${name} is needed only inside onnxruntime-web's dependencies`,
    );
  }
  assert.deepEqual(await packagedFilesUnder(dropped), [], "none of their files are packaged");
});

test("Forge leaves the ddddocr model out of the installer and keeps the speech model", async () => {
  const kept = await packagedFilesUnder(["models"], "src/lib/automation/server");
  assert.deepEqual(kept.filter((path) => path.startsWith("models/ddddocr")), []);
  assert.ok(kept.includes("models/sherpa-onnx-paraformer-zh-small/model.int8.onnx"), "the speech model is packaged");
  const windowsPath = "\\src\\lib\\automation\\server\\models\\ddddocr\\common-alnum-fp16.onnx";
  assert.ok(
    forgeConfig.packagerConfig.ignore.some((pattern) => pattern instanceof RegExp && pattern.test(windowsPath)),
    "Windows path separators must not bypass the exclusion",
  );
  assert.equal(isIgnored("/src/lib/automation/server/ddddocr-recognition.ts"), false);
});

test("Forge DMG uses the OctopusBeak volume icon and branded drag-to-install window", () => {
  const dmg = forgeConfig.makers.find((maker) => maker.name === "@electron-forge/maker-dmg").config;
  assert.equal(dmg.icon, forgeConfig.packagerConfig.icon + ".icns");
  for (const asset of [dmg.icon, dmg.background, dmg.background.replace(/\.png$/, "@2x.png")]) {
    assert.ok(statSync(join(repoRoot, asset)).isFile(), `${asset} must exist`);
  }
  const contents = dmg.contents({ appPath: "/tmp/OctopusBeak.app" });
  assert.deepEqual(contents.map(({ type, path }) => [type, path]), [
    ["file", "/tmp/OctopusBeak.app"],
    ["link", "/Applications"],
    ["position", ".background"],
    ["position", ".VolumeIcon.icns"],
  ]);
});

test("Forge flips the fuses that let the packaged binary run as Node or under a debugger", () => {
  const { FuseV1Options } = require("@electron/fuses");
  const fuses = forgeConfig.plugins.find((plugin) => plugin.name === "fuses");
  assert.ok(fuses, "the fuses plugin is configured");
  assert.equal(fuses.fusesConfig[FuseV1Options.RunAsNode], false);
  assert.equal(fuses.fusesConfig[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(fuses.fusesConfig[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.notEqual(
    fuses.fusesConfig[FuseV1Options.GrantFileProtocolExtraPrivileges],
    false,
    "file:// localStorage stays readable so preferences can move to app://",
  );
});

test("the release asset check expects exactly the LFS files Forge packages", () => {
  const manifest = JSON.parse(spawnSync("git", ["lfs", "ls-files", "--json"], { cwd: repoRoot, encoding: "utf8" }).stdout);
  assert.ok(manifest.files.some(({ name }) => name.startsWith("src/lib/automation/server/models/ddddocr/")));
  for (const { name } of manifest.files) {
    assert.equal(isPackagedLfsAsset(name), !isIgnored(`/${name}`), `${name}: check-packaged-assets.mjs and Forge disagree`);
  }
});
