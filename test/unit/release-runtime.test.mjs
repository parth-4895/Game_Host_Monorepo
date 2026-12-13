import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { releases, GAME_ID, USERS } from '../helpers/releases.mjs';
import { ReleaseCatalog } from '../../apps/game-server/src/gameCatalogScripts/ReleaseCatalog.js';
import { RoomManager } from '../../apps/game-server/src/rooms/RoomManager.js';
import { RoomdbHandler } from '../../apps/game-server/src/rooms/RoomdbHandler.js';
import { MemoryRoomStore } from '../../packages/data/memory/MemoryRoomStore.js';
import { GameLoader } from '../../apps/game-server/src/plugins/GameLoader.js';
import { VerifiedPluginCache } from '../../apps/game-server/src/plugins/VerifiedPluginCache.js';
import { PluginValidator } from '../../apps/game-server/src/plugins/PluginValidator.js';
import { RoomRuntime } from '../../apps/game-server/src/workers/RoomRuntime.js';
import { AsyncMoveProcessor } from '../../apps/game-server/src/async/AsyncMoveProcessor.js';
import { AsyncCommandHandler } from '../../apps/game-server/src/async/AsyncCommandHandler.js';
import { AsyncGameService } from '../../apps/api/src/services/AsyncGameService.js';
import { MemoryAsyncGameStateRepo } from '../../packages/data/memory/MemoryAsyncGameStateRepo.js';

function loader(f) {return new GameLoader(null,null,new PluginValidator(),{releaseClient:f.service,
  pluginCache:new VerifiedPluginCache({storage:f.storage,directory:path.join(f.root,'cache')})});}

test('rooms pin matching client/plugin releases and restoration never follows a new publication',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);
  const rooms=new RoomManager(null,null,null,new ReleaseCatalog(f.service),null,new RoomdbHandler(),new MemoryRoomStore());
  const roomId=await rooms.createRoom(GAME_ID,USERS[0],{},a.id),room=await rooms.getRoomData(roomId);
  assert.equal(room.releaseId,a.id);assert.equal(room.release.client.entryUrl,a.descriptor.client.entryUrl);
  assert.equal(f.repo.shared.references.has(`room:local:${roomId}`),true);
  const b=await f.stage('2.0.0');await f.service.publish(b.id);
  await assert.rejects(rooms.createRoom(GAME_ID,USERS[0],{},a.id),e=>e.code==='E6017');
  const next=await rooms.getRoomData(await rooms.createRoom(GAME_ID,USERS[0]));assert.equal(next.releaseId,b.id);
  const games=loader(f),old=await games.get(GAME_ID,room.gameVersion,room.releaseId);t.after(()=>old.dispose());
  const runtime=new RoomRuntime({roomId,game:old,playerIds:USERS});assert.equal(runtime.state.marker,'1.0.0');
  const snapshot=runtime.toSnapshot();assert.equal(snapshot.releaseId,a.id);
  const recovered=await games.get(GAME_ID,snapshot.version,snapshot.releaseId);t.after(()=>recovered.dispose());
  assert.equal(new RoomRuntime({roomId,game:recovered,snapshot}).state.marker,'1.0.0');
  assert.equal((await f.service.publicPinned(room.releaseId)).client.entryUrl,a.descriptor.client.entryUrl);
  await rooms.deleteRoom(roomId,USERS[0]);assert.equal(f.repo.shared.references.has(`room:local:${roomId}`),false);
});

test('cached private plugins are hash-verified even after a compiled definition is warm',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0');await f.service.publish(a.id);
  const games=loader(f),game=await games.get(GAME_ID);game.dispose();
  await fs.writeFile(path.join(f.root,'cache',`${a.descriptor.plugin.sha256}.js`),'tampered');
  await assert.rejects(games.get(GAME_ID),/SHA-256/);
});

test('async matches keep their release across publication and return its client descriptor',async t=>{
  const f=await releases(t),a=await f.stage('1.0.0','async');await f.service.publish(a.id);
  const matches=new MemoryAsyncGameStateRepo({now:f.now});
  const handler=new AsyncCommandHandler({processor:new AsyncMoveProcessor({gameLoader:loader(f)})});
  const service=new AsyncGameService({releaseService:f.service,pool:matches.pool,asyncGameRepo:matches,
    gameService:{getGameDetail:async()=>({game_type:'async',game_name:'test',min_players:2,max_players:2})},
    friendService:{getFriendList:async()=>USERS},publisher:{publish:async()=>{}},
    gameCommands:{send:async command=>({ok:true,data:await handler.run(command)})}});
  const match=await service.createMatch(USERS[0],{gameId:GAME_ID,opponentIds:[USERS[1]],expectedReleaseId:a.id});
  assert.equal(match.releaseId,a.id);assert.equal(match.release.releaseId,a.id);
  const b=await f.stage('2.0.0','async');await f.service.publish(b.id);
  const moved=await service.submitMove(USERS[0],match.matchId,{move:{},expectedVersion:0});
  assert.equal(moved.state.marker,'1.0.0');assert.equal(moved.release.releaseId,a.id);
  const viewed=await service.getMatch(USERS[1],match.matchId);assert.equal(viewed.release.client.entryUrl,a.descriptor.client.entryUrl);
  const done=await service.submitMove(USERS[1],match.matchId,{move:{},expectedVersion:1});assert.equal(done.status,'completed');
  assert.equal(f.repo.shared.references.has(`async:${match.matchId}`),false);
});
