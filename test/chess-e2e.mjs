// Chess end to end, in real Chrome tabs, against the running stack (docs/SETUP.md "Remote Supabase + chess"):
//   two players sign up on the shell's auth page (remote Supabase), log in, create / join a chess room,
//   play fool's mate by clicking squares, one of them switching WebSocket <-> WebRTC in the middle, and
//   the finished game must appear in the chess schema (chess.matches / chess.moves).
//
//   needs: the stack (api :3000, game-server :3001 with TRANSPORT_MODE=webrtc, a worker, chess-store),
//          `pnpm shell` (:5180), `pnpm --filter chess client` (:4202), Chrome, packages/config/.env
//   run:   node test/chess-e2e.mjs
//   env:   SHELL_URL (http://localhost:5180), CHROME (/usr/bin/google-chrome), HEADED=1 to watch
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { imp } from "./helpers/paths.mjs";

const SHELL_URL = process.env.SHELL_URL ?? "http://localhost:5180";
const CHESS_ORIGIN = "http://localhost:4202";
const CHESS_ID = "39c5c0ad-5c98-4626-9270-4fb44c0eec33";
const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";
const PORT = 9333;

const { default: WebSocket } = await imp("apps/game-server/node_modules/ws/wrapper.mjs");
const { env } = await imp("packages/config/index.js");
const { createPool } = await imp("packages/data/index.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steps = [];
const step = (msg) => { steps.push(msg); console.log(`  ✔ ${msg}`); };
async function until(what, fn, timeout = 20_000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ""}`);
}

// ---------- a tiny Chrome DevTools client ----------
class Browser {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = []; ws.on("message", (m) => this.#msg(JSON.parse(m))); }
  #msg(m) {
    if (m.id) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    else for (const h of this.handlers) h(m);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(h) { this.handlers.push(h); }
  async page(name) {
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = { name, sessionId, contexts: new Map(), browser: this };
    this.on((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Runtime.executionContextCreated") page.contexts.set(m.params.context.id, m.params.context.origin);
      if (m.method === "Runtime.executionContextDestroyed") page.contexts.delete(m.params.executionContextId);
      if (m.method === "Runtime.executionContextsCleared") page.contexts.clear();
    });
    await this.send("Runtime.enable", {}, sessionId);
    await this.send("Page.enable", {}, sessionId);
    return page;
  }
}
const goto = (p, url) => p.browser.send("Page.navigate", { url }, p.sessionId);
// evaluate in the page itself (origin = undefined) or in the frame of another origin (the game iframe)
async function evaluate(p, expression, origin) {
  const params = { expression, awaitPromise: true, returnByValue: true };
  if (origin) {
    const id = [...p.contexts].find(([, o]) => o === origin)?.[0];
    if (!id) throw new Error(`no frame of ${origin} yet`);
    params.contextId = id;
  }
  const r = await p.browser.send("Runtime.evaluate", params, p.sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const shell = (p, js) => evaluate(p, js);
const game = (p, js) => evaluate(p, js, CHESS_ORIGIN);

// ---------- the flow ----------
const users = ["a", "b"].map((k) => ({ k, email: `chess-e2e-${Date.now()}-${k}@test.local`, username: `chess_${k}_${Date.now().toString(36)}`, password: "chess-e2e-pass-1" }));
let chrome, userDir, pool;
const fail = [];

async function signUp(p, u) {
  await goto(p, `${SHELL_URL}/auth.html`);
  await until("the auth page", () => shell(p, `!!document.querySelector('.tabs')`));
  await shell(p, `[...document.querySelectorAll('.tabs button')].find(b => b.textContent === 'Sign up').click()`);
  await until("the sign up form", () => shell(p, `!!document.querySelector('input[name=username]')`));
  await shell(p, `(() => { const f = document.querySelector('form'); f.username.value = ${JSON.stringify(u.username)}; f.email.value = ${JSON.stringify(u.email)}; f.password.value = ${JSON.stringify(u.password)}; f.requestSubmit(); })()`);
  await until(`${u.k}: redirect to the game list`, () => shell(p, `location.pathname === '/host.html' && !!document.querySelector('[data-play]')`));
}

async function run() {
  console.log("chess end to end");
  userDir = fs.mkdtempSync(path.join(os.tmpdir(), "chess-e2e-"));
  chrome = spawn(CHROME, [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, "--no-first-run", "--no-default-browser-check",
    "--no-sandbox", ...(process.env.HEADED ? [] : ["--headless=new"]), "--window-size=1100,1000", "about:blank",
  ], { stdio: "ignore" });
  const info = await until("Chrome", async () => (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json());
  const browser = new Browser(await new Promise((res, rej) => { const w = new WebSocket(info.webSocketDebuggerUrl); w.on("open", () => res(w)); w.on("error", rej); }));
  const [A, B] = [await browser.page("A"), await browser.page("B")];

  // 1. two players sign up (each tab has its own session, so one browser can be two players)
  await signUp(A, users[0]);
  await signUp(B, users[1]);
  step(`signed up ${users[0].username} (A) and ${users[1].username} (B) on the remote Supabase and reached the game list`);
  pool = createPool(env.DATABASE_URL);
  const rows = await pool.query("SELECT email, username FROM users WHERE email = ANY($1)", [users.map((u) => u.email)]);
  if (rows.rowCount !== 2) throw new Error(`expected 2 profile rows in public.users, found ${rows.rowCount}`);
  step("both accounts have a profile row in public.users");

  // 2. open the game in both tabs, then pick each player's transport: A websocket, B webrtc
  for (const p of [A, B]) {
    await shell(p, `document.querySelector('[data-play="${CHESS_ID}"]').click()`);
    await until(`${p.name}: the chess page`, () => game(p, `!document.getElementById('screen-lobby').hidden`));
  }
  await shell(A, `document.querySelector('#transport [data-mode=websocket]').click()`);
  await shell(B, `document.querySelector('#transport [data-mode=webrtc]').click()`);
  step("Chess opened inside the shell's iframe in both tabs (ConsoleSDK ready)");

  // 3. A creates a room through the api, B joins with its code, A starts
  await game(A, `document.getElementById('createRoom').click()`);
  const code = await until("the room code", () => game(A, `document.getElementById('roomCode').textContent`));
  await game(B, `(() => { const f = document.getElementById('joinForm'); f.code.value = ${JSON.stringify(code)}; f.requestSubmit(); })()`);
  await until("B in the room", () => game(A, `!document.getElementById('startMatch').hidden`));
  await game(A, `document.getElementById('startMatch').click()`);
  await until("the match in both tabs", async () => (await game(A, `chessDebug.view()?.you`)) && (await game(B, `chessDebug.view()?.you`)));
  const [youA, youB] = [await game(A, `chessDebug.view().you`), await game(B, `chessDebug.view().you`)];
  if (youA !== "w" || youB !== "b") throw new Error(`colours: A=${youA} B=${youB}`);
  step(`room ${code} created by A, joined by B, match started (A white, B black)`);

  const net = (p) => shell(p, `document.getElementById('netBadge').textContent`);
  await until("A on WebSocket", async () => /WebSocket/.test(await net(A)));
  await until("B on WebRTC", async () => /on WebRTC/.test(await net(B)), 30_000);
  step(`transports: A "${await net(A)}", B "${await net(B)}" (different players, different transports)`);

  // 4. fool's mate by clicking squares; B switches transport in the middle
  const count = (p) => game(p, `chessDebug.view().moveCount`);
  async function play(p, from, to, n) {
    await until(`${p.name} can move`, () => game(p, `chessDebug.view().turn === chessDebug.view().you && !chessDebug.game().pending`));
    await game(p, `document.querySelector('[data-sq=${from}]').click()`);
    await until(`${from} selected`, () => game(p, `!!document.querySelector('[data-sq=${from}].sel')`));
    await game(p, `document.querySelector('[data-sq=${to}]').click()`);
    await until(`move ${n} on both boards`, async () => (await count(A)) === n && (await count(B)) === n);
  }
  await play(A, "f2", "f3", 1);
  await play(B, "e7", "e5", 2);
  step("moves 1 and 2 played, A over WebSocket, B over WebRTC");

  await shell(B, `document.querySelector('#transport [data-mode=websocket]').click()`);
  await until("B on WebSocket", async () => /WebSocket/.test(await net(B)) && !/WebRTC/.test(await net(B)));
  await play(A, "g2", "g4", 3);
  step("B switched to WebSocket in the middle of the game; move 3 still applied");

  await shell(B, `document.querySelector('#transport [data-mode=webrtc]').click()`);
  await until("B back on WebRTC", async () => /on WebRTC/.test(await net(B)), 30_000);
  await play(B, "d8", "h4", 4);
  step("B switched back to WebRTC; move 4 (Qh4#) applied");

  // 5. the match ends in both tabs
  await until("the result in both tabs", async () => (await game(A, `document.getElementById('overlayTitle').textContent`)) === "You lose" && (await game(B, `document.getElementById('overlayTitle').textContent`)) === "You win!");
  step(`match over: A sees "You lose", B sees "You win!" (${await game(B, `document.getElementById('overlayText').textContent`)})`);

  // 6. saved in the chess schema
  const matchRow = await until("the match in chess.matches", async () => {
    const r = await pool.query("SELECT m.*, (SELECT array_agg(san ORDER BY ply) FROM chess.moves WHERE match_id = m.id) AS sans FROM chess.matches m WHERE white_id = (SELECT id FROM users WHERE email = $1)", [users[0].email]);
    return r.rows[0];
  }, 20_000);
  const b = (await pool.query("SELECT id FROM users WHERE email = $1", [users[1].email])).rows[0].id;
  const ok = matchRow.winner_id === b && matchRow.result === "black" && matchRow.reason === "checkmate" && matchRow.move_count === 4 && JSON.stringify(matchRow.sans) === JSON.stringify(["f3", "e5", "g4", "Qh4#"]);
  if (!ok) throw new Error(`chess.matches row is wrong: ${JSON.stringify(matchRow)}`);
  step(`saved in the chess schema: match ${matchRow.id} (room ${matchRow.room_code}), black won by checkmate, moves ${matchRow.sans.join(" ")}`);
}

try {
  await run();
  console.log(`\nCHESS E2E PASSED (${steps.length} checks)`);
} catch (err) {
  console.error(`\nCHESS E2E FAILED: ${err.message}`);
  fail.push(err);
} finally {
  await pool?.end().catch(() => {});
  chrome?.kill();
  if (userDir) { await sleep(800); fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
}
process.exit(fail.length ? 1 : 0);
