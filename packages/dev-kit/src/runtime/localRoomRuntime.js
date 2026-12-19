// Clean-room sync_state room runtime for local development and simulation.
import { ErrorDefs } from "./errors.js";

export class LocalRoomRuntime {
  constructor({ roomId, game, playerIds, settings = {}, snapshot = null }) {
    this.roomId = roomId;
    this.game = game;
    this.plugin = game.plugin;
    this.ended = false;
    this.result = null;
    this.reason = null;

    if (snapshot) {
      this.playerIds = [...snapshot.playerIds];
      this.leftPlayers = new Set(snapshot.leftPlayers ?? []);
      this.lastSeq = new Map(Object.entries(snapshot.lastSeq ?? {}));
      this.state = structuredClone(snapshot.state);
      this.stateVersion = snapshot.stateVersion ?? 0;
      this.ended = Boolean(snapshot.ended);
      this.result = snapshot.result ?? null;
      this.reason = snapshot.reason ?? null;
    } else {
      this.playerIds = [...playerIds];
      this.leftPlayers = new Set();
      this.lastSeq = new Map(playerIds.map((id) => [id, -1]));
      this.state = this.plugin.getInitialState(this.playerIds, settings);
      this.stateVersion = 0;
      const initialWin = this.plugin.checkWinCondition(this.state);
      if (initialWin?.ended) {
        this.ended = true;
        this.result = initialWin.result ?? null;
        this.reason = initialWin.result?.reason ?? "completed";
      }
    }
  }

  getCurrentTurn() {
    if (this.ended || typeof this.plugin.getCurrentTurn !== "function") return null;
    return this.plugin.getCurrentTurn(this.state) ?? null;
  }

  viewFor(playerId) {
    if (typeof this.plugin.getPlayerView === "function") {
      return this.plugin.getPlayerView(this.state, playerId);
    }
    return this.state;
  }

  views() {
    const out = {};
    for (const id of this.playerIds) {
      out[id] = this.viewFor(id);
    }
    return out;
  }

  toSnapshot() {
    return {
      roomId: this.roomId,
      playerIds: [...this.playerIds],
      leftPlayers: [...this.leftPlayers],
      lastSeq: Object.fromEntries(this.lastSeq),
      state: structuredClone(this.state),
      stateVersion: this.stateVersion,
      ended: this.ended,
      result: this.result,
      reason: this.reason,
    };
  }

  applyAction(playerId, { actionId, sequence = 0, payload }) {
    if (this.ended) {
      return { accepted: false, actionId, sequence, errorCode: ErrorDefs.MATCH_NOT_RUNNING.code, reason: "Match has ended" };
    }
    if (!this.playerIds.includes(playerId)) {
      return { accepted: false, actionId, sequence, errorCode: ErrorDefs.NOT_IN_MATCH.code, reason: "Not a player in this match" };
    }
    if (this.leftPlayers.has(playerId)) {
      return { accepted: false, actionId, sequence, errorCode: ErrorDefs.ACTION_AFTER_LEAVING.code, reason: "Player left the match" };
    }
    const prevSeq = this.lastSeq.get(playerId) ?? -1;
    if (typeof sequence === "number" && sequence <= prevSeq) {
      return { accepted: false, actionId, sequence, errorCode: ErrorDefs.DUPLICATE_ACTION.code, reason: "Duplicate action sequence" };
    }

    const parsed = this.game.validatePayload(payload);
    if (!parsed.valid) {
      return {
        accepted: false,
        actionId,
        sequence,
        errorCode: ErrorDefs.INVALID_ACTION_PAYLOAD.code,
        reason: parsed.issues.map((i) => i.message).join("; ") || "Invalid action payload",
      };
    }

    let applied;
    try {
      applied = this.plugin.applyAction(this.state, { actionId, payload: parsed.data }, playerId);
    } catch (err) {
      if (err?.name === "InvalidActionError") {
        return {
          accepted: false,
          actionId,
          sequence,
          errorCode: ErrorDefs.INVALID_ACTION.code,
          reason: err.message,
        };
      }
      throw err;
    }

    this.state = applied.newState;
    this.stateVersion += 1;
    if (typeof sequence === "number") this.lastSeq.set(playerId, sequence);

    const win = this.plugin.checkWinCondition(this.state);
    if (win?.ended) {
      this.ended = true;
      this.result = win.result ?? null;
      this.reason = win.result?.reason ?? "completed";
    }

    return {
      accepted: true,
      actionId,
      sequence,
      stateVersion: this.stateVersion,
      views: this.views(),
      events: applied.events ?? [],
      win,
    };
  }

  onPlayerLeft(playerId) {
    if (this.ended || !this.playerIds.includes(playerId)) return null;
    this.leftPlayers.add(playerId);
    if (typeof this.plugin.onPlayerConnectionChange !== "function") return null;
    const change = this.plugin.onPlayerConnectionChange(this.state, playerId, "left");
    if (!change) return null;
    this.state = change.newState;
    this.stateVersion += 1;
    const win = this.plugin.checkWinCondition(this.state);
    if (win?.ended) {
      this.ended = true;
      this.result = win.result ?? null;
      this.reason = win.result?.reason ?? "forfeit";
    }
    return { stateVersion: this.stateVersion, views: this.views(), events: change.events ?? [], win };
  }

  onTurnTimeout(playerId, action, warnings = 1) {
    if (this.ended) return null;
    if (action === "forfeit") return this.onPlayerLeft(playerId);
    if (typeof this.plugin.onTurnTimeout !== "function") return null;
    const change = this.plugin.onTurnTimeout(this.state, playerId, action, warnings);
    if (!change) return null;
    this.state = change.newState;
    this.stateVersion += 1;
    const win = this.plugin.checkWinCondition(this.state);
    if (win?.ended) {
      this.ended = true;
      this.result = win.result ?? null;
      this.reason = win.result?.reason ?? "timeout";
    }
    return { stateVersion: this.stateVersion, views: this.views(), events: change.events ?? [], win };
  }

  dispose() {
    this.game?.dispose?.();
  }
}
