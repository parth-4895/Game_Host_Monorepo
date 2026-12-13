import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { manifestSchema, validateSubmissionManifest, compareGameVersions } from "../../packages/game-plugin-sdk/ManifestSchema.js";

const chess = JSON.parse(fs.readFileSync(new URL("../../games/chess-classic/manifest.json", import.meta.url)));
test("manifest format, strict fields and SDK compatibility", () => {
  const parsed = manifestSchema.parse(chess);
  assert.deepEqual(parsed.capabilities, { rendersOwnLobby: false, handlesDisconnectUI: false });
  assert.equal(parsed.sandboxPermissions.allowPopups, false);
  for (const changes of [
    { manifestVersion: 2 }, { sdkVersion: "^2.0.0" }, { sdkVersion: "banana" },
    { version: "latest" }, { version: "01.0.0" }, { gameId: "author/repo" },
    { trustLevel: "trusted" }, { capabilities: { hiddenCapability: true } },
    { sandboxPermissions: { allowTopNavigation: true } },
    { turnConfig: { turnTimeOutSeconds: 30, turnTimeOutAction: "forefit" } },
    { tickConfig: { tickRateHz: 10, tickBudgetMs: 20, cpuCost: 1 } },
  ]) assert.equal(manifestSchema.safeParse({ ...chess, ...changes }).success, false, JSON.stringify(changes));
  assert.equal(manifestSchema.safeParse({ ...chess, version: "1.2.3-rc.1+build.42" }).success, true);
  assert.ok(compareGameVersions("1.2.3-rc.1", "1.2.3") < 0);
});
test("async uses only asyncConfig; public admission defers tick but retains internal tick schema", () => {
  const { turnConfig, ...base } = chess;
  assert.equal(manifestSchema.safeParse({ ...base, executionModel: "async", asyncConfig: { turnTimeoutHours: 48, abandonmentAction: "forfeit" } }).success, true);
  const tick = { ...base, executionModel: "sync_tick", tickConfig: { tickRateHz: 20, tickBudgetMs: 20, cpuCost: 1 } };
  assert.ok(manifestSchema.safeParse(tick).success);
  assert.throws(() => validateSubmissionManifest(tick), /deferred/);
  assert.equal(manifestSchema.safeParse({ ...base, executionModel: "singleplayer", playerConfig: { minPlayers: 1, maxPlayers: 1 }, leaderboardTypes: ["score"] }).success, true);
});
test("registration binds UUID and public name independently of GitHub metadata", () => {
  const registration = { gameId: chess.gameId, publicName: chess.publicName };
  assert.equal(validateSubmissionManifest(chess, registration).gameId, chess.gameId);
  assert.throws(() => validateSubmissionManifest({ ...chess, publicName: "someone/else" }, registration), /registered/);
  assert.throws(() => validateSubmissionManifest({ ...chess, gameId: "11111111-1111-4111-8111-111111111111" }, registration), /registered/);
});
