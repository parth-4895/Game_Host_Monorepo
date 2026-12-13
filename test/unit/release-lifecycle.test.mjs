import test from 'node:test';
import assert from 'node:assert/strict';
import { releases, GAME_ID } from '../helpers/releases.mjs';
import { RETENTION_MS, publicRelease } from '../../packages/data/releases/releasePolicy.js';

test('untrusted server releases cannot be published without the production isolation backend',async t=>{
  for(const model of ['sync_state','async']){
    const f=await releases(t);
    f.repo.shared.games.get(GAME_ID).trustLevel='sandboxed';
    const candidate=await f.stage('1.0.0',model);
    await assert.rejects(f.service.publish(candidate.id),error=>error.code==='SANDBOX_REQUIRED'&&error.status===403);
    await assert.rejects(f.service.getPublished(GAME_ID),error=>error.code==='RELEASE_UNAVAILABLE');
    assert.equal((await f.repo.get(candidate.id)).publishedAt,null);
  }
});

test('publication is explicit, rollback restarts retention, and public metadata omits private artifacts',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0'),b=await f.stage('2.0.0');
  await assert.rejects(f.service.getPublished(GAME_ID),e=>e.code==='RELEASE_UNAVAILABLE');
  await f.service.publish(a.id);assert.equal((await f.service.getPublished(GAME_ID)).id,a.id);
  assert.equal((await f.repo.get(b.id)).publishedAt,null,'merely uploading a higher version does not publish it');
  f.advance(1000);await f.service.publish(b.id);
  const firstReplacement=f.now();
  f.advance(RETENTION_MS-1);assert.ok((await f.service.collect()).blocked.some(x=>x.releaseId===a.id&&x.reason==='retention'));
  await f.service.setRollback(a.id,true);f.advance(RETENTION_MS);
  assert.ok((await f.service.collect()).blocked.some(x=>x.reason==='rollback'));
  await f.service.publish(a.id);assert.equal((await f.repo.get(a.id)).supersededAt,null);
  f.advance(1000);await f.service.publish(b.id);await f.service.setRollback(a.id,false);
  assert.ok((await f.repo.get(a.id)).supersededAt>firstReplacement);
  assert.ok((await f.service.collect()).blocked.some(x=>x.releaseId===a.id&&x.reason==='retention'));
  const serialized=JSON.stringify(publicRelease(a));
  for(const secret of ['server/context.js','server/index.js','private','objects','archive','credentials'])assert.equal(serialized.includes(secret),false,secret);
  assert.ok(publicRelease(a).client.entryUrl.includes(a.releaseHash));
});

test('90 days is a minimum; room and async references and active persisted matches prevent deletion',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);
  await f.service.pinRelease(a.id,'room','room-a');await f.service.pinRelease(a.id,'async','match-a');
  const b=await f.stage('2.0.0');f.advance(1000);await f.service.publish(b.id);f.advance(RETENTION_MS*3);
  assert.equal((await f.service.collect()).deleted.length,0);
  await f.service.releaseReference('room','room-a');assert.equal((await f.service.collect()).deleted.length,0);
  await f.service.releaseReference('async','match-a');f.repo.shared.activeAsync.add(a.id);
  assert.ok((await f.service.collect()).blocked.some(x=>x.reason==='referenced'));
  f.repo.shared.activeAsync.delete(a.id);
  const audit=structuredClone((await f.repo.get(a.id)).descriptor);
  assert.deepEqual((await f.service.collect()).deleted,[a.id]);
  const deleted=await f.repo.get(a.id);assert.equal(deleted.artifactStatus,'deleted');assert.deepEqual(deleted.descriptor,audit);
  assert.equal(deleted.releaseHash,a.releaseHash);assert.equal(deleted.version,'1.0.0');
  await assert.rejects(f.storage.get(a.descriptor.objects[0]),e=>e.code==='ENOENT');
  assert.equal((await f.service.getPublished(GAME_ID)).id,b.id);
});

test('failed collection stays unavailable, cannot be repinned, and resumes idempotently',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);
  const b=await f.stage('2.0.0');await f.service.publish(b.id);f.advance(RETENTION_MS);
  const remove=f.storage.delete.bind(f.storage);let calls=0;
  f.storage.delete=async object=>{if(++calls===2)throw new Error('temporary storage failure');return remove(object);};
  await assert.rejects(f.service.collect(),/storage failure/);
  assert.equal((await f.repo.get(a.id)).artifactStatus,'deleting');
  await assert.rejects(f.service.publish(a.id),e=>e.code==='RELEASE_UNAVAILABLE');
  await assert.rejects(f.service.pinRelease(a.id,'room','late'),e=>e.code==='RELEASE_UNAVAILABLE');
  f.storage.delete=remove;
  assert.deepEqual((await f.service.collect()).deleted,[a.id]);
});

test('breaking SDK notices require 90 days; existing pins survive normal retirement but emergency disablement is immediate',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);await f.service.pinRelease(a.id,'async','long-lived');
  await assert.rejects(f.service.announceDeprecation({sdkMajor:1,effectiveAt:f.now()+RETENTION_MS-1,reason:'breaking update'}),/90 days/);
  await f.service.announceDeprecation({sdkMajor:1,effectiveAt:f.now()+RETENTION_MS,reason:'breaking update'});
  f.advance(RETENTION_MS-1);assert.equal((await f.service.getPublished(GAME_ID)).id,a.id);
  f.advance(1);await assert.rejects(f.service.getPublished(GAME_ID),e=>e.code==='SDK_RETIRED');
  assert.equal((await f.service.getPinned(a.id)).id,a.id);
  assert.equal((await f.service.collect()).deleted.length,0);
  await f.service.disable(a.id);await assert.rejects(f.service.getPinned(a.id),e=>e.code==='RELEASE_DISABLED');
  const emergency=await releases(t),r=await emergency.stage('1.0.0');await emergency.service.publish(r.id);
  await emergency.service.announceDeprecation({sdkMajor:1,effectiveAt:emergency.now(),emergency:true,reason:'security incident'});
  await assert.rejects(emergency.service.getPinned(r.id),e=>e.code==='SDK_RETIRED');
});

test('once deletion has been claimed, a racing room pin cannot acquire partially deleted artifacts',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);
  const b=await f.stage('2.0.0');await f.service.publish(b.id);f.advance(RETENTION_MS);
  const remove=f.storage.delete.bind(f.storage);let allowDelete,started;
  const began=new Promise(r=>{started=r;}),gate=new Promise(r=>{allowDelete=r;});
  f.storage.delete=async object=>{started();await gate;return remove(object);};
  const collecting=f.service.collect();await began;
  assert.equal((await f.repo.get(a.id)).artifactStatus,'deleting');
  await assert.rejects(f.service.pinRelease(a.id,'room','racing-room'),e=>e.code==='RELEASE_UNAVAILABLE');
  allowDelete();assert.deepEqual((await collecting).deleted,[a.id]);
});

test('protected older releases cannot starve eligible releases behind a collection batch limit',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);await f.service.setRollback(a.id,true);
  f.advance(1000);const b=await f.stage('2.0.0');await f.service.publish(b.id);
  f.advance(1000);const c=await f.stage('3.0.0');await f.service.publish(c.id);f.advance(RETENTION_MS);
  assert.deepEqual((await f.service.collect({limit:1})).deleted,[b.id]);
  assert.equal((await f.repo.get(a.id)).artifactStatus,'available');
});
