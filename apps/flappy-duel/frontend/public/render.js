// draws the game from the server's states. states arrive ~30 times a second; to move smoothly
// at 60 fps the renderer shows the world INTERP_MS in the past and blends the two states around
// that moment (positions of birds and pipes). nothing here decides anything: the server does.
const INTERP_MS = 60;
const COLORS = [
  { body: "#ffcc33", wing: "#f29d0c", name: "yellow" },
  { body: "#4fb3ff", wing: "#1f7fd1", name: "blue" },
];

export class Renderer {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.buffer = []; // { at, state }
    this.groundOffset = 0;
    this.lastFrame = performance.now();
    this.flash = new Map(); // playerId -> time of the last flap (wing animation)
  }

  reset() {
    this.buffer = [];
  }

  push(state) {
    this.buffer.push({ at: performance.now(), state });
    if (this.buffer.length > 30) this.buffer.shift();
    for (const e of state.events ?? []) if (e.type === "FLAP") this.flash.set(e.data.playerId, performance.now());
  }

  latest() {
    return this.buffer.at(-1)?.state ?? null;
  }

  // the state to draw now: blended between the two states around (now - INTERP_MS)
  #sample(now) {
    const b = this.buffer;
    if (!b.length) return null;
    const t = now - INTERP_MS;
    if (b.length === 1 || t <= b[0].at) return b[0].state;
    for (let i = b.length - 1; i > 0; i--) {
      if (b[i - 1].at <= t) {
        const [a, c] = [b[i - 1], b[i]];
        if (t >= c.at) return c.state;
        return blend(a.state, c.state, (t - a.at) / (c.at - a.at || 1));
      }
    }
    return b.at(-1).state;
  }

  frame(ui) {
    const now = performance.now();
    const dt = Math.min(now - this.lastFrame, 100) / 1000;
    this.lastFrame = now;
    const s = this.#sample(now);
    const { ctx, world: W } = this;
    ctx.save();
    ctx.scale(this.canvas.width / W.width, this.canvas.height / W.height);

    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, W.ground);
    sky.addColorStop(0, "#6ec6ff");
    sky.addColorStop(1, "#c9ecff");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W.width, W.ground);
    drawClouds(ctx, W, now);

    if (s) {
      for (const p of s.pipes) drawPipe(ctx, W, p);
      s.order.forEach((id, i) => {
        if (id !== s.you) drawBird(ctx, W, s.birds[id], COLORS[i % 2], 0.55, now - (this.flash.get(id) ?? 0));
      });
      const me = s.order.indexOf(s.you);
      if (me !== -1) drawBird(ctx, W, s.birds[s.you], COLORS[me % 2], 1, now - (this.flash.get(s.you) ?? 0));
      // both birds fly at the same x: tags keep the rival visible when they overlap
      s.order.forEach((id, i) => drawTag(ctx, W, s.birds[id], id === s.you ? "you" : "rival", COLORS[i % 2], id === s.you ? -1 : 1));
    }

    // ground (scrolls while playing)
    if (s?.phase === "playing") this.groundOffset = (this.groundOffset + (s.pipeSpeed ?? 150) * dt) % 24;
    ctx.fillStyle = "#ded895";
    ctx.fillRect(0, W.ground, W.width, W.height - W.ground);
    ctx.fillStyle = "#7ac74f";
    ctx.fillRect(0, W.ground, W.width, 12);
    ctx.fillStyle = "#5fa83a";
    for (let x = -this.groundOffset; x < W.width; x += 24) ctx.fillRect(x, W.ground + 12, 12, 4);

    if (s) drawHud(ctx, W, s, COLORS, ui);
    ctx.restore();
  }
}

function blend(a, b, k) {
  const lerp = (x, y) => x + (y - x) * k;
  const birds = {};
  for (const id of Object.keys(b.birds)) {
    const from = a.birds[id] ?? b.birds[id];
    birds[id] = { ...b.birds[id], y: lerp(from.y, b.birds[id].y), vy: lerp(from.vy, b.birds[id].vy) };
  }
  const oldX = new Map(a.pipes.map((p) => [p.id, p.x]));
  const pipes = b.pipes.map((p) => (oldX.has(p.id) ? { ...p, x: lerp(oldX.get(p.id), p.x) } : p));
  return { ...b, birds, pipes };
}

function drawClouds(ctx, W, now) {
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  for (let i = 0; i < 4; i++) {
    const x = ((i * 157 - now * 0.01) % (W.width + 120) + W.width + 120) % (W.width + 120) - 60;
    const y = 70 + i * 55;
    ctx.beginPath();
    ctx.arc(x, y, 18, 0, Math.PI * 2);
    ctx.arc(x + 20, y - 8, 22, 0, Math.PI * 2);
    ctx.arc(x + 42, y, 16, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPipe(ctx, W, p) {
  const top = p.gapY - W.pipeGap / 2;
  const bottom = p.gapY + W.pipeGap / 2;
  const lipH = 22;
  ctx.fillStyle = "#5dbb3f";
  ctx.strokeStyle = "#2f7a1f";
  ctx.lineWidth = 3;
  ctx.fillRect(p.x, 0, W.pipeWidth, top - lipH);
  ctx.strokeRect(p.x, -3, W.pipeWidth, top - lipH + 3);
  ctx.fillRect(p.x - 4, top - lipH, W.pipeWidth + 8, lipH);
  ctx.strokeRect(p.x - 4, top - lipH, W.pipeWidth + 8, lipH);
  ctx.fillRect(p.x, bottom + lipH, W.pipeWidth, W.ground - bottom - lipH);
  ctx.strokeRect(p.x, bottom + lipH, W.pipeWidth, W.ground - bottom - lipH + 3);
  ctx.fillRect(p.x - 4, bottom, W.pipeWidth + 8, lipH);
  ctx.strokeRect(p.x - 4, bottom, W.pipeWidth + 8, lipH);
  ctx.fillStyle = "rgba(255,255,255,0.25)";
  ctx.fillRect(p.x + 8, 0, 8, top - lipH);
  ctx.fillRect(p.x + 8, bottom + lipH, 8, W.ground - bottom - lipH);
}

function drawBird(ctx, W, bird, color, alpha, sinceFlap) {
  const r = W.birdRadius;
  const tilt = Math.max(-0.5, Math.min(1.2, bird.vy / 600));
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(W.birdX, bird.y);
  ctx.rotate(bird.alive ? tilt : 1.4);
  ctx.fillStyle = color.body;
  ctx.strokeStyle = "#333";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.25, r, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // wing (up right after a flap)
  const up = sinceFlap < 150;
  ctx.fillStyle = color.wing;
  ctx.beginPath();
  ctx.ellipse(-r * 0.4, up ? -r * 0.35 : r * 0.2, r * 0.6, r * 0.35, up ? -0.5 : 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // eye + beak
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(r * 0.55, -r * 0.35, r * 0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#111";
  ctx.beginPath();
  ctx.arc(r * 0.65, -r * 0.35, r * 0.13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff7b39";
  ctx.beginPath();
  ctx.moveTo(r * 1.05, -r * 0.05);
  ctx.lineTo(r * 1.7, r * 0.15);
  ctx.lineTo(r * 1.05, r * 0.4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// a small name tag above (you) or below (rival) the bird
function drawTag(ctx, W, bird, label, color, side) {
  const y = bird.y + side * (W.birdRadius + 16);
  ctx.save();
  ctx.font = "700 11px system-ui, sans-serif";
  const w = ctx.measureText(label).width + 10;
  ctx.globalAlpha = bird.alive ? 0.9 : 0.5;
  ctx.fillStyle = "rgba(20,28,40,0.75)";
  ctx.beginPath();
  ctx.roundRect(W.birdX - w / 2, y - 8, w, 16, 8);
  ctx.fill();
  ctx.fillStyle = color.body;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, W.birdX, y + 0.5);
  ctx.restore();
}

function drawHud(ctx, W, s, colors, ui) {
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  const text = (str, x, y, size, fill = "#fff") => {
    ctx.font = `800 ${size}px system-ui, sans-serif`;
    ctx.lineWidth = size / 6;
    ctx.strokeStyle = "rgba(0,0,0,0.65)";
    ctx.strokeText(str, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(str, x, y);
  };
  // scores: you on the left
  const ids = [s.you, ...s.order.filter((id) => id !== s.you)].filter((id) => s.birds[id]);
  ids.forEach((id, i) => {
    const color = colors[s.order.indexOf(id) % 2];
    const x = i === 0 ? 80 : W.width - 80;
    text(String(s.birds[id].score), x, 60, 40, color.body);
    text(id === s.you ? "YOU" : "RIVAL", x, 84, 14, s.birds[id].alive ? "#fff" : "#ffb3b3");
  });
  if (s.phase === "countdown") {
    text(String(Math.max(1, Math.ceil(s.countdownMs / 1000))), W.width / 2, W.ground / 2 - 60, 72);
    text("get ready", W.width / 2, W.ground / 2 - 20, 20);
  } else if (s.phase === "playing" && s.timeMs < 700) {
    text("GO!", W.width / 2, W.ground / 2 - 60, 64);
  }
  if (s.phase === "playing" && !s.birds[s.you]?.alive) text("you are out", W.width / 2, W.ground / 2 - 60, 26, "#ffd0d0");
  if (ui?.connection) text(ui.connection, W.width / 2, W.ground + 30, 14, "#fff3a0");
}
