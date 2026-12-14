import { Opcode } from "@parthgoyal123/console-sdk-shared";
import { getFrame } from "./frameRegistry.js";

// Everything the shell sends into a game goes through here, always to the
// frame's own origin (never "*", which would hand the message to whatever
// page the iframe has navigated to).

function post(frameId, opcode, data) {
  const frame = getFrame(frameId);
  if (!frame) {
    console.warn(`[frameMessaging] frame ${frameId} is gone; dropping message`);
    return;
  }
  try {
    frame.window.postMessage([opcode, data], frame.origin);
  } catch (err) {
    console.error("[frameMessaging] postMessage failed:", err);
  }
}

/** Answer a command. Exactly one of data / error is set. */
export function replyToFrame(frameId, { cmd, nonce, data = null, error = null }) {
  post(frameId, Opcode.FRAME, { cmd, nonce, data: error ? null : data, error });
}

/** Push an unsolicited event (READY, MATCH_STATE_UPDATE, ...). */
export function emitToFrame(frameId, evt, data) {
  post(frameId, Opcode.FRAME, { evt, data });
}

/** Tell the game the shell is closing the connection. */
export function closeFrame(frameId, reason) {
  post(frameId, Opcode.CLOSE, { reason });
}
