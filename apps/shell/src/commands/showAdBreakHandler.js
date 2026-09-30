import { replyNotImplemented } from "@console/shell-core";

// SHOW_AD_BREAK (REST, ads service — see 1.HandlerPlan.md). The server side doesn't exist yet;
// reply right away so the game isn't left waiting for its timeout.
export default function showAdBreakHandler({ frameId, nonce, cmd }) {
  replyNotImplemented(frameId, cmd, nonce);
}
