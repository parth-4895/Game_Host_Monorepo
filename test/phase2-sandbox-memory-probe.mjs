// Bounded heap-pressure probe; run only in a disposable memory-limited Node 24 container.
import assert from "node:assert/strict";
import { IsolatedRoomPluginContext } from "../apps/game-server/src/plugins/IsolatedRoomPluginContext.js";

const allocationMode = process.argv[2] ?? "heap";
if (!new Set(["heap", "array-buffer"]).has(allocationMode)) throw new Error("Choose heap or array-buffer");
const allocationExpression = allocationMode === "array-buffer"
  ? "new Uint8Array(2 * 1024 * 1024).fill(i)"
  : "new Array(250_000).fill(i)";
const source = `var ConsoleGame = (() => ({
  actionSchema: { safeParse(payload) { return { success: true, data: payload }; } },
  allocations: [],
  default: class {
    getExecutionModel() { return 'sync_state'; }
    getInitialState() {
      for (let i = 0; i < 20; i++) ConsoleGame.allocations.push(${allocationExpression});
      return { blocks: ConsoleGame.allocations.length };
    }
  }
}))();`;

const context = await IsolatedRoomPluginContext.create(source, { memoryLimitMb: 8, timeoutMs: 2000 });
let result;
let error;
let disposedAfterFailure = false;
try { result = context.plugin.getInitialState(); }
catch (caught) {
  error = caught;
  try { context.plugin.getExecutionModel(); }
  catch (disposedError) { disposedAfterFailure = disposedError.code === "E6016"; }
}
finally { context.dispose(); }
const rssMiB = Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1));
assert.equal(error?.code, "E6015", "the configured isolate memory limit rejects this bounded allocation");
assert.equal(disposedAfterFailure, true, "a context that crosses the memory limit is disposed");

console.log(JSON.stringify({
  allocationMode,
  isolateMemoryLimitMb: 8,
  attemptedArrays: 20,
  elementsOrMiBPerArray: allocationMode === "heap" ? 250_000 : 2,
  containedByIsolate: Boolean(error),
  errorCode: error?.code ?? null,
  result: result ?? null,
  rssMiB,
}, null, 2));
