// end-to-end check of the intended platform flow, in real browsers:
//   game (Flappy Duel, in the shell's iframe) -> ConsoleSDK -> shell host -> api + game-server -> worker
// two tabs of the shell log in as test-only users (shelltest1/2, never a real player's account),
// tab A plays on WebRTC and tab B on the WebSocket, A creates a room from inside the game, B joins
// with the code, they play (an autopilot in each iframe), B stops flapping, A must win.
//
// needs: the stack (docs/SETUP.md 7), `pnpm shell` (with SUPABASE_URL + SERVICE_ROLE_KEY for the
// dev logins), `pnpm flappy`, and Chrome. The game-server must allow webrtc for tab A's badge.
//   node test/shell-iframe-check.mjs          env: SHELL_URL, GAME_ORIGIN, CHROME, SHOTS=<dir> (screenshots)
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const SHELL = process.env.SHELL_URL ?? "http://localhost:5180/host.html";
const GAME_ORIGIN = process.env.GAME_ORIGIN ?? "http://localhost:4201";
const OUT = process.env.SHOTS ?? null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-shell-"));
const port = 9340;
const chrome = spawn(process.env.CHROME ?? "google-chrome", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank"], { stdio: "ignore" });
let version;
for (let i = 0; i < 50 && !version; i++) { await wait(200); try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch {} }
const browser = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (browser.onopen = r));
let id = 0;
const pending = new Map();
const contexts = new Map(); // sessionId -> Map(origin -> contextId)
const logs = [];
browser.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m);
  if (m.method === "Runtime.executionContextCreated") {
    const c = m.params.context;
    if (c.auxData?.isDefault) {
      if (!contexts.has(m.sessionId)) contexts.set(m.sessionId, new Map());
      contexts.get(m.sessionId).set(c.origin, c.id);
    }
  }
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) logs.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
};
const cdp = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; pending.set(i, r); browser.send(JSON.stringify({ id: i, method, params, sessionId })); });

async function tab(name) {
  const { result } = await cdp("Target.createTarget", { url: "about:blank" });
  const { result: att } = await cdp("Target.attachToTarget", { targetId: result.targetId, flatten: true });
  const s = att.sessionId;
  await cdp("Runtime.enable", {}, s);
  await cdp("Page.enable", {}, s);
  await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 1000, deviceScaleFactor: 1, mobile: false }, s);
  const evIn = async (origin, expr) => {
    const contextId = origin ? contexts.get(s)?.get(origin) : undefined;
    if (origin && !contextId) return undefined;
    const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }, s);
    return r.result?.result?.value;
  };
  await cdp("Page.navigate", { url: SHELL }, s);
  await wait(1500);
  // log in as a test-only user (never a real player's account)
  await evIn(null, `fetch('/host/session/dev-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'${name}'})}).then(r=>r.json()).then(d=>{sessionStorage.setItem('shell.session',JSON.stringify(d));location.reload();})`);
  await wait(1800);
  const shell = (expr) => evIn(null, expr);
  const frame = (expr) => evIn(GAME_ORIGIN, expr);
  const shot = async (file) => {
    if (!OUT) return;
    const r = await cdp("Page.captureScreenshot", { format: "png" }, s);
    fs.writeFileSync(path.join(OUT, file), Buffer.from(r.result.data, "base64"));
  };
  return { s, shell, frame, shot };
}
async function until(fn, what, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; ) { if (await fn()) return; await wait(100); }
  throw new Error(`timeout: ${what}`);
}

const A = await tab("shelltest1");
const B = await tab("shelltest2");
console.log("logged in:", await A.shell(`document.querySelector('.me span')?.textContent`), "|", await B.shell(`document.querySelector('.me span')?.textContent`));

for (const t of [A, B]) await t.shell(`document.querySelector('[data-play]').click()`);
await B.shell(`document.querySelector('#transport [data-mode=websocket]').click()`); // B plays on the websocket
await until(async () => (await A.frame(`!document.getElementById('screen-lobby').hidden`)) && (await B.frame(`!document.getElementById('screen-lobby').hidden`)), "both games READY");
await A.shell(`document.querySelector('#transport [data-mode=webrtc]').click()`); // A: WebRTC (the tabs share localStorage)
console.log("READY in both iframes; player:", await A.frame(`document.getElementById('who')?.textContent || 'lobby'`));

await A.frame(`document.getElementById('createRoom').click()`);
await until(async () => (await A.frame(`document.getElementById('roomCode').textContent`))?.length > 0, "room created");
const code = await A.frame(`document.getElementById('roomCode').textContent`);
console.log("room:", code, "| A overlay:", await A.frame(`document.getElementById('overlayTitle').textContent`));
await A.shot("shell-1-room.png");

await B.frame(`(() => { const f = document.getElementById('joinForm'); f.code.value = '${code}'; f.requestSubmit(); })()`);
await until(async () => (await A.frame(`document.getElementById('overlayTitle').textContent`)) === "Rival is here", "host sees the rival");
console.log("A overlay:", await A.frame(`document.getElementById('overlayTitle').textContent`), "| B overlay:", await B.frame(`document.getElementById('overlayTitle').textContent`));

const pilot = `window.__pilot = setInterval(() => {
  const s = flappyDebug.state(); if (!s || s.phase !== 'playing') return;
  const me = s.birds[s.you]; if (!me.alive) return;
  const next = s.pipes.find((p) => p.x + 72 > 140 - 14) ?? { gapY: 300 };
  if (me.y > next.gapY + 12 && me.vy > -60) flappyDebug.flap();
}, 25)`;
await A.frame(pilot);
await B.frame(pilot);
await A.frame(`document.getElementById('startMatch').click()`);
await wait(5500);
const net = async (t) => `${await t.shell(`document.getElementById('netBadge').textContent`)} / ${await t.shell(`document.getElementById('pingBadge').textContent`)} / via ${await t.shell(`window.shellDebug.session.status.via`)}`;
const aNet = await net(A);
const bNet = await net(B);
console.log("playing  A:", aNet);
console.log("playing  B:", bNet);
await A.shot("shell-2-playing-A.png");
await B.shot("shell-2-playing-B.png");
await wait(2000);
await B.frame(`clearInterval(window.__pilot)`); // B stops flapping
await until(async () => !(await A.frame(`document.getElementById('overlay').hidden`)), "match ended", 15000);
await wait(300);
const aResult = await A.frame(`document.getElementById('overlayTitle').textContent`);
const bResult = await B.frame(`document.getElementById('overlayTitle').textContent`);
console.log("A:", aResult, "-", await A.frame(`document.getElementById('overlayText').textContent`));
console.log("B:", bResult, "-", await B.frame(`document.getElementById('overlayText').textContent`));
const st = await A.frame(`(() => { const s = flappyDebug.state(); return { phase: s.phase, scores: Object.values(s.birds).map(b => b.score), timeMs: Math.round(s.timeMs) }; })()`);
console.log("final state (A):", JSON.stringify(st));
await A.shot("shell-3-end-A.png");
await B.shot("shell-3-end-B.png");

// back to the lobby (leaves the room)
await A.frame(`document.getElementById('toLobby').click()`);
await wait(800);
console.log("A back in lobby:", await A.frame(`!document.getElementById('screen-lobby').hidden`), "| shell badge:", await A.shell(`document.getElementById('netBadge').textContent`));
if (logs.length) console.log("console:\n  " + [...new Set(logs)].slice(0, 12).join("\n  "));
const ok =
  (await A.frame(`document.getElementById('screen-lobby').hidden`)) === false &&
  aResult === "You win!" && bResult === "You lose" &&
  aNet.startsWith("on WebRTC") && bNet.startsWith("on WebSocket");
chrome.kill();
console.log(ok ? "SHELL IFRAME CHECK PASSED" : "SHELL IFRAME CHECK FAILED");
process.exit(ok ? 0 : 1);
