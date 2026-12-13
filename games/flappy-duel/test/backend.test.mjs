// the game backend, loaded the way the game-server worker loads it: through the catalog
// (apps/game-server/games/flappy-duel is a symlink to ../backend) and run in a RoomRuntime
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");
const { RoomRuntime } = await imp("apps/game-server/src/workers/RoomRuntime.js");
const { WORLD } = await imp("apps/flappy-duel/backend/1.0.0/server/index.js");

const GAME_ID = "359e912b-0dbd-4481-8a4e-bbd18df20b78";
const gamesDir = path.join(ROOT, "apps/game-server/games");
const catalog = buildCatalog(gamesDir);
const game = await new GameLoader({ getGame: async (id) => catalog[id] }, gamesDir, new PluginValidator()).get(GAME_ID);

let clock = 0;
function match(players = ["p1", "p2"]) {
  const rt = new RoomRuntime({ roomId: "R", game, playerIds: players });
  clock = rt.lastTickAt;
  return rt;
}
const tick = (rt, ms = 1000 / 30) => rt.tick((clock += ms));
const run = (rt, ms, each) => {
  let out;
  for (let t = 0; t < ms; t += 1000 / 30) {
    each?.();
    out = tick(rt);
    if (out.win.ended) break;
  }
  return out;
};
let seq = 0;
const flap = (rt, player) => rt.applyAction(player, { actionId: `f${++seq}`, sequence: seq, payload: { flap: true } });
// keeps a bird near the middle of the gap of the next pipe (a perfect player)
function autopilot(rt, player) {
  const s = rt.state;
  const bird = s.birds[player];
  const next = s.pipes.find((p) => p.x + WORLD.pipeWidth > WORLD.birdX - WORLD.birdRadius) ?? { gapY: WORLD.ground / 2 };
  if (bird.alive && s.phase === "playing" && bird.y > next.gapY + 10 && bird.vy > -100) flap(rt, player);
}

test("the game is in the catalog through the symlink and passes the plugin contract", () => {
  assert.equal(catalog[GAME_ID].displayName, "Flappy Duel");
  assert.equal(catalog[GAME_ID].executionModel, "sync_tick");
  assert.equal(game.manifest.tickConfig.tickRateHz, 30);
});

test("start: countdown, two birds in the middle, pipes to the right; nothing moves before GO", () => {
  const rt = match();
  assert.equal(rt.state.phase, "countdown");
  assert.deepEqual(Object.keys(rt.state.birds), ["p1", "p2"]);
  assert.ok(rt.state.pipes.length >= 2 && rt.state.pipes.every((p) => p.x > WORLD.width));
  const out = run(rt, 2900);
  assert.equal(rt.state.phase, "countdown");
  assert.equal(rt.state.birds.p1.y, WORLD.ground / 2);
  assert.ok(!out.win.ended);
  run(rt, 200);
  assert.equal(rt.state.phase, "playing");
});

test("payloads: only { flap: true } (E3006); flaps in the countdown are accepted but do nothing", () => {
  const rt = match();
  assert.equal(rt.applyAction("p1", { actionId: "x", sequence: 1, payload: { flap: false } }).errorCode, "E3006");
  const r = rt.applyAction("p1", { actionId: "y", sequence: 2, payload: { flap: true } });
  assert.equal(r.accepted, true);
  assert.equal(rt.state.birds.p1.vy, 0);
});

test("physics: gravity pulls down, a flap pushes up, only that player's bird", () => {
  const rt = match();
  run(rt, 3100);
  tick(rt);
  const falling = rt.state.birds.p1.vy;
  assert.ok(falling > 0, "falls");
  flap(rt, "p1");
  assert.equal(rt.state.birds.p1.vy, WORLD.flapVelocity);
  assert.ok(rt.state.birds.p2.vy > 0, "the other bird is not affected");
  const before = rt.state.birds.p1.y;
  tick(rt);
  assert.ok(rt.state.birds.p1.y < before, "goes up after the flap");
});

test("a bird that never flaps hits the ground; the other one keeps flying and wins", () => {
  const rt = match();
  const out = run(rt, 20000, () => autopilot(rt, "p2"));
  assert.equal(out.win.ended, true);
  assert.deepEqual([out.win.result.winnerId, out.win.result.reason], ["p2", "last_bird_flying"]);
  assert.equal(rt.state.phase, "over");
  assert.equal(rt.state.birds.p1.alive, false);
  assert.equal(flap(rt, "p1").errorCode, "E3007");
});

test("passing pipes scores points and speeds the pipes up", () => {
  const rt = match();
  run(rt, 3100);
  run(rt, 15000, () => autopilot(rt, "p1") || autopilot(rt, "p2"));
  const s = rt.state.birds.p1.score;
  assert.ok(s >= 5, `score ${s}`);
  assert.ok(rt.state.pipeSpeed > WORLD.pipeSpeed);
});

test("both out on the same tick: the higher score wins, the same score is a draw", () => {
  const rt = match();
  const out = run(rt, 20000); // nobody flaps: both hit the ground together
  assert.deepEqual([out.win.result.winnerId, out.win.result.reason], [null, "draw"]);
});

test("leaving is a forfeit; a dropped player (ghost) keeps flying", () => {
  const rt = match();
  run(rt, 3100);
  assert.equal(rt.connectionChange("p1", "hard_ghost"), null);
  const out = rt.connectionChange("p1", "left");
  assert.deepEqual([out.win.result.winnerId, out.win.result.reason], ["p2", "forfeit"]);
});

test("deterministic: the same match gets the same pipes, a snapshot restore continues identically", () => {
  const a = match();
  const b = match();
  assert.deepEqual(a.state.pipes, b.state.pipes);
  run(a, 3500);
  const restored = new RoomRuntime({ roomId: "R", game, playerIds: [], snapshot: JSON.parse(JSON.stringify(a.toSnapshot())) });
  restored.lastTickAt = a.lastTickAt; // same clock from here on
  for (let i = 0; i < 60; i++) {
    const t = (clock += 1000 / 30);
    a.tick(t);
    restored.tick(t);
  }
  assert.deepEqual(restored.state, a.state);
});

test("the view hides the seed and tells each player who they are; it stays small", () => {
  const rt = match();
  const v = rt.views();
  assert.equal(v.p1.you, "p1");
  assert.equal(v.p2.you, "p2");
  assert.equal(v.p1.seed, undefined);
  assert.ok(JSON.stringify(v.p1).length < 1200, "fits one datachannel packet");
});
