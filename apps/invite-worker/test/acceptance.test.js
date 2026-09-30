import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptanceHandler, PermanentAcceptanceError } from '../src/acceptanceHandler.js';
import { PostgresInviteRepo } from '@game-portal/data';

const event = (over) => ({ id: 'acc-1', claimed_by: 'bob', invite_creator_id: 'alice', invite_circle_id: null, ...over });

function setup({ addMemberError } = {}) {
  const calls = [];
  const handle = createAcceptanceHandler({
    friendGraphRepo: { createFriendship: async (...a) => calls.push(['createFriendship', ...a]) },
    circleRepo: {
      addMember: async (...a) => {
        calls.push(['addMember', ...a]);
        if (addMemberError) throw Object.assign(new Error('db'), { code: addMemberError });
      },
    },
  });
  return { handle, calls };
}

test('friend_request: creator and acceptor become friends', async () => {
  const t = setup();
  await t.handle(event({ invite_type: 'friend_request' }));
  assert.deepEqual(t.calls, [['createFriendship', 'alice', 'bob', 'alice']]);
});

test('circle_invite: the acceptor joins as member; already a member is fine; a deleted circle fails for good', async () => {
  const t = setup();
  await t.handle(event({ invite_type: 'circle_invite', invite_circle_id: 'c1' }));
  assert.deepEqual(t.calls, [['addMember', 'c1', 'bob', 'member']]);

  await setup({ addMemberError: '23505' }).handle(event({ invite_type: 'circle_invite', invite_circle_id: 'c1' }));
  await assert.rejects(setup({ addMemberError: '23503' }).handle(event({ invite_type: 'circle_invite', invite_circle_id: 'c1' })), PermanentAcceptanceError);
  await assert.rejects(setup({ addMemberError: 'ECONNRESET' }).handle(event({ invite_type: 'circle_invite', invite_circle_id: 'c1' })), (e) => !e.permanent, 'transient: retried');
});

test('room_invite needs nothing server-side; unknown types fail for good', async () => {
  const t = setup();
  await t.handle(event({ invite_type: 'room_invite' }));
  assert.deepEqual(t.calls, []);
  await assert.rejects(t.handle(event({ invite_type: 'game_invite' })), PermanentAcceptanceError);
});

// processPendingAcceptances against a scripted pg client
function repoWith(rows) {
  const queries = [];
  const client = {
    query: async (sql, params) => {
      queries.push([sql.trim().split(/\s+/).slice(0, 2).join(' '), params]);
      return sql.includes('FROM invite_acceptances ia') ? { rows } : { rows: [] };
    },
    release: () => queries.push(['release']),
  };
  return { repo: new PostgresInviteRepo({ connect: async () => client }), queries };
}

test('a batch runs in one transaction holding the row locks; failures are marked, the rest processed', async () => {
  const { repo, queries } = repoWith([{ id: 'a1' }, { id: 'a2' }]);
  const counts = await repo.processPendingAcceptances(10, async (e) => {
    if (e.id === 'a2') throw new PermanentAcceptanceError('nope');
  });
  assert.deepEqual(counts, { processed: 1, failed: 1 });
  assert.deepEqual(queries.map((q) => q[0]), ['BEGIN', 'SELECT ia.*,', 'UPDATE invite_acceptances', 'UPDATE invite_acceptances', 'COMMIT', 'release']);
  assert.deepEqual(queries[2][1], ['a1', 'processed']);
  assert.deepEqual(queries[3][1], ['a2', 'failed']);
});

test('a transient error rolls the whole batch back for a retry', async () => {
  const { repo, queries } = repoWith([{ id: 'a1' }]);
  await assert.rejects(repo.processPendingAcceptances(10, async () => { throw new Error('db down'); }), /db down/);
  assert.deepEqual(queries.map((q) => q[0]), ['BEGIN', 'SELECT ia.*,', 'ROLLBACK', 'release']);
});
