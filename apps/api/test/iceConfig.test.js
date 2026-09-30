import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { iceConfigFor } from '../src/services/iceConfig.js';

test('STUN only by default', () => {
  assert.deepEqual(iceConfigFor('u1', {}), {
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    iceTransportPolicy: 'all',
  });
});

test('TURN with a shared secret: "<expiry>:<user>" and the HMAC coturn checks', () => {
  const cfg = { STUN_URLS: 'stun:a:3478', TURN_URLS: 'turn:t:3478, turns:t:5349', TURN_SECRET: 's3cret', TURN_TTL_SEC: '600', FORCE_TURN: '1' };
  const { iceServers, iceTransportPolicy } = iceConfigFor('user/1', cfg, 1_000_000);
  const turn = iceServers[1];
  assert.deepEqual(turn.urls, ['turn:t:3478', 'turns:t:5349']);
  assert.equal(turn.username, '1600:user1', 'expires in TURN_TTL_SEC, unsafe characters dropped');
  assert.equal(turn.credential, crypto.createHmac('sha1', 's3cret').update('1600:user1').digest('base64'));
  assert.equal(iceTransportPolicy, 'relay');
});

test('TURN with a fixed username / password', () => {
  const { iceServers } = iceConfigFor('u1', { TURN_URLS: 'turn:t', TURN_USERNAME: 'a', TURN_PASSWORD: 'b' });
  assert.deepEqual(iceServers[1], { urls: ['turn:t'], username: 'a', credential: 'b' });
});
