// Opt-in acceptance against configured PG/Redis/Auth. Uses disposable private schemas,
// a unique Redis key namespace, unique accounts, and only run-owned cleanup targets.
import '../packages/config/env.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(new URL('../packages/data/package.json',import.meta.url));
const {Pool}=require('pg'),Redis=require('ioredis').default;
const run='phase1_'+randomUUID().replaceAll('-','').slice(0,12),chessSchema=run+'_chess';
const work=path.join(root,'.artifacts',run);await fs.mkdir(work,{recursive:true});
const log=await fs.open(path.join(work,'stack.log'),'a');
const prefix=run+':',redisUrl=new URL(process.env.REDIS_URL);redisUrl.searchParams.set('keyPrefix',prefix);
process.env.TEST_REDIS_PREFIX=prefix;await import('./helpers/redis-test-prefix.mjs');
const control=new Redis(process.env.REDIS_URL,{lazyConnect:true,connectTimeout:5000,retryStrategy:()=>null});control.on('error',()=>{});
const redis=new Redis(redisUrl.toString(),{lazyConnect:true,connectTimeout:5000,retryStrategy:()=>null});redis.on('error',()=>{});
const admin=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}});
const scopedUrl=new URL(process.env.DATABASE_URL);scopedUrl.searchParams.set('options',`-c search_path=${run},public`);scopedUrl.searchParams.set('sslmode','no-verify');
const testPool=new Pool({connectionString:scopedUrl.toString()});
const children=[],accounts=[];let apiServer,gs,deps,consumer,schemaCreated=false,chessCreated=false,reserved=false;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label)=>{for(let i=0;i<100;i++){if(await fn())return;await wait(100);}throw Error('Timed out: '+label);};
const childEnv={...process.env,CONFIG_ENV_FILE:'none',DATABASE_URL:scopedUrl.toString(),REDIS_URL:redisUrl.toString(),BUS_REDIS_URL:redisUrl.toString(),
  MACHINE_ID:run,WORKER_ID:'worker-0',NODE_ENV:'development',RELEASES_ENABLED:'false',API_URL:'http://127.0.0.1:3060',GAME_SERVER_URL:'http://127.0.0.1:3061',
  TEST_USER_PREFIX:run,TEST_REDIS_PREFIX:prefix,TRANSPORT_CONFIG:path.join(work,'transport.json'),GAMES_DIR:path.join(work,'games'),CATALOG_FILE:path.join(work,'catalog.json'),LOG_LEVEL:'silent'};
delete childEnv.SERVICE_ROLE_KEY;delete childEnv.TRANSPORT_MODE;delete childEnv.RELEASE_API_URL;
const start=(args,stdio=['ignore',log.fd,log.fd])=>{
  const child=spawn(process.execPath,args,{cwd:root,env:childEnv,stdio,windowsHide:true});children.push(child);return child;
};
try{
  await control.connect();await redis.connect();if((await control.keys(prefix+'*')).length)throw Error('Redis namespace already exists');
  if(redis.options.keyPrefix!==prefix)throw Error('Redis prefix was not configured');
  await redis.set('phase1:owner',run,'EX',3600,'NX');reserved=true;
  if(await control.get(prefix+'phase1:owner')!==run)throw Error('Redis namespace verification failed');
  if(!/^phase1_[a-f0-9]{12}$/.test(run))throw Error('Unsafe test schema');
  await admin.query(`CREATE SCHEMA ${run}; REVOKE ALL ON SCHEMA ${run} FROM PUBLIC,anon,authenticated`);schemaCreated=true;
  const sqlFiles=(await fs.readdir(path.join(root,'packages/data/migrations'))).filter(f=>/^\d+_.*\.sql$/.test(f)).sort();
  for(const file of sqlFiles){let sql=await fs.readFile(path.join(root,'packages/data/migrations',file),'utf8');if(file.startsWith('017_')){sql=sql.replace('CREATE SCHEMA chess;',`CREATE SCHEMA ${chessSchema}; REVOKE ALL ON SCHEMA ${chessSchema} FROM PUBLIC,anon,authenticated;`).replaceAll('chess.',chessSchema+'.');chessCreated=true;}await testPool.query(sql);}
  const fixtures=path.join(work,'games');await fs.mkdir(fixtures,{recursive:true});
  for(const name of ['tic-tac-toe','async-tic-tac-toe'])await fs.cp(path.join(root,'apps/game-server/games',name),path.join(fixtures,name),{recursive:true});
  const chessVersion=path.join(fixtures,'chess-classic/1.0.0');await fs.mkdir(chessVersion,{recursive:true});
  await fs.copyFile(path.join(root,'games/chess-classic/manifest.json'),path.join(chessVersion,'manifest.json'));
  await fs.cp(path.join(root,'games/chess-classic/server'),path.join(chessVersion,'server'),{recursive:true});
  const {buildCatalog,writeCatalog}=await import('../apps/game-server/src/gameCatalogScripts/buildCatalog.js');
  const catalog=buildCatalog(fixtures);writeCatalog(catalog,childEnv.CATALOG_FILE);
  const developer=randomUUID();await testPool.query('INSERT INTO developers(dev_id,name) VALUES($1,$2)',[developer,run]);
  for(const [id,game]of Object.entries(catalog)){
    const m=game.versions[game.latestVersion].manifest;
    await testPool.query(`INSERT INTO games(game_id,name,max_players,min_players,dev_id,game_type,leaderboard_type,description,image_url,public_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,m.displayName,m.playerConfig.maxPlayers,m.playerConfig.minPlayers,developer,m.executionModel==='async'?'async':'multiplayer',m.leaderboardTypes[0],'Acceptance fixture','https://example.invalid/game.png',m.publicName]);
    await testPool.query('INSERT INTO game_catalog(game_id,is_enabled) VALUES($1,true)',[id]);
  }
  await fs.copyFile(path.join(root,'packages/config/transport.json'),childEnv.TRANSPORT_CONFIG);
  process.env.TRANSPORT_CONFIG=childEnv.TRANSPORT_CONFIG;delete process.env.TRANSPORT_MODE;process.env.RELEASES_ENABLED='false';
  const {createGameServer}=await import('../apps/game-server/src/createGameServer.js');
  gs=createGameServer({port:3061,machineId:run,REDIS_URL:redisUrl.toString(),BUS_REDIS_URL:redisUrl.toString(),catalog,transportConfigFile:childEnv.TRANSPORT_CONFIG});
  await gs.start();start(['--import','./test/helpers/redis-test-prefix.mjs','apps/game-server/src/workers/workerMain.js']);
  await until(()=>Object.values(gs.health().workers).some(w=>w.status==='up'),'worker ready');
  const {bootStrap}=await import('../apps/api/src/bootStrap.js');
  deps=await bootStrap({SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY:process.env.SUPABASE_PUBLISHABLE_KEY,SUPABASE_SECRET_KEY:process.env.SUPABASE_SECRET_KEY,
    DATABASE_URL:scopedUrl.toString(),REDIS_URL:redisUrl.toString(),NODE_ENV:'DEVELOPMENT',PORT:3060,CORS_ORIGINS:['http://localhost:5180']});
  if(deps.redis.options.keyPrefix!==prefix)throw Error('API Redis connection is not isolated');
  const {createServer}=await import('../apps/api/src/server.js'),{mountRoutes}=await import('../apps/api/src/router.js'),{authMiddleware}=await import('../apps/api/src/middleware/auth.js');
  const app=createServer({TRUST_PROXY:false,CORS_ORIGINS:['http://localhost:5180']});mountRoutes(app,{...deps,authMiddleware:authMiddleware(deps.authAdaptor),NODE_ENV:'DEVELOPMENT'});
  apiServer=await new Promise(resolve=>{const server=app.listen(3060,'127.0.0.1',()=>resolve(server));});
  for(const name of ['alice','bob','carol','dave']){
    const email=`${run}-${name}@test.local`;
    const {data,error}=await deps.supabaseAdmin.auth.admin.createUser({email,password:`${name}-password-1`,email_confirm:true});
    if(error)throw Error('Could not create isolated auth fixture: '+error.message);
    accounts.push({id:data.user.id,email});
    await deps.userRepo.createFromOAuth({id:data.user.id,email,username:`${run}_${name}`});
  }
  const {ChessStoreConsumer}=await import('../apps/chess-store/src/ChessStoreConsumer.js');
  const scopedChessPool={connect:async()=>{const c=await testPool.connect();return {query:(sql,args)=>c.query(sql.replaceAll('chess.',chessSchema+'.'),args),release:()=>c.release()};}};
  consumer=new ChessStoreConsumer({redis,pool:scopedChessPool});await consumer.start();
  console.log('Isolated PG/Redis/Auth stack ready; running stack suite.');
  const suite=start(['--import','./test/helpers/env.mjs','--test','--test-force-exit','--test-concurrency=1','--test-timeout=60000',...['1-api','2-join','3-match','4-reconnect-leave','5-room-commands','6-transport'].map(n=>`test/stack/${n}.test.mjs`)],['ignore',log.fd,log.fd]);
  const status=await new Promise(resolve=>{const timer=setTimeout(()=>suite.kill(),240000);suite.once('exit',code=>{clearTimeout(timer);resolve(code);});});if(status!==0)throw Error('Stack suite failed; inspect '+path.relative(root,work)+'/stack.log');
  console.log('Stack suite passed.');
  // The same production API/main/worker path, with a real chess-store transaction.
  const {WebSocket}=createRequire(new URL('../apps/game-server/package.json',import.meta.url))('ws');const messages=[];
  async function request(route,session,body){const r=await fetch(childEnv.API_URL+route,{method:'POST',headers:{'content-type':'application/json',...(session?{cookie:session}:{})},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error(`Acceptance request failed ${r.status}`);return {data,cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};}
  const alice=await request('/api/auth/devs/login',null,{email:accounts[0].email,password:'alice-password-1'}),bob=await request('/api/auth/devs/login',null,{email:accounts[1].email,password:'bob-password-1'});
  const room=(await request('/api/rooms',alice.cookie,{gameId:'39c5c0ad-5c98-4626-9270-4fb44c0eec33'})).data;
  const sockets=[];
  try{
    const tickets=[room.wsAuthUrl,(await request(`/api/rooms/${room.roomId}/ticket`,bob.cookie,{})).data.wsAuthUrl];
    for(const url of tickets){const ws=new WebSocket(url),received=[];sockets.push(ws);messages.push(received);ws.on('message',raw=>received.push(JSON.parse(raw)));await until(()=>received.some(m=>m.type==='ROOM_JOINED'),'chess join');}
    const send=(player,type,data={})=>sockets[player].send(JSON.stringify({type,data,sequence:0,timestamp:Date.now()}));
    send(0,'START_MATCH');await until(()=>messages[0].some(m=>m.type==='MATCH_JOINED'),'chess match');
    for(const [i,[player,from,to]]of [[0,'f2','f3'],[1,'e7','e5'],[0,'g2','g4'],[1,'d8','h4']].entries()){
      send(player,'SEND_ACTION',{actionId:'chess-'+i,sequence:i,payload:{from,to}});await until(()=>messages[player].some(m=>m.type==='ACTION_RESULT'&&m.data.sequence===i&&m.data.accepted),'chess move');
    }
    await until(async()=>Number((await testPool.query(`SELECT count(*) AS count FROM ${chessSchema}.matches WHERE white_id=$1 AND black_id=$2 AND reason='checkmate' AND move_count=4 AND winner_id=$2`,accounts.slice(0,2).map(a=>a.id))).rows[0].count)===1,'persisted chess result');
    const moves=(await testPool.query(`SELECT san FROM ${chessSchema}.moves ORDER BY ply`)).rows.map(r=>r.san);
    if(JSON.stringify(moves)!==JSON.stringify(['f3','e5','g4','Qh4#']))throw Error('Persisted chess moves differ');
    console.log('Database-backed chess checkmate and four moves verified.');
  }finally{for(const socket of sockets)socket.terminate();}
  await fs.writeFile(path.join(work,'result.json'),JSON.stringify({run,stackSuite:'passed',databaseChess:'passed',redisNamespace:prefix,pgSchemas:[run,chessSchema]},null,2));
}catch(error){console.error(error.message);process.exitCode=1;}
finally{
  await consumer?.stop();
  for(const child of children)if(child.exitCode===null)child.kill();
  if(apiServer)await new Promise(resolve=>apiServer.close(resolve));
  deps?.asyncTurnSweeper.stop();await deps?.gameCommands.stop();deps?.redis.disconnect();await deps?.pool.end();
  await gs?.stop();
  for(const account of accounts){const current=await deps.supabaseAdmin.auth.admin.getUserById(account.id);if(current.data.user?.email===account.email)await deps.supabaseAdmin.auth.admin.deleteUser(account.id);}
  if(chessCreated&&/^phase1_[a-f0-9]{12}_chess$/.test(chessSchema))await admin.query(`DROP SCHEMA ${chessSchema} CASCADE`);
  if(schemaCreated&&/^phase1_[a-f0-9]{12}$/.test(run))await admin.query(`DROP SCHEMA ${run} CASCADE`);
  if(reserved&&await redis.get('phase1:owner')===run){const keys=await control.keys(prefix+'*');if(keys.length)await control.del(...keys);}
  redis.disconnect();control.disconnect();await testPool.end();await admin.end();await log.close();
  console.log('Run-owned schemas, accounts and Redis namespace cleaned.');
}
