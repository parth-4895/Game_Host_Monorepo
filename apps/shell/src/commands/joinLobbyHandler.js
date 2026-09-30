import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { sessions, Phase } from "../session/sessionStore.js";

// Endpoint per 1.HandlerPlan.md; the API doesn't serve lobbies yet.
export default async function joinLobbyHandler({ frameId, session, nonce, cmd }) {
  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.JOIN_LOBBY,
    request: () => api.post("/api/lobbies/join", { gameId: session.gameId }),
  });
  if (result) sessions.updatePhase(frameId, Phase.LOBBY);
}
