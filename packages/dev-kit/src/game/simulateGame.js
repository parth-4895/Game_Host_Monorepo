import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function resolveWorkerPath() {
  for (const rel of ['./simulationWorker.js', '../simulationWorker.js']) {
    const p = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(p)) return p;
  }
  return fileURLToPath(new URL('./simulationWorker.js', import.meta.url));
}
import { validateArtifact } from './validateArtifact.js';

// Author-side execution of LOCAL TRUSTED code. A child process provides a deadline
// and heap budget, not a hostile-code sandbox, filesystem isolation or network isolation.
export async function simulateGame({ directory, games = 3, maxMoves = 100, seed = 1, players,
  scenario = null, validationOnly = false, timeoutMs = 30000 } = {}) {
  const { manifest } = await validateArtifact({ directory });
  const count = players ?? manifest.playerConfig.minPlayers;
  for (const [name, value, min, max] of [
    ['games', games, 1, 100], ['maxMoves', maxMoves, 1, 2000], ['seed', seed, 0, 4294967295],
    ['players', count, manifest.playerConfig.minPlayers, Math.min(8, manifest.playerConfig.maxPlayers)],
    ['timeoutMs', timeoutMs, 100, 120000],
  ]) if (!Number.isInteger(value) || value < min || value > max) throw new Error(`E9106: ${name} must be an integer in ${min}–${max}`);
  if (games * maxMoves > 20000) throw new Error('E9106: games × maxMoves exceeds 20000');
  if (typeof validationOnly !== 'boolean') throw new Error('E9106: validationOnly must be boolean');
  if (scenario !== null) {
    if (manifest.executionModel === 'singleplayer' || validationOnly) throw new Error('E9106: action scenarios require a server-game simulation');
    if (!Array.isArray(scenario) || scenario.length > maxMoves) throw new Error('E9106: scenario must be an action array within maxMoves');
    for (const action of scenario) {
      if (!action || typeof action !== 'object' || Array.isArray(action) ||
          Object.keys(action).some(k => !['player', 'payload', 'expectError'].includes(k)) ||
          !Number.isInteger(action.player) || action.player < 0 || action.player >= count || !Object.hasOwn(action, 'payload') ||
          (action.expectError !== undefined && !/^E\d{4}$/.test(action.expectError)))
        throw new Error('E9106: scenario entries require player (zero-based slot), payload, and optional expectError (E-code)');
    }
    if (Buffer.byteLength(JSON.stringify(scenario)) > 1024 * 1024) throw new Error('E9106: scenario exceeds 1 MB');
  }
  const input = JSON.stringify({ directory, games, maxMoves, seed, players: count, scenario, validationOnly });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=128', resolveWorkerPath()], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      // No production credentials/configuration are inherited by local plugin tests.
      env: Object.fromEntries(Object.entries({
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
        PATH: process.env.PATH, CONFIG_ENV_FILE: 'none', LOG_LEVEL: 'silent', TRANSPORT_MODE: 'websocket',
      }).filter(([, v]) => v !== undefined)),
    });
    let output = '', diagnostic = '', failed = null;
    const timer = setTimeout(() => { failed = new Error('E9108: simulation exceeded its process deadline'); child.kill(); }, timeoutMs);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.stdout.on('data', data => {
      output += data;
      if (Buffer.byteLength(output) > 2 * 1024 * 1024) { failed = new Error('E9108: simulation output exceeded 2 MB'); child.kill(); }
    });
    child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-4096); });
    child.stdin.on('error', () => {}); // A terminated worker may close before stdin finishes.
    child.on('close', code => {
      clearTimeout(timer);
      if (failed) return reject(failed);
      try {
        const result = JSON.parse(output);
        if (code !== 0 || !result.ok) throw new Error(result.error ?? `E9108: simulation worker exited (${code})`);
        resolve(result.report);
      } catch (err) { reject(new Error(output.trim() ? err.message : `E9108: worker exited (${code}): ${diagnostic}`)); }
    });
    child.stdin.end(input);
  });
}
