// Chess: a two-player turn-based game (sync_state). The server is authoritative: it checks every move
// with the rules in engine.js, and the clients only send "from square, to square".
// Player 1 (the room's first player) plays white, player 2 black.
import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";
import { initialPosition, legalMoves, findMove, makeMove, notation, outcome, positionKey, inCheck, sq, name } from "./engine.js";

const square = z.string().regex(/^[a-h][1-8]$/);

// SEND_ACTION payload: a move, or a resignation
export const actionSchema = z.union([
  z.object({ from: square, to: square, promotion: z.enum(["q", "r", "b", "n"]).optional() }),
  z.object({ resign: z.literal(true) }),
]);

const RECENT = 12; // the last moves every update carries (the full history stays on the server)

export default class Chess extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    const pos = initialPosition();
    return {
      players: { w: playerIds[0], b: playerIds[1] },
      pos,
      seen: { [positionKey(pos)]: 1 }, // position -> times it has occurred (threefold repetition)
      moveCount: 0,
      history: [], // every move, [{ from, to, san }]: saved with the finished game (apps/chess-store)
    };
  }

  getCurrentTurn(state) {
    return state.players[state.pos.turn];
  }

  // the clock (manifest turnConfig "forfeit") ends in onPlayerConnectionChange(..., "left"): a forfeit

  applyAction(state, action, playerId) {
    const colour = state.players.w === playerId ? "w" : state.players.b === playerId ? "b" : null;
    if (!colour) throw new InvalidActionError("You are not playing in this match", action.actionId);

    if (action.payload.resign) {
      return {
        newState: { ...state, endedBy: { reason: "resignation", loser: playerId } },
        events: [{ type: "RESIGNED", data: { by: playerId } }],
      };
    }

    if (state.pos.turn !== colour) throw new InvalidActionError("Not your turn", action.actionId);
    const { from, to, promotion } = action.payload;
    const move = findMove(state.pos, sq(from), sq(to), promotion);
    if (!move) throw new InvalidActionError(`Illegal move ${from}-${to}`, action.actionId);

    const san = notation(state.pos, move);
    const pos = makeMove(state.pos, move);
    const key = positionKey(pos);
    const history = [...state.history, { from, to, san }];
    return {
      newState: { ...state, pos, seen: { ...state.seen, [key]: (state.seen[key] ?? 0) + 1 }, moveCount: state.moveCount + 1, history },
      events: [{ type: "MOVE_PLAYED", data: { from, to, san, by: playerId, check: inCheck(pos) } }],
    };
  }

  // leaving the match (or not coming back in time) is a forfeit
  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left" || state.endedBy) return null;
    return {
      newState: { ...state, endedBy: { reason: "forfeit", loser: playerId } },
      events: [{ type: "PLAYER_FORFEITED", data: { by: playerId } }],
    };
  }

  checkWinCondition(state) {
    if (state.endedBy) {
      const { loser, reason } = state.endedBy;
      const winnerId = loser === state.players.w ? state.players.b : state.players.w;
      return { ended: true, result: { winnerId, reason, scores: {} } };
    }
    const o = outcome(state.pos, state.seen);
    if (!o.over) return { ended: false };
    return { ended: true, result: { winnerId: o.winner ? state.players[o.winner] : null, reason: o.reason, scores: {} } };
  }

  // what a client draws: a compact board string, the legal moves of the side to move, the last moves.
  // Nothing is hidden in chess, but the repetition table stays server side.
  getPlayerView(state, playerId) {
    const { pos } = state;
    const legal = {};
    for (const m of legalMoves(pos)) (legal[name(m.from)] ??= []).push(name(m.to));
    for (const from of Object.keys(legal)) legal[from] = [...new Set(legal[from])];
    return {
      players: state.players,
      you: state.players.w === playerId ? "w" : state.players.b === playerId ? "b" : null,
      // 64 chars from a1 to h8: white pieces upper case (PNBRQK), black lower case, "." empty
      board: pos.board.map((p) => (p ? (p[0] === "w" ? p[1] : p[1].toLowerCase()) : ".")).join(""),
      turn: pos.turn,
      check: inCheck(pos),
      castling: pos.castling,
      moveCount: state.moveCount,
      fullmove: pos.fullmove,
      recent: state.history.slice(-RECENT),
      legal,
      over: Boolean(state.endedBy),
    };
  }

  // optional bot hook: returns an array of valid move payloads ({ from, to, promotion? })
  // returns [] if it's not the player's turn or the game has ended
  getLegalActions(state, playerId) {
    if (state.endedBy) return [];
    if (this.getCurrentTurn(state) !== playerId) return [];
    const o = outcome(state.pos, state.seen);
    if (o.over) return [];

    const actions = [];
    for (const m of legalMoves(state.pos)) {
      const from = name(m.from);
      const to = name(m.to);
      if (m.promotion) {
        for (const p of ["q", "r", "b", "n"]) {
          actions.push({ from, to, promotion: p });
        }
      } else {
        actions.push({ from, to });
      }
    }
    return actions;
  }
}
