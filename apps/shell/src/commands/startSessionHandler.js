import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { gameServer } from "../api/clients.js";
import { sessions } from "../session/sessionStore.js";
import { abandonPlaySession } from "./endSessionHandler.js";

// Singleplayer: the game-server records when the run started, so the
// duration it later reports can't be inflated by the client.
export default async function startSessionHandler({ frameId, session, nonce, cmd }) {
  // Starting a new run while one is open: the old one was abandoned.
  if (session.playSessionId) {
    abandonPlaySession(session.playSessionId);
    sessions.patch(frameId, { playSessionId: null });
  }

  const result = await runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.START_SESSION,
    request: () => gameServer.post("/singleplayer/sessions", { gameId: session.gameId }),
  });
  if (result) sessions.patch(frameId, { playSessionId: result.sessionId });
}
