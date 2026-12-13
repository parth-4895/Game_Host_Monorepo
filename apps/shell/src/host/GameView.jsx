// one hosted game on the page: its GameSession (the bridge to ConsoleSDK), the iframe, the
// player's transport switch and the connection badges. Used by the dev host page (HostApp) and
// the /play/ page (PlayApp).
import { useEffect, useState } from "react";
import { SocketManager } from "../socket/socketManager.js";
import { GameSession } from "./GameSession.js";
import { gameForRelease, releaseSandbox } from '@console/shell-core';

const TRANSPORT_KEY = "shell.transport";
const defaultSocketFactory = options => new SocketManager(options);
const readTransport = () => {
  try {
    return localStorage.getItem(TRANSPORT_KEY) ?? "webrtc";
  } catch {
    return "webrtc";
  }
};

export function GameView({ game, user, api, roomCode = null, resumeRoomCode = null, onRoomBound = null, onExit = null, socketFactory = defaultSocketFactory }) {
  const [transport, setTransport] = useState(readTransport);
  const [status, setStatus] = useState({ connection: "idle", rtc: "off", via: null, ping: null });
  const [session, setSession] = useState(null);
  const [launch,setLaunch]=useState({game,roomCode,resume:false});

  // one GameSession per game view: created once the ice config (STUN/TURN) is known
  useEffect(() => {
    let s = null;
    let cancelled = false;
    api.ice().then((iceConfig) => {
      if (cancelled) return;
      s = new GameSession({
        game:launch.game,
        user,
        api,
        iceConfig,
        transport: readTransport(),
        roomCode:launch.roomCode,
        resumeRoomCode:launch.resume?launch.roomCode:resumeRoomCode,
        onReleaseChanged:(release,context)=>{
          const nextGame=gameForRelease(launch.game,release);
          setSession(null);
          setLaunch({game:nextGame,roomCode:context.roomCode,resume:context.autoJoin});
        },
        onRoomBound:(code)=>{
          onRoomBound?.(code);
          if(!launch.game.releaseId || !window.location.pathname.startsWith('/play'))return;
          const url=new URL(window.location.href);
          if(code)url.searchParams.set('roomCode',code);else url.searchParams.delete('roomCode');
          window.history.replaceState(null,'',url);
        },
        createSocket: socketFactory,
        onStatus: setStatus,
      });
      window.shellDebug = { session: s }; // for automated browser tests and the console
      setSession(s);
    });
    return () => {
      cancelled = true;
      s?.dispose("left the game");
    };
  }, [launch, user, api, resumeRoomCode, onRoomBound, socketFactory]);

  useEffect(() => {
    if (!session) return undefined;
    const onMessage = (event) => session.handleWindowMessage(event);
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [session]);

  const choose = (mode) => {
    setTransport(mode);
    try {
      localStorage.setItem(TRANSPORT_KEY, mode);
    } catch {
      // remembered for this page only
    }
    session?.setTransport(mode);
  };

  const badge = badgeFor(status, transport);
  return (
    <section className="play">
      <div className="toolbar">
        {onExit && <button className="link" onClick={onExit}>← Games</button>}
        <strong>{game.name}</strong>
        <div className="spacer" />
        <div className="segmented" id="transport" title="how your game data travels (switch any time)">
          {["websocket", "webrtc"].map((m) => (
            <button key={m} data-mode={m} className={transport === m ? "active" : ""} onClick={() => choose(m)}>
              {m === "websocket" ? "WebSocket" : "WebRTC"}
            </button>
          ))}
        </div>
        <span className={`badge ${badge.cls}`} id="netBadge" title={badge.title}>{badge.label}</span>
        <span className="badge" id="pingBadge">{status.ping == null ? "– ms" : `${status.ping} ms`}</span>
      </div>
      <div className="frame-wrap">
        {session ? (
          <iframe
            title={game.name}
            src={session.launchUrl()}
            allow="autoplay; fullscreen"
            // allow-forms: without it the browser silently blocks form submits inside the game
            sandbox={releaseSandbox(launch.game.release)}
          />
        ) : (
          <p className="muted">Loading…</p>
        )}
      </div>
    </section>
  );
}

function badgeFor(status, transport) {
  if (status.connection === "idle") return { label: "not connected", cls: "", title: "the game has not joined a room yet" };
  if (status.connection === "reconnecting") return { label: "reconnecting…", cls: "warn", title: "the connection dropped" };
  if (status.connection === "disconnected") return { label: "disconnected", cls: "warn", title: "the connection is closed" };
  if (status.rtc === "ready") return { label: "on WebRTC", cls: "rtc", title: "game data uses the DataChannel" };
  if (status.rtc === "negotiating") return { label: "connecting WebRTC…", cls: "", title: "setting up the DataChannel" };
  if (status.rtc === "waiting-retry") return { label: "WebRTC retrying…", cls: "warn", title: "the channel dropped, using the websocket meanwhile" };
  if (transport === "webrtc" && status.rtc === "disabled") return { label: "server: websocket only", cls: "warn", title: "the game-server does not allow WebRTC" };
  return { label: "on WebSocket", cls: "", title: "everything uses the websocket" };
}
