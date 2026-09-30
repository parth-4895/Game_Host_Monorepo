// apps/api/src/services/AsyncGameService.js
// Async (turn-by-turn) matches. Every change runs in a transaction that
// locks the match row, checks the caller's move was made against the
// current version, and bumps it — so two tabs, or two players racing, can
// never both apply a move to the same position.

import { Streams } from '@game-portal/data';
import { GameError } from './GameService.js';
import { applyMove, applyResign, toMatchCompletedEvent } from './asyncMatchRules.js';

export class AsyncGameError extends Error {
  constructor(message, code = "ASYNC_GAME_ERROR") {
    super(message);
    this.name = "AsyncGameError";
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const summary = ({ state, completedAt, ...rest }) => rest;
const publicMatch = ({ completedAt, ...rest }) => rest;

export class AsyncGameService {
  constructor({ pool, asyncGameRepo, gameService, friendService, publisher }) {
    this.pool = pool;
    this.asyncGameRepo = asyncGameRepo;
    this.gameService = gameService;
    this.friendService = friendService;
    this.publisher = publisher;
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

  /** Lock the match for this transaction; hide it from non-players. */
  async _lockOwnMatch(client, matchId, userId) {
    const match = await this.asyncGameRepo.getForUpdate(matchId, client);
    if (!match || !match.playerIds.includes(userId)) {
      throw new AsyncGameError('Match not found', 'MATCH_NOT_FOUND');
    }
    return match;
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

  // -- Read ------------------------------------------------------------------

  async listActive(userId, gameId) {
    await this._requireAsyncGame(gameId);
    const matches = await this.asyncGameRepo.listActiveForUser(userId, gameId);
    return { games: matches.map(summary) };
  }

  async getMatch(userId, matchId) {
    this._assertMatchId(matchId);
    const match = await this.asyncGameRepo.get(matchId);
    if (!match || !match.playerIds.includes(userId)) {
      throw new AsyncGameError('Match not found', 'MATCH_NOT_FOUND');
    }
    return publicMatch(match);
  }

  // -- Write -----------------------------------------------------------------

  /**
   * Start a match between the caller and their friends. The caller moves
   * first; seat order is [caller, ...opponents].
   */
  async createMatch(userId, { gameId, opponentIds, initialState }) {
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

    const match = await this.asyncGameRepo.create({
      gameId,
      playerIds,
      currentTurnUserId: userId,
      state: initialState ?? {},
    });
    return publicMatch(match);
  }

  async submitMove(userId, matchId, { move, expectedVersion, nextState }) {
    this._assertMatchId(matchId);
    const match = await this._inTransaction(async (client) => {
      const current = await this._lockOwnMatch(client, matchId, userId);

      if (current.status !== 'active') {
        throw new AsyncGameError('This match is already over', 'INVALID_MOVE');
      }
      if (current.version !== expectedVersion) {
        throw new AsyncGameError(
          `The match is at version ${current.version}; reload and try again`,
          'STALE_STATE',
        );
      }
      if (current.currentTurnUserId !== userId) {
        throw new AsyncGameError("It's not your turn", 'NOT_YOUR_TURN');
      }

      const next = applyMove(current, userId, { move, nextState });
      await this.asyncGameRepo.appendMove(matchId, { seq: next.version, userId, move }, client);
      return this.asyncGameRepo.update(matchId, next, client);
    });

    if (match.status === 'completed') await this._publishCompleted(match);
    return publicMatch(match);
  }

  async resign(userId, matchId) {
    this._assertMatchId(matchId);
    let justCompleted = false;
    const match = await this._inTransaction(async (client) => {
      const current = await this._lockOwnMatch(client, matchId, userId);
      // Resigning twice, or from a finished match, changes nothing.
      if (current.status !== 'active' || current.resignedIds.includes(userId)) return current;

      const next = applyResign(current, userId);
      justCompleted = next.status === 'completed';
      return this.asyncGameRepo.update(matchId, next, client);
    });

    if (justCompleted) await this._publishCompleted(match);
    return publicMatch(match);
  }
}
