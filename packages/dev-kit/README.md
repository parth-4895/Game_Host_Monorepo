# `game-host-dev-kit`

Standalone offline and distributed local developer kit, authoritative WebSocket game server, client SDKs, and `console-game` CLI for building, testing, bundling, and simulating multiplayer and async games outside the monorepo.

## Install

```bash
npm install game-host-dev-kit zod
```

Requirements:
- Node.js `>=20`
- `express` (`^4.21.2`) if you generate an external custom API starter (`console-game init --with-api`)

## Quick Start

### 1. Scaffold a New Game

```bash
mkdir my-game && cd my-game
npx console-game init . --with-api
npm install game-host-dev-kit zod express
```

Generated project layout:
- `manifest.json` — game metadata (`gameId`, `executionModel`, `minPlayers`, `maxPlayers`, `turnConfig`)
- `server/index.js` — pure authoritative rules (`initialState`, `validateAction`, `applyAction`, `checkEnd`, `getPlayerView`, `getBotAction`)
- `client/src/main.js` — frontend SDK client (`game-host-dev-kit/game-client`)
- `dist/index.html` — built client working in both `--panes` iframes and direct WebSockets
- `api-server.mjs` — optional custom Express backend connected to Game-Server over HTTP/SSE or Redis

### 2. Zero-Config Local Dev Mode (`console-game dev`)

```bash
# Lightweight Settings Dashboard + API + WebSocket Game-Server + Worker (default)
npx console-game dev .

# Side-by-side multi-player iframe harness
npx console-game dev . --panes

# Useful flags: lag simulation, Wi-Fi LAN play, auto-ports, live Vite client URL
npx console-game dev . --panes --delay 300 --lan --auto-port
npx console-game dev . --panes --client-url http://127.0.0.1:5173
```

### 3. Validate, Bundle & Bot-Simulate

```bash
npx console-game validate . --runtime
npx console-game bundle . --out ./release/1.0.0 --tag v1.0.0 --runtime
npx console-game simulate ./release/1.0.0 --games 3 --moves 100
```

## Decoupled Custom Backend + WebSocket Architecture

Run the authoritative Game-Server + Worker standalone and connect any custom Express/Fastify API server and database:

```bash
# Terminal 1: Authoritative WS Game-Server + Worker + /bridge/v1/* endpoint
npx console-game start server . --port 4310 --ws-auth-secret "jwt-secret"

# Terminal 2: Your Express API server + DB writer + static frontend
node api-server.mjs
```

For multi-machine, Docker, or LAN (`--lan` / `--bind 0.0.0.0`) setups, add `--store redis`:

```bash
npx console-game start server . \
  --store redis \
  --redis-url redis://127.0.0.1:6379 \
  --port 4310 \
  --bind 0.0.0.0 \
  --bridge-token "bridge-secret" \
  --ws-auth-secret "jwt-secret"
```

### Standalone Layers (`console-game start`)

Start individual layers when splitting roles across terminals or machines:

```bash
console-game start all .           # Dashboard + API + Game-Server + Worker
console-game start server .        # Authoritative Game-Server + Worker (/ws + /bridge/v1/*)
console-game start api .           # Starter REST API server
console-game start game-server .   # WebSocket Game-Server layer only
console-game start worker .        # Authoritative VM Worker layer only
console-game start dashboard .     # Lightweight Settings Dashboard only
```

## Package Entrypoints

- `game-host-dev-kit` — Full ESM API (`startDevKit`, `startLayer`, `createStandaloneGameServer`, `createGameServerClient`, `createGameClient`, `IframeClient`, `initGame`, `buildGame`, `validateArtifact`, `archiveArtifact`, `simulateGame`)
- `game-host-dev-kit/server` — `createStandaloneGameServer` (`/ws`, `/bridge/v1/*`, VM Worker)
- `game-host-dev-kit/client` — `createGameServerClient` (connects APIs via HTTP+SSE bridge, Redis Streams, or in-memory bus)
- `game-host-dev-kit/game-client` — `createGameClient` / `GameClient` (WebSocket client with auto `?resume=` reconnect + auto iframe fallback)
- `game-host-dev-kit/iframe-client` — `IframeClient` / `ConsoleSDK` (`postMessage` iframe shell protocol)
- `game-host-dev-kit/layers` — `startLayer` (`all`, `server`, `api`, `game-server`, `worker`, `dashboard`)
- `game-host-dev-kit/wsJwt` — `signWsJoinToken` / `verifyWsJoinToken` (HS256 WebSocket auth tokens)
- `game-host-dev-kit/createDevApiApp` — Mountable starter Express API router
- `game-host-dev-kit/startDevKit` — Multi-pane UI / dashboard orchestrator

### Programmatic Example

```js
import { createStandaloneGameServer } from "game-host-dev-kit/server";
import { createGameServerClient } from "game-host-dev-kit/client";
import { createGameClient } from "game-host-dev-kit/game-client";

const server = await createStandaloneGameServer({
  gameDir: ".",
  port: 4310,
  store: "memory",
  wsAuthSecret: "dev-jwt-secret",
  bridgeToken: "dev-bridge-secret",
});

const api = createGameServerClient({
  url: server.bridgeUrl,
  bridgeToken: "dev-bridge-secret",
  wsAuthSecret: "dev-jwt-secret",
});

await api.onEvent("game.finished", async (ev) => {
  console.log("Persist match result to your database:", ev.matchId, ev.result);
});

const p1 = await api.createRoom({ gameId: "your-game-uuid", userId: "player-1-uuid" });
const p2 = await api.mintJoinUrl({ roomId: p1.roomId, userId: "player-2-uuid" });

const c1 = createGameClient();
await c1.connect(p1.wsAuthUrl);
```

## Database Adapters

When using the built-in API layer (`console-game dev` or `console-game start api`), pass `--db-adapter ./db-adapter.mjs` to persist `room.*`, `match.*`, `game.finished`, or `async.*` events into PostgreSQL, SQLite, MongoDB, or any custom storage engine without modifying the game server.

## License

MIT
