import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MatchmakingService, STALE_MS } from '../src/services/MatchmakingService.js';

const GAME_ID = '00000000-0000-4000-8000-000000000001';
const GAME = { game_id: GAME_ID, game_name: 'Duel', game_type: 'multiplayer', min_players: 2, max_players: 2 };

// in-memory RedisMatchmakingQueue with the same semantics as its POP_GROUP script
class FakeQueue {
  constructor() {
    this.tickets = new Map();
    this.users = new Map();
    this.queues = new Map(); // gameId -> Map(ticketId -> createdAt)
    this.seen = new Map(); // ticketId -> last poll
  }
  q(gameId) {
    if (!this.queues.has(gameId)) this.queues.set(gameId, new Map());
    return this.queues.get(gameId);
  }
  async getTicket(id) { return this.tickets.has(id) ? structuredClone(this.tickets.get(id)) : null; }
  async saveTicket(t) { this.tickets.set(t.ticketId, structuredClone(t)); }
  async getUserTicketId(userId) { return this.users.get(userId) ?? null; }
  async enqueue(t, now) {
    await this.saveTicket(t);
    this.users.set(t.userId, t.ticketId);
    this.q(t.gameId).set(t.ticketId, t.createdAt);
    this.seen.set(t.ticketId, now);
  }
  async touch(gameId, id, now) { if (this.q(gameId).has(id)) this.seen.set(id, now); }
  async remove(gameId, id) { this.seen.delete(id); return this.q(gameId).delete(id); }
  async requeue(tickets, now) { for (const t of tickets) { this.q(t.gameId).set(t.ticketId, t.createdAt); this.seen.set(t.ticketId, now); } }
  async popGroup(gameId, { min, max, now, staleMs }) {
    const q = this.q(gameId);
    const staleIds = [...q.keys()].filter((id) => this.seen.get(id) <= now - staleMs);
    for (const id of staleIds) { q.delete(id); this.seen.delete(id); }
    if (q.size < min) return { staleIds, groupIds: [] };
    const groupIds = [...q.entries()].sort((a, b) => a[1] - b[1]).slice(0, Math.min(q.size, max)).map(([id]) => id);
    for (const id of groupIds) { q.delete(id); this.seen.delete(id); }
    return { staleIds, groupIds };
  }
  async clearUserTicket(userId, id) { if (this.users.get(userId) === id) this.users.delete(userId); }
}

function setup({ game = GAME, createResult } = {}) {
  let clock = 1_000_000;
  const queue = new FakeQueue();
  const commands = [];
  const tickets = [];
  const gameCommands = {
    results: new Map(),
    async send(cmd) {
      commands.push(cmd);
      return createResult ?? { status: 'done', ok: true, requestId: 'req-1', data: { roomId: 'ROOM01', wsUrl: 'ws://gs:3001' } };
    },
    // like GameServerCommandClient: a sent command reads as pending until the game-server answers
    async getResult(requestId) { return this.results.get(requestId) ?? { status: 'pending', requestId }; },
  };
  const service = new MatchmakingService({
    queue,
    gameService: { getGameDetail: async () => game },
    gameCommands,
    wsTicketRepo: { saveToken: async (userId, roomId) => tickets.push([userId, roomId]) },
    now: () => clock,
    log: { error: () => {} },
  });
  return { service, queue, commands, tickets, gameCommands, advance: (ms) => (clock += ms) };
}

const settle = () => new Promise((r) => setTimeout(r, 0)); // join's background match attempt

test('two players waiting become one room; each poll then gets a ws ticket for it', async () => {
  const t = setup();
  const a = await t.service.join('alice', GAME_ID);
  await settle();
  assert.equal(t.commands.length, 0, 'one player is not a match');
  assert.deepEqual(await t.service.poll('alice', a.ticketId), { status: 'waiting', ticketId: a.ticketId });

  t.advance(10);
  const b = await t.service.join('bob', GAME_ID);
  await settle();
  assert.equal(t.commands.length, 1);
  assert.deepEqual(t.commands[0], {
    command: 'CREATE_ROOM', userId: 'alice', payload: { gameId: GAME_ID, settings: { maxPlayer: 2 } },
  }, 'the player who waited longest hosts; the room is exactly the group');

  const pa = await t.service.poll('alice', a.ticketId);
  const pb = await t.service.poll('bob', b.ticketId);
  for (const p of [pa, pb]) {
    assert.equal(p.status, 'matched');
    assert.equal(p.roomId, 'ROOM01');
    assert.match(p.wsAuthUrl, /^ws:\/\/gs:3001\/ws\?token=[0-9a-f]{64}$/);
  }
  assert.deepEqual(t.tickets, [['alice', 'ROOM01'], ['bob', 'ROOM01']]);
});

test('joining again for the same game returns the open ticket; another game replaces it', async () => {
  const t = setup();
  const first = await t.service.join('alice', GAME_ID);
  const again = await t.service.join('alice', GAME_ID);
  assert.equal(again.ticketId, first.ticketId);
  assert.equal(again.estimatedWaitSeconds, null);

  const other = '00000000-0000-4000-8000-000000000002';
  const moved = await t.service.join('alice', other);
  assert.notEqual(moved.ticketId, first.ticketId);
  assert.equal((await t.queue.getTicket(first.ticketId)).status, 'cancelled');
});

test('cancel removes a waiting ticket; a matched one cannot be cancelled', async () => {
  const t = setup();
  const a = await t.service.join('alice', GAME_ID);
  assert.deepEqual(await t.service.cancel('alice', a.ticketId), { success: true });
  assert.equal((await t.service.poll('alice', a.ticketId)).status, 'cancelled');

  const c = await t.service.join('carol', GAME_ID);
  await t.service.join('dave', GAME_ID);
  await settle();
  assert.deepEqual(await t.service.cancel('carol', c.ticketId), { success: false });
});

test('someone else\'s ticket is not found', async () => {
  const t = setup();
  const a = await t.service.join('alice', GAME_ID);
  await assert.rejects(t.service.poll('mallory', a.ticketId), { code: 'TICKET_NOT_FOUND' });
  await assert.rejects(t.service.cancel('mallory', a.ticketId), { code: 'TICKET_NOT_FOUND' });
});

test('a player who stopped polling is dropped and never matched', async () => {
  const t = setup();
  const a = await t.service.join('alice', GAME_ID);
  await settle();
  t.advance(STALE_MS + 1);
  const b = await t.service.join('bob', GAME_ID);
  await settle();
  assert.equal(t.commands.length, 0, 'alice went away, bob waits alone');
  assert.equal((await t.service.poll('alice', a.ticketId)).status, 'expired');
  assert.equal((await t.service.poll('bob', b.ticketId)).status, 'waiting');
});

test('a slow room creation is settled on a later poll', async () => {
  const t = setup({ createResult: { status: 'pending', requestId: 'req-9' } });
  const a = await t.service.join('alice', GAME_ID);
  await t.service.join('bob', GAME_ID);
  await settle();
  assert.equal((await t.service.poll('alice', a.ticketId)).status, 'waiting', 'still being created');

  t.gameCommands.results.set('req-9', { status: 'done', ok: true, data: { roomId: 'ROOM02', wsUrl: 'ws://gs2:3001' } });
  const p = await t.service.poll('alice', a.ticketId);
  assert.equal(p.status, 'matched');
  assert.equal(p.roomId, 'ROOM02');
});

test('a failed room creation fails the tickets with the platform code', async () => {
  const t = setup({ createResult: { status: 'done', ok: false, requestId: 'r', error: { code: 'E6001' } } });
  const a = await t.service.join('alice', GAME_ID);
  await t.service.join('bob', GAME_ID);
  await settle();
  assert.deepEqual(await t.service.poll('alice', a.ticketId), { status: 'failed', ticketId: a.ticketId, code: 'E6001' });
});

test('only multiplayer games have matchmaking', async () => {
  const t = setup({ game: { ...GAME, game_type: 'singleplayer' } });
  await assert.rejects(t.service.join('alice', GAME_ID), { code: 'GAME_TYPE_INVALID' });
});
