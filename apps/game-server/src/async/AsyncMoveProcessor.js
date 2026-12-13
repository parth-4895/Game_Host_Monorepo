// async (turn-by-turn) matches: all the game logic, run in the game worker.
//
// The api owns the match (postgres) and sends it here with each command (async command stream,
// AsyncCommandHandler.js); this class decides and answers, and keeps nothing: every call is a
// pure step "match + command -> new fields", so a retried command is harmless and nothing needs
// recovering after a restart. The api saves the answer only if the match did not change meanwhile.
//
// The game's plugin (manifest executionModel "async", game-plugin-sdk GamePluginContract):
//   getInitialState(playerIds, settings)      the state a match starts from
//   applyAction(state, { actionId, payload }, playerId) -> { newState, events }
//                                             InvalidActionError for an illegal move
//   checkWinCondition(state)                  { ended, result: { winnerId, reason, scores } }
//   getPlayerView(state, playerId)            what one player may see (hidden hands, ...)
//   onPlayerConnectionChange(state, id, "left") -> { newState } | null   (on resign, optional)
//   getCurrentTurn(state) -> userId           optional: whose turn it is; default: seat order
// The move payload is checked against the game's exported actionSchema first.
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";
import { applyResign, nextTurn } from "./asyncRules.js";

const log = getLogger("async");

export class AsyncMoveProcessor {
  constructor({ gameLoader }) {
    this.gameLoader = gameLoader;
  }

  // -> { version, manifest, plugin, validatePayload }; version null = the latest
  async #game(gameId, version = null, releaseId = null) {
    const game = await this.gameLoader.get(gameId, version ?? undefined, releaseId ?? undefined);
    if (game.manifest.executionModel !== "async") {
      game.dispose?.();
      throw new AppError(Errors.GAME_NOT_ASYNC, { gameId, executionModel: game.manifest.executionModel });
    }
    return game;
  }

  // Contexts live for one persisted-state command, never for the days between turns.
  async #withGame(gameId, version, fn, releaseId = null) {
    if (typeof version === "function") { fn = version; version = undefined; }
    const game = await this.#game(gameId, version, releaseId);
    try { return await fn(game); }
    finally { game.dispose?.(); }
  }

  // plugin code is the game's: anything but an InvalidActionError is a bug of the game
  #call(ctx, fn) {
    try {
      return fn();
    } catch (err) {
      if (err?.name === "InvalidActionError") throw new AppError(Errors.INVALID_ACTION, { ...ctx, reason: err.message });
      throw new AppError(Errors.GAME_ERROR, ctx, err);
    }
  }

  #turnAfter(plugin, state, match, userId, resignedIds) {
    const byGame = typeof plugin.getCurrentTurn === "function" ? plugin.getCurrentTurn(state) : undefined;
    return byGame ?? nextTurn(match.playerIds, resignedIds, userId);
  }

  #view(plugin, state, userId, ctx) {
    return this.#call(ctx, () => plugin.getPlayerView(state, userId));
  }

  #assertPlayer(match, userId) {
    if (!match.playerIds.includes(userId)) {
      throw new AppError(Errors.ASYNC_NOT_A_PLAYER, { matchId: match.matchId, userId });
    }
  }

  /**
   * A new match; seat order is playerIds (the creator first).
   * → { gameVersion, state, currentTurnUserId, view }
   */
  async createMatch({ userId, gameId, releaseId, playerIds, settings = {} }) {
    return this.#withGame(gameId, null, async ({ version, manifest, plugin }) => {
      const { minPlayers, maxPlayers } = manifest.playerConfig;
      if (playerIds.length < minPlayers || playerIds.length > maxPlayers) {
        throw new AppError(Errors.PLAYER_LIMITS_INVALID, {
          gameId, players: playerIds.length, allowed: `${minPlayers}-${maxPlayers}`,
        });
      }
      const ctx = { gameId, version, step: "getInitialState" };
      const state = this.#call(ctx, () => plugin.getInitialState(playerIds, settings));
      const currentTurnUserId =
        (typeof plugin.getCurrentTurn === "function" ? plugin.getCurrentTurn(state) : undefined) ?? playerIds[0];
      log.debug({ gameId, version, players: playerIds.length }, "async match created");
      return { gameVersion: version, state, currentTurnUserId, view: this.#view(plugin, state, userId, ctx) };
    }, releaseId);
  }

  /**
   * One move of the player whose turn it is, made against match.version.
   * → { fields, events, result, view }   fields: what the api writes back (version + 1)
   */
  async applyMove({ userId, match, move, expectedVersion }) {
    this.#assertPlayer(match, userId);
    if (match.resignedIds.includes(userId)) {
      throw new AppError(Errors.ASYNC_NOT_A_PLAYER, { matchId: match.matchId, userId, resigned: true });
    }
    if (match.status !== "active") throw new AppError(Errors.ASYNC_MATCH_OVER, { matchId: match.matchId });
    if (match.version !== expectedVersion) {
      throw new AppError(Errors.ASYNC_STALE_STATE, { matchId: match.matchId, version: match.version, expectedVersion });
    }
    if (match.currentTurnUserId !== userId) {
      throw new AppError(Errors.ASYNC_NOT_YOUR_TURN, { matchId: match.matchId, userId, turn: match.currentTurnUserId });
    }

    return this.#withGame(match.gameId, match.gameVersion, async ({ version, plugin, validatePayload }) => {
      const check = validatePayload(move);
      if (!check.valid) {
        throw new AppError(Errors.INVALID_ACTION_PAYLOAD, { matchId: match.matchId, issues: check.error });
      }

      const ctx = { matchId: match.matchId, gameId: match.gameId, version, userId };
      const action = { actionId: `${match.matchId}:${match.version + 1}`, payload: check.data };
      const { newState, events = [] } = this.#call({ ...ctx, step: "applyAction" }, () => plugin.applyAction(match.state, action, userId));
      const win = this.#call({ ...ctx, step: "checkWinCondition" }, () => plugin.checkWinCondition(newState));

      const fields = {
        status: win.ended ? "completed" : "active",
        resignedIds: match.resignedIds,
        winnerIds: win.ended ? (win.result?.winnerId ? [win.result.winnerId] : []) : match.winnerIds,
        currentTurnUserId: win.ended ? null : this.#turnAfter(plugin, newState, match, userId, match.resignedIds),
        state: newState,
        version: match.version + 1,
        moveCount: match.moveCount + 1,
      };
      return {
        fields,
        events,
        result: win.ended ? win.result ?? null : null,
        view: this.#view(plugin, newState, userId, ctx),
      };
    }, match.releaseId);
  }

  /**
   * The player leaves the match. The game may update its state (onPlayerConnectionChange "left")
   * and decide the result; otherwise the last player standing wins.
   * → { fields | null (nothing changes: already over or resigned), result, view }
   */
  async resign({ userId, match }) {
    this.#assertPlayer(match, userId);
    return this.#withGame(match.gameId, match.gameVersion, async ({ version, plugin }) => {
      const ctx = { matchId: match.matchId, gameId: match.gameId, version, userId };
      if (match.status !== "active" || match.resignedIds.includes(userId)) {
        return { fields: null, result: null, view: this.#view(plugin, match.state, userId, ctx) };
      }

      const platform = applyResign(match, userId);
      const changed =
        typeof plugin.onPlayerConnectionChange === "function"
          ? this.#call({ ...ctx, step: "onPlayerConnectionChange" }, () => plugin.onPlayerConnectionChange(match.state, userId, "left"))
          : null;
      const state = changed?.newState ?? match.state;
      const win = this.#call({ ...ctx, step: "checkWinCondition" }, () => plugin.checkWinCondition(state));

      const fields = win.ended
        ? { ...platform, state, status: "completed", currentTurnUserId: null, winnerIds: win.result?.winnerId ? [win.result.winnerId] : [] }
        : {
            ...platform,
            state,
            currentTurnUserId:
              platform.status === "completed" ? null : this.#turnAfter(plugin, state, match, userId, platform.resignedIds),
          };
      return { fields, result: win.ended ? win.result ?? null : null, view: this.#view(plugin, state, userId, ctx) };
    }, match.releaseId);
  }

  /**
   * The turn clock (manifest asyncConfig): a match whose current player has not moved for
   * turnTimeoutHours (since match.updatedAt) is decided by abandonmentAction:
   *   forfeit     -> that player resigns (the game's own resign handling, see resign())
   *   draw        -> the match completes without winners
   *   notify_only -> nothing changes here
   * Sent by the api's sweep with its clock (now), so the step stays pure.
   * → { fields | null, result, action: null (not due) | "forfeit" | "draw" | "notify_only",
   *     timeout: { turnTimeoutHours, abandonmentAction } | null (the game has no turn clock) }
   */
  async timeout({ match, now }) {
    return this.#withGame(match.gameId, match.gameVersion, async ({ manifest }) => {
      const cfg = manifest.asyncConfig ?? null;
      const timeout = cfg ? { turnTimeoutHours: cfg.turnTimeoutHours, abandonmentAction: cfg.abandonmentAction } : null;
      const idleMs = now - (match.updatedAt ?? now);
      if (!cfg || match.status !== "active" || !match.currentTurnUserId || idleMs < cfg.turnTimeoutHours * 3_600_000) {
        return { fields: null, result: null, action: null, timeout };
      }
      const action = cfg.abandonmentAction;
      if (action === "forfeit") {
        const r = await this.resign({ userId: match.currentTurnUserId, match });
        return { fields: r.fields, result: r.result, action, timeout };
      }
      if (action === "draw") {
        const fields = {
          status: "completed",
          resignedIds: match.resignedIds,
          winnerIds: [],
          currentTurnUserId: null,
          state: match.state,
          version: match.version + 1,
          moveCount: match.moveCount,
        };
        return { fields, result: { winnerId: null, reason: "turn_timeout", scores: {} }, action, timeout };
      }
      return { fields: null, result: null, action, timeout };
    }, match.releaseId);
  }

  /** What one player may see of the match state. → { view } */
  async view({ userId, match }) {
    this.#assertPlayer(match, userId);
    return this.#withGame(match.gameId, match.gameVersion, async ({ version, plugin }) => {
      return { view: this.#view(plugin, match.state, userId, { matchId: match.matchId, version, userId }) };
    }, match.releaseId);
  }
}
