import { randomUUID } from "node:crypto";
import { manifestSchema, PLUGIN_SDK_VERSION } from "game-plugin-sdk/ManifestSchema.js";
import { sha256, verifyBytes, safeKey, mimeType } from "./artifactKeys.js";
import { deletionBlock, publicRelease, validateDeprecation } from "./releasePolicy.js";

export class ReleaseError extends Error {
  constructor(code,message,status=409) {super(message);this.name="ReleaseError";this.code=code;this.status=status;}
}
export class ReleaseService {
  constructor({repo,storage,now=()=>Date.now()}) {this.repo=repo;this.storage=storage;this.now=now;}
  async #usable(r,{pinned=false}={}) {
    if(!r || r.artifactStatus!=="available") throw new ReleaseError("RELEASE_UNAVAILABLE","Release artifacts are unavailable",404);
    const registration=await this.repo.registration(r.gameId);
    if(r.disabledAt || registration?.disabledAt) throw new ReleaseError("RELEASE_DISABLED","Release has been disabled",403);
    const major=Number(r.descriptor.contractVersion.split('.')[0]);
    const notice=await this.repo.notice(major);
    if(notice && this.now()>=notice.effectiveAt && (!pinned || notice.emergency)) throw new ReleaseError("SDK_RETIRED","This SDK contract has been retired",422);
    return {...r,trustLevel:registration?.trustLevel??'sandboxed'};
  }
  getPublished(gameId) {return this.repo.published(gameId).then(r=>this.#usable(r));}
  getPinned(id) {return this.repo.get(id).then(r=>this.#usable(r,{pinned:true}));}
  async getVersion(gameId,version) {return this.#usable(await this.repo.version(gameId,version),{pinned:true});}
  async publicPublished(gameId) {return publicRelease(await this.getPublished(gameId));}
  async publicPinned(id) {return publicRelease(await this.getPinned(id));}

  // Only reviewed author artifacts reach this privileged method. No scripts/builds execute.
  async stage({manifest:raw,files,bundle}) {
    const manifest=manifestSchema.parse(raw);
    if(manifest.executionModel==='sync_tick') throw new ReleaseError("TICK_DEFERRED","Hosted third-party tick releases are deferred");
    const registration=await this.repo.registration(manifest.gameId);
    if(!registration || registration.publicName!==manifest.publicName) throw new ReleaseError("REGISTRATION_MISMATCH","Register the UUID/public name before staging",403);
    const gameType=['sync_state','sync_tick'].includes(manifest.executionModel)?'multiplayer':manifest.executionModel;
    if(registration.gameType && registration.gameType!==gameType)throw new ReleaseError('GAME_TYPE_MISMATCH','Release execution model conflicts with the registered game type');
    const ordered=[...files].sort((a,b)=>a.path.localeCompare(b.path,'en'));
    if(!ordered.length || ordered.length>2000 || new Set(ordered.map(f=>f.path.toLowerCase())).size!==ordered.length) throw new Error("Invalid release file list");
    let total=0;
    for(const f of ordered) {
      if(!Buffer.isBuffer(f.body))throw new Error('Release files must be byte buffers');
      safeKey(f.path); total+=f.body.length;
      if(f.body.length>20*1024*1024 || total>50*1024*1024 ||
        !(f.path==='manifest.json' || ['server/index.js','server/context.js'].includes(f.path) || /^client\/.+\.(html|js|css|json|png|jpg|jpeg|webp|svg|woff2|mp3|ogg|wasm|ico)$/.test(f.path))) throw new Error("Invalid release file or size budget");
      verifyBytes(f.body,f.sha256);
    }
    const entry=ordered.find(f=>f.path==='client/index.html'),plugin=ordered.find(f=>f.path==='server/context.js');
    const manifestFile=ordered.find(f=>f.path==='manifest.json');
    if(!entry || !manifestFile || JSON.stringify(manifestSchema.parse(JSON.parse(manifestFile.body)))!==JSON.stringify(manifest) ||
      (manifest.executionModel!=='singleplayer')!==Boolean(plugin) ||
      (manifest.executionModel!=='singleplayer')!==ordered.some(f=>f.path==='server/index.js')) throw new Error("Release layout/manifest mismatch");
    const releaseHash=sha256(JSON.stringify({manifest,files:ordered.map(f=>({path:f.path,sha256:f.sha256,size:f.body.length}))}));
    const existing=await this.repo.version(manifest.gameId,manifest.version);
    if(existing) {
      if(existing.releaseHash!==releaseHash || existing.artifactStatus!=='available') throw new ReleaseError("IMMUTABLE_VERSION","Use a new version for changed or deleted artifacts");
      return existing;
    }
    const prefix=`${manifest.gameId}/${manifest.version}/${releaseHash}`;
    const objects=[];
    for(const f of ordered) {
      const object={visibility:f.path.startsWith('client/')?'public':'private',key:`${prefix}/${f.path}`,sha256:f.sha256,bytes:f.body.length};
      await this.storage.put({...object,body:f.body,contentType:mimeType(f.path)});objects.push(object);
    }
    let archive=null;
    if(bundle) {
      archive={visibility:'private',key:`${prefix}/bundle.zip`,sha256:sha256(bundle),bytes:bundle.length};
      await this.storage.put({...archive,body:bundle,contentType:'application/zip'});objects.push(archive);
    }
    const descriptor={descriptorVersion:1,manifest,contractVersion:PLUGIN_SDK_VERSION,
      client:{entryUrl:this.storage.publicUrl(`${prefix}/client/index.html`),sha256:entry.sha256},
      plugin:plugin?{key:`${prefix}/server/context.js`,sha256:plugin.sha256}:null,archive,objects};
    return this.repo.insert({id:randomUUID(),gameId:manifest.gameId,version:manifest.version,releaseHash,descriptor,createdAt:this.now()});
  }
  async publish(id) {
    const candidate=await this.#usable(await this.repo.get(id));
    if(candidate.descriptor.plugin && candidate.trustLevel!=='trusted')throw new ReleaseError('SANDBOX_REQUIRED','Production isolation backend required',403);
    return this.repo.transaction(async tx=>{
      const game=await tx.registration(candidate.gameId,true), r=await tx.get(id,true);
      if(r.artifactStatus!=='available' || r.disabledAt) throw new ReleaseError("RELEASE_UNAVAILABLE","Cannot publish this release");
      if(game.publishedReleaseId===id) return r;
      if(game.publishedReleaseId) {await tx.get(game.publishedReleaseId,true);await tx.patch(game.publishedReleaseId,{supersededAt:this.now()});}
      await tx.point(r.gameId,id);
      return tx.patch(id,{publishedAt:r.publishedAt??this.now(),supersededAt:null});
    });
  }
  async pinRelease(id,kind,referenceId,expiresAt=null) {
    if(!['room','async','singleplayer'].includes(kind) || !referenceId || (kind!=='singleplayer'&&expiresAt!==null)) throw new Error("Invalid release reference");
    await this.getPinned(id);
    return this.repo.transaction(async tx=>{
      const r=await tx.get(id,true);
      if(!r || r.artifactStatus!=='available' || r.disabledAt) throw new ReleaseError("RELEASE_UNAVAILABLE","Cannot pin unavailable release");
      await tx.reference(kind,referenceId,id,expiresAt);return r;
    });
  }
  async pinPublished(gameId,kind,referenceId,{expectedReleaseId,expiresAt=null}={}) {
    const r=await this.getPublished(gameId);
    if(expectedReleaseId && r.id!==expectedReleaseId) throw new ReleaseError("RELEASE_CHANGED","Reload the published game client");
    return this.pinRelease(r.id,kind,referenceId,expiresAt);
  }
  releaseReference(kind,id) {return this.repo.unreference(kind,id);}
  async setRollback(id,protectedValue) {if(typeof protectedValue!=='boolean')throw new Error('Rollback protection must be boolean');return this.repo.transaction(async tx=>{
    const r=await tx.get(id,true);if(r.artifactStatus!=='available') throw new ReleaseError("RELEASE_UNAVAILABLE","Artifacts are being deleted");
    return tx.patch(id,{rollbackProtected:Boolean(protectedValue)});
  });}
  disable(id) {return this.repo.transaction(async tx=>{await tx.get(id,true);return tx.patch(id,{disabledAt:this.now()});});}
  async announceDeprecation(input) {const now=this.now();const notice=validateDeprecation({...input,announcedAt:now},now);await this.repo.addNotice(notice);return notice;}
  listDeprecations() {return this.repo.listNotices();}
  async collect({limit=100}={}) {
    const deleted=[],blocked=[];
    if(!Number.isInteger(limit)||limit<1||limit>1000)throw new Error('Collection limit must be 1 to 1000');
    let after=null;
    while(deleted.length<limit) {
      const page=await this.repo.candidates(100,after);
      if(!page.length)break;
      for(const candidate of page) {
        after={supersededAt:candidate.supersededAt,id:candidate.id};
        const claim=await this.repo.transaction(async tx=>{
          const r=await tx.get(candidate.id,true);
          if(r.artifactStatus==='deleted')return {reason:'already-deleted'};
          const reason=deletionBlock(r,{now:this.now(),...await tx.protection(r,this.now())});
          if(reason) return {reason};
          return {release:await tx.patch(r.id,{artifactStatus:'deleting'})};
        });
        if(claim.reason) {blocked.push({releaseId:candidate.id,reason:claim.reason});continue;}
        // Persist 'deleting' BEFORE IO. Partial failure stays unavailable and is retryable.
        for(const object of claim.release.descriptor.objects) await this.storage.delete(object);
        await this.repo.transaction(async tx=>{await tx.get(candidate.id,true);await tx.patch(candidate.id,{artifactStatus:'deleted',artifactsDeletedAt:this.now()});});
        deleted.push(candidate.id);
        if(deleted.length>=limit)break;
      }
    }
    return {deleted,blocked};
  }
}
