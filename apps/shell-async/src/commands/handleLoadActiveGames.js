import { AsyncResponseSchemas } from "@parthgoyal123/console-sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";

export default function handleLoadActiveGames({ frameId, session, nonce, cmd }) {
  return runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.LOAD_ACTIVE_GAMES,
    request: () => api.get("/api/async-games", { params: { gameId: session.gameId } }),
  });
}
