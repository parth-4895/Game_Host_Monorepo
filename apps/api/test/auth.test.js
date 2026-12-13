import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authMiddleware, requireRole } from '../src/middleware/auth.js';

function res() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function run(middleware, req) {
  const r = res();
  let nextCalled = false;
  await middleware(req, r, () => { nextCalled = true; });
  return { res: r, nextCalled };
}

const adapter = (role) => ({ verifyToken: async () => ({ userId: 'u1', email: 'u1@test.local', role }) });
const bearer = { headers: { authorization: 'Bearer t' } };

test('the role from the auth adapter reaches req.user; no role means player', async () => {
  const admin = { ...bearer };
  await run(authMiddleware(adapter('admin')), admin);
  assert.equal(admin.user.role, 'admin');

  const player = { ...bearer };
  await run(authMiddleware(adapter(undefined)), player);
  assert.equal(player.user.role, 'player');
});

test('requireRole lets the listed roles through and answers 403 to the rest', async () => {
  const guard = requireRole('moderator', 'admin');
  assert.equal((await run(guard, { user: { role: 'moderator' } })).nextCalled, true);
  assert.equal((await run(guard, { user: { role: 'admin' } })).nextCalled, true);

  const refused = await run(guard, { user: { role: 'player' } });
  assert.equal(refused.nextCalled, false);
  assert.equal(refused.res.statusCode, 403);
});
