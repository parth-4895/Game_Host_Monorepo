import { ResponseSchemas, SDKErrorCode } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { sessions, Phase } from "../session/sessionStore.js";

// Endpoint per 1.HandlerPlan.md; room joining isn't built on the server yet.
// When it is, open the socket here if it isn't already (joined via invite).
export default async function joinRoomHandler({ frameId, session, args, nonce, cmd }) {
  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.JOIN_ROOM,
    request: () => api.post("/api/rooms/join", { gameId: session.gameId, roomCode: args.roomCode }),
    statusCodes: { 404: SDKErrorCode.ROOM_NOT_FOUND, 409: SDKErrorCode.ROOM_FULL },
  });
  if (result) {
    sessions.patch(frameId, { roomCode: result.roomCode });
    sessions.updatePhase(frameId, Phase.IN_ROOM);
  }
}
