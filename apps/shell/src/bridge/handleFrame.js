import { CommandSchemas, FrameMessageSchema, SDKErrorCode, sdkError } from "@console/sdk-shared";
import { replyToFrame } from "@console/shell-core";
import { commandRegistry } from "../commands/index.js";
import { sessions } from "../session/sessionStore.js";

// Every command gets exactly one reply, error or not, so the game's promise
// settles immediately instead of waiting out its timeout.
export const handleFrame = async (data, frameId) => {
  const message = FrameMessageSchema.safeParse(data);
  if (!message.success) {
    console.warn("[handleFrame] malformed frame message dropped:", message.error.issues);
    return; // no usable nonce to reply to
  }
  const { cmd, args, nonce } = message.data;
  const fail = (code, text) => replyToFrame(frameId, { cmd, nonce, error: sdkError(code, text) });

  const session = sessions.get(frameId);
  if (!session?.ready) {
    return fail(SDKErrorCode.NOT_READY, "Wait for the READY event before sending commands");
  }

  const handler = commandRegistry[cmd];
  const schema = CommandSchemas[cmd];
  if (!handler || !schema) {
    return fail(SDKErrorCode.UNKNOWN_COMMAND, `Unknown command ${cmd}`);
  }

  const validation = schema.safeParse(args ?? {});
  if (!validation.success) {
    return fail(SDKErrorCode.INVALID_SCHEMA, `Invalid arguments for ${cmd}`);
  }

  try {
    await handler({ frameId, session, args: validation.data, nonce, cmd });
  } catch (err) {
    console.error(`[handleFrame] ${cmd} handler threw:`, err);
    fail(SDKErrorCode.SERVER_ERROR, err.message);
  }
};
