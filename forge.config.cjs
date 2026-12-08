const { FusesPlugin } = require("@electron-forge/plugin-fuses");
const { FuseV1Options, FuseVersion } = require("@electron/fuses");
const { packagedBrowserArtifactIgnore } = require("./scripts/desktop-browser-payload.cjs");

const shouldSign = process.env.OCTOPUSBEAK_SIGN === "1";
const notaryProfile = process.env.OCTOPUSBEAK_NOTARY_PROFILE || "OctopusBeakNotary";
const notaryKeychain = process.env.OCTOPUSBEAK_NOTARY_KEYCHAIN;

module.exports = {
  packagerConfig: {
    name: "OctopusBeak",
    executableName: "OctopusBeak",
    appBundleId: "app.octopusbeak.desktop",
    appCategoryType: "public.app-category.finance",
    icon: "electron/assets/icon",
    asar: false,
    ignore: [
      /^\/\.git($|\/)/,
      /^\/\.githooks($|\/)/,
      /^\/\.github($|\/)/,
      /^\/\.codex($|\/)/,
      /^\/\.agents($|\/)/,
      /^\/\.svelte-kit($|\/)/,
      /^\/\.env(?:\..*)?$/,
      /^\/\.libretto($|\/)/,
      /^\/\.superpowers($|\/)/,
      /^\/site($|\/)/,
      /^\/data($|\/)/,
      packagedBrowserArtifactIgnore,
      // onnxruntime-web ships every browser backend (about 145 MB). Its Node
      // entry loads only onnxruntime-common and the SIMD wasm with its loader.
      /^[/\\]node_modules[/\\]onnxruntime-web[/\\](?!package\.json$|dist(?:[/\\](?:ort\.node\.min\.m?js|ort-wasm-simd-threaded\.(?:mjs|wasm)))?$)/u,
      /^[/\\]node_modules[/\\]onnxruntime-common[/\\](?!package\.json$|dist(?:[/\\](?:cjs|esm)(?:[/\\](?:[^/\\]+\.js|package\.json))?)?$)/u,
      // That entry never loads onnxruntime-web's other dependencies, and no
      // other production package needs them (scripts/forge-config.check.mjs).
      /^[/\\]node_modules[/\\](?:protobufjs|@protobufjs[/\\][^/\\]+|flatbuffers|long|platform|guid-typescript|@types[/\\]node|undici-types)[/\\]/u,
      // ADR 0165: a ddddocr model enters the App only with the CAPTCHA family plan that uses it.
      /^[/\\]src[/\\]lib[/\\]automation[/\\]server[/\\]models[/\\]ddddocr(?:$|[/\\])/u,
      /^\/docs($|\/)/,
      /^\/downloads($|\/)/,
      /^\/playground($|\/)/,
      /^\/out($|\/)/,
      /^\/reports($|\/)/,
      /^\/scripts\/tdcc-probe(?:\.mjs$|$|\/)/,
      /^\/scripts\/esun-deposit-probe(?:\.ts$|$|\/)/,
    ],
    ...(shouldSign
      ? {
          osxSign: {},
          osxNotarize: {
            keychainProfile: notaryProfile,
            ...(notaryKeychain ? { keychain: notaryKeychain } : {}),
          },
        }
      : {}),
  },
  plugins: [
    // The packaged binary refuses to start as plain Node or under a debugger.
    // GrantFileProtocolExtraPrivileges stays on: without it a file:// page cannot
    // read localStorage, and the move to app:// carries preferences out of file://.
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
    }),
  ],
  makers: [
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: {
        format: "ULFO",
        icon: "electron/assets/icon.icns",
        background: "electron/assets/dmg-background.png",
        iconSize: 112,
        contents: ({ appPath }) => [
          { x: 170, y: 220, type: "file", path: appPath },
          { x: 490, y: 220, type: "link", path: "/Applications" },
          { x: 170, y: 640, type: "position", path: ".background" },
          { x: 490, y: 640, type: "position", path: ".VolumeIcon.icns" },
        ],
      },
    },
    {
      name: "@electron-forge/maker-zip",
      platforms: ["darwin"],
    },
  ],
};
