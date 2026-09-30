import { useEffect, useState } from "react";
import { gameFrameOrigin } from "@console/shell-core";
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
    frameUrlOverride: import.meta.env.DEV ? params.get("frameUrl") : null,
  };
}

async function loadGame(gameId, frameUrlOverride) {
  const { data: game } = await api.get(`/api/games/${encodeURIComponent(gameId)}`);
  if (game.game_type !== "async") {
    throw new Error(`${game.game_name} is a ${game.game_type} game; open it in the shell`);
  }
  const frameUrl = frameUrlOverride ?? game.metadata?.frameUrl;
  if (!frameUrl) throw new Error(`${game.game_name} has no metadata.frameUrl to load`);
  gameFrameOrigin(frameUrl); // throws for a same-origin or non-http(s) URL
  return { game, frameUrl };
}

const AsyncShellApp = () => {
  const [{ gameId, frameUrlOverride }] = useState(readParams);
  const [state, setState] = useState(() =>
    gameId
      ? { status: "loading", game: null, frameUrl: null, error: null }
      : { status: "error", error: "No game selected (missing ?gameId=)." },
  );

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
    loadGame(gameId, frameUrlOverride)
      .then(({ game, frameUrl }) => !cancelled && setState({ status: "ready", game, frameUrl, error: null }))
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
  }, [gameId, frameUrlOverride]);

  if (state.status === "loading") return <p className="shell-status">Loading…</p>;
  if (state.status === "error") return <p className="shell-status shell-error">{state.error}</p>;

  return (
    <main className="shell">
      <AsyncGameFrame gameId={gameId} frameUrl={state.frameUrl} title={state.game.game_name} />
    </main>
  );
};

export default AsyncShellApp;
