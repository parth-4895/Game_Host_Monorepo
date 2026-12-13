# Production releases and artifact retention

The main website resolves a published release descriptor instead of choosing a
client independently from its server plugin. A release binds one UUID, application
version, manifest, contract version, immutable object hashes and client entry URL.
Rooms and async matches pin its release UUID. Publication and rollback change a
database pointer; uploading a higher version never publishes it.

The dev kit remains a single local game/release. It does not own this registry,
publish versions, archive releases or run retention jobs. Its existing local source
and filesystem catalog adapters remain available for internal tests.

## Data and execution

Apply migrations 018 and 019 before deploying the changed repositories. Migration
019 adds `game_releases`, a composite publication FK on `games`, room/session
references, SDK notices and release FKs on async matches and score submissions.
Release identity, hashes, descriptor and creation time cannot be updated. A delete
trigger retains release audit metadata permanently; collection removes objects,
not rows. Reviewed first-party chess/flappy identities retain trusted execution;
other games default to sandbox-required execution. An `isolated-vm` execution
candidate is integrated for sandbox-required releases, but
`ENABLE_ISOLATED_PLUGINS` defaults off. The production gate remains closed until
security review and load/recovery acceptance; manifests and publication requests
cannot bypass it.

The API owns Postgres publication/retention metadata. Main/worker game processes
use authenticated `/internal/releases/*` calls and do not receive a Postgres
connection string for release lookup. Workers privately retrieve a pinned plugin
and verify its SHA-256 before creating a room context. A warm compiled cache does
not skip byte verification. Local cached plugins stay private and may disappear
when the worker/container restarts.

Room creation resolves the published pointer, checks an optional expected release,
and writes a durable release reference before exposing the room. The room, ticket,
worker assignment and worker snapshot carry the same release UUID. Deleting a room
releases its reference; ending its current match alone does not drop the pin, since
the room may still be viewed/rejoined. A normal worker restart restores the same
release. Main-process room recovery remains subject to the existing room recovery
implementation; this change does not invent a second room registry.

Async creation reserves a release, passes that UUID to the worker, and persists it
with the match. Each move/view recreates the matching plugin context. An active
match protects artifacts through both its reference and its database FK/status,
including matches older than 90 days. Completed async matches release their active
reference. Singleplayer pins expire with the actual six-hour session lifetime;
accepted scores retain a release FK and server-owned metadata.

The main realtime shell resolves an invited room's client before launching. If a
room join/matchmaking result belongs to another release, it replaces the iframe
with that client and resumes the join. Stale create requests are refused before
creating a mismatched room. The bound room code is kept in the page URL so a page
reload resolves the room's pinned client. Network reconnects retain the existing
frame/context binding. Async match selection similarly switches the iframe before
passing a different release's state or moves to it; refresh URLs retain `matchId`.
Only a public descriptor reaches browsers: no private object keys, server bundle
locations, R2 credentials or internal API token are included.

## Local setup

Use a local Postgres database with the migrations applied and existing game rows.
Populate `games.public_name` from reviewed registrations, preserving UUIDs. Example
for the existing first-party chess identity:

```sql
UPDATE games SET public_name='platform/chess-classic'
WHERE game_id='39c5c0ad-5c98-4626-9270-4fb44c0eec33';
```

Configure the server environment (the application reads `packages/config/.env` or
process environment; `.env.example` lists the names): `RELEASES_ENABLED=true`,
`ARTIFACT_STORAGE=local`, `ARTIFACT_LOCAL_ROOT` as an absolute shared directory,
`GAME_ASSETS_BASE_URL=http://127.0.0.1:4309`, and a random
`RELEASE_INTERNAL_TOKEN` of at least 32 characters. Main/workers also need
`RELEASE_API_URL=http://127.0.0.1:3000` and that same token. Do not set
`RELEASE_API_URL` on a dev-kit run; it tests one local release.

Build a candidate using the existing bundle CLI, then stage it through the separate
trusted production-control tool:

```powershell
node packages/dev-kit/src/cli.js bundle games/chess-classic --out .games-dist/chess-release/1.0.0 --tag v1.0.0
node tools/releases.mjs stage .games-dist/chess-release/1.0.0 .games-dist/chess-release/1.0.0.zip
node tools/releases.mjs publish <release-uuid-from-stage>
node tools/serve-game-assets.mjs
```

Staging checks registered identity, file layout, budgets, manifest and hashes,
uploads immutable objects and inserts metadata. When a ZIP is supplied, the CLI
also verifies it contains exactly those same files. It never builds source or
executes plugins. Staging/upload is a privileged reviewed-artifact operation, not
an unauthenticated filesystem path API. The existing GitHub review gate remains
the submission entry point. Its successful check does not publish automatically.

Main/API/worker processes require normal existing Redis/Supabase configuration in
addition to the release settings. In production, the API enables release metadata
and main/workers require the internal release API; they cannot silently fall back
to highest-version-on-disk selection. A local/internal source test can continue
using the injected disk catalog without deploying the production control plane.

## R2 Standard deployment

Use two R2 Standard buckets: one for public client objects and one for private
manifest/plugin/archive objects. The implementation explicitly requests `STANDARD`
on uploads and uses conditional create-only writes. Object keys include
`<gameId>/<version>/<releaseHash>/...`; changed bytes require a new version. Object
hashes and locations live in Postgres, not in Redis alone.

Set `ARTIFACT_STORAGE=r2`, `R2_ACCOUNT_ID`, `R2_PUBLIC_BUCKET`, `R2_PRIVATE_BUCKET`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
`GAME_ASSETS_BASE_URL=https://{gameId}.games.example.net`. Keep these server-only.
Give upload/collection processes appropriate bucket write/delete access; workers
need only private-artifact read access. Use separate credentials for those roles.
The worker's plugin context receives JSON game data, never a storage client.

Serve the public bucket through `deploy/r2-assets-worker.js`, binding only that
bucket as `PUBLIC_GAME_ASSETS`. `deploy/wrangler.assets.toml.example` is a template,
not a deployed resource. A wildcard games domain gives each game its own origin;
use a different registrable domain from the portal. Configure the actual portal
origins in `GAME_SHELL_ORIGINS`. The asset Worker enforces game-specific host/path
matching, immutable cache headers, MIME headers, no outbound game networking by
default, and iframe ancestor restrictions. Keep both buckets' direct public/r2.dev
access disabled so clients cannot bypass those headers. The local asset server
serves only public client files on a separate port.

No R2 bucket, account token, DNS route or Cloudflare Worker was provisioned by this
implementation. No R2/Cloudflare account configuration was available in the session.
The R2 adapter and asset Worker have local contract tests; live account verification
and provisioning require the actual account and domain configuration.

The Docker Compose example now mounts local `.artifacts` read-only and points to
the host's release API. Set its internal token before starting it. Docker Desktop
or host-gateway connectivity must allow the internal API while the worker remains
restricted. Production R2 deployments need controlled HTTPS egress to R2 and access
to the internal API, not the local example's isolated Redis-only network. Never
mount the Docker socket or portal credentials into the worker.

## Retention, rollback and SDK notices

Superseded published releases stay for **at least 90 elapsed days after their most
recent replacement**. Republish/rollback resets the replacement clock on the next
supersession. Collection is blocked by the current publication pointer, rollback
protection, any unexpired reference, or any active async match. Legacy active async
rows without a release FK conservatively protect their game/version, and unknown
legacy versions protect all releases of that game. There is no age-only deletion
of active rooms or matches. Room/async references have no TTL; orphan references
must be reconciled against authoritative state before manual repair, not expired
merely because they look old. Unpublished drafts are not automatically collected.

Do not configure a blanket 90-day R2 expiration rule: object storage cannot see
room and match references. Run the application collector instead:

```powershell
node tools/releases.mjs protect <rollback-release-uuid>
node tools/releases.mjs publish <rollback-release-uuid>
node tools/releases.mjs collect
node tools/releases.mjs collect --watch
```

`--watch` performs non-overlapping daily sweeps with graceful signal handling. The
collector locks/rechecks eligibility, persists `deleting` before any object IO,
then deletes objects idempotently and marks the metadata `deleted`. A partial
storage failure leaves the release unavailable and retryable; it cannot be newly
pinned, republished or made a rollback target halfway through deletion. Audit
metadata and hashes survive, while old active references continue to block cleanup.

Breaking SDK/contract deprecation is announced with an effective timestamp at
least 90 days ahead. Service validation and a database constraint enforce that
minimum. Authenticated developers can read announcements at
`GET /api/sdk/deprecations`. Normal retirement stops new admissions; already-pinned matches may finish
on their existing contract. Retirement is never a retention/deletion permission.
Security emergencies can disable a release or retire a contract immediately:

```powershell
node tools/releases.mjs deprecate 1 <effective-ISO-date-at-least-90-days-ahead> breaking contract update
node tools/releases.mjs disable <release-uuid>
node tools/releases.mjs deprecate 2 <effective-ISO-date> security incident --emergency
```

Disabled releases are refused on new lookups and subsequent server actions/views;
existing browser-cached bytes cannot be recalled. Singleplayer score/session calls
also recheck the pin. Emergency disablement still does not delete referenced data.
Admin HTTP endpoints under `/api/admin/releases` use the existing admin role guard;
private metadata/pin endpoints require the separate internal token.

For rollout, drain legacy rooms or review/stage the exact artifacts they used before
switching the website. `node tools/releases.mjs backfill-async <releaseId>` attaches
only legacy async rows with an exact matching game UUID and recorded version, under
a release lock. It does not guess versions for NULL-version legacy matches. Those
need explicit review or completion before they can be launched with descriptors.
