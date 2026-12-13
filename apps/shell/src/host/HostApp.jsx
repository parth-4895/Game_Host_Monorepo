// the shell page: log in, pick a game, play it in an iframe. The shell owns the login, the
// connection to the game-server (SocketManager: websocket + optional WebRTC) and the player's
// transport choice; the game only talks to ConsoleSDK (GameSession.js is the other end).
import { useEffect, useState } from "react";
import { GameView } from "./GameView.jsx";
import { HOSTED_GAMES } from "./games.js";
import { createPlatformApi } from "./platformApi.js";
import "./host.css";

// one api client for the page; an expired login (401) sends the player back to the login
let onLoggedOut = () => {};
const api = createPlatformApi({ onLoggedOut: (msg) => onLoggedOut(msg) });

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
