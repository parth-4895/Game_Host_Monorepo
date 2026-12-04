import '../packages/config/env.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { PostgresReleaseRepository } from '../packages/data/releases/PostgresReleaseRepository.js';
import { ReleaseService } from '../packages/data/releases/ReleaseService.js';
import { createArtifactStorage } from '../packages/data/releases/storageConfig.js';
import { validateArtifact } from '../packages/dev-kit/src/game/validateArtifact.js';
import { readArtifactZip } from '../packages/dev-kit/src/game/verifyGithubSubmission.js';
import { sha256 } from '../packages/data/releases/artifactKeys.js';

const {positionals,values}=parseArgs({allowPositionals:true,options:{watch:{type:'boolean'},'interval-ms':{type:'string'},emergency:{type:'boolean'}}});
const [command,input,extra,...rest]=positionals;
if(!['stage','publish','disable','protect','unprotect','collect','deprecate','inspect','backfill-async'].includes(command))throw new Error('Usage: releases.mjs stage <artifact-dir> [bundle.zip] | publish|disable|protect|unprotect|inspect|backfill-async <releaseId> | collect [--watch] | deprecate <sdkMajor> <effectiveISODate> <reason...> [--emergency]');
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required; no resources were changed');
const require=createRequire(new URL('../packages/data/package.json',import.meta.url));
const {Pool}=require('pg');
const pool=new Pool({connectionString:process.env.DATABASE_URL});
const repo=new PostgresReleaseRepository(pool);
const service=new ReleaseService({repo,storage:createArtifactStorage()});
try {
  let result;
  if(command==='stage') {
    const report=await validateArtifact({directory:input});
    const files=await Promise.all(report.files.map(async f=>({...f,body:await fs.readFile(path.join(input,f.path))})));
    const bundle=extra?await fs.readFile(extra):null;
    if(bundle) {
      const archived=readArtifactZip(bundle);
      if(archived.length!==files.length || archived.some(f=>!files.some(source=>source.path===f.path&&source.sha256===sha256(f.data))))throw new Error('Archive differs from the staged client/plugin release');
    }
    result=await service.stage({manifest:report.manifest,files,bundle});
  } else if(command==='publish')result=await service.publish(input);
  else if(command==='disable')result=await service.disable(input);
  else if(command==='protect'||command==='unprotect')result=await service.setRollback(input,command==='protect');
  else if(command==='inspect')result=await repo.get(input);
  else if(command==='deprecate')result=await service.announceDeprecation({sdkMajor:Number(input),effectiveAt:Date.parse(extra),reason:rest.join(' '),emergency:values.emergency??false});
  else if(command==='backfill-async') {
    const r=await service.getPinned(input);
    result=await repo.transaction(async tx=>{
      const locked=await tx.get(r.id,true);if(locked.artifactStatus!=='available')throw new Error('Release artifacts unavailable');
      const {rowCount}=await tx.db.query(`UPDATE async_matches SET release_id=$1 WHERE release_id IS NULL AND game_id=$2 AND game_version=$3`,[r.id,r.gameId,r.version]);
      return {updated:rowCount};
    });
  } else {
    if(values.watch) {
      const interval=Number(values['interval-ms']??86400000);
      if(!Number.isFinite(interval)||interval<60000)throw new Error('Collection interval must be at least 60000 ms');
      let stopped=false;process.once('SIGINT',()=>{stopped=true;});process.once('SIGTERM',()=>{stopped=true;});
      while(!stopped) {
        console.log(JSON.stringify(await service.collect()));
        // Wake at least once a second for graceful shutdown; no overlapping sweeps.
        const until=Date.now()+interval;
        while(!stopped&&Date.now()<until)await new Promise(r=>setTimeout(r,Math.min(1000,until-Date.now())));
      }
    } else result=await service.collect();
  }
  if(result)console.log(JSON.stringify(result,null,2));
} finally {await pool.end();}
