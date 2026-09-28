import path from "path";
import { pathToFileURL } from "url";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("plugins");

// loads the server side code of a game from disk inside the game worker
// one plugin instance per game version is shared by all rooms (plugins are pure),
// rooms stay on the version they started with and a new version lives in a new folder
// so the esm import cache never needs to be invalidated
export class GameLoader {
  #cache = new Map();

  constructor(catalogUtils, gamesDir, pluginValidator) {
    this.catalogUtils = catalogUtils;
    this.gamesDir = gamesDir;
    this.pluginValidator = pluginValidator;
  }

  // -> { gameId, version, manifest, plugin, validatePayload }
  async get(gameId, version) {
    const game = await this.catalogUtils.getGame(gameId);
    const resolvedVersion = version ?? game.latestVersion;
    const key = `${gameId}@${resolvedVersion}`;

    if (!this.#cache.has(key)) {
      const loading = this.#load(game, gameId, resolvedVersion);
      this.#cache.set(key, loading);
      // a failed load is not cached so it can be retried
      loading.catch(() => this.#cache.delete(key));
    }
    return this.#cache.get(key);
  }

  async #load(game, gameId, version) {
    const entry = game.versions?.[version];
    if (!entry) {
      throw new AppError(Errors.GAME_VERSION_NOT_FOUND, { gameId, version });
    }

    const module = await import(
      pathToFileURL(path.join(this.gamesDir, entry.serverEntry)).href
    );
    const Plugin = module.default;
    if (typeof Plugin !== "function") {
      throw new AppError(Errors.PLUGIN_NO_DEFAULT_EXPORT, { gameId, version, serverEntry: entry.serverEntry });
    }
    const plugin = new Plugin();
    this.pluginValidator.validate(plugin, module.actionSchema, entry.manifest);

    const actionSchema = module.actionSchema;
    const validatePayload = (payload) => {
      const result = actionSchema.safeParse(payload);
      if (result.success) {
        return { valid: true, data: result.data, error: null };
      }
      const error = result.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join(", ");
      return { valid: false, data: null, error };
    };

    log.info({ gameId, version, executionModel: entry.manifest.executionModel }, "game loaded");
    return { gameId, version, manifest: entry.manifest, plugin, validatePayload };
  }
}
