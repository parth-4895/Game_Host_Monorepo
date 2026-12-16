import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

function collectNodeModules(startDir) {
  const dirs = [];
  let cur = path.resolve(startDir);
  while (true) {
    const candidate = path.join(cur, 'node_modules');
    if (existsSync(candidate)) dirs.push(candidate);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return dirs;
}

function resolveSdkVendorDir() {
  for (const rel of ['../../vendor/game-plugin-sdk', '../vendor/game-plugin-sdk', '../../game-plugin-sdk']) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(path.join(dir, 'GamePluginContract.js'))) return dir;
  }
  return null;
}

// Shared by release bundling and local development. Never run developer build scripts.
export async function buildServer({ gameDir, outDir }) {
  const sourceDir = path.resolve(gameDir);
  const pkgRoot = fileURLToPath(new URL('../..', import.meta.url));
  const nodePaths = [...new Set([...collectNodeModules(sourceDir), ...collectNodeModules(pkgRoot)])];
  const vendorSdkDir = resolveSdkVendorDir();

  const sdkFallbackPlugin = {
    name: 'dev-kit-sdk-fallback',
    setup(pluginBuild) {
      if (!vendorSdkDir) return;
      const sdkFiles = new Map([
        ['game-plugin-sdk', path.join(vendorSdkDir, 'GamePluginContract.js')],
        ['game-plugin-sdk/GamePluginContract.js', path.join(vendorSdkDir, 'GamePluginContract.js')],
        ['game-plugin-sdk/ManifestSchema.js', path.join(vendorSdkDir, 'ManifestSchema.js')],
        ['game-plugin-sdk/PluginErrors.js', path.join(vendorSdkDir, 'PluginErrors.js')],
        ['game-plugin-sdk/manifest', path.join(vendorSdkDir, 'ManifestSchema.js')],
        ['game-plugin-sdk/errors', path.join(vendorSdkDir, 'PluginErrors.js')],
      ]);
      pluginBuild.onResolve({ filter: /^game-plugin-sdk(\/.*)?$/ }, (args) => {
        const mapped = sdkFiles.get(args.path);
        return mapped && existsSync(mapped) ? { path: mapped } : null;
      });
    },
  };

  const options = {
    entryPoints: [path.join(sourceDir, 'server/index.js')],
    bundle: true,
    platform: 'neutral',
    target: 'es2022',
    metafile: true,
    write: false,
    nodePaths,
    plugins: [sdkFallbackPlugin],
  };

  const esm = await build({ ...options, format: 'esm' });
  const context = await build({ ...options, format: 'iife', globalName: 'ConsoleGame' });
  for (const result of [esm, context]) {
    if (Object.values(result.metafile.outputs).some((o) => o.imports.length)) {
      throw new Error('Server bundle must be self-contained, without dynamic or external imports');
    }
  }
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'index.js'), esm.outputFiles[0].contents);
  await fs.writeFile(path.join(outDir, 'context.js'), context.outputFiles[0].contents);
}
