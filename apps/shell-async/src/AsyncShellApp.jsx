import { useEffect, useState, useCallback } from "react";
import { gameFrameOrigin, gameForRelease } from "@console/shell-core";
import AsyncGameFrame from "./frame/AsyncGameFrame.jsx";
import { createAsyncMessageRouter } from "./bridge/AsyncMessageRouter.js";
import { startMatchWatcher, stopMatchWatcher } from "./session/matchWatcher.js";
import { api } from "./api/clients.js";

// Hosts async (turn-by-turn) games:  /?gameId=<uuid>
// The game's page comes from games.metadata.frameUrl; in dev ?frameUrl=
// overrides it. The game itself lists, opens and creates matches via the SDK.

function readParams() {
  const params = new URLSearchParams(window.location.search);
  return {
    gameId: params.get("gameId"),
    matchId:params.get('matchId'),
    frameUrlOverride: import.meta.env.DEV ? params.get("frameUrl") : null,
  };
}

async function loadGame(gameId, frameUrlOverride, matchId) {
  const { data: game } = await api.get(`/api/games/${encodeURIComponent(gameId)}`);
  if (game.game_type !== "async") {
    throw new Error(`${game.game_name} is a ${game.game_type} game; open it in the shell`);
  }
  if(!frameUrlOverride) {
    const {data}=await api.get(matchId?`/api/async-games/${encodeURIComponent(matchId)}`:`/api/games/${encodeURIComponent(gameId)}/release`);
    const release=matchId?data.release:data;
    const hosted=gameForRelease({gameId},release);
    return {game,frameUrl:hosted.url,release};
  }
  const frameUrl = frameUrlOverride;
  if (!frameUrl) throw new Error(`${game.game_name} has no metadata.frameUrl to load`);
  gameFrameOrigin(frameUrl); // throws for a same-origin or non-http(s) URL
  return { game, frameUrl };
}

const AsyncShellApp = () => {
  const [{ gameId, frameUrlOverride, matchId }] = useState(readParams);
  const [state, setState] = useState(() =>
    gameId
      ? { status: "loading", game: null, frameUrl: null, error: null }
      : { status: "error", error: "No game selected (missing ?gameId=)." },
  );
  const onReleaseRequired=useCallback((release,nextMatchId)=>{
    const hosted=gameForRelease({gameId},release);
    setState(s=>({...s,release,frameUrl:hosted.url,matchId:nextMatchId}));
    const url=new URL(window.location.href);
    if(nextMatchId)url.searchParams.set('matchId',nextMatchId);else url.searchParams.delete('matchId');
    window.history.replaceState(null,'',url);
  },[gameId]);

  useEffect(() => {
    const router = createAsyncMessageRouter({
      onAuthFailed: () => setState((s) => ({ ...s, status: "error", error: "Sign in to play." })),
    });
    router.start();
    startMatchWatcher();
    return () => {
      stopMatchWatcher();
      router.stop();
    };
  }, []);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    loadGame(gameId, frameUrlOverride, matchId)
      .then(({ game, frameUrl, release }) => !cancelled && setState({ status: "ready", game, frameUrl, release, matchId, error: null }))
      .catch((err) => {
        if (cancelled) return;
        const message = err.response?.status === 401
          ? "Sign in to play."
          : err.response?.data?.error ?? err.message;
        setState({ status: "error", error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [gameId, frameUrlOverride, matchId]);

  if (state.status === "loading") return <p className="shell-status">Loading…</p>;
  if (state.status === "error") return <p className="shell-status shell-error">{state.error}</p>;

  return (
    <main className="shell">
      <AsyncGameFrame key={state.release?.releaseId??state.frameUrl} gameId={gameId} frameUrl={state.frameUrl} title={state.game.game_name}
        release={state.release} matchId={state.matchId} onReleaseRequired={onReleaseRequired} />
    </main>
  );
};

export default AsyncShellApp;
