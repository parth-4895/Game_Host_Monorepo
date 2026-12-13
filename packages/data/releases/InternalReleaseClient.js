export class InternalReleaseClient {
  constructor({baseUrl,token,fetch:fetchImpl=fetch}) {
    if(!baseUrl||!token)throw new Error("Internal release API URL/token required");
    this.baseUrl=baseUrl.replace(/\/$/,'');this.token=token;this.fetch=fetchImpl;
  }
  async call(path,body) {
    const response=await this.fetch(`${this.baseUrl}/internal/releases${path}`,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:`Bearer ${this.token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
    if(!response.ok) {const e=new Error(`Release API refused request (${response.status})`);e.code=(await response.json().catch(()=>({}))).code??'RELEASE_UNAVAILABLE';throw e;}
    return response.json();
  }
  getPublished(id) {return this.call(`/published/${encodeURIComponent(id)}`);}
  getPinned(id) {return this.call(`/pinned/${encodeURIComponent(id)}`);}
  getVersion(gameId,version) {return this.call(`/version/${encodeURIComponent(gameId)}/${encodeURIComponent(version)}`);}
  pinRelease(id,kind,referenceId,expiresAt=null) {return this.call('/pin',{id,kind,referenceId,expiresAt});}
  releaseReference(kind,id) {return this.call('/unpin',{kind,id});}
}
export function internalReleaseClient(config=process.env) {
  return config.RELEASE_API_URL ? new InternalReleaseClient({baseUrl:config.RELEASE_API_URL,token:config.RELEASE_INTERNAL_TOKEN}):null;
}
