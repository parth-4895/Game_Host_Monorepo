import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { resolveBindAndPublicHost, resolvePort } from "../network/ports.js";

const resolveDefaultUiDir = () => {
  for (const rel of ["../ui", "../../ui"]) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (fs.existsSync(path.join(dir, "dashboard.html"))) return dir;
  }
  return fileURLToPath(new URL("../../ui", import.meta.url));
};
const DEFAULT_UI_DIR = resolveDefaultUiDir();

/**
 * Create static + SSE + settings middleware for the zero-load plain HTML/CSS/JS Settings Dashboard.
 * Uses passive SSE pushes (`/__dev/events`) and on-demand `/__dev/health` instead of polling.
 */
export function createDashboardHandlers({
  uiDir = DEFAULT_UI_DIR,
  getSettings,
  updateSettings,
  getHealth = null,
} = {}) {
  const streams = new Set();

  const emit = (event, data = {}) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(chunk);
  };

  const staticFiles = new Map([
    ["/", { file: "dashboard.html", type: "text/html; charset=utf-8", cache: "no-store" }],
    ["/dashboard.html", { file: "dashboard.html", type: "text/html; charset=utf-8", cache: "no-store" }],
    ["/dashboard.css", { file: "dashboard.css", type: "text/css; charset=utf-8", cache: "public, max-age=60" }],
    ["/dashboard.js", { file: "dashboard.js", type: "application/javascript; charset=utf-8", cache: "public, max-age=60" }],
  ]);

  function handleRequest(req, res) {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;

    if (req.method === "GET" && pathname === "/__dev/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return true;
    }

    if (req.method === "GET" && pathname === "/__dev/settings") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(getSettings()));
      return true;
    }

    if (req.method === "PATCH" && pathname === "/__dev/settings") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
          const updated = updateSettings(body);
          emit("settings-updated", updated);
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify(updated));
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ error: err?.message ?? "Invalid settings" }));
        }
      });
      return true;
    }

    if (req.method === "GET" && pathname === "/__dev/health") {
      Promise.resolve(getHealth ? getHealth() : { status: "ok" })
        .then((health) => {
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify(health));
        })
        .catch((err) => {
          res.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ status: "error", message: err?.message ?? "Health check failed" }));
        });
      return true;
    }

    const asset = req.method === "GET" ? staticFiles.get(pathname) : null;
    if (asset) {
      const fullPath = path.join(uiDir, asset.file);
      if (!fs.existsSync(fullPath)) return false;
      const body = fs.readFileSync(fullPath);
      res.writeHead(200, { "Content-Type": asset.type, "Cache-Control": asset.cache });
      res.end(body);
      return true;
    }

    return false;
  }

  function closeStreams() {
    for (const res of streams) res.end();
    streams.clear();
  }

  return { handleRequest, emit, closeStreams };
}

/**
 * Standalone dashboard layer (`console-game start dashboard`) for pointing a light settings UI
 * at separately running `api` / `game-server` nodes.
 */
export async function startDashboardLayer({
  port = 4300,
  autoPort = false,
  bind = null,
  lan = false,
  apiUrl = null,
  wsUrl = null,
  clientUrl = null,
  clientDir = null,
  avoidPorts = new Set(),
} = {}) {
  const { bindHost, advertisedHost } = resolveBindAndPublicHost({ bind, lan });
  const resolvedPort = await resolvePort(port, { host: bindHost, auto: autoPort, avoid: avoidPorts });
  let staticClientServer = null;
  let resolvedClientUrl = clientUrl;

  if (!resolvedClientUrl && clientDir) {
    const clientPort = await resolvePort(resolvedPort + 11, { host: bindHost, auto: true, avoid: new Set([resolvedPort]) });
    const clientApp = express();
    clientApp.use(express.static(clientDir, { etag: false }));
    staticClientServer = http.createServer(clientApp);
    await new Promise((resolve, reject) => {
      staticClientServer.once("error", reject);
      staticClientServer.listen(clientPort, bindHost, resolve);
    });
    resolvedClientUrl = `http://${advertisedHost}:${clientPort}/`;
  }

  let delayMs = 0;
  const dashboard = createDashboardHandlers({
    getSettings: () => ({
      role: "dashboard",
      apiUrl,
      wsUrl,
      clientUrl: resolvedClientUrl,
      delayMs,
      transport: "websocket",
      wsAuthMode: "external",
    }),
    updateSettings: (patch) => {
      if (patch?.delayMs !== undefined) delayMs = Number(patch.delayMs) || 0;
      return { role: "dashboard", apiUrl, wsUrl, clientUrl: resolvedClientUrl, delayMs, transport: "websocket" };
    },
    getHealth: async () => {
      if (!wsUrl) return { status: "ok", dashboard: true };
      const healthUrl = wsUrl.replace(/^ws(s?):/, "http$1:").replace(/\/$/, "") + "/health";
      const res = await fetch(healthUrl);
      return res.json();
    },
  });

  const server = http.createServer((req, res) => {
    if (dashboard.handleRequest(req, res)) return;
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(resolvedPort, bindHost, resolve);
  });

  return {
    role: "dashboard",
    host: bindHost,
    port: resolvedPort,
    url: `http://${advertisedHost}:${resolvedPort}`,
    clientUrl: resolvedClientUrl,
    emit: dashboard.emit,
    async stop() {
      dashboard.closeStreams();
      await Promise.all([
        new Promise((r) => { server.close(r); server.closeAllConnections?.(); }),
        staticClientServer ? new Promise((r) => { staticClientServer.close(r); staticClientServer.closeAllConnections?.(); }) : Promise.resolve(),
      ]);
    },
  };
}
