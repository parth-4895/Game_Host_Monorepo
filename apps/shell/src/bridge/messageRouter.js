import { createMessageRouter } from "@console/shell-core";
import { handleHandshake } from "./handleHandshake.js";
import { handleFrame } from "./handleFrame.js";
import { handleClose } from "./handleClose.js";

// Origin/source checks live in shell-core: a message is only handled if it
// comes from the iframe window and origin registered for its frameId.
const router = createMessageRouter({
  onHandshake: handleHandshake,
  onFrame: handleFrame,
  onClose: handleClose,
});

export default {
  startListening: router.start,
  stopListening: router.stop,
};
