import { replyNotImplemented } from "@console/shell-core";

// JOIN_MATCH (WebSocket, in_match — see 1.HandlerPlan.md). The server side doesn't exist yet;
// reply right away so the game isn't left waiting for its timeout.
export default function joinMatchHandler({ frameId, nonce, cmd }) {
  replyNotImplemented(frameId, cmd, nonce);
}
