import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocket } from '../../apps/game-server/node_modules/ws/wrapper.mjs';
import { startDevKit } from '../../packages/dev-kit/src/startDevKit.js';

const baseManifest=JSON.parse(await fs.readFile(new URL('../../games/chess-classic/manifest.json',import.meta.url),'utf8'));
const until=async fn=>{for(let i=0;i<200;i++){const value=fn();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Timed out waiting for runtime event');};
async function fixture(t,model='sync_state'){
  // Under the repository so esbuild resolves the same workspace dependencies as a developer game.
  const dir=await fs.mkdtemp(path.resolve('test/.devkit-fixture-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const manifest={...baseManifest};
  if(model!=='sync_state')delete manifest.turnConfig;
  manifest.executionModel=model;
  if(model==='async')manifest.asyncConfig={turnTimeoutHours:24,abandonmentAction:'forfeit'};
  if(model==='singleplayer'){manifest.playerConfig={minPlayers:1,maxPlayers:1};manifest.leaderboardTypes=['score'];}
  await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));
  await fs.mkdir(path.join(dir,'dist'));await fs.writeFile(path.join(dir,'dist/index.html'),'<h1>Local client</h1>');
  if(model!=='singleplayer'){
    await fs.mkdir(path.join(dir,'server'));
    if(model==='sync_state')await fs.cp('games/chess-classic/server',path.join(dir,'server'),{recursive:true});
    else await fs.cp('apps/game-server/games/async-tic-tac-toe/1.0.0/server',path.join(dir,'server'),{recursive:true});
  }
  return {dir,manifest};
}
async function call(base,route,session,body){
  // Avoid undici HTTP keep-alive socket reuse across immediate stop() -> startDevKit() restarts on the same test port.
  const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{connection:'close','content-type':'application/json',...(session?{'x-session':session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;
}
async function connect(url,t){
  const ws=new WebSocket(url),messages=[];
  ws.on('message',raw=>messages.push(JSON.parse(raw)));
  t.after(()=>ws.terminate());
  await until(()=>messages.some(m=>m.type==='HANDSHAKE_COMPLETE'));
  return {ws,messages,send:(type,data={})=>ws.send(JSON.stringify({type,data,sequence:0,timestamp:Date.now()}))};
}

test('dev runner: two real sockets, authoritative chess, refresh snapshot, failed rebuild, clean reload and shutdown',async t=>{
  const {dir,manifest}=await fixture(t);
  const previous=process.env.CONFIG_ENV_FILE;
  const kit=await startDevKit({gameDir:dir,port:24500,watchFiles:false});t.after(()=>kit.stop());
  assert.equal(process.env.CONFIG_ENV_FILE,'none');
  assert.equal((await fetch(kit.url)).status,200);
  assert.equal((await fetch('http://127.0.0.1:24511')).status,200);
  const a=(await call(kit.url,'/host/session/dev-login',null,{name:'Alice'})).session;
  const b=(await call(kit.url,'/host/session/dev-login',null,{name:'Bob'})).session;
  const room=await call(kit.url,'/api/rooms',a,{gameId:manifest.gameId});
  const white=await connect(room.wsAuthUrl,t);
  const ticket=await call(kit.url,`/api/rooms/${room.roomId}/ticket`,b,{});
  const black=await connect(ticket.wsAuthUrl,t);
  white.send('START_MATCH');
  await until(()=>black.messages.some(m=>m.type==='MATCH_JOINED'));
  white.send('SEND_ACTION',{actionId:'move-1',sequence:0,payload:{from:'e2',to:'e4'}});
  await until(()=>white.messages.some(m=>m.type==='ACTION_RESULT'&&m.data.accepted));
  const updated=await until(()=>black.messages.find(m=>m.type==='MATCH_STATE_UPDATE'&&m.data.gameState.moveCount===1));
  assert.equal(updated.data.gameState.moveCount,1);
  white.ws.terminate();await new Promise(r=>setTimeout(r,40));
  const fresh=await call(kit.url,`/api/rooms/${room.roomId}/ticket`,a,{});
  const returning=await connect(fresh.wsAuthUrl,t);returning.send('GET_MATCH');
  await until(()=>returning.messages.some(m=>m.type==='MATCH_STATE_UPDATE'&&m.data.gameState.moveCount===1));
  const entry=path.join(dir,'server/index.js'),original=await fs.readFile(entry,'utf8'),run=kit.config.runId;
  await fs.writeFile(entry,'invalid javascript !!!');assert.equal(await kit.reload(),false);assert.equal(kit.config.runId,run);
  assert.equal((await call(kit.url,`/api/rooms/${room.roomId}/ticket`,b,{})).roomId,room.roomId);
  await fs.writeFile(entry,original);assert.equal(await kit.reload(),true);assert.notEqual(kit.config.runId,run);
  await kit.stop();assert.equal(process.env.CONFIG_ENV_FILE,previous);
  await assert.rejects(fetch(kit.url));
  // Same ports can be reused after shutdown, including sockets open at reload time.
  const next=await startDevKit({gameDir:dir,port:24500,watchFiles:false});await next.stop();
});

test('dev runner: async persists moves without a realtime server; singleplayer records scored sessions',async t=>{
  for(const model of ['async','singleplayer']){
    const {dir,manifest}=await fixture(t,model);
    const kit=await startDevKit({gameDir:dir,port:24520,watchFiles:model==='singleplayer'});
    try{
      const session=(await call(kit.url,'/host/session/dev-login',null,{name:'Alice'})).session;
      if(model==='async'){
        const match=await call(kit.url,'/api/async-games',session,{gameId:manifest.gameId,opponentIds:['00000000-0000-4000-8000-000000000002']});
        const moved=await call(kit.url,`/api/async-games/${match.matchId}/moves`,session,{move:{cell:0},expectedVersion:0});
        assert.equal(moved.version,1);
      }else{
        const run=await call(kit.url,'/api/singleplayer/sessions',session,{gameId:manifest.gameId});
        const ended=await call(kit.url,`/api/singleplayer/sessions/${run.sessionId}/end`,session,{completed:true,score:42});
        assert.equal(ended.score.storedScore,42);
        const runId=kit.config.runId;
        await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify({...manifest,displayName:'Updated local game'}));
        await until(()=>kit.config.runId!==runId);
        assert.equal(kit.config.displayName,'Updated local game');
      }
      await assert.rejects(fetch('http://127.0.0.1:24530/health'));
    }finally{await kit.stop();}
  }
});

test('dev runner reports occupied port and leaves it alone',async t=>{
  const {dir}=await fixture(t,'singleplayer');const server=http.createServer();
  await new Promise(r=>server.listen(24540,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  await assert.rejects(startDevKit({gameDir:dir,port:24540}),{code:'E9103'});
  assert.ok(server.listening);
});

test('dev runner rejects sync_tick with E9104 and replays last build error on SSE reconnect',async t=>{
  const tickDir=await fs.mkdtemp(path.resolve('test/.devkit-tick-'));
  t.after(()=>fs.rm(tickDir,{recursive:true,force:true}));
  const {turnConfig,...base}=baseManifest;
  await fs.writeFile(path.join(tickDir,'manifest.json'),JSON.stringify({...base,executionModel:'sync_tick',tickConfig:{tickRateHz:20,tickBudgetMs:10,cpuCost:1}}));
  await assert.rejects(startDevKit({gameDir:tickDir,port:24560,watchFiles:false}),{code:'E9104'});

  const {dir}=await fixture(t,'sync_state');
  const kit=await startDevKit({gameDir:dir,port:24560,watchFiles:false});t.after(()=>kit.stop());
  assert.equal(kit.config.slots[0].id,'00000000-0000-4000-8000-000000000001');
  const entry=path.join(dir,'server/index.js'),original=await fs.readFile(entry,'utf8');
  await fs.writeFile(entry,'broken syntax ???');
  assert.equal(await kit.reload(),false);
  const controller=new AbortController();
  const res=await fetch(`${kit.url}/__dev/events`,{signal:controller.signal});
  const reader=res.body.getReader();
  const chunk=new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  assert.match(chunk,/event: build-error/);
  assert.match(chunk,/E9102/);
  await fs.writeFile(entry,original);
  assert.equal(await kit.reload(),true);
});
