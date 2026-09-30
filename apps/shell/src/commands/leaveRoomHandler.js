import { replyNotImplemented } from "@console/shell-core";

// LEAVE_ROOM (WebSocket, in_room — see 1.HandlerPlan.md). The server side doesn't exist yet;
// reply right away so the game isn't left waiting for its timeout.
export default function leaveRoomHandler({ frameId, nonce, cmd }) {
  replyNotImplemented(frameId, cmd, nonce);
}
