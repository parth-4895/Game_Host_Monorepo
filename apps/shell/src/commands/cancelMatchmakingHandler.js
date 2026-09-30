import { ResponseSchemas, SDKErrorCode, sdkError } from "@console/sdk-shared";
import { runRestCommand, replyToFrame } from "@console/shell-core";
import { api } from "../api/clients.js";
import { sessions } from "../session/sessionStore.js";

// Endpoint per 1.HandlerPlan.md; matchmaking isn't built on the server yet.
// Open question from the plan: whether to close the socket here if no room
// was joined. Decide when matchmaking and the socket are wired up.
export default async function cancelMatchmakingHandler({ frameId, session, nonce, cmd }) {
  if (!session.ticketId) {
    return replyToFrame(frameId, {
      cmd, nonce,
      error: sdkError(SDKErrorCode.NOT_READY, "Not currently matchmaking"),
    });
  }
  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.CANCEL_MATCHMAKING,
    request: () => api.post("/api/matchmaking/cancel", { ticketId: session.ticketId }),
  });
  if (result) sessions.patch(frameId, { ticketId: null });
}
