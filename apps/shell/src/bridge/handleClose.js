import { sessions } from "../session/sessionStore.js";
import { abandonPlaySession } from "../commands/endSessionHandler.js";
import { emitShellEvent } from "../shellEvents.js";

// The game said goodbye (or its iframe is being removed). Close out anything
// still open on the server, then forget the session. The frame itself stays
// registered until its iframe unmounts, so a reload can handshake again.
export const handleClose = async (_data, frameId) => {
  const session = sessions.get(frameId);
  if (!session) return;

  sessions.remove(frameId);
  if (session.playSessionId) await abandonPlaySession(session.playSessionId);
  emitShellEvent("FRAME_CLOSED", { frameId });
};
