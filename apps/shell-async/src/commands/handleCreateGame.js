import { AsyncResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { watchMatch } from "../session/matchWatcher.js";

export default async function handleCreateGame({ frameId, session, args, nonce, cmd }) {
  const state = await runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.CREATE_GAME,
    request: () => api.post("/api/async-games", {
      gameId: session.gameId,
      opponentIds: args.opponentIds,
      initialState: args.initialState,
    }),
  });
  if (state) watchMatch(frameId, state);
}
