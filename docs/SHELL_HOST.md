# The shell host: games in an iframe, talking to the platform through ConsoleSDK

This is the intended platform flow, working end to end:

```
 game page (in an iframe)        e.g. apps/flappy-duel/client        http://localhost:4201
   │  ConsoleSDK (packages/console-sdk): postMessage [Opcode, data]
   ▼
 shell host (apps/shell, host.html)                                   http://localhost:5180/host.html
   │  login + game list + the iframe + the player's WebSocket | WebRTC switch
   │  GameSession.js: answers the SDK, owns the connection, translates both ways
   ├─ REST (through its dev server) ──▶ platform api :3000   login, create room, tickets, leave, kick
   └─ SocketManager + RtcTransport ──▶ game-server :3001    websocket (+ WebRTC DataChannel)
                                          └─ redis bus ──▶ game worker: the game's backend plugin
```

The game never touches the network, a login or a ticket. It calls SDK commands (`createRoom`, `joinRoom`, `startMatch`, `sendAction`, …) and listens to SDK events (`MATCH_JOINED`, `MATCH_STATE_UPDATE`, …).

## Run it

With the stack running (`docs/SETUP.md` 3-7):

```bash
. ~/gp-local.env        # SUPABASE_URL + SERVICE_ROLE_KEY enable the one-click dev logins
pnpm shell              # the shell host         -> http://localhost:5180/host.html
pnpm flappy             # the Flappy Duel client -> http://localhost:4201 (loaded by the shell)
```

To play:
1. Open `http://localhost:5180/host.html` in two browsers (or a normal and a private window). Each keeps its own login, per tab.
2. Log in (e.g. **Alice** and **Bob**), then press **Play** on Flappy Duel.
3. In the game: **Create a room** in one, **Join** with the code in the other, and the host presses **Start match**.
4. Each player picks **WebSocket** or **WebRTC** in the shell's toolbar, any time. The badge shows what is really in use, plus the flap round trip.

For STUN/TURN, start the shell with `TURN_URLS`/`TURN_SECRET` (see below and `docs/SETUP.md` 15).

## Files

`apps/shell` has two pages on the same bridge:
- **`/play/`** (`index.html`, `src/play/PlayApp.jsx`): what `apps/web` opens (`/play/?gameId=<uuid>[&roomCode=…]`). Served under web's origin, it uses web's Supabase login (a Bearer token to the api) and loads the game from the api catalog (`games.metadata.frameUrl`; `?frameUrl=` overrides it in dev).
- **`host.html`**: the dev host page below (its own logins, two tabs = two players, a fixed game list). The tests use it.

| File | What |
|---|---|
| `apps/shell/host.html`, `src/host/main.jsx` | the host page's entry |
| `apps/shell/src/host/HostApp.jsx`, `host.css` | the dev page: login, game list |
| `apps/shell/src/host/GameView.jsx` | one hosted game: its GameSession, the iframe, transport switch, status badges (both pages) |
| `apps/shell/index.html`, `src/main.jsx`, `src/play/PlayApp.jsx` | the `/play/` page |
| `apps/shell/src/host/GameSession.js` | **the bridge**: the SDK protocol ⇄ platform api + game-server socket |
| `apps/shell/src/host/platformApi.js` | api calls (rooms, tickets, leave, kick, profile, energy, invites, singleplayer runs, the game catalog), 202 polling; a per-tab session (dev page) or a Bearer token (`/play/`) |
| `apps/shell/src/host/games.js` | the games the shell can host (catalog id + where the client is served) |
| `apps/api/src/routes/rtc.js` | `GET /api/rtc/ice`: STUN/TURN + short-lived TURN credentials for `/play/` (same settings as the dev page's `/host/ice`: `STUN_URLS`, `TURN_URLS`, `TURN_SECRET`, …) |
| `apps/shell/vite.host.config.js` | dev server: the host page plus its server side (`/host/session/*` login, `/host/ice` STUN/TURN, `/api/*` proxy) |
| `packages/shared/serverSchemas.js` | **new zod schemas**: the game-server's messages to clients (`ROOM_JOINED`, `MATCH_STATE_UPDATE`, `ACTION_RESULT`, …), the frame launch parameters, a hosted game |
| `apps/shell/src/socket/socketManager.js`, `rtcTransport.js` | the connection (reused) |
| `apps/flappy-duel/client/` | the game page: ConsoleSDK only |

The existing SDK is used unchanged: `ConsoleSDK.js`, `schema.js` (`CommandSchemas`, `ResponseSchemas`, `EventSchemas`), `constants.js`. The shell answers in exactly those shapes, and ConsoleSDK validates them.

## The protocol, as the shell implements it

**Handshake.**
1. The shell builds the iframe URL with `?frameId=<uuid>&token=<random secret>`.
2. ConsoleSDK sends `[HANDSHAKE, {v, token, frameId, clientId, roomCode, sdkVersion}]`.
3. The shell accepts the first handshake that comes from the game's origin with this `frameId` and `token`, and binds that window. From then on, only that window and origin are listened to.
4. The shell answers with the event `READY {sessionId, player, serverTime, sdkVersion}`.

The handshake can arrive before the iframe's `load` event, so binding happens on the handshake itself.

**Commands** (`[FRAME, {cmd, args, nonce}]`) are answered with `[FRAME, {cmd, nonce, data, error}]`. The error has the shape `{code, message, category, retryable}`:

| SDK command | The shell does | Answers when |
|---|---|---|
| `GET_USER` | `GET /api/users/getUser` (the platform profile) | the api answers |
| `ENERGY_STATUS` | `GET /api/users/getEnergy` | the api answers |
| `SEND_INVITE` | `POST /api/invites/room {targetUserId, roomCode}` for the current room | the api answers |
| `START_MATCHMAKING` | `POST /api/matchmaking/join {gameId, criteria}`, then polls `GET /api/matchmaking/:ticketId`; when matched it joins the room like `JOIN_ROOM` and emits `ROOM_JOINED` + `ROOM_STATE_UPDATE`. A failed or expired ticket is queued again (3 times in a row at most) | the api answers (the match comes later) |
| `CANCEL_MATCHMAKING` | stops polling, `POST /api/matchmaking/cancel {ticketId}` (`success: false` once matched) | the api answers |
| `START_SESSION` | `POST /api/singleplayer/sessions {gameId}`; an open run is abandoned first | the api answers |
| `END_SESSION` | `POST /api/singleplayer/sessions/:id/end {completed, score?, metadata?}`; closing the game abandons an open run | the api answers |
| `CREATE_ROOM` | `POST /api/rooms {gameId}` (+ ticket if deferred), connects the socket | `ROOM_JOINED` arrives |
| `JOIN_ROOM` | `POST /api/rooms/:code/ticket`, connects; refuses a room of another game | `ROOM_JOINED` arrives |
| `GET_ROOM_STATE` | from the last room | at once |
| `LEAVE_ROOM` | disconnects, `POST /api/rooms/:id/leave` | at once |
| `KICK_PLAYER` | `POST /api/rooms/:id/kick` | the api answers |
| `START_MATCH` | socket `START_MATCH` | `MATCH_JOINED` (a server `ERROR`, e.g. E2007, rejects it) |
| `SEND_ACTION` | socket `SEND_ACTION {actionId, sequence, payload}` (over the DataChannel when WebRTC is on) | `ACTION_RESULT` with that sequence |
| `LEAVE_MATCH` | socket `LEAVE_MATCH` | `MATCH_LEFT` |
| `GET_MATCH` | socket `GET_MATCH` | the snapshot `MATCH_STATE_UPDATE` |
| others (lobby, ads, purchases) | answered `UNKNOWN_COMMAND` | – |

**Game-server messages → SDK events.** Each message is validated with `serverSchemas.js` first; invalid ones are dropped with a warning. Messages of another room are ignored.

| Game-server | SDK event |
|---|---|
| `ROOM_PLAYER_JOINED {userId, room}` | `ROOM_PLAYER_JOINED {roomId, player}` + `ROOM_STATE_UPDATE` |
| `ROOM_PLAYER_LEFT` / `ROOM_PLAYER_KICKED` | the same names in the SDK shapes (+ `ROOM_STATE_UPDATE`) |
| `ROOM_CLOSED {reason: host_left}` | `ROOM_CLOSED` |
| `ROOM_CLOSED {reason: deleted_by_host}` | `DISCONNECTED {code: 4004, reason: "deleted_by_host"}`: the SDK's `ROOM_CLOSED.reason` enum has no such value |
| `MATCH_JOINED {playerIds, startedAt}` | `MATCH_JOINED {players, startedAt, initialState}`: held until the first state arrives, which becomes `initialState` (max 1 s) |
| `MATCH_STATE_UPDATE {sequence, gameState, events, snapshot}` | `MATCH_STATE_UPDATE {matchId, sequence, gameState, timestamp}` (`events` and `snapshot` are not in the SDK schema) |
| `MATCH_ENDED` | `MATCH_ENDED` |
| `PLAYER_LEFT` / `PLAYER_CONNECTION_LOST` / `PLAYER_CONNECTION_RESTORED` | the same names |
| `LOADING` / `LOADED` | `LOADING {reason}` / `LOADED {durationMs}` |
| socket `RECONNECTING` / final close | `RECONNECTING` / `DISCONNECTED {code, reason, canReconnect: false}` |

Players are sent as the SDK's full `PlayerProfile`. The platform has no public profiles yet, so the own player gets the login name and others `player-<id>`.

**Everything the shell sends is checked against the SDK's schemas before it goes out.** A mismatch is logged as a shell bug and not sent.

## Security

- **Origins:** the shell only listens to the game's origin, and only to the bound window. It only posts to that origin.
- **Frame token:** only the iframe the shell launched knows its secret `token`, so no other frame or window can bind.
- **Sandbox:** `sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`. Without `allow-forms`, the browser silently blocks every form submit inside the game; the Join form did nothing until this was added.
- **Session:** the api session stays in the shell (per tab). The game never sees a login or a ticket.
- **TURN credentials:** short-lived per player, only for logged-in tabs (`/host/ice`).

## Tests

| | |
|---|---|
| `test/unit/shell-host.test.mjs` (in `pnpm test`) | GameSession with a fake frame, api and socket: handshake binding (wrong origin or token ignored), refusals, CREATE/JOIN/START/SEND/LEAVE/GET, server errors, room filtering, closes. Every event and reply is checked against `EventSchemas` / `ResponseSchemas` |
| `test/shell-iframe-check.mjs` | real browsers: two shell tabs, Flappy Duel in the iframes, the whole stack; tab A on WebRTC, tab B on WebSocket in the same match; A must win. Passed (flap round trip 6–10 ms) |

## Not covered yet

- **Other commands:** the lobby, ads and purchases (`JOIN_LOBBY`, `SHOW_AD_BREAK`, `PURCHASE_ITEM`, …) are answered `UNKNOWN_COMMAND`; the api has no endpoints for them yet.
- **Matchmaking failures:** the SDK has no event for "matchmaking gave up", so after 3 failed tickets the shell only logs it; the game still thinks it is queued (it can cancel and start again).
- **Rematch:** the game-server leaves a room `ENDED` after a match, so a rematch means a new room.
