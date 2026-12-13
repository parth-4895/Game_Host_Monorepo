import test from 'node:test';
import assert from 'node:assert/strict';
import { R2ArtifactStorage } from '../../packages/data/releases/R2ArtifactStorage.js';
import { sha256 } from '../../packages/data/releases/artifactKeys.js';
import assetsWorker from '../../deploy/r2-assets-worker.js';
import { releases, GAME_ID } from '../helpers/releases.mjs';

test('R2 writes Standard immutable objects to distinct public/private buckets and never exposes a private URL',async()=>{
  const calls=[],body=Buffer.from('plugin');
  const client={send:async command=>{calls.push(command);if(command.constructor.name==='GetObjectCommand')return {ContentLength:body.length,Body:[body]};return {};}};
  const store=new R2ArtifactStorage({client,publicBucket:'client-assets',privateBucket:'private-plugins',publicBaseUrl:'https://{gameId}.games.test'});
  assert.throws(()=>new R2ArtifactStorage({client,publicBucket:'client-assets',privateBucket:'private-plugins',publicBaseUrl:'https://user:secret@{gameId}.games.test'}),/without credentials/);
  for(const visibility of ['public','private'])await store.put({visibility,key:`${GAME_ID}/1.0.0/${'a'.repeat(64)}/${visibility==='public'?'client/index.html':'server/context.js'}`,body,sha256:sha256(body),contentType:'text/javascript'});
  assert.deepEqual(calls.map(c=>c.input.Bucket),['client-assets','private-plugins']);
  for(const c of calls){assert.equal(c.input.StorageClass,'STANDARD');assert.equal(c.input.IfNoneMatch,'*');}
  assert.equal(calls[1].input.CacheControl,'private,no-store');
  assert.ok(store.publicUrl(`${GAME_ID}/1.0.0/${'a'.repeat(64)}/client/index.html`).startsWith(`https://${GAME_ID}.games.test/`));
  assert.deepEqual(await store.get({visibility:'private',key:'game/plugin.js'}),body);
  await assert.rejects(store.put({visibility:'private',key:'safe',body,sha256:'0'.repeat(64)}),/SHA-256/);
});

test('local storage refuses overwrite/traversal and segregates public assets from plugin objects',async t=>{
  const f=await releases(t),r=await f.stage('1.0.0');
  const plugin=r.descriptor.objects.find(o=>o.key.endsWith('/server/context.js'));
  await assert.rejects(f.storage.get({visibility:'public',key:plugin.key}),e=>e.code==='ENOENT');
  const bytes=Buffer.from('changed');await assert.rejects(f.storage.put({...plugin,body:bytes,sha256:sha256(bytes)}),/SHA-256/);
  await assert.rejects(f.storage.get({visibility:'private',key:'../public/file'}),/Unsafe/);
  await assert.rejects(f.storage.get({visibility:'private',key:'C:\\secret'}),/Unsafe/);
});

test('the public asset Worker serves only a game-specific client origin with restrictive headers',async()=>{
  const key=`${GAME_ID}/1.0.0/${'a'.repeat(64)}/client/index.html`,reads=[];
  const env={GAME_ASSETS_DOMAIN:'games.test',GAME_SHELL_ORIGINS:'https://portal.test',PUBLIC_GAME_ASSETS:{get:async k=>{
    reads.push(k);return {body:'<html>game</html>',writeHttpMetadata:headers=>headers.set('Content-Type','text/html')};
  }}};
  const response=await assetsWorker.fetch(new Request(`https://${GAME_ID}.games.test/${key}`),env);
  assert.equal(response.status,200);assert.equal(reads[0],key);
  assert.ok(response.headers.get('Content-Security-Policy').includes("connect-src 'none'"));
  assert.ok(response.headers.get('Content-Security-Policy').includes('frame-ancestors https://portal.test'));
  assert.equal(response.headers.get('Cache-Control'),'public,max-age=31536000,immutable');
  assert.equal((await assetsWorker.fetch(new Request(`https://${GAME_ID}.games.test/${key.replace('client/index.html','server/context.js')}`),env)).status,404);
  assert.equal((await assetsWorker.fetch(new Request(`https://other.games.test/${key}`),env)).status,404);
  assert.equal(reads.length,1);
});
