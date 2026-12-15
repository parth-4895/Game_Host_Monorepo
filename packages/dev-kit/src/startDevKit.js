import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { manifestSchema, THIRD_PARTY_MODELS, validateSubmissionManifest } from 'game-plugin-sdk/ManifestSchema.js';
import { buildServer } from './game/buildServer.js';

const uiDir=fileURLToPath(new URL('../../../apps/shell/dist-devkit/',import.meta.url));
let running=false;
const listen=(server,port)=>new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
});
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
const failure=(code,message)=>Object.assign(new Error(`${code}: ${message}`),{code});

// One local release, using the same runtime/services as production with memory adapters.
// This module deliberately imports backend modules only AFTER disabling dotenv loading.
export async function startDevKit({gameDir='.',port=4300,players,clientUrl,verbose=false,watchFiles=true}={}) {
  if(running)throw failure('E9106','Only one dev kit may run in a process');
  if(!Number.isInteger(port)||port<1024||port>65523)throw failure('E9106','port must be an integer between 1024 and 65523');
  const source=await fs.realpath(gameDir);
  const readManifest=async()=>{
    const raw=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));
    const parsed=manifestSchema.parse(raw);
    if(!THIRD_PARTY_MODELS.includes(parsed.executionModel))throw failure('E9104',`Execution model "${parsed.executionModel}" is not supported by the developer kit`);
    return validateSubmissionManifest(raw);
  };
  const initial=await readManifest();
  const count=players??initial.playerConfig.minPlayers;
  if(!Number.isInteger(count)||count<1||count>8||count<initial.playerConfig.minPlayers||count>initial.playerConfig.maxPlayers)
    throw failure('E9106','players must fit the manifest player range and available 1–8 slots');
  await fs.access(path.join(uiDir,'devkit.html')).catch(()=>{throw failure('E9105','Build the UI first: pnpm devkit:build');});
  let clientDir;
  if(clientUrl){const url=new URL(clientUrl);if(!['http:','https:'].includes(url.protocol))throw failure('E9106','client-url must be HTTP(S)');}
  else {
    for(const dir of [path.join(source,'client/dist'),path.join(source,'dist')]){
      if(await fs.access(path.join(dir,'index.html')).then(()=>true,()=>false)){clientDir=dir;break;}
    }
    if(!clientDir)throw failure('E9105','Build the game client first or supply --client-url');
  }
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'console-game-dev-'));
  running=true;
  const saved=new Map(['CONFIG_ENV_FILE','TRANSPORT_MODE','LOG_CONFIG'].map(key=>[key,process.env[key]]));
  process.env.CONFIG_ENV_FILE='none';process.env.TRANSPORT_MODE='websocket';
  process.env.LOG_CONFIG=path.join(tempRoot,'logging.json');
  await fs.writeFile(process.env.LOG_CONFIG,JSON.stringify({level:verbose?'debug':'warn',pretty:false}));
  const servers=[],watchers=[],streams=new Set();
  let current=null,stopping=false,switching=false,reloadPromise=null,reloadQueued=false,timer,clientTimer,logging,lastBuildError='';
  const remove=async dir=>{
    const relative=path.relative(tempRoot,path.resolve(dir));
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Refusing cleanup outside owned build directory');
    await fs.rm(dir,{recursive:true,force:true});
  };
  const emit=(event,data={})=>{for(const res of streams)res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
  async function stop(){
    if(stopping)return;stopping=true;clearTimeout(timer);clearTimeout(clientTimer);
    for(const watcher of watchers)watcher.close();
    if(reloadPromise)await reloadPromise.catch(()=>{});
    for(const res of streams)res.end();streams.clear();
    await Promise.all(servers.map(close));
    await current?.stop();logging?.stopLogging();
    // Exact directory returned by mkdtemp, never a source/output path supplied by the caller.
    await fs.rm(tempRoot,{recursive:true,force:true});
    for(const [key,value]of saved){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    running=false;
  }
  try {
    // Fail early with explicit ports; never silently move a player to another origin.
    const ports=[...Array.from({length:count+1},(_,i)=>port+i),...(initial.executionModel==='sync_state'?[port+10]:[]),...(!clientUrl?[port+11]:[])];
    for(const p of ports){const probe=http.createServer();try{await listen(probe,p);}catch(err){throw failure('E9103',`Port ${p} is unavailable (${err.code})`);}finally{await close(probe);}}
    logging=await import('../../observability/index.js');logging.initLogging({service:'dev-kit',watch:false});
    const [{CatalogUtils},{GameLoader},{PluginValidator},{createLocalGameServices},{createDevApiApp},{FAKE_USERS}]=await Promise.all([
      import('../../../apps/game-server/src/gameCatalogScripts/catalogUtils.js'),
      import('../../../apps/game-server/src/plugins/GameLoader.js'),import('../../../apps/game-server/src/plugins/PluginValidator.js'),
      import('./devApi/createLocalGameServices.js'),import('./devApi/createDevApiApp.js'),import('./devApi/fakeUsers.js')]);
    const slots=FAKE_USERS.slice(0,count).map((u,i)=>({slot:i+1,id:u.id,name:u.name,origin:`http://127.0.0.1:${port+i+1}`}));
    async function prepare(){
      const manifest=await readManifest();
      if(manifest.gameId!==initial.gameId||manifest.executionModel!==initial.executionModel||count<manifest.playerConfig.minPlayers||count>manifest.playerConfig.maxPlayers)
        throw failure('E9106','Identity, model or player range changed; restart the dev kit');
      const dir=await fs.mkdtemp(path.join(tempRoot,'build-'));
      try{
        if(manifest.executionModel!=='singleplayer')await buildServer({gameDir:source,outDir:path.join(dir,'server')});
        const catalogUtils=new CatalogUtils({[manifest.gameId]:{latestVersion:manifest.version,status:'ENABLED',trustLevel:'trusted',displayName:manifest.displayName,
          executionModel:manifest.executionModel,minPlayers:manifest.playerConfig.minPlayers,maxPlayers:manifest.playerConfig.maxPlayers,
          versions:{[manifest.version]:{manifest,serverEntry:'server/index.js'}}}});
        if(manifest.executionModel!=='singleplayer'){
          const loaded=await new GameLoader(catalogUtils,dir,new PluginValidator()).get(manifest.gameId);
          try{const ids=FAKE_USERS.slice(0,count).map(u=>u.id);const state=loaded.plugin.getInitialState(ids,{});for(const id of ids)loaded.plugin.getPlayerView(state,id);loaded.plugin.checkWinCondition(state);}finally{loaded.dispose();}
        }
        return {dir,manifest,catalogUtils};
      }catch(err){await remove(dir);throw err.code?err:failure('E9102',err.message);}
    }
    async function activate(candidate){
      const {manifest,catalogUtils,dir}=candidate;
      const localServices=createLocalGameServices({catalogUtils,gamesDir:dir});
      let gameServer,worker;
      const halt=async()=>{try{await gameServer?.stop();}finally{await worker?.stop();}};
      try{
        if(manifest.executionModel==='sync_state'){
          const [{createGameServer},{createWorker},{createMemoryBus},{MemoryRoomStore},{MemoryWsTickets},{MemoryReconnectTokens},{MemoryGameStateRepo}]=await Promise.all([
            import('../../../apps/game-server/src/createGameServer.js'),import('../../../apps/game-server/src/workers/createWorker.js'),
            import('../../../apps/game-server/src/bus/MemoryBus.js'),import('../../data/memory/MemoryRoomStore.js'),import('../../data/memory/MemoryWsTickets.js'),
            import('../../data/memory/MemoryReconnectTokens.js'),import('../../data/memory/MemoryGameStateRepo.js')]);
          const bus=createMemoryBus({machineId:'devkit',workerId:'worker-0'});
          gameServer=createGameServer({port:port+10,machineId:'devkit',transportMode:'websocket',watchTransportConfig:false},
            {bus:bus.main,roomStore:new MemoryRoomStore(),wsTickets:new MemoryWsTickets(),reconnectTokens:new MemoryReconnectTokens(),publisher:localServices.publisher,catalogUtils});
          worker=createWorker({machineId:'devkit',workerId:'worker-0',bus:bus.worker,gameStateRepo:new MemoryGameStateRepo(),publisher:localServices.publisher,catalogUtils,gamesDir:dir});
          await gameServer.start();await worker.start();
        }
        const config={runId:randomUUID(),gameId:manifest.gameId,displayName:manifest.displayName,version:manifest.version,executionModel:manifest.executionModel,
          slots,frameUrl:clientUrl??`http://127.0.0.1:${port+11}/`};
        return {...candidate,config,api:createDevApiApp({gameServer,localServices,basePort:port,paneCount:count+1}),stop:halt};
      }catch(err){await halt();throw err;}
    }
    current=await activate(await prepare());
    const express=(await import('express')).default;
    const ui=express();ui.use(express.static(uiDir,{index:'devkit.html',etag:false}));
    const handle=(req,res)=>{
      res.setHeader('Cache-Control','no-store');
      if(req.url==='/__dev/config.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(current.config));}
      if(req.url==='/__dev/events'){
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write(': connected\n\n');
        if(lastBuildError)res.write(`event: build-error\ndata: ${JSON.stringify({message:lastBuildError})}\n\n`);
        streams.add(res);req.on('close',()=>streams.delete(res));return;
      }
      if(req.url.startsWith('/api/')||req.url.startsWith('/host/')){
        if(switching){res.writeHead(503,{'Content-Type':'application/json'});return res.end(JSON.stringify({code:'E9107',message:'Local runtime is reloading'}));}
        return current.api(req,res);
      }
      return ui(req,res);
    };
    for(let i=0;i<=count;i++){const server=http.createServer(handle);servers.push(server);await listen(server,port+i);}
    if(clientDir){const app=express();app.use(express.static(clientDir,{etag:false}));const server=http.createServer(app);servers.push(server);await listen(server,port+11);}
    async function reload(){
      if(stopping)return false;
      lastBuildError='';emit('building');let candidate;
      try{candidate=await prepare();}catch(err){lastBuildError=err.message;emit('build-error',{message:lastBuildError});return false;}
      const previous=current;
      switching=true;
      try{await previous.stop();current=await activate(candidate);await remove(previous.dir);lastBuildError='';emit('reload');return true;}
      catch(err){await remove(candidate.dir);current=await activate(previous);lastBuildError=`Runtime restart failed: ${err.message}; local memory was reset`;emit('build-error',{message:lastBuildError});emit('reload');return false;}
      finally{switching=false;}
    }
    const requestReload=()=>{
      if(stopping)return Promise.resolve(false);
      if(reloadPromise){reloadQueued=true;return reloadPromise;}
      reloadPromise=(async()=>{let result;do{reloadQueued=false;result=await reload();}while(reloadQueued&&!stopping);return result;})()
        .finally(()=>{reloadPromise=null;});return reloadPromise;
    };
    if(watchFiles){
      const scheduleServerReload=()=>{clearTimeout(timer);timer=setTimeout(()=>{requestReload().catch(err=>{lastBuildError=err.message;emit('build-error',{message:lastBuildError});});},200);};
      watchers.push(watch(source,{recursive:false},(_event,file)=>{if(String(file??'')==='manifest.json')scheduleServerReload();}));
      if(initial.executionModel!=='singleplayer'){
        watchers.push(watch(path.join(source,'server'),{recursive:true},scheduleServerReload));
      }
      if(clientDir){
        watchers.push(watch(clientDir,{recursive:true},()=>{
          clearTimeout(clientTimer);
          clientTimer=setTimeout(async()=>{
            if(stopping)return;
            const ready=await fs.access(path.join(clientDir,'index.html')).then(()=>true,()=>false);
            if(ready&&!stopping)emit('reload');
          },400);
        }));
      }
    }
    return {url:`http://127.0.0.1:${port}`,get config(){return current.config;},reload:requestReload,stop};
  }catch(err){await stop();throw err;}
}
