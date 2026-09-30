// the shell page: log in, pick a game, play it in an iframe. The shell owns the login, the
// connection to the game-server (SocketManager: websocket + optional WebRTC) and the player's
// transport choice; the game only talks to ConsoleSDK (GameSession.js is the other end).
import { useEffect, useState } from "react";
import { SocketManager } from "../socket/socketManager.js";
import { GameSession } from "./GameSession.js";
import { HOSTED_GAMES } from "./games.js";
import { createPlatformApi } from "./platformApi.js";
import "./host.css";

// one api client for the page; an expired login (401) sends the player back to the login
let onLoggedOut = () => {};
const api = createPlatformApi({ onLoggedOut: (msg) => onLoggedOut(msg) });

const TRANSPORT_KEY = "shell.transport";
const readTransport = () => {
  try {
    return localStorage.getItem(TRANSPORT_KEY) ?? "webrtc";
  } catch {
    return "webrtc";
  }
};

export default function HostApp() {
  const [notice, setNotice] = useState("");
  const [user, setUser] = useState(() => api.user());
  const [config, setConfig] = useState({ devLogin: false });
  const [game, setGame] = useState(null);

  useEffect(() => {
    onLoggedOut = (msg) => {
      setUser(null);
      setGame(null);
      setNotice(msg);
    };
  }, []);

  useEffect(() => {
    api.config().then(setConfig).catch(() => {});
  }, []);

  const logout = () => {
    api.logout();
    setGame(null);
    setUser(null);
  };

  return (
    <div className="host">
      <header className="host-top">
        <div className="brand">
          <span className="logo" aria-hidden="true">▶</span> Game Portal
        </div>
        {user && (
          <div className="me">
            <span>{user.email}</span>
            <button className="link" onClick={logout}>Log out</button>
          </div>
        )}
      </header>
      <main className="host-main">
        {!user && <Login api={api} devLogin={config.devLogin} notice={notice} onLoggedIn={(u) => { setNotice(""); setUser(u); }} />}
        {user && !game && <GameList onPlay={setGame} />}
        {user && game && <GameView key={game.gameId} game={game} user={user} api={api} onExit={() => setGame(null)} />}
      </main>
    </div>
  );
}

function Login({ api, devLogin, notice, onLoggedIn }) {
  const [error, setError] = useState(notice);
  const run = async (fn) => {
    setError("");
    try {
      onLoggedIn(await fn());
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <section className="card narrow">
      <h1>Log in to play</h1>
      {devLogin && (
        <>
          <p className="muted">Quick login (local dev users <code>&lt;name&gt;@test.local</code>)</p>
          <div className="row">
            {["alice", "bob", "carol"].map((n) => (
              <button key={n} data-dev={n} onClick={() => run(() => api.devLogin(n))}>
                {n[0].toUpperCase() + n.slice(1)}
              </button>
            ))}
          </div>
          <p className="muted center">or</p>
        </>
      )}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          run(() => api.login(f.get("email"), f.get("password")));
        }}
      >
        <input name="email" type="email" placeholder="email" autoComplete="username" required />
        <input name="password" type="password" placeholder="password" autoComplete="current-password" required />
        <button className="primary" type="submit">Log in</button>
      </form>
      <p className="error">{error}</p>
    </section>
  );
}

function GameList({ onPlay }) {
  return (
    <section>
      <h1>Games</h1>
      <div className="games">
        {HOSTED_GAMES.map((g) => (
          <article key={g.gameId} className="card game">
            <div className="game-art" aria-hidden="true">🐦</div>
            <div>
              <h2>{g.name}</h2>
              <p className="muted">{g.description}</p>
              <p className="muted small">{g.minPlayers === g.maxPlayers ? `${g.minPlayers} players` : `${g.minPlayers}–${g.maxPlayers} players`}</p>
            </div>
            <button className="primary" data-play={g.gameId} onClick={() => onPlay(g)}>Play</button>
          </article>
        ))}
      </div>
    </section>
  );
}

function GameView({ game, user, api, onExit }) {
  const [transport, setTransport] = useState(readTransport);
  const [status, setStatus] = useState({ connection: "idle", rtc: "off", via: null, ping: null });
  const [session, setSession] = useState(null);

  // one GameSession per game view: created once the ice config (STUN/TURN) is known
  useEffect(() => {
    let s = null;
    let cancelled = false;
    api.ice().then((iceConfig) => {
      if (cancelled) return;
      s = new GameSession({
        game,
        user,
        api,
        iceConfig,
        transport: readTransport(),
        createSocket: (opts) => new SocketManager(opts),
        onStatus: setStatus,
      });
      window.shellDebug = { session: s }; // for automated browser tests and the console
      setSession(s);
    });
    return () => {
      cancelled = true;
      s?.dispose("left the game");
    };
  }, [game, user, api]);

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
        <button className="link" onClick={onExit}>← Games</button>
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
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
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
