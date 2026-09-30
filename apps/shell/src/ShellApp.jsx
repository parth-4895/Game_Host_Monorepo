import { useEffect, useState } from "react";
import { gameFrameOrigin } from "@console/shell-core";
import GameFrame from "./frame/GameFrame.jsx";
import messageRouter from "./bridge/messageRouter.js";
import { api } from "./api/clients.js";
import { onShellEvent } from "./shellEvents.js";
import "./ShellApp.css";

// The shell hosts realtime (multiplayer / singleplayer) games:
//   /?gameId=<uuid>[&roomCode=ABC123]
// The game's page comes from games.metadata.frameUrl. In dev, ?frameUrl=
// overrides it so a game can be served from a local dev server.
const REALTIME_TYPES = new Set(["multiplayer", "singleplayer"]);

function readParams() {
  const params = new URLSearchParams(window.location.search);
  return {
    gameId: params.get("gameId"),
    roomCode: params.get("roomCode"),
    frameUrlOverride: import.meta.env.DEV ? params.get("frameUrl") : null,
  };
}

async function loadGame(gameId, frameUrlOverride) {
  const { data: game } = await api.get(`/api/games/${encodeURIComponent(gameId)}`);
  if (!REALTIME_TYPES.has(game.game_type)) {
    throw new Error(`${game.game_name} is an ${game.game_type} game; open it in shell-async`);
  }
  const frameUrl = frameUrlOverride ?? game.metadata?.frameUrl;
  if (!frameUrl) throw new Error(`${game.game_name} has no metadata.frameUrl to load`);
  gameFrameOrigin(frameUrl); // throws for a same-origin or non-http(s) URL
  return { game, frameUrl };
}

const ShellApp = () => {
  const [{ gameId, roomCode, frameUrlOverride }] = useState(readParams);
  const [state, setState] = useState(() =>
    gameId
      ? { status: "loading", game: null, frameUrl: null, error: null }
      : { status: "error", error: "No game selected (missing ?gameId=)." },
  );

  useEffect(() => {
    messageRouter.startListening();
    const unsubscribe = onShellEvent((type) => {
      if (type === "AUTH_FAILED") {
        setState((s) => ({ ...s, status: "error", error: "Sign in to play." }));
      }
    });
    return () => {
      unsubscribe();
      messageRouter.stopListening();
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
      <GameFrame
        gameId={gameId}
        frameUrl={state.frameUrl}
        roomCode={roomCode}
        title={state.game.game_name}
      />
    </main>
  );
};

export default ShellApp;
