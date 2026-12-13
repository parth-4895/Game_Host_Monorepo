import test from "node:test";
import assert from "node:assert/strict";
import { GamePluginContract } from "game-plugin-sdk";
import { manifestSchema } from "game-plugin-sdk/manifest";
import { InvalidActionError } from "game-plugin-sdk/errors";
import { manifestSchema as legacyManifestSchema } from "game-plugin-sdk/ManifestSchema.js";
import { GamePluginContract as legacyContract } from "game-plugin-sdk/GamePluginContract.js";

test("SDK package exports expose the public API and preserve existing subpaths", () => {
  assert.equal(GamePluginContract, legacyContract);
  assert.equal(manifestSchema, legacyManifestSchema);
  assert.equal(typeof InvalidActionError, "function");
});
