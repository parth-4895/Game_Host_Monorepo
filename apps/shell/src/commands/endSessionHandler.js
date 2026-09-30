import { ResponseSchemas, SDKErrorCode, sdkError } from "@console/sdk-shared";
import { runRestCommand, replyToFrame } from "@console/shell-core";
import { gameServer } from "../api/clients.js";
import { sessions } from "../session/sessionStore.js";

const endPath = (id) => `/singleplayer/sessions/${encodeURIComponent(id)}/end`;

export default async function endSessionHandler({ frameId, session, args, nonce, cmd }) {
  if (!session.playSessionId) {
    return replyToFrame(frameId, {
      cmd, nonce,
      error: sdkError(SDKErrorCode.SESSION_NOT_FOUND, "No session in progress; call startSession first"),
    });
  }

  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.END_SESSION,
    request: () => gameServer.post(endPath(session.playSessionId), args),
    statusCodes: { 404: SDKErrorCode.SESSION_NOT_FOUND },
  });
  // On failure keep the id so the game can retry; the server-side session
  // expires on its own if it never does.
  if (result) sessions.patch(frameId, { playSessionId: null });
}

/** End a run the game walked away from. Best effort: never throws. */
export async function abandonPlaySession(playSessionId) {
  try {
    await gameServer.post(endPath(playSessionId), { completed: false });
  } catch (err) {
    console.warn("[endSession] could not close abandoned session:", err.message);
  }
}
