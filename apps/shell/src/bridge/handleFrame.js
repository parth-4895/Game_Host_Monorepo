import { CommandSchemas } from "../../../../packages/shared/schema";
import { commandRegistry } from "../commands";
import { sessions } from "../session/sessionStore";

export const handleFrame = async (data, source, origin) => {
  const { cmd, args, frameId, nonce } = data;

  const session = sessions.get(frameId);
  if (!session) {
    console.warn("handleFrame: No active session found for frameId", frameId);
    return;
  }

  if (source !== session.iframeWindow) {
    console.error(`Spoofing attempt detected! frameId ${frameId} does not match source window.`);
    return; // Hard drop
  }

  const handler = commandRegistry[cmd];
  if (!handler) {
    console.warn("handleFrame: No handler registered for command", cmd);
    return;
  }

  const validation = CommandSchemas[cmd].safeParse(args);
  if (!validation.success) {
    console.error("handleFrame: Validation failed for", cmd, validation.error);
    return;
  }

  await handler(frameId, validation.data, origin, nonce);
};