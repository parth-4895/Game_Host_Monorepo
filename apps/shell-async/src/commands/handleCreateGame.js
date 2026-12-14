import { boundAsyncResponse } from "../bridge/releaseRequests.js";
import { AsyncResponseSchemas } from "@parthgoyal123/console-sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { watchMatch } from "../session/matchWatcher.js";

export default async function handleCreateGame({ frameId, session, args, nonce, cmd }) {
  const state = await runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.CREATE_GAME,
    request: () => boundAsyncResponse(frameId,api.post("/api/async-games", {
      ...(session.releaseId?{expectedReleaseId:session.releaseId}:{}),
      gameId: session.gameId,
      opponentIds: args.opponentIds,
      settings: args.settings,
    })),
  });
  if (state) watchMatch(frameId, state);
}
