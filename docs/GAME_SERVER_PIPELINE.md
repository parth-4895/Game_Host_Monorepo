# Game Server Real-Time Pipeline

How the game-server's WebSocket pipeline, the game workers and the API↔game-server link work: every file involved, what each one handles, how the pieces talk to each other, what's built and what's still planned.

Branch: `game-server-ws-pipeline` (off `main` at `1c410c7`).
Design sources: `files/newInfra.txt` (takes priority) and `files/01–07-*.md`.

**The client side:** games run in the shell's iframe and use ConsoleSDK; the shell host does the rest (`docs/SHELL_HOST.md`).

**Setting it up:** `docs/SETUP.md` is the step-by-step guide:
- Docker, Redis, local Supabase and configuration
- starting everything and verifying it with the smoke test
- choosing WebSocket or WebRTC per kind of game
- adding a turn-based or real-time game

`docs/WEBRTC_TRANSPORT.md` covers the WebRTC transport in detail. `docs/Game_Server_Setup_and_WebRTC.docx` is both as one Word document (built from them by `docs/tools/build-guide-docx.cjs`).

---

## 1. The big picture

```
                     REST (create room, kick, leave, delete, ws ticket)
  client ───────────────────────────────────────────────▶  apps/api
    │                                                        │  XADD gs:commands / gs:commands:{machine}
    │                                                        ▼
    │                                                 ┌──────────────┐
    │                                                 │    Redis     │  shared (REDIS_URL): rooms, tickets,
    │                                                 │              │  reconnect tokens, snapshots, streams
    │                                                 └──────────────┘
    │  ws://…/ws?token=…  (or ?resume=…)                     ▲  XREADGROUP (StreamCommandConsumer)
    ▼                                                        │
┌──────────────────────── game-server machine (MACHINE_ID) ─┴──────────────────────┐
│                                                                                   │
│  game-server-main  (1 per machine, owns the ws port)                              │
│   upgrade → ConnectionManager → HandleMessage → WorkerRouter ──┐                 │
│   RoomManager (rooms in memory + write-through to Redis)        │ Redis pub/sub   │
│   ReconnectionManager · HeartbeatManager · WorkerHealthMonitor  │ (BUS_REDIS_URL, │
│   WorkerResultReceiver → MessageDispatcher → sockets  ◀─────────┤  machine local) │
│                                                                  │                 │
│  game-worker-N  (V1: exactly one, worker-0)                      │                 │
│   GameWorker → RoomRuntime per room → game plugin (games/…) ◀───┘                 │
│   snapshots every change to Redis (GameRooms:{roomId})                            │
└───────────────────────────────────────────────────────────────────────────────────┘
```

**Rules this design follows**
- The game-server does no REST and owns no database. Everything that touches a database goes through the API.
- The WebSocket carries only what a match needs (`SEND_ACTION`, `START_MATCH`, `LEAVE_MATCH`, `GET_MATCH`). Room management goes client → API → Redis Stream → game-server.
- Every game (state-based and tick-based) runs in a worker process, never in main. Main only routes.
- Main owns connections (sockets, ghost state). The worker owns game state (state, `stateVersion`, sequence numbers).

---

## 2. Processes and infrastructure

| Piece | What it is | Status |
|---|---|---|
| `game-server-main` | `apps/game-server/src/index.js`. The WebSocket server, room manager, connection state machine and stream consumer. One per machine. | Built |
| `game-worker-N` | `apps/game-server/src/workers/workerMain.js`. Runs the games of many rooms. V1 runs one (`worker-0`). | Built |
| PM2 | `apps/game-server/ecosystem.config.cjs` runs main plus N workers in **fork** mode (`GAME_WORKERS`, default 1). | Config built, **not run** (PM2 isn't installed) |
| Redis (shared, `REDIS_URL`) | Rooms (`RoomManager:*`), WS tickets, reconnect tokens, worker snapshots, the API↔game-server command streams. | Built. Docker `redis-stack` in dev. |
| Redis (bus, `BUS_REDIS_URL`) | Main↔worker pub/sub on the machine. Falls back to `REDIS_URL`. | Built. Same instance in V1. |
| API command link | Redis Streams: `gs:commands` (any machine) and `gs:commands:{machineId}` (the machine holding the room). Replies go to `gs:replies:{apiInstance}`, results to `gs:result:{requestId}`. | Built |
| Game catalog | `pnpm build:catalog` validates `games/<folder>/<version>/manifest.json` and writes `src/generated/catalog.json` (gitignored). | Built |

---

## 3. Workflows

### 3.1 Creating a room (API → Redis Stream → game-server)
1. The client calls `POST /api/rooms {gameId, settings?}`. `GameServerCommandClient.send` gives the request a `requestId` (or derives it from the `Idempotency-Key` header), stores `gs:result:{requestId} = pending`, and adds `CREATE_ROOM` to `gs:commands`.
2. The game-server's `StreamCommandConsumer` (consumer group `game-servers`) reads it. `RoomCommandHandler.CREATE_ROOM` calls `RoomManager.createRoom`. The room is pinned to the game's latest version, and records this machine's `machineId` and `wsUrl`.
3. The consumer saves the result, adds it to the API's reply stream, and acknowledges the command, all in one `MULTI`.
4. The API waits **up to 5s** for the reply (like a Discord interaction):
   - **In time:** `201` with `roomId` and `wsAuthUrl` (a one-time WS ticket for the host).
   - **Too slow:** `202 {requestId, resultUrl}`. The client polls `GET /api/commands/:requestId`.
5. **Crash safety:** a command read but never acknowledged is run when the machine restarts. A duplicate delivery is answered from the saved result and never runs twice.

Kick, leave and delete follow the same path, but go to `gs:commands:{room.machineId}`, because only the machine holding the room can run them.

### 3.2 Joining a room (ticket → WebSocket)
1. The client gets a ticket from `POST /api/rooms` (the host) or `POST /api/rooms/:roomId/ticket` (anyone else). The ticket is a 20-second, single-use token stored at `wsAuthToken:{token}`.
2. It connects to `ws://…/ws?token=…`. `UpgradeHandler` checks the path, consumes the ticket (GETDEL), and attaches `userId`/`roomId` to the socket. Any failure gets a `401`.
3. `ConnectionManager.handleConnection`:
   1. `RoomManager.joinRoom` checks the room exists, has space, is in the right phase, and the player hasn't left.
   2. A reassumption token is issued.
   3. The socket is registered. An older socket from the same user is closed with `4001`.
   4. The client gets `HANDSHAKE_COMPLETE {reassumptionToken}`, then `ROOM_JOINED`.
   5. If the match is already running, the client also gets the full state (rejoin).

### 3.3 Starting a match
The host sends `START_MATCH`. `MatchService` then:
1. Freezes the room (`PLAYING`; players never change after this).
2. Sends `ASSIGN_ROOM` to the room's worker. The worker loads the plugin (`GameLoader`) and calls `getInitialState`.
3. Sends everyone `MATCH_JOINED`, then each player their own `MATCH_STATE_UPDATE` (sequence 0).

If the worker fails or times out (3s), the room goes back to `waiting`.

### 3.4 A move (`SEND_ACTION`)
```
client → HandleMessage: ≤10KB · wsCommands allowlist · shared zod envelope · room phase/host · worker available
       → WorkerRouter.forwardAction → bus ACTION → worker (handled in order per room)
worker → RoomRuntime.applyAction:
         not in match / left / duplicate sequence / game's actionSchema / plugin.applyAction (InvalidActionError)
       → stateVersion++, snapshot to Redis, checkWinCondition
       → ACTION_RESULT (sender only) + ROOM_EVENTS (each player's getPlayerView) [+ MATCH_ENDED]
main   → WorkerResultReceiver → MessageDispatcher → sockets
```
`MATCH_STATE_UPDATE.sequence` is the room's `stateVersion`. Clients drop anything older than what they already have.

### 3.5 Match end
When the game reports a win, draw or forfeit, the worker sends `MATCH_ENDED`, drops the room and deletes its snapshot. Main marks the room `ENDED`, cancels its ghost timers, and broadcasts `MATCH_ENDED {reason: completed | forfeit | server_error, result}`.

### 3.6 Disconnect and reconnect (ghost state machine, `ReconnectionManager`)
```
connected ──(socket closed / missed ping)──▶ soft_ghost    9s, nobody is told (not even the game), probe ping every 1.5s
connected ──(CLIENT_SUSPENDED)────────────▶ soft_ghost    page in the background (shell), no probe ping
soft_ghost ──(pong or new socket)─────────▶ connected     a new socket gets the full state
soft_ghost ──(CLIENT_RESUMED)─────────────▶ connected     the suspended page is back in time
soft_ghost ──(9s)─────────────────────────▶ hard_ghost    socket dropped, others get PLAYER_CONNECTION_LOST, game told
hard_ghost ──(new socket)─────────────────▶ connected     others get PLAYER_CONNECTION_RESTORED, game told, full state
hard_ghost ──(30s AFK)────────────────────▶ left          same as leaving (reason "disconnect")
```
- **Reconnecting:** `?resume=<reassumptionToken>` (single use, and a new one is issued each time), or a fresh ticket from the API.
- **Heartbeat** (`HeartbeatManager`): every socket is pinged every 5s. During a match a missed pong starts a soft ghost. In a waiting room the socket is closed and the player removed.
- **Suspended:** the shell sends `CLIENT_SUSPENDED` when its page is hidden and `CLIENT_RESUMED` when it is visible again. A background tab still answers pings, so a suspended player is not probed; after 9s the socket is dropped and the client reconnects with its token. Both are accepted in every phase and only matter during a match.
- **Resync:** a client that sees a gap in `sequence` sends `GET_MATCH` and gets the full state.

### 3.7 Leaving a match
- **How:** `LEAVE_MATCH` over the socket, or `POST /api/rooms/:roomId/leave` (the stream `LEAVE_ROOM` command) during a match.
- **The seat is marked `left` for good.** The reassumption token is revoked, the player gets `MATCH_LEFT`, and their socket closes with `4002`. There's no way back in: the token gets a 401, the API refuses a ticket, and `joinRoom` refuses them.
- **The others** get `PLAYER_LEFT {reason: "voluntary" | "disconnect"}`.
- **The game** gets `onPlayerConnectionChange(state, id, "left")` and decides what it means. The example game forfeits.
- **If everyone has left,** the match is ended.

### 3.8 Worker crash and restart (`WorkerHealthMonitor`)
1. The worker saves a snapshot to `GameRooms:{roomId}` after every change (tick games at most once a second).
2. Three seconds without heartbeats marks the worker **down**. Its players get `LOADING`, and actions are refused with `WORKER_UNAVAILABLE`, so the SDK retries them.
3. PM2 restarts the worker, which sends `WORKER_READY`. Main sends `ASSIGN_ROOM {restore: true}` for each of that worker's running rooms, and the worker rebuilds them from their snapshots.
4. Main resends any connection changes lost while the worker was down (for example, someone left). Then players get `LOADED` and a `MATCH_STATE_UPDATE` with `snapshot: true`.
5. A worker not back within 30s, a room with no snapshot, or a room restored more than twice ends that match with `server_error`.
6. A graceful shutdown (SIGTERM) keeps the snapshots. Only a real match end deletes them.

### 3.9 Room commands (kick / leave / delete)
- **Kick:** host only, waiting room. Everyone (including the kicked player) gets `ROOM_PLAYER_KICKED`, and the kicked player's socket closes with `4003`.
- **Leave:** in a waiting or ended room the player is removed, the others get `ROOM_PLAYER_LEFT`, and the socket closes with `4002`. **If the host leaves, the room is closed.** During a match, see 3.7.
- **Delete:** host only, waiting or ended room. Everyone gets `ROOM_CLOSED`, sockets close with `4004`, and the room is marked `CLOSED` in Redis before it's removed.

---

## 3.10 Errors and logging

**One error catalog.** Every error of the game-server, the workers, the api room commands and the redis repos they use is defined in **`packages/errors/errorCatalog.js`**. Each entry has a code, a name, the http status, and a description of what happened and what to check.

| Range | Area |
|---|---|
| `E1xxx` | connection & websocket messages |
| `E2xxx` | rooms |
| `E3xxx` | matches & actions |
| `E4xxx` | game workers & the main↔worker bus |
| `E5xxx` | room commands (api → stream → game-server) |
| `E6xxx` | games, plugins & catalog |
| `E7xxx` | redis / data layer |
| `E8xxx` | webrtc transport |
| `E9001` | anything not in the catalog |

- **How errors are thrown:** code throws `new AppError(Errors.ROOM_NOT_FOUND, { roomId })`. The error's `message` is just the code (`E2001`), and `details` holds the context for the logs.
- **Only codes leave a process.** WebSocket `ERROR {code}`, `ACTION_RESULT.errorCode`, api responses `{code, requestId}`, bus `NACK {code}`, stream results `{code}`, and the `X-Error-Code` header on a refused upgrade. The one exception is `E3007`, which also carries the game's own `reason` text.
- **Looking a code up:** `pnpm error E2001` prints what it means, `pnpm error` lists every code, and `pnpm error snapshot` searches the descriptions.
- **Adding an error:** add an entry with the next free code of its range. Never reuse or renumber a code. Duplicate codes stop the process at startup.

**Logging (Pino)** lives in `packages/observability/logger.js`. Every module has its own logger: `getLogger("bus")`, `getLogger("reconnect")`, and so on.

It's controlled by **`packages/config/logging.json`** (or the file in `LOG_CONFIG`):
```json
{ "level": "info", "pretty": true, "modules": { "bus": "debug", "reconnect": "trace" } }
```
- **Levels:** `trace | debug | info | warn | error | fatal | silent`. `modules` overrides the level per module; the list of module names is in the file's `_modules`.
- **Live changes:** saving the file changes the levels of every running process within about a second. No restart needed.
- **Env overrides:** `LOG_LEVEL` and `LOG_PRETTY` override the file until restart.
- **Output format:** `pretty: true` prints one readable line per log (`service [module] message {context}`). `pretty: false` prints one JSON object per line, for Loki or Grafana later.
- **How much of an error is logged:**
  - At `info`/`warn`, an error log shows the **code + details** only.
  - With the module at `debug` or `trace`, it also shows the error **name, catalog description, cause and stack**.
- **Which modules are worth switching on:**
  - `messages` — every incoming command.
  - `bus` (`trace`) — every bus message.
  - `worker` — every applied or rejected action.
  - `reconnect` — every ghost transition.
  - `commands` / `api-commands` — every stream command.
  - `dispatcher` (`trace`) — every outgoing message.

---

## 3.11 Transport: WebSocket or WebRTC

`packages/config/transport.json` (`mode`, or the `TRANSPORT_MODE` env var) picks the protocol for game data. The full guide, with setup steps, the signaling sequence, the client code and production steps, is in **`docs/WEBRTC_TRANSPORT.md`** (also the appendix of `docs/Game_Server_Setup_and_WebRTC.docx`). Choosing a mode per kind of game: `docs/SETUP.md` 9.

- **`websocket`** (the default) sends everything over the WebSocket. RTC offers are refused with `E8001`, and the native library is never loaded.
- **`webrtc`** keeps the WebSocket for control and reliable messages, and adds an unordered, no-retransmit DataChannel. Players negotiate it over their authenticated socket (`RTC_OFFER` → `RTC_ANSWER` / `RTC_ICE_CANDIDATE` → `RTC_READY`).
  - `webrtc.fastMessages` (default `MATCH_STATE_UPDATE`) go out over the channel.
  - `webrtc.inboundMessages` (default `SEND_ACTION`) are accepted over it. They run through the normal `HandleMessage` checks and share the same per-player ordering as the socket.
- **Reliable tail:** when no newer `MATCH_STATE_UPDATE` follows a channel one within `webrtc.reliableTailMs` (250 ms), the last one is sent again over the WebSocket. A lost final update of a turn game would otherwise freeze the board. Tick games always send something newer first, so it does not fire for them. Clients drop the copy by its sequence. `/health` counts these as `tailOut`.
- **Fallback:** a timeout, a failed ICE connection or a closed channel sends `RTC_FALLBACK {code}`, and everything continues over the WebSocket.
- **Live switching:** the file is watched, so a change applies to new offers within about a second. Channels that are already open keep running.
- **Code:** all of it lives in `apps/game-server/src/transports/`. The existing pipeline only has three optional hooks: `MessageDispatcher` fastPath, `HandleMessage` extraCommands, and `ConnectionManager` onSocketClosed.
- **Library:** `node-datachannel` is an optional dependency.
- **Client:** `apps/shell/src/socket/rtcTransport.js`, used by `SocketManager` (`webrtc: true` by default, so the server's `mode` decides). It offers after `HANDSHAKE_COMPLETE`, stays off for the socket on `E8001`/`E8002`, and renegotiates after a fallback (1s, 5s, 15s) or when the page becomes visible again. `SocketManager.send(msg)` routes `SEND_ACTION` over the channel when it is up.
  - Only one `SEND_ACTION` is in flight on the channel at a time, resent every 150 ms until its `ACTION_RESULT` arrives (after 5 resends it goes over the WebSocket). This is required because the worker drops any sequence ≤ the last applied one (`E3005`): on an unordered channel a later action overtaking an earlier one would make the earlier one get lost. The `E3005` answer to its own resend is swallowed.
  - `MATCH_STATE_UPDATE`s older than the last applied one are dropped (`snapshot: true` always applies). Updates of a match whose `MATCH_JOINED` (WebSocket) has not arrived yet are held until it does (max 1s).
  - Actions not settled when the socket closes are sent again on the next socket.
- **Try it:** `pnpm demo:rtc` opens a two-client browser demo with a mode switch, simulated packet loss and a channel kill button. `pnpm test:rtc` runs the headless end-to-end test. See `test/README.md`.
- **Debugging:**
  - log modules `rtc` and `transport`;
  - codes `E8001`–`E8010`;
  - `/health` → `transport` (mode, openChannels, offers, opened, fallbacks, fastOut/fastIn/fallbackOut).

---

## 3.12 Async (turn-by-turn) matches

Async games (manifest `executionModel: "async"`) run their rules on the game-server like every other game, but a match lasts hours or days, so it lives in **postgres, owned by the api**. The game-server keeps nothing between commands.

```
shell-async ──REST──▶ apps/api (AsyncGameService)
                        1. login, game type + player count (games table), friends only
                        2. loads the match (async_matches)
                        3. XADD gs:async {command, userId, payload: {match, move, ...}}
                                              │  consumer group async-workers
                                              ▼
                      game worker (any machine): StreamCommandConsumer -> AsyncCommandHandler
                        -> AsyncMoveProcessor + the game's plugin:
                           turn / version / payload checks, applyAction, checkWinCondition,
                           getCurrentTurn (or seat order), getPlayerView
                        <- result (fields to write, the player's view) on the api's reply stream
                        4. UPDATE ... WHERE version = <the version the worker computed from>
                           (+ the move log), in one transaction; 0 rows -> STALE_STATE
                        5. match.completed when it ended (after the commit)
shell-async ◀──────── the match with the player's view
```

| Command (`gs:async`) | Payload | Answer |
|---|---|---|
| `ASYNC_CREATE_MATCH` | `{gameId, playerIds, settings?}` | `{gameVersion, state, currentTurnUserId, view}` |
| `ASYNC_APPLY_MOVE` | `{match, move, expectedVersion}` | `{fields, events, result, view}` |
| `ASYNC_RESIGN` | `{match}` | `{fields \| null, result, view}` (the game's `onPlayerConnectionChange(..., "left")`, then its win check; else the last player standing wins) |
| `ASYNC_VIEW` | `{match}` | `{view}` |
| `ASYNC_TIMEOUT` | `{match, now}` (from the api's turn sweep, userId `system`) | `{fields \| null, result, action, timeout}` |

- **Game code runs in the workers only**, like realtime games: they read `gs:async` (consumer group `async-workers`, one consumer per worker `<machine>:<worker>`, stalled entries claimed after 30s).
- **Pinned version:** a match stays on the game version it was created with (`async_matches.game_version`, migration 016).
- **Retries are safe:** the worker's step is pure and the api saves only with the version check, so a command that timed out (`REQUEST_TIMEOUT`, nothing saved) is simply sent again.
- **Errors:** `E3011` over, `E3012` stale, `E3013` not your turn, `E3014` not a player, `E3006`/`E3007` bad or illegal move (with the game's reason), `E6013` not an async game (`E6014`: a room for an async game). The api turns them into the SDK codes (`INVALID_MOVE`, `STALE_STATE`, `NOT_YOUR_TURN`, `MATCH_NOT_FOUND`, ...).
- **Clients send moves only.** `nextState` / `initialState` are gone from the async SDK; `createGame(opponentIds, settings?)`.
- Example game: `games/async-tic-tac-toe` (its gameId must also be in the `games` table with `game_type = 'async'`).
- **Turn clock** (manifest `asyncConfig`): every 5 minutes one api instance (redis lock `async:turn-sweep:lock`, `AsyncTurnSweeper`) sends matches idle for over an hour as `ASYNC_TIMEOUT {match, now}`. The worker answers with the game's `abandonmentAction` once `turnTimeoutHours` passed since the last change: `forfeit` (the player on turn resigns, through the game's resign handling), `draw` (completed, no winners), or nothing (`notify_only`). The api saves it with the same version check as a move, so a player who moves meanwhile wins, and remembers each game's clock to skip matches that can't be due yet.
- Not built yet: telling players it is their turn (`notify_only`, `async/TurnNotifier.js` is empty); there is no notification channel.

---

## 3.13 Turn clock (sync_state games)

A `sync_state` game whose manifest has `turnConfig` and whose plugin has `getCurrentTurn(state)` gets a clock in the worker (`turn/TurnTimer.js`, `RoomRuntime.turnTimeout`, `GameWorker`). Every committed state change starts it again for whoever is on turn; after `turnTimeOutSeconds`:

| `turnTimeOutAction` | What happens |
|---|---|
| `skip` | the game's `onTurnTimeout(state, playerId, "skip", warnings)` (eg. tic-tac-toe passes the turn) |
| `forefit` (schema spelling) | the player is out: `onPlayerConnectionChange(state, playerId, "left")`, their later actions are refused (`E3004`); a win ends the match as `forfeit` |
| `afk_warning` | `onTurnTimeout(..., "afk_warning", warnings)`; after `afkWarningBeforeForeFit` (default 2) missed turns in a row, a forfeit. Playing resets the count |

- A timeout that changes the state is published like a move, with `TURN_TIMEOUT {playerId, action, warnings}` first in its events. One that changes nothing restarts the clock for the same player.
- The game decides what a timeout means; without `onTurnTimeout`, `skip` / `afk_warning` change nothing.
- After a worker restart the clock starts fresh (the downtime is not charged to the player). A soft ghost does not pause it.

---

## 4. Files

`N` = new file, `R` = rewritten or filled in (was empty or broken), `M` = modified.

### 4.1 `apps/game-server`
| File | | Handles |
|---|---|---|
| `src/index.js` | R | Main process entry: HTTP server with `/health` (shows worker status), WS server, graceful shutdown. |
| `src/bootstrap.js` | R | Wires every main-process object. Only Redis, no Postgres. |
| `ecosystem.config.cjs` | N | PM2: `game-server-main` plus `game-worker-0..N-1`, fork mode. |
| `package.json` | M | Scripts `start`, `build:catalog`, `worker`, `pm2:start`. Workspace dependencies. |
| **socket/** | | |
| `socket/WebSocketServer.js` | R | Creates the `ws` server (noServer) and routes upgrades and connections. |
| `utils/upgradeHandler.js` | R | `/ws` path check, `?token=` ticket or `?resume=` reassumption token (both single use), `401` on failure. |
| `socket/messageHandlers/wsCommands.js` | N | **Allowlist** of WebSocket commands with allowed phases and host-only flag. |
| `socket/messageHandlers/HandleMessage.js` | R | 10KB limit, allowlist, shared Zod check, phase/host checks, worker-available check, routing. Messages from one socket are handled in order. |
| `socket/MessageDispatcher.js` | N | `sendTo(userId)` and `broadcast(userIds)` as `{type, data}`. |
| `socket/HeartbeatManager.js` | R | Pings every 5s. A missed pong goes to a soft ghost (match) or closes the socket (waiting). |
| **session/** | | |
| `session/connectionManager.js` | R | Join, token, registration, events, close handling, `closeUserSocket`. |
| `session/ConnectionRegistry.js` | M | `userId → ws`. Delete only if that socket is still the current one. `getAllSocketConnections`. |
| `session/ReconnectionManager.js` | R | Ghost state machine, reassumption tokens, `markLeft`, snapshots on reconnect, `forgetRoom`. |
| `session/connectionTimings.js` | N | Heartbeat 5s, probe 1.5s, soft 9s, hard 30s, token TTL 5h. |
| **rooms/** | | |
| `rooms/RoomState.js` | M | `Room`: phases `waiting/PLAYING/ENDED/CLOSED`, `startMatch`, left players can't rejoin, `markAsLeft`, `gameVersion`. |
| `rooms/RoomdbHandler.js` | M | In-memory room store (import fix). |
| `rooms/RoomManager.js` | R | The only access to rooms. Every change is also written to Redis for the API. Create (with player limits), join, leave, kick, start/revert/end match, player status, delete (marks `CLOSED`), `listRooms`. |
| `rooms/MatchService.js` | N | `START_MATCH`: freeze, then `ASSIGN_ROOM`, then `MATCH_JOINED` and initial state. Reverts on failure. |
| **commands/** (API → game-server) | | |
| `commands/streamCommands.js` | N | **Allowlist** of stream commands: scope (any machine or room's machine), phases, host-only, Zod schema. |
| `commands/RoomCommandHandler.js` | N | Runs `CREATE_ROOM`, `LEAVE_ROOM`, `KICK_PLAYER`, `DELETE_ROOM`. Returns error codes as `CommandError`. |
| `commands/StreamCommandConsumer.js` | N | Consumer-group read loop. Result, reply and ack in one `MULTI`. Pending commands run on restart; duplicates answered from the saved result. |
| **bus/** (main ↔ worker) | | |
| `bus/BusClient.js` | N | Redis pub/sub wrapper: `publish`, `request` (ACK/NACK, 3s timeout), `on`. Incoming messages handled in order per room. |
| `bus/busSchema.js` | N | Message kinds, envelope schema, `ASSIGN_ROOM`/`ACTION`/`PLAYER_STATUS` payload schemas. |
| `bus/channels.js` | N | `bus:{machine}:worker:{id}:in`, `bus:{machine}:main:in`. |
| **workers/** | | |
| `workers/workerMain.js` | N | Worker process entry (PM2). Redis clients, catalog, loader, snapshot repo. |
| `workers/GameWorker.js` | N | Worker handlers: assign/restore, action, player status, snapshot, end. Tick loop with budget warnings, heartbeats, snapshot saving. |
| `workers/RoomRuntime.js` | N | One room's game: state, `stateVersion`, sequence dedupe, player status, `toSnapshot`/restore. |
| `workers/WorkerRouter.js` | N | Main → worker: `assignRoom(restore?)`, `forwardAction`, `playerStatus`, `getSnapshot`, `endRoom`. |
| `workers/WorkerResultReceiver.js` | N | Worker → main: `ACTION_RESULT`, `ROOM_EVENTS` (per-player views), `MATCH_ENDED`. |
| `workers/WorkerHealthMonitor.js` | R | Heartbeats and down detection, `LOADING`/`LOADED`, room restore, status resend, `server_error` endings. |
| `transports/index.js` | N | `createRealtimeTransport`: transport config + RtcManager + FastPath. |
| `transports/transportConfig.js` | N | Reads and watches `packages/config/transport.json` (mode, webrtc settings). |
| `transports/webrtc/RtcManager.js` | N | One WebRTC peer per player socket: answer, ICE, DataChannel, timeout, fallback, stats. |
| `transports/webrtc/FastPath.js` | N | Sends the listed message types over the open DataChannel, otherwise lets the WebSocket send them. |
| `transports/webrtc/rtcCommands.js` | N | `RTC_OFFER` / `RTC_ICE_CANDIDATE` / `RTC_CLOSE` with their own Zod schemas. |
| `workers/workerTimings.js` | N | Check 1s, down after 3s, recovery timeout 30s, max 2 restores per room. |
| **plugins/ and catalog** | | |
| `plugins/GameLoader.js` | N | Loads `games/<folder>/<version>/server/index.js` once per version and wraps its `actionSchema`. |
| `plugins/PluginValidator.js` | R | Checks the plugin against the contract and manifest (methods, execution model, `onTick`, `actionSchema`). |
| `gameCatalogScripts/buildCatalog.js` | R | Validates manifests with Zod, handles version folders, relative server entry paths. |
| `gameCatalogScripts/catalogUtils.js` | M | `GAMES_DIR`, `CATALOG_FILE`, `loadCatalog`. |
| `gameCatalogScripts/ManifestSchema.js` | M | `leaderboardTypes` is now an array. |
| `games/tic-tac-toe/1.0.0/*` | N | Example game (reference plugin). Forfeits when a player leaves. |

### 4.2 `apps/api`
| File | | Handles |
|---|---|---|
| `src/services/GameServerCommandClient.js` | N | Sends stream commands: routing by room machine, 5s wait then deferred, reply reader, `getResult`, idempotency. |
| `src/routes/rooms.js` | N | `POST /api/rooms`, `POST /:roomId/ticket`, `/leave`, `/kick`, `DELETE /:roomId`, `GET /api/commands/:requestId`. Error-code → HTTP status map. |
| `src/bootStrap.js`, `src/router.js` | M | Wire and mount the above. |
| `src/services/InviteService.js` | M | Reads the room shape the game-server writes (`players`, `maxPlayer`, `phase`). |

### 4.3 `packages/*`
| File | | Handles |
|---|---|---|
| `errors/errorCatalog.js` | N | **The error catalog**: every error code with name, http status and description. |
| `errors/AppError.js`, `errors/index.js` | N | `AppError` (message = code), `toAppError`, `describeError`, `statusOf`. |
| `errors/explain.js` | N | `pnpm error <code>` CLI. |
| `observability/logger.js`, `observability/index.js` | R | Pino loggers per module, `logging.json` control with live reload, error serializer (code, or everything at debug). |
| `config/transport.json` | N | **The protocol switch**: `websocket` or `webrtc`, plus the webrtc settings. |
| `config/logging.json` | N | **The logging switch**: global level, per module levels, pretty/json. |
| `data/redis/gameCommandStreams.js` | N | Stream and key names shared by the API and game-server, limits, `fieldsToObject`. |
| `data/dbAcessScripts/redisClient.js` | N | `createRedisClient(url, name)` with error logging. |
| `data/redis/RedisGameStateRepo.js` | M | Fixed `getGameState` (read the wrong key). Added `clearGameState`. |
| `data/redis/RedisRecconectToken.js` | M | Missing `await` fixed. Added `revokeToken`. |
| `data/redis/RedisWsTokenVerifierRepo.js` | M | `JSON.parse` bug fixed. |
| `game-plugin-sdk/GamePluginContract.js`, `PluginErrors.js` | R | Plugin base class and `InvalidActionError` (from doc 04). |
| `config/env.js` | M | `BUS_REDIS_URL`. |
| `shared/package.json` | M | Declares its `zod` dependency (it couldn't load in Node without it). |

---

## 5. Reference

### 5.1 Client → game-server (WebSocket, envelope `{type, sequence, timestamp, data}`)
| Command | Phase | Who | Notes |
|---|---|---|---|
| `SEND_ACTION` | PLAYING | any player | `data {actionId, sequence, payload}`, sequence increases per player |
| `START_MATCH` | waiting | host | |
| `LEAVE_MATCH` | PLAYING | any player | seat → left, no reconnect |
| `GET_MATCH` | PLAYING | any player | full state resync |

### 5.2 Game-server → client (`{type, data}`)
- **Handshake:** `HANDSHAKE_COMPLETE`, `ROOM_JOINED`.
- **Match:** `MATCH_JOINED`, `MATCH_STATE_UPDATE`, `ACTION_RESULT`, `MATCH_ENDED`, `MATCH_LEFT`.
- **Other players:** `PLAYER_CONNECTION_LOST`, `PLAYER_CONNECTION_RESTORED`, `PLAYER_LEFT`.
- **Room:** `ROOM_PLAYER_KICKED`, `ROOM_PLAYER_LEFT`, `ROOM_CLOSED`.
- **Worker restart:** `LOADING`, `LOADED`.
- **Errors:** `ERROR {code, message}`.

`MATCH_STATE_UPDATE` = `{matchId, sequence (= stateVersion), gameState (player's view), events, snapshot?, timestamp}`.

### 5.3 Error codes
All codes live in `packages/errors/errorCatalog.js` (`pnpm error` lists them). The ones clients meet most:

| Where | Codes |
|---|---|
| `ERROR` (socket) | `E1009` too large, `E1010` bad json, `E1011` not a ws command, `E1012` schema, `E2005` not host, `E2006` wrong phase, `E2001`/`E2002`/`E2003`/`E2004` join refused, `E3001` match start failed, `E3010` snapshot unavailable |
| `ACTION_RESULT.errorCode` | `E3002` worker down (retry), `E3003` not in match, `E3004` left, `E3005` duplicate, `E3006` payload schema, `E3007` game rule (+ `reason`), `E3008` not running, `E3009` game crashed, `E2006` wrong phase |
| API (`{code, requestId?}`) | `E5008` 400, `E2010` 400, `E2005` 403, `E2001`/`E2008`/`E5006` 404, `E2006`/`E2002`/`E2003`/`E2004`/`E2009` 409, `E6001`/`E2013` 422, `E2016` 503, `E9001` 500 |
| WS upgrade `401` (`X-Error-Code`) | `E1001`–`E1005` |

### 5.4 WebSocket close codes
`4001` replaced by a newer socket · `4002` left (room or match) · `4003` kicked · `4004` room closed · `1011` join failed.

### 5.5 Redis keys
| Key | Written by | TTL |
|---|---|---|
| `RoomManager:{roomId}` | game-server `RoomManager` (the API reads it) | 24h, 5min after delete |
| `wsAuthToken:{token}` | API (ticket) | 20s, single use |
| `Gamesession:{token}` | game-server (reassumption token) | 5h, single use |
| `GameRooms:{roomId}` | worker (snapshot) | 24h, removed at match end |
| `gs:commands`, `gs:commands:{machineId}` | API | stream, ~10k entries |
| `gs:replies:{apiInstance}` | game-server | stream, 1h after last reply |
| `gs:result:{requestId}` | API (pending), game-server (done) | 120s |
| `bus:{machine}:worker:{id}:in`, `bus:{machine}:main:in` | pub/sub channels | none |

### 5.6 Configuration
| Env var | Used by | Default |
|---|---|---|
| `REDIS_URL` | all | from `packages/config/.env` |
| `BUS_REDIS_URL` | game-server | `REDIS_URL` |
| `MACHINE_ID` | game-server main and workers | `local` |
| `WORKER_ID` | worker (set by PM2) | required |
| `GAME_WORKERS` | ecosystem | `1` |
| `GAME_SERVER_PORT` | main | `3001` |
| `PUBLIC_WS_URL` | main (stored on rooms, sent in tickets) | `ws://localhost:{port}` |
| `GAMES_DIR`, `CATALOG_FILE` | catalog, loader | `apps/game-server/games`, `src/generated/catalog.json` |
| `LOG_CONFIG` | all | `packages/config/logging.json` |
| `LOG_LEVEL`, `LOG_PRETTY` | all | from the logging file |

Timings live in `session/connectionTimings.js` and `workers/workerTimings.js`. The API's 5s wait is `DEFAULT_REPLY_WAIT_MS` in `GameServerCommandClient.js`.

### 5.7 Running it locally
Full steps in `docs/SETUP.md`. Short version:
```bash
docker run -d --name gp-redis --restart unless-stopped -p 127.0.0.1:6379:6379 redis:7   # or your redis-stack container
pnpm dlx supabase start -x realtime,storage-api,imgproxy,studio,edge-runtime,logflare,vector,supavisor,mailpit,postgres-meta
pnpm install
cd apps/game-server && pnpm build:catalog
WORKER_ID=worker-0 node src/workers/workerMain.js               # terminal 1
node src/index.js                                               # terminal 2 (ws on :3001)
cd apps/api && node src/index.js                                # terminal 3, with the local Supabase env vars (SETUP.md 5)
node test/fullstack-smoke.mjs                                   # verify: one match with two players on the shell SDK
```

---

## 6. Built vs planned

**Built:** WS connection path · ticket and resume auth · room manager with Redis write-through · main↔worker Redis pub/sub bus · worker process + game loader + catalog · matches (start, actions, per-player views, win/draw/forfeit, tick games) · WebSocket command allowlist · API↔game-server Redis Streams (create/leave/kick/delete, deferred results, idempotency, crash safety) · heartbeat + soft/hard ghost + reconnect · leaving a match · worker crash recovery (snapshots, restore, `LOADING`/`LOADED`) · central error catalog (codes only to clients) · Pino logging with a live on/off switch file · switchable WebRTC DataChannel transport (server + shell client) · multiplayer `session.events` + `match.completed` for the analytics / anomaly workers (`events/MatchEventReporter.js`) · `XAUTOCLAIM` of shared-stream commands left pending by a machine that stopped (idle 30s, checked every 10s). · async (turn-by-turn) game logic in the game workers over `gs:async`, the api keeping the matches in postgres (3.12) · turn clock for sync_state games (3.13).

**Planned / not built yet**
- Commands on a dead machine's own stream (`gs:commands:{machineId}`) stay pending: the rooms they are about died with it.
- More than one worker: room placement (`RoomScheduler`/`HandleWorker.assignWorker`), load-based assignment, and room migration on tick-budget overruns.
- Host hand-over when the host leaves a waiting room (right now the room closes).
- Game-server side matchmaking (`matchmaking/*` is empty): public matchmaking is built in the api instead (a queue per game, `/api/matchmaking`, docs/SHELL_HOST.md).
- Main-process restart recovery: rooms, ghost timers and tokens are in main's memory.
- Isolating game code (`isolated-vm` or per-game workers) before third-party games.
- The rest of the api (`InviteService`, `CircleService`, `UserService`, `EnergyService`, users route, `bootStrap.js`) and the postgres repos still use their own errors / `console` - move them to the catalog and logger next.
- Metrics (Prometheus, `observability/metrics.js`), shipping logs to Loki, rate limiting.
- The shell host (`apps/shell/host.html`, `docs/SHELL_HOST.md`) runs games in an iframe through ConsoleSDK. The lobby, matchmaking, ads, purchases and invites commands are answered `UNKNOWN_COMMAND` (no api for them yet), and its server side still lives in the Vite dev server.
- A per-game transport setting. The mode is per game-server process today (`docs/SETUP.md` 9).
- Tests for worker crash recovery, main restart and multiple workers (they need process control). Everything else has a test suite: `pnpm test` (unit + transport) and `pnpm test:stack` (full stack); see `test/README.md`.

---

## 7. Assumptions made

1. **"Game backend loaded by the worker" means the game's server-side logic only** (plugin plus `actionSchema`). Game REST/DB routes stay in the API (`/game/:gameId/...`, not built).
2. **The game's payload schema is checked in the worker**, not in main, so no game code runs in the process that holds every socket.
3. **All games run in the worker** (per `newInfra.txt`, which overrides docs 01/05). V1 uses one worker, and every room is assigned to `worker-0`.
4. **`START_MATCH`, `LEAVE_MATCH` and `GET_MATCH` travel over the WebSocket**, following the shell's handler plan. `newInfra.txt` only names `SEND_ACTION`.
5. **The reassumption token is an opaque random string, not a JWT.** Redis already makes it single use, and `WS_AUTH_RECONNECT_SECRET` was never configured. It's issued by the game-server, lasts 5h, and a new one replaces the old on every connection.
6. **Messages use the shell's `{type, data}` format.** The shared schema's `sequence` field in `MATCH_STATE_UPDATE` carries the `stateVersion`.
7. **Redis has two roles** (`REDIS_URL` shared, `BUS_REDIS_URL` machine-local), the same instance in V1.
8. **Timings:** heartbeat 5s, probe 1.5s, soft ghost 9s (the 8–10s in `newInfra.txt`), AFK 30s, worker down after 3s, recovery 30s, max 2 restores per room, API wait 5s.
9. **Sequence numbers start at 0 and increase per player.** A number at or below the last one is a duplicate, including numbers of rejected actions.
10. **Leaving (or AFK) means the game decides.** It's told `left` through `onPlayerConnectionChange`. The example game forfeits. When everyone has left, the match ends.
11. **When the host leaves a waiting room, the room closes.** Delete is allowed in waiting or ended rooms, and kick only while waiting.
12. **An `Idempotency-Key` is scoped per user** (hashed with `userId`). Room creation can run on any machine, and every other command goes to the room's machine.
13. **Player limits:** `settings.maxPlayer`/`minPlayer` must stay within the manifest's limits.
14. **Room codes keep the original 36-character alphabet.** Doc 07 asked for 31 characters without confusable ones; not changed.
15. **Error codes are `E` plus 4 digits**, grouped by area. Clients get only the code; the logs get the code plus context, and the description and stack when debug is on.
16. **Logging is controlled by one tracked file**, `packages/config/logging.json`, read live, with per-module levels. Pino was chosen because the architecture doc already names it (Pino → Loki).

---

## 8. Things to know

- **Clients only see error codes.** Messages that used to carry text (`INVALID_MESSAGE: …`, `START_MATCH_FAILED: …`) now carry only `{code}`. The shell and SDK should map codes to user-facing text themselves.
- **An invalid `SEND_ACTION` that has a numeric `sequence` is answered as `ACTION_RESULT`** with the code, so the SDK can match it to the action it sent. Without a sequence it's answered as `ERROR`.
- **`logging.json` is tracked.** Remember to set it back to `info` before committing after a debugging session, or use `LOG_CONFIG` with a private copy.
- **The api's `index.js` used to print its whole config at startup, secrets included** (`console.log(config)`). It now logs only which settings are present.
- **Secrets in git:** `packages/config/.env` (with the Supabase service key) is committed and pushed. Rotate the key and untrack the file.
- **Main-process restart loses rooms.** Rooms, ghost timers and reconnect tokens live in memory. Redis still has copies, but they aren't reloaded.
- **One socket per user.** A second connection closes the first (`4001`), even in a different room.
- **`snapshot: true` means replace your state.** After a worker restart the state can be *older* than the last update a client saw (the snapshot write isn't awaited), so the client must accept that version and continue from it. A move made just before a crash can be lost; the SDK retries it with the same sequence number and it's applied.
- **The game isn't told about a soft ghost** (by design), so a turn timer keeps running for those 8–10s.
- **`MATCH_JOINED` has no player profiles**, which the shared schema expects. The game-server has no profile data.
- **Deleted rooms** stay in Redis as `CLOSED` for 5 minutes (`RedisRoomManager.delRoom` only sets an expiry).
- **Game code runs with full Node access in the worker** (env, filesystem, network). That's fine for first-party games; it needs isolating before third-party ones. A game stuck in an infinite loop freezes its worker: the worker is then marked down and PM2 restarts it, and that room ends after 2 restores.
- **Not run for real:**
  - PM2 (not installed). The worker was started directly with the same environment variables.
  - The API's real startup (needs Supabase/Postgres). The API routes were tested with stub auth.
- **Build the catalog before starting.** `src/generated/catalog.json` is gitignored, and the worker and main refuse to start without it.
- **Redis exposure:** the dev Redis container is published on `0.0.0.0:6379`. Bind it to `127.0.0.1`.
- `pnpm-lock.yaml` is listed in `.gitignore` but is tracked. It's committed whenever dependencies change.
- **Tests:** everything was verified with scratch scripts against the Docker Redis and real worker processes, not tests in the repo. Covered: connection path, bus, worker process, matches, tick games, game crashes, stream commands, ghosts, leave, worker crash recovery.

---

## 9. Commits on this branch

| Commit | Content |
|---|---|
| `14b504f` | Connection path, Redis room write-through |
| `d9750e1` | Redis pub/sub bus, worker process, game loader, catalog |
| `d1e9cde` | Matches on the worker, actions, WebSocket command allowlist, example game |
| `ddd8e8f` | API ↔ game-server Redis Streams room commands |
| `48ff38f` | Heartbeat, soft/hard ghost, reconnect, leaving a match |
| `fc1e6f3` | Worker crash recovery (snapshots, restore) + this document |
| `49cb0a3` | Central error catalog + Pino logging with the live switch file |
| `0c1cded` | API graceful shutdown; stop logging secrets in dev auth |
| `bd9c5fe` | Switchable WebRTC DataChannel transport |
| `6bdb9f7` | Setup + WebRTC guide (`docs/Game_Server_Setup_and_WebRTC.docx`) |
| `4774438` | Shell client side of the WebRTC transport (`apps/shell/src/socket/rtcTransport.js`) |
| `4297ea3` | Reliable tail: a lost final state update is sent again over the WebSocket |
| `253f9de` | `test/`: two-client browser demo, headless transport test |
| `f4f76a2` | `docs/SETUP.md`, `test/fullstack-smoke.mjs`, updated guide (docx) |
| `42bce80` | Test suite: `pnpm test` (unit + transport), `pnpm test:stack` (full stack) |
| `58cd815` | `apps/flappy-duel/`: example real-time game (backend plugin + frontend); `ROOM_PLAYER_JOINED`; the catalog follows symlinked game folders |
| `bd1e799` | Room-scoped delivery in `MessageDispatcher`; per-player WebRTC switch in the SDK (`setWebrtc`) and in Flappy Duel |
| `2c9aede` | STUN/TURN guide, coturn verified, ICE config; the SDK stops reconnect loops |
| *(this)* | Shell host: games in an iframe through ConsoleSDK (`apps/shell/src/host`), `serverSchemas.js`, Flappy Duel moved into the iframe |
# Local runtime seam

The developer kit injects a memory bus, room/ticket/reconnect/snapshot stores and local API services into the same `createGameServer` and `createWorker` factories. Production retains its existing adapters. See [DEV_KIT.md](DEV_KIT.md) for startup, supported models, reload semantics and acceptance status.
