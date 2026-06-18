import { ALLOWED_ORIGINS, Opcode } from "@console/shared/constants";
import { handleHandshake } from "./handleHandshake";
import { handleFrame } from "./handleFrame";
import { handleClose } from "./handleClose";

const handleIncomingMessage = (event) => {
  // 1. Origin check — hard drop, no logging
  if (!ALLOWED_ORIGINS.has(event.origin)) return;

  // 2. Source check — drop if no reply target
  if (!event.source) return;

  // 3. Format check — strict [opcode, data] array
  const payload = event.data;
  if (!Array.isArray(payload) || payload.length !== 2) return;

  const [opcode, data] = payload;

  switch (opcode) {
    case Opcode.HANDSHAKE:
      handleHandshake(data, event.source, event.origin);
      break;
    case Opcode.FRAME:
      handleFrame(data, event.source, event.origin);
      break;
    case Opcode.CLOSE:
      handleClose(data, event.source);
      break;
    default:
      // unknown opcode — drop silently in production
      break;
  }
};

export default {
  startListening: () => {
    window.addEventListener("message", handleIncomingMessage);
  },
  stopListening: () => {
    window.removeEventListener("message", handleIncomingMessage);
  },
};