// Private subprocess entry. Never imported by the CLI or application runtime.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { GameLoader } from '../../../../apps/game-server/src/plugins/GameLoader.js';
import { PluginValidator } from '../../../../apps/game-server/src/plugins/PluginValidator.js';
import { RoomRuntime } from '../../../../apps/game-server/src/workers/RoomRuntime.js';
import { AsyncMoveProcessor } from '../../../../apps/game-server/src/async/AsyncMoveProcessor.js';
import { createLocalGameServices } from '../devApi/createLocalGameServices.js';
import { FAKE_USERS } from '../devApi/fakeUsers.js';
import { validateArtifact } from './validateArtifact.js';

const assert = (condition, message) => { if (!condition) throw new Error(`E9109: ${message}`); };
function json(value, label) {
  assert(value !== undefined, `${label} returned undefined`);
  assert(Buffer.byteLength(JSON.stringify(value)) <= 1024 * 1024, `${label} exceeds 1 MB`);
  return value;
}
function winResult(win, ids) {
  assert(win && typeof win.ended === 'boolean', 'checkWinCondition must return { ended: boolean }');
  if (win.ended && win.result?.winnerId != null) assert(ids.includes(win.result.winnerId), 'winnerId is not a participant');
  return win;
}
function rng(seed) {
  let value = seed >>> 0;
  return length => { value = (Math.imul(value, 1664525) + 1013904223) >>> 0; return Math.floor(value / 4294967296 * length); };
}
async function run(options) {
  const { directory, games, maxMoves, seed, players, scenario, validationOnly } = options;
  // Revalidate in the worker as well; the parent report never grants execution trust.
  const { manifest } = await validateArtifact({ directory });
  const catalogUtils = { getGame: async id => {
    assert(id === manifest.gameId, 'unexpected game identity');
    return { latestVersion: manifest.version, versions: { [manifest.version]: { manifest, serverEntry: 'server/index.js' } } };
  } };
  const ids = FAKE_USERS.slice(0, players).map(u => u.id);
  const loader = new GameLoader(catalogUtils, directory, new PluginValidator(), { contextOptions: { conformance: true, timeoutMs: 200 } });
  const processor = new AsyncMoveProcessor({ gameLoader: loader });
  const report = { gameId: manifest.gameId, version: manifest.version, executionModel: manifest.executionModel, seed,
    checks: [], runs: [], scope: 'local trusted code; not publication or security approval' };
  if (manifest.executionModel === 'singleplayer') {
    let now = 1000;
    const services = createLocalGameServices({ catalogUtils, gamesDir: directory, now: () => now });
    for (let i = 0; i < games; i++) {
      const session = await services.sessionManager.start(ids[0], manifest.gameId);
      now += 1000;
      const result = await services.sessionManager.end(ids[0], session.sessionId, { completed: true, score: 10 + i });
      assert(result.durationMs === 1000 && result.score?.storedScore !== undefined, 'singleplayer session/score contract failed');
      let duplicate = false;
      try { await services.sessionManager.end(ids[0], session.sessionId, { completed: true, score: 10 }); }
      catch (err) { duplicate = err.code === 'SESSION_NOT_FOUND'; }
      assert(duplicate, 'singleplayer session could be ended twice');
      report.runs.push({ game: i + 1, status: 'session-contract-passed', moves: 0 });
    }
    report.checks.push('server-timed session', 'score submission', 'single-use session');
    report.note = 'Client rendering, SDK messages and score legitimacy require browser/integration testing. No server game logic exists to simulate.';
    return report;
  }
  const random = rng(seed);
  for (let i = 0; i < games; i++) {
    let game = await loader.get(manifest.gameId), mirror = await loader.get(manifest.gameId);
    let room, match, moves = 0, rejections = 0, ended = false, finalWin, status = 'move-limit';
    const trace = createHash('sha256');
    try {
      const initial = json(game.plugin.getInitialState(ids, {}), 'getInitialState');
      assert(isDeepStrictEqual(initial, mirror.plugin.getInitialState(ids, {})), 'initial state differs between fresh contexts');
      for (const id of ids) {
        const view = json(game.plugin.getPlayerView(initial, id), 'getPlayerView');
        assert(isDeepStrictEqual(view, mirror.plugin.getPlayerView(initial, id)), 'player view depends on hidden context state');
      }
      finalWin = winResult(game.plugin.checkWinCondition(initial), ids);
      ended = finalWin.ended;
      if (manifest.executionModel === 'sync_state') room = new RoomRuntime({ roomId: 'simulation', game, playerIds: ids });
      else {
        const created = await processor.createMatch({ userId: ids[0], gameId: manifest.gameId, playerIds: ids });
        assert(isDeepStrictEqual(initial, created.state), 'async state differs on fresh command context');
        match = { matchId: 'simulation', gameId: manifest.gameId, gameVersion: manifest.version, playerIds: ids,
          resignedIds: [], winnerIds: [], status: ended ? 'completed' : 'active', state: created.state,
          currentTurnUserId: created.currentTurnUserId, version: 0, moveCount: 0 };
      }
      for (let step = 0; !validationOnly && step < maxMoves && !ended; step++) {
        const state = room?.state ?? match.state;
        let player, payload, expectError;
        if (scenario) {
          if (!scenario[step]) { status = 'scenario-complete'; break; }
          ({ payload, expectError } = scenario[step]); player = ids[scenario[step].player];
        } else {
          const turn = manifest.executionModel === 'async' ? match.currentTurnUserId : game.plugin.getCurrentTurn?.(state);
          const candidates = turn ? [turn] : ids;
          for (const id of candidates) {
            assert(ids.includes(id), 'current turn is not a participant');
            const actions = game.plugin.getLegalActions?.(state, id);
            if (actions == null) throw new Error('E9110: getLegalActions is unavailable; supply --scenario actions.json');
            assert(Array.isArray(actions) && actions.length <= 10000, 'getLegalActions must return a bounded action array');
            if (actions.length) { player = id; payload = actions[random(actions.length)]; break; }
          }
          assert(player, 'game has no legal actions but checkWinCondition reports it active');
        }
        trace.update(JSON.stringify({ player, payload, expectError }));
        let rejection, result;
        if (room) {
          result = room.applyAction(player, { actionId: `step-${step}`, sequence: step, payload });
          rejection = result.accepted ? null : result.errorCode;
        } else {
          try { result = await processor.applyMove({ userId: player, match, move: payload, expectedVersion: match.version }); }
          catch (err) { rejection = err.code; if (!rejection) throw err; }
        }
        if (expectError) { assert(rejection === expectError, `expected ${expectError}, received ${rejection ?? 'accepted'}`); rejections++; continue; }
        assert(!rejection, `generated/scripted action refused: ${rejection}`);
        const parsed = mirror.validatePayload(payload);
        assert(parsed.valid, 'action schema differs between contexts');
        const replay = mirror.plugin.applyAction(state, { actionId: room ? `step-${step}` : `simulation:${match.version + 1}`, payload: parsed.data }, player);
        const committedState = room?.state ?? result.fields.state;
        assert(isDeepStrictEqual(replay?.newState, committedState), 'action result differs when replayed in another context');
        assert(isDeepStrictEqual(replay?.events ?? [], result.events ?? []), 'action events differ between contexts');
        mirror.dispose(); mirror = await loader.get(manifest.gameId);
        moves++;
        if (room) {
          finalWin = winResult(result.win, ids);
          const snapshot = structuredClone(room.toSnapshot()), views = json(room.views(), 'player views');
          const restoredGame = await loader.get(manifest.gameId);
          try {
            const restored = new RoomRuntime({ roomId: 'simulation', game: restoredGame, snapshot });
            assert(isDeepStrictEqual(views, restored.views()), 'snapshot restored to different player views');
            assert(isDeepStrictEqual(finalWin, restoredGame.plugin.checkWinCondition(snapshot.state)), 'win result depends on hidden room state');
            // Continue on the restored context to catch plugins depending on instance/module globals.
            game.dispose(); game = restoredGame; room = restored;
          } catch (err) { restoredGame.dispose(); throw err; }
        } else {
          match = { ...match, ...result.fields };
          const freshGame = await loader.get(manifest.gameId);
          try {
            finalWin = winResult(freshGame.plugin.checkWinCondition(match.state), ids);
            for (const id of ids) json(freshGame.plugin.getPlayerView(match.state, id), 'async player view');
            game.dispose(); game = freshGame;
          } catch (err) { freshGame.dispose(); throw err; }
        }
        ended = finalWin.ended;
        json(room?.state ?? match.state, 'game state');
      }
      if (ended) status = 'ended';
      else if (validationOnly) status = 'initial-contract-passed';
      else if (scenario && moves + rejections === scenario.length) status = 'scenario-complete';
      if (scenario) assert(moves + rejections === scenario.length, 'scenario has unconsumed actions after the match ended');
      report.runs.push({ game: i + 1, status, moves, rejections, ...(ended ? { result: finalWin.result ?? null } : {}), traceHash: trace.digest('hex') });
    } finally { game.dispose(); mirror.dispose(); }
  }
  report.checks.push('plugin contract', 'immutable hook inputs', 'lossless JSON output', 'fresh-context initial state', 'player views', 'win result');
  if (!validationOnly) report.checks.push('action schema and production move path', manifest.executionModel === 'sync_state' ? 'snapshot restore after every accepted move' : 'fresh context per persisted async move');
  report.note = 'A move-limit result is not proof of termination. Seeds reproduce action selection only; plugins must implement deterministic state transitions.';
  return report;
}

try {
  let input = '';
  for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error('E9106: worker input exceeds 2 MB'); }
  process.stdout.write(JSON.stringify({ ok: true, report: await run(JSON.parse(input)) }));
} catch (err) {
  const messages=[];
  for(let error=err,depth=0;error&&depth<5;error=error.cause,depth++)
    messages.push([error.message,error.details?.method,error.details?.reason].filter(Boolean).join(': '));
  process.stdout.write(JSON.stringify({ ok: false, error: messages.join(' → ') }));
  process.exitCode = 1;
}
