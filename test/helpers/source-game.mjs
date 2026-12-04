// Source game tests do not depend on generated bundles or filesystem symlinks.
import fs from "node:fs";
import path from "node:path";
import { manifestSchema } from "../../packages/game-plugin-sdk/ManifestSchema.js";
import { GameLoader } from "../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../apps/game-server/src/plugins/PluginValidator.js";

export function sourceGame(gameRoot) {
  const manifest = manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(gameRoot, "manifest.json"), "utf8")));
  const catalog = { [manifest.gameId]: { displayName: manifest.displayName, executionModel: manifest.executionModel,
    latestVersion: manifest.version, versions: { [manifest.version]: { manifest, serverEntry: "server/index.js" } } } };
  const loader = new GameLoader({ getGame: async id => catalog[id] }, gameRoot, new PluginValidator());
  return { catalog, loader, gameId: manifest.gameId };
}
