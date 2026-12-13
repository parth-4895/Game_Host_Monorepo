# GitHub submissions

Platform administrators create `registrations/<UUID>.json` on the protected default
branch after registering the owner. Do not accept registration changes bundled with
a game submission. Require platform review/branch protection on this directory and
the validation workflows. An example registration (replace all example values):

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
