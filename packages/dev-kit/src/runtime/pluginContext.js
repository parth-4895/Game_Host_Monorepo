// Clean-room local plugin loader and vm execution realm for @parthgoyal123/dev-kit.
// Executes trusted local developer code in a per-room vm context with optional conformance checks.
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { DevKitError, ErrorDefs } from "./errors.js";

export const PLUGIN_HOOKS = Object.freeze([
  "getInitialState",
  "applyAction",
  "checkWinCondition",
  "onTick",
  "getPlayerView",
  "onPlayerConnectionChange",
  "getLegalActions",
  "getCurrentTurn",
  "onTurnTimeout",
  "getExecutionModel",
]);

const REQUIRED_HOOKS = Object.freeze([
  "getInitialState",
  "applyAction",
  "checkWinCondition",
  "getExecutionModel",
]);

// Self-contained factory evaluated inside the vm realm when conformance mode is enabled.
function createContractChecks() {
  let mutation = null;
  const rejectWrite = () => {
    mutation = "Plugin mutated an input argument";
    throw new Error(mutation);
  };

  function readonly(value, cache = new WeakMap()) {
    if (!value || typeof value !== "object") return value;
    if (cache.has(value)) return cache.get(value);
    const proxy = new Proxy(value, {
      get(target, key) {
        return readonly(Reflect.get(target, key), cache);
      },
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        return descriptor && Object.hasOwn(descriptor, "value")
          ? { ...descriptor, value: readonly(descriptor.value, cache) }
          : descriptor;
      },
      set: rejectWrite,
      deleteProperty: rejectWrite,
      defineProperty: rejectWrite,
      setPrototypeOf: rejectWrite,
      preventExtensions: rejectWrite,
    });
    cache.set(value, proxy);
    return proxy;
  }

  function assertJSON(value) {
    let nodes = 0;
    const ancestors = new Set();
    function visit(item, depth = 0) {
      if (++nodes > 100000 || depth > 100) throw new Error("Plugin JSON exceeds structural budget");
      if (item === null || typeof item === "boolean" || typeof item === "string") return;
      if (typeof item === "number" && Number.isFinite(item)) return;
      if (typeof item !== "object") throw new Error("Plugin output must round-trip through JSON without losing values");
      if (ancestors.has(item)) throw new Error("Plugin output contains a cycle");
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) {
        throw new Error("Plugin output must contain only plain JSON objects and arrays");
      }
      if (Object.getOwnPropertySymbols(item).length) throw new Error("Plugin output contains symbol keys");
      ancestors.add(item);
      if (Array.isArray(item)) {
        for (let i = 0; i < item.length; i++) {
          if (!Object.hasOwn(item, i)) throw new Error("Plugin output contains a sparse array");
        }
      }
      for (const key of Object.getOwnPropertyNames(item)) {
        if (Array.isArray(item) && key === "length") continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor.enumerable || descriptor.get || descriptor.set) {
          throw new Error("Plugin output contains a non-JSON property");
        }
        if (Array.isArray(item) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)) {
          throw new Error("Plugin array contains a property JSON would discard");
        }
        visit(descriptor.value, depth + 1);
      }
      ancestors.delete(item);
    }
    visit(value);
    if (JSON.stringify(value).length > 1024 * 1024) throw new Error("Plugin JSON exceeds 1 MB");
  }

  return {
    readonly,
    assertJSON,
    start() { mutation = null; },
    finish() { if (mutation) throw new Error(mutation); },
  };
}

export class LocalPluginContext {
  constructor(script, { timeoutMs = 100, startupTimeoutMs = 1000, conformance = false } = {}) {
    this.timeoutMs = timeoutMs;
    this.conformance = conformance;
    this.context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    try {
      script.runInContext(this.context, { timeout: startupTimeoutMs });
      this.run("globalThis.__roomPlugin = new ConsoleGame.default();", startupTimeoutMs);
      if (conformance) {
        this.run(`globalThis.__contractChecks = (${createContractChecks.toString()})();`, startupTimeoutMs);
      }
      const methods = JSON.parse(
        this.run(`JSON.stringify(${JSON.stringify(PLUGIN_HOOKS)}.filter(k => typeof __roomPlugin[k] === 'function'))`),
      );
      this.plugin = Object.fromEntries(methods.map((method) => [method, (...args) => this.call(method, args)]));
      this.actionSchema = { safeParse: (payload) => this.call("$validate", [payload]) };
    } catch (err) {
      this.dispose();
      throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_FAILED, { step: "load", reason: err.message }, err);
    }
  }

  run(source, timeout = this.timeoutMs) {
    if (!this.context) throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_DISPOSED);
    return vm.runInContext(source, this.context, { timeout });
  }

  call(method, args) {
    if (!this.context) throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_DISPOSED);
    if (!PLUGIN_HOOKS.includes(method) && method !== "$validate") {
      throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_FAILED, { method });
    }
    const input = JSON.stringify(JSON.stringify(args));
    const expression = method === "$validate"
      ? `(() => { const r = ConsoleGame.actionSchema.safeParse(args[0]); return r.success ? { success: true, data: r.data } : { success: false, error: { issues: (r.error?.issues ?? []).map(i => ({ path: i.path, message: i.message })) } }; })()`
      : `__roomPlugin[${JSON.stringify(method)}](...args)`;

    let envelope;
    try {
      envelope = JSON.parse(
        this.run(`(() => {
          try {
            ${this.conformance ? "__contractChecks.start();" : ""}
            const args = ${this.conformance ? "__contractChecks.readonly" : ""}(JSON.parse(${input}));
            const value = ${expression};
            if (value && typeof value.then === "function") throw new Error("Plugin hooks must be synchronous");
            ${this.conformance
              ? `__contractChecks.finish();
                 if (value !== undefined || !["getCurrentTurn","onPlayerConnectionChange","onTurnTimeout"].includes(${JSON.stringify(method)})) __contractChecks.assertJSON(value);`
              : ""}
            return JSON.stringify({ ok: true, value });
          } catch (e) {
            return JSON.stringify({ ok: false, name: String(e?.name), message: String(e?.message) });
          }
        })()`),
      );
    } catch (err) {
      this.dispose();
      throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_FAILED, { method, reason: err.message }, err);
    }

    if (!envelope.ok) {
      if (envelope.name === "InvalidActionError") {
        const error = new Error(envelope.message);
        error.name = "InvalidActionError";
        throw error;
      }
      throw new DevKitError(ErrorDefs.PLUGIN_CONTEXT_FAILED, { method, reason: envelope.message });
    }
    return envelope.value;
  }

  dispose() {
    this.context = null;
  }
}

function validateLoadedContract(plugin, actionSchema, manifest) {
  for (const hook of REQUIRED_HOOKS) {
    if (typeof plugin[hook] !== "function") {
      throw new DevKitError(ErrorDefs.PLUGIN_CONTRACT_INVALID, { reason: `Missing required hook ${hook}()` });
    }
  }
  if (!actionSchema || typeof actionSchema.safeParse !== "function") {
    throw new DevKitError(ErrorDefs.PLUGIN_CONTRACT_INVALID, { reason: "Missing actionSchema.safeParse export" });
  }
  const model = plugin.getExecutionModel();
  if (model !== manifest.executionModel) {
    throw new DevKitError(ErrorDefs.PLUGIN_CONTRACT_INVALID, {
      reason: `getExecutionModel() returned "${model}", expected "${manifest.executionModel}"`,
    });
  }
}

function makeValidatePayload(actionSchema) {
  return (payload) => {
    const parsed = actionSchema.safeParse(payload);
    if (parsed.success) return { valid: true, data: parsed.data };
    return { valid: false, issues: parsed.error?.issues ?? [] };
  };
}

export class LocalPluginLoader {
  constructor(catalogUtils, gamesDir, { contextOptions = {} } = {}) {
    this.catalogUtils = catalogUtils;
    this.gamesDir = gamesDir;
    this.contextOptions = contextOptions;
    this._cache = new Map();
  }

  async get(gameId, version = null) {
    const entry = await this.catalogUtils.getGame(gameId);
    if (!entry) throw new DevKitError(ErrorDefs.GAME_NOT_FOUND, { gameId });
    const resolvedVersion = version ?? entry.latestVersion;
    const versionEntry = entry.versions?.[resolvedVersion];
    if (!versionEntry) throw new DevKitError(ErrorDefs.GAME_NOT_FOUND, { gameId, version: resolvedVersion });

    const { manifest, serverEntry } = versionEntry;
    const cacheKey = `${gameId}@${resolvedVersion}`;
    let compiled = this._cache.get(cacheKey);

    if (!compiled) {
      const entryPath = path.resolve(this.gamesDir, serverEntry);
      const contextPath = path.join(path.dirname(entryPath), "context.js");
      const hasContextBundle = await fs.access(contextPath).then(() => true, () => false);

      if (hasContextBundle) {
        const code = await fs.readFile(contextPath, "utf8");
        const script = new vm.Script(code, { filename: contextPath });
        compiled = { kind: "vm", script, manifest };
      } else {
        // Fallback for unbundled local source fixtures (e.g. unit tests)
        const mod = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);
        if (typeof mod.default !== "function") {
          throw new DevKitError(ErrorDefs.PLUGIN_CONTRACT_INVALID, { reason: "Server plugin must default-export a class" });
        }
        compiled = { kind: "esm", PluginClass: mod.default, actionSchema: mod.actionSchema, manifest };
      }
      this._cache.set(cacheKey, compiled);
    }

    if (compiled.kind === "vm") {
      const ctx = new LocalPluginContext(compiled.script, this.contextOptions);
      try {
        validateLoadedContract(ctx.plugin, ctx.actionSchema, compiled.manifest);
      } catch (err) {
        ctx.dispose();
        throw err;
      }
      return {
        manifest: compiled.manifest,
        plugin: ctx.plugin,
        actionSchema: ctx.actionSchema,
        validatePayload: makeValidatePayload(ctx.actionSchema),
        dispose: () => ctx.dispose(),
      };
    }

    const plugin = new compiled.PluginClass();
    validateLoadedContract(plugin, compiled.actionSchema, compiled.manifest);
    return {
      manifest: compiled.manifest,
      plugin,
      actionSchema: compiled.actionSchema,
      validatePayload: makeValidatePayload(compiled.actionSchema),
      dispose: () => {},
    };
  }
}
