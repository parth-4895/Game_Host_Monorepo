# Flappy Duel

A two-player Flappy Bird built on the game platform. Both birds fly the same course of pipes; each bird is flapped by its own player. The last bird flying wins.

This folder is the reference for building a real game on the platform. It shows how the pieces split:

```
apps/flappy-duel/
├── backend/1.0.0/            THE GAME (server side): run by the game-server's worker
│   ├── manifest.json         sync_tick, 30 ticks/s, 2 players
│   └── server/index.js       physics, pipes, scoring, win rules (a pure game plugin)
├── frontend/                 THE CLIENT: what the players open in the browser
│   ├── server.mjs            small web server: serves the page, forwards /api to the platform api
│   └── public/               index.html, app.js (screens, network), render.js (canvas), style.css
├── test/backend.test.mjs     the game rules, loaded the way the worker loads them
└── package.json              workspace package (zod, game-plugin-sdk for the backend)

apps/game-server/games/flappy-duel -> ../../flappy-duel/backend     (symlink: registers the game)
```

## How it runs

```
 browser (app.js)                       frontend/server.mjs :4200              platform api :3000
   login, create room, ticket  ───────▶  /session/*, /api/* proxy  ─────────▶  Supabase auth, Redis stream
                                                                               └▶ game-server creates the room
 browser  ═══ websocket (+ WebRTC DataChannel in webrtc mode) ═══▶  game-server main :3001
   SEND_ACTION {flap:true}                                            │ redis bus
   ◀── MATCH_STATE_UPDATE ×30/s  ◀────────────────────────────────── game worker: FlappyDuel.onTick()
```

- **The server is authoritative.** The worker calls `onTick()` 30 times a second, and every player gets the new state (`MATCH_STATE_UPDATE`). A flap is a `SEND_ACTION { flap: true }`, and the plugin decides what it does. The browser only sends flaps and draws.
- **Rendering:** states arrive about 30 times a second. `render.js` draws at 60 fps, 60 ms in the past, blending the two states around that moment so the birds and pipes move smoothly.
- **Transport, switchable per player:** the client uses the platform SDK (`apps/shell/src/socket/socketManager.js`). The **WebSocket | WebRTC** switch above the canvas picks how *your* flaps and states travel. It's remembered in the browser and can be flipped at any time, even mid-match (`socket.setWebrtc(on)`).
  - WebSocket: everything over the WebSocket.
  - WebRTC: flaps and states over a DataChannel; the WebSocket still carries the rest.

  The badge next to it shows what is really in use: `on WebRTC`, `connecting WebRTC…`, `on WebSocket`, or `server: websocket only`. The last one means the game-server does not allow WebRTC; set `"mode": "webrtc"` in `packages/config/transport.json`, or start it with `TRANSPORT_MODE=webrtc`. This is a real-time game, so **WebRTC is recommended**.
- **Sessions:** the frontend server gives each tab its own API session (kept in `sessionStorage`). Two tabs of one browser can therefore play as two different users.
- **Reconnect:** after a dropped connection the SDK reconnects with the reassumption token from `HANDSHAKE_COMPLETE` and gets a snapshot. A dropped player's bird keeps flying (and crashes); leaving is a forfeit.

## Rules (backend/1.0.0/server/index.js)

| | |
|---|---|
| Start | 3 s countdown; both birds in the middle, pipes coming in from the right |
| Flap | sets the bird's vertical speed to −440 (gravity 1500/s²) |
| Pipes | gap of 170, every 250 units; the speed goes up 2 % per pipe passed (max 320/s) |
| Out | touching a pipe, the ground or the ceiling |
| Win | the last bird flying; both out on the same tick → higher score, same score → draw; leaving → forfeit |

The course comes from a seeded random generator stored in the game state. The plugin stays pure and deterministic, so a worker crash restore continues with exactly the same pipes.

## Run it

The platform stack must be running (`docs/SETUP.md` sections 3-7). Then:

```bash
cd apps/game-server && pnpm build:catalog      # once: adds Flappy Duel to the catalog
# restart the game worker and main so they load the new catalog

# the frontend server (SUPABASE_URL + SERVICE_ROLE_KEY enable the one-click dev logins)
pnpm flappy                                     # = node apps/flappy-duel/frontend/server.mjs
```

Open **http://localhost:4200** in two tabs (or two browsers or devices):
1. Tab 1: **Alice**, then **Create a room**. It shows the room code.
2. Tab 2: **Bob**, then enter the code and **Join**. Tab 1 now says "Rival is here".
3. Tab 1: **Start match**. Flap with Space, ↑, a click or a tap.

To offer WebRTC, the game-server must allow it: `"mode": "webrtc"` in `packages/config/transport.json` (applies within a second), or start the game-server main with `TRANSPORT_MODE=webrtc`. Then each player picks **WebSocket** or **WebRTC** above the game. The badge shows `on WebRTC` in green once the channel is open.

STUN/TURN for players behind strict NATs is covered in `docs/SETUP.md` 15. The frontend server hands each logged-in tab its ICE servers and short-lived TURN credentials (`GET /ice`):

```bash
TURN_URLS="turn:127.0.0.1:3478?transport=udp" TURN_SECRET=dev-turn-secret pnpm flappy     # + FORCE_TURN=1: relay only
```

Options: `PORT` (4200), `HOST` (`0.0.0.0` for phones on the LAN; the game-server's `PUBLIC_WS_URL` must then be reachable from them too), `API_URL`.

## Tests

```bash
pnpm --filter flappy-duel test      # the rules: physics, scoring, win/draw/forfeit, determinism, restore
pnpm test                           # includes them
```

Verified end to end: two headless Chrome tabs log in as alice and bob, create and join a room, and play a full match through the real stack.
- WebSocket mode: flap round trip 5–7 ms.
- WebRTC mode: both channels open, all 604 state updates and 23 flaps over the DataChannel, 0 fallbacks.
- Switching mid-match: alice flipped to WebSocket (channel closed, her states over the WebSocket) and back to WebRTC (a new channel) while bob stayed on WebRTC. The match went on uninterrupted, with no fallbacks counted.

## Making your own game like this

1. Copy the folder layout: `backend/<version>/manifest.json` + `server/index.js`, and a `package.json` with `zod` and `game-plugin-sdk`.
2. Link it in: `ln -s ../../<your-game>/backend apps/game-server/games/<your-game>`, then `pnpm install` and `pnpm build:catalog`.
3. Write the frontend against the API (`/api/rooms`, `/api/rooms/:id/ticket`) and the SDK (`SocketManager`). `frontend/public/app.js` is a complete example: screens, the 202 polling, reconnect, error codes.
4. Test the rules like `test/backend.test.mjs`: through the catalog and a `RoomRuntime`, as the worker runs them.
