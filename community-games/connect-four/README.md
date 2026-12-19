# Connect Four (Third-Party `sync_state` Reference Game)

Standalone third-party game built strictly against the public npm packages (`game-plugin-sdk`, `@parthgoyal123/console-sdk`, and `@parthgoyal123/dev-kit`), with zero `workspace:*` or monorepo dependencies.

## 1. Install, Test & Build

```powershell
npm install
npm test
npm run build
```

## 2. Run Locally in the Developer Kit

```powershell
# Static built client (reads dist/index.html)
npx console-game dev . --players 2

# Or with live Vite client HMR (run `npm run dev` in a second terminal first):
npx console-game dev . --players 2 --client-url http://127.0.0.1:5173
```

Open `http://127.0.0.1:4300`:
- Alice clicks **Create Room** and copies the room code.
- Bob pastes the code and clicks **Join**.
- Alice clicks **Start Match** and both players drop discs.
- Test **One-way delay**, **Drop connection**, browser **Refresh**, **Resign** (with Cancel / Escape / Confirm), and live edits to `server/index.js`.

## 3. Bundle, Validate & Simulate (Release Gate)

```powershell
npx console-game bundle . --out ./release/1.0.0 --tag v1.0.0
npx console-game validate ./release/1.0.0 --tag v1.0.0 --runtime
npx console-game simulate ./release/1.0.0 --games 3 --moves 100 --seed 42
npx console-game simulate ./release/1.0.0 --games 1 --scenario ./test/scenarios/quick-win.json
```

## 4. Verify Submission Archive Locally

Using the generated `.zip` and `.zip.sha256` from Step 3:

```powershell
$hash = (Get-Content ./release/1.0.0.zip.sha256 -Raw).Trim().Split()[0]
@{
  gameId = "8b5c2d1e-4f3a-4b9c-8e7d-2a1f6c9b4d0e"
  publicName = "community/connect-four"
  version = "1.0.0"
  releaseUrl = "https://github.com/example-dev/connect-four/releases/download/v1.0.0/game-bundle.zip"
  sha256 = $hash
} | ConvertTo-Json | Set-Content ./release/submission.json

npx console-game verify-submission ./release/submission.json `
  --registration ./submission-templates/registration.json `
  --archive ./release/1.0.0.zip `
  --actor-id 123456
```
