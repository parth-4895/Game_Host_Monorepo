import { replyNotImplemented } from "@console/shell-core";

// PURCHASE_ITEM (WebSocket, in_match — see 1.HandlerPlan.md). The server side doesn't exist yet;
// reply right away so the game isn't left waiting for its timeout.
export default function purchaseItemHandler({ frameId, nonce, cmd }) {
  replyNotImplemented(frameId, cmd, nonce);
}
