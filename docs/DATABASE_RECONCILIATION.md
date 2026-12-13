# Legacy database adoption

The hosted database originally contained a legacy text-ID schema, while current repositories require UUID identities, profile/energy fields, canonical friendships and typed invites. Migration 001 had committed; migration 002 failed and rolled back. No baseline migration SQL was weakened with `IF NOT EXISTS` and no unapplied version was blindly marked complete.

The user confirmed that the legacy entries have no remaining purpose and authorized their removal. The selected mode is an **empty application baseline**. Authentication accounts are outside that reset and are not changed or automatically linked by email.

## Reviewed operation

`packages/data/scripts/reconcileLegacy.js` is an explicit one-time administrative tool. It refuses unfamiliar table shapes, dependencies, data mappings or migration ledgers. It is separate from the normal forward migration runner.

The operation acquires the migration advisory lock and table locks, then performs all of the following in one transaction:

1. Move original `users`, `games`, `friendships` and `invites` objects into private schema `legacy_adoption_v1`, preserving their columns, primary keys and raw data.
2. Snapshot legacy room/match tables and the original ledger/developers table into that schema. Browser/database API roles have no access to the rollback schema or its tables.
3. Execute the actual migrations 002–019 and insert ledger entries only after each file's SQL executes successfully.
4. Leave new application users/games/friendships/invites empty. Clear obsolete rows from the retained legacy public room/match tables after saving/verifying snapshots. No `auth.users` rows are changed.
5. Enable RLS and revoke direct browser-role access on newly created public application tables. The backend repositories retain their direct database path.
6. Verify archived row counts/digests and run real repository SQL reads for profiles/UUID batches, energy, friendships, invites, catalog and releases. No Redis cache writes are performed.
7. Retain an owner-only adoption audit with the reviewed plan, data digests and migration file hashes; commit only after all checks pass.

The snapshot accounts for 21 legacy rows: 5 users, 4 friendships, 4 invites, 2 rooms, 4 room players and 2 matches. Legacy games and match players were empty. Five legacy user IDs did not match authentication IDs; none were silently reassigned or linked.

Applied and verified on 5 December 2026: all 19 migrations are recorded, all eight active legacy/application tables are empty, the private rollback copy contains all 21 rows, no invalid constraints/indexes were found, and all public tables have RLS enabled. `anon` and `authenticated` have no usage permission on the archive schema. A subsequent normal migration run applied zero migrations. Application repository source files required no changes.

## Safety and verification

Before application, the entire operation was rehearsed against the configured database and rolled back. The schema/data fingerprint after rollback matched the pre-rehearsal plan. Applying requires that same fingerprint and an explicit data-handling flag:

```powershell
node packages/data/scripts/reconcileLegacy.js --plan --reset-legacy-data
node packages/data/scripts/reconcileLegacy.js --rehearse --reset-legacy-data
# Only for a matching reviewed legacy database, once:
node packages/data/scripts/reconcileLegacy.js --apply --reset-legacy-data --expected-plan=<reviewed-fingerprint>
```

After adoption, use `node packages/data/scripts/migrate.js --status` and the normal runner. Re-running adoption must fail closed against a ledger that has progressed beyond migration 001.

Keep the private rollback copy until acceptance is complete. Restoring it after new application writes requires a separate reviewed maintenance operation; do not blindly replace current tables. Purging the copy is also a separate deliberate operation. Do not expose archived records through an API or commit data dumps to GitHub.

This database operation does not provision R2, deploy services, change authentication accounts or prove the PG/Redis application stack and browser walkthrough have passed.
