import { Errors } from "@game-portal/errors";

// the running game of one room inside the worker
// owns the game state, its version counter and the per player sequence numbers
// can be rebuilt from a snapshot after a worker restart (toSnapshot / snapshot option)
export class RoomRuntime {
  constructor({ roomId, game, playerIds, settings = {}, snapshot = null }) {
    this.roomId = roomId;
    this.game = game; // { plugin, manifest, validatePayload } from GameLoader
    this.playerIds = [...(snapshot?.playerIds ?? playerIds)];
    this.settings = snapshot?.settings ?? settings;
    this.state = snapshot ? snapshot.state : game.plugin.getInitialState(this.playerIds, this.settings);
    this.stateVersion = snapshot?.stateVersion ?? 0; // increases on every applied action or tick
    this.lastSeqByPlayer = { ...(snapshot?.lastSeqByPlayer ?? {}) }; // drops replayed / duplicate actions
    this.playerStatus = { ...snapshot?.playerStatus };
    for (const id of this.playerIds) this.playerStatus[id] ??= "connected";
    this.lastTickAt = Date.now();
    this.lastSnapshotAt = 0;
    this.tickTimer = null;
  }

  // everything needed to continue the match on a restarted worker
  toSnapshot() {
    return {
      roomId: this.roomId,
      gameId: this.game.gameId,
      version: this.game.version,
      playerIds: this.playerIds,
      settings: this.settings,
      state: this.state,
      stateVersion: this.stateVersion,
      lastSeqByPlayer: this.lastSeqByPlayer,
      playerStatus: this.playerStatus,
      savedAt: Date.now(),
    };
  }

  // -> { accepted: false, sequence, errorCode, reason?, detail? }
  //  | { accepted: true, sequence, stateVersion, views, events, win }
  // errorCode is a code of packages/errors/errorCatalog.js; `reason` is only the game's own
  // text for INVALID_ACTION, `detail` is for the worker log and never leaves the worker
  // throws only when the plugin itself breaks (not for an invalid action)
  applyAction(userId, action) {
    const { sequence } = action;
    const reject = (error, extra = {}) => ({ accepted: false, sequence, errorCode: error.code, ...extra });

    if (!this.playerIds.includes(userId)) {
      return reject(Errors.NOT_IN_MATCH);
    }
    if (this.playerStatus[userId] === "left") {
      return reject(Errors.ACTION_AFTER_LEAVING);
    }
    if (sequence <= (this.lastSeqByPlayer[userId] ?? -1)) {
      return reject(Errors.DUPLICATE_ACTION, { detail: { last: this.lastSeqByPlayer[userId] } });
    }
    this.lastSeqByPlayer[userId] = sequence;

    const check = this.game.validatePayload(action.payload);
    if (!check.valid) {
      return reject(Errors.INVALID_ACTION_PAYLOAD, { detail: { issues: check.error } });
    }

    let outcome;
    try {
      outcome = this.game.plugin.applyAction(
        this.state,
        { actionId: action.actionId, payload: check.data },
        userId,
      );
    } catch (err) {
      if (err?.name === "InvalidActionError") {
        return reject(Errors.INVALID_ACTION, { reason: err.message });
      }
      throw err;
    }

    return { accepted: true, sequence, ...this.#commit(outcome) };
  }

  // only for sync_tick games -> { stateVersion, views, events, win }
  tick(now = Date.now()) {
    const deltaMs = now - this.lastTickAt;
    this.lastTickAt = now;
    return this.#commit(this.game.plugin.onTick(this.state, deltaMs));
  }

  // status: "hard_ghost" | "reconnected" | "left" -> { stateVersion, views, events, win } or null
  connectionChange(userId, status) {
    if (!this.playerIds.includes(userId)) return null;
    this.playerStatus[userId] = status === "reconnected" ? "connected" : status;
    const outcome = this.game.plugin.onPlayerConnectionChange?.(this.state, userId, status);
    return outcome ? this.#commit(outcome) : null;
  }

  snapshot(userId) {
    return {
      stateVersion: this.stateVersion,
      view: this.game.plugin.getPlayerView(this.state, userId),
    };
  }

  views() {
    return Object.fromEntries(
      this.playerIds.map((playerId) => [
        playerId,
        this.game.plugin.getPlayerView(this.state, playerId),
      ]),
    );
  }

  // version and views are captured right away so a later tick cannot change what is published
  #commit({ newState, events = [] }) {
    this.state = newState;
    this.stateVersion++;
    return {
      stateVersion: this.stateVersion,
      views: this.views(),
      events,
      win: this.game.plugin.checkWinCondition(this.state),
    };
  }
}
