// apps/api/src/services/MatchmakingService.js
// Public matchmaking: a queue per game in Redis (RedisMatchmakingQueue), matched in the api.
//
//   join   -> a ticket in the game's queue
//   poll   -> the player is still there; tries to form a match
//   match  -> the oldest waiting tickets (min_players..max_players of the game) become one room,
//             created through the game-server's CREATE_ROOM command (host: the oldest ticket,
//             room size: the group). Each player's next poll gets a ws ticket for that room and
//             joins it like any room (the host starts the match, as in a private room).
//
// A player who stops polling for STALE_MS is dropped. Criteria are stored on the ticket but
// not used for matching yet (first come, first matched).

import crypto from 'crypto';
import { GameError } from './GameService.js';
import { issueWsTicket } from './wsTickets.js';

export class MatchmakingError extends Error {
  constructor(message, code = 'MATCHMAKING_ERROR') {
    super(message);
    this.name = 'MatchmakingError';
    this.code = code;
  }
}

export const STALE_MS = 15_000; // no poll for this long: the player left the queue
export const POLL_INTERVAL_MS = 2_000; // what the shell is told to use

const OPEN = new Set(['waiting', 'creating']);

export class MatchmakingService {
  constructor({ queue, gameService, gameCommands, wsTicketRepo, now = () => Date.now(), log = console }) {
    this.queue = queue;
    this.gameService = gameService;
    this.gameCommands = gameCommands;
    this.wsTicketRepo = wsTicketRepo;
    this.now = now;
    this.log = log;
  }

  async _requireMultiplayerGame(gameId) {
    let game;
    try {
      game = await this.gameService.getGameDetail(gameId);
    } catch (error) {
      if (error instanceof GameError) throw new MatchmakingError(error.message, error.code);
      throw error;
    }
    if (game.game_type !== 'multiplayer') {
      throw new MatchmakingError(`${game.game_name} is not a multiplayer game`, 'GAME_TYPE_INVALID');
    }
    return game;
  }

  async _ownTicket(userId, ticketId) {
    const ticket = await this.queue.getTicket(ticketId);
    // someone else's ticket looks the same as a missing one
    if (!ticket || ticket.userId !== userId) {
      throw new MatchmakingError('No such matchmaking ticket', 'TICKET_NOT_FOUND');
    }
    return ticket;
  }

  /** → { ticketId, estimatedWaitSeconds: null } (ResponseSchemas.START_MATCHMAKING) */
  async join(userId, gameId, criteria = null) {
    await this._requireMultiplayerGame(gameId);

    // one open ticket per player: the same game again returns it, another game replaces it
    const openId = await this.queue.getUserTicketId(userId);
    if (openId) {
      const open = await this.queue.getTicket(openId);
      if (open && open.status === 'waiting' && open.gameId === gameId) {
        return { ticketId: open.ticketId, estimatedWaitSeconds: null, pollIntervalMs: POLL_INTERVAL_MS };
      }
      if (open?.status === 'waiting') await this.cancel(userId, open.ticketId);
    }

    const now = this.now();
    const ticket = { ticketId: crypto.randomUUID(), userId, gameId, criteria, status: 'waiting', createdAt: now };
    await this.queue.enqueue(ticket, now);

    // matching may create a room (up to the command wait): never hold the join response for it
    this.tryMatch(gameId).catch((err) => this.log.error('[matchmaking] match attempt failed', err));
    return { ticketId: ticket.ticketId, estimatedWaitSeconds: null, pollIntervalMs: POLL_INTERVAL_MS };
  }

  /** → { success } (ResponseSchemas.CANCEL_MATCHMAKING); false once the ticket was already matched */
  async cancel(userId, ticketId) {
    const ticket = await this._ownTicket(userId, ticketId);
    if (ticket.status !== 'waiting') return { success: false };
    // only a ticket still in the queue can be cancelled: a popped one is being matched
    if (!(await this.queue.remove(ticket.gameId, ticketId))) return { success: false };
    await this.queue.saveTicket({ ...ticket, status: 'cancelled' });
    await this.queue.clearUserTicket(userId, ticketId);
    return { success: true };
  }

  /**
   * The shell polls this every POLL_INTERVAL_MS until the status is final.
   * → { status: 'waiting', ticketId }
   *   { status: 'matched', ticketId, roomId, wsAuthUrl }
   *   { status: 'failed', ticketId, code } | { status: 'cancelled' | 'expired', ticketId }
   */
  async poll(userId, ticketId) {
    let ticket = await this._ownTicket(userId, ticketId);

    if (ticket.status === 'waiting') {
      await this.queue.touch(ticket.gameId, ticketId, this.now());
      await this.tryMatch(ticket.gameId);
      ticket = await this.queue.getTicket(ticketId);
    }
    if (ticket.status === 'creating') ticket = await this._settleCreation(ticket);

    const { status } = ticket;
    if (status === 'matched') {
      const wsAuthUrl = await issueWsTicket(this.wsTicketRepo, userId, ticket.roomId, ticket.wsUrl);
      await this.queue.clearUserTicket(userId, ticketId);
      return { status, ticketId, roomId: ticket.roomId, wsAuthUrl, ...(ticket.release?{release:ticket.release}:{}) };
    }
    if (status === 'failed') {
      await this.queue.clearUserTicket(userId, ticketId);
      return { status, ticketId, code: ticket.errorCode };
    }
    if (!OPEN.has(status)) await this.queue.clearUserTicket(userId, ticketId);
    return { status: status === 'creating' ? 'waiting' : status, ticketId };
  }

  /** Forms at most one match for the game from the tickets waiting now. */
  async tryMatch(gameId) {
    const game = await this._requireMultiplayerGame(gameId);
    const now = this.now();
    const { staleIds, groupIds } = await this.queue.popGroup(gameId, {
      min: game.min_players,
      max: game.max_players,
      now,
      staleMs: STALE_MS,
    });
    for (const id of staleIds) await this._finish(id, { status: 'expired' });
    if (!groupIds.length) return null;

    const tickets = (await Promise.all(groupIds.map((id) => this.queue.getTicket(id))))
      .filter((t) => t?.status === 'waiting');
    if (tickets.length < game.min_players) {
      await this.queue.requeue(tickets, now);
      return null;
    }

    const host = tickets[0]; // the one who waited longest
    const result = await this.gameCommands.send({
      command: 'CREATE_ROOM',
      userId: host.userId,
      payload: { gameId, settings: { maxPlayer: tickets.length } },
    });
    const patch =
      result.status === 'pending'
        ? { status: 'creating', requestId: result.requestId, hostUserId: host.userId }
        : this._creationOutcome(result);
    await Promise.all(tickets.map((t) => this.queue.saveTicket({ ...t, ...patch, matchedAt: now })));
    return patch;
  }

  // a room creation that was still running when the match was formed
  async _settleCreation(ticket) {
    const result = await this.gameCommands.getResult(ticket.requestId, ticket.hostUserId);
    if (!result) return this._finish(ticket.ticketId, { status: 'failed', errorCode: 'COMMAND_RESULT_LOST' });
    if (result.status === 'pending') return ticket;
    const settled = { ...ticket, ...this._creationOutcome(result) };
    await this.queue.saveTicket(settled);
    return settled;
  }

  _creationOutcome(result) {
    return result.ok
      ? { status: 'matched', roomId: result.data.roomId, wsUrl: result.data.wsUrl, ...(result.data.release?{release:result.data.release}:{}) }
      : { status: 'failed', errorCode: result.error?.code ?? 'CREATE_ROOM_FAILED' };
  }

  async _finish(ticketId, patch) {
    const ticket = await this.queue.getTicket(ticketId);
    if (!ticket) return null;
    const finished = { ...ticket, ...patch };
    await this.queue.saveTicket(finished);
    return finished;
  }
}
