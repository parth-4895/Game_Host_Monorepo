# Game Plugin SDK

JavaScript contract and manifest validation library for games hosted by Game Portal.
The package exposes the server plugin contract, manifest schema and standard plugin
errors. It does not contain the host runtime, client bridge, upload credentials or a
release publisher.

## Install

When the package is published, install the version selected by the platform:

```sh
npm install game-plugin-sdk
```

The repository currently develops this package as a workspace package. A published
package version and registry release are not available yet; do not rely on an npm
install until the platform publishes one.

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

See `../../docs/DEVELOPER_PIPELINE.md` and `../../registry/README.md` for building,
GitHub submission metadata and review gates. A passing submission check does not
publish a game or enable public server-plugin execution.
