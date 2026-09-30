import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";

// Endpoint per 1.HandlerPlan.md; the API doesn't serve lobbies yet.
export default function getLobbyStateHandler({ frameId, session, nonce, cmd }) {
  return runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.GET_LOBBY_STATE,
    request: () => api.get(`/api/lobbies/${encodeURIComponent(session.gameId)}/state`),
  });
}
