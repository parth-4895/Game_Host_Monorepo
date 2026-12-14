import { withAsyncMatch } from "../bridge/releaseRequests.js";
import { AsyncResponseSchemas } from "@parthgoyal123/console-sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { watchMatch } from "../session/matchWatcher.js";
import { matchPath } from "./matchPath.js";

// The API (with the game-server running the game's rules) answers 409 STALE_STATE if expectedVersion is behind (an opponent
// moved first) and NOT_YOUR_TURN / INVALID_MOVE when the move is refused;
// those codes pass straight through to the game.
export default async function handleSubmitMove({ frameId, args, nonce, cmd }) {
  const state = await runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.SUBMIT_MOVE,
    request: () => withAsyncMatch(frameId,args.matchId,()=>api.post(matchPath(args.matchId, "/moves"), {
      move: args.move,
      expectedVersion: args.expectedVersion,
    })),
  });
  if (state) watchMatch(frameId, state);
}
