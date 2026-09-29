# The WebRTC transport in detail

## R1. Design decisions

- **Client ↔ game-server, not player ↔ player.** The server stays authoritative: anti-cheat, the plugin model and reconnection all depend on it. Peer-to-peer fits voice or video chat later, not game state.
- **The WebSocket stays.** It carries signaling, the handshake, commands, room events, the ghost/reconnect logic and everything that must arrive. WebRTC only adds a faster lane.
- **Automatic fallback.** If the channel cannot open or dies, the connection keeps working over the WebSocket. The player notices nothing but a little more latency.
- **Channels end in the main process.** Main already owns the player's socket and forwards to the worker over the bus. Ending channels in the worker is a later optimisation.
- **Library: `node-datachannel`**, bindings to libdatachannel (DataChannels only, maintained, prebuilt binaries). It is an optional dependency, loaded only when the first offer arrives in webrtc mode. Browsers use their built-in `RTCPeerConnection`.

| Message | Direction | websocket mode | webrtc mode (channel open) |
|---|---|---|---|
| MATCH_STATE_UPDATE | server → client | WebSocket | DataChannel (+ reliable tail over the WebSocket when nothing newer follows) |
| SEND_ACTION | client → server | WebSocket | DataChannel (the WebSocket is also accepted) |
| ACTION_RESULT, MATCH_JOINED, MATCH_ENDED, errors, room and ghost events | server → client | WebSocket | WebSocket (must arrive) |
| START_MATCH, LEAVE_MATCH, GET_MATCH, signaling | client → server | WebSocket | WebSocket |

## R2. Where the code lives

```
apps/game-server/src/transports/
├── index.js               createRealtimeTransport(): config + RtcManager + FastPath
├── transportConfig.js     reads + watches packages/config/transport.json (mode, webrtc settings)
└── webrtc/
    ├── rtcCommands.js     RTC_OFFER / RTC_ICE_CANDIDATE / RTC_CLOSE with their own zod schemas
    ├── RtcManager.js      one peer per player socket: answer, ICE, channel, timeout, fallback, stats
    └── FastPath.js        outgoing: listed types over the open channel, else the websocket; reliable tail
apps/shell/src/socket/
├── socketManager.js       the client's websocket (reconnect, queue) + send(); wires RtcTransport in
└── rtcTransport.js        client side: offer, ICE, fallback/retry, action resend, stale/held state
packages/config/transport.json      the switch
packages/errors/errorCatalog.js     E8001-E8010
test/                               demo, headless transport test, full-stack smoke test
```

The existing server pipeline has three optional hooks. Each does nothing when the transport is not in use:

| Hook | What it does | In websocket mode |
|---|---|---|
| MessageDispatcher: optional fastPath | `sendTo` asks the fast path first, then uses the websocket as before | the fast path never sends (no channels) |
| HandleMessage: optional extraCommands | adds the RTC signaling commands, validated by their own schemas. Channel messages reuse the same size / allowlist / zod / phase checks and the per-player ordering | offers answered with E8001 |
| ConnectionManager: optional onSocketClosed | closes the player's peer when the socket closes | no peer to close |

## R3. How a connection is set up

```
client (shell SDK)                                  game-server main
  │  (already connected + authenticated over the websocket, HANDSHAKE_COMPLETE received)
  │  createDataChannel("fast", {ordered:false, maxRetransmits:0})
  │  createOffer / setLocalDescription
  │── RTC_OFFER {sdp, type:"offer"} ──────────────────▶│  mode webrtc? load lib, new PeerConnection
  │                                                     │  setRemoteDescription(offer)
  │◀───────────────────── RTC_ANSWER {sdp, type} ───────│
  │── RTC_ICE_CANDIDATE {candidate, mid} ─────────────▶│  addRemoteCandidate   (trickle, both ways)
  │◀──────────────── RTC_ICE_CANDIDATE {candidate, mid}─│
  │═════════════ ICE + DTLS + SCTP over UDP ════════════│
  │◀──────────────────────── RTC_READY {label:"fast"} ──│  channel open (logged with setup time)
  │══ SEND_ACTION ═══════════ DataChannel ═════════════▶│  -> same HandleMessage pipeline -> worker
  │◀═══════════════ MATCH_STATE_UPDATE ═ DataChannel ═══│
  │◀──────────────────────── ACTION_RESULT (websocket) ─│
```

Signaling only travels over the player's own authenticated WebSocket, so a channel is always bound to a logged-in player in a room. A new WebSocket (reconnect or resume) negotiates a new channel. In websocket mode the offer is answered with `ERROR {code: E8001}`, and the SDK stays on the WebSocket for that connection.

## R4. Messages

```
client -> server (websocket, usual envelope)
  {"type":"RTC_OFFER","sequence":0,"timestamp":0,"data":{"sdp":"v=0 ...","type":"offer"}}
  {"type":"RTC_ICE_CANDIDATE","sequence":0,"timestamp":0,"data":{"candidate":"candidate:1 1 UDP ...","mid":"0"}}
  {"type":"RTC_CLOSE","sequence":0,"timestamp":0,"data":{}}

server -> client (websocket)
  {"type":"RTC_ANSWER","data":{"sdp":"v=0 ...","type":"answer"}}
  {"type":"RTC_ICE_CANDIDATE","data":{"candidate":"...","mid":"0"}}
  {"type":"RTC_READY","data":{"label":"fast"}}
  {"type":"RTC_FALLBACK","data":{"code":"E8007"}}

over the DataChannel: exactly the same JSON as on the websocket
  {"type":"SEND_ACTION","sequence":7,"timestamp":0,"data":{"actionId":"m7","sequence":7,"payload":{...}}}
  {"type":"MATCH_STATE_UPDATE","data":{"matchId":"...","sequence":12,"gameState":{...}}}
```

## R5. Reliability on a channel that drops and reorders

The channel is unordered with no retransmits. The following keeps games correct anyway.

| Problem | Where handled | What happens |
|---|---|---|
| A move is lost | client SDK | Only one SEND_ACTION is in flight on the channel. It is resent every 150 ms until its ACTION_RESULT (always over the WebSocket) arrives. After 5 resends it goes over the WebSocket. |
| A later move overtakes an earlier one | client SDK | Cannot happen: the next move is only sent after the previous one settles. This is needed because the worker drops any sequence at or below the last applied one (E3005), so a reordered move would be lost for good. |
| A resend arrives after the original was applied | client SDK | The worker answers E3005. The SDK swallows it: the game never sees it. |
| An older state update arrives after a newer one | client SDK | Dropped by its sequence. A `snapshot: true` update always applies. |
| A state update overtakes MATCH_JOINED (which uses the WebSocket) | client SDK | Held until MATCH_JOINED arrives (at most 1 s). |
| The final state update of a turn is lost | server FastPath | Reliable tail: when no newer update follows within `reliableTailMs` (250 ms), the last one is sent again over the WebSocket. Tick games never trigger it. |
| The socket closes with a move not yet settled | client SDK | The move is sent again on the next socket; the server drops it if it was already applied. |
| The player switches to WebSocket mid-match (`setWebrtc(false)`) | client SDK | RTC_CLOSE first (the server does not count it as a fallback), then the channel closes; unsettled moves go over the WebSocket. `setWebrtc(true)` negotiates a new channel. |

## R6. Fallback

| Trigger | Code | What happens |
|---|---|---|
| Channel not open after connectTimeoutMs | E8005 | Peer closed, RTC_FALLBACK, websocket only. The SDK retries after 1 s, 5 s and 15 s. |
| Peer state failed / disconnected | E8006 | Same. |
| Channel closed or channel error | E8007 | Same. |
| Message too big, channel congested or send error | E8008 (debug log) | That single message goes over the websocket. |
| Bad offer SDP | E8004 | ERROR + fallback. |
| Type not in inboundMessages arrives over the channel | E8009 | Dropped, ERROR over the websocket (the SDK does not pass it to the game). |
| Candidate before any offer | E8010 | ERROR. |
| Page hidden and shown again (mobile) | – | The SDK renegotiates when the page becomes visible. |
| WebSocket closes | – | Peer torn down. The ghost/reconnect logic works as before (a channel never causes a ghost). |

## R7. Debugging

- **Logs:** turn on the `rtc` and `transport` modules in `packages/config/logging.json` (`"rtc": "debug"`, or `"trace"` to log every message sent or received over channels).
  - `messages` at debug shows `via: "rtc"` for messages that arrived over a channel.
  - Info-level lines always show the transport mode at start and on every config reload, "fast channel open" with the setup time, and every fallback with its code.
- **`/health` → transport:** `mode`, `libLoaded`, `activePeers`, `openChannels`, `offers`, `opened`, `fallbacks`, `fastOut`, `fastIn`, `fallbackOut`, `tailOut`.
  - A healthy webrtc setup has `opened` close to `offers`, few `fallbacks`, and `fallbackOut` near zero.
  - `tailOut` close to the number of turns is normal for turn games; it stays near zero for tick games.
- **Client side:** the shell SDK logs `[rtcTransport]: fast channel down (<reason>), using the websocket` in the browser console. `socket.rtc.state` and `socket.rtc.stats` (`offers`, `ready`, `fallbacks`, `fastIn`, `fastOut`, `resends`, `staleDropped`) are available for display.
- **Error codes:** `pnpm error E8005` (and the other E8xxx codes) explains each failure and what to check.

## R8. How it was tested

| Scenario | Result |
|---|---|
| Headless transport test (`pnpm test:rtc`), webrtc mode: negotiation, 20 moves + states over the channel in order, reliable tail, 3 dropped moves resent, duplicate E3005 swallowed, stale and held state, server-side channel kill → fallback → renegotiation, reconnect with an unsettled move, live switch to websocket | 17/17 pass |
| Headless transport test, websocket mode: offer refused (E8001), moves over the websocket, nothing leaked to the game, live switch to webrtc | 4/4 pass |
| Browser demo in headless Chrome (real browser WebRTC ↔ node-datachannel), webrtc mode: a full game, every state update and move over the channel | pass: round trip 3–5 ms |
| Browser demo, websocket mode: a full game, everything over the websocket | pass |
| Browser demo, 40% simulated channel loss + a mid-game channel kill, 4 games | 4/4 finished correctly (before the reliable tail: the board froze) |
| Full stack (local Supabase login → API → game-server → worker), websocket mode, `test/fullstack-smoke.mjs` | pass |
| Full stack, webrtc mode after a live switch of transport.json | pass: 12 state updates over the channel, 0 fallbacks |
| Bad offer E8003/E8004, candidate before offer E8010, forbidden inbound type E8009, connect timeout E8005 | pass (earlier transport suite) |
