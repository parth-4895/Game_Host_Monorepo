// the /play/ page: hosts one realtime (multiplayer / singleplayer) game inside apps/web
//   /play/?gameId=<uuid>[&roomCode=ABC123]
// Served under apps/web's origin, so it shares web's Supabase session (localStorage is per
// origin): the player is already logged in and no token ever changes hands. The game's page
// comes from games.metadata.frameUrl; in dev, ?frameUrl= overrides it so a game can be served
// from a local dev server. GameView / GameSession do the rest (see src/host/).
import { useEffect, useState } from "react";
import { gameFrameOrigin, gameForRelease } from "@console/shell-core";
import { supabase } from "supabase";
import { API_URL } from "../config.js";
import { GameView } from "../host/GameView.jsx";
import { createPlatformApi } from "../host/platformApi.js";
import "../host/host.css";

const REALTIME_TYPES = new Set(["multiplayer", "singleplayer"]);

async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

function readParams() {
  const params = new URLSearchParams(window.location.search);
  return {
    gameId: params.get("gameId"),
    roomCode: params.get("roomCode"),
    frameUrlOverride: import.meta.env.DEV ? params.get("frameUrl") : null,
  };
}

// the logged-in player: web's Supabase session, else the api's dev-login cookie
async function loadUser(api) {
  const { data } = supabase ? await supabase.auth.getSession() : { data: {} };
  const user = data?.session?.user;
  if (user) return { id: user.id, email: user.email ?? user.id };
  const profile = await api.getUser();
  return { id: profile.userId, email: profile.displayName };
}

async function loadGame(api, gameId, frameUrlOverride, roomCode) {
  const game = await api.getGame(gameId);
  if (!REALTIME_TYPES.has(game.game_type)) {
    throw new Error(`${game.game_name} is an ${game.game_type} game; open it in shell-async`);
  }
  if(!frameUrlOverride) {
    const release=roomCode?await api.getRoomRelease(roomCode):await api.getRelease(gameId);
    return gameForRelease({gameId:game.game_id??gameId,name:game.game_name},release);
  }
  const url = frameUrlOverride;
  gameFrameOrigin(url); // throws for a same-origin or non-http(s) URL
  return { gameId: game.game_id ?? gameId, name: game.game_name, url };
}

export default function PlayApp() {
  const [{ gameId, roomCode, frameUrlOverride }] = useState(readParams);
  const [state, setState] = useState(() =>
    gameId ? { status: "loading" } : { status: "error", error: "No game selected (missing ?gameId=)." },
  );
  const [api] = useState(() =>
    createPlatformApi({
      baseUrl: API_URL,
      getAccessToken,
      onLoggedOut: () => setState({ status: "error", error: "Sign in to play." }),
    }),
  );

  useEffect(() => {
    if (!gameId) return undefined;
    let cancelled = false;
    Promise.all([loadUser(api), loadGame(api, gameId, frameUrlOverride, roomCode)])
      .then(([user, game]) => !cancelled && setState({ status: "ready", user, game }))
      .catch((err) => {
        if (cancelled) return;
        const message = err.code === "SESSION_EXPIRED" ? "Sign in to play." : err.message;
        setState({ status: "error", error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [api, gameId, frameUrlOverride, roomCode]);

  if (state.status === "loading") return <p className="muted center">Loading…</p>;
  if (state.status === "error") return <p className="error center">{state.error}</p>;

  return (
    <div className="host">
      <main className="host-main">
        <GameView key={`${state.game.gameId}:${roomCode??''}`} game={state.game} user={state.user} api={api} roomCode={roomCode} />
      </main>
    </div>
  );
}
