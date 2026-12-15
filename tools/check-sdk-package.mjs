import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const exec = promisify(execFile);
const winGlobalPnpm = process.platform === 'win32' && process.env.APPDATA
  ? path.join(process.env.APPDATA, 'npm/node_modules/pnpm/bin/pnpm.mjs')
  : null;
const pnpmExec = (args, options) => {
  if (winGlobalPnpm && existsSync(winGlobalPnpm)) {
    return exec(process.execPath, [winGlobalPnpm, ...args], options);
  }
  return exec('pnpm', args, { shell: process.platform === 'win32', ...options });
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'game-plugin-sdk-pack-'));
try {
  const packages = [
    ['game-plugin-sdk', 'packages/game-plugin-sdk', []],
    ['@parthgoyal123/console-sdk-shared', 'packages/shared', []],
    ['@parthgoyal123/console-sdk', 'packages/console-sdk', ['@parthgoyal123/console-sdk-shared']],
    ['@parthgoyal123/console-sdk-async', 'packages/console-sdk-async', [
      '@parthgoyal123/console-sdk',
      '@parthgoyal123/console-sdk-shared',
    ]],
  ];
  const versions = Object.fromEntries(await Promise.all(packages.map(async ([name, directory]) => {
    const { version } = JSON.parse(await fs.readFile(path.join(root, directory, 'package.json'), 'utf8'));
    return [name, version];
  })));
  const tarballs = {};
  for (const [name, directory, internalDependencies] of packages) {
    const expectedWorkspaceDependencies = Object.fromEntries(internalDependencies.map(dependency => [dependency, `^${versions[dependency]}`]));
    const packageDirectory = path.join(root, directory);
    const before = new Set((await fs.readdir(temp)).filter(file => file.endsWith('.tgz')));
    await pnpmExec(['pack', '--pack-destination', temp], { cwd: packageDirectory });
    const created = (await fs.readdir(temp)).filter(file => file.endsWith('.tgz') && !before.has(file));
    if (created.length !== 1) throw new Error(`Expected one packed archive for ${name}, found ${created.length}`);
    tarballs[name] = path.join(temp, created[0]);
    const packedManifest = JSON.parse((await exec('tar', ['-xOf', tarballs[name], 'package/package.json'])).stdout);
    if (packedManifest.name !== name) throw new Error(`Packed package name mismatch: expected ${name}, got ${packedManifest.name}`);
    if (Object.values(packedManifest.dependencies ?? {}).some(version => version.startsWith('workspace:'))) {
      throw new Error(`Packed package ${name} still contains a workspace dependency`);
    }
    for (const [dependency, range] of Object.entries(expectedWorkspaceDependencies)) {
      if (packedManifest.dependencies?.[dependency] !== range) {
        throw new Error(`Packed ${name} must depend on ${dependency}@${range}; got ${packedManifest.dependencies?.[dependency] ?? 'no dependency'}`);
      }
    }
  }
  const consumer = path.join(temp, 'sample-game');
  const store = path.join(temp, 'pnpm-store');
  await fs.mkdir(path.join(consumer, 'server'), { recursive: true });
  await fs.writeFile(path.join(consumer, 'package.json'), JSON.stringify({
    name: 'sdk-package-smoke-game', private: true, type: 'module',
    dependencies: {
      ...Object.fromEntries(Object.entries(tarballs).map(([name, tarball]) => [name, `file:${tarball}`])),
      zod: '^4.4.3',
    },
  }, null, 2));
  const overrides = Object.entries(tarballs).map(([name, tarball]) => `  ${JSON.stringify(name)}: ${JSON.stringify(`file:${tarball}`)}`).join('\n');
  await fs.writeFile(path.join(consumer, 'pnpm-workspace.yaml'), `packages:\n  - .\noverrides:\n${overrides}\n`);
  await fs.writeFile(path.join(consumer, 'manifest.json'), JSON.stringify({
    manifestVersion: 1, gameId: '00000000-0000-4000-8000-000000000000',
    publicName: 'sample/game', displayName: 'SDK Package Smoke Game', version: '1.0.0',
    sdkVersion: '^1.0.0', executionModel: 'sync_state',
    playerConfig: { minPlayers: 2, maxPlayers: 2 }, leaderboardTypes: ['wins'],
    turnConfig: { turnTimeoutSeconds: 60, turnTimeoutAction: 'forfeit' },
  }, null, 2));
  await fs.writeFile(path.join(consumer, 'server', 'context.js'), `
import { GamePluginContract } from 'game-plugin-sdk';
import { manifestSchema } from 'game-plugin-sdk/manifest';
import { InvalidActionError } from 'game-plugin-sdk/errors';
import { Opcode } from '@parthgoyal123/console-sdk-shared';
import { ConsoleSDKError } from '@parthgoyal123/console-sdk';
import { AsyncConsoleSDK } from '@parthgoyal123/console-sdk-async';
import { z } from 'zod';
export const actionSchema = z.object({ move: z.string() });
export default class SampleGame extends GamePluginContract {
  getExecutionModel() { return 'sync_state'; }
}
const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
if (!manifestSchema.safeParse(manifest).success || typeof InvalidActionError !== 'function' ||
    typeof Opcode !== 'object' || typeof ConsoleSDKError !== 'function' || typeof AsyncConsoleSDK !== 'function') process.exit(1);
`);
  await pnpmExec(['install', '--ignore-scripts', '--no-frozen-lockfile', '--node-linker=hoisted', '--package-import-method=copy', '--store-dir', store], { cwd: consumer });
  await exec(process.execPath, ['--input-type=module', '-e', `await import('./server/context.js')`], { cwd: consumer });
  console.log(`All ${packages.length} SDK tarballs installed and imported by a sample game outside the workspace.`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
