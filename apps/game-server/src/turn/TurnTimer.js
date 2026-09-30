// the turn clock of sync_state games (manifest turnConfig), pure rules. The worker runs the
// clock (GameWorker), the room keeps whose turn it is (RoomRuntime), the game decides what a
// timeout does to its state:
//
//   plugin.getCurrentTurn(state) -> userId | null     opts the game in (no method: no clock)
//   plugin.onTurnTimeout(state, playerId, action, warnings) -> { newState, events } | null
//                                                     skip / afk_warning (optional)
//   forfeit uses the game's onPlayerConnectionChange(state, playerId, "left"), like leaving
//
// turnTimeOutAction: "skip" | "forefit" (the manifest schema's spelling) | "afk_warning";
// afk_warning becomes a forfeit after afkWarningBeforeForeFit missed turns in a row.

export const DEFAULT_AFK_WARNINGS = 2;

/** → { ms, action: "skip" | "forfeit" | "afk_warning", maxWarnings } | null (no clock) */
export function turnClockOf(manifest, plugin) {
  const cfg = manifest?.turnConfig;
  if (manifest?.executionModel !== "sync_state" || !cfg || typeof plugin?.getCurrentTurn !== "function") return null;
  const action = cfg.turnTimeOutAction === "forefit" ? "forfeit" : cfg.turnTimeOutAction;
  return {
    ms: cfg.turnTimeOutSeconds * 1000,
    action,
    maxWarnings: cfg.afkWarningBeforeForeFit ?? DEFAULT_AFK_WARNINGS,
  };
}

/**
 * What this timeout does, given the player's missed turns in a row so far.
 * → { action: "skip" | "forfeit" | "afk_warning", warnings }
 */
export function timeoutStep(clock, warningsSoFar = 0) {
  if (clock.action !== "afk_warning") return { action: clock.action, warnings: warningsSoFar + 1 };
  const warnings = warningsSoFar + 1;
  return warnings > clock.maxWarnings ? { action: "forfeit", warnings } : { action: "afk_warning", warnings };
}
