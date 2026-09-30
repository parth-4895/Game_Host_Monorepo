// Matchmaking queue, one per game (apps/api MatchmakingService).
//
//   mm:{gameId}:queue   ZSET ticketId -> enqueued at (ms): the oldest ticket is matched first
//   mm:{gameId}:seen    ZSET ticketId -> last poll (ms): a player who stopped polling is dropped
//   mm:ticket:{id}      the ticket (JSON)
//   mm:user:{userId}    the player's open ticket id (one at a time)
//
// {gameId} is a hash tag, so a game's two sets live on one Redis Cluster slot and the
// matching script can touch both.

const TICKET_TTL_SEC = 60 * 60;

const queueKey = (gameId) => `mm:{${gameId}}:queue`;
const seenKey = (gameId) => `mm:{${gameId}}:seen`;
const ticketKey = (ticketId) => `mm:ticket:${ticketId}`;
const userKey = (userId) => `mm:user:${userId}`;

// Atomic, so several api instances can run it at once and a ticket is matched only once:
// 1. drops tickets not polled for staleMs (returned, so they can be marked expired)
// 2. if at least min tickets wait, pops the oldest (up to max) as one group
// KEYS: queue, seen   ARGV: now, staleMs, min, max   -> { staleIds, groupIds }
const POP_GROUP = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
for _, id in ipairs(stale) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
local waiting = redis.call('ZCARD', KEYS[1])
if waiting < tonumber(ARGV[3]) then
  return { stale, {} }
end
local popped = redis.call('ZPOPMIN', KEYS[1], math.min(waiting, tonumber(ARGV[4])))
local group = {}
for i = 1, #popped, 2 do
  group[#group + 1] = popped[i]
  redis.call('ZREM', KEYS[2], popped[i])
end
return { stale, group }
`;

export class RedisMatchmakingQueue {
  constructor(redis) {
    this.redis = redis;
  }

  async getTicket(ticketId) {
    const raw = await this.redis.get(ticketKey(ticketId));
    return raw ? JSON.parse(raw) : null;
  }

  async saveTicket(ticket) {
    await this.redis.set(ticketKey(ticket.ticketId), JSON.stringify(ticket), "EX", TICKET_TTL_SEC);
  }

  async getUserTicketId(userId) {
    return this.redis.get(userKey(userId));
  }

  /** Stores the ticket, makes it the user's open one and puts it in its game's queue. */
  async enqueue(ticket, now) {
    await this.redis
      .multi()
      .set(ticketKey(ticket.ticketId), JSON.stringify(ticket), "EX", TICKET_TTL_SEC)
      .set(userKey(ticket.userId), ticket.ticketId, "EX", TICKET_TTL_SEC)
      .zadd(queueKey(ticket.gameId), ticket.createdAt, ticket.ticketId)
      .zadd(seenKey(ticket.gameId), now, ticket.ticketId)
      .exec();
  }

  /** The player is still waiting (polled). Only updates a ticket that is still queued. */
  async touch(gameId, ticketId, now) {
    await this.redis.zadd(seenKey(gameId), "XX", now, ticketId);
  }

  /** @returns {Promise<boolean>} false when the ticket was not queued (already matched or dropped) */
  async remove(gameId, ticketId) {
    const [[, removed]] = await this.redis
      .multi()
      .zrem(queueKey(gameId), ticketId)
      .zrem(seenKey(gameId), ticketId)
      .exec();
    return removed === 1;
  }

  /** Puts tickets of a group that could not be used back, keeping their place in the line. */
  async requeue(tickets, now) {
    if (!tickets.length) return;
    const multi = this.redis.multi();
    for (const t of tickets) {
      multi.zadd(queueKey(t.gameId), t.createdAt, t.ticketId).zadd(seenKey(t.gameId), now, t.ticketId);
    }
    await multi.exec();
  }

  /** @returns {Promise<{ staleIds: string[], groupIds: string[] }>} */
  async popGroup(gameId, { min, max, now, staleMs }) {
    const [staleIds, groupIds] = await this.redis.eval(
      POP_GROUP, 2, queueKey(gameId), seenKey(gameId), now, staleMs, min, max,
    );
    return { staleIds, groupIds };
  }

  async waitingCount(gameId) {
    return this.redis.zcard(queueKey(gameId));
  }

  async clearUserTicket(userId, ticketId) {
    // only the user's current ticket: a newer one must not be cleared by an old one ending
    if ((await this.redis.get(userKey(userId))) === ticketId) await this.redis.del(userKey(userId));
  }
}
