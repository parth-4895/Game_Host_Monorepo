import { randomUUID } from "node:crypto";
// apps/api/src/services/AsyncGameService.js
// Async (turn-by-turn) matches. The api owns them (postgres) and the platform's own checks
// (who may play: login, the game's type and player count, friends only); the game-server owns
// the game logic (apps/game-server/src/async/AsyncMoveProcessor.js: initial state, legal
// moves, next state, whose turn, win / draw, what each player may see).
//
//   shell-async -> api: load the match -> game-server (redis stream gs:async, a game worker)
//               <- api: save the answer (only if the match is still at the version the
//                       game-server computed from: compare-and-set) <- answer
//
// The game-server keeps nothing between commands, so a command that timed out is simply
// sent again by the client; two racing moves can't both be saved (STALE_STATE for the second).

import { Streams } from '@game-portal/data';
import { GameError } from './GameService.js';
import { toMatchCompletedEvent } from './asyncMatchEvents.js';

export class AsyncGameError extends Error {
  constructor(message, code = "ASYNC_GAME_ERROR") {
    super(message);
    this.name = "AsyncGameError";
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESIGN_ATTEMPTS = 3; // a resign racing a move is sent again against the new version

// game-server error codes (packages/errors/errorCatalog.js) -> the SDK's async error codes
const SDK_CODE = {
  E3011: 'INVALID_MOVE', // the match is over
  E3006: 'INVALID_MOVE', // the move failed the game's actionSchema
  E3007: 'INVALID_MOVE', // the game refused it (its reason is the message)
  E3012: 'STALE_STATE',
  E3013: 'NOT_YOUR_TURN',
  E3014: 'MATCH_NOT_FOUND',
  E2013: 'PLAYER_COUNT_INVALID',
  E6001: 'GAME_NOT_FOUND',
  E6002: 'GAME_NOT_FOUND',
  E6013: 'GAME_TYPE_INVALID',
};

const summary = ({ state, completedAt, gameVersion, ...rest }) => rest;
const publicMatch = ({ completedAt, gameVersion, ...rest }) => rest;

// what the game-server gets: the match as stored, without the timestamps
const toCommandMatch = (m) => ({
  matchId: m.matchId,
  gameId: m.gameId,
  gameVersion: m.gameVersion ?? null,
  releaseId: m.releaseId ?? null,
  status: m.status,
  playerIds: m.playerIds,
  resignedIds: m.resignedIds,
  winnerIds: m.winnerIds,
  currentTurnUserId: m.currentTurnUserId,
  state: m.state,
  version: m.version,
  moveCount: m.moveCount,
  updatedAt: m.updatedAt,
});

export const TURN_SWEEP_MIN_IDLE_MS = 60 * 60 * 1000; // no game's turn clock is shorter than 1 hour

export class AsyncGameService {
  constructor({ pool, asyncGameRepo, gameService, friendService, publisher, gameCommands, releaseService = null }) {
    this.pool = pool;
    this.releaseService = releaseService;
    this.asyncGameRepo = asyncGameRepo;
    this.gameService = gameService;
    this.friendService = friendService;
    this.publisher = publisher;
    this.gameCommands = gameCommands;
    // gameId -> the game's turn clock ({ turnTimeoutHours, abandonmentAction } | null), learned
    // from the game-server, so the sweep skips matches that can't be due yet
    this.turnClocks = new Map();
  }

  // -- Private helpers -------------------------------------------------------

  async _requireAsyncGame(gameId) {
    let game;
    try {
      game = await this.gameService.getGameDetail(gameId);
    } catch (error) {
      if (error instanceof GameError) throw new AsyncGameError(error.message, error.code);
      throw error;
    }
    if (game.game_type !== 'async') {
      throw new AsyncGameError(`${game.game_name} is not an async game`, 'GAME_TYPE_INVALID');
    }
    return game;
  }

  _assertMatchId(matchId) {
    if (typeof matchId !== 'string' || !UUID_RE.test(matchId)) {
      // Same answer as "doesn't exist": callers can't probe for ids.
      throw new AsyncGameError('Match not found', 'MATCH_NOT_FOUND');
    }
  }

  /** The match, hidden from non-players. */
  async _ownMatch(matchId, userId) {
    this._assertMatchId(matchId);
    const match = await this.asyncGameRepo.get(matchId);
    if (!match || !match.playerIds.includes(userId)) {
      throw new AsyncGameError('Match not found', 'MATCH_NOT_FOUND');
    }
    return match;
  }

  /** One command for the game-server's async logic. → its result data; throws AsyncGameError */
  async _gameServer(command, userId, payload) {
    const result = await this.gameCommands.send({ command, userId, payload });
    if (result.status === 'pending') {
      // nothing was saved: the same request can simply be sent again
      throw new AsyncGameError('The game server is busy, try again', 'REQUEST_TIMEOUT');
    }
    if (!result.ok) {
      const { code, reason } = result.error ?? {};
      const sdkCode = SDK_CODE[code];
      if (!sdkCode) {
        console.error(`[AsyncGameService] ${command} failed on the game server:`, code);
        throw new AsyncGameError(`The game server refused it (${code})`, 'GAME_SERVER_ERROR');
      }
      throw new AsyncGameError(reason ?? `${sdkCode} (${code})`, sdkCode);
    }
    return result.data;
  }

  async _inTransaction(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Feed a finished match to the analytics pipeline. Never fails the request. */
  async _publishCompleted(match) {
    try {
      await this.publisher.publish(Streams.MATCH_COMPLETED, toMatchCompletedEvent(match));
    } catch (error) {
      console.error('[AsyncGameService] failed to publish match.completed', error.message);
    }
  }

  async _public(match, view = match.state) {
    const release = this.releaseService && match.releaseId ? await this.releaseService.publicPinned(match.releaseId) : null;
    return {...publicMatch({...match,state:view}),...(release?{release}:{})};
  }

  // -- Read ------------------------------------------------------------------

  async listActive(userId, gameId) {
    await this._requireAsyncGame(gameId);
    const matches = await this.asyncGameRepo.listActiveForUser(userId, gameId);
    return { games: matches.map(summary) };
  }

  /** The match with the state this player may see (the game decides). */
  async getMatch(userId, matchId) {
    const match = await this._ownMatch(matchId, userId);
    const { view } = await this._gameServer('ASYNC_VIEW', userId, { match: toCommandMatch(match) });
    return this._public(match,view);
  }

  // -- Write -----------------------------------------------------------------

  /**
   * Start a match between the caller and their friends. Seat order is
   * [caller, ...opponents]; the game builds the initial state and says who moves first.
   */
  async createMatch(userId, { gameId, opponentIds, settings, expectedReleaseId }) {
    const game = await this._requireAsyncGame(gameId);

    const opponents = [...new Set(opponentIds.map((id) => id.toLowerCase()))].filter((id) => id !== userId);
    const playerIds = [userId, ...opponents];
    if (playerIds.length < Math.max(2, game.min_players) || playerIds.length > game.max_players) {
      throw new AsyncGameError(
        `${game.game_name} needs ${game.min_players}-${game.max_players} players`,
        'PLAYER_COUNT_INVALID',
      );
    }

    // Only friends can be pulled into a match, so strangers can't fill
    // someone's game list with matches they never asked for.
    const friendIds = new Set(await this.friendService.getFriendList(userId));
    const strangers = opponents.filter((id) => !friendIds.has(id));
    if (strangers.length > 0) {
      throw new AsyncGameError('You can only start a match with friends', 'NOT_FRIENDS');
    }

    const matchId = this.releaseService ? randomUUID() : null;
    const release = this.releaseService ? await this.releaseService.pinPublished(gameId,'async',matchId,{expectedReleaseId}) : null;
    try {
      const created = await this._gameServer('ASYNC_CREATE_MATCH', userId, { gameId, playerIds, settings, ...(release?{releaseId:release.id}:{}) });
      if(release && created.gameVersion!==release.version)throw new Error('Worker returned a different release version');
      const match = await this.asyncGameRepo.create({ gameId, gameVersion: created.gameVersion, playerIds,
        currentTurnUserId: created.currentTurnUserId, state: created.state, ...(release?{matchId,releaseId:release.id}:{}) });
      return this._public(match,created.view);
    } catch (e) {
      // If insert committed but its reply was lost, the active match FK still protects artifacts.
      if(release) await this.releaseService.releaseReference('async',matchId);
      throw e;
    }
  }

  async submitMove(userId, matchId, { move, expectedVersion }) {
    const current = await this._ownMatch(matchId, userId);
    const { fields, view } = await this._gameServer('ASYNC_APPLY_MOVE', userId, {
      match: toCommandMatch(current),
      move,
      expectedVersion,
    });

    const match = await this._inTransaction(async (client) => {
      const saved = await this.asyncGameRepo.updateIfVersion(matchId, current.version, fields, client);
      if (!saved) {
        throw new AsyncGameError('Another move got in first; reload and try again', 'STALE_STATE');
      }
      await this.asyncGameRepo.appendMove(matchId, { seq: fields.version, userId, move }, client);
      return saved;
    });

    const response=await this._public(match,view);
    if (match.status === 'completed') {
      await this._publishCompleted(match);
      if(match.releaseId) await this.releaseService?.releaseReference('async',match.matchId);
    }
    return response;
  }

  /**
   * The turn clock: sends idle active matches to the game-server, which applies the game's
   * abandonmentAction once turnTimeoutHours passed (asyncConfig). Saved with the same version
   * check as a move, so a player who moves meanwhile wins. → { checked, decided }
   */
  async expireTurns({ now = Date.now(), limit = 100 } = {}) {
    const candidates = await this.asyncGameRepo.listActiveIdleSince(now - TURN_SWEEP_MIN_IDLE_MS, limit);
    let decided = 0;
    for (const match of candidates) {
      const clock = this.turnClocks.get(match.gameId);
      if (clock === null) continue; // the game has no turn clock
      if (clock && (clock.abandonmentAction === 'notify_only' || now - match.updatedAt < clock.turnTimeoutHours * 3_600_000)) continue;

      let answer;
      try {
        answer = await this._gameServer('ASYNC_TIMEOUT', 'system', { match: toCommandMatch(match), now });
      } catch (error) {
        console.error(`[AsyncGameService] turn timeout of ${match.matchId} failed:`, error.code ?? error.message);
        continue;
      }
      this.turnClocks.set(match.gameId, answer.timeout);
      if (!answer.fields) continue;

      const saved = await this.asyncGameRepo.updateIfVersion(match.matchId, match.version, answer.fields);
      if (!saved) continue; // someone moved meanwhile
      if(saved.releaseId && saved.status==='completed') await this.releaseService?.releaseReference('async',saved.matchId);
      decided++;
      if (saved.status === 'completed') await this._publishCompleted(saved);
    }
    return { checked: candidates.length, decided };
  }

  async resign(userId, matchId) {
    for (let attempt = 1; ; attempt++) {
      const current = await this._ownMatch(matchId, userId);
      const { fields, view } = await this._gameServer('ASYNC_RESIGN', userId, { match: toCommandMatch(current) });
      // resigning twice, or from a finished match, changes nothing
      if (!fields) return this._public(current,view);

      const match = await this.asyncGameRepo.updateIfVersion(matchId, current.version, fields);
      if (match) {
        const response=await this._public(match,view);
        if (match.status === 'completed') {
          await this._publishCompleted(match);
          if(match.releaseId) await this.releaseService?.releaseReference('async',match.matchId);
        }
        return response;
      }
      if (attempt >= RESIGN_ATTEMPTS) {
        throw new AsyncGameError('The match keeps changing; try again', 'STALE_STATE');
      }
    }
  }
}
