import { AppError, Errors } from "@game-portal/errors";
const REQUIRED_METHODS = [
  "getInitialState",
  "applyAction",
  "checkWinCondition",
  "getExecutionModel",
];
// only these execution models are run by the game worker
// (async: one move at a time from the async command stream, async/AsyncMoveProcessor.js)
const WORKER_EXECUTION_MODELS = new Set(["sync_state", "sync_tick", "async"]);

// checks a loaded game module against the plugin contract and its manifest
export class PluginValidator {
  validate(plugin, actionSchema, manifest) {
    const errors = [];

    for (const method of REQUIRED_METHODS) {
      if (typeof plugin[method] !== "function") {
        errors.push(`${method}() is missing`);
      }
    }
    if (
      typeof plugin.getExecutionModel === "function" &&
      plugin.getExecutionModel() !== manifest.executionModel
    ) {
      errors.push(
        `getExecutionModel() does not match manifest executionModel ${manifest.executionModel}`,
      );
    }
    if (!WORKER_EXECUTION_MODELS.has(manifest.executionModel)) {
      errors.push(`${manifest.executionModel} games are not run by the game worker`);
    }
    if (manifest.executionModel === "sync_tick" && typeof plugin.onTick !== "function") {
      errors.push("onTick() is required for sync_tick games");
    }
    if (typeof actionSchema?.safeParse !== "function") {
      errors.push("the module must export actionSchema (a zod schema)");
    }

    if (errors.length) {
      throw new AppError(Errors.PLUGIN_CONTRACT_INVALID, { gameId: manifest.gameId, problems: errors });
    }
  }
}
