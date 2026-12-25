import fs from 'node:fs/promises';
import { existsSync, watch } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { manifestSchema, THIRD_PARTY_MODELS, validateSubmissionManifest } from 'game-plugin-sdk/ManifestSchema.js';
import { buildServer } from './game/buildServer.js';
import { createDelayController } from './middleware/delayControl.js';
import { createDashboardHandlers } from './layers/startDashboardLayer.js';
import { attachDbAdapterToPublisher, buildDbBackedRepos, loadDbAdapter } from './stores/dbAdapter.js';
import { resolveBindAndPublicHost, resolvePort } from './network/ports.js';
import { startLayer } from './layers/startLayer.js';

const resolveUiDir = () => {
  for (const rel of ['../ui/panes/', '../../ui/panes/', '../../../apps/shell/dist-devkit/']) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(path.join(dir, 'devkit.html'))) return dir;
  }
  return fileURLToPath(new URL('../ui/panes/', import.meta.url));
};
let running=false;
const listen=(server,port,host='127.0.0.1')=>new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(port,host,()=>{server.removeListener('error',reject);resolve();});
});
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
const failure=(code,message)=>Object.assign(new Error(`${code}: ${message}`),{code});

// One local release, using the same runtime/services as production with memory adapters.
// This module deliberately imports backend modules only AFTER disabling dotenv loading.
export async function startDevKit({
  gameDir='.',
  port=4300,
  players,
  clientUrl,
  verbose=false,
  watchFiles=true,
  mode='panes',
  delayMs=0,
  autoPort=false,
  bind=null,
  lan=false,
  wsAuthSecret=null,
  dbAdapter=null,
  store='memory',
  topology='single',
  redisUrl=null,
  busRedisUrl=null,
}={}){
  if (mode === 'dashboard') {
    return startLayer('all', {
      gameDir,
      port,
      autoPort,
      clientUrl,
      verbose,
      watchFiles,
      delayMs,
      bind,
      lan,
      wsAuthSecret,
      dbAdapter,
      store,
      topology,
      redisUrl,
      busRedisUrl,
    });
  }
  const activeUiDir = resolveUiDir();
  if(running)throw failure('E9106','Only one dev kit may run in a process');
  if(port!=='auto'&&(!Number.isInteger(port)||port<1024||port>65523))throw failure('E9106','port must be an integer between 1024 and 65523');
  const source=await fs.realpath(gameDir);
  const readManifest=async()=>{
    const raw=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'));
    const parsed=manifestSchema.parse(raw);
    if(!THIRD_PARTY_MODELS.includes(parsed.executionModel))
      throw failure('E9104',`Execution model "${parsed.executionModel}" is not supported by the developer kit`);
    return validateSubmissionManifest(raw);
  };
  const initial=await readManifest();
  const count=players??initial.playerConfig.minPlayers;
  if(!Number.isInteger(count)||count<1||count>8||count<initial.playerConfig.minPlayers||count>initial.playerConfig.maxPlayers)
    throw failure('E9106','players must fit the manifest player range and available 1–8 slots');
  await fs.access(path.join(activeUiDir,'devkit.html')).catch(()=>{throw failure('E9105','Build the UI first: pnpm devkit:build');});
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
  let current=null,stopping=false,switching=false,reloadPromise=null,reloadQueued=false,timer,logging,dashboard=null,lastBuildError='';
  const remove=async dir=>{
    const relative=path.relative(tempRoot,path.resolve(dir));
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Refusing cleanup outside owned build directory');
    await fs.rm(dir,{recursive:true,force:true});
  };
  const emit=(event,data={})=>{for(const res of streams)res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);dashboard?.emit(event,data);};
  async function stop(){
    if(stopping)return;stopping=true;clearTimeout(timer);
    for(const watcher of watchers)watcher.close();
    if(reloadPromise)await reloadPromise.catch(()=>{});
    try {
      dashboard?.closeStreams();
      for(const res of streams)res.end();streams.clear();
      await Promise.all(servers.map(close));
      await current?.stop();logging?.stopLogging?.();
      // Exact directory returned by mkdtemp, never a source/output path supplied by the caller.
      await fs.rm(tempRoot,{recursive:true,force:true});
      for(const [key,value]of saved){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    } finally {
      running=false;
    }
  }
  try {
    const { bindHost, advertisedHost } = resolveBindAndPublicHost({ bind, lan });
    const avoid = new Set();
    const basePort = await resolvePort(port, { host: bindHost, auto: autoPort, avoid });
    avoid.add(basePort);
    const panePorts = [basePort];
    for (let i = 1; i <= count; i++) {
      const p = await resolvePort(autoPort || port === 'auto' ? basePort + i : basePort + i, { host: bindHost, auto: autoPort || port === 'auto', avoid });
      avoid.add(p);
      panePorts.push(p);
    }
    const wsPort = initial.executionModel === 'sync_state'
      ? await resolvePort(basePort + 10, { host: bindHost, auto: autoPort || port === 'auto', avoid })
      : null;
    if (wsPort) avoid.add(wsPort);
    const clientPort = !clientUrl
      ? await resolvePort(basePort + 11, { host: bindHost, auto: autoPort || port === 'auto', avoid })
      : null;
    if (clientPort) avoid.add(clientPort);

    const runtimeDeps = await import('./panesRuntime.js');
    logging = { initLogging: runtimeDeps.initLogging, stopLogging: runtimeDeps.stopLogging };
    runtimeDeps.initLogging({service:'dev-kit',watch:false});
    const {
      CatalogUtils, GameLoader, PluginValidator, createLocalGameServices, createDevApiApp, FAKE_USERS,
      createGameServer, createWorker, createMemoryBus, MemoryRoomStore, MemoryWsTickets, MemoryReconnectTokens, MemoryGameStateRepo,
    } = runtimeDeps;
    const delayController = createDelayController({ delayMs });
    const loadedAdapter = typeof dbAdapter === 'string' ? await loadDbAdapter(dbAdapter) : dbAdapter;
    const dbRepos = loadedAdapter ? buildDbBackedRepos(loadedAdapter) : {};
    const slots=FAKE_USERS.slice(0,count).map((u,i)=>({slot:i+1,id:u.id,name:u.name,origin:`http://${advertisedHost}:${panePorts[i+1]}`}));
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
          const loaded=await new GameLoader(catalogUtils,dir,new PluginValidator(),{contextOptions:{conformance:true,timeoutMs:200}}).get(manifest.gameId);
          try{const ids=FAKE_USERS.slice(0,count).map(u=>u.id);const state=loaded.plugin.getInitialState(ids,{});for(const id of ids)loaded.plugin.getPlayerView(state,id);loaded.plugin.checkWinCondition(state);}finally{loaded.dispose();}
        }
        return {dir,manifest,catalogUtils};
      }catch(err){await remove(dir);throw err.code?err:failure('E9102',err.message);}
    }
    async function activate(candidate){
      const {manifest,catalogUtils,dir}=candidate;
      const localServices=createLocalGameServices({
        catalogUtils,
        gamesDir:dir,
        asyncGameRepo: dbRepos.asyncGameRepo,
        scoreSubmissionRepo: dbRepos.scoreSubmissionRepo,
        leaderboardRepo: dbRepos.leaderboardRepo,
      });
      const detachDb = loadedAdapter?.onEvent ? attachDbAdapterToPublisher(localServices.publisher, loadedAdapter) : () => {};
      let gameServer,worker;
      const halt=async()=>{detachDb();try{await gameServer?.stop();}finally{await worker?.stop();}};
      try{
        if(manifest.executionModel==='sync_state'){
          const bus=createMemoryBus({machineId:'devkit',workerId:'worker-0'});
          gameServer=createGameServer(
            {port:wsPort,host:bindHost,machineId:'devkit',publicWsUrl:`ws://${advertisedHost}:${wsPort}`,wsAuthSecret,transportMode:'websocket',watchTransportConfig:false},
            {bus:bus.main,roomStore:dbRepos.roomStore??new MemoryRoomStore(),wsTickets:new MemoryWsTickets(),reconnectTokens:new MemoryReconnectTokens(),publisher:localServices.publisher,catalogUtils,wrapSocket:(ws)=>delayController.wrapSocket(ws)});
          worker=createWorker({machineId:'devkit',workerId:'worker-0',bus:bus.worker,gameStateRepo:dbRepos.gameStateRepo??new MemoryGameStateRepo(),publisher:localServices.publisher,catalogUtils,gamesDir:dir,contextOptions:{conformance:true,timeoutMs:200}});
          await gameServer.start();await worker.start();
        }
        const config={runId:randomUUID(),gameId:manifest.gameId,displayName:manifest.displayName,version:manifest.version,executionModel:manifest.executionModel,
          slots,frameUrl:clientUrl??`http://${advertisedHost}:${clientPort}/`};
        return {
          ...candidate,
          config,
          gameServer,
          api:createDevApiApp({
            gameServer,
            wsAuthSecret,
            localServices,
            basePort,
            paneCount:count+1,
            extraOrigins:panePorts.map((p)=>`http://${advertisedHost}:${p}`),
            requestMiddleware:delayController.httpMiddleware(),
          }),
          stop:halt,
        };
      }catch(err){await halt();throw err;}
    }
    current=await activate(await prepare());
    const express=(await import('express')).default;
    const ui=express();ui.use(express.static(activeUiDir,{index:'devkit.html',etag:false}));
    const dashboardSettings=()=>({
      role:'panes',topology:'single',store:'memory',machineId:'devkit',manifest:current.manifest,
      apiUrl:`http://${advertisedHost}:${basePort}`,wsUrl:wsPort?`ws://${advertisedHost}:${wsPort}`:null,
      clientUrl:current.config.frameUrl,frameUrl:current.config.frameUrl,delayMs:delayController.delayMs,
      transport:'websocket',wsAuthMode:wsAuthSecret?'jwt':'ticket',dbAdapter:loadedAdapter?.path??null,
      slots:current.config.slots,watchFiles,
    });
    dashboard=createDashboardHandlers({
      getSettings:dashboardSettings,
      updateSettings:(patch)=>{
        if(patch?.delayMs!==undefined)delayController.setDelayMs(patch.delayMs);
        return dashboardSettings();
      },
      getHealth:()=>current.gameServer?current.gameServer.health():{status:'ok',executionModel:current.manifest.executionModel},
    });
    const handle=(req,res)=>{
      res.setHeader('Cache-Control','no-store');
      const pathname=new URL(req.url,'http://127.0.0.1').pathname;
      if(pathname==='/__dev/config.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(current.config));}
      if(pathname==='/__dev/events'){
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write(': connected\n\n');
        if(lastBuildError)res.write(`event: build-error\ndata: ${JSON.stringify({message:lastBuildError})}\n\n`);
        streams.add(res);req.on('close',()=>streams.delete(res));return;
      }
      if(pathname.startsWith('/dashboard')||pathname==='/__dev/settings'||pathname==='/__dev/health'){
        if(dashboard.handleRequest(req,res))return;
      }
      if(pathname.startsWith('/api/')||pathname.startsWith('/host/')){
        if(switching){res.writeHead(503,{'Content-Type':'application/json'});return res.end(JSON.stringify({code:'E9107',message:'Local runtime is reloading'}));}
        return current.api(req,res);
      }
      return ui(req,res);
    };
    for(let i=0;i<=count;i++){const server=http.createServer(handle);servers.push(server);await listen(server,panePorts[i],bindHost);}
    if(clientDir){const app=express();app.use(express.static(clientDir,{etag:false}));const server=http.createServer(app);servers.push(server);await listen(server,clientPort,bindHost);}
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
      const changed=(_event,file)=>{
        const name=String(file??'').replaceAll('\\','/');
        if(name==='manifest.json'||name.startsWith('server/')||(clientDir&&path.resolve(source,name).startsWith(clientDir+path.sep))){clearTimeout(timer);timer=setTimeout(()=>{requestReload().catch(err=>emit('build-error',{message:err.message}));},200);}
      };
      watchers.push(watch(source,{recursive:true},changed));
    }
    return {url:`http://${advertisedHost}:${basePort}`,get config(){return current.config;},delayController,reload:requestReload,stop};
  }catch(err){await stop();throw err;}
}
