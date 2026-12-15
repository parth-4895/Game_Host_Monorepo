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

The registry's published `game-plugin-sdk` remains `1.0.0`. The workspace source
is prepared as `1.0.1` with the shared Zod 4 dependency; this new package version
has not been published. Existing `1.0.0` package contents remain immutable.

All four packages declare public registry access, repository metadata and an
explicit file list. Their versions follow SemVer: patch releases preserve the
contract, minor releases add backward-compatible exports or hooks, and major
releases may change the contract. A major SDK release requires a compatibility
notice and the deprecation window recorded by the release service before the
old major is disabled.

The packages are still developed as one pnpm workspace. SDK-to-SDK dependencies
use `workspace:^`, which pnpm rewrites to SemVer-compatible ranges when packed.
Other monorepo consumers may keep `workspace:*`. Do not copy a workspace
package.json directly into an independent game repository. Use the pinned
external-game workflow or a published package tarball instead.

The `Validate published SDK packages` workflow packs all four packages and installs
them as tarball dependencies in a temporary sample game outside the workspace. The
sample imports their public entry points and validates a manifest through the
published plugin SDK surface. This catches missing packed files and dependencies
that still point at `workspace:*` without publishing anything.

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
`community/mini-connect-4@1.0.2`. The reusable platform workflow remains the
external bundle builder until the build CLI can be consumed independently. Keep
the SDK publish and external sample-game checks in CI for future SDK changes.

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

`createLocalGameServices({ catalogUtils, gamesDir, now? })` creates memory adapters
around production `AsyncGameService`, `AsyncMoveProcessor`, `SessionManager` and
`ScoreSubmissionHandler`. Pass the returned `localServices` to `createDevApiApp`.
Its `/api/async-games` and `/api/singleplayer` routers are the production routers,
including input validation, error mapping and response shapes.

Async memory persistence supports compare-and-set updates and atomic state/move-log
transactions with rollback. Singleplayer sessions use expiry and single-use claim,
server-timed duration and the real score-submission flow. Memory leaderboard values
and emitted events are inspectable locally; no anomaly worker or production ranking
data is involved. The first declared singleplayer leaderboard is the current API's
primary score type. Fake users are fixed valid UUIDs and are treated as friends.
All memory state disappears with the dev process. The `dev` CLI and browser player
panes now reuse these services; see DEV_KIT.md for startup and hot reload.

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
