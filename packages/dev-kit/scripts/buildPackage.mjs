import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(pkgDir, "../..");
const shellDir = path.join(repoRoot, "apps/shell");
const sdkDir = path.join(repoRoot, "packages/game-plugin-sdk");
const distDir = path.join(pkgDir, "dist");
const vendorSdkDir = path.join(pkgDir, "vendor/game-plugin-sdk");
const panesUiDir = path.join(pkgDir, "ui/panes");

const pkgJson = JSON.parse(await fs.readFile(path.join(pkgDir, "package.json"), "utf8"));
const runtimeDeps = Object.keys(pkgJson.dependencies ?? {});
const externalDeps = runtimeDeps.filter((dep) => dep !== "zod");

const optionalNativeOrCloudDeps = [
  "isolated-vm",
  "node-datachannel",
  "@aws-sdk/*",
  "@supabase/supabase-js",
  "pg",
  "fsevents",
  "lightningcss",
  "@tailwindcss/*",
];

const nodeBuiltins = [
  ...new Set([
    ...builtinModules,
    ...builtinModules.map((mod) => `node:${mod}`),
  ]),
];

// 1. Build the multi-pane UI in apps/shell and stage it into packages/dev-kit/ui/panes/
const viteCli = path.join(shellDir, "node_modules/vite/bin/vite.js");
execFileSync(process.execPath, [viteCli, "build", "--config", "vite.devkit.config.js"], {
  cwd: shellDir,
  stdio: "inherit",
});

const builtShellDir = path.join(shellDir, "dist-devkit");
if (!existsSync(path.join(builtShellDir, "devkit.html"))) {
  throw new Error(`Expected built panes UI at ${builtShellDir}/devkit.html`);
}
await fs.rm(panesUiDir, { recursive: true, force: true });
await fs.mkdir(panesUiDir, { recursive: true });
await fs.cp(builtShellDir, panesUiDir, { recursive: true });

// 2. Vendor minimal game-plugin-sdk runtime files for game server builds outside the monorepo
await fs.rm(vendorSdkDir, { recursive: true, force: true });
await fs.mkdir(vendorSdkDir, { recursive: true });
for (const file of ["GamePluginContract.js", "ManifestSchema.js", "PluginErrors.js"]) {
  await fs.copyFile(path.join(sdkDir, file), path.join(vendorSdkDir, file));
}
await fs.writeFile(
  path.join(vendorSdkDir, "package.json"),
  JSON.stringify(
    {
      name: "game-plugin-sdk",
      version: "1.0.0",
      type: "module",
      main: "./GamePluginContract.js",
      exports: {
        ".": "./GamePluginContract.js",
        "./GamePluginContract.js": "./GamePluginContract.js",
        "./ManifestSchema.js": "./ManifestSchema.js",
        "./PluginErrors.js": "./PluginErrors.js",
        "./manifest": "./ManifestSchema.js",
        "./errors": "./PluginErrors.js",
      },
    },
    null,
    2,
  ) + "\n",
);

// 3. Bundle all ESM entrypoints of @game-portal/dev-kit into dist/
await fs.rm(distDir, { recursive: true, force: true });

const treeShakeOptionalPlugin = {
  name: "tree-shake-optional-externals",
  setup(pluginBuild) {
    // Allow esbuild to drop unused re-exports (e.g. Postgres repos from @game-portal/data barrel)
    // when nothing in dev-kit calls createPool().
    pluginBuild.onResolve({ filter: /^(pg|@supabase\/supabase-js|@aws-sdk\/.+)$/ }, (args) => ({
      path: args.path,
      external: true,
      sideEffects: false,
    }));
  },
};

const result = await build({
  absWorkingDir: pkgDir,
  entryPoints: {
    cli: "src/cli.js",
    index: "src/index.js",
    server: "src/layers/createStandaloneGameServer.js",
    startDevKit: "src/startDevKit.js",
    panesRuntime: "src/panesRuntime.js",
    GameServerClient: "src/client/GameServerClient.js",
    startLayer: "src/layers/startLayer.js",
    wsJwt: "src/auth/wsJwt.js",
    createDevApiApp: "src/devApi/createDevApiApp.js",
    simulationWorker: "src/game/simulationWorker.js",
  },
  outdir: distDir,
  bundle: true,
  splitting: true,
  treeShaking: true,
  format: "esm",
  platform: "node",
  target: "node20",
  chunkNames: "chunks/[name]-[hash]",
  mainFields: ["module", "main"],
  external: [...nodeBuiltins, ...externalDeps, ...optionalNativeOrCloudDeps],
  plugins: [treeShakeOptionalPlugin],
  metafile: true,
  logLevel: "info",
});

// Build standalone browser-safe client SDKs (`@game-portal/dev-kit/game-client` & `./iframe-client`)
// with zero Node built-ins or external chunks so frontends and Node scripts share identical builds.
const clientBuild = await build({
  absWorkingDir: pkgDir,
  entryPoints: {
    GameClient: "src/client/GameClient.js",
    IframeClient: "src/client/IframeClient.js",
  },
  outdir: distDir,
  bundle: true,
  splitting: false,
  treeShaking: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  metafile: true,
  logLevel: "info",
});

for (const [outFile, meta] of Object.entries(clientBuild.metafile.outputs)) {
  if (meta.imports.some((imp) => imp.external)) {
    throw new Error(`Browser client bundle ${outFile} must have zero external imports`);
  }
}

// Ensure single shebang and executable bit on dist/cli.js
const cliOutPath = path.join(distDir, "cli.js");
let cliCode = await fs.readFile(cliOutPath, "utf8");
cliCode = cliCode.replace(/^(#!.*\n)+/, "#!/usr/bin/env node\n");
await fs.writeFile(cliOutPath, cliCode, { mode: 0o755 });

// Audit external imports in bundled outputs to confirm no monorepo or workspace:* escapes remain
const allImports = new Set();
const forbiddenImports = [];
for (const [outFile, meta] of Object.entries(result.metafile.outputs)) {
  for (const imp of meta.imports) {
    if (imp.external) {
      allImports.add(imp.path);
      if (
        imp.path.startsWith("@game-portal/") ||
        imp.path === "game-plugin-sdk" ||
        imp.path.startsWith("@parthgoyal123/") ||
        imp.path.includes("/apps/") ||
        imp.path.includes("../../../")
      ) {
        forbiddenImports.push(`${outFile} -> ${imp.path}`);
      }
    }
  }
}

if (forbiddenImports.length) {
  throw new Error(`Forbidden workspace escapes in bundle:\n${forbiddenImports.join("\n")}`);
}

console.log("External imports retained in dist/:", [...allImports].sort().join(", "));
