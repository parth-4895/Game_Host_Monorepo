import { CommandSchemas, PlatformEvent, PlayerProfileSchema, SDK_VERSION } from "@console/sdk-shared";
import { getFrame, emitToFrame, checkSdkVersion } from "@console/shell-core";
import { sessions } from "../session/sessionStore.js";
import { api } from "../api/clients.js";
import { emitShellEvent } from "../shellEvents.js";

// The message router has already checked that this came from the iframe we
// launched for frameId. Here: validate the payload, open the session, load
// the player, and send READY — the game may not send commands before that.
export const handleHandshake = async (data, frameId) => {
  const parsed = CommandSchemas.HANDSHAKE.safeParse(data);
  if (!parsed.success) {
    console.error("[handshake] invalid payload:", parsed.error.issues);
    return;
  }
  const { clientId, roomCode, sdkVersion } = parsed.data;

  // A game may only act as itself: the clientId must be the game we loaded
  // into this frame, or it could post scores to another game's leaderboard.
  const frame = getFrame(frameId);
  if (clientId !== frame.gameId) {
    console.error(`[handshake] frame ${frameId} claims game ${clientId} but hosts ${frame.gameId}`);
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
  if (version.code) {
    console.warn(`[handshake] game ${clientId} uses deprecated SDK ${sdkVersion}`);
  }

  // The iframe reloaded (same window, same frameId): start over cleanly.
  if (sessions.has(frameId)) sessions.remove(frameId);
  sessions.set(frameId, { gameId: clientId, roomCode: roomCode || null });

  let player;
  try {
    const { data: profile } = await api.get("/api/users/getUser");
    const result = PlayerProfileSchema.safeParse(profile);
    if (!result.success) throw new Error("Unexpected profile shape from /api/users/getUser");
    player = result.data;
  } catch (err) {
    const status = err.response?.status ?? 0;
    console.error("[handshake] could not load the player profile:", err.message);
    emitShellEvent("AUTH_FAILED", { frameId, status });
    emitToFrame(frameId, PlatformEvent.DISCONNECTED, {
      code: status,
      reason: status === 401 ? "Not signed in" : "Could not load the player profile",
      canReconnect: false,
    });
    return;
  }

  // The frame may have closed while the profile was loading.
  if (!sessions.has(frameId)) return;
  sessions.patch(frameId, { userId: player.userId, ready: true });

  emitToFrame(frameId, PlatformEvent.READY, {
    sessionId: frameId,
    player,
    serverTime: Date.now(),
    sdkVersion: SDK_VERSION,
  });
  emitShellEvent("FRAME_READY", { frameId, player });
};
