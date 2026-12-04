import { getFrame, gameForRelease } from '@console/shell-core';

export function ensureAsyncRelease(frameId,match) {
  const frame=getFrame(frameId);
  if(!frame?.releaseId)return match;
  if(!match.release || match.gameId!==frame.gameId)throw new Error('Match release is unavailable');
  if(match.release.releaseId!==frame.releaseId) {
    // Validates the descriptor and origin before changing any iframe.
    gameForRelease({gameId:frame.gameId},match.release);
    frame.onReleaseRequired?.(match.release,match.matchId);
    throw new Error('Loading the matching async client');
  }
  return match;
}
