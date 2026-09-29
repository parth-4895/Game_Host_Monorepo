// Flappy Duel: the server side of the game (runs inside the game-server's worker).
//
// two birds fly the same course of pipes, each one flapped by its own player. the worker
// calls onTick() 30 times a second (manifest tickConfig) and sends every player the new state;
// a flap is a SEND_ACTION { flap: true }. the server is authoritative: the clients only draw
// what they get and send flaps.
//
// rules: 3 s countdown, then the pipes move and speed up a little with every pipe passed.
// a bird that hits a pipe, the ground or the ceiling is out. the last bird flying wins;
// both out on the same tick = the higher score wins, same score = draw.
// leaving the match is a forfeit.
//
// all methods are pure (same input -> same output): the pipe layout comes from a seeded
// random generator whose state is part of the game state, so a snapshot restore continues
// with exactly the same pipes.
import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

// the world, in game units (the client scales it to its canvas)
export const WORLD = Object.freeze({
  width: 480,
  height: 640,
  ground: 600, // y of the ground line
  birdX: 140,
  birdRadius: 14,
  gravity: 1500, // units / s²
  flapVelocity: -440, // units / s
  maxFallSpeed: 700,
  pipeWidth: 72,
  pipeGap: 170, // opening height
  pipeSpacing: 250, // horizontal distance between pipes
  pipeSpeed: 150, // units / s at the start
  speedUpPerPipe: 0.02, // +2 % per pipe passed by the leader
  maxPipeSpeed: 320,
  countdownMs: 3000,
  maxStepMs: 50, // a late tick is simulated in steps of at most this
});

export const actionSchema = z.object({ flap: z.literal(true) });

// mulberry32: tiny deterministic prng, the state is one uint32
function nextRandom(seed) {
  let t = (seed + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), t | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  return { seed: t, value: ((r ^ (r >>> 14)) >>> 0) / 4294967296 };
}

function newPipe(state, x) {
  const { seed, value } = nextRandom(state.seed);
  const margin = 70;
  const gapY = Math.round(margin + WORLD.pipeGap / 2 + value * (WORLD.ground - 2 * margin - WORLD.pipeGap));
  const pipe = { id: state.nextPipeId, x, gapY };
  return { state: { ...state, seed, nextPipeId: state.nextPipeId + 1 }, pipe };
}

function hitsPipe(y, pipe) {
  const r = WORLD.birdRadius;
  const inColumn = WORLD.birdX + r > pipe.x && WORLD.birdX - r < pipe.x + WORLD.pipeWidth;
  if (!inColumn) return false;
  return y - r < pipe.gapY - WORLD.pipeGap / 2 || y + r > pipe.gapY + WORLD.pipeGap / 2;
}

// one physics step of dt seconds while playing
function step(state, dt) {
  const speed = state.pipeSpeed;
  let next = { ...state, timeMs: state.timeMs + dt * 1000 };

  // pipes move left, new ones come in on the right, old ones leave on the left
  let pipes = next.pipes.map((p) => ({ ...p, x: p.x - speed * dt })).filter((p) => p.x + WORLD.pipeWidth > -10);
  const lastX = pipes.length ? pipes[pipes.length - 1].x : WORLD.width;
  if (lastX < WORLD.width + 20 - WORLD.pipeSpacing) {
    const created = newPipe(next, lastX + WORLD.pipeSpacing);
    next = created.state;
    pipes = [...pipes, created.pipe];
  }
  next.pipes = pipes;

  const birds = {};
  let passedMax = 0;
  for (const [id, bird] of Object.entries(state.birds)) {
    if (!bird.alive) {
      // a bird that is out drops to the ground
      const vy = Math.min(bird.vy + WORLD.gravity * dt, WORLD.maxFallSpeed);
      birds[id] = { ...bird, vy, y: Math.min(bird.y + vy * dt, WORLD.ground - WORLD.birdRadius) };
      continue;
    }
    const vy = Math.min(bird.vy + WORLD.gravity * dt, WORLD.maxFallSpeed);
    const y = bird.y + vy * dt;
    const passed = pipes.filter((p) => p.x + WORLD.pipeWidth < WORLD.birdX - WORLD.birdRadius && p.id >= bird.nextPipeToPass);
    const score = bird.score + passed.length;
    const nextPipeToPass = passed.length ? passed[passed.length - 1].id + 1 : bird.nextPipeToPass;
    const crashed = y + WORLD.birdRadius >= WORLD.ground || y - WORLD.birdRadius <= 0 || pipes.some((p) => hitsPipe(y, p));
    birds[id] = { ...bird, y, vy, score, nextPipeToPass, alive: !crashed, outAtMs: crashed ? next.timeMs : null };
    passedMax = Math.max(passedMax, score);
  }
  next.birds = birds;
  next.pipeSpeed = Math.min(WORLD.pipeSpeed * (1 + WORLD.speedUpPerPipe * passedMax), WORLD.maxPipeSpeed);
  return next;
}

export default class FlappyDuel extends GamePluginContract {
  getExecutionModel() {
    return "sync_tick";
  }

  getInitialState(playerIds, settings = {}) {
    // the seed is derived from the player ids so it is deterministic for the same match
    let seed = Number.isInteger(settings.seed) ? settings.seed >>> 0 : 0;
    if (!Number.isInteger(settings.seed)) {
      for (const ch of playerIds.join("|")) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) >>> 0;
    }
    let state = {
      phase: "countdown", // countdown -> playing -> over
      countdownMs: WORLD.countdownMs,
      timeMs: 0,
      seed,
      nextPipeId: 0,
      pipes: [],
      pipeSpeed: WORLD.pipeSpeed,
      order: [...playerIds], // order[0] draws in the first color
      birds: Object.fromEntries(
        playerIds.map((id) => [id, { y: WORLD.ground / 2, vy: 0, alive: true, score: 0, nextPipeToPass: 0, flaps: 0, outAtMs: null, forfeited: false }]),
      ),
    };
    // the first pipes are already on screen, to the right of the birds
    for (let x = WORLD.width + 40; x < WORLD.width + 40 + 2 * WORLD.pipeSpacing; x += WORLD.pipeSpacing) {
      const created = newPipe(state, x);
      state = { ...created.state, pipes: [...state.pipes, created.pipe] };
    }
    return state;
  }

  applyAction(state, action, playerId) {
    const bird = state.birds[playerId];
    if (state.phase === "over") throw new InvalidActionError("The match is over", action.actionId);
    if (!bird.alive) throw new InvalidActionError("Your bird is out", action.actionId);
    // flapping during the countdown is allowed (it only counts once the birds fly)
    if (state.phase === "countdown") return { newState: state, events: [] };
    return {
      newState: { ...state, birds: { ...state.birds, [playerId]: { ...bird, vy: WORLD.flapVelocity, flaps: bird.flaps + 1 } } },
      events: [{ type: "FLAP", data: { playerId } }],
    };
  }

  onTick(state, deltaMs) {
    if (state.phase === "over") return { newState: state, events: [] };
    if (state.phase === "countdown") {
      const countdownMs = state.countdownMs - deltaMs;
      if (countdownMs > 0) return { newState: { ...state, countdownMs }, events: [] };
      return { newState: { ...state, phase: "playing", countdownMs: 0 }, events: [{ type: "GO", data: {} }] };
    }

    let next = state;
    let remaining = Math.max(0, deltaMs);
    while (remaining > 0) {
      const ms = Math.min(remaining, WORLD.maxStepMs);
      next = step(next, ms / 1000);
      remaining -= ms;
    }

    const events = [];
    for (const id of next.order) {
      const before = state.birds[id];
      const after = next.birds[id];
      if (after.score > before.score) events.push({ type: "SCORE", data: { playerId: id, score: after.score } });
      if (before.alive && !after.alive) events.push({ type: "OUT", data: { playerId: id } });
    }
    if (this.checkWinCondition(next).ended) next = { ...next, phase: "over" };
    return { newState: next, events };
  }

  checkWinCondition(state) {
    const ids = state.order;
    const scores = Object.fromEntries(ids.map((id) => [id, state.birds[id].score]));
    const forfeited = ids.find((id) => state.birds[id].forfeited);
    if (forfeited) {
      return { ended: true, result: { winnerId: ids.find((id) => id !== forfeited) ?? null, reason: "forfeit", scores } };
    }
    const alive = ids.filter((id) => state.birds[id].alive);
    if (alive.length === ids.length) return { ended: false };
    if (alive.length === 1) return { ended: true, result: { winnerId: alive[0], reason: "last_bird_flying", scores } };
    // both out on the same tick
    const [a, b] = ids;
    const winnerId = scores[a] === scores[b] ? null : scores[a] > scores[b] ? a : b;
    return { ended: true, result: { winnerId, reason: winnerId ? "higher_score" : "draw", scores } };
  }

  // nothing is hidden in this game: everyone sees the whole course (plus who they are)
  getPlayerView(state, playerId) {
    const { seed, ...visible } = state;
    return { ...visible, you: playerId };
  }

  // leaving is a forfeit; a player who drops keeps flying (and will crash on their own)
  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left" || !state.birds[playerId] || state.phase === "over") return null;
    const bird = { ...state.birds[playerId], alive: false, forfeited: true, outAtMs: state.timeMs };
    return {
      newState: { ...state, phase: "over", birds: { ...state.birds, [playerId]: bird } },
      events: [{ type: "FORFEIT", data: { playerId } }],
    };
  }
}
