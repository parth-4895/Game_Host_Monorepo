import { AsyncCommandSchemas, FrameMessageSchema, SDKErrorCode, sdkError } from "@parthgoyal123/console-sdk-shared";
import { createMessageRouter, replyToFrame } from "@console/shell-core";
import { handleAsyncHandshake } from "./AsyncHandshakeHandler.js";
import { asyncCommandRegistry } from "../commands/index.js";
import { asyncSessions } from "../session/asyncSessions.js";

// Every command gets exactly one reply, so the game's promise never hangs.
async function handleFrame(data, frameId) {
  const message = FrameMessageSchema.safeParse(data);
  if (!message.success) return; // no usable nonce to reply to
  const { cmd, args, nonce } = message.data;
  const fail = (code, text) => replyToFrame(frameId, { cmd, nonce, error: sdkError(code, text) });

  const session = asyncSessions.get(frameId);
  if (!session?.ready) return fail(SDKErrorCode.NOT_READY, "Wait for the READY event before sending commands");

  const handler = asyncCommandRegistry[cmd];
  const schema = AsyncCommandSchemas[cmd];
  if (!handler || !schema) return fail(SDKErrorCode.UNKNOWN_COMMAND, `Unknown command ${cmd}`);

  const validation = schema.safeParse(args ?? {});
  if (!validation.success) return fail(SDKErrorCode.INVALID_SCHEMA, `Invalid arguments for ${cmd}`);

  try {
    await handler({ frameId, session, args: validation.data, nonce, cmd });
  } catch (err) {
    console.error(`[async] ${cmd} handler threw:`, err);
    fail(SDKErrorCode.SERVER_ERROR, err.message);
  }
}

export function handleAsyncClose(_data, frameId) {
  asyncSessions.remove(frameId);
}

/**
 * Origin/source checks live in shell-core's router: only the iframe window
 * and origin registered for a frameId get through.
 * @param {{ onAuthFailed?: () => void }} [hooks]
 */
export function createAsyncMessageRouter({ onAuthFailed } = {}) {
  return createMessageRouter({
    onHandshake: (data, frameId) =>
      handleAsyncHandshake(data, frameId).catch((err) => {
        if (err.response?.status === 401) onAuthFailed?.();
      }),
    onFrame: handleFrame,
    onClose: handleAsyncClose,
  });
}
