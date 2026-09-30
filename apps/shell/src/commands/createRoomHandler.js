import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { sessions, Phase } from "../session/sessionStore.js";

// Endpoint per 1.HandlerPlan.md; room creation isn't built on the server yet.
// When it is, this is also where the shell opens its socket.
export default async function createRoomHandler({ frameId, session, args, nonce, cmd }) {
  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.CREATE_ROOM,
    request: () => api.post("/api/rooms", {
      gameId: session.gameId,
      isPrivate: args.isPrivate,
      maxPlayers: args.maxPlayers,
      settings: args.settings,
    }),
  });
  if (result) {
    sessions.patch(frameId, { roomCode: result.roomCode });
    sessions.updatePhase(frameId, Phase.IN_ROOM);
  }
}
