import test from 'node:test';
import assert from 'node:assert/strict';
import { releases, GAME_ID, USERS } from '../helpers/releases.mjs';
import { createServer } from '../../apps/api/src/server.js';
import { createInternalReleaseRouter,createReleaseAdminRouter } from '../../apps/api/src/routes/releases.js';
import { createGameRouter } from '../../apps/api/src/routes/games.js';
import { createRoomsRouter } from '../../apps/api/src/routes/rooms.js';
import { SessionManager } from '../../apps/api/src/services/SessionManager.js';
import { MemoryDevRedis } from '../../packages/dev-kit/src/devApi/MemoryDevRedis.js';

test('release APIs separate private token-authenticated metadata from public descriptors and admin publication',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0'),b=await f.stage('2.0.0');await f.service.publish(a.id);
  const app=createServer({CORS_ORIGINS:[]});const token='test-internal-secret-'.repeat(3);
  const auth=(req,res,next)=>{if(!req.headers['x-test-role'])return res.status(401).end();req.user={userId:USERS[0],role:req.headers['x-test-role']};next();};
  app.use('/internal/releases',createInternalReleaseRouter({releaseService:f.service,token}));
  app.use('/api/games',createGameRouter({releaseService:f.service,gameService:{},authMiddleware:auth}));
  app.use('/api/admin/releases',createReleaseAdminRouter({releaseService:f.service,authMiddleware:auth}));
  app.use('/api/rooms',createRoomsRouter({releaseService:f.service,authMiddleware:auth,gameCommands:{},wsTicketRepo:{},roomStateRepo:{getRoom:async()=>({roomId:'ROOM01',gameId:GAME_ID,
    releaseId:a.id,phase:'PLAYING',maxPlayer:2,players:[{playerId:USERS[0],connectionStatus:'connected'}]})}}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(r=>server.close(r)));
  const base=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/internal/releases/pinned/${a.id}`)).status,401);
  const internal=await fetch(`${base}/internal/releases/pinned/${a.id}`,{headers:{authorization:`Bearer ${token}`}});
  assert.equal((await internal.json()).descriptor.plugin.key,a.descriptor.plugin.key);
  const visible=await fetch(`${base}/api/games/${GAME_ID}/release`,{headers:{'x-test-role':'player'}});
  const text=await visible.text();assert.equal(JSON.parse(text).releaseId,a.id);assert.equal(text.includes('server/context.js'),false);assert.equal(text.includes(token),false);
  assert.equal((await fetch(`${base}/api/admin/releases/${b.id}/publish`,{method:'POST',headers:{'x-test-role':'player'}})).status,403);
  assert.equal((await f.service.getPublished(GAME_ID)).id,a.id);
  assert.equal((await fetch(`${base}/api/admin/releases/${b.id}/publish`,{method:'POST',headers:{'x-test-role':'admin'}})).status,200);
  assert.equal((await f.service.getPublished(GAME_ID)).id,b.id);
  const olderRoom=await fetch(`${base}/api/rooms/ROOM01/release`,{headers:{'x-test-role':'player'}});
  assert.equal((await olderRoom.json()).releaseId,a.id,'rejoining resolves the room pin, not the current publication');
});

test('singleplayer sessions pin their release and score type, reject stale clients, and honor emergency disablement',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0','singleplayer','time');await f.service.publish(a.id);
  let type='time';const submitted=[];
  const sessions=new SessionManager({redis:new MemoryDevRedis({now:f.now}),releaseService:f.service,now:f.now,
    gameRepo:{getGameDetail:async()=>({is_enabled:true,game_type:'singleplayer',leaderboard_type:type})},
    eventEmitter:{sessionStarted:async()=>{},sessionEnded:async()=>{}},scoreSubmissionHandler:{submit:async row=>{submitted.push(row);return {submissionId:'s1',storedScore:row.value,improved:true};}}});
  const run=await sessions.start(USERS[0],GAME_ID,a.id);assert.equal(run.releaseId,a.id);
  const b=await f.stage('2.0.0','singleplayer','score');await f.service.publish(b.id);type='score';
  await assert.rejects(sessions.start(USERS[0],GAME_ID,a.id),e=>e.code==='RELEASE_CHANGED');
  await assert.rejects(sessions.end(USERS[0],run.sessionId,{completed:true,score:-1}),e=>e.code==='INVALID_SCORE');
  await sessions.end(USERS[0],run.sessionId,{completed:true,score:10});
  assert.equal(submitted[0].leaderboardType,'time');assert.equal(submitted[0].releaseId,a.id);
  const newRun=await sessions.start(USERS[0],GAME_ID,b.id);await f.service.disable(b.id);
  await assert.rejects(sessions.end(USERS[0],newRun.sessionId,{completed:true,score:20}),e=>e.code==='RELEASE_DISABLED');
});
