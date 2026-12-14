import { AsyncEvent, AsyncGameStateSchema } from "@parthgoyal123/console-sdk-shared";
import { emitToFrame } from "@console/shell-core";
import { api } from "../api/clients.js";
import { asyncSessions } from "./asyncSessions.js";
import { POLL_INTERVAL_MS } from "../config.js";
import { ensureAsyncRelease } from '../bridge/releaseBinding.js';

// Async games have no socket. Each frame "watches" the match it last loaded;
// a single timer re-fetches those matches and pushes GAME_STATE_UPDATE when
// the version moved (an opponent played). Paused while the tab is hidden.

let timer = null;

/** Remember the state the game now holds, so only newer versions are pushed. */
export function watchMatch(frameId, gameState) {
  asyncSessions.patch(frameId, { watch: { matchId: gameState.matchId, version: gameState.version } });
}

async function pollOnce() {
  if (document.hidden) return;
  for (const session of asyncSessions.getAll()) {
    const watch = session.watch;
    if (!session.ready || !watch) continue;
    try {
      const { data } = await api.get(`/api/async-games/${encodeURIComponent(watch.matchId)}`);
      ensureAsyncRelease(session.frameId,data);
      const parsed = AsyncGameStateSchema.safeParse(data);
      if (!parsed.success) continue;

      // Re-read: the game may have moved on to another match mid-request.
      const current = asyncSessions.get(session.frameId)?.watch;
      if (current?.matchId !== parsed.data.matchId || parsed.data.version <= current.version) continue;

      watchMatch(session.frameId, parsed.data);
      emitToFrame(session.frameId, AsyncEvent.GAME_STATE_UPDATE, parsed.data);
    } catch (err) {
      console.warn(`[matchWatcher] poll of ${watch.matchId} failed:`, err.message);
    }
  }
}

export function startMatchWatcher() {
  if (timer) return;
  timer = setInterval(pollOnce, POLL_INTERVAL_MS);
}

export function stopMatchWatcher() {
  clearInterval(timer);
  timer = null;
}
