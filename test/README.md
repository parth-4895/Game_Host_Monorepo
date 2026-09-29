# test/

Tools for trying and checking the game-server's realtime transports (WebSocket and WebRTC DataChannel).
They use the client SDK from the shell: `apps/shell/src/socket/socketManager.js` + `rtcTransport.js`.

| | What | Run |
|---|---|---|
| `demo/` | Browser demo: two clients play tic-tac-toe; switch between WebSocket and WebRTC | `pnpm demo:rtc` |
| `rtc-e2e.mjs` | Headless end-to-end test of the transport, no browser needed | `pnpm test:rtc` |
| `fullstack-smoke.mjs` | One real match through the **whole stack** (local Supabase login → API → game-server → worker), two players on the shell SDK | `node test/fullstack-smoke.mjs` |

The demo and `rtc-e2e.mjs` need only Node 24 and `pnpm install`: no Redis, Supabase, API or worker process. `fullstack-smoke.mjs` needs the stack running; see `docs/SETUP.md` sections 7 and 8.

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
