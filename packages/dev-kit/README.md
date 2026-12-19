# @parthgoyal123/dev-kit

Standalone local developer kit, bundler, validator, and simulator (`console-game` CLI) for third-party games built for Game Portal.

Runs `sync_state`, `async`, and `singleplayer` games locally with an in-memory runtime — no database, Redis, platform credentials, or monorepo checkout required.

## Install

```sh
# Runtime SDKs (for sync_state; also install @parthgoyal123/console-sdk-async for async games)
npm install game-plugin-sdk @parthgoyal123/console-sdk zod

# Dev tools
npm install -D @parthgoyal123/dev-kit vite
```

*(Singleplayer games only need `@parthgoyal123/console-sdk` plus dev tools — omit `server/`.)*

## Required Project Structure

```text
my-game/
├── manifest.json       # Manifest Format 1 (required)
├── vite.config.js      # Required at game root for `console-game bundle`
├── package.json        # "type": "module"
├── client/
│   ├── index.html      # Browser client entry
│   └── src/main.js     # Uses ConsoleSDK from "@parthgoyal123/console-sdk"
└── server/
    └── index.js        # Required for sync_state & async (omitted for singleplayer)
```

### `vite.config.js`

```js
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "client",
  base: "./",
  // Required: @parthgoyal123/console-sdk-shared reads process.env.NODE_ENV
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
}));
```

### `manifest.json` (`sync_state` example)

```json
{
  "manifestVersion": 1,
  "gameId": "00000000-0000-4000-8000-000000000000",
  "publicName": "your-org/your-game",
  "displayName": "Your Game",
  "version": "1.0.0",
  "sdkVersion": "^1.0.0",
  "executionModel": "sync_state",
  "playerConfig": { "minPlayers": 2, "maxPlayers": 2 },
  "leaderboardTypes": ["wins"],
  "turnConfig": {
    "turnTimeoutSeconds": 60,
    "turnTimeoutAction": "forfeit",
    "timerVisible": true
  },
  "capabilities": { "rendersOwnLobby": false, "handlesDisconnectUI": false },
  "sandboxPermissions": { "allowForms": false, "allowPopups": false, "allowSameOrigin": true }
}
```

- Only `sync_state` includes `turnConfig`; only `async` includes `asyncConfig`; `singleplayer` omits both and requires `minPlayers: 1, maxPlayers: 1` with `leaderboardTypes` from `["score", "time"]`.
- `gameId` and `publicName` must match your platform registration before submission.

### `server/index.js` Contract Rules

- Export a Zod `actionSchema` named export and a default class extending `GamePluginContract` from `game-plugin-sdk`.
- Throw `InvalidActionError` (from `game-plugin-sdk/errors`) for illegal moves.
- All hooks must be **synchronous**, **deterministic**, and **pure** — never mutate input `state` or store resumable state on `this.*` (all state must round-trip cleanly through JSON).
- Server bundles must be self-contained (`platform: "neutral"`): **no Node built-ins** (`fs`, `crypto`, `path`, etc.) or unbundled external imports.
- Implement optional `getLegalActions(state, playerId)` to enable seeded bot simulation; otherwise supply `--scenario actions.json`.

### Client Notes

- Hosted game iframes block native `window.alert()` / `window.confirm()` dialogs — build in-game confirmation modals (e.g., for resignation).
- Subscribe to `ROOM_STATE_UPDATE`, `MATCH_JOINED`, `MATCH_STATE_UPDATE`, and `MATCH_ENDED` before awaiting `sdk.ready()` so page refreshes restore active/completed matches cleanly.

## CLI Commands

```sh
# 1. Build your static client, then launch side-by-side player panes at http://127.0.0.1:4300
npm run build
npx console-game dev . --players 2

# Or point at your running Vite HMR dev server:
npx console-game dev . --players 2 --client-url http://127.0.0.1:5173

# 2. Bundle a deterministic release artifact + ZIP + SHA-256
npx console-game bundle . --out ./release/1.0.0 --tag v1.0.0

# 3. Validate static artifact + runtime initialization contract
npx console-game validate ./release/1.0.0 --tag v1.0.0 --runtime

# 4. Run bounded gameplay simulation (seeded bots or scripted scenario)
npx console-game simulate ./release/1.0.0 --games 3 --moves 100 --seed 42
npx console-game simulate ./release/1.0.0 --games 1 --scenario ./test/scenarios/quick-win.json
```

### Options & Ports

- `dev` options: `--port 4300`, `--players N` (1–8 within manifest range), `--client-url URL`, `--verbose`.
- Ports bound strictly to `127.0.0.1`: `port` (layout), `port+1..port+N` (player panes with isolated origins), `port+10` (`sync_state` WebSockets), `port+11` (static client assets when `--client-url` is omitted).
- Each player pane includes a **One-way delay** selector (`0` / `100` / `300` / `1000 ms`) and **Drop connection** button to test reconnect/resume behavior.
- Editing `server/**` or `manifest.json` triggers automatic rebuilds: broken builds show an alert while preserving the live match; valid rebuilds reset local memory and reload all panes.

## Standalone GitHub Actions Release Workflow (Author Repo)

Your game repo can build and verify release bundles directly in GitHub Actions without checking out the platform repository:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npm ci
- run: npx console-game bundle . --out "$RUNNER_TEMP/game-bundle" --tag "${{ github.ref_name }}"
- run: npx console-game validate "$RUNNER_TEMP/game-bundle" --tag "${{ github.ref_name }}" --runtime
- run: npx console-game simulate "$RUNNER_TEMP/game-bundle" --games 3 --moves 100 --seed 42
```

Upload `$RUNNER_TEMP/game-bundle.zip` and `$RUNNER_TEMP/game-bundle.zip.sha256` to your GitHub Release, then submit the metadata JSON to the platform registry.
