import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { createDevApiApp } from "../../packages/dev-kit/src/devApi/createDevApiApp.js";
import { createLocalGameServices } from "../../packages/dev-kit/src/devApi/createLocalGameServices.js";
import { MemoryAsyncGameStateRepo } from "../../packages/data/memory/MemoryAsyncGameStateRepo.js";
import { FAKE_USERS } from "../../packages/dev-kit/src/devApi/fakeUsers.js";

const gamesDir=fileURLToPath(new URL("../../apps/game-server/games",import.meta.url));
const manifest=JSON.parse(fs.readFileSync(path.join(gamesDir,"async-tic-tac-toe/1.0.0/manifest.json")));
const solo="11111111-1111-4111-8111-111111111111";
const soloManifest={...manifest,gameId:solo,displayName:"Solo",executionModel:"singleplayer",playerConfig:{minPlayers:1,maxPlayers:1},leaderboardTypes:["score"]};
const catalogUtils={getGame:async id=>{
  const m=id===manifest.gameId?manifest:id===solo?soloManifest:null;
  if(!m)throw Error("unknown game");
  return {latestVersion:"1.0.0",versions:{"1.0.0":{manifest:m,serverEntry:"async-tic-tac-toe/1.0.0/server/index.js"}}};
}};

test("memory async repository copies values, serializes CAS, and rolls back state with its move log",async()=>{
  const repo=new MemoryAsyncGameStateRepo({now:()=>100});
  const input={gameId:"g",playerIds:["a","b"],currentTurnUserId:"a",state:{n:0}};
  const m=await repo.create(input);input.state.n=9;assert.equal((await repo.get(m.matchId)).state.n,0);
  const fields={...m,version:1,state:{n:1}};
  const [a,b]=await Promise.all([repo.updateIfVersion(m.matchId,0,fields),repo.updateIfVersion(m.matchId,0,fields)]);
  assert.equal([a,b].filter(Boolean).length,1);
  const client=await repo.pool.connect();await client.query("BEGIN");
  await repo.updateIfVersion(m.matchId,1,{...fields,version:2,state:{n:2}},client);
  await repo.appendMove(m.matchId,{seq:2,userId:"a",move:{}},client);
  await client.query("ROLLBACK");client.release();
  assert.equal((await repo.get(m.matchId)).version,1);
  await repo.appendMove(m.matchId,{seq:2,userId:"a",move:{}});
});

test("local API uses real async and singleplayer contracts without external services",async t=>{
  let now=1000;
  const services=createLocalGameServices({catalogUtils,gamesDir,now:()=>now});
  const app=createDevApiApp({localServices:services});
  const server=http.createServer(app);await new Promise(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>server.close(r)));
  const base=`http://127.0.0.1:${server.address().port}`;
  async function call(route,session,body,method=body===undefined?"GET":"POST"){
    const r=await fetch(base+route,{method,headers:{"content-type":"application/json",...(session?{"x-session":session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,data:await r.json()};
  }
  const alice=(await call("/host/session/dev-login",null,{name:"Alice"})).data.session;
  const bob=(await call("/host/session/dev-login",null,{name:"Bob"})).data.session;
  const created=await call("/api/async-games",alice,{gameId:manifest.gameId,opponentIds:[FAKE_USERS[1].id]});
  assert.equal(created.status,201,JSON.stringify(created.data));
  const matchId=created.data.matchId;
  let v=0;
  for(const [session,cell] of [[alice,0],[bob,3],[alice,1],[bob,4],[alice,2]]){
    const r=await call(`/api/async-games/${matchId}/moves`,session,{move:{cell},expectedVersion:v++});
    assert.equal(r.status,200,JSON.stringify(r.data));
  }
  const finished=await call(`/api/async-games/${matchId}`,bob);
  assert.equal(finished.data.status,"completed");
  assert.deepEqual(finished.data.winnerIds,[FAKE_USERS[0].id]);
  assert.ok(services.publisher.events.some(e=>e.stream==="match.completed"));
  const session=await call("/api/singleplayer/sessions",alice,{gameId:solo});
  assert.equal(session.status,201);now+=2500;
  const endRoute=`/api/singleplayer/sessions/${session.data.sessionId}/end`;
  assert.equal((await call(endRoute,bob,{completed:true,score:10})).status,404);
  const ended=await call(endRoute,alice,{completed:true,score:10});
  assert.equal(ended.status,200);assert.equal(ended.data.durationMs,2500);assert.equal(ended.data.score.storedScore,10);
  assert.equal((await call(endRoute,alice,{completed:true,score:11})).status,404);
  assert.equal(services.submissions.length,1);
  assert.ok(services.publisher.events.some(e=>e.stream==="score.submitted"));
});
