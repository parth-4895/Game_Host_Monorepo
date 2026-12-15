import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { buildGame } from "../../packages/dev-kit/src/game/buildGame.js";
import { validateArtifact } from "../../packages/dev-kit/src/game/validateArtifact.js";
import { archiveArtifact } from "../../packages/dev-kit/src/game/archive.js";
import { readArtifactZip, validateGithubSubmission, verifyGithubSubmission } from "../../packages/dev-kit/src/game/verifyGithubSubmission.js";
import { GameLoader } from "../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../apps/game-server/src/plugins/PluginValidator.js";
import { RoomRuntime } from "../../apps/game-server/src/workers/RoomRuntime.js";
import { simulateGame } from '../../packages/dev-kit/src/game/simulateGame.js';

const chess=JSON.parse(await fs.readFile(new URL("../../games/chess-classic/manifest.json",import.meta.url),"utf8"));
test("reusable build preserves identity, validates tags, and produces a verifiable immutable ZIP",async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"artifact-build-"));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,"source"),out=path.join(temp,"game-bundle");
  await fs.mkdir(path.join(source,"client"),{recursive:true});
  const {turnConfig,...base}=chess;
  const manifest={...base,executionModel:"singleplayer",playerConfig:{minPlayers:1,maxPlayers:1},leaderboardTypes:["score"]};
  await fs.writeFile(path.join(source,"manifest.json"),JSON.stringify(manifest));
  await fs.writeFile(path.join(source,"client/index.html"),"<html><body>Solo</body></html>");
  await fs.writeFile(path.join(source,"vite.config.js"),"export default {};");
  await buildGame({gameDir:source,outDir:out});
  const registration={gameId:manifest.gameId,publicName:manifest.publicName,repository:"developer/chess",allowedSubmitterIds:["123"]};
  const report=await validateArtifact({directory:out,registration,tag:"v1.0.0"});
  assert.equal(report.manifest.gameId,chess.gameId);assert.equal(report.files.some(f=>f.path.startsWith("server/")),false);
  await assert.rejects(validateArtifact({directory:out,tag:"v9.0.0"}),/tag/);
  await assert.rejects(buildGame({gameDir:source,outDir:out}),/already exists/);
  const archive=path.join(temp,"game-bundle.zip");const {sha256}=await archiveArtifact(out,report.files,archive);
  const zip=await fs.readFile(archive);assert.equal(createHash("sha256").update(zip).digest("hex"),sha256);
  const files=readArtifactZip(zip);assert.equal(files.length,report.files.length);
  const submission={gameId:manifest.gameId,publicName:manifest.publicName,version:manifest.version,releaseUrl:"https://github.com/developer/chess/releases/download/v1.0.0/game-bundle.zip",sha256};
  assert.equal((await verifyGithubSubmission({submission,registration,actorId:"123",archive})).manifest.gameId,manifest.gameId);
  assert.throws(()=>validateGithubSubmission(submission,registration,"456"),/authorized/);
  assert.throws(()=>validateGithubSubmission({...submission,releaseUrl:"https://evil.test/game-bundle.zip"},registration,"123"),/registered repository/);
  await assert.rejects(verifyGithubSubmission({submission:{...submission,sha256:"0".repeat(64)},registration,actorId:"123",archive}),/SHA-256/);
  const bad=Buffer.from(zip); // Replace a same-length path in BOTH headers with traversal.
  let at=0;while((at=bad.indexOf("manifest.json",at))!==-1){bad.write("../evilx.json",at);at+=13;}
  assert.throws(()=>readArtifactZip(bad),/Unsafe/);
  const oversized=Buffer.from(zip);const central=oversized.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));oversized.writeUInt32LE(100_000_000,central+24);
  assert.throws(()=>readArtifactZip(oversized),/oversized/);
  await fs.writeFile(path.join(out,"client/extra.js"),"changed");
  await fs.writeFile(path.join(out,"manifest.json"),JSON.stringify({...manifest,publicName:"other/game"}));
  await assert.rejects(archiveArtifact(out,report.files,path.join(temp,"changed.zip")),/changed after validation/);
});

test("the real chess bundle plays through room contexts and restores from a snapshot",async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"bundled-chess-"));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const out=path.join(temp,"bundle");
  await buildGame({gameDir:fileURLToPath(new URL("../../games/chess-classic",import.meta.url)),outDir:out});
  const report=await validateArtifact({directory:out});
  const simulated=await simulateGame({directory:out,games:1,scenario:[
    {player:0,payload:{from:'f2',to:'f3'}},{player:1,payload:{from:'e7',to:'e5'}},
    {player:0,payload:{from:'g2',to:'g4'}},{player:1,payload:{from:'d8',to:'h4'}},
  ]});
  assert.equal(simulated.runs[0].status,'ended');assert.equal(simulated.runs[0].moves,4);
  const bots=await simulateGame({directory:out,games:2,maxMoves:30,seed:42});
  assert.equal(bots.runs.length,2);
  assert.ok(bots.runs.every(run=>run.moves>0&&run.moves<=30));
  const loader=new GameLoader({getGame:async()=>({latestVersion:chess.version,versions:{[chess.version]:{manifest:report.manifest,serverEntry:"server/index.js"}}})},out,new PluginValidator());
  const first=await loader.get(chess.gameId),other=await loader.get(chess.gameId);
  t.after(()=>{first.dispose();other.dispose();});
  let room=new RoomRuntime({roomId:"one",game:first,playerIds:["a","b"]});
  const untouched=new RoomRuntime({roomId:"two",game:other,playerIds:["c","d"]});
  let seq=0,result;
  for(const [who,from,to] of [["a","f2","f3"],["b","e7","e5"]])
    result=room.applyAction(who,{sequence:++seq,actionId:String(seq),payload:{from,to}});
  const snapshot=room.toSnapshot();first.dispose();
  const restored=await loader.get(chess.gameId,snapshot.version);t.after(()=>restored.dispose());
  room=new RoomRuntime({roomId:"one",game:restored,snapshot});
  for(const [who,from,to] of [["a","g2","g4"],["b","d8","h4"]])
    result=room.applyAction(who,{sequence:++seq,actionId:String(seq),payload:{from,to}});
  assert.equal(result.win.ended,true);assert.equal(result.win.result.winnerId,"b");
  assert.equal(untouched.state.history.length,0);
});

test("CLI --help succeeds, bundle cleans up on bad tag, and buildGame supports vite.config.mjs",async t=>{
  const help=spawnSync(process.execPath,["packages/dev-kit/src/cli.js","--help"],{encoding:"utf8",windowsHide:true});
  assert.equal(help.status,0,help.stderr);
  assert.match(help.stdout,/console-game dev/);

  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"artifact-mjs-"));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,"source"),outBad=path.join(temp,"bad-out"),outGood=path.join(temp,"good-out");
  await fs.mkdir(path.join(source,"client"),{recursive:true});
  const {turnConfig,...base}=chess;
  const manifest={...base,executionModel:"singleplayer",playerConfig:{minPlayers:1,maxPlayers:1},leaderboardTypes:["score"]};
  await fs.writeFile(path.join(source,"manifest.json"),JSON.stringify(manifest));
  await fs.writeFile(path.join(source,"client/index.html"),"<html><body>MJS</body></html>");
  await fs.writeFile(path.join(source,"vite.config.mjs"),"export default {};");

  const bad=spawnSync(process.execPath,["packages/dev-kit/src/cli.js","bundle",source,"--out",outBad,"--tag","v9.9.9"],{encoding:"utf8",windowsHide:true});
  assert.notEqual(bad.status,0);
  await assert.rejects(fs.lstat(outBad),{code:"ENOENT"});

  const good=spawnSync(process.execPath,["packages/dev-kit/src/cli.js","bundle",source,"--out",outGood,"--tag","v1.0.0"],{encoding:"utf8",windowsHide:true});
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).manifest.version,"1.0.0");
});
