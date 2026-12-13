import test from 'node:test';
import assert from 'node:assert/strict';
import { gameForRelease, releaseSandbox } from '../../packages/shell-core/releaseBinding.js';
import { publicRelease } from '../../packages/data/releases/releasePolicy.js';
import { registerFrame,unregisterFrame } from '../../packages/shell-core/frameRegistry.js';
import { ensureAsyncRelease } from '../../apps/shell-async/src/bridge/releaseBinding.js';
import { releases, GAME_ID } from '../helpers/releases.mjs';

test('release binding uses the pinned client and rejects another game or a private descriptor',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0'),b=await f.stage('2.0.0');
  const game=gameForRelease({gameId:GAME_ID,name:'test'},publicRelease(a));
  assert.equal(game.url,a.descriptor.client.entryUrl);assert.equal(game.releaseId,a.id);
  assert.equal(releaseSandbox(game.release),'allow-scripts allow-same-origin');
  assert.throws(()=>gameForRelease({gameId:'different'},publicRelease(a)),/another game/);
  assert.throws(()=>gameForRelease({gameId:GAME_ID},{...publicRelease(a),plugin:a.descriptor.plugin}));
  let switched=null;
  registerFrame('release-frame',{window:{},origin:'https://game-assets.test',gameId:GAME_ID,releaseId:b.id,
    onReleaseRequired:(release,matchId)=>{switched={release,matchId};}});
  t.after(()=>unregisterFrame('release-frame'));
  assert.throws(()=>ensureAsyncRelease('release-frame',{gameId:GAME_ID,matchId:'old-match',release:publicRelease(a)}),/matching async client/);
  assert.equal(switched.release.releaseId,a.id);assert.equal(switched.matchId,'old-match');
});
