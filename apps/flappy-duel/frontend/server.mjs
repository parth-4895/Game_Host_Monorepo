// Flappy Duel: the frontend server. It only serves the game's web client and forwards its REST
// calls to the platform api. The game itself runs on the game-server (backend/), and the
// browser talks to the game-server directly over the websocket (+ webrtc) from its ticket.
//
//   browser ──http──▶ this server ──▶ platform api (:3000)   login, create room, tickets
//   browser ──ws / webrtc──────────▶ game-server (:3001)     the match (shell sdk)
//
//   node apps/flappy-duel/frontend/server.mjs    (or: pnpm --filter flappy-duel start)
//   env: PORT (4200), HOST (127.0.0.1), API_URL (http://localhost:3000)
//        SUPABASE_URL + SERVICE_ROLE_KEY: enables the one-click dev login (creates <name>@test.local)
//
// sessions: the api keeps its login in cookies. Two players often test in two tabs of one
// browser, which would share those cookies, so this server hands the api session to the page
// (kept per tab in sessionStorage) and turns it back into the cookie on every /api call.
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WORLD } from "../backend/1.0.0/server/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const PUBLIC_DIR = path.join(HERE, "public");
const SDK_DIR = path.join(ROOT, "apps/shell/src/socket"); // the platform's client sdk
const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "../backend/1.0.0/manifest.json"), "utf8"));

const PORT = Number(process.env.PORT ?? 4200);
const HOST = process.env.HOST ?? "127.0.0.1";
const API_URL = process.env.API_URL ?? "http://localhost:3000";
const DEV_LOGIN = Boolean(process.env.SUPABASE_URL && process.env.SERVICE_ROLE_KEY);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/config") {
      return json(res, 200, { gameId: manifest.gameId, displayName: manifest.displayName, tickRateHz: manifest.tickConfig.tickRateHz, world: WORLD, devLogin: DEV_LOGIN });
    }
    if (url.pathname === "/session/login" && req.method === "POST") {
      const { email, password } = await readJson(req);
      return login(res, email, password);
    }
    if (url.pathname === "/session/dev-login" && req.method === "POST") {
      if (!DEV_LOGIN) return json(res, 404, { error: "dev login needs SUPABASE_URL and SERVICE_ROLE_KEY" });
      const { name } = await readJson(req);
      if (!/^[a-z0-9_-]{1,20}$/i.test(name ?? "")) return json(res, 400, { error: "name: letters, digits, - and _" });
      const email = `${name.toLowerCase()}@test.local`;
      const password = `${name.toLowerCase()}-password-1`;
      await ensureUser(email, password);
      return login(res, email, password);
    }
    if (url.pathname.startsWith("/api/")) return proxy(req, res, url);
    if (url.pathname.startsWith("/sdk/")) return serveFile(res, SDK_DIR, url.pathname.slice(5));
    return serveFile(res, PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  } catch (err) {
    json(res, 502, { error: String(err?.message ?? err) });
  }
});

// api login -> { user: {id, email}, session } (the session goes back in X-Session)
async function login(res, email, password) {
  const r = await fetch(`${API_URL}/api/auth/devs/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) return json(res, 401, { error: "wrong email or password" });
  const body = await r.json();
  const session = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return json(res, 200, { user: { id: body.user.id, email: body.user.email }, session });
}

async function ensureUser(email, password) {
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: process.env.SERVICE_ROLE_KEY, authorization: `Bearer ${process.env.SERVICE_ROLE_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!r.ok && r.status !== 422) throw new Error(`creating ${email}: ${r.status}`);
}

// /api/* -> the platform api, with the tab's session as the cookie
async function proxy(req, res, url) {
  const headers = { cookie: req.headers["x-session"] ?? "" };
  for (const h of ["content-type", "idempotency-key"]) if (req.headers[h]) headers[h] = req.headers[h];
  const hasBody = !["GET", "HEAD"].includes(req.method);
  const r = await fetch(`${API_URL}${url.pathname}${url.search}`, {
    method: req.method,
    headers,
    body: hasBody ? await readBody(req) : undefined,
  });
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
  res.end(Buffer.from(await r.arrayBuffer()));
}

function serveFile(res, dir, name) {
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": `${MIME[path.extname(file)] ?? "text/plain"}; charset=utf-8`, "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024) reject(new Error("request too large"));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  try {
    return JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return {};
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Flappy Duel on http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}  (api ${API_URL}, dev login ${DEV_LOGIN ? "on" : "off"})`);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
