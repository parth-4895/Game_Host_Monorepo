# Implementation and acceptance before deployment

No live provisioning, publication or deployment has been performed. Credentials should be configured in the deployment environment/secret manager, not sent through chat or committed. This file tracks gates; the presence of code is not evidence that an integration passed.

| Area | Implemented locally | Remaining acceptance |
| --- | --- | --- |
| Developer pipeline | Strict versioned manifests; immutable artifact ZIP/hash; GitHub identity/registration checks; TestGame `v1.0.0` external build passed in [Actions run #5](https://github.com/parth-4895/TestGame/actions/runs/49120047398), but that artifact contains a superseded game UUID | Run the corrected TestGame `v1.0.1` build; merge its reviewed registration to the protected default branch; publish the matching Release assets; open and pass the one-file submission PR; inspect its review report |
| Runtime conformance | Immutable inputs and lossless JSON checks; seeded/scenario simulation; replay and snapshot checks; broken fixtures | Game-specific coverage as more games are added |
| Local developer kit | Memory APIs; separate player origins; hot reload; reconnect; latency/drop controls | Phase 1 browser walkthrough passed: two panes, moves, refresh, reconnect, delay, checkmate and rebuild safety |
| Production service path | Shared server/worker factories and API services | 34 isolated PG/Redis/Auth stack checks and database-backed chess end-to-end passed; repeat against each target staging environment |
| Release descriptors | Publication pointer; room/async pins; matching client resolution; verified plugin cache; migrations 001–019 applied to the configured hosted PG after reviewed legacy reset | Register reviewed game ownership and stage test releases; exercise database-backed pins/publication/collection |
| Storage | Local filesystem; R2 Standard adapter; separate public/private buckets; immutable keys and verified hashes | R2 account/buckets/policies, real put/read/hash/delete round trip, public assets Worker routing/CSP |
| Retention | At least 90 days since replacement; active/rollback protection; retryable collection; permanent audit metadata | Test-database transaction/concurrency checks and collector scheduling/monitoring |
| Worker container | Non-root restricted multi-room worker Dockerfile/Compose setup; Node 24 native isolate dependency; four-context sandbox admission cap | Image/Compose startup and readiness passed with sandbox execution explicitly false and cap four. Automatic container restart after a worker process crash restored an active Redis-backed room and processed its next action. End-to-end release/API traffic and staging network policy remain. |
| Untrusted hosted server plugins | Fail-closed registration/runtime/publication gates; opt-in `isolated-vm` backend creates one V8 isolate per room and passes JSON-only values; one shared budget caps sandbox contexts at four per worker and heartbeats report occupancy | Node 24 restricted-container tests passed for separate room state, no Node/host globals, hook/schema timeout disposal, sibling-room continuity, capacity refusal, heartbeat metrics and worker restart recovery. A small four-room workload benchmark passed. **Public execution remains disabled** pending independent security review, representative scale review and staging attack tests. |

## Local validation

Run `pnpm test` for units and both transport suites. Run service tests with:

Unit files run with four concurrent test processes to avoid CPU oversubscription turning wall-clock VM limits into flaky failures. Production hook limits are unchanged.

```powershell
node --import ./test/helpers/env.mjs --test "apps/api/test/*.test.js" "apps/game-server/test/*.test.js"
```

The artifact tests build the real chess bundle, run scripted Fool's Mate and a bounded seeded run, then restore game state through fresh contexts. Simulation tests cover async commands, singleplayer sessions and deliberately broken plugins. Storage/lifecycle tests use filesystem and fake R2/DB adapters; they do not prove live R2 or PostgreSQL compatibility.

Author-side CI executes trusted source/build scripts and game hooks without platform deployment secrets. Platform submission verification must stay static: do not run conformance or simulations in `pull_request_target` ingestion jobs. Review hashes and content separately from successful author reports.

## Local isolate acceptance

On 12 December 2026, the restricted Node 24 worker image built successfully with
`isolated-vm@6.0.2`; the sandbox-specific test passed inside a container with
networking disabled, 512 MiB memory, one CPU, 64 PIDs, dropped capabilities,
read-only root filesystem and non-root user. It checks separate room isolates,
missing Node globals, action-schema execution, timeout disposal, sibling-room
continuity, budget rejection/release, heartbeat counters and active-room restore
after a worker restart. A separate test wrote and read the match snapshot through
the production Redis repository using a fresh Compose Redis volume; the generated
key was cleared and the volume removed afterward. The normal worker also started
and reached ready against Compose Redis with sandbox execution explicitly disabled.

The directly invoked unit suite most recently completed with 230 passing, 0 failing
and 2 skipped (the Node 24 native-isolate and worker-recovery tests, which were run
separately inside Docker). All four Node 24 isolate/capacity tests passed inside Docker, including
constructor-chain host access checks and separate action-schema/hook timeout disposal. The
`pnpm test:unit` wrapper could not complete its package-manager preflight because
Windows denied pnpm's symlink into its external store; the Vite build and equivalent
Node test command were run directly. No real game command was sent through the
container or production release API in that Compose smoke check.

The release configuration template leaves the API URL, storage provider and public
asset origin blank when they must be environment-specific. Local storage selects
its localhost asset-server default; production R2 startup requires an explicit HTTPS
game-specific asset origin. The release config, lifecycle and artifact tests passed
11/11 on 12 December, including local/R2 provider selection and the actual chess
artifact build. This validates configuration and test adapters only, not a live R2
account or API deployment.

After Docker Engine became available on 12 December, the worker image was rebuilt
from the current workspace and the four Node 24 tests were rerun successfully. The
Redis recovery scenario passed on a temporary internal-only Docker network, and the
Compose worker reached ready with Redis healthy. Runtime inspection confirmed the
non-root user, read-only root, 512 MiB memory limit, one CPU, 64 PIDs, dropped
capabilities, sandbox execution disabled and a four-context limit. The uniquely
named Compose containers, network and volume were removed after the check; only a
local placeholder was used for the required Compose token variable.

Further 12 December checks used the same restricted worker image and disposable
internal-only Redis. An active room was persisted, the worker process was crashed,
Docker's `unless-stopped` policy restarted its container, and the new process restored
the room and applied another action. Async match creation and the next move were run
in separate Node processes against persisted match JSON; both operations released
their per-command isolates. A four-room benchmark processed 100 actions, rejected a
fifth room, and reported 62.9 MiB RSS before room creation / 70.2 MiB afterward,
0.44 ms median and 2.26 ms p95 action-handler time (18.44 ms max) in this tiny test
plugin. This is a local smoke benchmark, not a production capacity target.
The rerunnable fixtures are `test/phase2-sandbox-capacity.mjs`,
`test/phase2-container-worker.mjs` with `test/phase2-worker-restart-controller.mjs`,
and `test/phase2-async-command-restart.mjs` (run its `create` and `apply` phases in
separate Node 24 containers).

The 8 MiB isolate memory probe also rejected both a bounded JavaScript-heap
allocation and 20 retained 2 MiB typed arrays with `E6015`; in both cases the
offending isolate was disposed and the restricted 192 MiB container completed the
test. The reported ~51 MiB RSS is after disposal, not peak usage. This is regression
evidence for these allocation patterns, not a guarantee against all V8, native or
kernel memory failures. The probe is `test/phase2-sandbox-memory-probe.mjs` (`heap`
and `array-buffer` modes).

## Test-environment rollout order

1. Configure dedicated test PG/Redis and authentication, then start the production API/main/worker path. Avoid running destructive regression scenarios against a live database.
2. Rehearse migrations 018 and 019 against a disposable copy. Register reviewed UUID/public-name ownership. Backfill readable names explicitly; do not infer them from GitHub usernames. Attach legacy async matches only to reviewed exact versions; protect unresolved matches.

3. Stage a reviewed trusted test release using filesystem storage, publish explicitly, create room/async pins, replace publication and verify existing sessions still load their pinned clients. Exercise disablement and rollback.
4. Verify active/rollback references prevent collection past 90 days; partial deletion retries safely and metadata survives. Do not configure age-only bucket deletion rules.
5. With cloud credentials available, repeat artifact operations against separate R2 Standard public/private test buckets and deploy the assets Worker to a test hostname. Verify private plugin objects cannot be fetched publicly and test the browser CSP/origin contract.
6. The local worker image built and started against isolated Redis; real-time worker-container crash/restart recovery and separate-process async state continuation passed. The Compose smoke check did not exercise release API traffic. In the test environment, run `pnpm test:stack` and database-backed chess acceptance on the same candidate revision, with active match safety checked against the staging PG/Redis configuration.
7. Complete the browser walkthrough, record the tested revision/environment, and resolve failures before a live rollout.

The configured legacy database was explicitly reset/adopted on 5 December 2026 with migrations 001–019 verified and raw legacy rows retained privately. See DATABASE_RECONCILIATION.md. There were no legacy async-match rows to attach or game rows to backfill. Future rollout targets still need their own rehearsal and migration review.

## Public third-party execution gate

Node `vm` and the simulator subprocess are not hostile-code sandboxes. The candidate `isolated-vm` backend removes Node globals from each room isolate and enforces per-call timeouts, but the native isolate shares the worker OS process; memory limits are approximate and a runtime failure can affect all rooms in that process. Keep sandbox-required server releases unavailable by default; do not change their registration to `trusted` to bypass the gate. Before enabling public execution, complete security review, aggregate capacity controls, worker-failure recovery and staging attack tests across every hook and action-schema execution.

Live deployment remains a separate authorized step after test-environment acceptance, real storage validation and the relevant security gate. Existing first-party tick support stays intact; public `sync_tick` submissions remain deferred.
