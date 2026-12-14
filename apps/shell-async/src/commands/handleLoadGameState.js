import { boundAsyncResponse } from "../bridge/releaseRequests.js";
import { AsyncResponseSchemas } from "@parthgoyal123/console-sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { watchMatch } from "../session/matchWatcher.js";
import { matchPath } from "./matchPath.js";

// Loading a match also makes it the one this frame gets updates for.
export default async function handleLoadGameState({ frameId, args, nonce, cmd }) {
  const state = await runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.LOAD_GAME_STATE,
    request: () => boundAsyncResponse(frameId,api.get(matchPath(args.matchId))),
  });
  if (state) watchMatch(frameId, state);
}
