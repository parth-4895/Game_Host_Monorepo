import {
  AsyncCommandSchemas,
  AsyncEvent,
  PlatformEvent,
  PlayerProfileSchema,
  SDK_VERSION,
} from "@parthgoyal123/console-sdk-shared";
import { getFrame, emitToFrame, checkSdkVersion } from "@console/shell-core";
import { asyncSessions } from "../session/asyncSessions.js";
import { api } from "../api/clients.js";
import { ensureAsyncRelease } from './releaseBinding.js';
import { watchMatch } from '../session/matchWatcher.js';
import { AsyncGameStateSchema } from '@parthgoyal123/console-sdk-shared';

// Same contract as the realtime shell: the router has verified the sender is
// the iframe we launched; validate, open the session, load the player, READY.
// Rejects with the HTTP error when the profile can't be loaded.
export async function handleAsyncHandshake(data, frameId) {
  const parsed = AsyncCommandSchemas.HANDSHAKE.safeParse(data);
  if (!parsed.success) {
    console.error("[async handshake] invalid payload:", parsed.error.issues);
    return;
  }
  const { clientId, sdkVersion } = parsed.data;

  const frame = getFrame(frameId);
  if (clientId !== frame.gameId) {
    console.error(`[async handshake] frame ${frameId} claims game ${clientId} but hosts ${frame.gameId}`);
    return;
  }

  const version = checkSdkVersion(sdkVersion);
  if (!version.ok) {
    emitToFrame(frameId, PlatformEvent.DISCONNECTED, {
      code: 426,
      reason: `SDK ${sdkVersion} is not supported; this shell speaks ${SDK_VERSION}`,
      canReconnect: false,
    });
    return;
  }

  asyncSessions.set(frameId, { gameId: clientId, releaseId:frame.releaseId });

  try {
    const { data: profile } = await api.get("/api/users/getUser");
    const player = PlayerProfileSchema.parse(profile);
    if (!asyncSessions.get(frameId)) return; // frame closed meanwhile
    asyncSessions.patch(frameId, { userId: player.userId, ready: true });
    emitToFrame(frameId, AsyncEvent.READY, { player, serverTime: Date.now(), sdkVersion: SDK_VERSION });
    if(frame.resumeMatchId) {
      const {data}=await api.get(`/api/async-games/${encodeURIComponent(frame.resumeMatchId)}`);
      ensureAsyncRelease(frameId,data);
      const state=AsyncGameStateSchema.parse(data);watchMatch(frameId,state);
      emitToFrame(frameId,AsyncEvent.GAME_STATE_UPDATE,state);
    }
  } catch (err) {
    const status = err.response?.status ?? 0;
    console.error("[async handshake] could not load the player profile:", err.message);
    emitToFrame(frameId, PlatformEvent.DISCONNECTED, {
      code: status,
      reason: status === 401 ? "Not signed in" : "Could not load the player profile",
      canReconnect: false,
    });
    throw err;
  }
}
