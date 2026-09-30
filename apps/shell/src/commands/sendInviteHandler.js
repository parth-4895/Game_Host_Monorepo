import { ResponseSchemas, SDKErrorCode, sdkError } from "@console/sdk-shared";
import { runRestCommand, replyToFrame } from "@console/shell-core";
import { api } from "../api/clients.js";

// Invites a friend into the player's current room (POST /api/invites/room).
export default function sendInviteHandler({ frameId, session, args, nonce, cmd }) {
  if (!session.roomCode) {
    return replyToFrame(frameId, {
      cmd, nonce,
      error: sdkError(SDKErrorCode.PLAYER_NOT_IN_ROOM, "Join or create a room before inviting"),
    });
  }
  return runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.SEND_INVITE,
    request: () => api.post("/api/invites/room", {
      targetUserId: args.friendUserId,
      roomCode: session.roomCode,
    }),
    toResponse: ({ invite }) => ({ success: true, inviteId: invite?.id }),
    statusCodes: { 404: SDKErrorCode.ROOM_NOT_FOUND, 403: SDKErrorCode.PLAYER_NOT_IN_ROOM },
  });
}
