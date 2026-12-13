import fs from "node:fs";
import vm from "node:vm";
import { RoomPluginContext } from "./RoomPluginContext.js";
import { IsolatedRoomPluginContext } from "./IsolatedRoomPluginContext.js";
import { SandboxContextBudget } from "./SandboxContextBudget.js";
import path from "path";
import { pathToFileURL } from "url";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("plugins");

// Loads server bundles in the game worker. Compiled definitions are cached, but each get()
// creates a room-owned instance and execution context (V8 vm for trusted code, isolated-vm for
// explicitly enabled sandbox-required code).
// rooms stay on the version they started with and a new version lives in a new folder
// so the esm import cache never needs to be invalidated
export class GameLoader {
  #cache = new Map();
  async assertRelease(id) { if(id && this.releaseClient) await this.releaseClient.getPinned(id); }

  constructor(catalogUtils, gamesDir, pluginValidator, { releaseClient = null, pluginCache = null, contextOptions = {}, isolatedPluginsEnabled = false, sandboxContextBudget = new SandboxContextBudget() } = {}) {
    this.releaseClient = releaseClient;
    this.pluginCache = pluginCache;
    this.catalogUtils = catalogUtils;
    this.gamesDir = gamesDir;
    this.pluginValidator = pluginValidator;
    this.contextOptions = contextOptions;
    this.isolatedPluginsEnabled = isolatedPluginsEnabled;
    this.sandboxContextBudget = sandboxContextBudget;
  }

  sandboxUsage() { return this.sandboxContextBudget.snapshot(); }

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
    const sandboxed = game.trustLevel === "sandboxed";
    if (sandboxed && !this.isolatedPluginsEnabled) {
      throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId,
        reason: "Isolated plugin execution is disabled until the production security gate is explicitly enabled" });
    }

    // Bundles have a self-contained IIFE; evaluating it anew also separates module globals.
    const contextPath = path.join(this.gamesDir, path.dirname(entry.serverEntry), "context.js");
    const contextSource = fs.existsSync(contextPath) ? fs.readFileSync(contextPath, "utf8") : null;
    const contextScript = contextSource === null ? null : new vm.Script(contextSource, { filename: contextPath });
    // Source-tree first-party fixtures keep their ESM path. Never use this for uploaded code.
    if (!contextScript && sandboxed) {
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { gameId, reason: "Missing context bundle" });
    }
    const module = contextScript || sandboxed ? null : await import(pathToFileURL(path.join(this.gamesDir, entry.serverEntry)).href);
    return this.#factory(gameId, version, entry.manifest, contextScript, module, null, { sandboxed, contextSource });
  }

  async #release(gameId, version, releaseId) {
    const r = releaseId ? await this.releaseClient.getPinned(releaseId)
      : version ? await this.releaseClient.getVersion(gameId, version) : await this.releaseClient.getPublished(gameId);
    if (r.gameId !== gameId || (version && r.version !== version)) throw new AppError(Errors.GAME_VERSION_NOT_FOUND, { gameId, version, releaseId });
    const sandboxed = r.trustLevel === "sandboxed";
    if (sandboxed && !this.isolatedPluginsEnabled) throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId, reason: "Isolated plugin execution is disabled until the production security gate is explicitly enabled" });
    if (!sandboxed && r.trustLevel !== "trusted") throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId, reason: "Invalid game trust level" });
    if (!r.descriptor.plugin || !this.pluginCache) throw new AppError(Errors.SERVER_ENTRY_MISSING, { gameId });
    // Verify cached bytes on EVERY acquisition, even when a compiled definition is cached.
    const source = await this.pluginCache.read(r.descriptor.plugin);
    const key = 'release:' + r.id + ':' + r.releaseHash;
    if (!this.#cache.has(key)) this.#cache.set(key, Promise.resolve(this.#factory(gameId, r.version, r.descriptor.manifest,
      sandboxed ? null : new vm.Script(source, { filename: r.descriptor.plugin.sha256 + '.js' }), null, r, { sandboxed, contextSource: source })));
    return (await this.#cache.get(key))();
  }

  #factory(gameId, version, manifest, contextScript, module, release = null, { sandboxed = false, contextSource = null } = {}) {
    return async () => {
      const releaseBudget = sandboxed ? this.sandboxContextBudget.acquire() : null;
      let context = null;
      try {
        context = sandboxed
          ? await IsolatedRoomPluginContext.create(contextSource, this.contextOptions)
          : contextScript ? new RoomPluginContext(contextScript, this.contextOptions) : null;
        const Plugin = module?.default;
        if (!context && typeof Plugin !== "function") {
          throw new AppError(Errors.PLUGIN_NO_DEFAULT_EXPORT, { gameId, version });
        }
        const plugin = context?.plugin ?? new Plugin();
        const actionSchema = context?.actionSchema ?? module.actionSchema;
        this.pluginValidator.validate(plugin, actionSchema, manifest);

        const validatePayload = (payload) => {
          const result = actionSchema.safeParse(payload);
          if (result.success) return { valid: true, data: result.data, error: null };
          const error = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ");
          return { valid: false, data: null, error };
        };

        log.info({ gameId, version, executionModel: manifest.executionModel }, "game loaded");
        let disposed = false;
        return {
          gameId, version, manifest, plugin, validatePayload,
          ...(release ? { releaseId: release.id } : {}),
          dispose: () => {
            if (disposed) return;
            disposed = true;
            try { context?.dispose(); }
            finally { releaseBudget?.(); }
          },
        };
      } catch (err) {
        try { context?.dispose(); }
        finally { releaseBudget?.(); }
        throw err;
      }
    };
  }
}
