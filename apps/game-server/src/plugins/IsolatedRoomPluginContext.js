import { AppError, Errors } from "@game-portal/errors";
import { PLUGIN_HOOKS } from "./RoomPluginContext.js";

// A separate V8 isolate belongs to exactly one room. Plugin code receives only JSON copies;
// no host objects, callbacks, filesystem, network or Node globals cross this boundary.
export class IsolatedRoomPluginContext {
  static async create(source, options = {}) {
    const loaded = await import("isolated-vm");
    const ivm = loaded.default ?? loaded;
    return new IsolatedRoomPluginContext(ivm, source, options);
  }

  constructor(ivm, source, { timeoutMs = 50, startupTimeoutMs = 1000, memoryLimitMb = 16 } = {}) {
    this.timeoutMs = timeoutMs;
    this.isolate = new ivm.Isolate({
      memoryLimit: memoryLimitMb,
      onCatastrophicError: () => process.abort(),
    });
    this.context = null;
    try {
      this.context = this.isolate.createContextSync();
      this.context.evalSync(source, { timeout: startupTimeoutMs });
      this.context.evalSync("globalThis.__roomPlugin = new ConsoleGame.default();", { timeout: startupTimeoutMs });
      const methods = JSON.parse(this.context.evalSync(
        `JSON.stringify(${JSON.stringify(PLUGIN_HOOKS)}.filter(k => typeof __roomPlugin[k] === 'function'))`,
        { timeout: startupTimeoutMs },
      ));
      this.plugin = Object.fromEntries(methods.map(method => [method, (...args) => this.call(method, args)]));
      this.actionSchema = { safeParse: payload => this.call("$validate", [payload]) };
    } catch (err) {
      this.dispose();
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { step: "load" }, err);
    }
  }

  call(method, args) {
    if (!this.context) throw new AppError(Errors.PLUGIN_CONTEXT_DISPOSED);
    if (!PLUGIN_HOOKS.includes(method) && method !== "$validate") {
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { method });
    }

    let input;
    try { input = JSON.stringify(JSON.stringify(args)); }
    catch (err) { throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { method, reason: "Input is not JSON" }, err); }

    const expression = method === "$validate"
      ? `(() => { const r = ConsoleGame.actionSchema.safeParse(args[0]); return r.success ? { success: true, data: r.data } : { success: false, error: { issues: r.error.issues.map(i => ({ path: i.path, message: i.message })) } }; })()`
      : `__roomPlugin[${JSON.stringify(method)}](...args)`;
    let envelope;
    try {
      const encoded = this.context.evalSync(`(() => {
        try {
          const args = JSON.parse(${input});
          const value = ${expression};
          if (value && typeof value.then === 'function') throw new Error('Plugin hooks must be synchronous');
          return JSON.stringify({ ok: true, value });
        } catch (e) { return JSON.stringify({ ok: false, name: String(e?.name), message: String(e?.message) }); }
      })()`, { timeout: this.timeoutMs });
      envelope = JSON.parse(encoded);
    } catch (err) {
      this.dispose();
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { method }, err);
    }
    if (!envelope.ok) {
      if (envelope.name === "InvalidActionError") {
        const error = new Error(envelope.message);
        error.name = "InvalidActionError";
        throw error;
      }
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { method, reason: envelope.message });
    }
    return envelope.value;
  }

  dispose() {
    try { this.context?.release(); } catch {}
    this.context = null;
    try { if (this.isolate && !this.isolate.isDisposed) this.isolate.dispose(); } catch {}
    this.isolate = null;
  }
}
