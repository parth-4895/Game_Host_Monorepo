import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { simulateGame } from '../packages/dev-kit/src/game/simulateGame.js';

// Author CI only. This intentionally executes LOCAL TRUSTED game code.
export async function checkAuthorGame({ directory, scenarioPath, maxMoves } = {}) {
  let scenario = null;
  if (scenarioPath) {
    if ((await fs.stat(scenarioPath)).size > 1024 * 1024) throw new Error('Scenario exceeds 1 MB');
    scenario = JSON.parse(await fs.readFile(scenarioPath, 'utf8'));
    if (!Array.isArray(scenario) || !scenario.length) throw new Error('CI scenario must contain at least one action');
  }
  const effectiveMaxMoves = maxMoves ?? Math.max(100, scenario?.length ?? 100);
  const contract = await simulateGame({ directory, games: 1, validationOnly: true });
  const simulation = await simulateGame({ directory, games: scenario ? 1 : 3, maxMoves: effectiveMaxMoves, seed: 42, scenario });
  return { contract, simulation };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/check-author-game.mjs <artifact-directory>; optional GAME_SIMULATION_SCENARIO=path');
    const maxMoves = process.env.GAME_SIMULATION_MAX_MOVES ? Number(process.env.GAME_SIMULATION_MAX_MOVES) : undefined;
    console.log(JSON.stringify(await checkAuthorGame({ directory: process.argv[2], scenarioPath: process.env.GAME_SIMULATION_SCENARIO, maxMoves }), null, 2));
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
