import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { sessions, Phase } from "../session/sessionStore.js";

// Endpoint per 1.HandlerPlan.md; matchmaking isn't built on the server yet.
// When it is, a successful ticket is also where the shell opens its socket
// (the server pushes ROOM_JOINED over it once a room is found).
export default async function startMatchmakingHandler({ frameId, session, args, nonce, cmd }) {
  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.START_MATCHMAKING,
    request: () => api.post("/api/matchmaking/join", {
      gameId: session.gameId,
      criteria: args.criteria ?? null,
    }),
  });
  if (result) {
    sessions.patch(frameId, { ticketId: result.ticketId });
    sessions.updatePhase(frameId, Phase.LOBBY);
  }
}
