// dev server for the shell host (host.html + src/host/): the page that logs players in and hosts
// games in iframes. Its small server side lives in the plugin below:
//   /host/config                 { devLogin }
//   /host/session/login          api login -> { user, session }   (the session goes back in x-session)
//   /host/session/dev-login      creates <name>@test.local in local supabase, then logs in
//   /host/ice                    STUN/TURN servers + short-lived TURN credentials (docs/SETUP.md 15)
//   /api/*                       -> the platform api, with the tab's session as the cookie
//
//   pnpm --filter shell host        (http://localhost:5180/host.html)
//   env: API_URL (http://localhost:3000), SUPABASE_URL + SERVICE_ROLE_KEY (dev login),
//        STUN_URLS, TURN_URLS, TURN_SECRET | TURN_USERNAME + TURN_PASSWORD, TURN_TTL_SEC, FORCE_TURN,
//        VITE_FLAPPY_URL (where the Flappy Duel client runs, default http://localhost:4201/)
/* global process, Buffer */
import crypto from "crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const DEV_LOGIN = Boolean(process.env.SUPABASE_URL && process.env.SERVICE_ROLE_KEY);

const list = (v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
function iceConfig(user) {
  const iceServers = [];
  const stun = list(process.env.STUN_URLS ?? "stun:stun.l.google.com:19302");
  if (stun.length) iceServers.push({ urls: stun });
  const turn = list(process.env.TURN_URLS);
  if (turn.length && process.env.TURN_SECRET) {
    // TURN REST scheme (coturn use-auth-secret): username "<expiry>:<user>", HMAC-SHA1 credential
    const username = `${Math.floor(Date.now() / 1000) + Number(process.env.TURN_TTL_SEC ?? 3600)}:${String(user).replace(/[^\w.@-]/g, "").slice(0, 64) || "player"}`;
    iceServers.push({ urls: turn, username, credential: crypto.createHmac("sha1", process.env.TURN_SECRET).update(username).digest("base64") });
  } else if (turn.length && process.env.TURN_USERNAME) {
    iceServers.push({ urls: turn, username: process.env.TURN_USERNAME, credential: process.env.TURN_PASSWORD ?? "" });
  }
  return { iceServers, iceTransportPolicy: process.env.FORCE_TURN === "1" ? "relay" : "all" };
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
const json = (res, status, data) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(data));
};

async function login(res, email, password) {
  const r = await fetch(`${API_URL}/api/auth/devs/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!r.ok) return json(res, 401, { error: "wrong email or password" });
  const body = await r.json();
  const session = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return json(res, 200, { user: { id: body.user.id, email: body.user.email }, session });
}

function hostServer() {
  return {
    name: "shell-host-server",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, "http://x");
        try {
          if (url.pathname === "/host/config") return json(res, 200, { devLogin: DEV_LOGIN });
          if (url.pathname === "/host/ice") {
            if (!req.headers["x-session"]) return json(res, 401, { error: "log in first" });
            return json(res, 200, iceConfig(req.headers["x-user"] ?? "player"));
          }
          if (url.pathname === "/host/session/login" && req.method === "POST") {
            const { email, password } = JSON.parse((await readBody(req)).toString() || "{}");
            return login(res, email, password);
          }
          if (url.pathname === "/host/session/dev-login" && req.method === "POST") {
            if (!DEV_LOGIN) return json(res, 404, { error: "dev login needs SUPABASE_URL and SERVICE_ROLE_KEY" });
            const { name } = JSON.parse((await readBody(req)).toString() || "{}");
            if (!/^[a-z0-9_-]{1,20}$/i.test(name ?? "")) return json(res, 400, { error: "name: letters, digits, - and _" });
            const email = `${name.toLowerCase()}@test.local`;
            const password = `${name.toLowerCase()}-password-1`;
            const created = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users`, {
              method: "POST",
              headers: { apikey: process.env.SERVICE_ROLE_KEY, authorization: `Bearer ${process.env.SERVICE_ROLE_KEY}`, "content-type": "application/json" },
              body: JSON.stringify({ email, password, email_confirm: true }),
            });
            if (!created.ok && created.status !== 422) return json(res, 502, { error: `creating ${email}: ${created.status}` });
            return login(res, email, password);
          }
          if (url.pathname.startsWith("/api/")) {
            const headers = { cookie: req.headers["x-session"] ?? "" };
            for (const h of ["content-type", "idempotency-key"]) if (req.headers[h]) headers[h] = req.headers[h];
            const r = await fetch(`${API_URL}${url.pathname}${url.search}`, {
              method: req.method,
              headers,
              body: ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req),
            });
            res.statusCode = r.status;
            res.setHeader("content-type", r.headers.get("content-type") ?? "application/json");
            return res.end(Buffer.from(await r.arrayBuffer()));
          }
        } catch (err) {
          return json(res, 502, { error: String(err?.message ?? err) });
        }
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), hostServer()],
  // packages/shared/constants.js reads process.env.NODE_ENV (ALLOWED_ORIGINS)
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { port: Number(process.env.SHELL_PORT ?? 5180), strictPort: true, open: false },
  build: { outDir: "dist/host", rollupOptions: { input: ["host.html", "auth.html"] } },
}));
