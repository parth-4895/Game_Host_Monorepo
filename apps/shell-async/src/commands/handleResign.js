import { withAsyncMatch } from "../bridge/releaseRequests.js";
import { AsyncResponseSchemas } from "@parthgoyal123/console-sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";
import { watchMatch } from "../session/matchWatcher.js";
import { matchPath } from "./matchPath.js";

export default async function handleResign({ frameId, args, nonce, cmd }) {
  const state = await runRestCommand({
    frameId, cmd, nonce,
    schema: AsyncResponseSchemas.RESIGN,
    request: () => withAsyncMatch(frameId,args.matchId,()=>api.post(matchPath(args.matchId, "/resign"))),
  });
  if (state) watchMatch(frameId, state);
}
