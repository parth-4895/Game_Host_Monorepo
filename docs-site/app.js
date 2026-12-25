const $ = (id) => document.getElementById(id);

const ERROR_ENTRIES = [
  {
    code: "FIXED · E3001 Worker ID",
    cat: "fixed",
    meta: "Fixed in bootstrap.js & startGameServerLayer.js",
    title: "Custom --worker-id values previously timed out with E3001",
    desc: "RoomManager previously defaulted HandleWorker to null (hardcoding \"worker-0\"), so any --worker-id other than worker-0 missed ASSIGN_ROOM.",
    fix: "Fix applied: bootstrap.js now wires a HandleWorker that selects from live WorkerHealthMonitor workers and forwards workerId from startGameServerLayer.",
  },
  {
    code: "FIXED · E4001 Worker",
    cat: "fixed",
    meta: "Fixed in startWorkerLayer.js",
    title: "Standalone start worker --store memory previously crashed with E4001",
    desc: "startWorkerLayer left bus and publisher null in standalone memory mode, failing createWorker() BUS_CONFIG_MISSING.",
    fix: "Fix applied: startWorkerLayer now initializes fallback MemoryBus and ObservableStreamPublisher automatically and supports dbAdapter overrides in both memory and redis modes.",
  },
  {
    code: "FIXED · PG SSL Refusal",
    cat: "fixed",
    meta: "Fixed in postgresClient.js",
    title: "createPool() failed on non-SSL local Docker PostgreSQL",
    desc: "packages/data/dbAcessScripts/postgresClient.js hardcoded ssl: { rejectUnauthorized: false }, throwing \"The server does not support SSL connections\" on Docker Postgres.",
    fix: "Fix applied: createPool() now enables SSL only when DATABASE_SSL=true, ?sslmode=require, or a supabase host is detected.",
  },
  {
    code: "FIXED · UNRESOLVED_ENTRY",
    cat: "fixed",
    meta: "Fixed in buildGame.js",
    title: "console-game bundle crashed without vite.config.js",
    desc: "buildGame.js previously pointed Vite at path.join(gameDir, 'vite.config.js'), failing when the file did not exist or imported local vite.",
    fix: "Fix applied: buildGame.js passes configFile: false, envFile: false so bundles work cleanly without needing vite.config.js.",
  },
  {
    code: "FIXED · E9104 / E6009",
    cat: "fixed",
    meta: "Fixed in manifestCatalog.js",
    title: "sync_tick and invalid manifests threw raw Errors instead of AppErrors",
    desc: "readManifestInput() called validateSubmissionManifest() directly, raising untyped Error/ZodError messages.",
    fix: "Fix applied: manifestCatalog.js now throws structured AppError(Errors.MANIFEST_INVALID) (E6009) and AppError(Errors.DEVKIT_UNSUPPORTED_EXECUTION_MODEL) (E9104).",
  },
  {
    code: "FIXED · E9106 Adapter Load",
    cat: "fixed",
    meta: "Fixed in dbAdapter.js & startLayer.js",
    title: "Missing --db-adapter package errors were cryptic & Redis ignored adapter stores",
    desc: "Missing pg/driver packages in an external adapter threw raw ESM resolution traces, and startLayer skipped dbRepos overrides under --store redis.",
    fix: "Fix applied: loadDbAdapter wraps import errors into actionable E9106 diagnostics, and startLayer/startWorkerLayer honor dbRepos overrides in redis mode too.",
  },
  { code: "E1001", cat: "ws", meta: "HTTP 401 · WS Upgrade", title: "WS_INVALID_PATH — Wrong WebSocket URL path", desc: "WebSocket upgrade attempted on a path other than /ws.", fix: "Connect sockets to ws://host:port/ws?token=..." },
  { code: "E1002", cat: "ws", meta: "HTTP 401 · WS Upgrade", title: "WS_TOKEN_MISSING — Missing ?token or ?resume", desc: "Upgrade URL lacks both ?token=<jwt|ticket> and ?resume=<reassumptionToken>.", fix: "Create or join a room via the API first to receive a valid wsAuthUrl." },
  { code: "E1003 / E1004", cat: "ws", meta: "HTTP 401 · Auth", title: "WS_TICKET_INVALID / WS_RESUME_TOKEN_INVALID", desc: "Single-use ticket already spent, JWT secret mismatch (WS_AUTH_SECRET), or expired resume token.", fix: "Ensure API and Game-Server use identical WS_AUTH_SECRET or re-request a ticket." },
  { code: "E1009–E1012", cat: "ws", meta: "HTTP 400/413 · Envelope", title: "WS message limit, invalid JSON, disallowed command, or bad schema", desc: "Payload >10KB, malformed JSON, API-only command on WS, or invalid { type, sequence, timestamp, data }.", fix: "Follow shared CommandSchemas envelope formatting." },
  { code: "E2001–E2008", cat: "ws", meta: "HTTP 403/404/409 · Rooms", title: "Room not found, full, not host, or minPlayers unmet", desc: "Joining expired rooms (E2001), starting before 2 players join (E2007), or non-host calling START_MATCH (E2005).", fix: "Wait for players to connect over WS before host sends START_MATCH." },
  { code: "E3001 / E3002 / E3005", cat: "worker", meta: "HTTP 409/503 · Retryable", title: "MATCH_START_FAILED / WORKER_UNAVAILABLE / DUPLICATE_ACTION", desc: "Worker did not ACK ASSIGN_ROOM within 3s, restarted, or sequence <= last applied sequence.", fix: "Ensure a Worker sharing the same machineId + Redis bus is running." },
  { code: "E3006 / E3007 / E3009", cat: "worker", meta: "HTTP 400/422/500 · Plugin", title: "INVALID_ACTION_PAYLOAD / INVALID_ACTION / GAME_ERROR", desc: "Payload failed actionSchema, plugin threw InvalidActionError, or plugin code threw an unhandled exception.", fix: "Validate with `console-game simulate` and throw InvalidActionError for rule rejections." },
  { code: "E4001 / E4004", cat: "worker", meta: "HTTP 500/503 · Bus", title: "BUS_CONFIG_MISSING / BUS_TIMEOUT", desc: "Bus missing or main↔worker Pub/Sub ACK timed out after 3s.", fix: "Confirm --redis-url / --bus-redis-url match across game-server and worker." },
  { code: "E5001–E5008", cat: "worker", meta: "HTTP 400/404/500 · Stream", title: "Stream command envelope or reply errors", desc: "Invalid command body or expired GET /api/commands/:requestId.", fix: "Use createGameServerClient() when calling game-server commands from custom APIs." },
  { code: "E6001–E6017", cat: "data", meta: "HTTP 409/422/500 · Catalog", title: "Manifest, plugin export, or async/realtime mismatch", desc: "E6005 missing plugin methods; E6014 calling /api/rooms for an 'async' game.", fix: "Run `console-game validate <dir> --runtime` cleanly first." },
  { code: "E7001 / E7004", cat: "data", meta: "HTTP 500 · Redis", title: "REDIS_URL_MISSING / REDIS_CONNECTION_ERROR", desc: "--store redis missing REDIS_URL or Redis container unreachable.", fix: "Run Docker Redis and verify connectivity with redis-cli ping." },
  { code: "E9101", cat: "cli", meta: "HTTP 501 · Dev API", title: "DEVKIT_UNSUPPORTED — Intentionally stubbed platform route", desc: "Starter API stubs non-game platform routes (e.g. /host/session/login) with 501 E9101.", fix: "Build a custom API server using @game-portal/dev-kit/client if you need custom auth or extra routes." },
  { code: "E9103 / E9105 / E9106", cat: "cli", meta: "CLI / Startup · DevKit", title: "Port occupied, missing built client, or remote memory mode", desc: "E9103 busy port without --auto-port; E9105 no dist/index.html; E9106 using --store memory with --lan/--bind 0.0.0.0.", fix: "Pass --auto-port, build client assets first, and use --store redis for LAN/remote layers." },
  { code: "E8001–E8010", cat: "webrtc", meta: "Platform Note", title: "WebRTC transport codes (Dev-Kit locks transport to WebSocket)", desc: "Because Dev-Kit configures transportMode=\"websocket\", WebRTC offers receive E8001 (RTC_DISABLED) and sockets run cleanly over WebSocket.", fix: "Build and test games over WebSocket locally; WebRTC stays a platform-level fast channel option." },
];

function renderErrors() {
  const query = $("errSearch").value.trim().toLowerCase();
  const activeCat = document.querySelector("#errFilters .pill-btn.active")?.dataset.cat ?? "all";
  const grid = $("errorList");
  grid.textContent = "";

  const matched = ERROR_ENTRIES.filter((entry) => {
    const catOk = activeCat === "all" || entry.cat === activeCat;
    const text = `${entry.code} ${entry.title} ${entry.desc} ${entry.fix} ${entry.meta}`.toLowerCase();
    return catOk && (!query || text.includes(query));
  });

  if (!matched.length) {
    grid.innerHTML = `<p class="muted">No error entries match "${query}".</p>`;
    return;
  }

  for (const e of matched) {
    const el = document.createElement("article");
    el.className = `err-card${e.cat === "fixed" ? " fixed" : ""}`;
    el.innerHTML = `
      <div class="err-head">
        <span class="err-code">${e.code}</span>
        <span class="err-meta">${e.meta}</span>
      </div>
      <h4>${e.title}</h4>
      <p>${e.desc}</p>
      <div class="err-fix">${e.fix}</div>
    `;
    grid.append(el);
  }
}

function updateBuilder() {
  const role = $("cfgRole").value;
  const store = $("cfgStore").value;
  const topology = $("cfgTopology").value;
  const net = $("cfgNetwork").value;
  const auth = $("cfgAuth").value;
  const db = $("cfgDb").value;
  const delay = $("cfgDelay").value;
  const workerId = $("cfgWorkerId").value;
  const portMode = $("cfgPort").value;

  const warnings = [];
  if (store === "memory" && (net === "lan" || net === "docker") && (role === "start-gs" || role === "start-worker" || role === "start-server")) {
    warnings.push("E9106 Guardrail: Remote/LAN independent server/worker (--lan / --bind 0.0.0.0) requires --store redis (and --bridge-token when exposing bridge).");
  }
  if (store === "memory" && (role === "start-gs" || role === "start-worker")) {
    warnings.push("Two separate processes cannot share MemoryBus in memory mode. Use start server / start all on one machine or switch to --store redis across processes.");
  }
  if (role === "dev-panes" && net === "docker") {
    warnings.push("Multi-pane mode allocates sequential ports per player iframe. For Docker deployments, use start server / api / game-server / worker.");
  }

  const warnBox = $("cfgWarnings");
  warnBox.hidden = warnings.length === 0;
  warnBox.innerHTML = warnings.map((w) => `<div>• ${w}</div>`).join("");

  const args = [];
  if (role === "dev") args.push("npx console-game dev ./examples/tic-tac-toe");
  else if (role === "dev-panes") args.push("npx console-game dev ./examples/tic-tac-toe --panes");
  else if (role === "start-server") args.push("npx console-game start server ./examples/tic-tac-toe");
  else if (role === "start-all") args.push("npx console-game start all ./examples/tic-tac-toe");
  else if (role === "start-api") args.push("npx console-game start api --manifest ./examples/tic-tac-toe/manifest.json");
  else if (role === "start-gs") args.push("npx console-game start game-server --manifest ./examples/tic-tac-toe/manifest.json");
  else if (role === "start-worker") args.push(`npx console-game start worker ./examples/tic-tac-toe --worker-id ${workerId}`);
  else if (role === "start-dash") args.push("npx console-game start dashboard");

  if (role !== "start-dash") {
    const effectiveStore = role === "start-api" && store === "memory" && topology === "split" ? "http" : store;
    args.push(`--store ${effectiveStore}`);
    if (role === "dev" || role === "dev-panes" || role === "start-all") {
      args.push(`--topology ${topology}`);
    }
    if (effectiveStore === "redis") {
      args.push("--redis-url redis://127.0.0.1:6379");
    } else if (effectiveStore === "http") {
      args.push("--bridge-url http://127.0.0.1:4310");
    }
    if (net === "lan") args.push("--lan");
    if (net === "docker") args.push("--bind 0.0.0.0 --public-ws-url ws://host.docker.internal:4310");
    if ((net === "lan" || net === "docker") && (role === "start-gs" || role === "start-server")) {
      args.push('--bridge-token "dev-bridge-secret"');
    }
    if (auth === "jwt" && role !== "start-worker") args.push('--ws-auth-secret "dev-jwt-secret"');
    if (workerId !== "worker-0" && (role === "dev" || role === "start-all" || role === "start-server")) {
      args.push(`--worker-id ${workerId}`);
    }
    if (db === "postgres" && ["dev", "dev-panes", "start-all", "start-api", "start-server"].includes(role)) {
      args.push("--db-adapter ./examples/tic-tac-toe/db/postgres-adapter.mjs");
    }
    if (Number(delay) > 0 && role !== "start-worker") args.push(`--delay ${delay}`);
  }
  if (portMode === "auto") args.push("--auto-port");
  else if (role === "start-gs") args.push("--ws-port 4310");
  else if (role === "start-server") args.push("--port 4310");
  else if (role === "start-api") args.push("--api-port 4300");

  $("cliOutput").textContent = args.join(" \\\n  ");

  if (db === "custom") {
    $("jsOutput").textContent = `import { createGameServerClient } from "@game-portal/dev-kit/client";
import { createGameClient } from "@game-portal/dev-kit/game-client";

const gs = createGameServerClient({
  url: ${JSON.stringify(store === "redis" ? "redis://127.0.0.1:6379" : "http://127.0.0.1:4310")},
  wsAuthSecret: ${auth === "jwt" ? '"dev-jwt-secret"' : "null"},
});
await gs.onEvent("game.finished", async (ev) => {
  // Works over HTTP+SSE bridge (no Redis needed) OR Redis Streams!
  console.log("Save match winner:", ev.matchId, ev.result);
});
// In your game frontend:
// const client = createGameClient(); await client.connect(wsAuthUrl); await client.sendAction({ cell: 0 });`;
  } else if (role === "start-server") {
    $("jsOutput").textContent = `import { createStandaloneGameServer } from "@game-portal/dev-kit/server";

const server = await createStandaloneGameServer({
  gameDir: "./examples/tic-tac-toe",
  store: ${JSON.stringify(store)},
  ${store === "redis" ? 'redisUrl: "redis://127.0.0.1:6379",' : ""}
  workerId: ${JSON.stringify(workerId)},
  port: ${portMode === "auto" ? '"auto"' : "4310"},
  lan: ${net === "lan"},
  wsAuthSecret: ${auth === "jwt" ? '"dev-jwt-secret"' : "null"},
  delayMs: ${delay},
});`;
  } else {
    const startRole = role.startsWith("start-") ? role.replace("start-", "") : "all";
    $("jsOutput").textContent = `import { startLayer } from "@game-portal/dev-kit/layers";

const runtime = await startLayer(${JSON.stringify(startRole === "gs" ? "game-server" : startRole === "dash" ? "dashboard" : startRole)}, {
  gameDir: "./examples/tic-tac-toe",
  store: ${JSON.stringify(store)},
  topology: ${JSON.stringify(topology)},
  ${store === "redis" ? 'redisUrl: "redis://127.0.0.1:6379",' : ""}
  workerId: ${JSON.stringify(workerId)},
  port: ${portMode === "auto" ? '"auto"' : "4300"},
  autoPort: ${portMode === "auto"},
  lan: ${net === "lan"},
  wsAuthSecret: ${auth === "jwt" ? '"dev-jwt-secret"' : "null"},
  delayMs: ${delay},
  ${db === "postgres" ? 'dbAdapter: "./examples/tic-tac-toe/db/postgres-adapter.mjs",' : ""}
});`;
  }
}

document.querySelectorAll("#cfgForm select").forEach((sel) => sel.addEventListener("change", updateBuilder));
$("errSearch").addEventListener("input", renderErrors);
$("errFilters").addEventListener("click", (e) => {
  const btn = e.target.closest(".pill-btn");
  if (!btn) return;
  document.querySelectorAll("#errFilters .pill-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  renderErrors();
});

document.querySelectorAll("#dbTabs .tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#dbTabs .tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.querySelectorAll(".copy-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const text = $(btn.dataset.copyTarget)?.textContent ?? "";
    await navigator.clipboard?.writeText(text).catch(() => {});
    const prev = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = prev; }, 1200);
  });
});

document.querySelectorAll("[data-zoom]").forEach((img) => {
  img.addEventListener("click", () => {
    $("lightboxImg").src = img.src;
    $("lightboxImg").alt = img.alt;
    $("lightboxCap").textContent = img.closest("figure")?.querySelector("strong")?.textContent ?? img.alt;
    $("lightbox").hidden = false;
  });
});
$("lightboxClose").addEventListener("click", () => { $("lightbox").hidden = true; });
$("lightbox").addEventListener("click", (e) => { if (e.target === $("lightbox")) $("lightbox").hidden = true; });

$("navSearch").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll("#navLinks a").forEach((a) => {
    a.hidden = Boolean(q && !a.textContent.toLowerCase().includes(q));
  });
});

$("menuBtn").addEventListener("click", () => $("sidebar").classList.toggle("open"));
document.querySelectorAll("#navLinks a").forEach((a) => {
  a.addEventListener("click", () => $("sidebar").classList.remove("open"));
});

updateBuilder();
renderErrors();
