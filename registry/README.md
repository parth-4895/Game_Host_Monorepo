# GitHub submissions

Platform administrators create `registrations/<UUID>.json` on the protected default
branch after registering the owner. Do not accept registration changes bundled with
a game submission. Require platform review/branch protection on this directory and
the validation workflows. Start from `templates/registration.json`, replace every
example value, and commit the reviewed record as `registrations/<gameId>.json`.
For example:

```json
{
  "gameId": "39c5c0ad-5c98-4626-9270-4fb44c0eec33",
  "publicName": "platform/chess-classic",
  "repository": "your-org/your-game",
  "allowedSubmitterIds": ["123456"]
}
```

`allowedSubmitterIds` contains GitHub numeric account IDs bound to the registered
platform owner, not usernames. Repository renames or ownership transfers need a
reviewed registration update. None of these values replaces the game's UUID.

## TestGame pilot handoff

The canonical `parth-4895/TestGame` manifest identity is game UUID
`3cd7b52f-a08b-441a-a160-1bcd6d1bfe66` and public name
`community/mini-connect-4`. Its registration record is
`registrations/3cd7b52f-a08b-441a-a160-1bcd6d1bfe66.json`. The corrected source
uses version `1.0.1`; the prior `v1.0.0` tag and Actions artifact contain the old
UUID and must not be submitted for this registration. The corrected tag build and
runtime check still need to run.

Before opening the submission PR:

1. Merge the identity/version correction to `parth-4895/TestGame`'s `master`
   branch and create/push the immutable `v1.0.1` tag. Do not move the existing
   `v1.0.0` tag.
2. Manually dispatch the reusable workflow from `codex/platform-bundle-workflow`
   with `game-ref` set to `v1.0.1`; verify its build and gameplay checks pass.
3. Merge the reviewed registration record to the platform's protected default
   branch. The PR validator reads registrations from its base commit.
4. Create and publish the `v1.0.1` GitHub Release in `parth-4895/TestGame`, then
   attach `game-bundle.zip` and `game-bundle.zip.sha256` from the corrected Actions artifact.
   An Actions artifact is not a GitHub Release asset, and a tag alone does not
   create a Release.
5. Add exactly `submissions/3cd7b52f-a08b-441a-a160-1bcd6d1bfe66/1.0.1.json` with
   the registered UUID/name, version `1.0.1`, release URL ending in
   `/releases/download/v1.0.1/game-bundle.zip`, and the lowercase 64-character
   digest from `game-bundle.zip.sha256`.
6. Open the PR from the GitHub account authorized by the registration. The PR
   must contain only that submission JSON file; the gate verifies the asset hash
   and manifest but does not publish the game.

The developer builds from the version tag with the same local CLI used by the
`game-bundle` workflow, attaches `game-bundle.zip` and its `.sha256` file to that
GitHub Release, and opens a PR adding `submissions/<UUID>/<version>.json`. The
submission PR must change exactly one JSON file under `submissions/`; do not include
source code, workflow changes, registration edits, or generated bundles. Use the
following metadata shape (the full example is also available at
`registry/templates/submission.json`):

```json
{
  "gameId": "39c5c0ad-5c98-4626-9270-4fb44c0eec33",
  "publicName": "platform/chess-classic",
  "version": "1.0.0",
  "releaseUrl": "https://github.com/your-org/your-game/releases/download/v1.0.0/game-bundle.zip",
  "sha256": "replace-with-the-64-character-lowercase-sha256"
}
```

The PR job runs trusted validation code and reads registrations from the base
commit. It treats the incoming checkout as data, checks the PR author's numeric identity, downloads only
from approved GitHub hosts, verifies the hash, and statically validates archive and
manifest. No submitted code executes, and no platform secrets enter the job.

A passing check or merge does not publish. Runtime conformance in a restricted
worker, content review, origin isolation, storage promotion and approval are still
release gates. This change does not implement automatic production ingestion or
automatic release promotion. Production descriptors/storage are documented in
`docs/RELEASES_AND_STORAGE.md`; a later ingestor must verify the reviewed hash again.
