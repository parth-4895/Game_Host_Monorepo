import os from "node:os";
import path from "node:path";
import { internalReleaseClient } from "@game-portal/data/releases/InternalReleaseClient.js";
import { createArtifactStorage } from "@game-portal/data/releases/storageConfig.js";
import { VerifiedPluginCache } from "./VerifiedPluginCache.js";

export function releaseWorkerDeps(config=process.env) {
  const releaseClient=internalReleaseClient(config);
  if(!releaseClient) {
    if(config.NODE_ENV?.toUpperCase()==='PRODUCTION')throw new Error("Production workers require RELEASE_API_URL and pinned releases");
    return {};
  }
  return {releaseClient,pluginCache:new VerifiedPluginCache({storage:createArtifactStorage({...config,
    ARTIFACT_STORAGE:config.ARTIFACT_STORAGE??(config.NODE_ENV?.toUpperCase()==='PRODUCTION'?'r2':'local')}),
    directory:config.PLUGIN_CACHE_DIR||path.join(os.tmpdir(),'game-plugins')})};
}
