import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const exec = promisify(execFile);
const npm = process.platform === 'win32'
  ? [process.execPath, path.resolve(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')]
  : ['npm'];
const npmExec = (args, options) => exec(npm[0], [...npm.slice(1), ...args], options);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sdk = path.join(root, 'packages/game-plugin-sdk');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'game-plugin-sdk-pack-'));
try {
  const npmCache = path.join(temp, 'npm-cache');
  const packed = JSON.parse((await npmExec(['pack', '--json', '--cache', npmCache, '--pack-destination', temp], { cwd: sdk })).stdout);
  const tarball = path.join(temp, packed[0].filename);
  const consumer = path.join(temp, 'sample-game');
  await fs.mkdir(path.join(consumer, 'server'), { recursive: true });
  await fs.writeFile(path.join(consumer, 'package.json'), JSON.stringify({
    name: 'sdk-package-smoke-game', private: true, type: 'module',
    dependencies: { 'game-plugin-sdk': `file:${tarball}`, zod: '^3.23.0' },
  }, null, 2));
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
import { z } from 'zod';
export const actionSchema = z.object({ move: z.string() });
export default class SampleGame extends GamePluginContract {
  getExecutionModel() { return 'sync_state'; }
}
const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
if (!manifestSchema.safeParse(manifest).success || typeof InvalidActionError !== 'function') process.exit(1);
`);
  await npmExec(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', npmCache], { cwd: consumer });
  await exec(process.execPath, ['--input-type=module', '-e', `await import('./server/context.js')`], { cwd: consumer });
  console.log(`SDK tarball ${packed[0].filename} installed and sample game validated outside the workspace.`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
