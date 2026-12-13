import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LocalArtifactStorage } from '../../packages/data/releases/LocalArtifactStorage.js';
import { MemoryReleaseRepository } from '../../packages/data/releases/MemoryReleaseRepository.js';
import { ReleaseService } from '../../packages/data/releases/ReleaseService.js';
import { sha256 } from '../../packages/data/releases/artifactKeys.js';

export const GAME_ID='39c5c0ad-5c98-4626-9270-4fb44c0eec33';
export const USERS=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
export async function releases(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'release-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let now=10000;
  const storage=new LocalArtifactStorage({root,publicBaseUrl:'https://game-assets.test'});
  const repo=new MemoryReleaseRepository([{gameId:GAME_ID,publicName:'platform/chess-classic',trustLevel:'trusted'}]);
  const service=new ReleaseService({repo,storage,now:()=>now});
  async function stage(version,model='sync_state',singleplayerLeaderboard='score') {
    const manifest={manifestVersion:1,gameId:GAME_ID,publicName:'platform/chess-classic',displayName:'Release test',version,sdkVersion:'^1.0.0',executionModel:model,
      playerConfig:{minPlayers:model==='singleplayer'?1:2,maxPlayers:model==='singleplayer'?1:2},leaderboardTypes:[model==='singleplayer'?singleplayerLeaderboard:'wins'],capabilities:{},sandboxPermissions:{},
      ...(model==='sync_state'?{turnConfig:{turnTimeoutSeconds:30,turnTimeoutAction:'skip'}}:{}),
      ...(model==='async'?{asyncConfig:{turnTimeoutHours:48,abandonmentAction:'forfeit'}}:{})};
    const source=`var ConsoleGame={actionSchema:{safeParse(p){return {success:true,data:p}}},default:class{
      getExecutionModel(){return ${JSON.stringify(model)}}
      getInitialState(players){return {players,n:0,marker:${JSON.stringify(version)}}}
      getPlayerView(s){return s}
      applyAction(s,a,p){return {newState:{...s,n:s.n+1},events:[]}}
      checkWinCondition(s){return s.n>=2?{ended:true,result:{winnerId:s.players[0],reason:'done',scores:{}}}:{ended:false}}
    }};`;
    const contents={'manifest.json':JSON.stringify(manifest),'client/index.html':`<html>${version}</html>`,'client/main.js':`console.log(${JSON.stringify(version)})`,
      ...(model==='singleplayer'?{}:{'server/index.js':'export default class {}','server/context.js':source})};
    const files=Object.entries(contents).map(([name,text])=>({path:name,body:Buffer.from(text),sha256:sha256(text)}));
    return service.stage({manifest,files});
  }
  return {root,storage,repo,service,stage,now:()=>now,setNow:value=>{now=value;},advance:value=>{now+=value;}};
}
