import vm from "node:vm";
import { AppError, Errors } from "@game-portal/errors";
import { createContractChecks } from './contractChecks.js';

export const PLUGIN_HOOKS = Object.freeze([
  "getInitialState", "applyAction", "checkWinCondition", "onTick", "getPlayerView",
  "onPlayerConnectionChange", "getLegalActions", "getCurrentTurn", "onTurnTimeout", "getExecutionModel",
]);

// A fresh JS realm per room, NOT a security sandbox. The restricted worker process is
// the outer failure boundary. No plugin function or schema executes in the host realm.
// vm does not enforce a per-context heap cap; an OOM can still restart the whole worker.
export class RoomPluginContext {
  constructor(script, { timeoutMs = 50, startupTimeoutMs = 1000, conformance = false } = {}) {
    this.timeoutMs = timeoutMs;
    this.conformance = conformance;
    this.context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate",
    });
    try {
      script.runInContext(this.context, { timeout: startupTimeoutMs });
      this.run("globalThis.__roomPlugin = new ConsoleGame.default();", startupTimeoutMs);
      if (conformance) this.run(`globalThis.__contractChecks = (${createContractChecks.toString()})();`, startupTimeoutMs);
      const methods = JSON.parse(this.run(`JSON.stringify(${JSON.stringify(PLUGIN_HOOKS)}.filter(k => typeof __roomPlugin[k] === 'function'))`));
      this.plugin = Object.fromEntries(methods.map(method => [method, (...args) => this.call(method, args)]));
      this.actionSchema = { safeParse: payload => this.call("$validate", [payload]) };
    } catch (err) {
      this.dispose();
      throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { step: "load" }, err);
    }
  }

  run(source, timeout = this.timeoutMs) {
    if (!this.context) throw new AppError(Errors.PLUGIN_CONTEXT_DISPOSED);
    return vm.runInContext(source, this.context, { timeout });
  }

  call(method, args) {
    if (!this.context) throw new AppError(Errors.PLUGIN_CONTEXT_DISPOSED);
    if (!PLUGIN_HOOKS.includes(method) && method !== "$validate") throw new AppError(Errors.PLUGIN_CONTEXT_FAILED, { method });
    const input = JSON.stringify(JSON.stringify(args));
    const expression = method === "$validate"
      ? `(() => { const r = ConsoleGame.actionSchema.safeParse(args[0]); return r.success ? { success: true, data: r.data } : { success: false, error: { issues: r.error.issues.map(i => ({ path: i.path, message: i.message })) } }; })()`
      : `__roomPlugin[${JSON.stringify(method)}](...args)`;
    let envelope;
    try {
      // JSON encoding, getters, schema refinements and error inspection also run under timeout.
      envelope = JSON.parse(this.run(`(() => {
        try {
          ${this.conformance ? '__contractChecks.start();' : ''}
          const args = ${this.conformance ? '__contractChecks.readonly' : ''}(JSON.parse(${input}));
          const value = ${expression};
          if (value && typeof value.then === 'function') throw new Error('Plugin hooks must be synchronous');
          ${this.conformance ? `__contractChecks.finish();
          if (value !== undefined || !['getCurrentTurn','onPlayerConnectionChange','onTurnTimeout'].includes(${JSON.stringify(method)})) __contractChecks.assertJSON(value);` : ''}
          return JSON.stringify({ ok: true, value });
        } catch (e) { return JSON.stringify({ ok: false, name: String(e?.name), message: String(e?.message) }); }
      })()`));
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

  dispose() { this.context = null; }
}
