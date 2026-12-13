# Setup: running the game platform locally, choosing WebSocket or WebRTC, adding games

A step-by-step guide. Every command here was run on this repo (branch `game-server-ws-pipeline`, 29 Sep 2026).

Related docs:
- `docs/GAME_SERVER_PIPELINE.md`: the reference (every file, workflow, message and error code).
- `docs/WEBRTC_TRANSPORT.md`: the WebRTC transport in detail (design, message flow, reliability, fallback, debugging, test results).
- `docs/Game_Server_Setup_and_WebRTC.docx`: this guide plus that reference as one Word document, built by `docs/tools/build-guide-docx.cjs`. Edit the markdown files, not the docx.
- `test/README.md`: the demo and the tests.

**Contents**
1. What runs where
2. Prerequisites and Docker
3. Redis for development and tests
4. Local Supabase
5. Configuration
6. Build the game catalog
7. Start everything
8. Verify: the full-stack smoke test
9. Choose the transport: WebSocket or WebRTC
10. Add a game, step by step (turn-based and real-time)
11. The client side (shell SDK)
12. Tests and the demo
13. Stopping, cleaning up, troubleshooting
14. Production notes
15. STUN and TURN servers (WebRTC through NATs and firewalls)
16. How this machine was set up (Docker, Redis, Supabase, processes)
17. Remote Supabase, the login page and Chess (only Redis runs locally)

---

## 1. What runs where

```
  browser / game client (shell SDK: SocketManager + RtcTransport)
     │ REST: login, create room, ws ticket          │ WebSocket  (+ optional WebRTC DataChannel)
     ▼                                              ▼
 ┌─────────────┐  Redis Stream (commands)  ┌───────────────────────┐  Redis pub/sub  ┌──────────────┐
 │ API  :3000  │ ────────────────────────▶ │ game-server main 3001 │ ◀─────────────▶ │ game workers │
 └──────┬──────┘ ◀──── reply stream ────── └───────────┬───────────┘                 └──────────────┘
        │ verify login tokens                          │ rooms, tickets, tokens, snapshots
        ▼                                              ▼
 ┌─────────────────────────┐                   ┌──────────────┐
 │ local Supabase  :54321  │                   │ Redis  :6379 │
 │ Auth + Postgres :54322  │                   └──────────────┘
 └─────────────────────────┘
```

| Process | Start | Port | Needs |
|---|---|---|---|
| Redis | Docker container | 6379 | Docker |
| Local Supabase (Auth, Postgres, gateway) | `pnpm dlx supabase start` | 54321 (API), 54322 (DB) | Docker |
| Game worker | `apps/game-server/src/workers/workerMain.js` | – | Redis, game catalog, `WORKER_ID` |
| Game-server main | `apps/game-server/src/index.js` | 3001 (`GAME_SERVER_PORT`) | Redis, game catalog |
| API | `apps/api/src/index.js` | 3000 (hardcoded) | Redis, Supabase |

## 2. Prerequisites and Docker

| Tool | Version used | Check |
|---|---|---|
| Node.js | 24.x | `node -v` |
| pnpm | 11.x (the repo refuses npm) | `pnpm -v` |
| Docker (Docker Desktop on this machine) | any recent | `docker ps` |

`npx` does not work inside this repo: the root `package.json` pins pnpm, so npm stops with `EBADDEVENGINES`. Use `pnpm dlx <tool>` instead.

One-time setup, from the repo root:

```bash
pnpm install          # also installs node-datachannel (the native WebRTC library) when a prebuilt binary exists
```

**Docker Desktop.** Docker Desktop is not started with the machine, and the CLI's `default` context points to `/var/run/docker.sock`, which does not exist here. Start it and point the CLI and the Supabase CLI at it:

```bash
systemctl --user start docker-desktop            # or start Docker Desktop from the app menu
docker context use desktop-linux                 # once; or per shell:
export DOCKER_HOST=unix://$HOME/.docker/desktop/docker.sock
docker ps                                        # must list containers, not "failed to connect"
```

Optional: `systemctl --user enable docker-desktop` starts it at login.

## 3. Redis for development and tests

The game-server, the workers and the API all need Redis. The data is short-lived (rooms, tickets, snapshots, command streams), so a throwaway container is fine.

**Recommended: a dedicated container, reachable only from this machine.**

```bash
docker run -d --name gp-redis --restart unless-stopped -p 127.0.0.1:6379:6379 redis:7
docker exec gp-redis redis-cli ping              # -> PONG
```

- `127.0.0.1:` keeps it off the network. Without it Redis listens on every interface with no password.
- `--restart unless-stopped` brings it back whenever Docker Desktop starts.

**If port 6379 is already taken** (for example by an existing `redis-stack` container), either stop that one (`docker stop redis-stack`) or run the game Redis on another port and point everything at it:

```bash
docker run -d --name gp-redis --restart unless-stopped -p 127.0.0.1:6380:6379 redis:7
export REDIS_URL=redis://localhost:6380
```

An existing `redis-stack` container on 6379 also works as is. It has no restart policy, so start it by hand after Docker restarts (`docker start redis-stack`).

Keys the platform uses:
- `RoomManager:*`, `GameRooms:*`, `wsAuthToken:*`, `Gamesession:*`
- `gs:commands*`, `gs:replies:*`, `gs:result:*`
- the main↔worker pub/sub channels

All have TTLs except the command streams. For a clean slate in a Redis used **only** for this project: `docker exec gp-redis redis-cli flushdb`.

## 4. Local Supabase

Only **Supabase Auth** is needed by the game pipeline (login and token checks in the API). The database tables are only used by invites, circles and friends (section 13, known issues).

Start it from the repo root. The repo already has `supabase/config.toml`. Services the pipeline does not use are skipped, which saves memory and download time; the first start pulls several images:

```bash
pnpm dlx supabase start \
  -x realtime,storage-api,imgproxy,studio,edge-runtime,logflare,vector,supavisor,mailpit,postgres-meta
pnpm dlx supabase status -o env      # API_URL, PUBLISHABLE_KEY, SECRET_KEY, SERVICE_ROLE_KEY, DB_URL
```

- The containers are named `supabase_*_Game_Host_Monorepo` and restart with Docker Desktop.
- The keys printed by `supabase status` are the local demo keys, the same on every machine. They never touch the hosted project.
- Remove `studio` from the `-x` list to get the dashboard at http://127.0.0.1:54323.

**Test users.** The local Auth starts empty. The dev signup route of the API is broken, so create users with the admin API:

```bash
eval "$(pnpm dlx supabase status -o env | sed 's/^/export /')"      # API_URL, SERVICE_ROLE_KEY, ...
for u in alice bob; do
  curl -s -X POST "$API_URL/auth/v1/admin/users" \
    -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
    -H "content-type: application/json" \
    -d "{\"email\":\"$u@test.local\",\"password\":\"$u-password-1\",\"email_confirm\":true}"
done
```

The smoke test in section 8 creates the same two users by itself when `SERVICE_ROLE_KEY` is set.

Stop it with `pnpm dlx supabase stop`. The data stays in Docker volumes; add `--no-backup` to wipe it.

## 5. Configuration

All services read `packages/config/.env`, but **a variable already set in the environment wins over the file**. Point everything at the local services without editing `.env`:

```bash
eval "$(pnpm dlx supabase status -o env | sed 's/^/export SB_/')"
export SUPABASE_URL=$SB_API_URL
export SUPABASE_PUBLISHABLE_KEY=$SB_PUBLISHABLE_KEY
export SUPABASE_SECRET_KEY=$SB_SECRET_KEY
export SERVICE_ROLE_KEY=$SB_SERVICE_ROLE_KEY          # only for creating test users
export DATABASE_URL=$SB_DB_URL
export REDIS_URL=redis://localhost:6379
```

Put these lines in a local, untracked file (for example `~/gp-local.env`) and `source` it in every terminal.

> `packages/config/.env` is committed to git and holds the **hosted** Supabase project's credentials, including its secret key. Rotate that key in the Supabase dashboard and move the file out of git (an untracked `.env` plus a committed `.env.example`).

| Variable | Used by | Local value |
|---|---|---|
| `REDIS_URL` | all | `redis://localhost:6379` |
| `BUS_REDIS_URL` | game-server (main ↔ worker pub/sub) | falls back to `REDIS_URL` |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | API | from `supabase status` |
| `DATABASE_URL` | API (invites, circles, friends only) | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` |
| `MACHINE_ID` | game-server main and workers (must match) | `local` |
| `WORKER_ID` | worker (required) | `worker-0` |
| `GAME_SERVER_PORT` | game-server main | `3001` |
| `PUBLIC_WS_URL` | game-server main (goes into ws tickets) | `ws://localhost:<port>` |
| `TRANSPORT_MODE` | game-server main | overrides `packages/config/transport.json` (section 9) |
| `TRANSPORT_CONFIG` | game-server main | another transport file |
| `LOG_CONFIG`, `LOG_LEVEL`, `LOG_PRETTY` | all | `packages/config/logging.json` |
| `GAMES_DIR`, `CATALOG_FILE` | catalog, worker | `apps/game-server/games`, `src/generated/catalog.json` |

## 6. Build the game catalog

The catalog lists every game the workers can run. It validates each `games/<game>/<version>/manifest.json` and writes `apps/game-server/src/generated/catalog.json` (git-ignored):

```bash
cd apps/game-server && pnpm build:catalog
# INFO ... [catalog] game added {"gameId":"a81557c4-a456-447e-902f-a417a7a34242","displayName":"Tic Tac Toe","versions":["1.0.0"]}
```

Run it again after adding or changing a game, then restart the workers and main. Both refuse to start without a catalog (`E6006`).

## 7. Start everything

Three terminals, each with the variables from section 5:

```bash
# terminal 1: game worker
cd apps/game-server && WORKER_ID=worker-0 node src/workers/workerMain.js
#   INFO ... [worker] worker ready

# terminal 2: game-server main (WebSocket on :3001)
cd apps/game-server && node src/index.js
#   INFO ... [transport] realtime transport {"mode":"websocket",...}
#   INFO ... [game-server] ws server listening {"port":3001,...}

# terminal 3: API on :3000
cd apps/api && node src/index.js
#   INFO ... [api] api listening {"port":3000}
```

The game workers also run async (turn-by-turn) games: they read the `gs:async` stream (`docs/GAME_SERVER_PIPELINE.md` 3.12).

Background workers (need `DATABASE_URL` and `REDIS_URL`), one terminal each:

```bash
cd apps/invite-worker && node src/index.js      # applies accepted invites (friends, circles), expires old ones
cd apps/analytics-worker && node src/index.js   # leaderboards, streaks, trending, head-to-head, platform score
cd apps/anomaly-worker && node src/index.js     # flags suspicious score submissions
```

Without the invite-worker an accepted friend or circle invite is recorded but never takes effect; without the others the stats simply wait in their streams until they run.

The start order does not matter much: main learns about a worker from its first heartbeat, within a second. Check:

```bash
curl -s localhost:3001/health
# {"status":"ok","machineId":"local","workers":{"worker-0":{"status":"up",...}},
#  "transport":{"mode":"websocket","libLoaded":false,"openChannels":0,...}}
```

PM2 alternative (not verified): `cd apps/game-server && pnpm pm2:start` starts main and the workers (`GAME_WORKERS=N`). Always use fork mode, never cluster: rooms are stateful.

## 8. Verify: the full-stack smoke test

`test/fullstack-smoke.mjs` does the whole flow a real client does:
1. creates `alice@test.local` and `bob@test.local` in local Auth (if `SERVICE_ROLE_KEY` is set)
2. logs both in through the API
3. creates a tic-tac-toe room and gets a ticket for bob
4. connects both with the **shell SDK**
5. plays a match to the end
6. prints which transport carried which messages

```bash
node test/fullstack-smoke.mjs
```

WebSocket mode (the default):

```
game-server: transport mode websocket, workers worker-0
channels: alice disabled, bob disabled
match ended: completed, winner alice (X)
alice  via RTC: -
       via WS : HANDSHAKE_COMPLETE×1 ROOM_JOINED×1 MATCH_JOINED×1 MATCH_STATE_UPDATE×6 ACTION_RESULT×3 MATCH_ENDED×1
SMOKE TEST PASSED
```

WebRTC mode (after switching, section 9):

```
game-server: transport mode webrtc, workers worker-0
channels: alice ready, bob ready
alice  via RTC: MATCH_STATE_UPDATE×6
       via WS : HANDSHAKE_COMPLETE×1 ROOM_JOINED×1 MATCH_JOINED×1 ACTION_RESULT×3 MATCH_ENDED×1
game-server transport: {"mode":"webrtc","libLoaded":true,"openChannels":2,"offers":2,"opened":2,"fallbacks":0,"fastOut":12,"fastIn":5,...}
SMOKE TEST PASSED
```

Options: `API_URL`, `GAME_SERVER_URL`, `GAME_ID`. The moves are tic-tac-toe's, so another game needs its own moves in the script.

## 9. Choose the transport: WebSocket or WebRTC

### How the two differ

| | WebSocket | WebRTC DataChannel (as configured) |
|---|---|---|
| Runs over | TCP | UDP (SCTP over DTLS) |
| Delivery | ordered, reliable | unordered, no retransmits |
| A lost packet | holds back everything after it until resent | is gone; later data is not delayed |
| Setup | one HTTP upgrade | signaling over the WebSocket + ICE (STUN/TURN) |
| Through NAT / firewalls | works everywhere | some mobile networks need a TURN server |

In **webrtc** mode the WebSocket stays. It still carries the handshake, commands, room events, `ACTION_RESULT`, `MATCH_JOINED`, `MATCH_ENDED`, errors and the reconnect logic. Only the listed "fast" messages move to the channel:
- `MATCH_STATE_UPDATE`: server → client
- `SEND_ACTION`: client → server

If the channel cannot open or dies, everything continues over the WebSocket automatically.

### The switch

One file decides for the whole game-server process, `packages/config/transport.json`:

```json
{
  "mode": "websocket",
  "webrtc": {
    "fastMessages": ["MATCH_STATE_UPDATE"],
    "inboundMessages": ["SEND_ACTION"],
    "iceServers": ["stun:stun.l.google.com:19302"],
    "portRangeBegin": 50000, "portRangeEnd": 50100,
    "connectTimeoutMs": 5000,
    "maxFastMessageBytes": 8192,
    "maxBufferedBytes": 65536,
    "reliableTailMs": 250
  }
}
```

Three ways to switch:
1. **Edit and save the file.** The running game-server reloads it within about a second (log: `transport config reloaded {"mode":"webrtc",...}`). New connections follow the new mode; channels that are already open keep running.
2. **`TRANSPORT_MODE=webrtc node src/index.js`**: an environment override until the next restart.
3. **`TRANSPORT_CONFIG=/path/other.json`**: a different file per machine or environment.

`/health` → `transport.mode` shows the active mode.

The server's mode is what is **allowed**. Each player can still choose, even mid-match:
- `socket.setWebrtc(false)` closes the channel (the server is told) and uses only the WebSocket.
- `socket.setWebrtc(true)` negotiates a channel again.
- `rtcOptions: { enabled: false }` starts with WebRTC off; `webrtc: false` removes it completely.

Flappy Duel has this as a WebSocket | WebRTC switch above the game.

### Which mode for which game

The mode applies to every game on a game-server. There is no per-game setting yet.

| Game type (`executionModel`) | Traffic | Recommended | Why |
|---|---|---|---|
| Turn-based (`sync_state`): tic-tac-toe, cards, board games | a few updates per move | **websocket** | Latency is dominated by thinking time. Over WebRTC every update is sent twice: fast, then the reliable tail 250 ms later, because a lost final update would otherwise freeze the board. It works (tested with 40% loss) but gains nothing. |
| Real-time (`sync_tick`): racing, shooters, anything with `tickRateHz` | 10–60 state updates per second per player | **webrtc** | A lost packet on TCP delays every later update (stutter). On the channel it is just skipped, and the next tick replaces it. The reliable tail never fires because a newer update always follows. |
| Mixed server (both kinds of games) | – | **webrtc** is safe | Turn games still work correctly, at twice the state traffic. Alternatively run separate game-servers with different `TRANSPORT_CONFIG` files. |

Things to know for real-time games on WebRTC:
- **Inputs:** the SDK keeps only one `SEND_ACTION` in flight on the channel and sends the next one when its `ACTION_RESULT` arrives. The worker drops any sequence at or below the last one it applied, so reordering would lose inputs. That caps input at about one action per round trip (roughly 30/s at 30 ms RTT). Batch inputs per tick if you need more.
- Keep state updates small (under ~1200 bytes to avoid fragmentation, hard limit `maxFastMessageBytes`). Larger ones go over the WebSocket.
- Real networks need a TURN server (section 15).

### Step by step: run in WebRTC mode

1. Check that the native library loads: `cd apps/game-server && node -e "import('node-datachannel').then(()=>console.log('ok'))"`. If it doesn't, `pnpm install` again; without it offers are refused with `E8002`.
2. Set `"mode": "webrtc"` in `packages/config/transport.json` (or start main with `TRANSPORT_MODE=webrtc`).
3. Local machine or LAN: the default STUN server is fine, or use `"iceServers": []`. Otherwise open UDP `portRangeBegin`–`portRangeEnd` on the game-server machine.
4. Start or keep running the stack (section 7). The clients (shell SDK) offer on their own after `HANDSHAKE_COMPLETE`.
5. Verify:
   - `node test/fullstack-smoke.mjs` shows `channels: alice ready, bob ready` and `MATCH_STATE_UPDATE` via RTC
   - `/health` shows `openChannels` > 0 and `opened` ≈ `offers`
6. Debug with `"rtc": "debug"` in `packages/config/logging.json` (live, no restart), and look up codes with `pnpm error E8005`.

To go back: `"mode": "websocket"`. New connections stay on the WebSocket (offers answered `E8001`); open channels finish normally.

## 10. Add a game, step by step

A game is a folder `apps/game-server/games/<name>/<version>/`:

```
games/my-game/1.0.0/
├── manifest.json        validated by src/gameCatalogScripts/ManifestSchema.js
└── server/index.js      export default <plugin class>, export const actionSchema (zod)
```

`games/tic-tac-toe/1.0.0/` is the reference turn-based game. **`apps/flappy-duel/`** is a complete real-time game with its own frontend: a two-player Flappy Bird. Its backend is registered through the symlink `games/flappy-duel -> ../../flappy-duel/backend`, because the catalog follows symlinked folders. See its README. Plugin methods must be pure: same input gives the same output, no side effects, no async.

### 10a. A turn-based game (`sync_state`)

1. **Manifest.** `turnConfig` is required for `sync_state`. Use a new uuid for `gameId` (`node -e "console.log(crypto.randomUUID())"`):

   ```json
   {
     "gameId": "<new uuid>",
     "displayName": "Connect Four",
     "version": "1.0.0",
     "executionModel": "sync_state",
     "playerConfig": { "minPlayers": 2, "maxPlayers": 2 },
     "leaderboardTypes": ["wins"],
     "turnConfig": { "turnTimeOutSeconds": 30, "turnTimeOutAction": "skip" },
     "capabilities": {},
     "sandboxPermissions": {}
   }
   ```

2. **Plugin** (`server/index.js`):

   ```js
   import { z } from "zod";
   import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
   import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

   export const actionSchema = z.object({ column: z.number().int().min(0).max(6) }); // SEND_ACTION payload

   export default class ConnectFour extends GamePluginContract {
     getExecutionModel() { return "sync_state"; }
     getInitialState(playerIds, settings) { return { /* JSON only */ turn: playerIds[0] }; }
     applyAction(state, action, playerId) {
       if (state.turn !== playerId) throw new InvalidActionError("Not your turn", action.actionId);
       return { newState: { ...state /* ... */ }, events: [{ type: "DISC_DROPPED", data: {} }] };
     }
     checkWinCondition(state) { return { ended: false }; } // or { ended: true, result: { winnerId, reason, scores } }
     getPlayerView(state, playerId) { return state; }     // hide what this player must not see
     onPlayerConnectionChange(state, playerId, status) { return null; } // "hard_ghost" | "reconnected" | "left"
   }
   ```

3. **Catalog:** `cd apps/game-server && pnpm build:catalog`. It must log `game added`.
4. **Restart** the worker(s) and main.
5. **Transport:** websocket is recommended (section 9); webrtc works too.
6. **Play:** `POST /api/rooms {"gameId":"<uuid>"}` (the API answers `E6001` for an unknown id), then connect the players with the tickets. Clients send `SEND_ACTION` with `payload` matching `actionSchema`. Invalid payloads come back as `ACTION_RESULT accepted:false E3006`, illegal moves as `E3007` with your message.

### 10b. A real-time game (`sync_tick`)

1. **Manifest:** `"executionModel": "sync_tick"` plus `tickConfig` instead of `turnConfig`:

   ```json
   "tickConfig": { "tickRateHz": 20, "tickBudgetMs": 10, "cpuCost": 1 }
   ```

   - `tickRateHz`: 1–60. The worker calls `onTick` that often and sends every player a `MATCH_STATE_UPDATE` after each tick.
   - `tickBudgetMs`: a warning (`E4013`) is logged when a tick takes longer.
2. **Plugin:** like 10a, plus `onTick(state, deltaMs)` returning `{ newState, events }`. `getExecutionModel()` returns `"sync_tick"`. `applyAction` usually just records the input; the movement happens in `onTick`.
3. **Catalog and restart**, as in 10a.
4. **Transport:** set `"mode": "webrtc"` (section 9). Keep the per-player view small, and plan a TURN server for real networks.
5. **Check:** with `"rtc": "debug"` logs and `/health` during a match, `fastOut` grows by about `tickRateHz` per second per player, `fallbackOut` stays near 0 and `tailOut` stays near 0.

### 10c. Versions

Rooms are pinned to the game version they were created with. A new version is a new folder (`games/my-game/1.1.0/`) plus a catalog rebuild; running matches keep their version.

## 11. The client side: shell, iframe and ConsoleSDK

Games run in the platform shell's iframe and talk only to **ConsoleSDK**. The shell host (`apps/shell`, `host.html`) does the login, the rooms and the connection, and translates between the SDK and the game-server:

```
game (iframe) --ConsoleSDK--> shell host (GameSession.js) --REST--> api      (login, rooms, tickets)
                                                          --socket--> game-server (websocket + WebRTC)
```

```bash
pnpm shell     # http://localhost:5180/host.html (the shell host; its dev server also proxies /api and serves /host/ice)
pnpm flappy    # http://localhost:4201 (the Flappy Duel client, loaded by the shell in its iframe)
```

Each player picks **WebSocket** or **WebRTC** in the shell's toolbar, any time; the choice can differ between players of the same match. **`docs/SHELL_HOST.md`** has the whole protocol (command → api / socket → reply, server message → SDK event), security, tests, and notes on the existing shell code.

Underneath, the shell uses the socket layer, `apps/shell/src/socket/socketManager.js` + `rtcTransport.js`:

```js
import { SocketManager } from "./socket/socketManager.js";

const socket = new SocketManager({
  wsUrl: wsAuthUrl,                         // from POST /api/rooms or /api/rooms/:id/ticket
  onMessage: (message, via) => { /* via: "ws" | "rtc" */ },
  onStateChange: (state) => {},             // websocket: connecting | open | reconnecting | disconnected | idle
  webrtc: true,                             // default; the server's mode decides
  rtcOptions: { enabled: true, onStateChange: (s) => {} }, // off | negotiating | ready | waiting-retry | disabled
});
socket.connect(null);
socket.setWebrtc(false);                    // the player's switch, any time: websocket only / true: webrtc again
socket.send({ type: "SEND_ACTION", sequence, timestamp: Date.now(),
              data: { actionId, sequence, payload } });   // over the channel when it is up
```

What the SDK does for you on WebRTC:
- negotiation after `HANDSHAKE_COMPLETE`
- fallback, then renegotiation after 1 s, 5 s and 15 s, and again when the page becomes visible
- one action in flight with resend every 150 ms, and swallowing the `E3005` answer to its own resend
- dropping stale state updates (a `snapshot: true` update always applies)
- holding updates that overtake `MATCH_JOINED`
- resending unsettled actions after a reconnect
- no reconnect when the server closed the socket on purpose: `DISCONNECTED { canReconnect: false, reason }`. The reasons are `replaced` (4001: the same account connected in another tab or browser), `left` (4002), `kicked` (4003) and `room_closed` (4004). Before this rule, two tabs of one account kept replacing each other forever. A dropped network connection still reconnects (reassumption token, 5 attempts).

The shell host (`src/host/`) creates one `SocketManager` per game session. The older files in `apps/shell/src` (bridge, command handlers, session store) are not used by it; see `docs/SHELL_HOST.md` for their open issues.

## 12. Tests and the demo

The pipeline's test suite is described in `test/README.md`.

```bash
pnpm test          # unit tests + webrtc transport test, no infrastructure needed (run before every commit)
pnpm test:stack    # the whole pipeline against the running stack (sections 3-7), about 25 s
pnpm demo:rtc      # http://localhost:4100: two clients, WebSocket/WebRTC switch, packet loss slider, kill-channel button
pnpm shell         # http://localhost:5180/host.html: the platform shell (needs the stack)
pnpm flappy        # http://localhost:4201: Flappy Duel's client, played inside the shell (apps/flappy-duel/README.md)
```

`pnpm test:stack` needs `SUPABASE_URL` and `SERVICE_ROLE_KEY` in the environment (section 5) so it can create its test users. Tests reported as **todo** are known gaps: they run, but do not fail the suite (section 13).

## 13. Stopping, cleaning up, troubleshooting

- **Stop** the worker, main and API with Ctrl+C. They shut down cleanly; a stopped worker keeps its match snapshots.
- `pnpm dlx supabase stop` stops Supabase, and `docker stop gp-redis` stops Redis.

| Symptom | Code | Fix |
|---|---|---|
| `failed to connect to the docker API at unix:///var/run/docker.sock` | – | Docker Desktop not running, or wrong context (section 2). |
| `supabase start` hangs or fails on Docker | – | `export DOCKER_HOST=unix://$HOME/.docker/desktop/docker.sock` |
| `docker run ... 6379` fails: port already allocated | – | Another Redis (e.g. `redis-stack`) holds 6379: stop it or use port 6380 (section 3). |
| Worker or main exits right away | E6006 | `pnpm build:catalog` in `apps/game-server`. |
| Worker exits right away | E4008 | Set `WORKER_ID`. |
| Login returns 401 | – | The user does not exist in *local* Auth (it starts empty): create it (section 4). |
| `/api/rooms` returns 401 | – | No or expired `access_token` cookie (5 min): log in again. |
| `/api/rooms` returns 202 every time | – | The game-server is not reading the stream: not running, or on a different Redis. |
| Create room 422 | E6001 | Wrong `gameId`, or the catalog was not rebuilt. |
| WebSocket upgrade 401 (`X-Error-Code`) | E1003 / E1004 | Ticket used or older than 20 s / reassumption token used: get a new ticket. |
| START_MATCH fails | E3001 (+E4004) | No worker answers: worker not running, or `MACHINE_ID` differs. |
| Actions answered E3002 | E3002 | The worker is restarting: wait for `LOADED`, then resend. |
| E7004 in the logs | E7004 | Redis down or unreachable. |
| RTC badge `disabled` / offer refused | E8001 / E8002 | `mode` is websocket / node-datachannel not installed. |
| Channel never opens | E8005 | No ICE path: STUN/TURN, UDP port range, firewall. |
| Board freezes on a lossy network | – | Fixed by the reliable tail (`reliableTailMs`, default 250). Check it is not 0. |

**Known issues** (outside the transport work):
- The database migrations (`packages/data/migrations`, 001-017) work with the migration runner: `pnpm --filter @game-portal/data migrate` (section 17). The old note about empty `000_*` files is obsolete.
- The dev signup route (`/api/auth/devs/signup`) works again: the shell's `auth.html` uses it (section 17).
- The API port is hardcoded to 3000.
- Rooms, ghost timers and reconnect tokens live in the game-server main process, so restarting main loses them.
- `supabase/config.toml`: `[inbucket]` is deprecated (use `[local_smtp]`), which is only a warning.

## 14. Production notes

- **TURN server.** Many mobile carriers use carrier-grade NAT where direct UDP fails. See section 15.
- **Network.** Open UDP `portRangeBegin`–`portRangeEnd` on every game-server machine. If the machine is itself behind NAT, configure its public address.
- **Redis:** a password, TLS, and no public port.
- **Supabase:** the hosted project with rotated keys, kept out of git.
- **Metrics:** channel setup time, fallback rate by code, `fastOut`/`fallbackOut`/`tailOut` per game.

## 15. STUN and TURN servers (WebRTC through NATs and firewalls)

A WebRTC channel needs a network path between the player and the game-server. **ICE** finds one by trying candidate addresses. Two kinds of helper servers supply those candidates:

| | What it does | Cost | When it is needed |
|---|---|---|---|
| **STUN** | Tells a peer its public address ("you are 203.0.113.7:51234 from outside") | tiny, one small request | almost always: players are behind home or mobile NAT |
| **TURN** | **Relays** the traffic when no direct path works | all relayed traffic passes through it (bandwidth) | symmetric or carrier-grade NAT, UDP-blocking firewalls (many mobile carriers, office and school networks) |

The game-server usually has a public address, so most players connect directly with STUN only. The few who can't need TURN. Without it, those players simply stay on the WebSocket: the SDK falls back by itself (`E8005`, then retries).

Both sides take a list of ICE servers, in different formats:

| Side | Where | Format |
|---|---|---|
| Game-server (node-datachannel) | `packages/config/transport.json` → `webrtc.iceServers` | strings: `"stun:host:3478"`, `"turn:user:password@host:3478?transport=udp"`, or `{ hostname, port, username, password, relayType: "TurnUdp" }` |
| Browser (shell SDK) | `rtcOptions.iceServers` (+ `rtcOptions.rtcConfig`) | the standard `RTCIceServer`: `[{ urls: ["turn:host:3478?transport=udp"], username, credential }]` |

The game-server only needs TURN if it sits behind NAT itself. Normally it gets a public address (or `bindAddress` plus an open UDP `portRangeBegin`–`portRangeEnd`), and its `iceServers` holds just STUN.

### 15a. STUN only (the default)

Both sides already use Google's public STUN server (`stun:stun.l.google.com:19302`), so nothing needs setting up. On one machine or a LAN, even `"iceServers": []` works, because the local addresses are enough. To use your own STUN, the coturn server below also answers STUN on the same port (`stun:your-host:3478`).

### 15b. A local TURN server with coturn (Docker)

coturn is the standard open-source STUN/TURN server. For local testing, run it as a container next to Redis and Supabase:

```bash
docker run -d --name gp-coturn --restart unless-stopped \
  -p 3478:3478 -p 3478:3478/udp -p 49160-49200:49160-49200/udp \
  coturn/coturn \
  -n --log-file=stdout \
  --listening-port=3478 --min-port=49160 --max-port=49200 \
  --realm=gameportal.local --fingerprint \
  --use-auth-secret --static-auth-secret=dev-turn-secret \
  --external-ip=127.0.0.1
docker ps --filter name=gp-coturn        # "Up ..." (not "Restarting": then read docker logs gp-coturn)
docker logs gp-coturn | grep -E "Version|realm|Relay ports"
#   INFO Coturn Version Coturn-4.18.0 'Gorst'
#   INFO Default realm: gameportal.local
#   INFO Relay ports initialization done
```

This was run on coturn 4.18. It no longer accepts `--no-cli` and `--no-dtls`: the container keeps restarting with `unrecognized option`. Without certificates it starts no TLS listeners anyway (a warning, fine locally). The `ERROR CONFIG: Unknown argument:` line with an empty argument comes from the image and can be ignored. Add `-v` to log every session and allocation.

| Option | Meaning |
|---|---|
| `-p 3478:3478/udp` (+ tcp) | STUN/TURN port |
| `-p 49160-49200:49160-49200/udp`, `--min-port/--max-port` | the relay ports, one per relayed connection; publish exactly this range |
| `--use-auth-secret --static-auth-secret` | no user list: credentials are computed from this shared secret (TURN REST scheme, below) and expire by themselves |
| `--realm` | any name, part of the authentication |
| `--external-ip` | the address players use to reach the relay ports. Locally, `127.0.0.1` (published through Docker Desktop's port mapping). For phones on the LAN, this machine's LAN IP. In production, the server's public IP |
| (no `cert`/`pkey`) | no TLS listeners, fine locally; production adds TLS on 5349 (15e) |

### 15c. Credentials: short-lived, per user (TURN REST scheme)

Never ship a fixed TURN password in a web page: anyone could use your relay. With `use-auth-secret`, a trusted server computes credentials that expire:

```js
import crypto from "crypto";
const username = `${Math.floor(Date.now() / 1000) + 3600}:${userId}`;   // valid for 1 hour
const credential = crypto.createHmac("sha1", TURN_SECRET).update(username).digest("base64");
// -> { urls: ["turn:turn.example.com:3478?transport=udp", "turns:turn.example.com:5349"], username, credential }
```

coturn checks the HMAC with the same secret and refuses expired usernames. Only logged-in players should get them.

**In the shell** its dev server does this (`GET /host/ice`, only for logged-in tabs). Each game session gets the list for its WebRTC channel. It is configured by environment variables:

| Variable | Example | Meaning |
|---|---|---|
| `STUN_URLS` | `stun:stun.l.google.com:19302` (default) | comma list, `""` for none |
| `TURN_URLS` | `turn:127.0.0.1:3478?transport=udp` | comma list |
| `TURN_SECRET` | `dev-turn-secret` | coturn's `static-auth-secret`: short-lived credentials (recommended) |
| `TURN_USERNAME`, `TURN_PASSWORD` | – | fixed credentials instead (coturn `--user`), local tests only |
| `TURN_TTL_SEC` | `3600` | credential lifetime |
| `FORCE_TURN` | `1` | relay only (`iceTransportPolicy: "relay"`): proves the TURN path works |

```bash
TURN_URLS="turn:127.0.0.1:3478?transport=udp" TURN_SECRET=dev-turn-secret FORCE_TURN=1 pnpm shell
curl -s -H 'x-session: x' localhost:5180/host/ice
#  {"iceServers":[{"urls":["stun:stun.l.google.com:19302"]},{"urls":["turn:127.0.0.1:3478?transport=udp"],"username":"<expiry>:player","credential":"..."}],"iceTransportPolicy":"relay"}
```

For the platform itself, the right place is the API: it should return the ICE servers with fresh TURN credentials together with the ws ticket (`POST /api/rooms`, `/ticket`). That is not built yet; until then each game's frontend passes them to the SDK as above.

### 15d. Checking it

**`test/turn-check.mjs`** runs headless Chrome with the shell SDK, **relay only**, against the real game-server transport, and sends actions and state both ways:

```bash
TURN_URL="turn:127.0.0.1:3478?transport=udp" TURN_SECRET=dev-turn-secret node test/turn-check.mjs
#   browser            relay only; local candidates: prflx, relay
#   channel            open through TURN after ~412 ms (pair prflx -> host, rtt 4 ms)
#   over the relay     5 actions in, 5 state updates out
#   TURN CHECK PASSED
TURN_URL=... TURN_SECRET=wrong node test/turn-check.mjs
#   browser            relay only; local candidates: none
#   TURN CHECK FAILED                 (and docker logs gp-coturn: "credentials of user <...> are wrong")
```

With relay-only, every local candidate comes from the TURN allocation. The `prflx` in the selected pair is the relay address as the game-server sees it: Docker Desktop's port mapping rewrites it. On a real TURN host (public IP, host networking) it shows as `relay`.

**In a game:** start the shell with `FORCE_TURN=1` (15c) and play Flappy Duel. The badge must reach **on WebRTC**; with relay-only that is only possible through TURN. In Chrome, `chrome://webrtc-internals` shows the candidate pairs. Verified here with two relay-only players and a full match:
- Flap round trip was 11–12 ms, versus 5–7 ms direct (the relay hop).
- With a wrong secret, coturn refused the credentials, the channel stayed off (`WebRTC retrying…`), and the whole match still ran over the WebSocket.

**Not for node-datachannel clients:** the Node `RTCPeerConnection` polyfill writes TURN credentials into the URL (`turn:user:pass@host`). A TURN REST username (`<expiry>:<user>`) contains a `:`, so it does not parse, and the polyfill does not enforce relay-only either. That is why the check uses Chrome. For the same reason, a game-server behind NAT needs a static coturn user (`--user=gameserver:<password>`, no `:` in the name) in `transport.json`: `"turn:gameserver:<password>@turn.example.com:3478?transport=udp"`.

### 15e. Production TURN

- **Where:** a small VM with a public IP. Run coturn with host networking (`--network host`) rather than Docker port mapping, which is slow for thousands of UDP ports.
- **Config** (`/etc/turnserver.conf`):
  ```
  listening-port=3478
  tls-listening-port=5349
  realm=turn.yourgame.com
  external-ip=<public ip>              # or <public ip>/<private ip> behind cloud NAT
  min-port=49152
  max-port=65535
  use-auth-secret
  static-auth-secret=<long random secret, also in the api>
  fingerprint
  cert=/etc/letsencrypt/live/turn.yourgame.com/fullchain.pem
  pkey=/etc/letsencrypt/live/turn.yourgame.com/privkey.pem
  no-cli
  total-quota=1000                     # max simultaneous relayed sessions
  user-quota=4
  stale-nonce=600
  # never relay into private networks (protects the servers next to it)
  denied-peer-ip=10.0.0.0-10.255.255.255
  denied-peer-ip=172.16.0.0-172.31.255.255
  denied-peer-ip=192.168.0.0-192.168.255.255
  denied-peer-ip=127.0.0.0-127.255.255.255
  ```
- **Firewall:** 3478 udp+tcp, 5349 tcp (TURN over TLS, which gets through networks that only allow HTTPS), and the relay range udp.
- **URLs for clients:** `turn:turn.yourgame.com:3478?transport=udp`, `turn:turn.yourgame.com:3478?transport=tcp`, `turns:turn.yourgame.com:5349?transport=tcp`.
- **Cost:** every relayed player's traffic crosses the TURN server. Watch its bandwidth. Real-time games relay roughly (state size × tick rate) per player.
- **Game-server machines:** a public address, UDP `portRangeBegin`–`portRangeEnd` open, `iceServers` with your own STUN. They only need TURN if they are behind NAT, and then with their own long-lived credentials (a separate coturn `--user`).

## 16. How this machine was set up (Docker, Redis, Supabase, processes)

This is the exact setup that was running while this guide and the tests were written (29 Sep 2026).

**Docker.** Docker Desktop for Linux (context `desktop-linux`) was installed but not running. Its CLI `default` context points to `/var/run/docker.sock`, which does not exist on this machine.

```bash
systemctl --user start docker-desktop
export DOCKER_HOST=unix://$HOME/.docker/desktop/docker.sock      # for docker and the supabase cli
docker ps
```

**Redis.** An existing container was used as is:

| | |
|---|---|
| name | `redis-stack` |
| image | `redis/redis-stack:latest` (Redis + RedisInsight UI on 8001) |
| ports | `0.0.0.0:6379->6379`, `0.0.0.0:8001->8001`: open on every interface, no password |
| restart policy | none: after a Docker restart, run `docker start redis-stack` |
| data | also holds keys of other experiments (the platform's keys are listed in section 3) |

The recommended dedicated container (section 3, `gp-redis` on `127.0.0.1` with `--restart unless-stopped`) was tested on port 6390 and removed again, so the `redis:7` image is present.

**Supabase.** The local project comes from `supabase/config.toml` in the repo. It was started with the reduced service list from section 4. Four containers run and restart with Docker Desktop:

| Container | Port | Purpose |
|---|---|---|
| `supabase_kong_Game_Host_Monorepo` | `0.0.0.0:54321` | API gateway (`SUPABASE_URL`) |
| `supabase_auth_Game_Host_Monorepo` | – | GoTrue: login, users |
| `supabase_db_Game_Host_Monorepo` | `0.0.0.0:54322` | Postgres (`postgres:postgres`) |
| `supabase_rest_Game_Host_Monorepo` | – | PostgREST |

The database has no app tables (section 13, known issues). The auth users were created by the tests and the demo through the admin API:

| User | Password |
|---|---|
| `alice@test.local`, `bob@test.local`, `carol@test.local`, `dave@test.local` | `<name>-password-1` (e.g. `alice-password-1`) |

**TURN.** `gp-coturn` is the coturn container from section 15b (image `coturn/coturn`, 4.18), with restart policy `unless-stopped`. It publishes `3478` (udp+tcp) and relay ports `49160-49200/udp`, uses the shared secret `dev-turn-secret`, and has `external-ip` `127.0.0.1`.

**One account, one connection.** The tests and the demos log in as the dev users (`alice`, `bob`, …). If you are playing as `alice` in your own browser while a test logs in as `alice`, the game-server keeps only the newest connection. Your tab then shows "Opened elsewhere", because the SDK does not reconnect after a `replaced` close. The TURN checks use their own users (`turntest1`, `turntest2`) for this reason.

**Environment.** One file with the local values, sourced before starting anything. It was written like this; the keys come from `supabase status` and are the same on every machine:

```bash
eval "$(DOCKER_HOST=unix://$HOME/.docker/desktop/docker.sock pnpm dlx supabase status -o env | sed 's/^/export SB_/')"
cat > ~/gp-local.env <<EOF
export SUPABASE_URL=$SB_API_URL
export SUPABASE_PUBLISHABLE_KEY=$SB_PUBLISHABLE_KEY
export SUPABASE_SECRET_KEY=$SB_SECRET_KEY
export SERVICE_ROLE_KEY=$SB_SERVICE_ROLE_KEY
export DATABASE_URL=$SB_DB_URL
export REDIS_URL=redis://localhost:6379
export LOG_LEVEL=info
EOF
. ~/gp-local.env
```

**Processes** (each in its own terminal, after `. ~/gp-local.env`):

| Process | Command | Port |
|---|---|---|
| catalog (once, and after adding a game) | `cd apps/game-server && pnpm build:catalog` | – |
| game worker | `cd apps/game-server && WORKER_ID=worker-0 node src/workers/workerMain.js` | – |
| game-server main | `cd apps/game-server && TRANSPORT_MODE=webrtc node src/index.js` (players may then choose WebRTC; without the variable, `transport.json` decides) | 3001 |
| API | `cd apps/api && node src/index.js` | 3000 |
| shell host | `TURN_URLS="turn:127.0.0.1:3478?transport=udp" TURN_SECRET=dev-turn-secret pnpm shell` (TURN as a fallback path; add `FORCE_TURN=1` for relay only) | 5180 |
| Flappy Duel client (in the shell's iframe) | `pnpm flappy` | 4201 |
| transport demo | `pnpm demo:rtc` | 4100 |

**Stopping everything:** Ctrl+C in each terminal, then `pnpm dlx supabase stop`, `docker stop redis-stack` (and `gp-coturn`), and quit Docker Desktop to free its memory.

## 17. Remote Supabase, the login page and Chess (only Redis runs locally)

This is the setup without any local Supabase or Postgres: Auth and Postgres are the hosted Supabase project, and only Redis (Docker `redis-stack`) runs on the machine.

**1. Supabase project** (once). Dashboard → Project Settings → API for the URL and keys, Connect → **Session pooler** for the database URL (the direct `db.<ref>.supabase.co` host is IPv6 only and fails on IPv4 networks). Put them in `packages/config/.env` (gitignored, copy `.env.example`): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL`, `REDIS_URL=redis://localhost:6379`. The secret key and the database password never go into git or the browser.

**2. URL Configuration** (Authentication → URL Configuration). The dev shell's login does not use redirects, so nothing is needed for it. For Google sign-in or email links in `apps/web`: Site URL `http://localhost:5173`, and redirect URLs `http://localhost:5173/**` and `http://localhost:5180/**` (plus the deployed domain with `/**`). "Confirm email" does not matter for the shell: the api creates accounts already confirmed.

**3. The schema.** `pnpm --filter @game-portal/data migrate` applies 001-017 (`migrate:status` lists them). 017 creates the **`chess` schema**, separate from `public`: `chess.matches` (one row per finished game: players, winner, result, reason, final board) and `chess.moves` (every move in order). RLS is on with no policies and the schema is not exposed in Supabase's API settings, so only our direct Postgres connection reaches it.

**4. How a finished game gets there.** The worker publishes a `game.finished` event (the game's final state) to a Redis stream when any match ends (`GameWorker.onMatchFinished`, wired in `workerMain.js`). **`apps/chess-store`** consumes it and writes the chess schema (ignoring other games). The stream entry id is unique in `chess.matches`, so a redelivered event saves nothing twice, and a database outage only delays the save: the event stays pending and is retried. Live games stay in Redis; only finished games are saved. Another game gets its own schema the same way: a migration, and a small consumer of `game.finished`.

**5. Start everything** (every process reads `packages/config/.env`; nothing else needs Supabase or Postgres running):

```bash
docker start redis-stack
cd apps/game-server && pnpm build:catalog                           # once: adds Chess
export MACHINE_ID=local PUBLIC_WS_URL=ws://localhost:3001 TRANSPORT_MODE=webrtc   # webrtc lets players pick it
(cd apps/game-server && WORKER_ID=worker-0 node src/workers/workerMain.js) &
(cd apps/game-server && node src/index.js) &                        # :3001
(cd apps/api && node src/index.js) &                                 # :3000
(cd apps/chess-store && node src/index.js) &                         # saves finished chess games
pnpm shell &                                                         # http://localhost:5180
pnpm --filter chess client &                                         # http://localhost:4202 (loaded by the shell)
```

**6. Play.** Open `http://localhost:5180/auth.html` in two browsers or windows, **Sign up** (email, username, password) once per player, and pick **Chess**. One player creates a room and shares the code, the other joins, the host starts the match. Each player has their own **WebSocket | WebRTC** switch in the toolbar, also in the middle of a game. `host.html?quick` keeps the old quick login for local test users.

**7. Check.** `node test/chess-e2e.mjs` does all of it in two Chrome tabs: sign up, room, a full game (fool's mate) with one player switching WebSocket ↔ WebRTC in the middle, and then checks the rows in `chess.matches` / `chess.moves` (10 checks). Look at the data in Supabase's SQL editor: `select * from chess.matches order by created_at desc;`.

Notes: the `/api/auth/devs/*` routes exist only while `NODE_ENV` is not `production`; the test accounts are `chess-e2e-*@test.local`; rotate the secret key and database password if they were ever pasted anywhere.
