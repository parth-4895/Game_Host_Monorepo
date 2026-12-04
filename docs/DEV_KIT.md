# Local developer kit

Run one local game with the production shell bridge and runtime, using memory adapters. No Redis, Postgres, Supabase account, R2 or production `.env` file is needed. Supported models: `sync_state`, `async`, `singleplayer`. Third-party `sync_tick` remains deferred.

From the repository root:

```powershell
pnpm devkit:build
pnpm --dir games/chess-classic build
pnpm devkit dev games/chess-classic --players 2
```

Open `http://127.0.0.1:4300`. Alice creates a room; Bob joins with its code. Start the match from Alice's game. Each player page has its own origin and session storage, so logins and SDK frames remain separate. A page refresh logs in as the same fake user and rejoins its remembered room.

For client HMR, run the game's own Vite command separately and pass its URL:

```powershell
pnpm devkit dev games/chess-classic --client-url http://127.0.0.1:4202
```

The kit never installs dependencies, builds a client, or starts a client development server on startup. Without `--client-url`, it serves an existing `client/dist/index.html` or `dist/index.html`. Rebuild the static client to refresh it. Build the kit UI again after changing its own pages.

Options: `--port 4300`, `--players N` (1–8 within the manifest range), `--client-url URL`, `--verbose`. Ports are fixed and checked before runtime startup: base port for layout, base+1 through base+N for players, base+10 for sync-state WebSockets, base+11 for static client assets. All listeners bind to `127.0.0.1`; occupied ports fail with E9103. Ctrl+C/SIGTERM closes watchers, event streams, sockets, worker timers and listeners, then removes owned temporary builds.

Server files and `manifest.json` are watched. The same self-contained server bundler is used by dev and release builds. A candidate is validated and initialized before stopping the running runtime. Broken builds report an error and preserve the live game. A successful rebuild resets all local rooms, async matches, sessions and scores, then reloads the panes. Changing game identity, execution model or an incompatible player range requires a restart. This is one local release, with no multi-version registry or publication/archive system.

Async tests use the real async move processor and memory persisted state; no long-lived room worker is started. Singleplayer tests use the session/score API with memory records and need no server plugin. Unsupported APIs return E9101. Matchmaking, invites, payments and production authentication are outside the local contract.

Local code is trusted developer code. Per-room JS contexts isolate state; they are not a security boundary for hostile uploads. Hosted untrusted execution still requires a production isolation backend. Keep local API listeners on loopback and do not expose this fake-auth environment publicly.

## Validation and remaining acceptance

### Local runtime checks and simulation

Build a release into a new directory, then check or simulate that artifact:

```powershell
pnpm devkit bundle games/chess-classic --out .artifacts/chess-simulation/1.0.0
pnpm devkit validate .artifacts/chess-simulation/1.0.0 --runtime
pnpm devkit simulate .artifacts/chess-simulation/1.0.0 --games 3 --moves 100 --seed 42
pnpm devkit simulate .artifacts/chess-simulation/1.0.0 --games 1 --scenario games/chess-classic/test/scenarios/fools-mate.json
```

`validate` alone remains static and never executes game code. `--runtime` executes initialization checks; it does not claim full gameplay coverage. The author-side build workflow runs this check, while platform PR ingestion remains static.

Bots call the optional `getLegalActions(state, playerId)` hook and select an action using a seeded generator. A game without this hook needs `--scenario`: a JSON array of `{ "player": 0, "payload": { ... } }` actions. Player slots are zero-based. Add `"expectError": "E3006"` to assert a refusal. The simulator fails on unexpected refusals, invalid win results, inconsistent replayed transitions, failed snapshot restoration or an unfinished action script. Reaching a move limit is reported explicitly and does not prove termination. Seeds reproduce action selection; they cannot make a nondeterministic plugin deterministic.

Async moves use the production move processor with a fresh plugin context per command. Singleplayer simulations instead check the real memory-backed session/score service: server timing, score submission and rejection of ending a session twice. They do not test client rendering or prove score legitimacy.

Executing checks run local trusted code in a child process with a 30-second default deadline, a 128 MB V8 heap budget, bounded report size and no inherited production environment configuration. The process is not a security sandbox: it does not restrict filesystem/network access or all native memory allocations. Public untrusted plugin execution remains gated on the separate isolation backend.

Each player pane also has a one-way application-message delay selector (0/100/300/1000 ms). It delays local API requests/responses and WebSocket messages while preserving socket-message order. Sync-state panes have **Drop connection**, which closes the local socket with a non-final code and exercises the existing reconnect/resume path. These controls are local to that player; they are not TCP packet-loss or network emulation. Pending socket deliveries are cancelled on disconnect. UI click-through verification is deferred along with the browser acceptance check.

### Deferred acceptance

`pnpm test` builds the kit UI, runs unit tests (including the runner smoke test) and both transport suites. The runner test exercises two actual WebSockets, authoritative chess moves, refreshed-player snapshots, rejected rebuild retention, successful reload and port reuse after shutdown. It also exercises async moves and singleplayer score submission without external services.

Browser inspection confirmed a player page loads the real chess iframe and SDK handshake across loopback origins. Full two-pane click-through remains to be completed: the available browser automation could inspect the iframe but could not click its controls. The automated socket test covers gameplay beneath that UI.

Production stack and database-backed chess acceptance require the configured stack, Redis, Postgres/Supabase and a browser; they are separate from the memory test. Do not mark the entire Phase 1 exit gate passed until those checks run successfully on the same branch.

Implementation seams: `createGameServer`, `createWorker`, injected memory stores/bus, `createLocalGameServices`, `createDevApiApp`, and the standalone `startDevKit` entry. The CLI disables config-file loading before importing backend modules; production keeps its default dotenv behavior. `GameView` adds optional room-resume callbacks; its normal release-resolution path remains shared. Async shell requests use a kit-only API adapter at build time, with no Supabase client in that bundle.
