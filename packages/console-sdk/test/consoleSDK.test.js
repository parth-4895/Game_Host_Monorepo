import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Opcode, SDKErrorCode } from '@parthgoyal123/console-sdk-shared';

// A fake page inside an iframe: the SDK reads frameId from the URL and talks
// to window.parent. Globals must exist before the SDK module is loaded.
const FRAME_ID = '6f1c1d3e-9a5b-4c1e-8f7a-1b2c3d4e5f60';
const SHELL_ORIGIN = 'https://shell.example';

const parent = { posted: [], postMessage(message, origin) { this.posted.push({ message, origin }); } };
const win = new EventTarget();
Object.assign(win, { location: { search: `?frameId=${FRAME_ID}` }, parent });
globalThis.window = win;
globalThis.document = { referrer: `${SHELL_ORIGIN}/?gameId=g1` };

const { ConsoleSDK, ConsoleSDKError } = await import('../index.js');

function reply(data) {
  const event = new Event('message');
  Object.assign(event, { data: [Opcode.FRAME, data], source: parent, origin: SHELL_ORIGIN });
  win.dispatchEvent(event);
}

test('handshake carries frameId and no token, sent to the shell origin', () => {
  parent.posted.length = 0;
  const sdk = new ConsoleSDK('game-1');
  const [{ message, origin }] = parent.posted;
  assert.equal(origin, SHELL_ORIGIN);
  assert.equal(message[0], Opcode.HANDSHAKE);
  assert.equal(message[1].frameId, FRAME_ID);
  assert.equal('token' in message[1], false);
  sdk.close();
});

test('commands include frameId and resolve with the validated reply', async () => {
  const sdk = new ConsoleSDK('game-1');
  parent.posted.length = 0;

  const pending = sdk.startSession();
  const [, frame] = parent.posted[0].message;
  assert.equal(frame.cmd, 'START_SESSION');
  assert.equal(frame.frameId, FRAME_ID);

  reply({ cmd: 'START_SESSION', nonce: frame.nonce, data: { sessionId: 's1', startedAt: 1 }, error: null });
  assert.deepEqual(await pending, { sessionId: 's1', startedAt: 1 });
  sdk.close();
});

test('shell errors reject as ConsoleSDKError with code and retryable', async () => {
  const sdk = new ConsoleSDK('game-1');
  parent.posted.length = 0;

  const pending = sdk.endSession({ score: 10 });
  const [, frame] = parent.posted[0].message;
  reply({
    cmd: 'END_SESSION',
    nonce: frame.nonce,
    data: null,
    error: { code: 'SESSION_NOT_FOUND', message: 'No session in progress' },
  });

  await assert.rejects(pending, (err) => {
    assert.ok(err instanceof ConsoleSDKError);
    assert.equal(err.code, SDKErrorCode.SESSION_NOT_FOUND);
    assert.equal(err.retryable, false);
    return true;
  });
  sdk.close();
});

test('invalid args reject before anything is sent', async () => {
  const sdk = new ConsoleSDK('game-1');
  parent.posted.length = 0;
  await assert.rejects(sdk.endSession({ score: Infinity }), (err) => err.code === SDKErrorCode.INVALID_SCHEMA);
  assert.equal(parent.posted.length, 0);
  sdk.close();
});
