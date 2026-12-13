import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildServer } from '../../packages/dev-kit/src/game/buildServer.js';
import { simulateGame } from '../../packages/dev-kit/src/game/simulateGame.js';
import { checkAuthorGame } from '../../tools/check-author-game.mjs';

const chess=JSON.parse(await fs.readFile(new URL('../../games/chess-classic/manifest.json',import.meta.url),'utf8'));
const plugin=`
export const actionSchema={safeParse: p=>p&&p.add===1?{success:true,data:p}:{success:false,error:{issues:[{path:['add'],message:'Expected 1'}]}}};
export default class Game {
  getExecutionModel(){return 'MODEL';}
  getInitialState(players){return {n:0,players,turn:players[0]};}
  getPlayerView(state){return state;}
  getCurrentTurn(state){return state.turn;}
  getLegalActions(){return [{add:1}];}
  checkWinCondition(state){return state.n>=3?{ended:true,result:{winnerId:state.players[0],reason:'done',scores:{}}}:{ended:false};}
  applyAction(state,{payload},player){
    if(player!==state.turn)throw Object.assign(new Error('Wrong turn'),{name:'InvalidActionError'});
    return {newState:{...state,n:state.n+payload.add,turn:state.players[(state.players.indexOf(player)+1)%state.players.length]},events:[]};
  }
}
`;
async function artifact(t,{model='sync_state',code=plugin}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'game-simulation-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const manifest={...chess,executionModel:model};
  if(model!=='sync_state')delete manifest.turnConfig;
  if(model==='async')manifest.asyncConfig={turnTimeoutHours:24,abandonmentAction:'forfeit'};
  if(model==='singleplayer'){manifest.playerConfig={minPlayers:1,maxPlayers:1};manifest.leaderboardTypes=['score'];}
  await fs.mkdir(path.join(dir,'client'));await fs.writeFile(path.join(dir,'client/index.html'),'<h1>Fixture</h1>');
  await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));
  if(model!=='singleplayer'){
    const source=path.join(dir,'source');await fs.mkdir(path.join(source,'server'),{recursive:true});
    await fs.writeFile(path.join(source,'server/index.js'),code.replace('MODEL',model));
    await buildServer({gameDir:source,outDir:path.join(dir,'server')});
    await fs.rm(source,{recursive:true,force:true});
  }
  return dir;
}

test('simulation uses real room actions and restores every snapshot, with repeatable seeds',async t=>{
  const directory=await artifact(t);
  const options={directory,games:2,maxMoves:10,seed:77};
  const a=await simulateGame(options),b=await simulateGame(options);
  assert.deepEqual(a,b);assert.equal(a.runs.length,2);
  assert.ok(a.runs.every(r=>r.status==='ended'&&r.moves===3));
  assert.ok(a.checks.includes('snapshot restore after every accepted move'));
  const initial=await simulateGame({directory,games:1,validationOnly:true});
  assert.equal(initial.runs[0].status,'initial-contract-passed');assert.equal(initial.runs[0].moves,0);
});

test('scripted async actions support expected errors and fresh contexts between moves',async t=>{
  const directory=await artifact(t,{model:'async',code:plugin.replace('getLegalActions(){return [{add:1}];}','')});
  const scenario=[{player:1,payload:{add:1},expectError:'E7006'},
    {player:0,payload:{add:1}},{player:1,payload:{add:1}},{player:0,payload:{add:1}}];
  // Assert the exact production not-your-turn code, independent of naming guesses.
  const {Errors}=await import('../../packages/errors/index.js');scenario[0].expectError=Errors.ASYNC_NOT_YOUR_TURN.code;
  const report=await simulateGame({directory,games:1,scenario});
  assert.equal(report.runs[0].status,'ended');assert.equal(report.runs[0].rejections,1);
  await assert.rejects(simulateGame({directory,games:1}),/E9110.*scenario/);
  await assert.rejects(simulateGame({directory,games:1,scenario:[{player:0,payload:{add:1},expectError:'E3006'}]}),/expected E3006/);
});

test('singleplayer checks server timing, score submission and single-use session without a plugin',async t=>{
  const directory=await artifact(t,{model:'singleplayer'});
  const report=await simulateGame({directory,games:2});
  assert.equal(report.runs.length,2);assert.ok(report.runs.every(r=>r.status==='session-contract-passed'));
  assert.ok(report.note.includes('browser'));
});

test('conformance rejects hidden plugin state that cannot survive a restore',async t=>{
  const code=plugin.replace('getPlayerView(state){return state;}','getPlayerView(state){return {...state,hidden:this.hidden??0};}')
    .replace('return {newState:', 'this.hidden=1;return {newState:');
  const directory=await artifact(t,{code});
  await assert.rejects(simulateGame({directory,games:1}),/snapshot restored to different player views/);
});

test('conformance rejects nondeterministic initialization and malformed wins',async t=>{
  const random=await artifact(t,{code:plugin.replace('n:0,players','n:Math.random(),players')});
  await assert.rejects(simulateGame({directory:random,games:1}),/initial state differs/);
  const malformed=await artifact(t,{code:plugin.replace('{ended:false}','{ended:"no"}')});
  await assert.rejects(simulateGame({directory:malformed,games:1}),/ended: boolean/);
  const transitions=await artifact(t,{code:plugin.replace('state.n+payload.add','state.n+payload.add+Math.random()')});
  await assert.rejects(simulateGame({directory:transitions,games:1}),/action result differs/);
});

test('conformance rejects input mutation even when the plugin catches the write error',async t=>{
  const code=plugin.replace('getPlayerView(state){return state;}', 'getPlayerView(state){try{state.n=99;}catch{}return state;}');
  const directory=await artifact(t,{code});
  await assert.rejects(simulateGame({directory,games:1,validationOnly:true}),/mutated an input argument/);
  const nested=await artifact(t,{code:plugin.replace('return {newState:', 'state.players.push("intruder");return {newState:')});
  await assert.rejects(simulateGame({directory:nested,games:1}),/mutated an input argument/);
  const descriptors=await artifact(t,{code:plugin.replace('getPlayerView(state){return state;}', 'getPlayerView(state){Object.getOwnPropertyDescriptor(state,"players").value.push("intruder");return state;}')});
  await assert.rejects(simulateGame({directory:descriptors,games:1,validationOnly:true}),/mutated an input argument/);
});

test('conformance rejects values before lossy JSON serialization hides them',async t=>{
  for(const value of ['NaN','undefined','new Date(0)','new Map()','[,1]','(()=>{const a={};a.self=a;return a;})()']){
    const directory=await artifact(t,{code:plugin.replace('n:0,players',`n:${value},players`)});
    await assert.rejects(simulateGame({directory,games:1,validationOnly:true}),/JSON|cycle|sparse/);
  }
});

test('author CI runner performs gameplay and accepts scenarios for games without bots',async t=>{
  const directory=await artifact(t,{model:'async',code:plugin.replace('getLegalActions(){return [{add:1}];}','')});
  // Keep scripts outside the immutable release artifact; validation rejects extra files.
  const script=path.join(path.dirname(directory),path.basename(directory)+'-actions.json');t.after(()=>fs.rm(script,{force:true}));
  await fs.writeFile(script,JSON.stringify([{player:0,payload:{add:1}},{player:1,payload:{add:1}},{player:0,payload:{add:1}}]));
  const result=await checkAuthorGame({directory,scenarioPath:script});
  assert.equal(result.simulation.runs[0].status,'ended');
  await assert.rejects(checkAuthorGame({directory}),/E9110/);
});

test('simulation enforces parent deadline, option and scenario bounds',async t=>{
  const directory=await artifact(t);
  await assert.rejects(simulateGame({directory,games:1,timeoutMs:100}),/E9108/);
  await assert.rejects(simulateGame({directory,games:NaN}),/E9106/);
  await assert.rejects(simulateGame({directory,scenario:[{player:99,payload:{}}]}),/E9106/);
  await assert.rejects(simulateGame({directory,games:100,maxMoves:2000}),/20000/);
});

test('CLI validate remains static by default and runtime checks are opt-in',async t=>{
  const directory=await artifact(t);
  const staticRun=spawnSync(process.execPath,['packages/dev-kit/src/cli.js','validate',directory],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(staticRun.status,0,staticRun.stderr);assert.equal(JSON.parse(staticRun.stdout).runtime,undefined);
  const runtime=spawnSync(process.execPath,['packages/dev-kit/src/cli.js','validate',directory,'--runtime'],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(runtime.status,0,runtime.stderr);assert.equal(JSON.parse(runtime.stdout).runtime.runs[0].status,'initial-contract-passed');
  const simulated=spawnSync(process.execPath,['packages/dev-kit/src/cli.js','simulate',directory,'--games','1'],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(simulated.status,0,simulated.stderr);assert.equal(JSON.parse(simulated.stdout).runs[0].status,'ended');
});
