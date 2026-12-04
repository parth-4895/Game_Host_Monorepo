import fs from "node:fs";
import vm from "node:vm";
import { RoomPluginContext } from "./RoomPluginContext.js";
import path from "path";
import { pathToFileURL } from "url";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("plugins");

// loads the server side code of a game from disk inside the game worker
// compiled definitions are cached, but each get() creates a new room-owned instance/context.
// rooms stay on the version they started with and a new version lives in a new folder
// so the esm import cache never needs to be invalidated
export class GameLoader {
  #cache = new Map();
  async assertRelease(id) { if(id && this.releaseClient) await this.releaseClient.getPinned(id); }

  constructor(catalogUtils, gamesDir, pluginValidator, { releaseClient = null, pluginCache = null } = {}) {
    this.releaseClient = releaseClient;
    this.pluginCache = pluginCache;
    this.catalogUtils = catalogUtils;
    this.gamesDir = gamesDir;
    this.pluginValidator = pluginValidator;
  }

  // -> { gameId, version, manifest, plugin, validatePayload }
  async get(gameId, version, releaseId) {
    if (this.releaseClient) return this.#release(gameId, version, releaseId);
    const game = await this.catalogUtils.getGame(gameId);
    const resolvedVersion = version ?? game.latestVersion;
    const key = `${gameId}@${resolvedVersion}`;

    if (!this.#cache.has(key)) {
      const loading = this.#load(game, gameId, resolvedVersion);
      this.#cache.set(key, loading);
      // a failed load is not cached so it can be retried
      loading.catch(() => this.#cache.delete(key));
    }
    const create = await this.#cache.get(key);
    return create();
  }

  async #load(game, gameId, version) {
    const entry = game.versions?.[version];
    if (!entry) {
      throw new AppError(Errors.GAME_VERSION_NOT_FOUND, { gameId, version });
    }
    // The current context backend separates reviewed code, not hostile tenants.
    // Do not silently treat a sandbox-required catalog entry as trusted execution.
    if (game.trustLevel === "sandboxed") {
      throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId,
        reason: "Public untrusted execution requires the production isolation backend; context-only execution is not sufficient" });
    }

    // Bundles have a self-contained IIFE; evaluating it anew also separates module globals.
    const contextPath = path.join(this.gamesDir, path.dirname(entry.serverEntry), "context.js");
    const contextScript = fs.existsSync(contextPath)
      ? new vm.Script(fs.readFileSync(contextPath, "utf8"), { filename: contextPath }) : null;
    // Source-tree first-party fixtures keep their ESM path. Never use this for uploaded code.
    if (!contextScript && game.trustLevel === "sandboxed") {
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { gameId, reason: "Missing context bundle" });
    }
    const module = contextScript ? null : await import(pathToFileURL(path.join(this.gamesDir, entry.serverEntry)).href);
    return this.#factory(gameId, version, entry.manifest, contextScript, module);
  }

  async #release(gameId, version, releaseId) {
    const r = releaseId ? await this.releaseClient.getPinned(releaseId)
      : version ? await this.releaseClient.getVersion(gameId, version) : await this.releaseClient.getPublished(gameId);
    if (r.gameId !== gameId || (version && r.version !== version)) throw new AppError(Errors.GAME_VERSION_NOT_FOUND, { gameId, version, releaseId });
    if (r.trustLevel !== "trusted") throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId, reason: "Production isolation backend required" });
    if (!r.descriptor.plugin || !this.pluginCache) throw new AppError(Errors.SERVER_ENTRY_MISSING, { gameId });
    // Verify cached bytes on EVERY acquisition, even when a compiled definition is cached.
    const source = await this.pluginCache.read(r.descriptor.plugin);
    const key = 'release:' + r.id + ':' + r.releaseHash;
    if (!this.#cache.has(key)) this.#cache.set(key, Promise.resolve(this.#factory(gameId, r.version, r.descriptor.manifest,
      new vm.Script(source, { filename: r.descriptor.plugin.sha256 + '.js' }), null, r)));
    return (await this.#cache.get(key))();
  }

  #factory(gameId, version, manifest, contextScript, module, release = null) {
    return () => {
      const context = contextScript ? new RoomPluginContext(contextScript) : null;
      const Plugin = module?.default;
      if (!context && typeof Plugin !== "function") {
        throw new AppError(Errors.PLUGIN_NO_DEFAULT_EXPORT, { gameId, version });
      }
      const plugin = context?.plugin ?? new Plugin();
      const actionSchema = context?.actionSchema ?? module.actionSchema;
      try { this.pluginValidator.validate(plugin, actionSchema, manifest); }
      catch (err) { context?.dispose(); throw err; }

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

      log.info({ gameId, version, executionModel: manifest.executionModel }, "game loaded");
      return { gameId, version, manifest, plugin, validatePayload, ...(release ? { releaseId: release.id } : {}), dispose: () => context?.dispose() };
    };
  }
}
