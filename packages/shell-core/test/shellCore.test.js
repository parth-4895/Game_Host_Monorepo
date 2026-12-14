import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Opcode, SDKErrorCode } from '@parthgoyal123/console-sdk-shared';
import {
  registerFrame,
  unregisterFrame,
  createMessageRouter,
  runRestCommand,
  errorFromHttp,
  checkSdkVersion,
  gameFrameOrigin,
} from '../index.js';

// Just enough of a browser for the router: a window that receives
// 'message' events, and iframe windows that record what's posted to them.
globalThis.window = new EventTarget();

class FakeFrameWindow {
  constructor() {
    this.posted = [];
  }
  postMessage(message, targetOrigin) {
    this.posted.push({ message, targetOrigin });
  }
}

const FRAME_ID = '6f1c1d3e-9a5b-4c1e-8f7a-1b2c3d4e5f60';
const GAME_ORIGIN = 'https://game.example';
let frameWindow;

function send(data, { source = frameWindow, origin = GAME_ORIGIN } = {}) {
  const event = new Event('message');
  Object.assign(event, { data, source, origin });
  window.dispatchEvent(event);
}

const tick = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  unregisterFrame(FRAME_ID);
  frameWindow = new FakeFrameWindow();
  registerFrame(FRAME_ID, { window: frameWindow, origin: GAME_ORIGIN, gameId: 'game-1' });
});

test('router only passes messages from the registered window and origin', async () => {
  const seen = [];
  const router = createMessageRouter({ onFrame: (data) => seen.push(data.cmd) });
  router.start();

  send([Opcode.FRAME, { frameId: FRAME_ID, cmd: 'GOOD' }]);
  send([Opcode.FRAME, { frameId: FRAME_ID, cmd: 'WRONG_ORIGIN' }], { origin: 'https://evil.example' });
  send([Opcode.FRAME, { frameId: FRAME_ID, cmd: 'WRONG_WINDOW' }], { source: new FakeFrameWindow() });
  send([Opcode.FRAME, { frameId: 'someone-else', cmd: 'UNKNOWN_FRAME' }]);
  send({ not: 'a tuple' });
  await tick();

  router.stop();
  assert.deepEqual(seen, ['GOOD']);
});

test('errorFromHttp maps network, auth, passthrough and per-command codes', () => {
  assert.equal(errorFromHttp(new Error('ECONNREFUSED')).code, SDKErrorCode.SHELL_TIMEOUT);
  assert.equal(errorFromHttp({ response: { status: 401, data: {} } }).code, SDKErrorCode.SESSION_EXPIRED);
  assert.equal(
    errorFromHttp({ response: { status: 409, data: { code: 'STALE_STATE', error: 'x' } } }).code,
    SDKErrorCode.STALE_STATE,
  );
  assert.equal(
    errorFromHttp({ response: { status: 404, data: { code: 'NOT_AN_SDK_CODE' } } }, { 404: 'ROOM_NOT_FOUND' }).code,
    SDKErrorCode.ROOM_NOT_FOUND,
  );
  const fallback = errorFromHttp({ response: { status: 500, data: { error: 'boom' } } });
  assert.equal(fallback.code, SDKErrorCode.SERVER_ERROR);
  assert.equal(fallback.message, 'boom');
  assert.equal(fallback.retryable, true);
});

test('runRestCommand replies once: data on success, to the frame origin only', async () => {
  const result = await runRestCommand({
    frameId: FRAME_ID, cmd: 'GET_USER', nonce: 'n1',
    schema: z.object({ player: z.object({ userId: z.string() }) }),
    request: async () => ({ data: { userId: 'u1' } }),
    toResponse: (profile) => ({ player: profile }),
  });

  assert.deepEqual(result, { player: { userId: 'u1' } });
  assert.equal(frameWindow.posted.length, 1);
  const { message, targetOrigin } = frameWindow.posted[0];
  assert.equal(targetOrigin, GAME_ORIGIN);
  assert.deepEqual(message, [Opcode.FRAME, { cmd: 'GET_USER', nonce: 'n1', data: { player: { userId: 'u1' } }, error: null }]);
});

test('runRestCommand replies INVALID_SCHEMA when the backend shape is wrong', async () => {
  const result = await runRestCommand({
    frameId: FRAME_ID, cmd: 'GET_USER', nonce: 'n2',
    schema: z.object({ player: z.object({ userId: z.string() }) }),
    request: async () => ({ data: { unexpected: true } }),
  });
  assert.equal(result, null);
  const [, reply] = frameWindow.posted[0].message;
  assert.equal(reply.data, null);
  assert.equal(reply.error.code, SDKErrorCode.INVALID_SCHEMA);
});

test('runRestCommand replies the mapped error when the request fails', async () => {
  await runRestCommand({
    frameId: FRAME_ID, cmd: 'SUBMIT_MOVE', nonce: 'n3',
    request: async () => {
      throw { response: { status: 403, data: { code: 'NOT_YOUR_TURN', error: "It's not your turn" } } };
    },
  });
  const [, reply] = frameWindow.posted[0].message;
  assert.equal(reply.error.code, SDKErrorCode.NOT_YOUR_TURN);
  assert.equal(reply.error.message, "It's not your turn");
});

test('checkSdkVersion accepts the current major and rejects garbage', () => {
  assert.deepEqual(checkSdkVersion('1.4.2'), { ok: true, code: null });
  assert.equal(checkSdkVersion('7.0.0').ok, false);
  assert.equal(checkSdkVersion(undefined).code, SDKErrorCode.VERSION_UNSUPPORTED);
});

test('games may not load from the platform origin, or from non-http(s) URLs', () => {
  globalThis.location = { origin: 'https://play.example' };
  try {
    assert.equal(gameFrameOrigin('https://games.example/chess/?x=1'), 'https://games.example');
    assert.throws(() => gameFrameOrigin('https://play.example/evil-game/'), /own origin/);
    assert.throws(() => gameFrameOrigin('javascript:alert(1)'), /http\(s\)/);
    assert.throws(() => gameFrameOrigin('not a url'), /Invalid game URL/);
    assert.throws(
      () => registerFrame('f2', { window: {}, origin: 'https://play.example', gameId: 'g' }),
      /own origin/,
    );
  } finally {
    delete globalThis.location;
  }
});
