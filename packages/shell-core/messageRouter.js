import { Opcode } from "@parthgoyal123/console-sdk-shared";
import { isFromFrame } from "./frameRegistry.js";

/**
 * Listens for [opcode, data] messages from game iframes and hands the ones
 * that pass the frame check to the shell's handlers. Anything else is dropped
 * silently: an unknown sender gets no signal that it reached us.
 *
 * @param {{ onHandshake, onFrame, onClose }} handlers  each (data, frameId)
 * @returns {{ start(): void, stop(): void }}
 */
export function createMessageRouter({ onHandshake, onFrame, onClose }) {
  const handle = (event) => {
    const payload = event.data;
    if (!Array.isArray(payload) || payload.length !== 2) return;

    const [opcode, data] = payload;
    const frameId = data?.frameId;
    if (typeof frameId !== "string" || !isFromFrame(event, frameId)) return;

    const run = (fn) =>
      Promise.resolve(fn?.(data, frameId)).catch((err) =>
        console.error(`[messageRouter] handler for opcode ${opcode} failed:`, err),
      );

    switch (opcode) {
      case Opcode.HANDSHAKE:
        run(onHandshake);
        break;
      case Opcode.FRAME:
        run(onFrame);
        break;
      case Opcode.CLOSE:
        run(onClose);
        break;
      default:
        break;
    }
  };

  return {
    start: () => window.addEventListener("message", handle),
    stop: () => window.removeEventListener("message", handle),
  };
}
