// Run in separate Node 24 processes for create and apply phases to verify async state persistence.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRedisClient } from "../packages/data/dbAcessScripts/redisClient.js";
import { AsyncMoveProcessor } from "../apps/game-server/src/async/AsyncMoveProcessor.js";
import { GameLoader } from "../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../apps/game-server/src/plugins/PluginValidator.js";
import { SandboxContextBudget } from "../apps/game-server/src/plugins/SandboxContextBudget.js";

const redisUrl = process.env.PHASE2_REDIS_URL;
const key = process.env.PHASE2_ASYNC_KEY;
const phase = process.argv[2];
if (!redisUrl || !key || !["create", "apply"].includes(phase)) {
  throw new Error("Set PHASE2_REDIS_URL and PHASE2_ASYNC_KEY, then select create or apply");
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "phase2-async-match-"));
const gameId = "phase2-async-context-test";
const budget = new SandboxContextBudget(1);
const catalog = { getGame: async () => ({ trustLevel: "sandboxed", latestVersion: "1.0.0", versions: {
  "1.0.0": { manifest: { gameId, executionModel: "async", playerConfig: { minPlayers: 2, maxPlayers: 2 } }, serverEntry: "server/index.js" },
} }) };
const source = `var ConsoleGame = (() => ({
  actionSchema: { safeParse(payload) { return { success: true, data: payload }; } },
  default: class {
    getExecutionModel() { return 'async'; }
    getInitialState(playerIds) { return { count: 0, playerIds }; }
    applyAction(state, action) { return { newState: { ...state, count: state.count + action.payload.step }, events: [] }; }
    getPlayerView(state) { return state; }
    checkWinCondition() { return { ended: false }; }
  }
}))();`;
let redis;
try {
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), source);
  redis = createRedisClient(redisUrl, "phase2-async-test");
  const loader = new GameLoader(catalog, root, new PluginValidator(), {
    isolatedPluginsEnabled: true,
    sandboxContextBudget: budget,
  });
  const processor = new AsyncMoveProcessor({ gameLoader: loader });

  if (phase === "create") {
    await redis.del(key);
    const created = await processor.createMatch({ userId: "player-a", gameId,
      playerIds: ["player-a", "player-b"], settings: {} });
    const match = {
      matchId: key,
      gameId,
      gameVersion: created.gameVersion,
      status: "active",
      playerIds: ["player-a", "player-b"],
      resignedIds: [],
      winnerIds: [],
      currentTurnUserId: created.currentTurnUserId,
      state: created.state,
      version: 0,
      moveCount: 0,
      updatedAt: Date.now(),
    };
    assert.equal(budget.snapshot().active, 0, "creation releases the isolate before the next turn");
    await redis.set(key, JSON.stringify(match), "EX", 300);
    console.log("PASS: async match state persisted and its plugin isolate was released");
  } else {
    const raw = await redis.get(key);
    assert.ok(raw, "async match state survives the previous process exit");
    const match = JSON.parse(raw);
    const result = await processor.applyMove({ userId: "player-a", match,
      move: { step: 2 }, expectedVersion: match.version });
    assert.equal(result.fields.state.count, 2);
    assert.equal(result.fields.version, 1);
    assert.equal(budget.snapshot().active, 0, "the move command releases its isolate on completion");
    await redis.set(key, JSON.stringify({ ...match, ...result.fields, updatedAt: Date.now() }), "EX", 300);
    await redis.del(key);
    console.log("PASS: fresh async processor applied a move from persisted state and released its isolate");
  }
} finally {
  await redis?.quit().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
