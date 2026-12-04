// Test/local release control plane. The dev kit does not instantiate this repository.
export class MemoryReleaseRepository {
  constructor(registrations=[],shared=null,transactional=false) {
    this.shared=shared??{games:new Map(registrations.map(g=>[g.gameId,structuredClone(g)])),releases:new Map(),references:new Map(),notices:new Map(),activeAsync:new Set(),tail:Promise.resolve()};
    this.transactional=transactional;
  }
  async transaction(fn) {
    let unlock; const previous=this.shared.tail;this.shared.tail=new Promise(r=>{unlock=r;});await previous;
    const backup=structuredClone({games:this.shared.games,releases:this.shared.releases,references:this.shared.references,notices:this.shared.notices});
    try{return await fn(new MemoryReleaseRepository([],this.shared,true));}
    catch(e){Object.assign(this.shared,backup);throw e;}finally{unlock();}
  }
  async registration(id) {return structuredClone(this.shared.games.get(id)??null);}
  async insert(r) {
    if([...this.shared.releases.values()].some(x=>x.gameId===r.gameId&&x.version===r.version)) throw new Error("Immutable release version exists");
    const saved={...structuredClone(r),artifactStatus:'available',disabledAt:null,publishedAt:null,supersededAt:null,rollbackProtected:false};
    this.shared.releases.set(r.id,saved);return structuredClone(saved);
  }
  async get(id) {return structuredClone(this.shared.releases.get(id)??null);}
  async version(gameId,version) {return structuredClone([...this.shared.releases.values()].find(r=>r.gameId===gameId&&r.version===version)??null);}
  async published(gameId) {const game=this.shared.games.get(gameId);return game&&!game.disabledAt?this.get(game.publishedReleaseId):null;}
  async patch(id,values) {
    if(Object.keys(values).some(k=>!['artifactStatus','disabledAt','publishedAt','supersededAt','rollbackProtected','artifactsDeletedAt'].includes(k)))throw new Error("Release metadata is immutable");
    Object.assign(this.shared.releases.get(id),structuredClone(values));return this.get(id);
  }
  async point(gameId,id) {this.shared.games.get(gameId).publishedReleaseId=id;}
  async reference(kind,id,releaseId,expiresAt=null) {
    const key=`${kind}:${id}`,old=this.shared.references.get(key);
    if(old&&old.releaseId!==releaseId)throw new Error("Reference is already pinned to a different release");
    this.shared.references.set(key,{releaseId,expiresAt});
  }
  async unreference(kind,id) {this.shared.references.delete(`${kind}:${id}`);}
  async protection(r,now) {return {published:[...this.shared.games.values()].some(g=>g.publishedReleaseId===r.id),
    references:[...this.shared.references.values()].some(ref=>ref.releaseId===r.id&&(ref.expiresAt===null||ref.expiresAt>now)),activeAsync:this.shared.activeAsync.has(r.id)};}
  async candidates(limit=100,after=null) {return structuredClone([...this.shared.releases.values()].filter(r=>r.artifactStatus!=='deleted'&&r.supersededAt!==null&&
    (!after||r.supersededAt>after.supersededAt||(r.supersededAt===after.supersededAt&&r.id>after.id)))
    .sort((a,b)=>a.supersededAt-b.supersededAt||a.id.localeCompare(b.id)).slice(0,limit));}
  async notice(major) {return structuredClone(this.shared.notices.get(major)??null);}
  async listNotices() {return structuredClone([...this.shared.notices.values()]);}
  async addNotice(n) {if(this.shared.notices.has(n.sdkMajor))throw new Error("Notice already announced");this.shared.notices.set(n.sdkMajor,structuredClone(n));}
}
