// the world of Flappy Duel, in game units. shared by the server plugin (physics) and the
// client (drawing), so both always agree. no imports: the browser loads this file too.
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
