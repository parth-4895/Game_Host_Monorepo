# Flappy Duel

A two-player Flappy Bird built on the game platform. Both birds fly the same course of pipes; each bird is flapped by its own player. The last bird flying wins.

This folder is the reference for building a real game on the platform. The game plays inside the platform shell's iframe and talks to the platform only through **ConsoleSDK**.

```
apps/flappy-duel/
├── backend/1.0.0/            THE GAME'S SERVER SIDE: run by the game-server's worker
│   ├── manifest.json         sync_tick, 30 ticks/s, 2 players
│   └── server/
│       ├── index.js          physics, pipes, scoring, win rules (a pure game plugin)
│       └── world.js          the world's constants, shared with the client
├── client/                   THE GAME'S CLIENT: the page the shell loads in its iframe
│   ├── index.html
│   └── src/
│       ├── main.js           ConsoleSDK: rooms, match, flaps (SEND_ACTION), events
│       ├── render.js         canvas, interpolated between server states
│       └── style.css
├── vite.config.js            serves / builds the client (port 4201)
├── test/backend.test.mjs     the game rules, loaded the way the worker loads them
└── package.json              workspace app: zod + game-plugin-sdk (backend), @parthgoyal123/console-sdk + vite (client)

apps/game-server/games/flappy-duel -> ../../flappy-duel/backend     (symlink: registers the game)
```

## How it runs

```
 client/ (iframe) ──ConsoleSDK──▶ shell host (apps/shell) ──REST──▶ platform api :3000
                                      │                               login, rooms, tickets
                                      └──websocket (+ WebRTC)──▶ game-server :3001 ──bus──▶ worker: backend/
   sdk.sendAction("flap", {flap: true}, seq)        ─▶ SEND_ACTION
   sdk.on("MATCH_STATE_UPDATE") ×30/s               ◀─ the worker's FlappyDuel.onTick()
```

- **The server is authoritative.** The worker calls `onTick()` 30 times a second, and every player gets the new state. A flap is a `SEND_ACTION`; the plugin decides what it does.
- **The client only uses ConsoleSDK:**
  - `createRoom`, `joinRoom`, `getRoomState`, `startMatch`, `sendAction`, `leaveRoom`
  - the events `ROOM_STATE_UPDATE`, `MATCH_JOINED` (with the initial state), `MATCH_STATE_UPDATE`, `MATCH_ENDED`, `DISCONNECTED`, …
  - no login, no API calls, no socket
- **The shell** (see `docs/SHELL_HOST.md`) does the login, the rooms and the connection. It also has the **WebSocket | WebRTC** switch: each player picks how their flaps and states travel, any time, even mid-match. WebRTC is recommended for this real-time game; the game-server must allow it (`transport.json` `"mode": "webrtc"`, or `TRANSPORT_MODE=webrtc`).
- **Rendering:** `render.js` draws at 60 fps, 60 ms in the past, blending the two server states around that moment so birds and pipes move smoothly. The wing flaps while a bird is rising fast.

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

With the platform stack running (`docs/SETUP.md` 3-7):

```bash
cd apps/game-server && pnpm build:catalog      # once: adds Flappy Duel (restart worker + main)
. ~/gp-local.env                               # dev logins (SUPABASE_URL, SERVICE_ROLE_KEY)
pnpm shell                                     # the platform shell -> http://localhost:5180/host.html
pnpm flappy                                    # this game's client -> http://localhost:4201 (loaded by the shell)
```

Open **http://localhost:5180/host.html** in two browsers (or a normal and a private window):
1. Log in (**Alice** / **Bob**) and press **Play** on Flappy Duel.
2. Player 1: **Create a room**. The room code shows above the game.
3. Player 2: enter the code and **Join**. Player 1 now sees "Rival is here" and presses **Start match**.
4. Flap with Space, ↑, a click or a tap.

Opening `http://localhost:4201` directly shows "Open Flappy Duel from the Game Portal": the game needs the shell.

## Tests

```bash
pnpm --filter flappy-duel test         # the rules: physics, scoring, win/draw/forfeit, determinism, restore
pnpm test                              # includes them
node test/shell-iframe-check.mjs       # the whole flow in real browsers (shell + this client + the stack)
```

Verified end to end:
- **Inside the shell:** two Chrome tabs as two players, the room created and joined from inside the iframe, a full match. Player A was on WebRTC and player B on the WebSocket in the same match, with flap round trips of 6–10 ms. The right player won, and "Back to lobby" left the room.
- **Earlier, the transport on its own:**
  - all 604 states and 23 flaps over the DataChannel, with 0 fallbacks
  - switching mid-match
  - relay-only through a TURN server

## Making your own game like this

1. **Server side:** `backend/<version>/manifest.json` + `server/index.js` (a pure plugin; `docs/SETUP.md` 10), and a `package.json` with `zod` and `game-plugin-sdk`.
2. **Register it:** `ln -s ../../<your-game>/backend apps/game-server/games/<your-game>`, then `pnpm install` and `pnpm build:catalog`.
3. **Client:** a page using `new ConsoleSDK(<gameId>)`. Wait for `sdk.ready()`, then use the room/match commands and events as `client/src/main.js` does. Define `process.env.NODE_ENV` in its bundler (see `vite.config.js`).
4. **Add it to the shell:** an entry in `apps/shell/src/host/games.js` (the catalog `gameId` and the client's URL).
5. **Test the rules** like `test/backend.test.mjs`, through the catalog and a `RoomRuntime` as the worker runs them.
