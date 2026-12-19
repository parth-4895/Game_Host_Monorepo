# Local developer kit

Run one local game against the public `ConsoleSDK` / `GamePluginContract` protocol using a clean-room in-memory runtime. No Redis, Postgres, Supabase account, R2, production `.env` file, or monorepo checkout is needed. Supported models: `sync_state`, `async`, `singleplayer`. Third-party `sync_tick` remains deferred.

## Third-party developer usage (standalone repo)

Install `@parthgoyal123/dev-kit` in your game repository (zero monorepo dependency):

```powershell
npm install -D @parthgoyal123/dev-kit
npm run build
npx console-game dev . --players 2
```

For client HMR, run your Vite dev server separately and pass `--client-url`:

```powershell
npx console-game dev . --players 2 --client-url http://127.0.0.1:5173
```

See [community-games/connect-four](../community-games/connect-four/README.md) for a complete standalone `sync_state` reference game built strictly against the public npm SDKs (`game-plugin-sdk` and `@parthgoyal123/console-sdk`).

## Monorepo contributor usage

From the repository root:

```powershell
pnpm devkit:build
pnpm --dir games/chess-classic build
pnpm devkit dev games/chess-classic --players 2
```

Open `http://127.0.0.1:4300`. Alice creates a room; Bob joins with its code. Start the match from Alice's game. Each player page has its own origin and session storage, so logins and SDK frames remain separate. A page refresh logs in as the same fake user and rejoins its remembered room.

For client HMR inside the monorepo, run the game's own Vite command separately and pass its URL:

```powershell
pnpm devkit dev games/chess-classic --client-url http://127.0.0.1:4202
```

The kit never installs dependencies, builds a client, or starts a client development server on startup. Without `--client-url`, it serves an existing `client/dist/index.html` or `dist/index.html`. Rebuild the static client to refresh it. Build the kit UI again after changing its own pages.

Options: `--port 4300`, `--players N` (1–8 within the manifest range), `--client-url URL`, `--verbose`. Ports are fixed and checked before runtime startup: base port for layout, base+1 through base+N for players, base+10 for sync-state WebSockets, base+11 for static client assets. All listeners bind to `127.0.0.1`; occupied ports fail with E9103. Ctrl+C/SIGTERM closes watchers, event streams, sockets, worker timers and listeners, then removes owned temporary builds.

Server files and `manifest.json` are watched. The same self-contained server bundler is used by dev and release builds. A candidate is validated and initialized before stopping the running runtime. Broken builds report an error and preserve the live game. A successful rebuild resets all local rooms, async matches, sessions and scores, then reloads the panes. Changing game identity, execution model or an incompatible player range requires a restart. This is one local release, with no multi-version registry or publication/archive system.

Async tests use the clean-room local async move processor with in-memory persisted state and a fresh plugin realm per move; no long-lived room worker is started. Singleplayer tests use the clean-room session/score API with memory records and need no server plugin. Unsupported APIs return E9101. Matchmaking, invites, payments and production authentication are outside the local contract.

Local code is trusted developer code. Per-room JS contexts isolate state; they are not a security boundary for hostile uploads. The production worker has a candidate `isolated-vm` backend behind an explicit opt-in, but hosted untrusted execution remains disabled until security review, aggregate capacity limits, and staging recovery/attack checks pass. Keep local API listeners on loopback and do not expose this fake-auth environment publicly.

## Validation and remaining acceptance

### Local runtime checks and simulation

Build a release into a new directory, then check or simulate that artifact (or use `npx console-game ...` in a standalone game repo):

```powershell
pnpm devkit bundle games/chess-classic --out .artifacts/chess-simulation/1.0.0
pnpm devkit validate .artifacts/chess-simulation/1.0.0 --runtime
pnpm devkit simulate .artifacts/chess-simulation/1.0.0 --games 3 --moves 100 --seed 42
pnpm devkit simulate .artifacts/chess-simulation/1.0.0 --games 1 --scenario games/chess-classic/test/scenarios/fools-mate.json
```

`validate` alone remains static and never executes game code. `--runtime` executes initialization checks; it does not claim full gameplay coverage. The author-side build workflow runs this check, while platform PR ingestion remains static.

The author workflow now also runs bounded gameplay (three seeded runs, up to 100 moves each), or one supplied `simulation-scenario` file. Games without `getLegalActions` must supply a nonempty scenario. `tools/check-author-game.mjs` is the shared CI/local entry and produces a JSON report uploaded beside the bundle. A successful report is not publication approval.

Conformance mode checks hook inputs through recursive read-only proxies inside the plugin context. Attempted writes fail even when plugin code catches the write error. Outputs are checked before serialization, rejecting undefined fields, non-finite numbers, cycles, sparse arrays, special objects, accessors and other properties JSON would discard. These checks are enabled by the local simulator; production context behavior is unchanged. Runtime validation checks initialization hooks; simulations exercise action hooks too.

Bots call the optional `getLegalActions(state, playerId)` hook and select an action using a seeded generator. A game without this hook needs `--scenario`: a JSON array of `{ "player": 0, "payload": { ... } }` actions. Player slots are zero-based. Add `"expectError": "E3006"` to assert a refusal. The simulator fails on unexpected refusals, invalid win results, inconsistent replayed transitions, failed snapshot restoration or an unfinished action script. Reaching a move limit is reported explicitly and does not prove termination. Seeds reproduce action selection; they cannot make a nondeterministic plugin deterministic.

Async simulations use the clean-room local async move processor with a fresh plugin context per command. Singleplayer simulations check the clean-room memory-backed session/score service: server timing, score submission and rejection of ending a session twice. They do not test client rendering or prove score legitimacy.

Executing checks run local trusted code in a child process with a 30-second default deadline, a 128 MB V8 heap budget, bounded report size and no inherited production environment configuration. The process is not a security sandbox: it does not restrict filesystem/network access or all native memory allocations. The server now has a candidate isolate backend for untrusted plugins; public execution remains disabled by default pending security review and staging acceptance.

Each player pane also has a one-way application-message delay selector (0/100/300/1000 ms). It delays local API requests/responses and WebSocket messages while preserving socket-message order. Sync-state panes have **Drop connection**, which closes the local socket with a non-final code and exercises the existing reconnect/resume path. These controls are local to that player; they are not TCP packet-loss or network emulation. Pending socket deliveries are cancelled on disconnect. The Phase 1 browser acceptance now verifies reconnect, 300 ms delay, refresh and both rebuild outcomes.

### Completed acceptance

The local dev-kit acceptance checks below have passed. They cover `sync_state`,
`async` and `singleplayer`; third-party `sync_tick` remains deferred.

`pnpm test` builds the kit UI, runs unit tests (including the runner smoke test) and both transport suites. The runner test exercises two actual WebSockets, authoritative chess moves, refreshed-player snapshots, rejected rebuild retention, successful reload and port reuse after shutdown. It also exercises async moves and singleplayer score submission without external services.

Edge browser checks confirmed room create/join/start, a legal chess move, refreshed snapshot restoration, reconnect/resume, latency, checkmate, and failed/successful rebuild behavior. See PHASE1_ACCEPTANCE.md for the final evidence.

The isolated PG/Redis/Auth stack suite passes all 34 checks, and chess-store persistence is verified against a disposable private schema. Browser testing verified room setup, legal moves, snapshot restoration, reconnect/resume, latency, checkmate, resignation outcomes, and both rebuild paths. Phase 1 is closed; see PHASE1_ACCEPTANCE.md for the evidence. Chess resignation uses an in-game confirmation panel so it works when native browser dialogs are unavailable inside a hosted game iframe.

Implementation seams: `@parthgoyal123/dev-kit` (`packages/dev-kit`) is self-contained and has zero imports from `apps/api`, `apps/game-server`, or private `@game-portal/*` packages so no private backend code ships on npm. Its clean-room local runtime lives under `packages/dev-kit/src/runtime/` (`pluginContext.js`, `localRoomRuntime.js`, `localSyncServer.js`, `localAsyncAndSingleplayer.js`, `errors.js`), paired with `createDevApiApp`, `createLocalGameServices`, and `startDevKit`. `pnpm devkit:build` compiles the dev-kit browser UI directly into `packages/dev-kit/dist-ui/` so the published tarball includes its own UI. Verify standalone packaging outside the monorepo with `node tools/check-devkit-package.mjs`. The CLI disables config-file loading (`CONFIG_ENV_FILE=none`); `GameView` adds optional room-resume callbacks while sharing its normal release-resolution path, and async shell requests use a kit-only API adapter at build time with no Supabase client in that bundle.
