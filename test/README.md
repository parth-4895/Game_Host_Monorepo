# test/

Tests for the game pipeline, plus a demo of the realtime transports (WebSocket and WebRTC DataChannel).
The clients use the SDK from the shell: `apps/shell/src/socket/socketManager.js` + `rtcTransport.js`.
Everything uses Node's built-in test runner; there are no extra dependencies.

| Command | What | Needs |
|---|---|---|
| `pnpm test` | `test:unit` + `test:rtc`: run before every commit | Node 24, `pnpm install` |
| `pnpm test:unit` | `unit/` + `apps/flappy-duel/test/`: the pipeline's and the example game's rules without any infrastructure (66 tests, about 1 s) | nothing |
| `pnpm test:rtc` | `rtc-e2e.mjs`: the webrtc transport end to end (real DataChannels, both modes) | nothing |
| `pnpm test:stack` | `stack/`: the whole pipeline through the real services (34 tests, about 25 s) | the running stack (`docs/SETUP.md` 3-7) |
| `node test/shell-iframe-check.mjs` | the intended flow in real browsers: two shell tabs, Flappy Duel in their iframes, one on WebRTC and one on WebSocket, a full match (`docs/SHELL_HOST.md`) | the stack, `pnpm shell`, `pnpm flappy`, Chrome |
| `node test/turn-check.mjs` | a STUN/TURN server: headless Chrome relay-only through TURN to the real transport (`docs/SETUP.md` 15d) | a TURN server (`TURN_URL`, `TURN_SECRET`), Chrome |
| `node test/fullstack-smoke.mjs` | one match on the full stack, printed step by step | the running stack |
| `pnpm demo:rtc` | `demo/`: browser demo, two clients, transport switch | nothing |

## The test suite

Tests marked **todo** describe behaviour the pipeline should have but does not yet. They run and are reported as `todo`, but do not fail the run. Remove the `todo` option when the feature lands.

### `unit/`: no Redis, no Supabase, no processes

| File | Checks |
|---|---|
| `shell-host.test.mjs` | the shell host's bridge (`GameSession`): handshake binding (origin, frame token), SDK commands → api/socket → replies, server messages → SDK events, errors, room filtering; every reply and event checked against the SDK's own schemas |
| `dispatcher.test.mjs` | messages reach the user's socket; a room's messages only a socket of that room (no cross-room leak); ERROR without a room still arrives |
| `errors.test.mjs` | every error code unique (`E####`), with a status and a message; clients only ever get `{code}` |
| `catalog.test.mjs` | manifest rules (turnConfig for `sync_state`, tickConfig for `sync_tick`, player limits, uuid); broken versions skipped without breaking the catalog; latest version by semver; duplicate gameIds; plugin contract (E6005); the loader loads both example games and validates payloads |
| `game-runtime.test.mjs` | tic-tac-toe in a `RoomRuntime`, as the worker runs it: initial state, a move, every refusal (E3007 out of turn / taken, E3006 payload, E3005 old sequence, E3003 not a player, E3004 after leaving), win, draw, forfeit, snapshot → restore; the tick fixture game (onTick, versions, actions) |
| `handle-message.test.mjs` | the gate for client messages: >10KB E1009, bad json E1010, unknown command E1011, bad envelope E1012, host/phase rules E2005/E2006, refused actions answered as ACTION_RESULT, worker down E3002, strict per-socket order, RTC signaling refused in websocket mode (E8001/E8003/E8010) |
| `transport.test.mjs` | `transport.json` is committed as websocket; defaults, merge, bad mode, `TRANSPORT_MODE`; the SDK's stale-update drop, snapshot, hold until MATCH_JOINED, rematch, E3005 swallowing, no signaling leaking to the game |

`fixtures/games/tick-counter/` is a minimal real-time (`sync_tick`) game used by these tests. It has no imports, so it can live outside the workspace.

### `stack/`: the real services

Start the stack first (`docs/SETUP.md` 3-7), with `SUPABASE_URL` + `SERVICE_ROLE_KEY` set so the test users (alice, bob, carol, dave `@test.local`) are created. The files run one after another.

| File | Checks |
|---|---|
| `1-api.test.mjs` | `/health`; 401 without login; create room (201, one-time ticket); 400 E5008 / 422 E6001; Idempotency-Key; 404 E2001 / E5006 |
| `2-join.test.mjs` | handshake order; a ticket works once (E1003); bad upgrades (E1001/E1002/E1003); full room (E2002); the host is told when a guest joins (`ROOM_PLAYER_JOINED`); rejoin before the match |
| `3-match.test.mjs` | start rules (E2005/E2007); MATCH_JOINED + initial state; a move; every refused action over the real pipeline; GET_MATCH snapshot; win, draw, no moves after the end (E2006); two matches at once stay apart |
| `4-reconnect-leave.test.mjs` | resume with the reassumption token (snapshot, play on); token single use (E1004); short drop invisible (soft ghost); long drop → PLAYER_CONNECTION_LOST / RESTORED (takes ~10 s); LEAVE_MATCH and api leave → forfeit, no way back (E2004); a socket only gets its own room's events |
| `5-room-commands.test.mjs` | leave (guest 4002, host closes the room 4004); kick (host only, not self, 4003); no kick/delete during a match; delete → ROOM_CLOSED, room not joinable |
| `6-transport.test.mjs` | a whole match with the shell SDK in **websocket** mode and in **webrtc** mode (switches `packages/config/transport.json` live and restores it): who carried what, channels opened, no fallbacks. Skipped when the game-server runs with `TRANSPORT_MODE` set (it then ignores the file) |

Not covered yet (need process control): worker crash recovery, main process restart, multiple workers.

## The demo

```bash
pnpm demo:rtc                      # = node test/demo/server.mjs
# options: --mode webrtc|websocket (default webrtc)  --port 4100  --host 127.0.0.1
```

Open **http://localhost:4100**. The page shows two clients (alice and bob), each one its own `SocketManager`.

1. Press **Connect** on both. The badges show `WS: open`. In webrtc mode the RTC badge also goes `negotiating → ready`.
2. Press **Start match** on alice (the host), then play by clicking the board.
3. Each client's log tags every message with the transport it used:
   - **RTC**: over the DataChannel (`MATCH_STATE_UPDATE`, `SEND_ACTION`)
   - **WS**: over the WebSocket (handshake, room events, `ACTION_RESULT`, `MATCH_ENDED`, …)
   - **SDK**: from the SDK itself

   The counters show how many state updates and moves went each way.

What to try:

| Control | What it shows |
|---|---|
| **Server transport** WebSocket / WebRTC | Rewrites the server's transport config (`test/demo/.transport.json`, watched like `packages/config/transport.json`). Applies to **new** connections: disconnect and connect a client. In WebSocket mode the offer is refused (`E8001`), the RTC badge says `disabled`, and everything is tagged WS. |
| **offer WebRTC** checkbox (per client, before connecting) | A client that never offers stays on the WebSocket even when the server is in webrtc mode. |
| **Channel packet loss** slider | The server drops that share of DataChannel messages in both directions. Moves are resent (the round trip jumps to ~150 ms, the resend count goes up). A lost final state update comes back over the WebSocket through the reliable tail (`tailOut` in the server line). The board never freezes. |
| **Kill channel** | Closes that player's DataChannel on the server. The client gets `RTC_FALLBACK`, keeps playing over the WebSocket, and renegotiates after 1 s. |
| Stop the server mid-match and start it again, or reload one tab | Reconnect: a player who reconnects with the same name gets a snapshot of the running match. |

Other layouts:
- `http://localhost:4100/?clients=1&name=bob&room=ABC`: one client per tab or browser.
- `--host 0.0.0.0`: open it from a phone on the same network (`http://<your-ip>:4100/?clients=1&name=phone`).

### What is real and what is stood in

The realtime path is the real game-server code:
- `createRealtimeTransport`: `RtcManager`, `FastPath`, the mode switch
- `HandleMessage`: size / allowlist / zod / phase checks, the RTC signaling commands, per-socket ordering
- `MessageDispatcher` and `ConnectionRegistry`
- the real tic-tac-toe plugin running in a `RoomRuntime`

Replaced by small in-memory stand-ins in `demo/server.mjs`:

| Real | Demo |
|---|---|
| API login + one-time ws tickets | `?user=<name>&room=<code>` on the socket url |
| Rooms in Redis | a `Map` |
| Game worker process behind the Redis bus | the `RoomRuntime` runs in the same process |
| Room stays `ENDED` after a match | goes back to `waiting` so the host can start a rematch |

For the full stack (Redis, local Supabase, API, worker) see `docs/Game_Server_Setup_and_WebRTC.docx`, Part A.

## The headless test

```bash
pnpm test:rtc      # both modes
node test/rtc-e2e.mjs            # webrtc mode only
node test/rtc-e2e.mjs websocket  # websocket mode only
```

It connects the shell's `SocketManager` to the real transport, `HandleMessage` and `MessageDispatcher`, using `node-datachannel`'s `RTCPeerConnection` polyfill in place of a browser.

It checks:
- negotiation
- actions and state updates over the channel, in order
- the reliable tail for a lost final state update
- dropped actions being resent
- the duplicate `E3005` answer being swallowed
- stale updates dropped, snapshots always applied
- updates held until `MATCH_JOINED`
- a server-side channel kill: fallback, then renegotiation
- reconnect with an unsettled action
- live mode switches in both directions
- that no signaling or `E8xxx` messages leak to the game

It exits non-zero on failure.
