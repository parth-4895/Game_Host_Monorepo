// game catalog + plugin contract: what `pnpm build:catalog` accepts, skips, and what the worker loads
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { GS, FIXTURES, imp } from "../helpers/paths.mjs";

const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { manifestSchema } = await imp("apps/game-server/src/gameCatalogScripts/ManifestSchema.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");

const TTT_ID = "a81557c4-a456-447e-902f-a417a7a34242";
const TICK_ID = "0b7f7d3c-6a55-4b1e-9d53-2f1c7a7e0001";
const tttManifest = JSON.parse(fs.readFileSync(path.join(GS, "games/tic-tac-toe/1.0.0/manifest.json"), "utf8"));

// a games dir in a temp folder: { "game/1.0.0": manifest | null, ... } (+ server/index.js unless noServer)
function gamesDir(layout) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-test-"));
  for (const [folder, { manifest, noServer }] of Object.entries(layout)) {
    fs.mkdirSync(path.join(dir, folder, "server"), { recursive: true });
    if (manifest) fs.writeFileSync(path.join(dir, folder, "manifest.json"), JSON.stringify(manifest));
    if (!noServer) fs.writeFileSync(path.join(dir, folder, "server/index.js"), "export default class {}");
  }
  return dir;
}
const manifest = (over = {}) => ({ ...tttManifest, ...over });

test("the repo's games build into a catalog (tic-tac-toe, and flappy-duel through its symlink)", () => {
  const catalog = buildCatalog(path.join(GS, "games"));
  assert.equal(catalog["359e912b-0dbd-4481-8a4e-bbd18df20b78"]?.displayName, "Flappy Duel", "symlinked game folders are followed");
  assert.equal(catalog[TTT_ID].displayName, "Tic Tac Toe");
  assert.equal(catalog[TTT_ID].latestVersion, "1.0.0");
  assert.equal(catalog[TTT_ID].versions["1.0.0"].serverEntry, "tic-tac-toe/1.0.0/server/index.js");
});

test("manifest rules: turnConfig for sync_state, tickConfig for sync_tick, min <= max players", () => {
  assert.ok(manifestSchema.safeParse(tttManifest).success);
  assert.ok(!manifestSchema.safeParse(manifest({ turnConfig: undefined })).success, "sync_state without turnConfig");
  assert.ok(!manifestSchema.safeParse(manifest({ executionModel: "sync_tick" })).success, "sync_tick without tickConfig");
  assert.ok(!manifestSchema.safeParse(manifest({ playerConfig: { minPlayers: 3, maxPlayers: 2 } })).success);
  assert.ok(!manifestSchema.safeParse(manifest({ playerConfig: { minPlayers: 1, maxPlayers: 9 } })).success, "max 8 players");
  assert.ok(!manifestSchema.safeParse(manifest({ gameId: "not-a-uuid" })).success);
  const tick = JSON.parse(fs.readFileSync(path.join(FIXTURES, "games/tick-counter/1.0.0/manifest.json"), "utf8"));
  assert.ok(manifestSchema.safeParse(tick).success, "the tick fixture is valid");
});

test("broken game versions are skipped, the rest of the catalog still builds", () => {
  const dir = gamesDir({
    "good/1.0.0": { manifest: manifest({ gameId: "11111111-1111-4111-8111-111111111111" }) },
    "no-manifest/1.0.0": {},
    "invalid/1.0.0": { manifest: manifest({ gameId: "22222222-2222-4222-8222-222222222222", executionModel: "nope" }) },
    "wrong-folder/2.0.0": { manifest: manifest({ gameId: "33333333-3333-4333-8333-333333333333" }) }, // says 1.0.0
    "no-server/1.0.0": { manifest: manifest({ gameId: "44444444-4444-4444-8444-444444444444" }), noServer: true },
  });
  const catalog = buildCatalog(dir);
  assert.deepEqual(Object.keys(catalog), ["11111111-1111-4111-8111-111111111111"]);
});

test("versions: the latest is picked by semver; a duplicate gameId in a later folder (name order) is skipped", () => {
  const id = "55555555-5555-4555-8555-555555555555";
  const dir = gamesDir({
    "game/1.2.0": { manifest: manifest({ gameId: id, version: "1.2.0" }) },
    "game/1.10.0": { manifest: manifest({ gameId: id, version: "1.10.0" }) },
    "zz-copy/1.0.0": { manifest: manifest({ gameId: id, version: "1.0.0" }) },
  });
  const catalog = buildCatalog(dir);
  assert.equal(catalog[id].latestVersion, "1.10.0");
  assert.equal(catalog[id].folderName, "game");
  assert.deepEqual(Object.keys(catalog[id].versions).sort(), ["1.10.0", "1.2.0"]);
});

test("plugin contract: missing methods, wrong execution model, no onTick, no actionSchema are refused (E6005)", () => {
  const v = new PluginValidator();
  const good = { getInitialState() {}, applyAction() {}, checkWinCondition() {}, getExecutionModel: () => "sync_state" };
  const schema = { safeParse() {} };
  assert.doesNotThrow(() => v.validate(good, schema, tttManifest));
  const refuse = (plugin, s, m) => assert.throws(() => v.validate(plugin, s, m), (e) => e.code === "E6005");
  refuse({ ...good, applyAction: undefined }, schema, tttManifest);
  refuse({ ...good, getExecutionModel: () => "sync_tick" }, schema, tttManifest);
  refuse({ ...good, getExecutionModel: () => "sync_tick" }, schema, { ...tttManifest, executionModel: "sync_tick" }); // no onTick
  refuse(good, undefined, tttManifest);
  refuse({ ...good, getExecutionModel: () => "singleplayer" }, schema, { ...tttManifest, executionModel: "singleplayer" }); // not run by workers
  // async games run in the workers too (one command at a time from gs:async)
  assert.doesNotThrow(() => v.validate({ ...good, getExecutionModel: () => "async" }, schema, { ...tttManifest, executionModel: "async" }));
});

test("the loader loads both example games and validates payloads with the game's schema", async () => {
  const catalog = { ...buildCatalog(path.join(GS, "games")) };
  const fixtures = buildCatalog(path.join(FIXTURES, "games"));
  const loaderFor = (cat, dir) => new GameLoader({ getGame: async (id) => cat[id] }, dir, new PluginValidator());

  const ttt = await loaderFor(catalog, path.join(GS, "games")).get(TTT_ID);
  assert.equal(ttt.version, "1.0.0");
  assert.deepEqual(ttt.validatePayload({ cell: 4 }), { valid: true, data: { cell: 4 }, error: null });
  assert.equal(ttt.validatePayload({ cell: 9 }).valid, false);

  const tick = await loaderFor(fixtures, path.join(FIXTURES, "games")).get(TICK_ID);
  assert.equal(tick.manifest.executionModel, "sync_tick");
  assert.equal(tick.validatePayload({ add: 0 }).valid, false);

  await assert.rejects(loaderFor(catalog, path.join(GS, "games")).get(TTT_ID, "9.9.9"), (e) => e.code === "E6003");
});
