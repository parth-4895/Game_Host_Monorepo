# Building the platform file by file: from game-server-ws-pipeline to Chess on remote Supabase

How the project was built, in the order it should be built again: what to create or change in each file, what to run before moving on, and which document has the details. Every phase below matches real commits on this repository (`git log --reverse`), so you can open the commit and read the diff next to the guide.

Related documents (this guide points into them instead of repeating them):
- `docs/GAME_SERVER_PIPELINE.md`: the reference (every file, workflow, message, error code, Redis key).
- `docs/SETUP.md`: running everything, choosing WebSocket or WebRTC, adding games, STUN/TURN, remote Supabase (section 17).
- `docs/WEBRTC_TRANSPORT.md`: the WebRTC transport in detail.
- `docs/SHELL_HOST.md`: the shell host, games in an iframe, ConsoleSDK.
- `test/README.md`: the test suite, the demo, the headless tests.
- `apps/flappy-duel/README.md` and `apps/chess/README.md`: the two example games.
- `apps/shell/docs/0Learnings.md` and `1.HandlerPlan.md`: notes on the first (now replaced) shell command handlers.

**Contents**
1. The starting point
2. The target
3. Ground rules
4. The build order at a glance
5. Phase 1: make the WebSocket connect
6. Phase 2: the bus, the worker and the game loader
7. Phase 3: matches run on the worker
8. Phase 4: the API talks to the game-server over Redis Streams
9. Phase 5: heartbeat, ghosts, reconnecting and leaving
10. Phase 6: worker crash recovery and the pipeline document
11. Phase 7: one error catalog and switchable logging
12. Phase 8: the WebRTC transport
13. Phase 9: tests, demo and the guide
14. Phase 10: the first real game, Flappy Duel
15. Phase 11: STUN and TURN
16. Phase 12: the shell host, games in an iframe
17. Phase 13: the collaborator's track
18. Phase 14: moving to the remote Supabase
19. Phase 15: Chess, the login page, the chess schema
20. Recipe: adding the next game
21. Checklist and commands
22. Pitfalls we hit
23. Which document answers which question

---

## 1. The starting point

The work starts at `main` commit `9cb039b` ("preliminary api work done"), where the branch `game-server-ws-pipeline` was cut. What already existed, all written by the collaborator (Parth Goyal):

| Area | What was there | State |
|---|---|---|
| `apps/api` | Express API: dev login, users, energy, games, leaderboard, circles, friends, invites, scores | Works against Supabase |
| `packages/data` | Repository interfaces, Postgres repos, a few Redis repos, migrations | Migrations incomplete and broken |
| `packages/shared`, `console-sdk` | Zod schemas of every SDK command and event, ConsoleSDK for games | Finished, the contract we keep |
| `packages/game-plugin-sdk` | Plugin contract and manifest schema | Thin |
| `apps/game-server` | Rooms, sockets, hosts, runners, matchmaking, turn timers | Skeleton: many files empty or never wired |
| `apps/shell`, `apps/shell-async`, `apps/web` | React apps with the first command handlers | Old design |
| `analytics-worker`, `anomaly-worker` | Consumer skeletons | Not running |

What was missing is the point of this guide: a game-server that can actually run a match. Nothing connected a room to a running game, the WebSocket could not even be opened (see Phase 1), there was no API-to-game-server link, no recovery, no error handling, no transport choice, no real game, no tests.

> Two people work on this repository. Parth's files stay Parth's: before editing any existing file run `git log --format='%an' -- <file>`, and put new behaviour in new files or make a small additive hook and say so in the commit. Everything in this guide follows that rule. All new work goes on a feature branch, never straight on `main`.

## 2. The target

The platform today, with the processes that run:

```
 browser: shell host (iframe)  ──ConsoleSDK──  game page (chess, flappy-duel)
    │ REST (login, rooms, tickets)        │ WebSocket (+ optional WebRTC DataChannel)
    ▼                                      ▼
 api :3000 ──Redis Stream commands──▶ game-server main :3001 ◀──Redis pub/sub──▶ game worker(s)
    │                                      │ rooms, tickets, snapshots              │ runs the game plugin
    ▼                                      ▼                                        ▼
 Supabase (Auth + Postgres)            Redis (local) ◀───── streams: match.completed, session.events, game.finished
                                                               │                │
                                            analytics-worker / anomaly-worker   chess-store ──▶ chess schema (Postgres)
```

- Only **Redis** runs on the developer machine. Auth and Postgres are the hosted Supabase project (Phase 14).
- The API owns accounts, catalog, invites, async matches. The game-server owns live rooms and matches, in memory plus Redis. The worker runs the game's rules; the main process never does.
- The game is a plugin (manifest plus `server/index.js`) that the worker loads from a catalog. The game's page only talks to ConsoleSDK, never to the network.

The big picture with all flows is `docs/GAME_SERVER_PIPELINE.md` section 1 and 2. The per-machine set-up is `docs/SETUP.md` sections 1 to 8.

## 3. Ground rules

Follow these in every phase. Each one exists because skipping it cost time.

1. **Build from the inside out.** Connection first, then the worker, then the match, then the API link, then recovery, then extras. A layer is finished when a test or a script proves it, not when the file exists.
2. **One phase, one or two commits, one sentence each.** Look at the commit messages in Section 4: what changed and why, in a line. Commit only when the tests of that phase pass.
3. **Every message has a schema.** Anything that crosses a process boundary (WebSocket, bus, Redis Stream) is validated with Zod at the receiving side: size limit, allowlist of commands, then schema, then phase and host checks.
4. **Every failure has a code.** Add the error to `packages/errors/errorCatalog.js` (Phase 7) before using it. `pnpm error E3007` explains a code.
5. **Additive hooks over edits.** When a shared file has to change, add an optional argument that does nothing when absent (example: `onMatchFinished` in `GameWorker`, Phase 15).
6. **Secrets never go to git.** `packages/config/.env` and `apps/*/.env` are gitignored; `.env.example` files are committed.
7. **Write the doc with the code.** Each phase below ends with the doc section that must change. A feature without its paragraph in `docs/` is not finished.
8. **Commit messages end with the Co-Authored-By line** set by the repository's instructions.

## 4. The build order at a glance

| Phase | Commits | Goal | Done when |
|---|---|---|---|
| 1 | 14b504f | The WebSocket upgrade works and rooms are visible to the API | A client connects with a ticket and is registered |
| 2 | d9750e1 | Main and a worker process talk over Redis pub/sub; a game can be loaded | A worker starts and answers ping and heartbeat |
| 3 | d1e9cde | A started match runs on the worker, actions go through the bus | Tic-tac-toe can be played over the socket |
| 4 | ddd8e8f | The API creates rooms and runs commands via Redis Streams | `POST /api/rooms` returns a room and a ticket |
| 5 | 48ff38f | Heartbeat, soft and hard ghost, reconnect, leave | A dropped player returns, a leaver forfeits |
| 6 | fc1e6f3 | Worker crash recovery, snapshots, the pipeline document | Killing the worker does not lose the match |
| 7 | 49cb0a3, 0c1cded | Error catalog, logging, API shutdown | Every failure has a code and a log line |
| 8 | bd9c5fe, 4774438, 4297ea3, bd1e799 | WebRTC DataChannel beside the WebSocket, with fallback | Switch in a file or per player, loss tolerated |
| 9 | 253f9de, f4f76a2, 6bdb9f7, 42bce80 | Demo, unit and stack tests, setup guide | `pnpm test` and `pnpm test:stack` pass |
| 10 | 58cd815, bd1e799 | A real-time example game | Flappy Duel playable by two browsers |
| 11 | 2c9aede | STUN/TURN for real networks | `test/turn-check.mjs` passes through coturn |
| 12 | c6579d5 | Shell host: games in an iframe via ConsoleSDK | A full game inside the iframe |
| 13 | Parth, a43de19 to 246a1be | Analytics, anomaly, singleplayer, matchmaking, async games, invites, turn clock | Their own tests pass |
| 14 | (setup) | Remote Supabase, only Redis local | Migrations 001 to 016 applied remotely |
| 15 | 7ead32a | Chess, login page, `chess` schema, `chess-store` | `node test/chess-e2e.mjs` passes |

---

## 5. Phase 1: make the WebSocket connect

**Goal.** A browser can open `ws://host:3001/ws?token=<ticket>`, the server accepts it, registers the player and writes the room to Redis so the API can see it. This was broken in the skeleton (a wrong import, a missing `await`, a `JSON.parse` bug in the ticket check, a room store the API could not see).

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/data/redis/RedisWsTokenVerifierRepo.js` | Fix | One-time ticket read: fix the `JSON.parse` bug, delete the ticket after use |
| `packages/data/redis/RedisRecconectToken.js` | Fix | Missing `await`, add `revokeToken` |
| `apps/game-server/src/rooms/RoomdbHandler.js` | Fix | The in-memory room store: correct the import |
| `apps/game-server/src/rooms/RoomManager.js` | Fill in | Make every room change also write to Redis (write-through), because the API reads rooms from there |
| `apps/game-server/src/session/ConnectionRegistry.js` | Fix | `userId` to socket; delete an entry only if it is still the current socket |
| `apps/game-server/src/session/connectionManager.js` | Fill in | Join with ticket, register, close handling |
| `apps/game-server/src/utils/upgradeHandler.js` | Fill in | Check the `/ws` path, read `?token=` or `?resume=`, answer `401` on failure |
| `apps/game-server/src/socket/WebSocketServer.js` | Fill in | The `ws` server in `noServer` mode that routes upgrades and connections |
| `apps/api/src/services/InviteService.js` | Adjust | Read the room shape the game-server now writes (`players`, `maxPlayer`, `phase`) |

**Check.** Start Redis and the game-server, create a room record, open the socket with a ticket: `/health` answers and the connection appears in the registry. Nothing more is tested yet; the automated checks come in Phase 9.

**Doc.** `docs/GAME_SERVER_PIPELINE.md` section 3.2 (joining a room: ticket to WebSocket).

## 6. Phase 2: the bus, the worker and the game loader

**Goal.** Split the process in two. The **main** process owns sockets and rooms. A **worker** process runs game code. They talk over Redis pub/sub on a machine-local "bus". Games become plugins that the worker loads through a validated catalog.

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/data/dbAcessScripts/redisClient.js` | Create | `createRedisClient(url, name)` with error logging, shared by every Redis user |
| `packages/config/env.js` | Add | `BUS_REDIS_URL` (falls back to `REDIS_URL`) |
| `apps/game-server/src/bus/channels.js` | Create | Channel names `bus:{machine}:worker:{id}:in` and `bus:{machine}:main:in` |
| `apps/game-server/src/bus/busSchema.js` | Create | Message kinds, the envelope, payload schemas for `ASSIGN_ROOM`, `ACTION`, `PLAYER_STATUS` |
| `apps/game-server/src/bus/BusClient.js` | Create | `publish`, `request` with ACK/NACK and a 3 second timeout, `on`; messages handled in order per room |
| `packages/game-plugin-sdk/GamePluginContract.js`, `PluginErrors.js` | Fill in | The plugin base class (`getInitialState`, `applyAction`, `checkWinCondition`, `getPlayerView`, `onTick`, `onPlayerConnectionChange`) and `InvalidActionError` |
| `apps/game-server/src/gameCatalogScripts/ManifestSchema.js`, `buildCatalog.js`, `catalogUtils.js` | Fix and fill in | Validate manifests with Zod, handle version folders, write `src/generated/catalog.json` |
| `apps/game-server/src/plugins/PluginValidator.js` | Fill in | Check a plugin against the contract and its manifest (methods, execution model, `onTick` for real-time games, `actionSchema`) |
| `apps/game-server/src/plugins/GameLoader.js` | Create | Load `games/<folder>/<version>/server/index.js` once per version and wrap its `actionSchema` into `validatePayload` |
| `apps/game-server/src/workers/GameWorker.js` | Create | The worker's handlers; heartbeats to main |
| `apps/game-server/src/workers/workerMain.js` | Create | The worker process entry: Redis clients, catalog, loader |
| `apps/game-server/ecosystem.config.cjs`, `package.json` | Create and edit | PM2 (fork mode only: rooms are stateful) and the scripts `start`, `worker`, `build:catalog`, `pm2:start` |

**Check.** `pnpm --filter game-server build:catalog` logs `game added` for a manifest. Start a worker with `WORKER_ID=worker-0`: `worker ready`. Plugins must be pure (same input, same output, no async), so the worker can rebuild any room from a snapshot.

**Doc.** `docs/GAME_SERVER_PIPELINE.md` sections 2 and 4.1 (bus, workers, plugins). Adding a game is `docs/SETUP.md` section 10.

## 7. Phase 3: matches run on the worker

**Goal.** `START_MATCH` freezes the room, asks a worker to host it, and from then on every `SEND_ACTION` reaches the game plugin and every player gets their own view of the new state. The first reference game, tic-tac-toe, proves it.

**Work order**

| File | Do | What to write |
|---|---|---|
| `apps/game-server/games/tic-tac-toe/1.0.0/manifest.json` and `server/index.js` | Create | The reference plugin: two players, a turn clock, forfeits when a player leaves |
| `apps/game-server/src/workers/RoomRuntime.js` | Create | One room's game: state, `stateVersion`, per-player sequence dedupe, player status, `toSnapshot` and restore |
| `apps/game-server/src/workers/WorkerRouter.js` | Create | Main to worker: `assignRoom`, `forwardAction`, `playerStatus`, `getSnapshot`, `endRoom` |
| `apps/game-server/src/workers/WorkerResultReceiver.js` | Create | Worker to main: `ACTION_RESULT`, `ROOM_EVENTS` (one view per player), `MATCH_ENDED` |
| `apps/game-server/src/rooms/MatchService.js` | Create | The `START_MATCH` sequence: freeze, `ASSIGN_ROOM`, `MATCH_JOINED` with the first state; revert the room on failure |
| `apps/game-server/src/rooms/RoomState.js` | Edit | Phases `waiting`, `PLAYING`, `ENDED`, `CLOSED`; `startMatch`, `gameVersion` |
| `apps/game-server/src/socket/messageHandlers/wsCommands.js` | Create | The **allowlist** of WebSocket commands with allowed phases and host-only flags |
| `apps/game-server/src/socket/messageHandlers/HandleMessage.js` | Create | 10 KB limit, allowlist, shared Zod check, phase and host checks, worker available check, routing, strict per-socket order |
| `apps/game-server/src/socket/MessageDispatcher.js` | Create | `sendTo(userId)` and `broadcast(userIds)` as `{type, data}` |
| `apps/game-server/src/bootstrap.js`, `src/index.js` | Wire | Build every main-process object; the HTTP server with `/health` that shows the worker status |

**Check.** Start main and a worker, connect two sockets with tickets, send `START_MATCH` and a few `SEND_ACTION`s. The message order and views are written out in `docs/GAME_SERVER_PIPELINE.md` section 3.3 and 3.4.

## 8. Phase 4: the API talks to the game-server over Redis Streams

**Goal.** Room management (create, leave, kick, delete) belongs to the API so it can apply accounts, rate limits and idempotency. The API never calls the game-server directly. It writes a command to a Redis Stream and the game-server reads it with a consumer group.

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/data/redis/gameCommandStreams.js` | Create | Stream and key names shared by both sides (`gs:commands`, `gs:commands:{machineId}`, replies, results), limits and `fieldsToObject` |
| `apps/game-server/src/commands/streamCommands.js` | Create | The **allowlist** of stream commands: scope (any machine or the room's machine), allowed phases, host-only, Zod schema |
| `apps/game-server/src/commands/RoomCommandHandler.js` | Create | Runs `CREATE_ROOM`, `LEAVE_ROOM`, `KICK_PLAYER`, `DELETE_ROOM`; errors returned as codes |
| `apps/game-server/src/commands/StreamCommandConsumer.js` | Create | The consumer-group loop. Result, reply and ack in one `MULTI`; pending commands run again on restart; duplicates are answered from the saved result |
| `apps/api/src/services/GameServerCommandClient.js` | Create | Send a command, route by the room's machine, wait 5 seconds then answer `202` with a polling URL, idempotency keys |
| `apps/api/src/routes/rooms.js` | Create | `POST /api/rooms`, `/:roomId/ticket`, `/leave`, `/kick`, `DELETE /:roomId`, `GET /api/commands/:requestId` and the error-code to HTTP-status map |
| `apps/api/src/bootStrap.js`, `router.js` | Wire | Mount the new route and client |

**Check.** Log in with the dev login, `POST /api/rooms {gameId}`: a room code and a `wsAuthUrl` come back. `E6001` for an unknown game id. The flows are in `docs/GAME_SERVER_PIPELINE.md` section 3.1 and 3.9.

## 9. Phase 5: heartbeat, ghosts, reconnecting and leaving

**Goal.** Real connections drop. A player who loses the network becomes a **soft ghost** (the match waits), then a **hard ghost** after 30 seconds (the game is told), and can come back with a single-use reassumption token. Leaving is deliberate and final.

**Work order**

| File | Do | What to write |
|---|---|---|
| `apps/game-server/src/session/connectionTimings.js` | Create | Heartbeat 5 s, probe 1.5 s, soft ghost 9 s, hard ghost 30 s, token lifetime 5 h |
| `apps/game-server/src/socket/HeartbeatManager.js` | Fill in | Ping every 5 s; a missed pong is a soft ghost in a match or a closed socket while waiting |
| `apps/game-server/src/session/ReconnectionManager.js` | Fill in | The ghost state machine, tokens, `markLeft`, sending a snapshot on reconnect |
| `apps/game-server/src/session/connectionManager.js` | Edit | Close handling, `closeUserSocket`, close codes (`4001` replaced, `4002` left, `4003` kicked, `4004` room closed) |
| `apps/game-server/src/rooms/RoomState.js`, `RoomManager.js` | Edit | Left players cannot rejoin; `markAsLeft`, player status changes |
| `apps/game-server/src/workers/*` and `bus/busSchema.js` | Edit | `PLAYER_STATUS` (`hard_ghost`, `reconnected`, `left`) to the worker so the game can react (`onPlayerConnectionChange`) |
| `apps/game-server/games/tic-tac-toe/1.0.0/server/index.js` | Edit | Forfeit when a player leaves |

**Check.** Kill a client socket and reopen with `?resume=<token>`; send `LEAVE_MATCH` and watch the other player win by forfeit. Workflow details: `docs/GAME_SERVER_PIPELINE.md` sections 3.6 and 3.7.

## 10. Phase 6: worker crash recovery and the pipeline document

**Goal.** A worker restart must not lose matches. The worker saves a snapshot of every room to Redis after each change. When a restarted worker says `WORKER_READY`, main re-assigns that worker's rooms with `restore: true`.

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/data/redis/RedisGameStateRepo.js` | Fix | `getGameState` read the wrong key; add `clearGameState` |
| `apps/game-server/src/workers/workerTimings.js` | Create | Check every 1 s, down after 3 s, recovery timeout 30 s, at most 2 restores per room |
| `apps/game-server/src/workers/WorkerHealthMonitor.js` | Fill in | Heartbeats, down detection, `LOADING` and `LOADED` to the players, restore, resend lost status changes, `server_error` endings |
| `apps/game-server/src/workers/GameWorker.js`, `RoomRuntime.js` | Edit | Save snapshots (tick games at most once a second), restore from them, delete on real match end only |
| `docs/GAME_SERVER_PIPELINE.md` | Create | The reference document of the whole pipeline |

**Check.** Start a match, `kill` the worker, start it again: the players get `LOADED` and a state with `snapshot: true`. Workflow: section 3.8.

## 11. Phase 7: one error catalog and switchable logging

**Goal.** Every error in the platform has a stable code, a description and an HTTP status in one file, and every module logs through one logger whose level can change without a restart.

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/errors/errorCatalog.js` | Create | Every code with name, HTTP status and description: `E1xxx` and `E2xxx` connections and rooms, `E3xxx` matches and actions, `E4xxx` workers and the bus, `E5xxx` room commands, `E6xxx` games and catalog, `E7xxx` Redis and data, `E8xxx` WebRTC, `E9001` anything else (the list is in `docs/GAME_SERVER_PIPELINE.md` section 3.10) |
| `packages/errors/AppError.js`, `index.js` | Create | `AppError` (message is the code), `toAppError`, `describeError`, `statusOf` |
| `packages/errors/explain.js` | Create | The CLI `pnpm error E3007` (also `pnpm error` to list, `pnpm error <word>` to search) |
| `packages/observability/index.js` | Create | Pino loggers per module, read from `packages/config/logging.json`, live reload, error serializer |
| `packages/config/logging.json` | Create | The logging switch: global level, per-module levels, pretty or JSON |
| All of `apps/game-server/src/**` and `apps/api/src/**` | Edit | Replace ad hoc throws and `console.log` with `AppError(Errors.X)` and module loggers |
| `apps/api/src/index.js`, `dev/authController.js` | Edit | Graceful shutdown on SIGTERM; never log secrets in the dev auth (commit 0c1cded) |

**Check.** `pnpm error E2001` prints a description; set a module to `debug` in `logging.json` and the log changes within a second. Section 3.10 of the pipeline document lists the conventions.

## 12. Phase 8: the WebRTC transport

**Goal.** Real-time games suffer when a lost TCP packet holds everything back. Add an optional UDP-like DataChannel next to the WebSocket, switchable in one file, with automatic fallback, and per player. The WebSocket stays: it carries the handshake, commands and anything important.

**Server work order**

| File | Do | What to write |
|---|---|---|
| `packages/config/transport.json` | Create | The switch: `mode` of `websocket` or `webrtc`, plus port range, ICE servers, limits, `reliableTailMs` |
| `apps/game-server/src/transports/transportConfig.js` | Create | Reads and watches the file, applies `TRANSPORT_MODE` and `TRANSPORT_CONFIG` overrides |
| `apps/game-server/src/transports/webrtc/rtcCommands.js` | Create | `RTC_OFFER`, `RTC_ICE_CANDIDATE`, `RTC_CLOSE` with their own Zod schemas |
| `apps/game-server/src/transports/webrtc/RtcManager.js` | Create | One peer per player socket (answer, ICE, channel, timeout, fallback, stats) using `node-datachannel` |
| `apps/game-server/src/transports/webrtc/FastPath.js` | Create | Send listed message types over an open channel, otherwise the WebSocket; the **reliable tail** (a final update is resent over the WebSocket after 250 ms) |
| `apps/game-server/src/transports/index.js` | Create | `createRealtimeTransport()` |
| `apps/game-server/src/socket/MessageDispatcher.js`, `messageHandlers/HandleMessage.js`, `session/connectionManager.js` | Hook | Three optional hooks that do nothing in websocket mode (fast path, extra commands, socket closed) |
| `packages/errors/errorCatalog.js` | Add | `E8001` to `E8010` |

**Client work order**

| File | Do | What to write |
|---|---|---|
| `apps/shell/src/socket/rtcTransport.js` | Create | Offer, ICE, fallback and retry after 1, 5, 15 s, one action in flight with resend, dropping stale state updates, holding updates that overtake `MATCH_JOINED` |
| `apps/shell/src/socket/socketManager.js` | Edit | Wire `RtcTransport` in; `setWebrtc(true or false)` per player; no reconnect when the server closed the socket on purpose |
| `apps/game-server/src/socket/MessageDispatcher.js` | Edit | Route messages by room so two matches of one account never mix (commit bd1e799) |

**Check.** Flip the mode in `transport.json` and watch the log `transport config reloaded`. `node test/rtc-e2e.mjs` runs real DataChannels. Everything about the design is `docs/WEBRTC_TRANSPORT.md` (R1 to R8); which games should use it is in `docs/SETUP.md` section 9.

## 13. Phase 9: tests, demo and the guide

**Goal.** Make the pipeline safe to change. Three layers of test, plus a demo that shows the transports side by side.

**Work order**

| File | Do | What to write |
|---|---|---|
| `test/helpers/paths.mjs`, `stack.mjs` | Create | Import helpers and the stack helpers: users, login through the API, rooms, tickets, a raw WebSocket client |
| `test/unit/*.test.mjs` | Create | No infrastructure: `catalog`, `errors`, `game-runtime`, `handle-message`, `transport`, later `dispatcher` |
| `test/fixtures/games/tick-counter/` | Create | A minimal `sync_tick` game that lives outside the workspace |
| `test/stack/1-api.test.mjs` to `6-transport.test.mjs` | Create | The real services end to end, run in order |
| `test/rtc-e2e.mjs` | Create | The WebRTC transport test with real channels in both modes |
| `test/demo/server.mjs` and `public/*` | Create | The browser demo: two clients, transport switch, packet-loss slider, kill-channel button |
| `test/fullstack-smoke.mjs` | Create | One match on the full stack, printed step by step |
| `docs/SETUP.md`, `docs/WEBRTC_TRANSPORT.md`, `test/README.md` | Create | The guides |
| `docs/tools/build-guide-docx.cjs` | Create | Builds `docs/Game_Server_Setup_and_WebRTC.docx` from the markdown (the converter this guide reuses) |
| `package.json` | Edit | Scripts `test`, `test:unit`, `test:rtc`, `test:stack`, `demo:rtc` |

**Check.** `pnpm test` (unit plus the WebRTC test, no infrastructure) must pass before every commit. `pnpm test:stack` needs the running stack and the test users. Tests marked todo document known gaps without failing. The full description is `test/README.md`.

## 14. Phase 10: the first real game, Flappy Duel

**Goal.** Prove the platform with a real-time game that has its own client, and use it to find what the platform still lacks.

**Work order**

| File | Do | What to write |
|---|---|---|
| `apps/flappy-duel/backend/1.0.0/manifest.json` | Create | `sync_tick`, 30 ticks per second, 2 players |
| `apps/flappy-duel/backend/1.0.0/server/index.js`, `world.js` | Create | Physics, pipes, scoring, win rules as a pure plugin; a seeded random generator kept in the state so a restore continues the same course |
| `apps/game-server/games/flappy-duel` | Create | A **symlink** to `../../flappy-duel/backend`. The catalog follows symlinks, so a game can live in its own app |
| `apps/game-server/src/gameCatalogScripts/buildCatalog.js` | Edit | Follow symlinked folders |
| `apps/flappy-duel/test/backend.test.mjs` | Create | The rules, loaded through the catalog and a `RoomRuntime` exactly as the worker does |
| `apps/flappy-duel/README.md` | Create | How the game is built, used as the template for the next game |

Its first client was a plain page with its own small server; Phase 12 replaced it with a client that runs inside the shell.

**Check.** `pnpm --filter flappy-duel test`; two browsers play a full match.

## 15. Phase 11: STUN and TURN

**Goal.** Some networks (mobile carriers, strict firewalls) cannot connect peer to peer. Add a relay path.

**Work order**
1. Run coturn in Docker (`gp-coturn`); the exact command and its settings are in `docs/SETUP.md` section 15b.
2. Teach the client to use short-lived credentials: the TURN REST scheme, where the username is an expiry time plus the player and the credential is an HMAC of it (section 15c). Files: `apps/shell/src/socket/rtcTransport.js`, `socketManager.js`; the credentials come from the shell dev server (`/host/ice`) and later from the API (`GET /api/rtc/ice`, `apps/api/src/services/iceConfig.js`).
3. `test/turn-check.mjs`: headless Chrome, relay only, through the real transport (section 15d).
4. Stop the client from reconnecting in a loop when the server closed the socket on purpose (`DISCONNECTED { canReconnect: false, reason }`).

**Check.** `node test/turn-check.mjs` ends with `TURN CHECK PASSED`. Production guidance is `docs/SETUP.md` section 15e.

## 16. Phase 12: the shell host, games in an iframe

**Goal.** A game page must never know about login, rooms, tickets or sockets. The shell hosts it in an iframe; the game talks to ConsoleSDK, and the shell translates between the SDK's messages and the platform.

**Work order**

| File | Do | What to write |
|---|---|---|
| `packages/shared/serverSchemas.js` | Create | Zod schemas of the game-server's messages to clients (`ROOM_JOINED`, `MATCH_STATE_UPDATE`, `ACTION_RESULT` ...), the frame launch parameters, a hosted game |
| `apps/shell/src/host/GameSession.js` | Create | **The bridge**: SDK command to API call or socket message, server message to SDK event. Checks the frame origin and a per-frame token |
| `apps/shell/src/host/platformApi.js` | Create | All API calls (rooms, tickets, leave, kick, profile, energy, invites), 202 polling, one session per tab so two tabs are two players |
| `apps/shell/src/host/games.js` | Create | The games the shell can host: catalog id plus where the client is served |
| `apps/shell/host.html`, `src/host/main.jsx`, `HostApp.jsx`, `host.css` | Create | The dev host page: login, game list |
| `apps/shell/vite.host.config.js` | Create | The dev server and its server side: `/host/session/login`, `/host/session/dev-login`, `/host/ice`, and the `/api/*` proxy |
| `apps/flappy-duel/client/index.html`, `src/main.js`, `vite.config.js` | Create | The game page, using only ConsoleSDK |
| `test/unit/shell-host.test.mjs` | Create | The bridge against the SDK's own schemas |
| `test/shell-iframe-check.mjs` | Create | Two Chrome tabs, the game in the iframes, one player on WebRTC and one on WebSocket, a full match |
| `docs/SHELL_HOST.md` | Create | The protocol, security and what is not covered |

**Check.** `pnpm shell`, `pnpm flappy`, open `http://localhost:5180/host.html` in two windows. Details and the command table are in `docs/SHELL_HOST.md` and `docs/SETUP.md` section 11.

## 17. Phase 13: the collaborator's track

While Phases 1 to 12 were built, Parth worked on the rest of the platform on `ParthBranch` and merged the pipeline (commit d50365b). This is the order the work landed in and what each piece is for, so you know which file belongs to which idea. Each step has its own tests.

| Commit | Piece | What it does, and where |
|---|---|---|
| a43de19 | Stream framework | One base for every Redis Streams consumer: retries, dead-letter stream, exactly-once effects. Files: `packages/data/streams/*` (`StreamConsumer`, `StreamPublisher`, `runStreamWorker`, `idempotency`) |
| a43de19 | Analytics worker | Consumers for trending, popularity, streaks, head to head, circle stats and platform score; BullMQ jobs for streak expiry and cleanup. Files: `apps/analytics-worker/src/**` |
| a43de19 | Anomaly worker | Score checks: velocity, statistical and behaviour detectors combined by a pipeline that flags suspicious scores. Files: `apps/anomaly-worker/src/**` |
| a43de19 | API hardening | CORS, per-user or per-IP rate limits kept in Redis, request validation with Zod. Files: `apps/api/src/middleware/{auth,cors,rateLimit,validate}.js` |
| a43de19 | Shared shell code and schema | Frame registry, message router and SDK version matrix for the shells; the migrations made consistent. Files: `packages/shell-core/*`, migrations 001 to 016 |
| d50365b | Merge | The pipeline and the platform meet on one branch. Files: `packages/config/.env.example`, `packages/shared/schema.js`, `ConsoleSDK.js` |
| b8deecf | Match events | Publishes `session.events` and `match.completed` when a multiplayer match starts and ends. Files: `apps/game-server/src/events/MatchEventReporter.js` |
| a7008f0 | Secrets | `.env` files are no longer tracked. Files: `.gitignore` |
| caad3e4 | Stream safety | Claims room commands left pending by a stopped machine. Files: `StreamCommandConsumer.js` |
| 9aca523 | Roles | `admin` and `moderator` from Supabase `app_metadata`. Files: `apps/api/src/middleware/auth.js`, `SupabaseAuthAdapter.js` |
| 085a1c2 | Singleplayer | Sessions and score submission moved from the game-server to the API. Files: `apps/api/src/routes/singleplayer.js` and services |
| bcfd614 | One shell bridge | The old command handlers are removed; `/play/` and the dev host page share `GameSession`. Files: `apps/shell/src/host/GameView.jsx`, deleted `apps/shell/src/{commands,bridge,lobby,frame}` |
| c1642e0 | Matchmaking | A public queue per game in Redis, matched in the API. Files: `apps/api/src/services/MatchmakingService.js`, `packages/data/redis/RedisMatchmakingQueue.js`, `wsTickets.js` |
| 130d120 | Async games | Turn-by-turn matches that last days. The API stores them in Postgres, the game-server only runs the rules. Files: `apps/game-server/src/async/*`, `apps/game-server/games/async-tic-tac-toe`, `packages/shared/asyncSchema.js`, migrations 015 and 016 |
| cac858c | Invites | Applies accepted invites (friendships, circle membership). Files: `apps/invite-worker/src/*` |
| 04b014e | ICE | `GET /api/rtc/ice` for the `/play/` page. Files: `apps/api/src/routes/rtc.js`, `services/iceConfig.js` |
| c3dd93a | Profiles | Real player profiles handed to games. Files: `apps/shell/src/host/GameSession.js` |
| a4821d4, b2592bd | Turn clocks | Enforce a game's turn time: async by a sweeper every 5 minutes, live games by the worker. Files: `apps/api/src/services/AsyncTurnSweeper.js`, `apps/game-server/src/turn/TurnTimer.js` |
| da7743a | Suspended pages | A backgrounded page becomes a soft ghost at once. Files: `CLIENT_SUSPENDED`, `CLIENT_RESUMED` |
| 246a1be | Cleanup | Dead code out. Files: removed `apps/server`, `wsAuthcontroller` |

**How we worked with it.** We never edited these files. Where the pipeline needed them (for example the turn clock hooks into `RoomRuntime`) the collaborator did the change, and the additive rule in Section 3 applies to anything we add later. See `docs/GAME_SERVER_PIPELINE.md` sections 3.12 (async) and 3.13 (turn clock), and `test/README.md` for the tests.

## 18. Phase 14: moving to the remote Supabase

**Goal.** Stop running Supabase in Docker. Keep only Redis on the machine. Auth and Postgres come from one hosted Supabase project.

**Work order**
1. **Create the project** in the Supabase dashboard; keep the database password.
2. **Collect the credentials**: Project Settings, API (URL, publishable key, secret key); Connect, **Session pooler** for the database URL. The direct `db.<ref>.supabase.co` host is IPv6 only and fails with `ENETUNREACH` on IPv4 networks.
3. **Write `packages/config/.env`** (gitignored; start from `.env.example`): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL`, `REDIS_URL=redis://localhost:6379`. For the shell apps, `apps/shell/.env` and `apps/shell-async/.env` get `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the publishable key). Anything exported in the shell overrides the file, so stop sourcing the old local values.
4. **Apply the schema**: `pnpm --filter @game-portal/data migrate:status` then `migrate`. The runner (`packages/data/scripts/migrate.js`) applies `packages/data/migrations/NNN_*.sql` in order, one transaction per file, recorded in `schema_version`.
5. **Auth settings** (Authentication, URL Configuration). The dev shell login needs nothing. For Google sign-in and email links in `apps/web`: Site URL `http://localhost:5173`, redirect URLs `http://localhost:5173/**` and `http://localhost:5180/**`, plus the deployed domain.
6. **Stop the old local stack**: the old API, main and worker processes, and the four `supabase_*` containers. Leave `redis-stack` (and `gp-coturn` if you use TURN).
7. **Verify**: sign in through the API; `docker ps` shows no Supabase container; `ss -ltn` shows 6379 and your app ports only.

> The secret key bypasses row-level security and belongs on servers only. Any key that was ever pasted into a chat, a ticket or a commit must be rotated after testing.

The same steps, with commands, are in `docs/SETUP.md` section 17.

## 19. Phase 15: Chess, the login page, the chess schema

**Goal.** A second real game on the platform, a simple login and signup page, and the game's own database schema fed from the live pipeline. This is the newest commit (7ead32a).

**Step 1: the game (`apps/chess`).**

| File | Do | What to write |
|---|---|---|
| `backend/1.0.0/manifest.json` | Create | `sync_state`, 2 players, a 180 second turn clock whose timeout is a forfeit |
| `backend/1.0.0/server/engine.js` | Create | The rules as a pure module: move generation, check, castling, en passant, promotion, stalemate, insufficient material, fifty-move rule, threefold repetition, notation |
| `backend/1.0.0/server/index.js` | Create | The plugin: the action is `{ from, to, promotion? }` or `{ resign: true }`; each player's view has the board as 64 characters, whose turn, the legal moves and the last 12 moves; the state keeps the **whole move list** |
| `test/backend.test.mjs` | Create | The engine against known perft counts (20, 400, 8902, 197281 from the start), then the plugin in a `RoomRuntime` |
| `client/index.html`, `src/main.js`, `src/style.css` | Create | The page in the shell's iframe: board, legal-move hints, promotion choice, move list, resign; ConsoleSDK only |
| `vite.config.js`, `package.json` | Create | The client on port 4202 |
| `apps/game-server/games/chess` | Create | The symlink to `../../chess/backend` |
| `apps/shell/src/host/games.js` | Edit | One more entry so the shell lists Chess |

Run `pnpm install` (links the new workspace package), then `pnpm --filter game-server build:catalog` and restart the worker.

**Step 2: the game's own schema.**

| File | Do | What to write |
|---|---|---|
| `packages/data/migrations/017_createChessSchema.sql` | Create | `CREATE SCHEMA chess` with `chess.matches` and `chess.moves`; row-level security on with no policies; the schema is not exposed in Supabase's API settings |
| `packages/data/streams/StreamNames.js` | Add one line | `Streams.GAME_FINISHED = 'game.finished'` and its documented shape |
| `apps/game-server/src/workers/GameWorker.js` | Additive hook | An optional `onMatchFinished` argument, called in `#endMatch` with the match and its final state; never awaited, never throws |
| `apps/game-server/src/workers/workerMain.js` | Wire | `StreamPublisher` publishing to `game.finished` |
| `apps/chess-store/src/toChessRows.js`, `ChessStoreConsumer.js`, `index.js` | Create | A new worker: read `game.finished`, ignore other games, write the match and its moves in one transaction. The stream entry id is unique in `chess.matches`, so a redelivered event saves nothing twice; a database outage only delays the save |
| `test/unit/game-finished.test.mjs`, `apps/chess-store/test/store.test.mjs` | Create | The hook with a fake bus; the row mapping and the transaction with a fake pool |

> A room id is the game-server's short code (like `5ND74O`), not a UUID, and codes are reused after a room is gone. The first version of the schema used it as the primary key and failed on the first real game. The table now has its own UUID, stores the code as a plain column, and uses the stream entry id for idempotency. Always run the real flow once before trusting a design.

**Step 3: the login and signup page.**

| File | Do | What to write |
|---|---|---|
| `apps/shell/auth.html`, `src/auth/main.jsx`, `AuthPage.jsx`, `auth.css` | Create | Two tabs, Log in and Sign up. Signup calls `/api/auth/devs/signup` (creates the Supabase account and the `users` row), then the same login as the game page; the session goes into `sessionStorage` where `platformApi.js` reads it and the page moves to `/host.html` |
| `apps/shell/src/host/main.jsx` | Edit | Redirect to `/auth.html` when a tab has no session (`host.html?quick` keeps the quick login) |
| `apps/shell/vite.host.config.js` | Edit | Add `auth.html` to the build inputs |

**Step 4: the end-to-end proof.** `test/chess-e2e.mjs` starts Chrome and drives two tabs with nothing but the real services: two accounts sign up on the remote Supabase, one creates a room and the other joins with the code, a full game (fool's mate) is played by clicking squares, one player starts on WebSocket and the other on WebRTC, and the WebRTC player switches to WebSocket and back in the middle of the game. It then reads `chess.matches` and `chess.moves` from Postgres and checks the winner, the reason and every move. It passes with 10 checks.

**Step 5: run it.** Start Redis, then the worker, game-server main, API and `chess-store` (Node processes that all read `packages/config/.env`), then `pnpm shell` and `pnpm --filter chess client`, and open `http://localhost:5180/auth.html`. The full command list is `docs/SETUP.md` section 17.

## 20. Recipe: adding the next game

Use this list for any new game. It is the same path Flappy Duel and Chess took.

1. **Decide the model.** Turn based is `sync_state` (needs `turnConfig`), real time is `sync_tick` (needs `tickConfig`), days long is `async` (`docs/GAME_SERVER_PIPELINE.md` section 3.12).
2. **Write the rules first** as a pure module with tests that run without any infrastructure (Chess did perft counts). Plugin methods are pure: no I/O, no randomness that is not in the state.
3. **Create `apps/<game>/backend/1.0.0/`**: `manifest.json` with a new `gameId` (`node -e "console.log(crypto.randomUUID())"`) and `server/index.js` with `actionSchema`. Keep each player's view small (under about 1200 bytes) so it fits the WebRTC fast path.
4. **Register it**: `ln -s ../../<game>/backend apps/game-server/games/<game>`, `pnpm install`, `pnpm --filter game-server build:catalog`, restart worker and main.
5. **Write the client** in `apps/<game>/client/` using only ConsoleSDK (`createRoom`, `joinRoom`, `startMatch`, `sendAction`, the `MATCH_*` events). Add a Vite config with a fixed port.
6. **List it in the shell**: one entry in `apps/shell/src/host/games.js`.
7. **Test** the rules and the plugin in a `RoomRuntime` (copy `apps/chess/test/backend.test.mjs`), then write one browser flow like `test/chess-e2e.mjs`.
8. **Keep its data** in its own schema when it needs history: a migration `NNN_create<Game>Schema.sql` and a small consumer of `game.finished` like `apps/chess-store`.
9. **Document it**: a `README.md` in the game's folder and a line in `docs/SETUP.md`.

## 21. Checklist and commands

**Before every commit**
- `pnpm test` passes (105 unit tests plus the WebRTC transport test today).
- New messages have a Zod schema, new failures have a catalog code.
- `git status` shows no `.env` file and no key.
- The doc that describes the change is updated.

**Commands you will use often**

| Command | What it does |
|---|---|
| `pnpm install` | Link workspace packages (after adding an app or a dependency) |
| `pnpm --filter game-server build:catalog` | Rebuild the game catalog (restart worker and main afterwards) |
| `pnpm --filter @game-portal/data migrate:status` | List applied and pending migrations |
| `pnpm --filter @game-portal/data migrate` | Apply pending migrations to the database in `DATABASE_URL` |
| `pnpm error E3007` | Explain an error code |
| `pnpm test` | Unit tests and the WebRTC transport test |
| `pnpm test:stack` | The full pipeline against the running stack |
| `node test/chess-e2e.mjs` | The Chess flow in two real browser tabs, including the database check |
| `node test/shell-iframe-check.mjs` | The Flappy Duel flow in two tabs |
| `curl localhost:3001/health` | Worker status and transport counters |

**Ports**

| Port | Service |
|---|---|
| 3000 | API |
| 3001 | game-server main (WebSocket and `/health`) |
| 4201, 4202 | Flappy Duel and Chess clients |
| 5180 | Shell host (`/auth.html`, `/host.html`) |
| 6379 | Redis |
| 3478 | coturn (TURN), optional |

## 22. Pitfalls we hit

| Symptom | Cause | Fix |
|---|---|---|
| WebSocket closes with 401 | Ticket expired (20 s) or already used (single use) | Ask the API for a new ticket: `POST /api/rooms/:id/ticket` |
| `connect ENETUNREACH 2406:...` when migrating | The direct Supabase database host is IPv6 only | Use the **Session pooler** connection string |
| Old services still use local Supabase | Variables exported in the shell override `.env` | Unset them, restart every process |
| A new game is unknown (`E6001`) | The catalog was not rebuilt, or the worker was not restarted | `build:catalog`, restart worker and main |
| Plugin rejected at startup | It does not satisfy the contract (missing `onTick` for `sync_tick`, bad `actionSchema`) | Read the `PluginValidator` error code with `pnpm error` |
| Board freezes on a lossy network | The reliable tail is 0 | Keep `reliableTailMs` near 250 |
| Two tabs of one account keep replacing each other | The client reconnected after close code `4001` | The client must not reconnect on `replaced`, `left`, `kicked`, `room_closed` |
| Chess game did not reach the database | Room ids are short codes, not UUIDs | Use the stream entry id for idempotency and keep the code as text |
| `rm -f $VAR/*.log` refused by the tool | A variable in an `rm` path can expand to `/` | Use `"${VAR:?}"/*.log` or a literal path |
| Cannot start from a clean machine | Migration runner needs `DATABASE_URL` in `packages/config/.env` | Section 18, steps 2 to 4 |

## 23. Which document answers which question

| Question | Read |
|---|---|
| How does a message travel, and which file handles it? | `docs/GAME_SERVER_PIPELINE.md` sections 3 and 4 |
| What does error code `E####` mean, which close code, which Redis key? | `docs/GAME_SERVER_PIPELINE.md` section 5, or `pnpm error <code>` |
| How do I run everything on one machine? | `docs/SETUP.md` sections 1 to 8 |
| Which transport for which game, and how do I switch? | `docs/SETUP.md` section 9 and `docs/WEBRTC_TRANSPORT.md` |
| How do I add a game? | This guide, Section 20, and `docs/SETUP.md` section 10 |
| How does a game page talk to the platform? | `docs/SHELL_HOST.md` and `docs/SETUP.md` section 11 |
| How do I set up STUN and TURN? | `docs/SETUP.md` section 15 |
| How do I use the remote Supabase and the chess schema? | This guide, Sections 18 and 19, and `docs/SETUP.md` section 17 |
| Which tests exist and how do I run them? | `test/README.md` |
| How are the two example games built? | `apps/flappy-duel/README.md`, `apps/chess/README.md` |
| What is planned, assumed or known to be broken? | `docs/GAME_SERVER_PIPELINE.md` sections 6 to 8 and `docs/SETUP.md` section 13 |
