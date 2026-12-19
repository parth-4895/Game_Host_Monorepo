# Game Plugin SDK

JavaScript contract and manifest validation library for games hosted by Game Portal.
The package exposes the server plugin contract, manifest schema and standard plugin
errors. It does not contain the host runtime, client bridge, upload credentials or a
release publisher.

## Install

Install the SemVer release matching your game manifest's `sdkVersion` range:

```sh
npm install game-plugin-sdk
```

Browser clients install `@parthgoyal123/console-sdk` (or `@parthgoyal123/console-sdk-async` for async turn-based games). For local playtesting, bundling, validation, and bot/scenario simulation, install `@parthgoyal123/dev-kit` as a dev dependency (`npm install -D @parthgoyal123/dev-kit`). Inside the monorepo, packages are developed together via pnpm workspaces.

## Imports

```js
import { GamePluginContract } from "game-plugin-sdk";
import { manifestSchema, validateSubmissionManifest } from "game-plugin-sdk/manifest";
import { InvalidActionError } from "game-plugin-sdk/errors";
```

Existing extension imports remain available for compatibility:
`game-plugin-sdk/GamePluginContract.js`, `game-plugin-sdk/ManifestSchema.js` and
`game-plugin-sdk/PluginErrors.js`.

## Runtime contract

Server plugins export a default class and a Zod `actionSchema` named export. Hooks
must be synchronous and deterministic, and all resumable information must be stored
in JSON game state so a fresh context can restore a match. Throw `InvalidActionError`
for a game-rule rejection. Read the contract source and the checked-in chess game for
the current hook signatures and examples; the platform may add hooks only with a
compatible contract version and migration notice.

Manifests use format version 1. `manifestSchema` validates format and supported
execution model fields. `validateSubmissionManifest` additionally checks UUID and
public-name identity against the platform-owned registration and rejects third-party
`sync_tick` submissions. Identity is assigned by the platform; never generate a new
game UUID from a GitHub repository or release tag.

Install `@parthgoyal123/dev-kit` to run your game locally (`npx console-game dev`), build deterministic release archives (`npx console-game bundle`), and run runtime conformance & simulation checks (`npx console-game validate --runtime` and `npx console-game simulate`). A passing local check or submission check does not publish a game or enable public server-plugin execution.
