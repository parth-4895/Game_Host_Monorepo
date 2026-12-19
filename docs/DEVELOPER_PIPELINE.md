# Developer pipeline implementation

The current developer artifact scope is `sync_state`, `async` and `singleplayer`.
Existing first-party `sync_tick` games continue to work; public tick submissions
are rejected. Production descriptors, storage and retention are covered in
RELEASES_AND_STORAGE.md. Nothing in the GitHub workflows automatically publishes a game.

## SDK package SemVer and registry release

The npm login owns the `@parthgoyal123` scope, so the publishable scoped SDKs use
that namespace. Their JavaScript exports and behavior stay the same; only scoped
package specifiers change. The former `@console/*` SDK names were not published,
so there is no released-package alias to preserve. The unscoped `game-plugin-sdk`
name stays unchanged. Internal-only workspace packages such as
`@console/shell-core` keep their existing names and are not published.

| Package | Purpose | Current version |
| --- | --- | --- |
| `game-plugin-sdk` | Server plugin contract, manifest schema and errors | `1.0.0` |
| `@parthgoyal123/console-sdk-shared` | Shared browser protocol values and schemas | `1.0.0` |
| `@parthgoyal123/console-sdk` | Browser room/session/action SDK | `1.0.0` |
| `@parthgoyal123/console-sdk-async` | Async browser SDK | `1.0.0` |
| `@parthgoyal123/dev-kit` | Standalone clean-room local dev runner, bundler, validator, and simulator (`console-game` CLI) | `1.0.0` |

All five packages above are published at `1.0.0` on npm (including the standalone
`@parthgoyal123/dev-kit@1.0.0` package with its clean-room local runtime and bundled
dev-kit UI in `dist-ui/`, containing zero imports from `apps/*` or private
`@game-portal/*` packages). The workspace source also prepares unpublished patch
updates for `game-plugin-sdk@1.0.1` (shared Zod 4 dependency) and
`@parthgoyal123/console-sdk@1.0.1` (trimmed packed file list). Existing `1.0.0`
package contents remain immutable.

All five publishable packages declare public registry access and an explicit file list. Their versions follow SemVer: patch releases preserve the
contract, minor releases add backward-compatible exports or hooks, and major
releases may change the contract. A major SDK release requires a compatibility
notice and the deprecation window recorded by the release service before the
old major is disabled.

The packages are still developed as one pnpm workspace. SDK-to-SDK dependencies
use `workspace:^`, which pnpm rewrites to SemVer-compatible ranges when packed.
`@parthgoyal123/dev-kit` depends on `game-plugin-sdk@^1.0.0` so it works cleanly with
both published `1.0.0` and workspace `1.0.1` without requiring private backend packages.
Other monorepo consumers may keep `workspace:*`. Do not copy a workspace
package.json directly into an independent game repository. Use published npm
packages (or a packed tarball during pre-release testing) instead.

The `Validate published SDK packages` workflow packs all four SDK packages (`node tools/check-sdk-package.mjs`) and packs `@parthgoyal123/dev-kit` (`pnpm devkit:build && node tools/check-devkit-package.mjs`), installing them as tarball dependencies in temporary sample games outside the workspace. The dev-kit check audits that zero private backend files or `@game-portal/*`/`apps/*` imports enter the tarball, then runs `vite build`, `console-game bundle`, `validate --runtime`, `simulate`, and a live 2-player WebSocket match completely outside the monorepo.

Before publishing a version, review the generated archives from a clean checkout
and confirm their public API and dependency versions. Publication is a separate
authorized operation and requires registry credentials; this repository does not
publish automatically from ordinary CI.

### Package release order and external-game migration

Publish a release in this order:

1. `game-plugin-sdk` (unscoped and independent).
2. `@parthgoyal123/console-sdk-shared` (independent).
3. `@parthgoyal123/console-sdk` (depends on the shared package).
4. `@parthgoyal123/console-sdk-async` (depends on the shared and console packages).
5. `@parthgoyal123/dev-kit` (run `pnpm devkit:build` first so `dist-ui/` is included; depends on `game-plugin-sdk@^1.0.0` and public npm deps only).

Confirm each package name/version is available in the registry before publishing;
never reuse a version with changed contents. Run the clean tarball workflow before
the first publication and after every package change. Do not add registry
credentials to the build or submission workflows.

The external sample-game migration is complete. `parth-4895/TestGame` now uses
published SemVer dependencies (`game-plugin-sdk@^1.0.0` and
`@parthgoyal123/console-sdk@^1.0.0`), imports the published console SDK, and has
no `workspace:*` dependencies. Its frozen install, plugin tests and browser build
passed from a clean checkout and in standalone GitHub Actions.

The SHA-pinned platform workflow built TestGame v1.0.2 and passed its runtime
contract and bounded gameplay checks. The resulting release bundle was submitted
through the normal submission PR, and the static platform validator passed for
`community/mini-connect-4@1.0.2`. With `@parthgoyal123/dev-kit@1.0.0` published on
npm, external game repositories can run `npx console-game bundle`,
`validate --runtime`, and `simulate` directly in their own GitHub Actions workflow
without checking out `Game_Host_Monorepo` (allowing the platform monorepo to be made
private once `registry/`, `submissions/`, and `verify-game-submission.yml` live in a
lightweight public submissions repository). The reusable `game-bundle.yml` workflow
remains available for legacy callers (which must pass `platform-ref` set to the exact
40-character platform commit SHA used in `uses:`). Keep the SDK/dev-kit tarball checks
in CI for future changes.

## Manifest format 1

All checked-in manifests now use the shared SDK schema. The server re-exports that
schema; there is no second validator to keep synchronized.

Required identity/version fields are `manifestVersion: 1`, the existing UUID `gameId`,
registered `publicName` such as `platform/chess-classic`, canonical SemVer `version`,
and a compatible SemVer range in `sdkVersion` (current plugin SDK `1.0.0`).
UUIDs remain database and protocol identifiers. GitHub names, tags and workflow IDs
never replace or generate them. Migration 018 adds a nullable unique `public_name`
to existing games; apply it before deploying the updated Postgres game repository.
Existing rows need reviewed name backfills; the migration does not guess ownership.

The corrected online turn fields are `turnTimeoutSeconds`, `turnTimeoutAction`
(`skip`, `forfeit`, `afk_warning`) and `afkWarningsBeforeForfeit`. The timer and all
source manifests/tests were migrated together. There is no legacy spelling adapter:
rebuild older local artifacts from the migrated source before using them.

Only `sync_state` has `turnConfig`; only `async` has `asyncConfig`; only first-party
`sync_tick` has `tickConfig`. Singleplayer has none of these blocks and exactly one
player. Unknown fields are rejected, including trust declarations. Capabilities and
iframe permissions have explicit boolean shapes/defaults. Requested permissions
are metadata, not authorization to bypass the later platform iframe policy.

## End-to-end third-party developer flow

```text
[1. Register] -> [2. Develop & Playtest Locally] -> [3. Bundle & Simulate]
                                                            |
[6. Platform Review & Publish] <- [5. Submission PR] <- [4. GitHub Release]
```

1. **One-time registration (Platform):** A platform administrator adds
   `registry/registrations/<gameId>.json` on the protected default branch,
   binding the immutable UUID `gameId`, `publicName`, GitHub `repository`, and
   numeric `allowedSubmitterIds`. Registration changes are never accepted from a
   submission PR.
2. **Develop and playtest locally (Third-party dev, zero monorepo):** Inside
   their own game repository, the developer installs `game-plugin-sdk`,
   `@parthgoyal123/console-sdk` (plus `@parthgoyal123/console-sdk-async` for
   async games), and `@parthgoyal123/dev-kit`, builds the client, and runs
   `npx console-game dev . --players 2` (or passes `--client-url` for Vite HMR).
   Opening `http://127.0.0.1:4300` exercises isolated player origins, room
   create/join/start, latency delay, connection drop/reconnect, browser refresh
   snapshot restoration, in-game resignation modals, and live server rebuilds.
3. **Bundle, validate, and simulate locally (Third-party dev):** Before pushing
   a release tag, the developer runs:
   - `npx console-game bundle . --out ./release/1.0.0 --tag v1.0.0`
   - `npx console-game validate ./release/1.0.0 --tag v1.0.0 --runtime`
   - `npx console-game simulate ./release/1.0.0 --games 3 --moves 100 --seed 42`
     (or `--scenario ./actions.json` for games without `getLegalActions`)
4. **Tag and publish a GitHub Release (Third-party repo):** Push git tag
   `v<manifest.version>`, build `game-bundle.zip` and `game-bundle.zip.sha256`
   via GitHub Actions using `npx console-game bundle`, `validate --runtime`, and
   `simulate` directly from `@parthgoyal123/dev-kit` (or the legacy reusable
   `game-bundle.yml` workflow with a pinned 40-char `platform-ref` SHA), and attach
   both files to that GitHub Release.
5. **Open a submission PR (Third-party dev -> Platform registry):** Open a PR
   adding **only** `submissions/<gameId>/<version>.json` with `gameId`,
   `publicName`, `version`, `releaseUrl`, and `sha256`. The trusted base-branch
   workflow (`.github/workflows/verify-game-submission.yml`) runs automatically
   on `pull_request_target` without executing any submitted code: it checks the
   single-file diff, numeric GitHub author ID, approved GitHub download hosts,
   exact SHA-256, and static archive/manifest rules, then uploads
   `submission-review.json`.
6. **Platform review and publication (Platform operator):** Merging the PR
   records the verified submission and never auto-publishes. Platform operators
   review `submission-review.json`, content safety, and conformance, re-verify
   the SHA-256, promote the immutable bundle to R2/release storage, and publish
   the release descriptor (see `docs/RELEASES_AND_STORAGE.md`).

### GitHub workflows and making the platform monorepo private

| Workflow | Purpose |
| --- | --- |
| `.github/workflows/ci.yml` | Runs `pnpm install --frozen-lockfile`, shell ESLint, `pnpm devkit:build`, and `pnpm test:unit` (including all dev-kit unit tests) |
| `.github/workflows/validate-sdk-packages.yml` | Packs and tests all four SDK tarballs (`tools/check-sdk-package.mjs`) and packs, audits, and tests `@parthgoyal123/dev-kit` outside the monorepo (`tools/check-devkit-package.mjs`) |
| `.github/workflows/game-bundle.yml` | Legacy reusable author-side bundler; external repos can now run `npx console-game` directly from npm instead |
| `.github/workflows/verify-game-submission.yml` | Static `pull_request_target` submission gate verifying ownership, SHA-256, and archive integrity |

To make `Game_Host_Monorepo` private while keeping third-party submissions open:
1. ~~Publish `@parthgoyal123/dev-kit` to npm~~ *(done — `@parthgoyal123/dev-kit@1.0.0` is published, so external repos run `npx console-game bundle/validate/simulate` without checking out `Game_Host_Monorepo`).*
2. Move `registry/`, `submissions/`, and `verify-game-submission.yml` into a small public submissions repository that runs `npx @parthgoyal123/dev-kit verify-submission` (since external developers cannot open PRs against a private repository).

## Build and GitHub submission

From the repository root, after installing workspace dependencies:

```powershell
node packages/dev-kit/src/cli.js bundle games/chess-classic --out .games-dist/chess-release/1.0.0 --tag v1.0.0
node packages/dev-kit/src/cli.js validate .games-dist/chess-release/1.0.0
```

Choose a new output directory for each build. The build never removes an existing
caller-provided directory. It creates a candidate directory and renames it only
after successful server/client builds. Source game projects need a Vite config and
their installed dependencies; source builds run only on the author's machine/CI.
The chess wrapper calls this same `buildGame` implementation.

The artifact contains `manifest.json`, `client/index.html` and client assets. Server
games also contain `server/index.js` (ESM) and `server/context.js` (self-contained
IIFE). Both server outputs come from the same entry/options. Singleplayer omits
the server directory entirely. Node built-ins and unresolved/external imports fail
the neutral server build. Static source scans are not a security sandbox.

`bundle` runs artifact validation and writes a deterministic ZIP plus its SHA-256
beside the output directory. The release tag must equal `v` + the manifest version.
The GitHub build workflow runs the exact same CLI and uploads the ZIP/hash as Actions
artifacts. Before building, it packs the SDK and installs it into a clean temporary
sample game outside the workspace to check the external package imports. Run that
check locally with `node tools/check-sdk-package.mjs`. Upload the bundle files to the game's GitHub Release as `game-bundle.zip` and
`game-bundle.zip.sha256`, then submit the release URL/hash to the registry.

See `registry/README.md` for registration and submission JSON formats. The PR gate
uses trusted base-branch code and registrations, verifies the author's numeric
GitHub account ID, repository, UUID, public name, version and SHA-256, then validates
the archive. ZIP traversal, links, duplicate paths, unsupported files and budget
overruns are rejected before submitted code can execute. Local verification uses:

```powershell
node packages/dev-kit/src/cli.js verify-submission submission.json --registration registered-game.json --actor-id 123456 --archive game-bundle.zip
```

Neither a successful PR check nor a merge publishes. Runtime conformance, content
review, separate game origins/CSP, storage promotion and explicit approval remain
required. An eventual ingestor must reverify the reviewed hash and repeat validation.
There is no direct-upload API in this change; GitHub is the submission entry point.

## Room execution and lifecycle

GameLoader caches compiled bundle definitions, never a live room context. Each
`get` creates a fresh JS realm and plugin instance. Module globals, globalThis and
instance fields therefore belong to one room. Every contract hook, optional turn
hook and actionSchema refinement runs inside that realm with a timeout. Arguments
and return values cross through JSON, without game objects/functions entering the
worker realm. Async hooks are rejected; the existing synchronous runtime/room
ordering is preserved.

The worker continues hosting multiple rooms in one process. Contexts are disposed
on room completion, removal, shutdown, failed initialization and execution timeout.
Worker snapshots contain game state/version, never a context. Restoring creates a
fresh context and reloads the persisted state. Games must persist all resumable
information in their state, not plugin fields. Async uses a fresh context per
command and releases it in `finally`; nothing remains alive between turns. A
singleplayer game has no server plugin/context.

Unbundled source-tree first-party fixtures retain an ESM compatibility path with a
fresh class instance but shared ESM module globals. This path is for internal source
tests, not uploads. Rebuilt release bundles use full room-specific realms.

**Security boundary:** Node `vm` is not a hostile-code security sandbox. A candidate
`isolated-vm` backend now creates a separate V8 isolate for each sandbox-required
room and exposes only JSON copies to plugin hooks and action-schema checks. It has a
per-call timeout and a 16 MiB V8 heap guideline. `ENABLE_ISOLATED_PLUGINS` is off by
default, and sandbox-required releases fail closed unless an operator explicitly
enables it. Do not mark a third-party game trusted to bypass that gate.

This is a candidate boundary, not security approval: the isolate runs in the worker
OS process, `isolated-vm` documents that its heap limit is approximate and that V8
failures can disrupt the process. The Docker worker adds an outer resource/network
boundary but does not protect other rooms from a worker-process failure. A shared
worker-wide budget limits sandbox contexts to four by default, covering both realtime
rooms and async commands; heartbeats report current and maximum use. Public execution
stays disabled until security review, load/scale review of that cap, failure recovery
and staging attack tests are complete. Keep Node 24 and `--no-node-snapshot` for this
native backend.

## Local async and singleplayer API testing

`createLocalGameServices({ catalogUtils, gamesDir, now? })` creates clean-room
in-memory implementations of the documented async and singleplayer contracts
(`LocalAsyncProcessor`, `asyncGameService`, `sessionManager`), with zero imports
from `apps/api`, `apps/game-server`, or `@game-portal/data`. Pass the returned
`localServices` to `createDevApiApp`, which mounts matching `/api/async-games` and
`/api/singleplayer` Express routers with the same input validation, error codes, and
response shapes.

Async memory persistence enforces version compare-and-set updates and runs each move
in a fresh plugin realm. Singleplayer sessions use expiry and single-use claim,
server-timed duration, and score validation. Memory leaderboard values and emitted
events are inspectable locally; no anomaly worker or production ranking data is
involved. The first declared singleplayer leaderboard is the current API's primary
score type. Fake users are fixed valid UUIDs and are treated as friends. All memory
state disappears with the dev process. The `dev` CLI and browser player panes reuse
these services; see DEV_KIT.md for startup and hot reload.

## Local validation and simulation

Static `validate` remains non-executing. `validate --runtime` additionally executes
the plugin in a budgeted child process to check initialization, model/contract,
fresh-context state, player views and win-result shape. Singleplayer checks the
server-timed session/score contract instead, since it has no server plugin.

`simulate` runs seeded bots through the real room action or async move processor.
It checks replayed transitions across contexts and restores a sync-state snapshot
after every accepted action. Games without `getLegalActions` can supply scripted
actions and expected platform refusal codes. See DEV_KIT.md for examples.

Both executing commands are for local trusted author code. The worker process has
a wall-clock deadline and V8 heap budget; it is not a hostile-code sandbox and
does not restrict filesystem/network/native allocations. No production environment
variables are passed to the worker. The author's build workflow runs the runtime
contract check; the platform submission gate stays static. These reports do not
publish a game, establish content safety or replace browser/database acceptance.

## Docker worker boundary

Docker is useful as an outer worker boundary, not one container per room. The added
Dockerfile/Compose example runs one worker process with multiple room contexts, non-root,
read-only filesystem, dropped capabilities, no privilege escalation, CPU/memory/PID
limits, read-only artifact mounts, and an internal Redis network. It is a
local deployment example; Redis has no authentication and is published only on host
loopback for the host main/API processes. Use a dedicated deployment host and
appropriate Redis ACLs/TLS/network policies for production.

After staging/publishing a local production descriptor and starting its API (see
RELEASES_AND_STORAGE.md), provide the internal release token and start the worker:

```powershell
docker compose -f deploy/compose.game-worker.yml up --build
```

Run main/API on the host with `MACHINE_ID=local`, Redis at `127.0.0.1:6379` and one
configured worker. Do not start a second worker with the same worker ID in PM2.
Docker restart policy replaces PM2 for this worker; the existing worker-ready and
snapshot recovery path still applies. Do not mount a Docker socket, production
config/.env, Postgres credentials, or user tokens into the worker.

The Dockerfile also has a `validator` target for static validation under `--network
none`; it does not execute game conformance hooks. Docker was unavailable in the
implementation environment, so container build/start remains to be verified on a
Docker-enabled host. The source workflows also require their first GitHub run.
