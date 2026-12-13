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

The current `parth-4895/TestGame` manifest identity is game UUID
`7a4e8c12-9b3d-4f1a-8e2c-5d6f7a8b9c01` and public name
`community/mini-connect-4`. Its registration record is
`registrations/7a4e8c12-9b3d-4f1a-8e2c-5d6f7a8b9c01.json`. Keep that UUID: the
separately generated UUIDs are not present in the tagged manifest. The external
tagged build and runtime check passed in [Actions run #5](https://github.com/parth-4895/TestGame/actions/runs/49120047398),
which uploaded `game-bundle-v1.0.0` as an Actions artifact.

Before opening the submission PR:

1. Merge the reviewed registration record to the platform's protected default
   branch. The PR validator reads registrations from its base commit.
2. Create and publish the `v1.0.0` GitHub Release in `parth-4895/TestGame`, then
   attach `game-bundle.zip` and `game-bundle.zip.sha256` from the Actions artifact.
   An Actions artifact is not a GitHub Release asset, and a tag alone does not
   create a Release.
3. Add exactly `submissions/7a4e8c12-9b3d-4f1a-8e2c-5d6f7a8b9c01/1.0.0.json` with
   the registered UUID/name, version `1.0.0`, release URL ending in
   `/releases/download/v1.0.0/game-bundle.zip`, and the lowercase 64-character
   digest from `game-bundle.zip.sha256`.
4. Open the PR from the GitHub account authorized by the registration. The PR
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
