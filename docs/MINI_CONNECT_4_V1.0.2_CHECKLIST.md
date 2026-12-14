# Mini Connect-4 v1.0.2 release checklist

This checklist prepares the next TestGame release. It does not publish a release,
register a game, or approve production execution.

## Identity and build inputs

- Game UUID: `3cd7b52f-a08b-441a-a160-1bcd6d1bfe66`
- Public name: `community/mini-connect-4`
- Execution model: `sync_state`
- Release version: `1.0.2` in both `package.json` and `manifest.json`
- `sdkVersion`: `^1.0.0`
- SDK dependencies: `game-plugin-sdk@^1.0.0` and
  `@parthgoyal123/console-sdk@^1.0.0`; no `workspace:*` dependencies
- The TestGame caller pins the reusable platform workflow by full commit SHA and
  sets its platform checkout to `4aa1592cb9a4ba2fca04385bba9a46d0209b54a8`.
  Current pins are reusable workflow
  `0afab3d33abb349361f2c4b8c7e991aca3d85183` and platform ref
  `4aa1592cb9a4ba2fca04385bba9a46d0209b54a8`.

## Completed preflight

- The SDK-scope migration is merged into TestGame `master` at
  `3c5ba11d7b19fa84ed21a1a49c5d4d0a8e8e54c9`.
- The merged standalone workflow passed dependency installation, plugin tests,
  and the client build at version `1.0.1`:
  [GitHub Actions run](https://github.com/parth-4895/TestGame/actions/runs/49356337964).
- A disposable local checkout with candidate version `1.0.2` passed a frozen
  dependency install, all 5 plugin tests, Vite production build, platform bundle
  build, archive validation, and the author-game check. The seeded gameplay check
  ended all three runs with `connect_4` results and no rejected moves.
- The candidate bundle check reported UUID
  `3cd7b52f-a08b-441a-a160-1bcd6d1bfe66`, public name
  `community/mini-connect-4`, version `1.0.2`, and `sync_state`. The generated
  local archive SHA-256 was
  `7f2b4c9d4debfce3ecbfea923cf726b214182a7bff549d479cfa4fcf4957f4a7`.
  This is a disposable preflight result; use the hash from the eventual release
  workflow artifact for submission.

## Release steps (after explicit release approval)

1. Update `package.json` and `manifest.json` on TestGame `master` to `1.0.2`,
   verify the UUID/public name above, and merge the version change.
2. Create and push tag `v1.0.2` at that merged source commit. TestGame's tag
   workflow calls the reusable platform workflow pinned by SHA; the bundle job
   checks out the tag and verifies that it matches the manifest version.
3. Confirm the workflow succeeds. Download its `game-bundle` Actions artifact,
   containing `game-bundle.zip`, `game-bundle.zip.sha256`, and
   `game-checks.json`. Verify the ZIP hash against the generated sidecar.
4. Create GitHub Release `v1.0.2` in `parth-4895/TestGame` and attach the ZIP and
   SHA-256 sidecar as `game-bundle.zip` and `game-bundle.zip.sha256`.
5. Read the hash from that workflow artifact and prepare
   `submissions/3cd7b52f-a08b-441a-a160-1bcd6d1bfe66/1.0.2.json` with exactly:

   ```json
   {
     "gameId": "3cd7b52f-a08b-441a-a160-1bcd6d1bfe66",
     "publicName": "community/mini-connect-4",
     "version": "1.0.2",
     "releaseUrl": "https://github.com/parth-4895/TestGame/releases/download/v1.0.2/game-bundle.zip",
     "sha256": "<64 lowercase hex characters from the workflow artifact>"
   }
   ```

6. Before opening a submission PR, confirm the platform registration on its
   protected default branch has this UUID, public name, repository
   `parth-4895/TestGame`, and the owner's numeric GitHub account ID. The PR must
   change only the one submission JSON file. Confirm the platform's static
   submission validation workflow passes; a passing check or merge is not
   production publication.

## Current boundary

No tag, GitHub Release, or submission PR has been created for `1.0.2`. The local
preflight reproduces the platform build and checks but is not the tag-triggered
GitHub workflow run. Do not reuse the preflight ZIP hash as the submission hash.
