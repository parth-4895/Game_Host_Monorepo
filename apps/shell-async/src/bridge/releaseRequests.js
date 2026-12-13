import { getFrame, gameForRelease } from '@console/shell-core';
import { api } from '../api/clients.js';
import { ensureAsyncRelease } from './releaseBinding.js';

export async function boundAsyncResponse(frameId,request) {
  try {const response=await request;ensureAsyncRelease(frameId,response.data);return response;}
  catch(e) {
    if(e.response?.data?.code==='RELEASE_CHANGED') {
      const frame=getFrame(frameId);
      const {data:release}=await api.get(`/api/games/${encodeURIComponent(frame.gameId)}/release`);
      gameForRelease({gameId:frame.gameId},release);frame.onReleaseRequired?.(release,null);
    }
    throw e;
  }
}
export async function withAsyncMatch(frameId,matchId,operation) {
  if(!getFrame(frameId)?.releaseId)return operation();
  const {data}=await api.get(`/api/async-games/${encodeURIComponent(matchId)}`);
  ensureAsyncRelease(frameId,data);
  return boundAsyncResponse(frameId,operation());
}
