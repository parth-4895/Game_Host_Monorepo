import path from "node:path";
import { LocalArtifactStorage } from "./LocalArtifactStorage.js";
import { R2ArtifactStorage } from "./R2ArtifactStorage.js";

export function createArtifactStorage(config=process.env) {
  const provider=config.ARTIFACT_STORAGE||(config.NODE_ENV?.toUpperCase()==='PRODUCTION'?'r2':'local');
  if(provider==='r2') {
    for(const name of ['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_PUBLIC_BUCKET','R2_PRIVATE_BUCKET','GAME_ASSETS_BASE_URL'])
      if(!config[name])throw new Error(`Missing ${name}`);
    return new R2ArtifactStorage({accountId:config.R2_ACCOUNT_ID,accessKeyId:config.R2_ACCESS_KEY_ID,secretAccessKey:config.R2_SECRET_ACCESS_KEY,
      publicBucket:config.R2_PUBLIC_BUCKET,privateBucket:config.R2_PRIVATE_BUCKET,publicBaseUrl:config.GAME_ASSETS_BASE_URL});
  }
  if(provider!=='local') throw new Error("Unknown artifact storage provider");
  return new LocalArtifactStorage({root:config.ARTIFACT_LOCAL_ROOT||path.resolve('.artifacts'),publicBaseUrl:config.GAME_ASSETS_BASE_URL||'http://127.0.0.1:4309'});
}
