import { publicRelease } from "@game-portal/data/releases/releasePolicy.js";

// Production selection follows the database publication pointer. Disk ordering is irrelevant.
export class ReleaseCatalog {
  constructor(client) {this.client=client;}
  async getGame(gameId) {
    const r=await this.client.getPublished(gameId),m=r.descriptor.manifest;
    return {releaseId:r.id,release:publicRelease(r),publishedVersion:r.version,latestVersion:r.version,
      status:'ENABLED',displayName:m.displayName,executionModel:m.executionModel,
      minPlayers:m.playerConfig.minPlayers,maxPlayers:m.playerConfig.maxPlayers};
  }
  pinRelease(...args) {return this.client.pinRelease(...args);}
  releaseReference(...args) {return this.client.releaseReference(...args);}
}
